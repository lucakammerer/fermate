//! What an import wants to add to a vault. Applying it never overwrites a file.

use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;

use serde::Serialize;

use crate::schedule::Review;
use crate::vault::{Error, Result, Vault, split_extension, write_new};

/// Other programs wait while files are written, and give up after a minute.
const FILES_PER_LOCK: usize = 100;

#[derive(Clone, Debug)]
pub struct PlannedFile {
    pub path: String,
    pub content: Vec<u8>,
}

#[derive(Clone, Debug, Default)]
pub struct ImportPlan {
    pub files: Vec<PlannedFile>,
    pub reviews: Vec<Review>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Write,
    /// Another file has the name already.
    Rename,
    /// The same file is there already.
    Skip,
}

/// What happens to a file of a plan.
#[derive(Clone, Debug, Serialize)]
pub struct Step {
    pub path: String,
    pub target: String,
    pub action: Action,
}

#[derive(Clone, Debug)]
pub struct Applied {
    pub steps: Vec<Step>,
    /// How many were not in the log yet.
    pub reviews: usize,
}

/// What `apply_plan` would do now.
pub fn resolve_plan(vault: &Vault, plan: &ImportPlan) -> Result<Vec<Step>> {
    let mut planned = HashMap::new();
    let steps = plan.files.iter().map(|file| {
        let step = place(vault, file, &planned)?;
        planned.insert(step.target.clone(), file.content.as_slice());
        Ok(step)
    });
    steps.collect()
}

pub fn apply_plan(vault: &mut Vault, plan: &ImportPlan) -> Result<Applied> {
    // An invalid path stops the plan before anything is written.
    for file in &plan.files {
        vault.expect_folders(&vault.canonical(&file.path)?)?;
    }
    let mut steps = Vec::new();
    for files in plan.files.chunks(FILES_PER_LOCK) {
        steps.extend(vault.change_files(|vault| Ok(write_files(vault, files)))??);
    }
    let reviews = vault.import_reviews(&plan.reviews)?;
    Ok(Applied { steps, reviews })
}

/// Also returns the files that were written before an error, as the index has to learn of them.
fn write_files(vault: &Vault, files: &[PlannedFile]) -> (Result<Vec<Step>>, Vec<String>) {
    let mut written = Vec::new();
    let steps = files.iter().map(|file| {
        loop {
            // Programs that do not know the lock can take a place until the last moment.
            let step = place(vault, file, &HashMap::new())?;
            if step.action == Action::Skip {
                return Ok(step);
            }
            if write_new(&vault.root().join(&step.target), &file.content, None)? {
                written.push(step.target.clone());
                return Ok(step);
            }
        }
    });
    (steps.collect(), written)
}

/// The first place for a file that is free or has the same content. `planned` are the files that a
/// dry run would have written before.
fn place(vault: &Vault, file: &PlannedFile, planned: &HashMap<String, &[u8]>) -> Result<Step> {
    let path = vault.canonical(&file.path)?;
    vault.expect_folders(&path)?;
    let (stem, extension) = split_extension(&path);
    let mut n = 0;
    loop {
        let target = match n {
            0 => path.clone(),
            1 => format!("{stem} (imported){extension}"),
            n => format!("{stem} (imported {n}){extension}"),
        };
        let full = vault.root().join(&target);
        let is_same = match planned.get(&target) {
            Some(content) => Some(*content == file.content),
            // What cannot be read, like a folder, is another file.
            None => match fs::symlink_metadata(&full) {
                Ok(_) => Some(fs::read(&full).is_ok_and(|content| content == file.content)),
                Err(error) if error.kind() == ErrorKind::NotFound => None,
                // Also if a file is where a folder has to be.
                Err(error) => return Err(Error::File(full, error)),
            },
        };
        let action = match is_same {
            Some(true) => Action::Skip,
            None if n == 0 => Action::Write,
            None => Action::Rename,
            Some(false) => {
                n += 1;
                continue;
            }
        };
        return Ok(Step {
            path,
            target,
            action,
        });
    }
}
