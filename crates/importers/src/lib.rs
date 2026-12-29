//! Reads the exports of other programs, a folder or a zip file. What would be added to a vault is an
//! `ImportPlan`, nothing is written.

mod links;
mod logseq;
mod notion;
mod remnote;
mod source;
mod text;

use std::path::{Path, PathBuf};
use std::{fmt, io};

use fermate_core::app_name;
use fermate_core::import::join;
use fermate_core::markdown::strip_extension;
use fermate_core::plan::{ImportPlan, PlannedFile};

use source::{Exported, read_source};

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
    let source = read_source(source)?;
    let has_files = !source.files.is_empty();
    let into = into.unwrap_or_else(|| kind.default_folder());
    let mut plan = match kind {
        Kind::RemNote => remnote::import(source.files, into),
        Kind::Logseq => logseq::import(source.files, into),
        Kind::Notion => notion::import(source.files, into),
        Kind::Markdown => import_markdown(source.files, into),
    };
    let skipped = source.skipped.iter();
    plan.warnings
        .extend(skipped.map(|file| format!("Skipped {file}")));
    if !has_files {
        plan.warnings.push("No files found".to_owned());
    }
    Ok(plan)
}

fn import_markdown(files: Exported, into: &str) -> ImportPlan {
    let mut plan = ImportPlan::default();
    for (path, data) in files {
        // Fermate hides names that start with a dot. All others stay, because links use them.
        let names = path.split('/').map(|name| match name.strip_prefix('.') {
            Some(rest) => format!("-{rest}"),
            None => name.to_owned(),
        });
        let visible = names.collect::<Vec<_>>().join("/");
        if visible != path {
            plan.warnings.push(format!(
                "{path} becomes {visible}, because {} hides names that start with a dot.",
                app_name()
            ));
        }
        let target = with_extension(&visible, "markdown", ".md").unwrap_or(visible);
        plan.files.push(planned(join(into, &target), data));
    }
    plan
}

fn planned(path: String, content: impl Into<Vec<u8>>) -> PlannedFile {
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
