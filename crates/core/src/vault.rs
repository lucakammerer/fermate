//! A folder of notes and the index that finds them. The index is a cache in the format of the
//! TypeScript core, so both can use the one of the other.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use icu_collator::{Collator, CollatorBorrowed, options::CollatorOptions};
use rusqlite::{Connection, Params, Row, params, types::Type};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};
use sha1::{Digest, Sha1};

use crate::cards::{Card, cards_from_note};
use crate::course::{Course, course_from_note, course_of};
use crate::frontmatter::to_js_string;
use crate::markdown::{
    BlockKind, basename, is_letter_or_number, parse_note, strip_extension, trim,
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
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Self::File(path, error) => write!(f, "{}: {error}", path.display()),
            Self::Index(error) => write!(f, "The index of the vault failed: {error}"),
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

pub struct Vault {
    root: PathBuf,
    db: Connection,
    collator: CollatorBorrowed<'static>,
    pub courses: Vec<Course>,
    pub cards: Vec<CardRow>,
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
            courses: Vec::new(),
            cards: Vec::new(),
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
        self.load_courses()?;
        self.load_cards()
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

    fn load_cards(&mut self) -> Result<()> {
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
        self.cards = cards;
        Ok(())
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

/// The path, modification time and size of every file. Names that are not valid UTF-8 are left out.
fn walk(dir: &Path, prefix: &str, files: &mut Vec<(String, f64, u64)>) -> Result<()> {
    for entry in fs::read_dir(dir).map_err(file_error(dir))? {
        let entry = entry.map_err(file_error(dir))?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.starts_with('.') || name == "node_modules" {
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
    let hash = hex(&Sha1::digest(&source));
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

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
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
