//! Tells a vault what other programs change in its folder.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use jiff::tz::TimeZone;
use notify::event::ModifyKind;
use notify::{Config, EventKind, EventKindMask, RecommendedWatcher, RecursiveMode, Watcher as _};
use rusqlite::ErrorCode;

use crate::review_log::is_review_log;
use crate::vault::{Error, Event, REST, Result, Vault, insist, is_ignored};

/// The files are read after this time even if there was no pause.
const LONGEST_WAIT: Duration = Duration::from_secs(1);

/// The vault is watched until this is dropped.
pub struct Watcher {
    _watcher: Arc<Mutex<RecommendedWatcher>>,
}

/// Opens a vault that notices what other programs change, also while it is opened. The listener
/// is the one of `Vault::on_event`.
pub fn open(
    root: impl Into<PathBuf>,
    tz: TimeZone,
    listener: impl Fn(Event) + Send + 'static,
) -> Result<(Arc<Mutex<Vault>>, Watcher)> {
    let root = root.into();
    let (sender, changes) = mpsc::channel();
    let folder = root.clone();
    let on_event = move |event: notify::Result<notify::Event>| match event {
        Ok(event) => {
            for path in changed_paths(&folder, &event) {
                // Fails only when the thread below is gone, and it ends after this watcher.
                let _ = sender.send(path);
            }
        }
        Err(error) => eprintln!("{error}"),
    };
    // Reading a file must not count as a change, or every change would cause the next one.
    let config = Config::default()
        .with_event_kinds(EventKindMask::CORE)
        .with_follow_symlinks(false);
    let mut watcher = RecommendedWatcher::new(on_event, config).map_err(Error::Watch)?;
    watcher
        .watch(&root, RecursiveMode::Recursive)
        .map_err(Error::Watch)?;
    let watcher = Arc::new(Mutex::new(watcher));
    // If this came first, changes between the reading and the watching would be missed.
    let mut vault = Vault::open(&root, tz)?;
    vault.on_event(listener);
    let write_lock = vault.write_lock()?;
    let vault = Arc::new(Mutex::new(vault));

    let watched = Arc::clone(&vault);
    // The thread only ends when nothing else keeps the watcher.
    let system = Arc::downgrade(&watcher);
    std::thread::spawn(move || {
        // The notes that were still being written stay in it.
        let mut paths = BTreeSet::new();
        loop {
            if paths.is_empty() {
                let Ok(first) = changes.recv() else { return };
                paths.insert(first);
            }
            let start = Instant::now();
            while start.elapsed() < LONGEST_WAIT {
                // Programs write a file in parts.
                match changes.recv_timeout(REST) {
                    Ok(path) => paths.insert(path),
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                };
            }
            // The system does not watch new folders whose events it dropped.
            if paths.contains("")
                && let Some(system) = system.upgrade()
                && let Err(error) = lock(&system).watch(&root, RecursiveMode::Recursive)
            {
                eprintln!("{error}");
            }
            // Until another program is done with its write the vault still answers, and no change
            // is lost if that takes too long. The lock is not kept while this waits for the vault,
            // as whoever uses the vault can be waiting for the lock.
            loop {
                if let Err(error) = write_lock.take() {
                    eprintln!("{error}");
                }
                let mut vault = lock(&watched);
                paths = match write_lock.take_now() {
                    Ok(_locked) => vault.locked(|vault| vault.refresh(&paths)),
                    Err(error) if error.sqlite_error_code() == Some(ErrorCode::DatabaseBusy) => {
                        continue;
                    }
                    Err(_) => vault.refresh(&paths),
                };
                break;
            }
        }
    });
    Ok((vault, Watcher { _watcher: watcher }))
}

/// Runs this once no other program writes. Until then the vault answers others. It runs again if it
/// meets a note that a program without the lock is writing.
pub fn change<T>(
    vault: &Mutex<Vault>,
    mut run: impl FnMut(&mut Vault) -> Result<T>,
) -> Result<T> {
    let write_lock = lock(vault).write_lock()?;
    let _locked = write_lock.take()?;
    insist(|| lock(vault).locked(&mut run))
}

/// Also after a thread panicked with it, or one bug would stop all other requests of a server.
pub fn lock<T>(shared: &Mutex<T>) -> MutexGuard<'_, T> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

/// As in the index, and the empty path if everything may have changed.
fn changed_paths(root: &Path, event: &notify::Event) -> Vec<String> {
    if event.need_rescan() {
        return vec![String::new()];
    }
    // Windows reports the folder of every file that is written, whose other files are the same.
    let is_content =
        matches!(event.kind, EventKind::Modify(kind) if !matches!(kind, ModifyKind::Name(_)));
    let paths = event.paths.iter();
    let paths = paths.filter(|path| !(is_content && path.is_dir()));
    paths.filter_map(|path| vault_path(root, path)).collect()
}

fn vault_path(root: &Path, path: &Path) -> Option<String> {
    let names = path.strip_prefix(root).ok()?.iter();
    let names: Vec<&str> = names.map(|name| name.to_str()).collect::<Option<_>>()?;
    let path = names.join("/");
    (is_review_log(&path) || !names.into_iter().any(is_ignored)).then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::Flag;

    /// The system drops events when there are too many at once, like in a large `git checkout`.
    #[test]
    fn dropped_events_are_made_up_for_unless_the_vault_itself_is_gone() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        std::fs::create_dir_all(root.join("Bio")).unwrap();
        std::fs::write(root.join("Bio/old.md"), "- old >> card").unwrap();
        let mut vault = Vault::open(&root, jiff::tz::TimeZone::UTC).unwrap();
        let mut refresh = || {
            let event = notify::Event::new(EventKind::Other).set_flag(Flag::Rescan);
            let paths = changed_paths(&root, &event).into_iter().collect();
            vault.refresh(&paths);
            let cards = vault.cards().unwrap().iter();
            cards.map(|row| row.card.path.clone()).collect::<Vec<_>>()
        };
        std::fs::rename(root.join("Bio/old.md"), root.join("new.md")).unwrap();
        assert_eq!(refresh(), ["new.md"]);
        // This one is only in the index, which the other program shares.
        let mut other = Vault::open(&root, jiff::tz::TimeZone::UTC).unwrap();
        other.create("Bio/short.md", "- short >> life").unwrap();
        std::fs::remove_file(root.join("Bio/short.md")).unwrap();
        assert_eq!(refresh(), ["new.md"]);
        std::fs::rename(&root, dir.path().join("moved")).unwrap();
        assert_eq!(refresh(), ["new.md"]);
    }

    #[test]
    fn a_change_is_reported_although_the_index_is_damaged() {
        let dir = tempfile::tempdir().unwrap();
        let mut vault = Vault::open(dir.path(), jiff::tz::TimeZone::UTC).unwrap();
        let (sender, events) = std::sync::mpsc::channel();
        vault.on_event(move |event| drop(sender.send(event)));
        std::fs::write(dir.path().join(".fermate/index.db"), "damaged".repeat(1000)).unwrap();
        std::fs::create_dir(dir.path().join("Bio")).unwrap();
        std::fs::write(dir.path().join("Bio/new.md"), "- new >> card").unwrap();
        vault.refresh(&BTreeSet::from(["Bio".to_owned()]));
        assert_eq!(events.try_iter().count(), 1);
    }
}
