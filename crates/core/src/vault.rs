//! A folder of notes and the index that finds them. The index is a cache in the format of the
//! TypeScript core, so both can use the one of the other.

use std::cell::OnceCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, ErrorKind, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use icu_collator::{Collator, CollatorBorrowed, options::CollatorOptions};
use rusqlite::{Connection, Params, Row, params, types::Type};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};
use sha1::{Digest, Sha1};

use crate::cards::{Card, cards_from_note};
use crate::course::{Course, course_from_note, course_of};
use crate::edit::{
    assign_ids, find_block_by_id, insert_block_id, line_ending, new_block_id, replace_block_text,
    set_frontmatter,
};
use crate::frontmatter::to_js_string;
use crate::markdown::{
    BlockKind, basename, is_letter_or_number, parse_blocks, parse_note, relink, strip_extension,
    trim,
};

/// The same number as in the TypeScript core.
const SCHEMA: i64 = 9;
const TABLES: &str = "
    CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT UNIQUE, kind TEXT, title TEXT, mtime REAL, size INTEGER, hash TEXT, fm TEXT, tags TEXT);
    CREATE TABLE ids (bid TEXT, path TEXT, line INTEGER);
    CREATE INDEX ids_bid ON ids(bid);
    CREATE INDEX ids_path ON ids(path);
    CREATE TABLE links (path TEXT, target TEXT, line INTEGER, embed INTEGER);
    CREATE INDEX links_target ON links(target);
    CREATE INDEX links_path ON links(path);
    CREATE TABLE cards (key TEXT, path TEXT, data TEXT);
    CREATE INDEX cards_path ON cards(path);
    CREATE VIRTUAL TABLE fts USING fts5(title, text, path UNINDEXED, line UNINDEXED, bid UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
";

#[derive(Debug)]
pub enum Error {
    File(PathBuf, io::Error),
    Index(rusqlite::Error),
    InvalidPath(String),
    NotFound(String),
    /// A note that is not valid UTF-8 cannot be changed without damage.
    Encoding(String),
    /// The note is not the one the write is based on. `current` and `hash` are empty without one.
    Conflict {
        path: String,
        current: String,
        hash: String,
    },
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Self::File(path, error) => write!(f, "{}: {error}", path.display()),
            Self::Index(error) => write!(f, "The index of the vault failed: {error}"),
            Self::InvalidPath(path) => write!(f, "Invalid path: {path}"),
            Self::NotFound(what) => write!(f, "Not found: {what}"),
            Self::Encoding(path) => write!(
                f,
                "{path} is not valid UTF-8, so Gyrus cannot change it. Save it as UTF-8 first."
            ),
            Self::Conflict { path, .. } => write!(f, "Conflict: {path} changed on disk"),
        }
    }
}

impl std::error::Error for Error {}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        Self::Index(error)
    }
}

type Result<T> = std::result::Result<T, Error>;

fn file_error(path: &Path) -> impl FnOnce(io::Error) -> Error {
    move |error| Error::File(path.to_owned(), error)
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
}

#[derive(Clone, Debug, Serialize)]
pub struct CardRow {
    #[serde(flatten)]
    pub card: Card,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub course: Option<String>,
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
pub struct Backlink {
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

#[derive(Clone, Debug, Serialize)]
pub struct Written {
    pub path: String,
    pub hash: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Renamed {
    pub path: String,
    /// The notes whose links were changed.
    pub updated: Vec<String>,
}

pub struct Vault {
    root: PathBuf,
    db: Connection,
    collator: CollatorBorrowed<'static>,
    /// The ids that temporary ones were replaced with.
    assigned: HashMap<String, String>,
    pub courses: Vec<Course>,
    /// Read again when they are asked for after a change.
    cards: OnceCell<Vec<CardRow>>,
}

impl Vault {
    pub fn open(root: impl Into<PathBuf>) -> Result<Self> {
        let root = root.into();
        let dir = root.join(".gyrus");
        // Not `create_dir_all`, which would make a vault of any mistyped path.
        match fs::create_dir(&dir) {
            Err(error) if error.kind() != ErrorKind::AlreadyExists => {
                return Err(Error::File(root, error));
            }
            _ => {}
        }
        let collator = Collator::try_new(Default::default(), CollatorOptions::default());
        let mut vault = Self {
            db: open_index(&dir)?,
            root,
            collator: collator.expect("the crate contains its data"),
            assigned: HashMap::new(),
            courses: Vec::new(),
            cards: OnceCell::new(),
        };
        vault.sync()?;
        Ok(vault)
    }

    /// Reads the files that changed since the last time.
    pub fn sync(&mut self) -> Result<()> {
        let mut found = Vec::new();
        walk(&self.root, "", &mut found)?;
        let mut known: HashMap<String, (f64, u64)> = self
            .rows("SELECT path, mtime, size FROM files", [], |row| {
                Ok((row.get(0)?, (row.get(1)?, row.get(2)?)))
            })?
            .into_iter()
            .collect();
        let index = self.db.transaction()?;
        for (path, mtime, size) in found {
            let before = known.remove(&path);
            if before == Some((mtime, size)) {
                continue;
            }
            if before.is_some() {
                remove_file(&index, &path)?;
            }
            index_file(&index, &self.root, &path, mtime, size)?;
        }
        for path in known.keys() {
            remove_file(&index, path)?;
        }
        index.commit()?;
        self.cards.take();
        self.load_courses()
    }

    /// Reads these files again.
    fn reindex(&mut self, paths: &[&str]) -> Result<()> {
        let index = self.db.transaction()?;
        for path in paths {
            let full = self.root.join(path);
            remove_file(&index, path)?;
            match fs::metadata(&full) {
                Ok(metadata) => {
                    let modified = metadata.modified().map_err(file_error(&full))?;
                    let mtime = milliseconds(modified);
                    index_file(&index, &self.root, path, mtime, metadata.len())?;
                }
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(error) => return Err(Error::File(full, error)),
            }
        }
        index.commit()?;
        self.cards.take();
        if paths.iter().any(|path| is_course(path)) {
            self.load_courses()?;
        }
        Ok(())
    }

    fn load_courses(&mut self) -> Result<()> {
        const COURSES: &str = "SELECT path, title, fm FROM files
            WHERE path = 'course.md' OR path GLOB '*/course.md' ORDER BY path";
        self.courses = self.rows(COURSES, [], |row| {
            let frontmatter = from_json(row, 2)?;
            let (path, title): (String, String) = (row.get(0)?, row.get(1)?);
            Ok(course_from_note(&path, &frontmatter, &title))
        })?;
        let collator = &self.collator;
        self.courses
            .sort_by(|a, b| collator.compare(&a.title, &b.title));
        Ok(())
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
        cards.sort_by(|a, b| {
            let paths = self.collator.compare(&a.card.path, &b.card.path);
            paths.then(a.card.line.cmp(&b.card.line))
        });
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
        let mut statement = self.db.prepare_cached(sql)?;
        let rows = statement.query_map(params, read)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn files(&self) -> Result<Vec<FileInfo>> {
        const FILES: &str = "SELECT path, title, mtime, size, hash FROM files ORDER BY path";
        self.rows(FILES, [], |row| {
            let path: String = row.get(0)?;
            Ok(FileInfo {
                kind: FileKind::of(&path),
                path,
                title: row.get(1)?,
                mtime: row.get(2)?,
                size: row.get(3)?,
                hash: row.get(4)?,
            })
        })
    }

    /// With U+FFFD in place of bytes that are not valid UTF-8.
    pub fn read(&self, path: &str) -> Result<Content> {
        let bytes = self.bytes(&canonical(path)?)?;
        let content = String::from_utf8_lossy(&bytes).into_owned();
        let hash = hash(&content);
        Ok(Content { content, hash })
    }

    fn bytes(&self, path: &str) -> Result<Vec<u8>> {
        let full = self.root.join(path);
        fs::read(&full).map_err(|error| match error.kind() {
            ErrorKind::NotFound | ErrorKind::NotADirectory => Error::NotFound(path.to_owned()),
            _ => Error::File(full, error),
        })
    }

    /// The text of a note that is about to be changed, if there is one.
    fn source(&self, path: &str) -> Result<Option<String>> {
        match self.bytes(path) {
            Err(Error::NotFound(_)) => Ok(None),
            bytes => match String::from_utf8(bytes?) {
                Ok(source) => Ok(Some(source)),
                Err(_) => Err(Error::Encoding(path.to_owned())),
            },
        }
    }

    pub fn write(&mut self, path: &str, content: &str, base: Base) -> Result<Written> {
        let path = canonical(path)?;
        let current = self.source(&path)?;
        let current_hash = current.as_deref().map(hash);
        let is_base = match base {
            Base::Any => true,
            Base::New => current.is_none(),
            Base::Hash(hash) => current_hash.as_deref() == Some(hash),
        };
        if !is_base {
            return Err(Error::Conflict {
                path,
                current: current.unwrap_or_default(),
                hash: current_hash.unwrap_or_default(),
            });
        }
        self.replace(path, content)
    }

    fn replace(&mut self, path: String, content: &str) -> Result<Written> {
        atomic_write(&self.root.join(&path), content.as_bytes())?;
        self.reindex(&[&path])?;
        let hash = hash(content);
        Ok(Written { path, hash })
    }

    pub fn write_binary(&mut self, path: &str, content: &[u8]) -> Result<()> {
        let path = canonical(path)?;
        self.expect_free(&path)?;
        atomic_write(&self.root.join(&path), content)?;
        self.reindex(&[&path])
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
    pub fn edit(
        &mut self,
        path: &str,
        change: impl FnOnce(&str) -> Result<String>,
    ) -> Result<Written> {
        let path = canonical(path)?;
        let source = self.source(&path)?.unwrap_or_default();
        let content = change(&source)?;
        if content == source {
            let hash = hash(&source);
            return Ok(Written { path, hash });
        }
        self.replace(path, &content)
    }

    pub fn append(&mut self, path: &str, markdown: &str) -> Result<Written> {
        self.edit(path, |source| {
            let eol = line_ending(source);
            let is_open = !source.is_empty() && !source.ends_with('\n');
            let markdown = markdown.replace("\r\n", "\n");
            let markdown = markdown.strip_suffix('\n').unwrap_or(&markdown);
            let markdown = markdown.replace('\n', eol);
            let start = if is_open { eol } else { "" };
            Ok(format!("{source}{start}{markdown}{eol}"))
        })
    }

    pub fn update_block(&mut self, id: &str, text: &str) -> Result<Written> {
        let not_found = || Error::NotFound(format!("^{id}"));
        let place = self.locate_block(id)?.ok_or_else(not_found)?;
        self.edit(&place.path, |source| {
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
        let path = canonical(path)?;
        let source = self.source(&path)?.unwrap_or_default();
        let (content, mut ids) = loop {
            let (content, ids) = assign_ids(&path, &source, temp_ids);
            let mut are_free = true;
            for id in ids.values() {
                are_free &= self.locate_block(id)?.is_none();
            }
            if are_free {
                break (content, ids);
            }
        };
        if content != source {
            self.replace(path, &content)?;
        }
        self.assigned.extend(ids.clone());
        for temp_id in temp_ids {
            if let Some(id) = self.assigned.get(temp_id) {
                ids.insert(temp_id.clone(), id.clone());
            }
        }
        Ok(ids)
    }

    /// The id of the item, paragraph or heading on this line, which gets one if it has none.
    pub fn ensure_block_at(&mut self, path: &str, line: usize) -> Result<String> {
        use BlockKind::{Heading, Item, Paragraph};
        let path = canonical(path)?;
        let source = self.source(&path)?.unwrap_or_default();
        let block = parse_blocks(&source).into_iter().find(|block| {
            matches!(block.kind, Item | Paragraph | Heading)
                && (block.line..block.line + block.line_count).contains(&line)
        });
        let not_found = || Error::NotFound(format!("a block at line {} in {path}", line + 1));
        let block = block.ok_or_else(not_found)?;
        if let Some(id) = block.id {
            return Ok(id);
        }
        let mut id = new_block_id();
        while self.locate_block(&id)?.is_some() {
            id = new_block_id();
        }
        self.replace(path, &insert_block_id(&source, &block, &id))?;
        Ok(id)
    }

    /// Moves a file and updates the wikilinks to it.
    pub fn rename(&mut self, from: &str, to: &str) -> Result<Renamed> {
        let from = canonical(from)?;
        let to = match FileKind::of(&from) {
            FileKind::Note => canonical(&as_note(to))?,
            _ => canonical(to)?,
        };
        let content = self.bytes(&from)?;
        let links = self.links_to(&from)?;
        for note in links.keys() {
            self.source(note)?;
        }
        self.expect_free(&to)?;
        self.move_file(&from, &to, &content)?;
        self.reindex(&[&from, &to])?;

        let name = link_target(basename(&to));
        let files = self.files()?;
        let files = files.iter().map(|file| link_target(basename(&file.path)));
        let link = if files.filter(|file| *file == name).count() == 1 {
            basename(&to)
        } else {
            strip_extension(&to, "md").unwrap_or(&to)
        };
        let mut updated = Vec::new();
        for (note, targets) in links {
            let note = if note == from { to.clone() } else { note };
            let is_meant = |target: &str| targets.contains(&link_target(target));
            self.edit(&note, |source| Ok(relink(source, link, is_meant)))?;
            updated.push(note);
        }
        Ok(Renamed { path: to, updated })
    }

    /// At no time is the file in neither place.
    fn move_file(&self, from: &str, to: &str, content: &[u8]) -> Result<()> {
        atomic_write(&self.root.join(to), content)?;
        let full = self.root.join(from);
        fs::remove_file(&full).map_err(file_error(&full))
    }

    /// The targets of the links to this file by note. Links to an alias stay valid when it is
    /// renamed.
    fn links_to(&self, path: &str) -> Result<BTreeMap<String, HashSet<String>>> {
        const LINKS: &str = "SELECT DISTINCT path, target FROM links";
        let targets = self.targets()?;
        let name = link_target(basename(path));
        let mut links: BTreeMap<String, HashSet<String>> = BTreeMap::new();
        for (note, target) in self.rows(LINKS, [], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })? {
            if target.rsplit('/').next() == Some(&name)
                && targets.resolve(&target, Some(&note)) == Some(path)
            {
                links.entry(note).or_default().insert(target);
            }
        }
        Ok(links)
    }

    /// Returns the new paths.
    pub fn rename_folder(&mut self, from: &str, to: &str) -> Result<Vec<String>> {
        let from = format!("{}/", from.trim_end_matches('/'));
        let to = to.trim_end_matches('/');
        let mut moved = Vec::new();
        for file in self.files()? {
            if let Some(name) = file.path.strip_prefix(&from) {
                moved.push(self.rename(&file.path, &format!("{to}/{name}"))?.path);
            }
        }
        Ok(moved)
    }

    /// Returns the path in the trash.
    pub fn trash(&mut self, path: &str) -> Result<String> {
        let path = canonical(path)?;
        let content = self.bytes(&path)?;
        let (stem, extension) = match path.rsplit_once('.') {
            Some((stem, end)) if !end.is_empty() && !end.contains('/') => path.split_at(stem.len()),
            _ => (path.as_str(), ""),
        };
        let mut trashed = format!(".trash/{path}");
        let mut n = 2;
        while self.root.join(&trashed).exists() {
            trashed = format!(".trash/{stem} {n}{extension}");
            n += 1;
        }
        self.move_file(&path, &trashed, &content)?;
        self.reindex(&[&path])?;
        Ok(trashed)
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
            let paths = self.collator.compare(&a.path, &b.path);
            paths.then(a.line.cmp(&b.line))
        }))
    }

    /// Lines with words that start with those of the text, the best first.
    pub fn search(&self, text: &str, limit: u32) -> Result<Vec<SearchHit>> {
        const SEARCH: &str = "SELECT path, title, line, bid,
                snippet(fts, 1, '[[[', ']]]', '…', 14), bm25(fts, 4.0, 1.0) AS rank
            FROM fts WHERE fts MATCH ?1 ORDER BY rank, path, line LIMIT ?2";
        let words = text.split(|c| c != '_' && !is_letter_or_number(c));
        let words = words.filter(|word| !word.is_empty());
        let query: Vec<String> = words.map(|word| format!("\"{word}\"*")).collect();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        self.rows(SEARCH, params![query.join(" "), limit], |row| {
            Ok(SearchHit {
                path: row.get(0)?,
                title: row.get(1)?,
                line: row.get(2)?,
                block_id: row.get(3)?,
                snippet: row.get(4)?,
            })
        })
    }

    /// The file that a link in the note `from` points to.
    pub fn resolve(&self, link: &str, from: Option<&str>) -> Result<Option<String>> {
        let targets = self.targets()?;
        Ok(targets.resolve(&link_target(link), from).map(str::to_owned))
    }

    fn targets(&self) -> Result<Targets> {
        // An alias of several notes belongs to the first.
        const ALIASES: &str =
            "SELECT path, fm FROM files WHERE fm LIKE '%alias%' ORDER BY path DESC";
        let files = self.rows("SELECT path FROM files ORDER BY path", [], |row| {
            let path: String = row.get(0)?;
            Ok(Target {
                full: link_target(&path),
                name: link_target(basename(&path)),
                path,
            })
        })?;
        let mut aliases = HashMap::new();
        for (path, frontmatter) in self.rows(ALIASES, [], |row| {
            Ok((row.get::<_, String>(0)?, from_json(row, 1)?))
        })? {
            for alias in note_aliases(&frontmatter) {
                aliases.insert(alias, path.clone());
            }
        }
        Ok(Targets { files, aliases })
    }

    /// The links in other notes that point to this file.
    pub fn backlinks(&self, path: &str) -> Result<Vec<Backlink>> {
        const LINKS: &str = "SELECT l.target, l.path, f.title, l.line
            FROM links l JOIN files f ON f.path = l.path WHERE l.path != ?1 ORDER BY l.path, l.line";
        let targets = self.targets()?;
        let name = link_target(basename(path));
        let may_point_here = |target: &str| {
            target.rsplit('/').next() == Some(&name)
                || targets.aliases.get(target).is_some_and(|to| to == path)
        };
        let links = self.rows(LINKS, [path], |row| {
            let link = Backlink {
                path: row.get(1)?,
                title: row.get(2)?,
                line: row.get(3)?,
                text: String::new(),
            };
            Ok((row.get::<_, String>(0)?, link))
        })?;
        let mut backlinks: Vec<Backlink> = Vec::new();
        let mut note = String::new();
        for (target, mut link) in links {
            if !may_point_here(&target) || targets.resolve(&target, Some(&link.path)) != Some(path)
            {
                continue;
            }
            if backlinks.last().is_none_or(|last| last.path != link.path) {
                note = read_text(&self.root.join(&link.path))?;
            }
            let line = note.split('\n').nth(link.line);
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

    /// Every tag with the number of its notes, the most used first.
    pub fn tags(&self) -> Result<Vec<TagCount>> {
        const TAGS: &str = "SELECT tags FROM files WHERE tags IS NOT NULL ORDER BY path";
        let notes: Vec<Vec<String>> = self.rows(TAGS, [], |row| from_json(row, 0))?;
        let mut counts: Vec<TagCount> = Vec::new();
        let mut places = HashMap::new();
        for tag in notes.into_iter().flatten() {
            let place = *places.entry(tag.clone()).or_insert(counts.len());
            match counts.get_mut(place) {
                Some(known) => known.count += 1,
                None => counts.push(TagCount { tag, count: 1 }),
            }
        }
        counts.sort_by_key(|tag| std::cmp::Reverse(tag.count));
        Ok(counts)
    }
}

/// What links can point to.
struct Targets {
    files: Vec<Target>,
    aliases: HashMap<String, String>,
}

struct Target {
    path: String,
    full: String,
    name: String,
}

impl Targets {
    /// The exact path, then the same name close to the note `from`, then an alias.
    fn resolve<'a>(&'a self, target: &str, from: Option<&'a str>) -> Option<&'a str> {
        if target.is_empty() {
            return from;
        }
        if let Some(file) = self.files.iter().find(|file| file.full == target) {
            return Some(&file.path);
        }
        let (folder, name) = target.rsplit_once('/').unzip();
        let name = name.unwrap_or(target);
        let is_below = |file: &&Target| {
            let place = file.full.strip_suffix(target);
            folder.is_none() || place.is_some_and(|place| place.ends_with('/'))
        };
        let near = from.map_or("", |from| &from[..from.rfind('/').map_or(0, |at| at + 1)]);
        let distance = |file: &&Target| {
            let length = file.path.encode_utf16().count();
            (!file.path.starts_with(near), length)
        };
        let files = self.files.iter().filter(|file| file.name == name);
        let closest = files.filter(is_below).min_by_key(distance);
        let path = closest.map(|file| &file.path);
        path.or_else(|| self.aliases.get(target))
            .map(String::as_str)
    }
}

/// How links and files are compared: without anchor, extension and case.
fn link_target(link: &str) -> String {
    let target = link.split('#').next().unwrap_or_default();
    let target = strip_extension(target, "md").unwrap_or(target);
    let relative = target.strip_prefix("./").or(target.strip_prefix('/'));
    relative.unwrap_or(target).to_lowercase()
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
    names.map(link_target).collect()
}

fn open_index(dir: &Path) -> Result<Connection> {
    let connect = || {
        let db = Connection::open(dir.join("index.db"))?;
        db.execute_batch("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;")?;
        Ok::<_, rusqlite::Error>(db)
    };
    let db = connect()?;
    if db.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))? == SCHEMA {
        return Ok(db);
    }
    drop(db);
    for name in ["index.db", "index.db-wal", "index.db-shm"] {
        let file = dir.join(name);
        match fs::remove_file(&file) {
            Err(error) if error.kind() != ErrorKind::NotFound => {
                return Err(Error::File(file, error));
            }
            _ => {}
        }
    }
    let db = connect()?;
    db.execute_batch(TABLES)?;
    db.pragma_update(None, "user_version", SCHEMA)?;
    Ok(db)
}

fn is_ignored(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules"
}

/// The path as in the index. Ignored files and those outside of the vault have none.
fn canonical(path: &str) -> Result<String> {
    let slashes = path.replace('\\', "/");
    let names = slashes.split('/').filter(|name| !matches!(*name, "" | "."));
    let names: Vec<&str> = names.collect();
    let is_visible = |name: &&str| {
        // On Windows a drive like `C:` would replace the path in front of it.
        let first = Path::new(name).components().next();
        !is_ignored(name) && matches!(first, Some(Component::Normal(_)))
    };
    if names.is_empty() || !names.iter().all(is_visible) {
        return Err(Error::InvalidPath(path.to_owned()));
    }
    Ok(names.join("/"))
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

/// Replaces the file only when all of the content is on the disk.
fn atomic_write(path: &Path, content: &[u8]) -> Result<()> {
    let dir = path.parent().unwrap_or(path);
    let temporary = dir.join(format!(".{:016x}.tmp", fastrand::u64(..)));
    let write = || {
        fs::create_dir_all(dir)?;
        let mut file = File::create(&temporary)?;
        file.write_all(content)?;
        file.sync_all()?;
        fs::rename(&temporary, path)
    };
    write().map_err(|error| {
        let _ = fs::remove_file(&temporary);
        Error::File(path.to_owned(), error)
    })
}

/// The path, modification time and size of every file. Names that are not valid UTF-8 are left out.
fn walk(dir: &Path, prefix: &str, files: &mut Vec<(String, f64, u64)>) -> Result<()> {
    for entry in fs::read_dir(dir).map_err(file_error(dir))? {
        let entry = entry.map_err(file_error(dir))?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if is_ignored(&name) {
            continue;
        }
        let (full, path) = (entry.path(), format!("{prefix}{name}"));
        let kind = entry.file_type().map_err(file_error(&full))?;
        if kind.is_dir() {
            walk(&full, &format!("{path}/"), files)?;
        } else if kind.is_file() {
            let metadata = entry.metadata().map_err(file_error(&full))?;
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
    // Finding the rows by path would read the text of every note.
    const TEXT: &str = "DELETE FROM fts WHERE rowid BETWEEN
        (SELECT id << 32 FROM files WHERE path = ?1) AND (SELECT (id + 1 << 32) - 1 FROM files WHERE path = ?1)";
    index.prepare_cached(TEXT)?.execute([path])?;
    for table in ["files", "ids", "links", "cards"] {
        let sql = format!("DELETE FROM {table} WHERE path = ?1");
        index.prepare_cached(&sql)?.execute([path])?;
    }
    Ok(())
}

fn index_file(index: &Connection, root: &Path, path: &str, mtime: f64, size: u64) -> Result<()> {
    const FILE: &str = "INSERT INTO files VALUES (NULL, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)";
    const TEXT: &str = "INSERT INTO fts(rowid, title, text, path, line, bid)
        VALUES (?1 << 32 | ?5, ?2, ?3, ?4, ?5, ?6)";
    let mut insert_file = index.prepare_cached(FILE)?;
    let kind = FileKind::of(path);
    if kind != FileKind::Note {
        let name = path.rsplit('/').next();
        let kind = if kind == FileKind::Pdf {
            "pdf"
        } else {
            "asset"
        };
        let none = None::<String>;
        insert_file.execute(params![path, kind, name, mtime, size, none, none, none])?;
        return Ok(());
    }
    let source = read_text(&root.join(path))?;
    let hash = hash(&source);
    let note = parse_note(path, &source);
    let frontmatter = json!(note.frontmatter).to_string();
    let tags = json!(note.tags).to_string();
    insert_file.execute(params![
        path,
        "note",
        note.title,
        mtime,
        size,
        hash,
        frontmatter,
        tags
    ])?;
    let file = index.last_insert_rowid();

    let mut insert_id = index.prepare_cached("INSERT INTO ids VALUES (?1, ?2, ?3)")?;
    let mut insert_text = index.prepare_cached(TEXT)?;
    let mut has_text = false;
    for block in &note.blocks {
        if let Some(id) = &block.id {
            insert_id.execute(params![id, path, block.line])?;
        }
        if matches!(block.kind, BlockKind::Blank | BlockKind::Frontmatter) {
            continue;
        }
        has_text = true;
        let text = match block.text.as_str() {
            "" => &source[block.start..block.end],
            text => text,
        };
        if !trim(text).is_empty() {
            insert_text.execute(params![file, note.title, text, path, block.line, block.id])?;
        }
    }
    if !has_text {
        insert_text.execute(params![file, note.title, "", path, 0, None::<String>])?;
    }
    let mut insert_link = index.prepare_cached("INSERT INTO links VALUES (?1, ?2, ?3, ?4)")?;
    for link in &note.links {
        insert_link.execute(params![
            path,
            link_target(&link.target),
            link.line,
            link.embed
        ])?;
    }
    let mut insert_card = index.prepare_cached("INSERT INTO cards VALUES (?1, ?2, ?3)")?;
    for card in cards_from_note(path, &note, &source) {
        insert_card.execute(params![card.key, path, json!(card).to_string()])?;
    }
    Ok(())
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
