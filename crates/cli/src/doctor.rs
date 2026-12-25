use std::collections::{HashMap, HashSet};
use std::fs;

use gyrus_core::markdown::trim;
use gyrus_core::schedule::LogEntry;
use gyrus_core::vault::{Error, FileKind, Vault};

use crate::Result;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Level {
    Error,
    Warn,
    Info,
}

impl Level {
    pub fn name(self) -> &'static str {
        match self {
            Self::Error => "error",
            Self::Warn => "warn",
            Self::Info => "info",
        }
    }
}

pub struct Finding {
    pub level: Level,
    pub message: String,
}

pub fn doctor(vault: &Vault) -> Result<Vec<Finding>> {
    let mut findings = Vec::new();
    let mut add = |level, message| findings.push(Finding { level, message });
    let files = vault.files()?;
    let notes = files.iter().filter(|file| file.kind == FileKind::Note);
    let mut texts = Vec::new();
    for note in notes {
        // Not with `vault.read`, for which a backslash in a name is a slash.
        let file = vault.root().join(&note.path);
        let bytes = fs::read(&file).map_err(|error| Error::File(file, error))?;
        let text = String::from_utf8_lossy(&bytes).into_owned();
        texts.push((note.path.as_str(), text));
    }
    let cards = vault.cards()?;
    let (notes, others) = (texts.len(), files.len() - texts.len());
    add(
        Level::Info,
        format!(
            "{notes} notes, {others} other files, {} cards, {} courses",
            cards.len(),
            vault.courses.len()
        ),
    );

    let mut seen = HashMap::new();
    for (path, text) in &texts {
        for id in block_ids(text) {
            if let Some(first) = seen.get(id) {
                let message = format!("Duplicate block id ^{id} in {first} and {path}");
                add(Level::Error, message);
            } else {
                seen.insert(id, path);
            }
        }
    }

    let fresh = cards.iter().filter(|row| row.card.block_id.is_none());
    let fresh = fresh.count();
    if fresh > 0 {
        let message = format!("{fresh} cards have no id yet, ids are added on first review");
        add(Level::Info, message);
    }

    let keys: HashSet<&str> = cards.iter().map(|row| row.card.key.as_str()).collect();
    let reviewed = vault
        .review_entries()
        .iter()
        .filter_map(|entry| match entry {
            LogEntry::Review(review) => Some(review.key.as_str()),
            LogEntry::Undo(_) => None,
        });
    let orphans: HashSet<&str> = reviewed.filter(|key| !keys.contains(key)).collect();
    if !orphans.is_empty() {
        let count = orphans.len();
        let message = format!("{count} reviewed cards no longer exist in the vault");
        add(Level::Warn, message);
    }

    for (path, text) in &texts {
        for link in links(text) {
            if vault.resolve(&link, Some(path))?.is_none() {
                add(Level::Warn, format!("Broken link [[{link}]] in {path}"));
            }
        }
    }
    for course in vault.courses.iter().filter(|course| course.exam.is_none()) {
        let message = format!("Course \"{}\" has no exam date", course.title);
        add(Level::Info, message);
    }
    Ok(findings)
}

/// The ids at the ends of lines, also of lines that are not blocks.
fn block_ids(text: &str) -> impl Iterator<Item = &str> {
    text.split_inclusive('\n').filter_map(|line| {
        let line = match line.strip_suffix('\n') {
            Some(line) => line.strip_suffix('\r').unwrap_or(line),
            None => line,
        };
        let (before, id) = line.trim_end_matches([' ', '\t']).rsplit_once('^')?;
        let is_id = !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
        (is_id && before.ends_with([' ', '\t'])).then_some(id)
    })
}

/// The targets of the links outside of code fences.
fn links(text: &str) -> Vec<String> {
    let mut parts = text.split("```");
    let mut prose = parts.next().unwrap_or_default().to_owned();
    while let Some(code) = parts.next() {
        match parts.next() {
            Some(after) => prose += after,
            // A fence that is never closed.
            None => prose = format!("{prose}```{code}"),
        }
    }
    let mut links = Vec::new();
    let mut rest = prose.as_str();
    while let Some(start) = rest.find("[[") {
        let link = &rest[start + 2..];
        let end = link.find([']', '\n']).unwrap_or(link.len());
        if link[end..].starts_with("]]") {
            let target = link[..end].split(['|', '#']).next().unwrap_or_default();
            links.extend(Some(trim(target).to_owned()).filter(|target| !target.is_empty()));
            rest = &link[end + 2..];
        } else {
            rest = &rest[start + 1..];
        }
    }
    links
}
