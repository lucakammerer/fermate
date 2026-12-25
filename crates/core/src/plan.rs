//! What an import wants to add to a vault. Applying it never overwrites a file.

use std::collections::HashMap;
use std::fs;

use serde::Serialize;

use crate::schedule::Review;
use crate::vault::{
    Result, Vault, atomic_write, canonical, file_error, if_present, split_extension,
};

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
        canonical(&file.path)?;
    }
    let mut steps = Vec::new();
    for files in plan.files.chunks(FILES_PER_LOCK) {
        steps.extend(vault.change_files(|vault| write_files(vault, files))?);
    }
    let reviews = vault.import_reviews(&plan.reviews)?;
    Ok(Applied { steps, reviews })
}

fn write_files(vault: &Vault, files: &[PlannedFile]) -> Result<(Vec<Step>, Vec<String>)> {
    let (mut steps, mut written) = (Vec::new(), Vec::new());
    for file in files {
        // Programs that do not know the lock may have taken a place since the plan was shown.
        let step = place(vault, file, &HashMap::new())?;
        if step.action != Action::Skip {
            atomic_write(&vault.root().join(&step.target), &file.content)?;
            written.push(step.target.clone());
        }
        steps.push(step);
    }
    Ok((steps, written))
}

/// The first place for a file that is free or has the same content. `planned` are the files that a
/// dry run would have written before.
fn place(vault: &Vault, file: &PlannedFile, planned: &HashMap<String, &[u8]>) -> Result<Step> {
    let path = canonical(&file.path)?;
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
            None => if_present(fs::symlink_metadata(&full).map_err(file_error(&full)))?
                .map(|_| fs::read(&full).is_ok_and(|content| content == file.content)),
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
