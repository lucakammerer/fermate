//! A folder of notes and the index that finds them. The index is a cache in the format of the
//! TypeScript core, so both can use the one of the other.

use std::borrow::Cow;
use std::cell::{OnceCell, RefCell};
use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::{self, File, Metadata};
use std::io::{self, ErrorKind, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use icu_collator::{Collator, CollatorBorrowed, options::CollatorOptions};
use jiff::tz::TimeZone;
use rusqlite::{
    Connection, ErrorCode, OptionalExtension, Params, Row, Transaction, TransactionBehavior,
    ffi::{SQLITE_IOERR_DELETE_NOENT, SQLITE_READONLY_DBMOVED},
    params, params_from_iter,
    types::Type,
};
use serde::{
    Deserialize, Serialize, Serializer,
    de::{DeserializeOwned, IgnoredAny},
};
use serde_json::{Map, Value, json};
use sha1::{Digest, Sha1};

use crate::access::{
    Access, create_folder_like, create_like, has_other_names, is_kept_by_other, own_file,
};
use crate::cards::{Card, cards_from_note};
use crate::course::{Course, course_from_note, course_of, schedule_opts};
use crate::edit::{
    assign_ids, find_block_by_id, insert_block_id, line_ending, new_block_id, replace_block_text,
    set_frontmatter,
};
use crate::frontmatter::to_js_string;
use crate::fsrs::{Rating, State};
use crate::markdown::{
    BlockKind, ParsedNote, basename, is_letter_or_number, is_mark, is_unspaced, nfc, parse_blocks,
    parse_note, relink, shortened, strip_extension, trim, trim_end,
};
use crate::review_log::{self, Change, ReviewLog, is_review_log};
use crate::schedule::{
    CardState, LogEntry, Review, ScheduleOpts, counting_reviews, format_time, last_review, new_id,
    preview, replay, review_line, review_time, undo_line,
};
use crate::stats::{
    CardRef, Stats, StudyPlan, compute_stats, day_of, days_left, due_queue, is_in_course,
    study_plan,
};
use crate::vault_dir;

/// The same number as in the TypeScript core.
const SCHEMA: i64 = 34;
const TABLES: &str = "
    CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT UNIQUE, kind TEXT, title TEXT, mtime REAL, size INTEGER, hash TEXT, fm TEXT, tags TEXT, own INTEGER);
    CREATE TABLE ids (bid TEXT, path TEXT, line INTEGER);
    CREATE INDEX ids_bid ON ids(bid);
    CREATE INDEX ids_path ON ids(path);
    CREATE TABLE links (path TEXT, target TEXT, line INTEGER, embed INTEGER, markdown INTEGER);
    CREATE INDEX links_target ON links(target);
    CREATE INDEX links_path ON links(path);
    CREATE TABLE cards (key TEXT, path TEXT, data TEXT);
    CREATE INDEX cards_path ON cards(path);
    CREATE VIRTUAL TABLE fts USING fts5(title, context, text, bid UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
";

#[derive(Debug)]
pub enum Error {
    File(PathBuf, io::Error),
    Index(rusqlite::Error),
    Watch(notify::Error),
    InvalidPath(String),
    NotFound(String),
    /// A note that is not valid UTF-8 cannot be changed without damage.
    Encoding(String),
    /// The card has other reviews than when it was shown, for example one from another window.
    Graded(String),
    /// The note is not the one the write is based on. `current` and `hash` are empty without one.
    Conflict {
        path: String,
        current: String,
        hash: String,
        /// Nothing is lost, as the vault had this save already, and what is there now is newer.
        arrived: bool,
    },
    /// Another program is writing the note or has just changed it. After this time it is worth
    /// another try, and in the end it is this conflict.
    Unsettled(Box<Error>, Duration),
    /// What is wrong with a card that was to be added.
    NoCard(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Self::File(path, error) => write!(f, "{}: {error}", path.display()),
            Self::Index(error) => write!(f, "The index of the vault failed: {error}"),
            Self::Watch(error) => write!(f, "The vault cannot be watched: {error}"),
            Self::InvalidPath(path) => write!(f, "Invalid path: {path}"),
            Self::NotFound(what) => write!(f, "Not found: {what}"),
            Self::Encoding(path) => write!(
                f,
                "{path} is not valid UTF-8, so it cannot be changed. Save it as UTF-8 first."
            ),
            Self::Graded(key) => write!(f, "Already graded: {key}"),
            Self::Conflict { path, .. } => write!(f, "Conflict: {path} changed on disk"),
            Self::Unsettled(conflict, _) => write!(f, "{conflict}"),
            Self::NoCard(reason) => write!(f, "{reason}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        Self::Index(error)
    }
}

pub(crate) type Result<T> = std::result::Result<T, Error>;

pub(crate) fn file_error(path: &Path) -> impl FnOnce(io::Error) -> Error {
    move |error| Error::File(path.to_owned(), error)
}

fn unsettled(path: &str, current: Option<&str>, wait: Duration) -> Error {
    let conflict = Error::Conflict {
        path: path.to_owned(),
        current: current.unwrap_or_default().to_owned(),
        hash: current.map(hash).unwrap_or_default(),
        arrived: false,
    };
    Error::Unsettled(Box::new(conflict), wait)
}

/// Tries again until no other program writes the notes.
pub(crate) fn insist<T>(run: impl FnMut() -> Result<T>) -> Result<T> {
    Patience::new(Duration::from_secs(10)).insist(run)
}

/// The first tries are free, but a program that never stops would keep all others waiting, so this
/// ends after a second for the same note, and after `longest` for all of them.
struct Patience {
    longest: Duration,
    start: Option<Instant>,
    notes: HashMap<String, (Instant, u32)>,
}

impl Patience {
    fn new(longest: Duration) -> Self {
        Self {
            longest,
            start: None,
            notes: HashMap::new(),
        }
    }

    fn insist<T>(&mut self, mut run: impl FnMut() -> Result<T>) -> Result<T> {
        loop {
            match run() {
                Err(Error::Unsettled(conflict, wait)) => {
                    let now = Instant::now();
                    let note = self.notes.entry(conflict.to_string());
                    let (start, tries) = note.or_insert((now, 0));
                    *tries += 1;
                    if now - *self.start.get_or_insert(now) > self.longest
                        || *tries > 2 && now - *start > Duration::from_secs(1)
                    {
                        return Err(*conflict);
                    }
                    std::thread::sleep(wait);
                }
                result => return result,
            }
        }
    }
}

/// None if the file is gone, as other programs can delete it at any time.
pub(crate) fn if_present<T>(result: Result<T>) -> Result<Option<T>> {
    match result {
        Err(Error::File(_, error))
            if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
        {
            Ok(None)
        }
        result => result.map(Some),
    }
}

/// Also None if another user keeps the file or folder private.
fn if_shared<T>(result: Result<T>) -> Result<Option<T>> {
    match result {
        Err(Error::File(path, error))
            if error.kind() == ErrorKind::PermissionDenied && is_kept_by_other(&path) =>
        {
            Ok(None)
        }
        result => if_present(result),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FileKind {
    Note,
    Pdf,
    Asset,
}

impl FileKind {
    fn of(path: &str) -> Self {
        if strip_extension(path, "md").is_some() {
            Self::Note
        } else if strip_extension(path, "pdf").is_some() {
            Self::Pdf
        } else {
            Self::Asset
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct FileInfo {
    /// Relative to the vault, with `/` between folders.
    pub path: String,
    pub kind: FileKind,
    pub title: String,
    /// Milliseconds since 1970.
    pub mtime: f64,
    pub size: u64,
    /// Only notes have one.
    pub hash: Option<String>,
    /// How many cards are in it.
    pub cards: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct CardRow {
    #[serde(flatten)]
    pub card: Card,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub course: Option<String>,
}

/// A card with its schedule. Times are milliseconds since 1970.
#[derive(Clone, Debug, Serialize)]
pub struct DueCard {
    #[serde(flatten)]
    pub row: CardRow,
    #[serde(serialize_with = "as_number")]
    pub state: State,
    /// None for a new card.
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "as_time")]
    pub due: Option<i64>,
    pub reps: u32,
    /// When it is due after each rating.
    #[serde(serialize_with = "by_rating")]
    pub intervals: [i64; 4],
}

fn as_number<S: Serializer>(state: &State, serializer: S) -> std::result::Result<S::Ok, S::Error> {
    serializer.serialize_u8(*state as u8)
}

fn as_time<S: Serializer>(
    time: &Option<i64>,
    serializer: S,
) -> std::result::Result<S::Ok, S::Error> {
    time.map(format_time).serialize(serializer)
}

fn by_rating<S: Serializer>(
    times: &[i64; 4],
    serializer: S,
) -> std::result::Result<S::Ok, S::Error> {
    serializer.collect_map((1..).zip(times.map(format_time)))
}

/// What a program showed when it asked for a grade.
#[derive(Clone, Copy, Debug, Default)]
pub struct Shown<'a> {
    /// The id for the review, the same each time the answer is sent.
    pub id: Option<&'a str>,
    /// From the `DueCard`.
    pub reps: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub title: String,
    pub line: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    /// The matches are in `[[[` and `]]]`.
    pub snippet: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct NoteLine {
    pub path: String,
    pub title: String,
    pub line: usize,
    pub text: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct BlockPlace {
    pub path: String,
    pub line: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct TagCount {
    pub tag: String,
    pub count: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct Content {
    pub content: String,
    pub hash: String,
}

/// What has to be on the disk for a write to replace it.
#[derive(Clone, Copy, Debug)]
pub enum Base<'a> {
    Any,
    /// No file.
    New,
    Hash(&'a str),
}

/// The save `n` of an open page, which counts them, so that one whose answer got lost is not made
/// again.
#[derive(Clone, Debug, Deserialize)]
pub struct SaveId {
    pub page: String,
    pub n: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Written {
    pub path: String,
    pub hash: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Renamed {
    pub path: String,
    /// The notes with changed links.
    pub updated: Vec<String>,
}

/// What changed, no matter which program did it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Event {
    File {
        path: String,
        /// Only notes have one.
        #[serde(skip_serializing_if = "Option::is_none")]
        hash: Option<String>,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        deleted: bool,
    },
    Reviews,
}

/// A file as this vault last read it.
#[derive(Clone, PartialEq, Eq)]
struct Seen {
    hash: Option<String>,
    /// The time and size of files without a hash.
    version: Option<String>,
    /// The keys of its cards.
    cards: HashSet<String>,
}

pub struct Vault {
    root: PathBuf,
    /// Of the index, the log and the locks.
    dir: PathBuf,
    /// Decides when the day of an exam and today start and end.
    tz: TimeZone,
    db: Connection,
    /// Made by a search in the place of a damaged one. The next change moves it to `db`.
    renewed: RefCell<Option<Connection>>,
    lock: WriteLock,
    /// By path. The index may be ahead, as other programs update it too.
    seen: HashMap<String, Seen>,
    listener: Box<dyn Fn(Event) + Send>,
    collator: CollatorBorrowed<'static>,
    /// The ids that temporary ones were replaced with.
    assigned: RefCell<HashMap<String, String>>,
    /// Notes that another program was writing when they were to be read into the index.
    busy: RefCell<BTreeSet<String>>,
    /// The hashes of the notes that this vault has written and the index does not have yet.
    written: RefCell<HashMap<String, String>>,
    pub courses: Vec<Course>,
    /// Read again when they are asked for after a change.
    cards: OnceCell<Vec<CardRow>>,
    log: ReviewLog,
    /// By key, for every card in the log.
    states: HashMap<String, CardState>,
}

impl Vault {
    pub fn open(root: impl Into<PathBuf>, tz: TimeZone) -> Result<Self> {
        let root = root.into();
        let dir = vault_dir(&root);
        make_dir(&dir)?;
        let collator = Collator::try_new(Default::default(), CollatorOptions::default());
        let lock = WriteLock::open(&dir)?;
        let locked = lock.take()?;
        let (db, seen) = open_index(&root, &dir)?;
        drop(locked);
        let mut vault = Self {
            db,
            renewed: RefCell::new(None),
            lock,
            seen,
            listener: Box::new(|_| {}),
            root,
            tz,
            collator: collator.expect("the crate contains its data"),
            assigned: RefCell::default(),
            busy: RefCell::default(),
            written: RefCell::default(),
            courses: Vec::new(),
            cards: OnceCell::new(),
            log: ReviewLog::new(dir.clone()),
            dir,
            states: HashMap::new(),
        };
        vault.load_courses()?;
        vault.load_reviews()?;
        Ok(vault)
    }

    /// Calls this with every change from now on. The vault is in use meanwhile, so the listener has
    /// to pass the event on and cannot ask the vault about it.
    pub fn on_event(&mut self, listener: impl Fn(Event) + Send + 'static) {
        self.listener = Box::new(listener);
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub(crate) fn time_zone(&self) -> &TimeZone {
        &self.tz
    }

    /// Reads the files that changed since the last time. Waits for notes that another program is
    /// writing, but not longer than a second.
    pub fn sync(&mut self) -> Result<()> {
        for tries in (0..=5).rev() {
            let mut busy = Vec::new();
            match self.transaction(|vault| read_changes(&vault.db, &vault.root, Some(&mut busy))) {
                Err(Error::Index(error)) if is_damage(&error) => self.seen = self.renew()?,
                seen => self.seen = seen?,
            }
            if busy.is_empty() || tries == 0 {
                break;
            }
            std::thread::sleep(REST);
        }
        self.cards.take();
        self.load_courses()?;
        self.schedule(None)
    }

    pub(crate) fn write_lock(&self) -> Result<WriteLock> {
        make_dir(&self.dir)?;
        WriteLock::open(&self.dir)
    }

    /// Runs this without waiting for the lock, which the caller has to hold.
    pub(crate) fn locked<T>(&mut self, run: impl FnOnce(&mut Self) -> T) -> T {
        /// Also resets it after a panic, as other requests of a server go on with the vault.
        struct Held<'a>(&'a mut Vault);
        impl Drop for Held<'_> {
            fn drop(&mut self) {
                self.0.lock.is_held = false;
            }
        }
        let held = Held(self);
        held.0.lock.is_held = true;
        run(held.0)
    }

    /// Runs this again if it meets a note that a program without the lock is writing. If others
    /// need the vault meanwhile, `watch::change` does that and waits without it.
    fn tried<T>(&self, mut run: impl FnMut() -> Result<T>) -> Result<T> {
        if self.lock.is_held {
            run()
        } else {
            insist(run)
        }
    }

    /// Runs this while no other program writes, once the index is the file that all of them use.
    fn transaction<T>(&mut self, run: impl FnOnce(&Self) -> Result<T>) -> Result<T> {
        let _locked = self.lock.take()?;
        let index = loop {
            match begin(&self.db) {
                Ok(Some(index)) => break index,
                Ok(None) => {}
                // `run` has not changed anything yet. `open_index` makes a new one.
                Err(error) if is_damage(&error) => {}
                Err(error) => return Err(error.into()),
            }
            // What other programs changed is still to be reported, so `seen` stays.
            self.db = match self.renewed.take() {
                Some(index) => index,
                None => open_index(&self.root, &self.dir)?.0,
            };
        };
        let result = run(self)?;
        commit(index)?;
        Ok(result)
    }

    fn change_file<T>(&mut self, path: &str, write: impl FnOnce(&Self) -> Result<T>) -> Result<T> {
        self.change_files(|vault| Ok((write(vault)?, vec![path.to_owned()])))
    }

    /// Reads the files again whose paths `write` returns, once their folders are on the disk. After
    /// an error, what was written is found like a change of another program.
    pub(crate) fn change_files<T>(
        &mut self,
        write: impl FnOnce(&Self) -> Result<(T, Vec<String>)>,
    ) -> Result<T> {
        self.read_again(|vault| {
            let (result, paths) = write(vault)?;
            let files = paths.iter().map(|path| vault.root.join(path));
            let folders = files.filter_map(|file| Some(file.parent()?.to_owned()));
            for folder in folders.collect::<BTreeSet<_>>() {
                flush_folder(&folder).map_err(file_error(&folder))?;
            }
            Ok((result, paths))
        })
    }

    /// The lock keeps other programs from changing files between the reads and writes of `write`.
    fn read_again<T>(
        &mut self,
        write: impl FnOnce(&Self) -> Result<(T, Vec<String>)>,
    ) -> Result<T> {
        let mut written = None;
        let files = self.transaction(|vault| {
            let (_, paths) = written.insert(write(vault)?);
            vault.index_files(paths)
        });
        let files = match files {
            Err(Error::Index(error)) if is_damage(&error) => {
                self.renew()?;
                // `write` may have stopped halfway, so only the next try can succeed.
                let Some((_, paths)) = &written else {
                    return Err(error.into());
                };
                self.transaction(|vault| vault.index_files(paths))?
            }
            files => files?,
        };
        let (result, paths) = written.expect("it was read into the index");
        self.cards.take();

        let mut events = Vec::new();
        // In another note a card may have another course, and with it another schedule.
        let mut moved = HashSet::new();
        let are_courses = paths.iter().any(|path| is_course(path));
        for (path, now) in paths.into_iter().zip(files) {
            let before = match now.clone() {
                Some(now) => self.seen.insert(path.clone(), now),
                None => self.seen.remove(&path),
            };
            if before == now {
                continue;
            }
            let cards = [&before, &now].map(|file| file.as_ref().map(|file| &file.cards));
            let cards = cards.map(|cards| cards.cloned().unwrap_or_default());
            moved.extend(cards[0].symmetric_difference(&cards[1]).cloned());
            events.push(Event::File {
                path,
                deleted: now.is_none(),
                hash: now.and_then(|file| file.hash),
            });
        }
        moved.retain(|key| self.states.contains_key(key));
        if are_courses && self.load_courses()? {
            self.schedule(None)?;
        } else if !moved.is_empty() {
            self.schedule(Some(&moved))?;
        }
        events.into_iter().for_each(&self.listener);
        Ok(result)
    }

    /// Whether this path or a folder of it is a link. What is behind one is not in the vault.
    fn is_linked(&self, path: &str) -> bool {
        let mut places = folders_above(path).chain([path]);
        places.any(|place| self.root.join(place).is_symlink())
    }

    /// A link would lead a write out of the vault, and a file cannot hold another one.
    pub(crate) fn expect_folders(&self, path: &str) -> Result<()> {
        for folder in folders_above(path) {
            let full = self.root.join(folder);
            let metadata = if_present(fs::symlink_metadata(&full).map_err(file_error(&full)))?;
            if metadata.is_some_and(|metadata| !metadata.is_dir()) {
                let reason = format!("{path}, because {folder} is a link or a file");
                return Err(Error::InvalidPath(reason));
            }
        }
        Ok(())
    }

    /// Returns what the index has of them now.
    fn index_files(&self, paths: &[String]) -> Result<Vec<Option<Seen>>> {
        let mut files = Vec::new();
        let written = self.written.take();
        for path in paths {
            let full = self.root.join(path);
            let metadata = if_shared(fs::symlink_metadata(&full).map_err(file_error(&full)))?;
            match metadata.filter(|metadata| metadata.is_file() && !self.is_linked(path)) {
                Some(_) if if_shared(self.on_disk(path))?.as_ref() != Some(path) => {
                    remove_file(&self.db, path)?;
                }
                Some(metadata) => {
                    let mtime = milliseconds(metadata.modified().map_err(file_error(&full))?);
                    let (size, written) = (metadata.len(), written.get(path).map(String::as_str));
                    if index_file(&self.db, &self.root, path, mtime, size, written, true)? {
                        self.busy.borrow_mut().insert(path.clone());
                    }
                }
                None => remove_file(&self.db, path)?,
            }
            files.push(indexed(&self.db, Some(path))?.remove(path));
        }
        Ok(files)
    }

    /// Takes the place of one whose text search is damaged. That is not checked when a vault
    /// opens, so it only shows in use. Needs the lock.
    fn new_index(&self, damaged: &Connection) -> Result<(Connection, HashMap<String, Seen>)> {
        // Another program may have made a new one already.
        if !matches!(begin(damaged), Ok(None)) {
            delete_index(&index_path(&self.dir)?)?;
        }
        open_index(&self.root, &self.dir)
    }

    /// Returns what the new index has. What of it is still to be reported is up to the caller.
    fn renew(&mut self) -> Result<HashMap<String, Seen>> {
        let _locked = self.lock.take()?;
        let renewed = self.renewed.take();
        let (index, seen) = self.new_index(renewed.as_ref().unwrap_or(&self.db))?;
        self.db = index;
        Ok(seen)
    }

    fn repaired<T>(&mut self, read: impl Fn(&Self) -> Result<T>) -> Result<T> {
        match read(self) {
            Err(Error::Index(error)) if is_damage(&error) => {
                self.renew()?;
                read(self)
            }
            result => result,
        }
    }

    /// Reads what other programs may have changed: the reviews and everything at or below these
    /// paths. The empty path is the whole vault. Returns the notes that are still being written.
    pub(crate) fn refresh(&mut self, paths: &BTreeSet<String>) -> BTreeSet<String> {
        let mut files = BTreeSet::new();
        for path in paths.iter().filter(|path| !is_review_log(path)) {
            match self.repaired(|vault| vault.files_at(path)) {
                Ok(found) => files.extend(found),
                Err(error) => eprintln!("{error}"),
            }
        }
        let files: Vec<String> = files.into_iter().collect();
        if self.read_again(|_| Ok(((), files.clone()))).is_err() {
            // A file that cannot be read does not hide the changes of the others.
            for path in &files {
                if let Err(error) = self.read_again(|_| Ok(((), vec![path.clone()]))) {
                    eprintln!("{error}");
                }
            }
        }
        if let Err(error) = self.load_reviews() {
            eprintln!("{error}");
        }
        self.busy.take()
    }

    /// The files at or below this path, also those that are gone by now.
    fn files_at(&self, path: &str) -> Result<Vec<String>> {
        // The index may have files that this vault has not seen, and the other way round.
        const BELOW: &str = "SELECT path FROM files WHERE path > ?1 AND path < ?2";
        let full = self.root.join(path);
        // `0` is the character after `/`.
        let (folder, end) = if path.is_empty() {
            (String::new(), char::MAX.to_string())
        } else {
            (format!("{path}/"), format!("{path}0"))
        };
        let mut found = vec![(path.to_owned(), 0.0, 0)];
        // Without the folder of the vault this fails, or all of its files would count as deleted.
        if path.is_empty() || fs::symlink_metadata(&full).is_ok_and(|metadata| metadata.is_dir()) {
            let result = walk(&full, &folder, &mut found, if_shared);
            if path.is_empty() {
                result?;
            } else {
                if_shared(result)?;
            }
        }
        let mut files = self.rows(BELOW, [&folder, &end], |row| row.get(0))?;
        files.extend(found.into_iter().map(|(path, ..)| path));
        let seen = self.seen.keys().filter(|seen| seen.starts_with(&folder));
        files.extend(seen.cloned());
        Ok(files)
    }

    /// Returns whether they are others than before.
    fn load_courses(&mut self) -> Result<bool> {
        const COURSES: &str = "SELECT path, title, fm FROM files
            WHERE path = 'course.md' OR path GLOB '*/course.md' ORDER BY path";
        let mut courses = self.repaired(|vault| {
            vault.rows(COURSES, [], |row| {
                let frontmatter = from_json(row, 2)?;
                let (path, title): (String, String) = (row.get(0)?, row.get(1)?);
                Ok(course_from_note(&path, &frontmatter, &title))
            })
        })?;
        courses.sort_by(|a, b| self.collator.compare(&a.title, &b.title));
        let is_changed = courses != self.courses;
        self.courses = courses;
        Ok(is_changed)
    }

    /// Replays the reviews of the cards with these keys, or all.
    fn schedule(&mut self, keys: Option<&HashSet<String>>) -> Result<()> {
        // What changed is already written, so an error would be wrong.
        self.repaired(|vault| vault.cards().map(|_| ()))?;
        let is_meant = |key: &str| keys.is_none_or(|keys| keys.contains(key));
        let rows = self.cards()?.iter().filter(|row| is_meant(&row.card.key));
        let opts: HashMap<&str, ScheduleOpts> = rows
            .map(|row| {
                (
                    row.card.key.as_str(),
                    self.schedule_opts(row.course.as_deref()),
                )
            })
            .collect();
        let without_card = self.schedule_opts(None);
        let reviews = counting_reviews(&self.log.entries).filter(|review| is_meant(&review.key));
        let states = replay(reviews, |key| *opts.get(key).unwrap_or(&without_card));
        self.states.retain(|key, _| !is_meant(key));
        self.states.extend(states);
        Ok(())
    }

    fn schedule_opts(&self, course: Option<&str>) -> ScheduleOpts {
        let course = course.and_then(|id| self.courses.iter().find(|course| course.id == id));
        schedule_opts(course, &self.tz)
    }

    /// Reads the reviews that were added to the log. Returns whether there were any.
    pub fn load_reviews(&mut self) -> Result<bool> {
        match self.log.load()? {
            Change::Nothing => return Ok(false),
            Change::Cards(keys) => self.schedule(Some(&keys))?,
            Change::Everything => self.schedule(None)?,
        }
        (self.listener)(Event::Reviews);
        Ok(true)
    }

    fn log(&mut self, lines: &str) -> Result<()> {
        // Later, an error would say that nothing was written.
        self.repaired(|vault| vault.cards().map(|_| ()))?;
        self.load_reviews()?;
        make_dir(&self.dir)?;
        self.log.append(lines)?;
        self.load_reviews()?;
        Ok(())
    }

    /// No other program adds a review between the look at the log and what `run` adds to it.
    fn with_reviews<T>(&mut self, run: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        if !self.lock.is_held {
            // The one of the vault would stay borrowed.
            let lock = self.write_lock()?;
            let _locked = lock.take()?;
            return self.locked(|vault| vault.with_reviews(run));
        }
        self.repaired(|vault| vault.cards().map(|_| ()))?;
        self.load_reviews()?;
        let unsaved = self.log.unsaved();
        if !unsaved.is_empty() {
            self.log(&unsaved)?;
        }
        run(self)
    }

    pub fn review_entries(&self) -> &[LogEntry] {
        &self.log.entries
    }

    /// None for a card without reviews.
    pub fn state(&self, key: &str) -> Option<&CardState> {
        self.states.get(key)
    }

    /// The card with this key, also if the key is from before the card had an id.
    pub fn card(&self, key: &str) -> Result<Option<&CardRow>> {
        let cards = self.cards()?;
        if let Some(row) = cards.iter().find(|row| row.card.key == key) {
            return Ok(Some(row));
        }
        let Some((temp_id, variant)) = key.split_once(':') else {
            return Ok(None);
        };
        // The text may have changed since this vault gave the id, and another program may have
        // given it.
        let assigned = self.assigned.borrow();
        let id = assigned.get(temp_id);
        let new_key = id.map(|id| format!("{id}:{variant}"));
        let given = new_key.and_then(|key| cards.iter().find(|row| row.card.key == key));
        Ok(given.or_else(|| {
            let mut cards = cards.iter();
            cards.find(|row| row.card.temp_id == temp_id && row.card.variant == variant)
        }))
    }

    pub fn to_due(&self, row: &CardRow, now: i64) -> DueCard {
        let card = self.state(&row.card.key).map(|state| &state.card);
        let opts = self.schedule_opts(row.course.as_deref());
        DueCard {
            row: row.clone(),
            state: card.map_or(State::New, |card| card.state),
            due: card.map(|card| card.due),
            reps: card.map_or(0, |card| card.reps),
            intervals: preview(card, now, &opts),
        }
    }

    /// What to study at `now`, in all of the vault or only in a course, a note or a folder.
    pub fn due(
        &self,
        now: i64,
        course: Option<&str>,
        path: Option<&str>,
        limit: usize,
    ) -> Result<Vec<DueCard>> {
        let is_below = |row: &&CardRow| {
            path.is_none_or(|path| {
                let rest = row.card.path.strip_prefix(path.trim_end_matches('/'));
                rest.is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
            })
        };
        let all: Vec<CardRef> = self.cards()?.iter().map(card_ref).collect();
        let rows: Vec<&CardRow> = self.cards()?.iter().filter(is_below).collect();
        let cards: Vec<CardRef> = rows.iter().map(|row| card_ref(row)).collect();
        let rows: HashMap<&str, &CardRow> = rows
            .into_iter()
            .map(|row| (row.card.key.as_str(), row))
            .collect();
        let (states, courses) = (&self.states, &self.courses);
        let queue = due_queue(&cards, &all, states, courses, now, &self.tz, course);
        let queue = queue.iter().take(limit);
        Ok(queue.map(|card| self.to_due(rows[card.key], now)).collect())
    }

    /// Logs a review. A card without an id gets one first.
    pub fn grade(
        &mut self,
        key: &str,
        rating: Rating,
        now: i64,
        ms: Option<u64>,
        src: &str,
    ) -> Result<DueCard> {
        self.grade_shown(key, rating, now, ms, src, Shown::default())
    }

    /// Like `grade`, but an answer that is sent again counts once, and only if the card was not graded
    /// since it was shown.
    pub fn grade_shown(
        &mut self,
        key: &str,
        rating: Rating,
        now: i64,
        ms: Option<u64>,
        src: &str,
        shown: Shown,
    ) -> Result<DueCard> {
        let not_found = || Error::NotFound(format!("the card {key}"));
        let mut row = self.card(key)?.ok_or_else(not_found)?.clone();
        if row.card.block_id.is_none() {
            let Card { path, temp_id, .. } = &row.card;
            self.ensure_ids(path, std::slice::from_ref(temp_id))?;
            let with_id = self.card(key)?.filter(|row| row.card.block_id.is_some());
            let conflict = || Error::Conflict {
                path: path.clone(),
                current: String::new(),
                hash: String::new(),
                arrived: false,
            };
            row = with_id.ok_or_else(conflict)?.clone();
        }
        let key = &row.card.key;
        // Without an id, the same answer after an error is taken for the one that failed.
        let id = shown.id.map(str::to_owned);
        let id = id.or_else(|| self.log.unsaved_review(key, rating));
        self.with_reviews(|vault| {
            if id.as_ref().is_some_and(|id| vault.review(id).is_some()) {
                return Ok(());
            }
            let card = vault.state(key).map(|state| &state.card);
            let reps = card.map_or(0, |card| card.reps);
            if shown.reps.is_some_and(|shown| shown != reps) {
                return Err(Error::Graded(key.clone()));
            }
            let at = review_time(card, now);
            vault.log(&review_line(&Review {
                id: id.unwrap_or_else(|| new_id('r', now)),
                key: key.clone(),
                rating,
                at,
                ms,
                src: Some(src.to_owned()),
            }))
        })?;
        Ok(self.to_due(&row, now))
    }

    /// Adds the reviews with new ids to the log. Returns how many there were.
    pub fn import_reviews(&mut self, reviews: &[Review]) -> Result<usize> {
        self.with_reviews(|vault| {
            let known = review_log::reviews(&vault.log.entries).map(|review| review.id.as_str());
            let known: HashSet<&str> = known.collect();
            let new = reviews.iter();
            let mut new: Vec<&Review> = new.filter(|r| !known.contains(r.id.as_str())).collect();
            new.sort_by_key(|review| review.at);
            if !new.is_empty() {
                let lines: String = new.iter().map(|review| review_line(review)).collect();
                vault.log(&lines)?;
            }
            Ok(new.len())
        })
    }

    /// Takes back the last review and returns the key of its card.
    pub fn undo(&mut self, now: i64) -> Result<Option<String>> {
        self.with_reviews(|vault| {
            let Some(last) = last_review(&vault.log.entries).cloned() else {
                return Ok(None);
            };
            vault.log(&undo_line(&new_id('u', now), &last.id, now))?;
            Ok(Some(last.key))
        })
    }

    /// Takes back the review with this id, if it still counts, and returns the key of its card.
    pub fn undo_review(&mut self, id: &str, now: i64) -> Result<Option<String>> {
        self.with_reviews(|vault| {
            let Some(key) = vault.review(id).map(|review| review.key.clone()) else {
                return Ok(None);
            };
            if counting_reviews(&vault.log.entries).any(|review| review.id == id) {
                vault.log(&undo_line(&new_id('u', now), id, now))?;
            }
            Ok(Some(key))
        })
    }

    fn review(&self, id: &str) -> Option<&Review> {
        review_log::reviews(&self.log.entries).find(|review| review.id == id)
    }

    /// Of all of the vault, or only of the cards, their reviews and the exam of one course.
    pub fn stats(&self, course: Option<&str>, now: i64) -> Result<Stats<'_>> {
        let cards = self.cards()?.iter().map(card_ref);
        let cards: Vec<CardRef> = cards.filter(|card| is_in_course(card, course)).collect();
        let courses = match course {
            None => self.courses.as_slice(),
            Some(id) => {
                let course = self.courses.iter().find(|course| course.id == id);
                course.map(std::slice::from_ref).unwrap_or_default()
            }
        };
        if course.is_none() {
            return Ok(compute_stats(&cards, &self.states, courses, now, &self.tz));
        }
        // Reviews of deleted cards have no course.
        let states = cards.iter();
        let states = states.filter_map(|card| self.states.get_key_value(card.key));
        let states = states.map(|(key, state)| (key.clone(), state.clone()));
        let states = states.collect();
        Ok(compute_stats(&cards, &states, courses, now, &self.tz))
    }

    /// Up to the last exam, but at least two weeks and at most 60 days.
    pub fn plan(&self, now: i64) -> Result<StudyPlan<'_>> {
        let today = day_of(now, &self.tz);
        let courses = self.courses.iter();
        let last = courses.filter_map(|course| days_left(course, today)).max();
        let days = last.map_or(0, |days| days + 1).clamp(14, 60) as usize;
        let cards: Vec<CardRef> = self.cards()?.iter().map(card_ref).collect();
        let (states, courses) = (&self.states, &self.courses);
        Ok(study_plan(&cards, states, courses, now, &self.tz, days))
    }

    /// The cards of all notes in the order of paths and lines.
    pub fn cards(&self) -> Result<&[CardRow]> {
        if let Some(cards) = self.cards.get() {
            return Ok(cards);
        }
        let mut cards = self.rows("SELECT data FROM cards ORDER BY path", [], |row| {
            let card: Card = from_json(row, 0)?;
            let course = course_of(&card.path, &self.courses).map(|course| course.id.clone());
            Ok(CardRow { card, course })
        })?;
        let mut paths: Vec<String> = cards.iter().map(|row| row.card.path.clone()).collect();
        paths.dedup();
        paths.sort_by(|a, b| self.compare_paths(a, b));
        let places = paths.into_iter().enumerate();
        let places: HashMap<String, usize> = places.map(|(place, path)| (path, place)).collect();
        cards.sort_by_key(|row| (places[&row.card.path], row.card.line));
        // A temporary id that another card has now no longer stands for the one that had it.
        let mut assigned = self.assigned.borrow_mut();
        for card in cards.iter().map(|row| &row.card) {
            let is_other = |id| Some(id) != card.block_id.as_ref();
            if assigned.get(&card.temp_id).is_some_and(is_other) {
                assigned.remove(&card.temp_id);
            }
        }
        // A copied note has the same ids, the first one counts.
        let mut seen = HashSet::new();
        cards.retain(|row| seen.insert(row.card.key.clone()));
        Ok(self.cards.get_or_init(|| cards))
    }

    fn rows<T>(
        &self,
        sql: &str,
        params: impl Params,
        read: impl FnMut(&Row) -> rusqlite::Result<T>,
    ) -> Result<Vec<T>> {
        let renewed = self.renewed.borrow();
        let index = renewed.as_ref().unwrap_or(&self.db);
        let mut statement = index.prepare_cached(sql)?;
        let rows = statement.query_map(params, read)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn files(&self) -> Result<Vec<FileInfo>> {
        const FILES: &str = "SELECT path, title, mtime, size, hash, (SELECT count(*) FROM cards WHERE cards.path = files.path) FROM files ORDER BY path";
        self.rows(FILES, [], |row| {
            let path: String = row.get(0)?;
            Ok(FileInfo {
                kind: FileKind::of(&path),
                path,
                title: row.get(1)?,
                mtime: row.get(2)?,
                size: row.get(3)?,
                hash: row.get(4)?,
                cards: row.get(5)?,
            })
        })
    }

    /// Puts a note before copies like `Note 2` or `Note (conflicted copy)`, also if they are of its
    /// folder.
    fn compare_paths(&self, a: &str, b: &str) -> Ordering {
        let [x, y] = [a, b].map(|path| {
            let path = strip_extension(path, "md").unwrap_or(path);
            path.replace('/', "\t")
        });
        let names = self.collator.compare(&x, &y);
        names.then_with(|| self.collator.compare(a, b))
    }

    /// The path as in the index. Ignored files and those outside of the vault have none.
    pub(crate) fn canonical(&self, path: &str) -> Result<String> {
        self.on_disk(&self.clean(path)?)
    }

    fn clean(&self, path: &str) -> Result<String> {
        // Bad zip files leave names with a backslash outside of Windows. There it separates folders
        // only if no file or folder of the path has it in its name.
        let file = path.trim_start_matches('/');
        let mut places = folders_above(file).chain([file]);
        let is_name = cfg!(not(windows))
            && places.any(|place| place.contains('\\') && self.root.join(place).exists());
        let slashes = if is_name {
            path.to_owned()
        } else {
            path.replace('\\', "/")
        };
        let names = slashes.split('/').filter(|name| !matches!(*name, "" | "."));
        let names: Vec<&str> = names.collect();
        let is_visible = |name: &&str| {
            // On Windows a drive like `C:` would replace the path in front of it.
            let first = Path::new(name).components().next();
            !is_ignored(name) && !name.contains('\0') && matches!(first, Some(Component::Normal(_)))
        };
        if names.is_empty() || !names.iter().all(is_visible) {
            return Err(Error::InvalidPath(path.to_owned()));
        }
        Ok(names.join("/"))
    }

    /// The path with the names that its folders list. On macOS and Windows `bio/cell.md` also opens
    /// `Bio/Cell.md`.
    fn on_disk(&self, path: &str) -> Result<String> {
        let mut there = path;
        while !there.is_empty() && !self.root.join(there).exists() {
            there = there.rfind('/').map_or("", |end| &there[..end]);
        }
        let real = |path: &Path| fs::canonicalize(path).map_err(file_error(path));
        if real(&self.root.join(there))? == real(&self.root)?.join(there) {
            return Ok(path.to_owned());
        }
        let mut found = String::new();
        for name in there.split('/') {
            let dir = self.root.join(&found);
            let entries = fs::read_dir(&dir).map_err(file_error(&dir))?;
            let names = entries.filter_map(|entry| entry.ok()?.file_name().into_string().ok());
            let names: Vec<String> = names.collect();
            let is_same = |other: &&String| path_key(other) == path_key(name);
            let is_listed = names.iter().any(|other| other == name);
            let other = names.iter().find(is_same).filter(|_| !is_listed);
            if !found.is_empty() {
                found.push('/');
            }
            found.push_str(other.map_or(name, String::as_str));
        }
        Ok(found + &path[there.len()..])
    }

    /// None if the note is gone, as other programs can delete it at any time.
    pub(crate) fn text(&self, path: &str) -> Result<Option<String>> {
        if_present(read_text(&self.root.join(path)))
    }

    /// With U+FFFD in place of bytes that are not valid UTF-8.
    pub fn read(&self, path: &str) -> Result<Content> {
        let bytes = self.read_raw(path).map_err(|error| match error {
            Error::NotFound(_) => Error::NotFound(path.to_owned()),
            error => error,
        })?;
        let content = String::from_utf8_lossy(&bytes).into_owned();
        let hash = hash(&content);
        Ok(Content { content, hash })
    }

    pub fn read_raw(&self, path: &str) -> Result<Vec<u8>> {
        self.bytes(&self.clean(path)?)
    }

    fn bytes(&self, path: &str) -> Result<Vec<u8>> {
        let full = self.root.join(path);
        fs::read(&full).map_err(|error| match error.kind() {
            ErrorKind::NotFound | ErrorKind::NotADirectory => Error::NotFound(path.to_owned()),
            _ => Error::File(full, error),
        })
    }

    /// The text of a note that is about to be changed, if there is one. Fails while another program
    /// writes it.
    fn source(&self, path: &str) -> Result<Option<String>> {
        self.source_at(&self.root.join(path), path, 0.0)
    }

    fn source_at(&self, full: &Path, path: &str, ahead: f64) -> Result<Option<String>> {
        let Some(file) = if_present(read_resting(full, ahead))? else {
            return Ok(None);
        };
        if !file.wait.is_zero() {
            let text = String::from_utf8_lossy(&file.content);
            let (hash, written) = (hash(&text), self.written.borrow());
            let is_own = written.get(path) == Some(&hash);
            if !is_own && !is_own_version(&self.db, path, file.mtime, &hash)? {
                return Err(unsettled(path, Some(&text), file.wait));
            }
        }
        let source = String::from_utf8(file.content);
        source
            .map(Some)
            .map_err(|_| Error::Encoding(path.to_owned()))
    }

    /// Obsidian and folder syncs do not know the lock and may write until the last moment.
    fn expect_text(&self, path: &str, text: &str) -> impl Fn(&Path, f64) -> Result<()> {
        move |full, ahead| {
            let current = self.source_at(full, path, ahead)?;
            if current.as_deref() != Some(text) {
                return Err(unsettled(path, current.as_deref(), Duration::ZERO));
            }
            Ok(())
        }
    }

    pub fn write(&mut self, path: &str, content: &str, base: Base) -> Result<Written> {
        self.save(path, content, base, None)
    }

    pub fn save(
        &mut self,
        path: &str,
        content: &str,
        base: Base,
        save: Option<&SaveId>,
    ) -> Result<Written> {
        let path = self.canonical(path)?;
        self.change_file(&path, |vault| {
            let arrived = match save {
                Some(SaveId { page, n }) => vault
                    .db
                    .prepare("SELECT 1 FROM saves WHERE page = ? AND n >= ?")?
                    .exists(params![page, n])?,
                None => false,
            };
            vault.tried(|| {
                let current = vault.source(&path)?;
                let current_hash = current.as_deref().map(hash);
                let is_base = match base {
                    Base::Any => true,
                    Base::New => current.is_none(),
                    Base::Hash(hash) => current_hash.as_deref() == Some(hash),
                };
                if arrived || !is_base {
                    return Err(Error::Conflict {
                        path: path.clone(),
                        current: current.unwrap_or_default(),
                        hash: current_hash.unwrap_or_default(),
                        arrived,
                    });
                }
                vault.replace(&path, current.as_deref(), content.as_bytes())
            })?;
            if let Some(SaveId { page, n }) = save {
                let sql = "REPLACE INTO saves VALUES (?, ?)";
                vault.db.execute(sql, params![page, n])?;
            }
            Ok(())
        })?;
        let hash = hash(content);
        Ok(Written { path, hash })
    }

    /// `find` looks for a free place when no other program can take it any more.
    pub fn write_binary(
        &mut self,
        mut find: impl FnMut(&Self) -> String,
        content: &[u8],
    ) -> Result<()> {
        self.change_files(|vault| {
            vault.tried(|| {
                let path = vault.canonical(&find(vault))?;
                vault.expect_free(&path)?;
                vault.replace(&path, None, content)?;
                Ok(((), vec![path]))
            })
        })
    }

    /// Fails with `Unsettled` if the text is no longer `before`, or if there is a file by now.
    fn replace(&self, path: &str, before: Option<&str>, after: &[u8]) -> Result<()> {
        self.expect_folders(path)?;
        let full = self.root.join(path);
        if full.is_symlink() {
            let real = |path: &Path| fs::canonicalize(path).map_err(file_error(path));
            let (root, target) = (real(&self.root)?, real(&full)?);
            let target = target.strip_prefix(root).ok().and_then(Path::to_str);
            let outside =
                || Error::InvalidPath(format!("{path}, because it leads out of the vault"));
            self.canonical(target.ok_or_else(outside)?)?;
        }
        if let Some(before) = before {
            atomic_write(&full, after, self.expect_text(path, before))?;
        } else if !write_new(&full, after, None)? {
            return Err(unsettled(path, None, Duration::ZERO));
        }
        let written = hash(&String::from_utf8_lossy(after));
        self.written.borrow_mut().insert(path.to_owned(), written);
        Ok(())
    }

    fn expect_free(&self, path: &str) -> Result<()> {
        if self.root.join(path).exists() {
            return Err(Error::InvalidPath(format!("{path} already exists")));
        }
        Ok(())
    }

    pub fn create(&mut self, path: &str, content: &str) -> Result<Written> {
        self.write(&as_note(path), content, Base::New)
    }

    /// Writes only if `change` returns another text. A note that does not exist yet is empty.
    /// `change` runs again if the note changes before it is written.
    pub fn edit(
        &mut self,
        path: &str,
        mut change: impl FnMut(&str) -> Result<String>,
    ) -> Result<Written> {
        self.edit_with(path, |_, source| change(source))
    }

    pub(crate) fn edit_with(
        &mut self,
        path: &str,
        change: impl FnMut(&Self, &str) -> Result<String>,
    ) -> Result<Written> {
        self.edit_at(|vault| vault.canonical(path), change)
    }

    /// `find` runs under the lock, where no other program can be moving the note.
    fn edit_at(
        &mut self,
        find: impl Fn(&Self) -> Result<String>,
        mut change: impl FnMut(&Self, &str) -> Result<String>,
    ) -> Result<Written> {
        self.change_files(|vault| {
            vault.tried(|| {
                let path = find(vault)?;
                let source = vault.source(&path)?;
                let text = source.as_deref().unwrap_or_default();
                let content = change(vault, text)?;
                if content != text {
                    vault.replace(&path, source.as_deref(), content.as_bytes())?;
                }
                let (hash, paths) = (hash(&content), vec![path.clone()]);
                Ok((Written { path, hash }, paths))
            })
        })
    }

    pub fn append(&mut self, path: &str, markdown: &str) -> Result<Written> {
        self.append_after(path, "", markdown)
    }

    /// `start` comes before it in a note that is new.
    pub(crate) fn append_after(
        &mut self,
        path: &str,
        start: &str,
        markdown: &str,
    ) -> Result<Written> {
        self.edit_with(path, |vault, source| {
            let eol = line_ending(source);
            let is_open = !source.is_empty() && !source.ends_with('\n');
            let markdown = markdown.replace("\r\n", "\n");
            let markdown = markdown.strip_suffix('\n').unwrap_or(&markdown);
            let markdown = markdown.replace('\n', eol);
            let start = match is_open {
                true => eol,
                false if source.is_empty() && !vault.root.join(path).exists() => start,
                false => "",
            };
            Ok(format!("{source}{start}{markdown}{eol}"))
        })
    }

    pub fn update_block(&mut self, id: &str, text: &str) -> Result<Written> {
        let not_found = || Error::NotFound(format!("^{id}"));
        let find = |vault: &Self| -> Result<Option<String>> {
            let Some(BlockPlace { path, .. }) = vault.locate_block(id)? else {
                return Ok(None);
            };
            let source = vault.source(&path)?.unwrap_or_default();
            Ok(find_block_by_id(&source, id).map(|_| path))
        };
        let find_moved = |vault: &Self| {
            if let Some(path) = find(vault)? {
                return Ok(path);
            }
            // Another program has moved it. What else it changed is still to be reported.
            let mut busy = Vec::new();
            read_changes(&vault.db, &vault.root, Some(&mut busy))?;
            if let Some(path) = find(vault)? {
                return Ok(path);
            }
            // It can be in a part that another program has not written yet.
            for note in &busy {
                vault.source(note)?;
            }
            Err(not_found())
        };
        self.edit_at(find_moved, |_, source| {
            let block = find_block_by_id(source, id).ok_or_else(not_found)?;
            Ok(replace_block_text(source, &block, text))
        })
    }

    /// Null removes a property.
    pub fn update_frontmatter(&mut self, path: &str, patch: &[(&str, Value)]) -> Result<Written> {
        self.edit(path, |source| Ok(set_frontmatter(source, patch)))
    }

    /// The permanent ids of the blocks with these temporary ones, which get one if they have none.
    pub fn ensure_ids(
        &mut self,
        path: &str,
        temp_ids: &[String],
    ) -> Result<HashMap<String, String>> {
        let path = self.canonical(path)?;
        let mut ids = HashMap::new();
        self.edit_with(&path, |vault, source| {
            loop {
                let content;
                (content, ids) = assign_ids(&path, source, temp_ids);
                let mut are_free = true;
                for id in ids.values() {
                    are_free &= vault.locate_block(id)?.is_none();
                }
                if are_free {
                    return Ok(content);
                }
            }
        })?;
        let assigned = self.assigned.get_mut();
        assigned.extend(ids.clone());
        for temp_id in temp_ids {
            if let Some(id) = assigned.get(temp_id) {
                ids.insert(temp_id.clone(), id.clone());
            }
        }
        Ok(ids)
    }

    /// The id of the item, paragraph or heading on this line, which gets one if it has none.
    pub fn ensure_block_at(&mut self, path: &str, line: usize) -> Result<String> {
        use BlockKind::{Heading, Item, Paragraph};
        let mut id = new_block_id();
        self.edit_with(path, |vault, source| {
            let block = parse_blocks(source).into_iter().find(|block| {
                matches!(block.kind, Item | Paragraph | Heading)
                    && (block.line..block.line + block.line_count).contains(&line)
            });
            let not_found = || Error::NotFound(format!("a block at line {} in {path}", line + 1));
            let block = block.ok_or_else(not_found)?;
            if let Some(known) = block.id {
                id = known;
                return Ok(source.to_owned());
            }
            while vault.locate_block(&id)?.is_some() {
                id = new_block_id();
            }
            Ok(insert_block_id(source, &block, &id))
        })?;
        Ok(id)
    }

    /// Moves a file and changes the links that would then lead to another file or nowhere.
    pub fn rename(&mut self, from: &str, to: &str) -> Result<Renamed> {
        let from = self.canonical(from)?;
        let to = match FileKind::of(&from) {
            FileKind::Note => self.target_of(&from, &as_note(to))?,
            _ => self.target_of(&from, to)?,
        };
        let (_, updated) = self.move_and_relink(&from, &to, false)?;
        Ok(Renamed { path: to, updated })
    }

    /// Like `rename` for all files in a folder at once. Returns their new paths.
    pub fn rename_folder(&mut self, from: &str, to: &str) -> Result<Vec<String>> {
        let from = self.canonical(from)?;
        let to = self.target_of(&from, to)?;
        if to.starts_with(&format!("{from}/")) {
            return Err(Error::InvalidPath(format!("{to} is inside of {from}")));
        }
        Ok(self.move_and_relink(&from, &to, true)?.0)
    }

    /// With the new spelling if it leads to `from` itself, as where only the case or the Unicode
    /// form of the name changes.
    fn target_of(&self, from: &str, to: &str) -> Result<String> {
        let to = self.clean(to)?;
        let target = self.on_disk(&to)?;
        if target == from {
            return Ok(format!("{}{}", folder_of(from), basename_of(&to)));
        }
        Ok(target)
    }

    /// The file or folder moves in one step after the links are changed, so a rename that was
    /// killed can be repeated. Returns the new paths of the moved files and of the changed notes.
    fn move_and_relink(
        &mut self,
        from: &str,
        to: &str,
        is_folder: bool,
    ) -> Result<(Vec<String>, Vec<String>)> {
        self.change_files(|vault| {
            let (full, new) = (vault.root.join(from), vault.root.join(to));
            let expect_free = || {
                if to != from && vault.on_disk(to)? == from {
                    return Ok(());
                }
                if vault.is_linked(to) {
                    return Err(Error::InvalidPath(format!("{to} is behind a link")));
                }
                // An empty folder is not shown anywhere, and another one can take its place.
                let is_empty = || fs::read_dir(&new).is_ok_and(|mut files| files.next().is_none());
                if is_folder && is_empty() {
                    return Ok(());
                }
                vault.expect_free(to)
            };
            let files: Vec<String> = if is_folder {
                let files = vault.files()?.into_iter().map(|file| file.path);
                let folder = format!("{from}/");
                files.filter(|path| path.starts_with(&folder)).collect()
            } else {
                // Fails for a folder before any link is changed.
                vault.bytes(from)?;
                vec![from.to_owned()]
            };
            if files.is_empty() || !full.exists() {
                return Err(Error::NotFound(from.to_owned()));
            }
            if vault.is_linked(from) {
                let reason = format!("{from} is a link or behind one");
                return Err(Error::InvalidPath(reason));
            }
            expect_free()?;
            // The index reads them again after the move, which is too late for an error.
            let mut found = Vec::new();
            if is_folder {
                walk(&full, &format!("{from}/"), &mut found, if_present)?;
            }
            for (path, ..) in found {
                if FileKind::of(&path) != FileKind::Note {
                    continue;
                }
                let note = vault.root.join(path);
                if_present(File::open(&note).map_err(file_error(&note)))?;
            }
            let links = LinksAfter {
                before: vault.targets("", "")?,
                after: vault.targets(from, to)?,
                from,
                to,
            };
            let relinked = |note: &str| -> Result<Relinked> {
                links.relinked(note, vault.source(note)?.unwrap_or_default())
            };
            const LINKS: &str = "SELECT path, target, markdown FROM links";
            let notes = vault.rows(LINKS, [], |row| {
                let (note, target) = (row.get_ref(0)?.as_str()?, row.get_ref(1)?.as_str()?);
                let lost = links.lost(target, row.get(2)?, note);
                Ok(lost.map(|_| note.to_owned()))
            })?;
            let notes: BTreeSet<String> = notes.into_iter().flatten().collect();
            vault.tried(|| notes.iter().try_for_each(|note| relinked(note).map(drop)))?;

            let mut written = Vec::new();
            // The vault answers nobody from here on.
            let mut patience = Patience::new(Duration::from_secs(2));
            // What has begun cannot start again. All of them rested right before, so there is
            // hardly ever something to wait for.
            let result = notes.iter().try_for_each(|note| {
                patience.insist(|| {
                    let links = relinked(note)?;
                    // The index does not know yet what another program has changed or deleted.
                    if links.after != links.before {
                        vault.replace(note, Some(&links.before), links.after.as_bytes())?;
                        written.push((note, links));
                    }
                    Ok(())
                })
            });
            let result = result.and_then(|()| {
                // Programs that do not know the lock may have taken the name since.
                expect_free()?;
                vault.create_folders(from, to)?;
                if !is_folder {
                    return patience.insist(|| vault.move_file(from, to));
                }
                fs::rename(&full, &new).map_err(file_error(&full))?;
                for path in [&new, &full] {
                    let folder = path.parent().unwrap_or(path);
                    flush_folder(folder).map_err(file_error(folder))?;
                }
                Ok(())
            });
            if let Err(error) = result {
                if full.exists() {
                    let mut patience = Patience::new(Duration::from_secs(1));
                    for (note, links) in &written {
                        // The error that stopped the rename is the one to report.
                        let _ = patience.insist(|| vault.restore(note, links));
                    }
                }
                return Err(error);
            }
            let place = |path: &String| links.moved(path).into_owned();
            let updated = written.iter().map(|(note, ..)| place(note)).collect();
            let moved: Vec<String> = files.iter().map(place).collect();
            let others = notes.into_iter().filter(|note| !is_at(note, from));
            let paths = others.chain(files).chain(moved.clone()).collect();
            Ok(((moved, updated), paths))
        })
    }

    fn restore(&self, note: &str, links: &Relinked) -> Result<()> {
        let Some(source) = self.source(note)? else {
            return Ok(());
        };
        let restored = if source == links.after {
            links.before.clone()
        } else {
            // Another program has saved something else in it since.
            relink(&source, |target, _| links.back.get(target).cloned())
        };
        if restored == source {
            return Ok(());
        }
        let full = self.root.join(note);
        atomic_write(&full, restored.as_bytes(), self.expect_text(note, &source))
    }

    /// Who could not list a folder that the file or folder comes from cannot list the new ones
    /// either.
    fn create_folders(&self, from: &str, to: &str) -> Result<()> {
        let access = |folder: &str| {
            let folder = self.root.join(folder);
            let metadata = fs::metadata(&folder).map_err(file_error(&folder))?;
            Ok(Access::of(&metadata))
        };
        let above: Vec<_> = folders_above(from).map(access).collect::<Result<_>>()?;
        let common = Access::common(&above);
        for folder in folders_above(to).map(|folder| self.root.join(folder)) {
            if folder.exists() {
                continue;
            }
            let created = match common {
                Some(like) => create_folder_like(&folder, like),
                None => create_folder(&folder),
            };
            created.map_err(file_error(&folder))?;
        }
        Ok(())
    }

    /// At no time is the file in neither place. Fails with `Unsettled` if it has to be copied while
    /// another program writes it.
    fn move_file(&self, from: &str, to: &str) -> Result<()> {
        let (full, new) = (self.root.join(from), self.root.join(to));
        if full.is_dir() {
            return Err(Error::File(full, ErrorKind::IsADirectory.into()));
        }
        // From its new place, a link could lead elsewhere.
        if full.is_symlink() {
            return self.move_copy(from, to);
        }
        // Unlike a copy, this also moves what another program saves at the same time.
        match fs::rename(&full, &new) {
            Err(error) if error.kind() == ErrorKind::CrossesDevices => {
                return self.move_copy(from, to);
            }
            result => result.map_err(file_error(&full))?,
        }
        let folders = [&new, &full].map(|path| path.parent().unwrap_or(path));
        let flushed = folders.into_iter().try_for_each(flush_folder);
        flushed.map_err(|error| {
            if !full.exists() {
                let _ = fs::rename(&new, &full);
            }
            Error::File(full, error)
        })
    }

    fn move_copy(&self, from: &str, to: &str) -> Result<()> {
        let (full, copy) = (self.root.join(from), self.root.join(to));
        let content = read_whole(&full, from)?;
        let access = fs::metadata(&full).map_err(file_error(&full))?;
        if !write_new(&copy, &content, Some(&access))? {
            return Err(Error::InvalidPath(format!("{to} already exists")));
        }
        // The original must not be gone before the copy is on the disk.
        let flushed = flush_folder(copy.parent().unwrap_or(&copy));
        let moved = flushed.map_err(file_error(&full)).and_then(|()| {
            // What another program has saved meanwhile is not in the copy.
            let current = read_whole(&full, from)?;
            if current != content {
                let current = String::from_utf8_lossy(&current);
                return Err(unsettled(from, Some(&current), Duration::ZERO));
            }
            fs::remove_file(&full).map_err(file_error(&full))
        });
        // If the file is gone all the same, the copy is the only one.
        if moved.is_err() && full.exists() {
            let _ = fs::remove_file(&copy);
        }
        moved
    }

    /// Returns the path in the trash.
    pub fn trash(&mut self, path: &str) -> Result<String> {
        let path = self.canonical(path)?;
        let (stem, extension) = split_extension(basename_of(&path));
        self.change_file(&path, |vault| {
            if !vault.root.join(&path).exists() {
                return Err(Error::NotFound(path.clone()));
            }
            vault.expect_folders(&path)?;
            let mut trash = ".trash".to_owned();
            let full = vault.root.join(&trash);
            create_folder(&full).map_err(file_error(&full))?;
            for folder in folders_above(&path) {
                trash = vault.trash_folder(&trash, folder)?;
            }
            let mut trashed = format!("{trash}/{stem}{extension}");
            let mut n = 2;
            while vault.root.join(&trashed).exists() {
                trashed = format!("{trash}/{stem} {n}{extension}");
                n += 1;
            }
            vault.tried(|| vault.move_file(&path, &trashed))?;
            Ok(trashed)
        })
    }

    /// A folder in the trash for this one that the same users may use.
    fn trash_folder(&self, parent: &str, path: &str) -> Result<String> {
        let full = self.root.join(path);
        let original = Access::of(&fs::metadata(&full).map_err(file_error(&full))?);
        let name = basename_of(path);
        let mut folder = format!("{parent}/{name}");
        let mut n = 2;
        loop {
            let full = self.root.join(&folder);
            match if_present(fs::symlink_metadata(&full).map_err(file_error(&full)))? {
                None => create_folder_like(&full, original).map_err(file_error(&full))?,
                Some(found) if found.is_dir() && Access::of(&found).is_like(&original) => {}
                Some(_) => {
                    folder = format!("{parent}/{name} {n}");
                    n += 1;
                    continue;
                }
            }
            return Ok(folder);
        }
    }

    /// Of several copies of a note the same one counts as in `cards`.
    pub fn locate_block(&self, id: &str) -> Result<Option<BlockPlace>> {
        const PLACES: &str = "SELECT path, line FROM ids WHERE bid = ?1";
        let places = self.rows(PLACES, [id], |row| {
            Ok(BlockPlace {
                path: row.get(0)?,
                line: row.get(1)?,
            })
        })?;
        Ok(places.into_iter().min_by(|a, b| {
            let paths = self.compare_paths(&a.path, &b.path);
            paths.then(a.line.cmp(&b.line))
        }))
    }

    /// Lines with words that start with those of the text, the best first. After them come lines
    /// where some of the words are only in the names of the note.
    pub fn search(&self, text: &str, limit: u32) -> Result<Vec<SearchHit>> {
        let words = search_words(text).into_iter();
        let words: Vec<String> = words.map(|word| format!("\"{word}\"*")).collect();
        if words.is_empty() {
            return Ok(Vec::new());
        }
        let (all, any) = (words.join(" "), words.join(" OR "));
        let own = format!("{{title text}} : ({all})");
        self.found(|vault| {
            let mut hits = vault.lines_with(&own, limit)?;
            let left = limit.saturating_sub(hits.len() as u32);
            if words.len() > 1 && left > 0 {
                let rest = format!("({{title text}} : ({any}) AND {all}) NOT {own}");
                hits.extend(vault.lines_with(&rest, left)?);
            }
            Ok(hits)
        })
    }

    /// Reads the text search, and once more from a new index if this one is damaged. Fails instead
    /// of waiting for a program that writes, as other requests of a server wait for the vault.
    fn found<T>(&self, find: impl Fn(&Self) -> Result<T>) -> Result<T> {
        match find(self) {
            Err(Error::Index(error)) if is_damage(&error) => {
                let _locked = self.lock.take_now()?;
                let renewed = self.renewed.borrow();
                let (index, _) = self.new_index(renewed.as_ref().unwrap_or(&self.db))?;
                drop(renewed);
                self.renewed.replace(Some(index));
                find(self)
            }
            found => found,
        }
    }

    fn lines_with(&self, query: &str, limit: u32) -> Result<Vec<SearchHit>> {
        const SEARCH: &str = "SELECT files.path, files.title, fts.rowid & 0xffffffff, bid,
                snippet(fts, 2, '[[[', ']]]', '…', 14)
            FROM fts JOIN files ON files.id = fts.rowid >> 32 WHERE fts MATCH ?1
            ORDER BY bm25(fts, 4.0, 1.0, 1.0), files.path, fts.rowid LIMIT ?2";
        self.rows(SEARCH, params![query, limit], |row| {
            Ok(SearchHit {
                path: row.get(0)?,
                title: row.get(1)?,
                line: row.get(2)?,
                block_id: row.get(3)?,
                snippet: row.get::<_, String>(4)?.replace('\u{200b}', ""),
            })
        })
    }

    /// The notes with these words next to each other in their text, as path and title.
    pub(crate) fn notes_with(&self, words: &str) -> Result<Vec<(String, String)>> {
        const NOTES: &str = "SELECT path, title FROM files
            WHERE id IN (SELECT rowid >> 32 FROM fts WHERE fts MATCH ?1) ORDER BY path";
        let phrase = search_words(words).join(" ");
        if phrase.is_empty() {
            return Ok(Vec::new());
        }
        let query = format!("text : \"{phrase}\"");
        self.found(|vault| vault.rows(NOTES, [&query], |row| Ok((row.get(0)?, row.get(1)?))))
    }

    /// The file that a link in the note `from` points to.
    pub fn resolve(&self, link: &str, from: Option<&str>) -> Result<Option<String>> {
        let lead = self.lead(link, false, from)?;
        Ok(lead.map(|(path, _)| path))
    }

    /// The same, and what follows the name of the file in the link, with its `#`.
    pub fn lead(
        &self,
        link: &str,
        is_markdown: bool,
        from: Option<&str>,
    ) -> Result<Option<(String, String)>> {
        let targets = self.targets("", "")?;
        let lead = targets.resolve(link, is_markdown, from);
        Ok(lead.map(|(path, anchor)| (path.to_owned(), anchor.to_owned())))
    }

    /// What links can point to, now or once the file or folder `from` has moved to `to`.
    fn targets(&self, from: &str, to: &str) -> Result<Targets> {
        // Like `LinksAfter::moved`.
        const PLACE: &str = "iif(substr(path || '/', 1, length(?1) + 1) = ?1 || '/',
            ?2 || substr(path, length(?1) + 1), path) AS place";
        let files = format!("SELECT {PLACE} FROM files ORDER BY place");
        // An alias of several notes belongs to the first.
        let aliases =
            format!("SELECT {PLACE}, fm FROM files WHERE fm LIKE '%alias%' ORDER BY place DESC");
        let mut targets = Targets::default();
        for path in self.rows(&files, [from, to], |row| row.get::<_, String>(0))? {
            let key = path_key(&path);
            let name = key.rsplit('/').next().unwrap_or(&key).to_owned();
            targets.paths.entry(key).or_insert_with(|| path.clone());
            targets.names.entry(name).or_default().push(path);
        }
        for (path, frontmatter) in self.rows(&aliases, [from, to], |row| {
            Ok((row.get::<_, String>(0)?, from_json(row, 1)?))
        })? {
            for alias in note_aliases(&frontmatter) {
                targets.aliases.insert(alias_key(&alias), path.clone());
            }
        }
        Ok(targets)
    }

    /// The path of the note that each alias stands for.
    pub fn aliases(&self) -> Result<HashMap<String, String>> {
        Ok(self.targets("", "")?.aliases)
    }

    /// The lines of other notes with links that point to this file.
    pub fn backlinks(&self, path: &str) -> Result<Vec<NoteLine>> {
        const LINKS: &str = "SELECT l.target, l.path, f.title, l.line, l.markdown
            FROM links l JOIN files f ON f.path = l.path WHERE l.path != ?1 ORDER BY l.path, l.line";
        let targets = self.targets("", "")?;
        let links = self.rows(LINKS, [path], |row| {
            let link = NoteLine {
                path: row.get(1)?,
                title: row.get(2)?,
                line: row.get(3)?,
                text: String::new(),
            };
            Ok((row.get::<_, String>(0)?, row.get(4)?, link))
        })?;
        let mut backlinks: Vec<NoteLine> = Vec::new();
        let mut note = (String::new(), None);
        for (target, is_markdown, mut link) in links {
            let lead = targets.resolve(&target, is_markdown, Some(&link.path));
            if lead.is_none_or(|(file, _)| file != path) {
                continue;
            }
            let last = backlinks.last();
            if last.is_some_and(|last| last.path == link.path && last.line == link.line) {
                continue;
            }
            if note.0 != link.path {
                note = (link.path.clone(), self.text(&link.path)?);
            }
            // Another program may have deleted the note a moment ago.
            let Some(text) = &note.1 else {
                continue;
            };
            let line = text.split('\n').nth(link.line);
            link.text = trim(line.unwrap_or_default()).to_owned();
            backlinks.push(link);
        }
        Ok(backlinks)
    }

    pub fn tags_of(&self, path: &str) -> Result<Vec<String>> {
        const TAGS: &str = "SELECT tags FROM files WHERE path = ?1 AND tags IS NOT NULL";
        let tags = self.rows(TAGS, [path], |row| from_json(row, 0))?;
        Ok(tags.into_iter().next().unwrap_or_default())
    }

    /// Every tag with the number of its notes, the most used first. Upper and lower case are the
    /// same tag, which is written as in the first note.
    pub fn tags(&self) -> Result<Vec<TagCount>> {
        const TAGS: &str = "SELECT tags FROM files WHERE tags IS NOT NULL ORDER BY path";
        let notes: Vec<Vec<String>> = self.rows(TAGS, [], |row| from_json(row, 0))?;
        let mut counts: Vec<TagCount> = Vec::new();
        let mut places = HashMap::new();
        for tags in notes {
            let mut counted = HashSet::new();
            for tag in tags {
                let key = tag.to_lowercase();
                if !counted.insert(key.clone()) {
                    continue;
                }
                let place = *places.entry(key).or_insert(counts.len());
                match counts.get_mut(place) {
                    Some(known) => known.count += 1,
                    None => counts.push(TagCount { tag, count: 1 }),
                }
            }
        }
        counts.sort_by_key(|tag| std::cmp::Reverse(tag.count));
        Ok(counts)
    }
}

fn card_ref(row: &CardRow) -> CardRef<'_> {
    CardRef {
        key: &row.card.key,
        course: row.course.as_deref(),
    }
}

/// What the index has of every file, or only of the one at this path.
fn indexed(index: &Connection, path: Option<&str>) -> rusqlite::Result<HashMap<String, Seen>> {
    let filter = path.map_or("", |_| "WHERE path = ?1");
    let files = format!(
        "SELECT path, hash, iif(hash IS NULL, mtime || ':' || size, NULL) FROM files {filter}"
    );
    let mut files = index.prepare_cached(&files)?;
    let files = files.query_map(params_from_iter(path), |row| {
        let seen = Seen {
            hash: row.get(1)?,
            version: row.get(2)?,
            cards: HashSet::new(),
        };
        Ok((row.get(0)?, seen))
    })?;
    let mut files: HashMap<String, Seen> = files.collect::<rusqlite::Result<_>>()?;
    let mut cards = index.prepare_cached(&format!("SELECT path, key FROM cards {filter}"))?;
    let mut cards = cards.query(params_from_iter(path))?;
    while let Some(row) = cards.next()? {
        if let Some(file) = files.get_mut(row.get_ref(0)?.as_str()?) {
            file.cards.insert(row.get(1)?);
        }
    }
    Ok(files)
}

/// What links can point to.
#[derive(Default)]
struct Targets {
    /// By their lower case letters.
    paths: HashMap<String, String>,
    /// The paths of all files with a name, in order.
    names: HashMap<String, Vec<String>>,
    aliases: HashMap<String, String>,
}

impl Targets {
    /// The file that a link in the note `from` leads to, and what follows the name in the link.
    fn resolve<'a, 'b>(
        &'a self,
        link: &'b str,
        is_markdown: bool,
        from: Option<&'a str>,
    ) -> Option<(&'a str, &'b str)> {
        // The name of a file may have a `#` itself, so as much as possible counts as its name. A
        // Markdown link is an address, where the anchor begins at the first one.
        let first = link.find('#').unwrap_or(link.len());
        let ends = link.rmatch_indices('#').map(|(at, _)| at);
        let ends = std::iter::once(link.len()).chain(ends);
        for end in ends.filter(|end| !is_markdown || *end == first) {
            let (name, anchor) = link.split_at(end);
            let is_relative = is_markdown && !name.starts_with('/');
            let name = match anchor {
                "" => without_root(name),
                _ => without_root(trim_end(name)),
            };
            if name.is_empty() {
                return from.map(|path| (path, anchor));
            }
            let note = format!("{name}.md");
            // `Cell` is a note rather than a file without an ending, `Cell.pdf` the file rather
            // than `Cell.pdf.md`.
            let files = match name.rsplit('/').next() {
                Some(last) if last.contains('.') => [name, note.as_str()],
                _ => [note.as_str(), name],
            };
            let mut files = files.into_iter();
            let path = files.find_map(|path| self.find(path, is_relative, from));
            if let Some(path) = path.or_else(|| self.aliases.get(&alias_key(name))) {
                return Some((path.as_str(), anchor));
            }
        }
        None
    }

    /// The exact path, then the same name close to the note `from`. Other programs look for the
    /// target of a Markdown link next to its note.
    fn find(&self, path: &str, is_relative: bool, from: Option<&str>) -> Option<&String> {
        let near = from.map_or("", folder_of);
        if path.split('/').any(|part| part == "..") {
            return self.paths.get(&path_key(&join(near, path)?));
        }
        let wanted = path_key(path);
        let beside = is_relative.then(|| path_key(&format!("{near}{path}")));
        let beside = beside.and_then(|path| self.paths.get(&path));
        if let Some(direct) = beside.or_else(|| self.paths.get(&wanted)) {
            return Some(direct);
        }
        let (folder, name) = wanted.rsplit_once('/').unzip();
        let is_below = |file: &&String| {
            let file = path_key(file);
            let place = file.strip_suffix(&wanted);
            folder.is_none() || place.is_some_and(|place| place.ends_with('/'))
        };
        let distance = |file: &&String| (!file.starts_with(near), file.encode_utf16().count());
        let files = self.names.get(name.unwrap_or(&wanted))?.iter();
        files.filter(is_below).min_by_key(distance)
    }
}

/// A note whose links are changed for a rename.
struct Relinked {
    before: String,
    after: String,
    /// The names and anchors that the new links have to get again if the rename fails.
    back: HashMap<String, (String, String)>,
}

/// What links have to become when the file or folder `from` moves to `to`.
struct LinksAfter<'a> {
    before: Targets,
    after: Targets,
    from: &'a str,
    to: &'a str,
}

impl LinksAfter<'_> {
    fn moved<'a>(&self, path: &'a str) -> Cow<'a, str> {
        if !is_at(path, self.from) {
            return Cow::Borrowed(path);
        }
        Cow::Owned(format!("{}{}", self.to, &path[self.from.len()..]))
    }

    /// The new path of the file that this link leads to, and the anchor of the link.
    fn lead<'a, 'b>(
        &'a self,
        link: &'b str,
        is_markdown: bool,
        note: &'a str,
    ) -> Option<(Cow<'a, str>, &'b str)> {
        let lead = self.before.resolve(link, is_markdown, Some(note));
        lead.map(|(file, anchor)| (self.moved(file), anchor))
    }

    /// The same if the link no longer leads there, or not in other programs.
    fn lost<'a, 'b>(
        &'a self,
        link: &'b str,
        is_markdown: bool,
        note: &'a str,
    ) -> Option<(Cow<'a, str>, &'b str)> {
        let place = self.moved(note);
        let now = self.after.resolve(link, is_markdown, Some(&place));
        let is_own = is_markdown && note == self.from;
        self.lead(link, is_markdown, note).filter(|(file, anchor)| {
            now != Some((file, anchor)) || is_own && self.is_near(link, file)
        })
    }

    /// Fermate still finds a file in the new folder of the note by the old path, but other programs
    /// need the one from there.
    fn is_near(&self, link: &str, file: &str) -> bool {
        let (old, new) = (folder_of(self.from), folder_of(self.to));
        let name = link.split('#').next().unwrap_or_default();
        let was_exact = file == name || file.strip_prefix(old) == Some(name);
        old != new && !new.is_empty() && file.starts_with(new) && was_exact
    }

    fn relinked(&self, note: &str, before: String) -> Result<Relinked> {
        let place = &*self.moved(note);
        let (mut targets, mut leads) = (Vec::new(), Vec::new());
        let after = relink(&before, |target, is_markdown| {
            targets.push(target.to_owned());
            let lead = self.lead(target, is_markdown, note);
            leads.push(lead.map(|(file, anchor)| (file.into_owned(), anchor.to_owned())));
            let (lead, anchor) = self.lost(target, is_markdown, note)?;
            let lead = &*lead;
            if is_markdown {
                // Other programs take the path as relative to the note.
                return Some((relative(lead, place), anchor.to_owned()));
            }
            let path = strip_extension(lead, "md").unwrap_or(lead);
            let names = [basename_of(path), path, lead];
            let leads_there = |name: &&&str| {
                let link = format!("{name}{anchor}");
                self.after.resolve(&link, false, Some(place)) == Some((lead, anchor))
            };
            // If the rename is killed before the file moves, the next one takes the file that the
            // link leads to until then for the right one.
            let is_safe = |name: &&&str| {
                let link = format!("{name}{anchor}");
                let until_then = self.lead(&link, false, note);
                leads_there(name) && until_then.is_none_or(|(file, _)| file == lead)
            };
            let name = names.iter().find(is_safe);
            let name = name.or_else(|| names[1..].iter().find(leads_there));
            Some((name.unwrap_or(&path).to_string(), anchor.to_owned()))
        });
        let mut now = Vec::new();
        let mut back = HashMap::new();
        relink(&after, |target, is_markdown| {
            let i = now.len();
            if let Some(Some((_, anchor))) = leads.get(i)
                && targets[i] != target
                && let Some(name) = targets[i].strip_suffix(anchor)
            {
                back.insert(target.to_owned(), (name.to_owned(), anchor.clone()));
            }
            let lead = self.after.resolve(target, is_markdown, Some(place));
            now.push(lead.map(|(file, anchor)| (file.to_owned(), anchor.to_owned())));
            None
        });
        // A link that is gone would move the ones after it.
        let mut both = leads.iter().zip(&now);
        if now.len() != leads.len() || both.any(|(lead, now)| lead.is_some() && lead != now) {
            let error = format!("{} would break a link in {note}", self.to);
            return Err(Error::InvalidPath(error));
        }
        Ok(Relinked {
            before,
            after,
            back,
        })
    }
}

/// Whether this is the path of a file or folder or of something in it.
fn is_at(path: &str, place: &str) -> bool {
    let rest = path.strip_prefix(place);
    rest.is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// With the `/` at its end, or empty.
fn folder_of(path: &str) -> &str {
    &path[..path.rfind('/').map_or(0, |at| at + 1)]
}

fn basename_of(path: &str) -> &str {
    &path[folder_of(path).len()..]
}

/// From the outermost to the one that the file is in.
fn folders_above(path: &str) -> impl Iterator<Item = &str> {
    path.match_indices('/').map(|(end, _)| &path[..end])
}

/// The path to a file as seen from the folder of a note.
fn relative(path: &str, note: &str) -> String {
    let folder = folder_of(note);
    let parts = folder.split_inclusive('/').zip(path.split_inclusive('/'));
    let same = parts.take_while(|(a, b)| a == b).map(|(a, _)| a.len());
    let same: usize = same.sum();
    "../".repeat(folder[same..].matches('/').count()) + &path[same..]
}

/// The file that a relative path leads to from a folder, unless that is outside of the vault.
fn join(folder: &str, path: &str) -> Option<String> {
    let mut parts = Vec::new();
    for part in folder.split('/').chain(path.split('/')) {
        match part {
            "" | "." => {}
            ".." => drop(parts.pop()?),
            _ => parts.push(part),
        }
    }
    let is_file = !parts.is_empty() && !path.ends_with('/');
    is_file.then(|| parts.join("/"))
}

fn without_root(path: &str) -> &str {
    let relative = path.strip_prefix("./").or(path.strip_prefix('/'));
    relative.unwrap_or(path)
}

/// Aliases are found without extension and in any case.
fn alias_key(name: &str) -> String {
    let name = strip_extension(name, "md").unwrap_or(name);
    path_key(without_root(name))
}

/// Names are found in any case, and with letters whose accents are separate, as macOS may write
/// them.
fn path_key(path: &str) -> String {
    nfc(path).to_lowercase()
}

fn note_aliases(frontmatter: &Map<String, Value>) -> Vec<String> {
    let property = |name: &str| frontmatter.get(name).filter(|value| !value.is_null());
    let names: Vec<String> = match property("aliases").or_else(|| property("alias")) {
        Some(Value::Array(names)) => names.iter().filter_map(to_js_string).collect(),
        Some(Value::String(names)) => names.split(',').map(str::to_owned).collect(),
        _ => Vec::new(),
    };
    let names = names.iter().map(|name| trim(name));
    let names = names.filter(|name| !name.is_empty());
    names.map(str::to_owned).collect()
}

/// SQLite splits text only between words, so every character of Chinese and Japanese becomes one.
fn for_search(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    for c in nfc(text).chars() {
        if is_unspaced(c) {
            result.extend(['\u{200b}', c, '\u{200b}']);
        } else {
            result.push(c);
        }
    }
    result
}

fn search_words(text: &str) -> Vec<String> {
    let is_in_word =
        |c: char| matches!(c, '_' | '\u{200b}') || is_letter_or_number(c) || is_mark(c);
    let text = for_search(text);
    let words = text.split(|c| !is_in_word(c));
    let words = words.filter(|word| word.contains(is_letter_or_number));
    words.map(str::to_owned).collect()
}

/// Keeps other programs from writing. Its databases never have any content, so a sync has no reason
/// to replace them.
pub(crate) struct WriteLock {
    turn: Connection,
    lock: Connection,
    /// Whoever uses the vault has the lock already.
    is_held: bool,
}

/// How long to wait for another program.
const PATIENCE: Duration = Duration::from_secs(60);

impl WriteLock {
    pub(crate) fn open(dir: &Path) -> Result<Self> {
        let open = |name| -> Result<Connection> {
            let path = dir.join(name);
            // Any content is damage, unless a link leads to another file or the file has another
            // name. Without the file, programs that have it open would no longer share the lock.
            let is_damaged =
                |file: fs::Metadata| file.is_file() && file.len() > 0 && !has_other_names(&file);
            if fs::symlink_metadata(&path).is_ok_and(is_damaged) {
                File::create(&path).map_err(file_error(&path))?;
            }
            let db = Connection::open(&path)?;
            // SQLite would give the lock of a read-only file to several programs at once.
            if db.is_readonly("main")? {
                return Err(Error::File(path, ErrorKind::PermissionDenied.into()));
            }
            db.busy_timeout(PATIENCE)?;
            db.execute_batch("PRAGMA journal_mode = MEMORY")?;
            Ok(db)
        };
        Ok(Self {
            turn: open("turn.db")?,
            lock: open("lock.db")?,
            is_held: false,
        })
    }

    /// Only the one that has the turn waits for the lock, or a program that writes without a break
    /// would leave no gap for it. None if the lock is held already.
    pub(crate) fn take(&self) -> rusqlite::Result<Option<Transaction<'_>>> {
        if self.is_held {
            return Ok(None);
        }
        let _turn = Transaction::new_unchecked(&self.turn, TransactionBehavior::Immediate)?;
        Transaction::new_unchecked(&self.lock, TransactionBehavior::Immediate).map(Some)
    }

    /// Like `take`, but fails if another program has the lock.
    pub(crate) fn take_now(&self) -> rusqlite::Result<Option<Transaction<'_>>> {
        if self.is_held {
            return Ok(None);
        }
        self.lock.busy_timeout(Duration::ZERO)?;
        let locked = Transaction::new_unchecked(&self.lock, TransactionBehavior::Immediate);
        self.lock.busy_timeout(PATIENCE)?;
        locked.map(Some)
    }
}

/// Something like `git clean` can delete the folder at any time.
fn make_dir(dir: &Path) -> Result<()> {
    // Not `create_dir_all`, which would make a vault of any mistyped path.
    match fs::create_dir(dir) {
        Err(error) if error.kind() != ErrorKind::AlreadyExists => {
            let root = dir.parent().unwrap_or(dir);
            Err(Error::File(root.to_owned(), error))
        }
        _ => Ok(()),
    }
}

/// Also reads the files that changed since the last time. Without the lock, a damaged index could
/// be replaced by another program right before it is deleted here.
fn open_index(root: &Path, dir: &Path) -> Result<(Connection, HashMap<String, Seen>)> {
    make_dir(dir)?;
    let mut is_rebuilt = false;
    loop {
        let path = index_path(dir)?;
        match read_index(&path, root) {
            Ok(Some(index)) => return Ok(index),
            Ok(None) => {}
            Err(Error::Index(error)) if !is_rebuilt && is_damage(&error) => {
                is_rebuilt = true;
                delete_index(&path)?;
            }
            Err(error) => return Err(error),
        }
    }
}

fn index_path(dir: &Path) -> Result<PathBuf> {
    own_file(dir, "index.db").map_err(file_error(dir))
}

fn delete_index(path: &Path) -> Result<()> {
    for end in ["-wal", "-shm", ""] {
        let mut file = path.to_owned().into_os_string();
        file.push(end);
        let file = PathBuf::from(file);
        if_present(fs::remove_file(&file).map_err(file_error(&file)))?;
    }
    Ok(())
}

fn is_damage(error: &rusqlite::Error) -> bool {
    // `Unknown` is SQLITE_ERROR, as for a missing table. Values of a wrong type have no code.
    use ErrorCode::{ConstraintViolation, DatabaseCorrupt, NotADatabase, Unknown};
    matches!(
        error.sqlite_error_code(),
        None | Some(ConstraintViolation | DatabaseCorrupt | NotADatabase | Unknown)
    )
}

/// None if the index was replaced meanwhile.
fn read_index(path: &Path, root: &Path) -> Result<Option<(Connection, HashMap<String, Seen>)>> {
    // The own check of the text search is left out, as it takes several times as long as all others.
    const FIND_DAMAGE: &str = "SELECT 1 FROM pragma_table_list t, pragma_integrity_check(t.name) c
        WHERE t.schema = 'main' AND t.type <> 'virtual' AND c.integrity_check <> 'ok'";
    // In a copy that a sync makes during a write, one table can be older than another.
    const FIND_MIXED: &str = "SELECT 1 FROM (SELECT DISTINCT path FROM cards
            UNION ALL SELECT DISTINCT path FROM links UNION ALL SELECT DISTINCT path FROM ids)
            WHERE path NOT IN (SELECT path FROM files)
        UNION ALL SELECT 1 FROM (SELECT DISTINCT id >> 32 AS id FROM fts_docsize)
            WHERE id NOT IN (SELECT id FROM files)
        UNION ALL SELECT 1 FROM files WHERE kind = 'note' AND NOT EXISTS (SELECT 1 FROM fts_docsize
            WHERE id BETWEEN files.id << 32 AND (files.id + 1 << 32) - 1)";
    let db = Connection::open(path)?;
    // Waiting for the disk would take longer than writing the note. Others could not read once
    // changes spill to the disk before the commit.
    db.execute_batch(
        "PRAGMA busy_timeout = 60000; PRAGMA synchronous = OFF; PRAGMA cache_spill = OFF",
    )?;
    expect_none(&db, FIND_DAMAGE)?;
    // The files of the other mode, WAL, would be taken for those of an index that a sync puts here.
    // This fails without waiting when another program uses the index in the other mode, which works
    // as well.
    let _ = db.execute_batch("PRAGMA journal_mode = DELETE");
    let Some(index) = begin(&db)? else {
        return Ok(None);
    };
    // Unlike the others, this one cannot be read from the notes again, so another version keeps it.
    index.execute_batch("CREATE TABLE IF NOT EXISTS saves (page TEXT PRIMARY KEY, n INTEGER)")?;
    // Deleting the file instead would take it from another program that has it open.
    if index.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))? != SCHEMA {
        for table in ["files", "ids", "links", "cards", "fts", "reviews"] {
            index.execute_batch(&format!("DROP TABLE IF EXISTS {table}"))?;
        }
        index.execute_batch(TABLES)?;
        index.pragma_update(None, "user_version", SCHEMA)?;
    }
    expect_readable(&index)?;
    expect_none(&index, FIND_MIXED)?;
    let seen = read_changes(&index, root, None)?;
    commit(index)?;
    Ok(Some((db, seen)))
}

fn expect_none(index: &Connection, damage: &str) -> rusqlite::Result<()> {
    if index.prepare(damage)?.exists([])? {
        let error = rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT);
        return Err(rusqlite::Error::SqliteFailure(error, None));
    }
    Ok(())
}

/// Damage inside of a text breaks no rule of SQLite.
fn expect_readable(index: &Connection) -> rusqlite::Result<()> {
    let mut cards = index.prepare("SELECT data FROM cards")?;
    let mut cards = cards.query([])?;
    while let Some(row) = cards.next()? {
        from_json::<Card>(row, 0)?;
    }
    let mut notes = index.prepare("SELECT title, fm, tags FROM files WHERE kind = 'note'")?;
    let mut notes = notes.query([])?;
    while let Some(row) = notes.next()? {
        row.get_ref(0)?.as_str()?;
        from_json::<IgnoredAny>(row, 1)?;
        from_json::<Vec<String>>(row, 2)?;
    }
    Ok(())
}

/// `busy` gets the notes that another program is writing. The index keeps what it has of them if a
/// part is missing, or their cards would be gone meanwhile.
fn read_changes(
    index: &Connection,
    root: &Path,
    mut busy: Option<&mut Vec<String>>,
) -> Result<HashMap<String, Seen>> {
    let mut found = Vec::new();
    walk(root, "", &mut found, if_shared)?;
    let mut known: HashMap<String, (f64, u64)> = index
        .prepare("SELECT path, mtime, size FROM files")?
        .query_map([], |row| Ok((row.get(0)?, (row.get(1)?, row.get(2)?))))?
        .collect::<rusqlite::Result<_>>()?;
    for (path, mtime, size) in found {
        if known.remove(&path) != Some((mtime, size))
            && index_file(index, root, &path, mtime, size, None, busy.is_some())?
            && let Some(busy) = &mut busy
        {
            busy.push(path);
        }
    }
    for path in known.keys() {
        remove_file(index, path)?;
    }
    Ok(indexed(index, None)?)
}

/// None if another file is in the place of the index.
fn begin(db: &Connection) -> rusqlite::Result<Option<Transaction<'_>>> {
    let index = Transaction::new_unchecked(db, TransactionBehavior::Immediate)?;
    // Changes nothing, but SQLite looks for the file only at the first change.
    match index.execute_batch("PRAGMA application_id = 0") {
        Err(error) if error.sqlite_extended_error_code() == Some(SQLITE_READONLY_DBMOVED) => {
            Ok(None)
        }
        result => result.map(|()| Some(index)),
    }
}

/// After a sync has replaced the index, SQLite takes the journal for one of the new file, so a
/// program that reads this one deletes it. The changes are in the index by then, only the journal is
/// gone before the commit could delete it.
fn commit(index: Transaction) -> rusqlite::Result<()> {
    match index.commit() {
        Err(error) if error.sqlite_extended_error_code() == Some(SQLITE_IOERR_DELETE_NOENT) => {
            Ok(())
        }
        result => result,
    }
}

pub(crate) fn is_ignored(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules"
}

/// The extension has its dot, or is empty.
pub(crate) fn split_extension(path: &str) -> (&str, &str) {
    match path.rsplit_once('.') {
        Some((stem, end)) if !end.is_empty() && !end.contains('/') => path.split_at(stem.len()),
        _ => (path, ""),
    }
}

fn as_note(path: &str) -> String {
    match FileKind::of(path) {
        FileKind::Note => path.to_owned(),
        _ => format!("{path}.md"),
    }
}

fn is_course(path: &str) -> bool {
    path == "course.md" || path.ends_with("/course.md")
}

/// How long nobody may have written a file for its text to count as whole. Other programs empty a
/// file first and write the text a moment later, a long one in parts.
pub(crate) const REST: Duration = Duration::from_millis(200);

struct Resting {
    content: Vec<u8>,
    mtime: f64,
    /// How long the file still has to rest. A time far in the future says nothing.
    wait: Duration,
}

/// `ahead` is how many milliseconds the clock of the disk is ahead of the one here.
fn read_resting(path: &Path, ahead: f64) -> Result<Resting> {
    let read = || {
        let mut file = File::open(path)?;
        let mut content = Vec::new();
        file.read_to_end(&mut content)?;
        Ok((content, file.metadata()?.modified()?))
    };
    let (content, modified) = read().map_err(file_error(path))?;
    let (rest, mtime) = (REST.as_millis() as f64, milliseconds(modified));
    let age = milliseconds(SystemTime::now()) + ahead - mtime;
    let wait = if age.abs() < rest {
        Duration::from_millis((rest - age) as u64 + 10)
    } else {
        Duration::ZERO
    };
    Ok(Resting {
        content,
        mtime,
        wait,
    })
}

/// Fails while another program writes the file, which is `path` in the vault.
fn read_whole(full: &Path, path: &str) -> Result<Vec<u8>> {
    let file = read_resting(full, 0.0)?;
    if !file.wait.is_zero() {
        let current = String::from_utf8_lossy(&file.content);
        return Err(unsettled(path, Some(&current), file.wait));
    }
    Ok(file.content)
}

/// Who may read and write the file stays the same as for the one it replaces. Changes nothing if
/// `check` fails, which looks at the file once the content is on the disk.
fn atomic_write(
    path: &Path,
    content: &[u8],
    check: impl Fn(&Path, f64) -> Result<()>,
) -> Result<()> {
    // A link stays one, and the file it leads to gets the text.
    let is_link = path.is_symlink();
    let file = if is_link {
        fs::canonicalize(path).map_err(file_error(path))?
    } else {
        path.to_owned()
    };
    let path = file.as_path();
    let old = if_present(fs::metadata(path).map_err(file_error(path)))?;
    let replaced = name_beside(path);
    let written = write_beside(path, content, old.as_ref(), |temporary, ahead| {
        // Some file systems have no hard links, and then the first look has to do.
        let _ = fs::hard_link(path, &replaced);
        check(path, ahead)?;
        fs::rename(temporary, path).map_err(file_error(path))?;
        if replaced.exists()
            && let Err(error) = check(&replaced, ahead)
        {
            // SMB under Linux cannot open a file by another name while a program has it open.
            if matches!(error, Error::File(..)) && is_resting(&replaced)? {
                return Ok(true);
            }
            // A program that opened the file right before goes on writing to the old one, so that
            // one gets its place back.
            fs::rename(&replaced, path).map_err(file_error(path))?;
            return Err(error);
        }
        Ok(true)
    });
    let _ = fs::remove_file(&replaced);
    written?;
    if is_link {
        // Callers only know the folder of the link.
        let dir = path.parent().unwrap_or(path);
        flush_folder(dir).map_err(file_error(dir))?;
    }
    Ok(())
}

/// Whether nobody adds to a file that cannot be read.
fn is_resting(path: &Path) -> Result<bool> {
    let size = || fs::metadata(path).map(|file| file.len());
    let before = size().map_err(file_error(path))?;
    std::thread::sleep(REST);
    Ok(size().map_err(file_error(path))? == before)
}

/// Changes nothing and returns false if there is a file already, also one that another program adds
/// at the last moment.
pub(crate) fn write_new(path: &Path, content: &[u8], like: Option<&Metadata>) -> Result<bool> {
    write_beside(path, content, like, |temporary, _| {
        let is_linked = fs::hard_link(temporary, path).is_ok();
        // Some file systems have no hard links.
        if !is_linked && fs::symlink_metadata(path).is_err() {
            fs::rename(temporary, path).map_err(file_error(path))?;
            return Ok(true);
        }
        Ok(is_linked)
    })
}

fn name_beside(path: &Path) -> PathBuf {
    path.with_file_name(format!(".{:016x}.tmp", fastrand::u64(..)))
}

/// `place` gets a file with the content that is on the disk, and how many milliseconds its clock is
/// ahead. It is newer than `like`, and the same users may read and write it.
fn write_beside(
    path: &Path,
    content: &[u8],
    like: Option<&Metadata>,
    place: impl FnOnce(&Path, f64) -> Result<bool>,
) -> Result<bool> {
    let dir = path.parent().unwrap_or(path);
    let temporary = name_beside(path);
    let write = || {
        create_folder(dir)?;
        let mut file = create_like(&temporary, like)?;
        file.write_all(content)?;
        let modified = file.metadata()?.modified()?;
        let ahead = milliseconds(modified) - milliseconds(SystemTime::now());
        // It is whole, and who does not have it from the index sees that by its time. The clock of a
        // disk goes in steps of up to 16 ms. A folder sync keeps the newer file, so it is not older
        // than the one it replaces.
        let rested = modified - REST - Duration::from_millis(20);
        let replaced = like.and_then(|like| like.modified().ok());
        let next = replaced.map(|replaced| replaced + Duration::from_millis(1));
        // Only its owner can set the time of a file, and some file systems cannot at all.
        let _ = file.set_modified(next.map_or(rested, |next| next.max(rested)));
        file.sync_all()?;
        Ok(ahead)
    };
    let written = write().map_err(file_error(path));
    let placed = written.and_then(|ahead| place(&temporary, ahead));
    let _ = fs::remove_file(&temporary);
    placed
}

/// Deletes what a program that was killed while it wrote left behind. One that still writes takes
/// no hour. If this fails the file takes up space, but does no harm.
fn remove_leftover(entry: &fs::DirEntry, name: &str) {
    let number = name.strip_prefix('.').and_then(|n| n.strip_suffix(".tmp"));
    let is_hex = |n: &str| n.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    let is_ours = number.is_some_and(|n| n.len() == 16 && is_hex(n));
    let age = || {
        let file = entry.metadata().ok().filter(fs::Metadata::is_file)?;
        file.modified().ok()?.elapsed().ok()
    };
    if is_ours && age().is_some_and(|age| age.as_secs() > 3600) {
        let _ = fs::remove_file(entry.path());
    }
}

/// Until a folder is on the disk, a power cut can take what is new in it, or bring back the file
/// that was replaced.
pub(crate) fn flush_folder(folder: &Path) -> io::Result<()> {
    use ErrorKind::{InvalidInput, IsADirectory, PermissionDenied, Unsupported};
    use ErrorKind::{NotADirectory, NotFound};
    match File::open(folder).and_then(|folder| folder.sync_all()) {
        Err(error) => match error.kind() {
            // Windows and some file systems cannot do this.
            InvalidInput | IsADirectory | PermissionDenied | Unsupported => Ok(()),
            // One that is gone does not need it.
            NotADirectory | NotFound => Ok(()),
            _ => Err(error),
        },
        flushed => flushed,
    }
}

/// Also makes the folders above, all with their names on the disk.
fn create_folder(folder: &Path) -> io::Result<()> {
    let missing = folder.ancestors().take_while(|folder| !folder.exists());
    let parents: Vec<&Path> = missing.filter_map(Path::parent).collect();
    fs::create_dir_all(folder)?;
    parents.into_iter().try_for_each(flush_folder)
}

/// The path, modification time and size of every file. Names that are not valid UTF-8 are left out,
/// and private folders of other users, which are an error with `if_present`.
fn walk(
    dir: &Path,
    prefix: &str,
    files: &mut Vec<(String, f64, u64)>,
    attempt: fn(Result<()>) -> Result<Option<()>>,
) -> Result<()> {
    for entry in fs::read_dir(dir).map_err(file_error(dir))? {
        let entry = entry.map_err(file_error(dir))?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if is_ignored(&name) {
            remove_leftover(&entry, &name);
            continue;
        }
        let (full, path) = (entry.path(), format!("{prefix}{name}"));
        let kind = entry.file_type().map_err(file_error(&full))?;
        if kind.is_dir() {
            attempt(walk(&full, &format!("{path}/"), files, attempt))?;
        } else if kind.is_file() {
            let Some(metadata) = if_present(entry.metadata().map_err(file_error(&full)))? else {
                continue;
            };
            let modified = metadata.modified().map_err(file_error(&full))?;
            files.push((path, milliseconds(modified), metadata.len()));
        }
    }
    Ok(())
}

/// The same float as `mtimeMs` in Node.
fn milliseconds(time: SystemTime) -> f64 {
    let since = time.duration_since(UNIX_EPOCH).unwrap_or_default();
    since.as_secs() as f64 * 1000.0 + f64::from(since.subsec_nanos()) / 1_000_000.0
}

fn remove_file(index: &Connection, path: &str) -> rusqlite::Result<()> {
    let mut id = index.prepare_cached("SELECT id FROM files WHERE path = ?1")?;
    let id: Option<i64> = id.query_row([path], |row| row.get(0)).optional()?;
    let Some(id) = id else {
        return Ok(());
    };
    // Finding the rows by path would read the text of every note.
    const TEXT: &str = "DELETE FROM fts WHERE rowid BETWEEN ?1 << 32 AND (?1 + 1 << 32) - 1";
    index.prepare_cached(TEXT)?.execute([id])?;
    for table in ["files", "ids", "links", "cards"] {
        let sql = format!("DELETE FROM {table} WHERE path = ?1");
        index.prepare_cached(&sql)?.execute([path])?;
    }
    Ok(())
}

/// Whether Fermate has written this version, which is whole at once then. Programs that share the index
/// know that of each other.
fn is_own_version(
    index: &Connection,
    path: &str,
    mtime: f64,
    hash: &str,
) -> rusqlite::Result<bool> {
    const OWN: &str = "SELECT 1 FROM files WHERE path = ?1 AND own AND mtime = ?2 AND hash = ?3";
    index
        .prepare_cached(OWN)?
        .exists(params![path, mtime, hash])
}

/// Whether the index has something of the note that is not in this version.
fn is_less(
    index: &Connection,
    path: &str,
    size: usize,
    note: &ParsedNote,
    cards: &[Card],
) -> rusqlite::Result<bool> {
    const LONGER: &str = "SELECT 1 FROM files WHERE path = ?1 AND size > ?2";
    const PARTS: &str = "SELECT key FROM cards WHERE path = ?1
        UNION ALL SELECT target FROM links WHERE path = ?1";
    if index.prepare_cached(LONGER)?.exists(params![path, size])? {
        return Ok(true);
    }
    let parts = cards.iter().map(|card| card.key.as_str());
    let links = note.links.iter().map(|link| link.target.as_str());
    let parts: HashSet<&str> = parts.chain(links).collect();
    let mut known = index.prepare_cached(PARTS)?;
    let mut known = known.query([path])?;
    while let Some(row) = known.next()? {
        if !parts.contains(row.get_ref(0)?.as_str()?) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Parses a file unless the index has it already. `written` is the hash of what this vault has just
/// written there. Returns whether it has to be read again, as another program is writing it. With
/// `waits`, the index keeps what it has of such a note if a part is missing.
fn index_file(
    index: &Connection,
    root: &Path,
    path: &str,
    mtime: f64,
    size: u64,
    written: Option<&str>,
    waits: bool,
) -> Result<bool> {
    const SAME: &str =
        "UPDATE files SET mtime = ?2, size = ?3, own = ?5 WHERE path = ?1 AND hash IS ?4";
    const FILE: &str = "INSERT INTO files VALUES (NULL, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)";
    const TEXT: &str = "INSERT INTO fts(rowid, title, context, text, bid)
        VALUES (?1 << 32 | ?2, ?3, ?4, ?5, ?6)";
    let kind = FileKind::of(path);
    let file = match kind {
        FileKind::Note => if_shared(read_resting(&root.join(path), 0.0))?,
        _ => None,
    };
    let text = |file: &Resting| String::from_utf8_lossy(&file.content).into_owned();
    let source = file.as_ref().map(text);
    let hash = source.as_deref().map(hash);
    let (mut is_own, mut is_busy) = (false, false);
    if let (Some(file), Some(hash)) = (&file, hash.as_deref()) {
        is_own = written == Some(hash) || is_own_version(index, path, file.mtime, hash)?;
        is_busy = waits && !is_own && !file.wait.is_zero();
    }
    let is_known = params![path, mtime, size, hash, is_own];
    if index.prepare_cached(SAME)?.execute(is_known)? > 0 {
        return Ok(is_busy);
    }
    if kind != FileKind::Note {
        remove_file(index, path)?;
        let name = path.rsplit('/').next().map(nfc);
        let kind = if kind == FileKind::Pdf {
            "pdf"
        } else {
            "asset"
        };
        let none = None::<String>;
        let row = params![path, kind, name, mtime, size, none, none, none, false];
        index.prepare_cached(FILE)?.execute(row)?;
        return Ok(false);
    }
    let Some(source) = source else {
        remove_file(index, path)?;
        return Ok(false);
    };
    let note = parse_note(path, &source);
    let cards = cards_from_note(path, &note);
    if is_busy && is_less(index, path, source.len(), &note, &cards)? {
        return Ok(true);
    }
    remove_file(index, path)?;
    let frontmatter = json!(note.frontmatter).to_string();
    let tags = json!(note.tags).to_string();
    index.prepare_cached(FILE)?.execute(params![
        path,
        "note",
        note.title,
        mtime,
        size,
        hash,
        frontmatter,
        tags,
        is_own
    ])?;
    let file = index.last_insert_rowid();

    let mut insert_id = index.prepare_cached("INSERT INTO ids VALUES (?1, ?2, ?3)")?;
    let mut insert_text = index.prepare_cached(TEXT)?;
    let mut names = vec![note.title.clone(), basename(path).to_owned()];
    names.extend(note_aliases(&note.frontmatter));
    let mut seen = HashSet::new();
    names.retain(|name| seen.insert(name.clone()));
    let names = names.join("\n");
    let above = for_search(&shortened(&names, 500));
    let names = for_search(&names);
    let mut texts: Vec<(usize, &str, Option<&str>)> = Vec::new();
    for block in &note.blocks {
        if let Some(id) = &block.id {
            insert_id.execute(params![id, path, block.line])?;
        }
        let text = match block.kind {
            BlockKind::Code | BlockKind::Math => &source[block.start..block.end],
            _ => block.text.as_str(),
        };
        if !trim(text).is_empty() && !is_only_id(text) {
            texts.push((block.line, text, block.id.as_deref()));
        }
    }
    if texts.is_empty() {
        texts.push((0, "", None));
    }
    for (i, (line, text, id)) in texts.into_iter().enumerate() {
        let (title, context) = if i == 0 { (&*names, "") } else { ("", &*above) };
        insert_text.execute(params![file, line, title, context, for_search(text), id])?;
    }
    let mut insert_link = index.prepare_cached("INSERT INTO links VALUES (?1, ?2, ?3, ?4, ?5)")?;
    for link in &note.links {
        insert_link.execute(params![
            path,
            link.target,
            link.line,
            link.embed,
            link.is_markdown
        ])?;
    }
    let mut insert_card = index.prepare_cached("INSERT INTO cards VALUES (?1, ?2, ?3)")?;
    for card in cards {
        insert_card.execute(params![card.key, path, json!(card).to_string()])?;
    }
    Ok(is_busy)
}

/// Such a line belongs to the code or table above.
fn is_only_id(text: &str) -> bool {
    let id = trim(text).strip_prefix('^');
    let is_id = |id: &str| id.bytes().all(|b| b == b'-' || b.is_ascii_alphanumeric());
    id.is_some_and(|id| !id.is_empty() && is_id(id))
}

fn hash(text: &str) -> String {
    let digest = Sha1::digest(text);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// With U+FFFD in place of bytes that are not valid UTF-8.
fn read_text(path: &Path) -> Result<String> {
    let bytes = fs::read(path).map_err(file_error(path))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn from_json<T: DeserializeOwned>(row: &Row, column: usize) -> rusqlite::Result<T> {
    let text = row.get_ref(column)?.as_str()?;
    let invalid =
        |error| rusqlite::Error::FromSqlConversionFailure(column, Type::Text, Box::new(error));
    serde_json::from_str(text).map_err(invalid)
}
