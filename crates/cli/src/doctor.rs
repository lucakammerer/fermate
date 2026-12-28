use std::collections::{HashMap, HashSet};
use std::fs;

use fermate_core::markdown::{Link, parse_note};
use fermate_core::schedule::LogEntry;
use fermate_core::vault::{Error, FileKind, Vault};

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
    let mut parsed = Vec::new();
    for note in notes {
        // Not with `vault.read`, for which a backslash in a name is a slash.
        let file = vault.root().join(&note.path);
        let bytes = fs::read(&file).map_err(|error| Error::File(file, error))?;
        let text = String::from_utf8_lossy(&bytes);
        parsed.push((note.path.as_str(), parse_note(&note.path, &text)));
    }
    let cards = vault.cards()?;
    let (notes, others) = (parsed.len(), files.len() - parsed.len());
    add(
        Level::Info,
        format!(
            "{notes} notes, {others} other files, {} cards, {} courses",
            cards.len(),
            vault.courses.len()
        ),
    );

    let mut seen = HashMap::new();
    for (path, note) in &parsed {
        for id in note.blocks.iter().filter_map(|block| block.id.as_deref()) {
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

    for (path, note) in &parsed {
        for link in &note.links {
            let lead = vault.lead(&link.target, link.is_markdown, Some(path))?;
            if lead.is_none() && !is_address(link) {
                add(
                    Level::Warn,
                    format!("Broken link to {} in {path}", link.target),
                );
            }
        }
    }
    for course in vault.courses.iter().filter(|course| course.exam.is_none()) {
        let message = format!("Course \"{}\" has no exam date", course.title);
        add(Level::Info, message);
    }
    Ok(findings)
}

/// What begins with the name of a protocol is for other programs.
fn is_address(link: &Link) -> bool {
    let Some((scheme, rest)) = link.target.split_once(':') else {
        return false;
    };
    let is_scheme = scheme.starts_with(|c: char| c.is_ascii_alphabetic())
        && scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c));
    is_scheme && (link.is_markdown || rest.starts_with("//"))
}
