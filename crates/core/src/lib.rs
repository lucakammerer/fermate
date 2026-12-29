use std::env;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

mod access;
pub mod cards;
pub mod course;
pub mod edit;
mod frontmatter;
pub mod fsrs;
pub mod import;
pub mod markdown;
pub mod new_cards;
pub mod notes;
pub mod plan;
mod review_log;
pub mod schedule;
pub mod stats;
pub mod vault;
pub mod watch;

/// What users call the app. It stands only in `brand.json`, which TypeScript and the builds read too.
pub fn app_name() -> &'static str {
    static NAME: LazyLock<String> = LazyLock::new(|| {
        let brand: serde_json::Value =
            serde_json::from_str(include_str!("../../../brand.json")).expect("brand.json is JSON");
        let name = brand["name"].as_str();
        name.expect("brand.json has the name").to_owned()
    });
    &NAME
}

/// Where a vault keeps its index and the review log. Fermate was called Gyrus before, and vaults
/// from then stay as they are.
pub(crate) const DATA_DIRS: [&str; 2] = [".fermate", ".gyrus"];

/// The folder of Fermate in this vault, also when it is not there yet.
pub fn vault_dir(root: &Path) -> PathBuf {
    let [new, old] = DATA_DIRS.map(|name| root.join(name));
    if !new.exists() && old.exists() {
        old
    } else {
        new
    }
}

/// The setting `FERMATE_<name>`, or the one from when Fermate was called Gyrus.
pub fn setting(name: &str) -> Option<OsString> {
    let values = ["FERMATE", "GYRUS"].map(|app| env::var_os(format!("{app}_{name}")));
    values.into_iter().flatten().find(|value| !value.is_empty())
}
