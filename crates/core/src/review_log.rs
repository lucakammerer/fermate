//! The log of all reviews and the copies that a folder sync left next to it.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::DATA_DIRS;
use crate::fsrs::Rating;
use crate::schedule::{LogEntry, Review, parse_log};
use crate::vault::{Result, file_error, flush_folder, if_present};

const NAME: &str = "reviews.jsonl";
/// How much of the log is compared to notice that it was replaced.
const TAIL: usize = 256;

pub(crate) struct ReviewLog {
    /// `.fermate` of the vault.
    dir: PathBuf,
    /// Those of the copies come first, so that undo takes back the last review of the log.
    pub entries: Vec<LogEntry>,
    copies: Vec<ConflictCopy>,
    /// How many bytes of the log were read, and the last of them.
    read: u64,
    tail: Vec<u8>,
    /// The lines that an error kept from the disk. The log can have them all the same, and then
    /// another flush would not write them.
    unsaved: String,
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct ConflictCopy {
    path: PathBuf,
    modified: SystemTime,
    size: u64,
}

pub(crate) enum Change {
    Nothing,
    /// New reviews or undone ones of the cards with these keys.
    Cards(HashSet<String>),
    Everything,
}

impl ReviewLog {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            entries: Vec::new(),
            copies: Vec::new(),
            read: 0,
            tail: Vec::new(),
            unsaved: String::new(),
        }
    }

    /// Reads what was added to the log, or everything if a file was replaced.
    pub fn load(&mut self) -> Result<Change> {
        let log = self.dir.join(NAME);
        let copies = conflict_copies(&self.dir)?;
        let mut start = self.read - self.tail.len() as u64;
        let mut bytes = read_from(&log, start)?;
        let is_continued = !self.has_ending() && bytes.len() > self.tail.len();
        let is_replaced = copies != self.copies || !bytes.starts_with(&self.tail) || is_continued;
        if is_replaced && start > 0 {
            start = 0;
            bytes = read_from(&log, 0)?;
        }
        let known = if is_replaced { 0 } else { self.tail.len() };
        // The last line may not be complete yet.
        let line_ending = bytes[known..].iter().rposition(|byte| *byte == b'\n');
        let last_line = known + line_ending.map_or(0, |at| at + 1);
        if parse_log(&[&String::from_utf8_lossy(&bytes[last_line..])]).is_empty() {
            bytes.truncate(last_line);
        }
        let added = String::from_utf8_lossy(&bytes[known..]);

        let change = if is_replaced {
            let read = |copy: &ConflictCopy| read_from(&copy.path, 0);
            let texts = copies.iter().map(read).collect::<Result<Vec<_>>>()?;
            let texts = texts.iter().map(|bytes| String::from_utf8_lossy(bytes));
            let texts: Vec<_> = texts.chain([added]).collect();
            let texts: Vec<&str> = texts.iter().map(|text| &**text).collect();
            self.entries = parse_log(&texts);
            self.copies = copies;
            Change::Everything
        } else {
            self.add(parse_log(&[&added]))
        };
        self.read = start + bytes.len() as u64;
        self.tail = bytes.split_off(bytes.len().saturating_sub(TAIL));
        Ok(change)
    }

    fn add(&mut self, mut added: Vec<LogEntry>) -> Change {
        let ids: HashSet<&str> = reviews(&added).map(|review| review.id.as_str()).collect();
        let known = reviews(&self.entries).filter(|review| ids.contains(review.id.as_str()));
        let known: HashSet<String> = known.map(|review| review.id.clone()).collect();
        added.retain(
            |entry| !matches!(entry, LogEntry::Review(review) if known.contains(&review.id)),
        );
        if added.is_empty() {
            return Change::Nothing;
        }
        let new = self.entries.len();
        self.entries.append(&mut added);
        let undone = self.entries[new..].iter().filter_map(|entry| match entry {
            LogEntry::Undo(id) => Some(id.as_str()),
            LogEntry::Review(_) => None,
        });
        let undone: HashSet<&str> = undone.collect();
        let changed = reviews(&self.entries).filter(|review| undone.contains(review.id.as_str()));
        let changed = changed.chain(reviews(&self.entries[new..]));
        Change::Cards(changed.map(|review| review.key.clone()).collect())
    }

    /// Whether the last line that was read is complete. What follows may change it otherwise.
    fn has_ending(&self) -> bool {
        self.tail.last().is_none_or(|byte| *byte == b'\n')
    }

    /// Writes complete lines to the end of the log, which has to be loaded. They are on the disk
    /// when it is done.
    pub fn append(&mut self, lines: &str) -> Result<()> {
        let path = self.dir.join(NAME);
        let is_new = !path.exists() || !self.unsaved.is_empty();
        self.unsaved = lines.to_owned();
        let write = || {
            let mut log = File::options().append(true).create(true).open(&path)?;
            // A crash can leave half a line, which would take the first new one with it.
            let is_torn = log.metadata()?.len() > self.read;
            let is_open = is_torn || !self.has_ending();
            let start = if is_open { "\n" } else { "" };
            log.write_all(format!("{start}{lines}").as_bytes())?;
            log.sync_data()
        };
        write().map_err(file_error(&path))?;
        if is_new {
            for folder in self.dir.ancestors().take(2) {
                flush_folder(folder).map_err(file_error(folder))?;
            }
        }
        self.unsaved.clear();
        Ok(())
    }

    /// The lines of the log, which has to be loaded, that may not be on the disk.
    pub fn unsaved(&self) -> String {
        if self.unsaved.is_empty() {
            return String::new();
        }
        let logged: HashSet<(bool, &str)> = self.entries.iter().map(identity).collect();
        let lines = self.unsaved.split_inclusive('\n');
        let is_logged = |line: &&str| {
            let entries = parse_log(&[line]);
            entries
                .iter()
                .any(|entry| logged.contains(&identity(entry)))
        };
        lines.filter(is_logged).collect()
    }

    /// The id of a review that an error stopped.
    pub fn unsaved_review(&self, key: &str, rating: Rating) -> Option<String> {
        let entries = parse_log(&[&self.unsaved]);
        let review = reviews(&entries).find(|review| review.key == key && review.rating == rating);
        review.map(|review| review.id.clone())
    }
}

/// Whether it is an undo, and of which review.
fn identity(entry: &LogEntry) -> (bool, &str) {
    match entry {
        LogEntry::Review(review) => (false, review.id.as_str()),
        LogEntry::Undo(id) => (true, id.as_str()),
    }
}

pub(crate) fn reviews(entries: &[LogEntry]) -> impl Iterator<Item = &Review> {
    entries.iter().filter_map(|entry| match entry {
        LogEntry::Review(review) => Some(review),
        LogEntry::Undo(_) => None,
    })
}

/// The log or a conflict copy. Every sync tool puts its addition between the name and the ending.
fn is_log_name(name: &str) -> bool {
    name.starts_with("reviews") && name.ends_with(".jsonl")
}

pub(crate) fn is_review_log(path: &str) -> bool {
    path.split_once('/')
        .is_some_and(|(dir, name)| DATA_DIRS.contains(&dir) && is_log_name(name))
}

fn conflict_copies(dir: &Path) -> Result<Vec<ConflictCopy>> {
    let mut copies = Vec::new();
    let Some(entries) = if_present(fs::read_dir(dir).map_err(file_error(dir)))? else {
        return Ok(copies);
    };
    for entry in entries {
        let entry = entry.map_err(file_error(dir))?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name == NAME || !is_log_name(&name) {
            continue;
        }
        let path = entry.path();
        let Some(metadata) = if_present(entry.metadata().map_err(file_error(&path)))? else {
            continue;
        };
        if metadata.is_file() {
            copies.push(ConflictCopy {
                modified: metadata.modified().map_err(file_error(&path))?,
                size: metadata.len(),
                path,
            });
        }
    }
    copies.sort();
    Ok(copies)
}

/// The file from this byte on. A file that does not exist is empty.
fn read_from(path: &Path, start: u64) -> Result<Vec<u8>> {
    let read = || {
        let mut bytes = Vec::new();
        let mut file = File::open(path)?;
        file.seek(SeekFrom::Start(start))?;
        file.read_to_end(&mut bytes)?;
        Ok::<_, std::io::Error>(bytes)
    };
    Ok(if_present(read().map_err(file_error(path)))?.unwrap_or_default())
}
