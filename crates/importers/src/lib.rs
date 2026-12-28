//! Reads the exports of other programs, a folder or a zip file. What would be added to a vault is an
//! `ImportPlan`, nothing is written.

mod logseq;
mod notion;
mod remnote;
mod source;
mod text;

use std::path::{Path, PathBuf};
use std::{fmt, io};

use fermate_core::markdown::strip_extension;
use fermate_core::plan::{ImportPlan, PlannedFile};

use source::{Files, read_source};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    RemNote,
    Logseq,
    Notion,
    Markdown,
}

impl Kind {
    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "remnote" => Some(Self::RemNote),
            "logseq" => Some(Self::Logseq),
            "notion" => Some(Self::Notion),
            "markdown" => Some(Self::Markdown),
            _ => None,
        }
    }

    fn default_folder(self) -> &'static str {
        match self {
            Self::RemNote => "RemNote",
            Self::Logseq => "Logseq",
            Self::Notion => "Notion",
            Self::Markdown => "Imported",
        }
    }
}

#[derive(Debug)]
pub enum Error {
    File(PathBuf, io::Error),
    /// The zip file and why it cannot be read.
    Zip(PathBuf, String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::File(path, error) => write!(f, "{}: {error}", path.display()),
            Self::Zip(path, reason) => write!(f, "{} cannot be read: {reason}", path.display()),
        }
    }
}

impl std::error::Error for Error {}

type Result<T, E = Error> = std::result::Result<T, E>;

/// The files go to the folder `into` of the vault, or to one with the name of the other program.
pub fn import(kind: Kind, source: &Path, into: Option<&str>) -> Result<ImportPlan> {
    let files = read_source(source)?;
    let into = into.unwrap_or_else(|| kind.default_folder());
    Ok(match kind {
        Kind::RemNote => remnote::import(files, into),
        Kind::Logseq => logseq::import(files, into),
        Kind::Notion => notion::import(files, into),
        Kind::Markdown => import_markdown(files, into),
    })
}

fn import_markdown(files: Files, into: &str) -> ImportPlan {
    let mut plan = ImportPlan::default();
    for (path, data) in files {
        let path = with_extension(&path, "markdown", ".md").unwrap_or(path);
        plan.files.push(planned(into, &path, data));
    }
    if plan.files.is_empty() {
        plan.warnings.push("No files found".to_owned());
    }
    plan
}

fn planned(into: &str, path: &str, content: impl Into<Vec<u8>>) -> PlannedFile {
    let parts = [into, path].into_iter().filter(|part| !part.is_empty());
    let mut path = parts.collect::<Vec<_>>().join("/");
    while path.contains("//") {
        path = path.replace("//", "/");
    }
    PlannedFile {
        path,
        content: content.into(),
    }
}

fn is_note(path: &str) -> bool {
    ["md", "markdown"]
        .iter()
        .any(|extension| strip_extension(path, extension).is_some())
}

/// The path with another end, if it has this extension.
fn with_extension(path: &str, extension: &str, end: &str) -> Option<String> {
    Some(strip_extension(path, extension)?.to_owned() + end)
}
