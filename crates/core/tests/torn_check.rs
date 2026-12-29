use std::io::Write;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use fermate_core::fsrs::Rating;
use fermate_core::vault::Vault;
use fermate_core::watch;
use jiff::tz::TimeZone;
use tempfile::TempDir;

fn vault_with(files: &[(&str, &str)]) -> (TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    for (path, content) in files {
        let path = dir.path().join(path);
        std::fs::write(&path, content).unwrap();
        let file = std::fs::File::options().write(true).open(path).unwrap();
        // Some mounts let only the owner set a time.
        let _ = file.set_modified(SystemTime::now() - Duration::from_secs(60));
    }
    std::thread::sleep(Duration::from_millis(400));
    let vault = Vault::open(dir.path(), TimeZone::UTC).unwrap();
    (dir, vault)
}

fn age(path: &Path) -> i128 {
    let time = std::fs::metadata(path).unwrap().modified().unwrap();
    match SystemTime::now().duration_since(time) {
        Ok(age) => age.as_millis() as i128,
        Err(error) => -(error.duration().as_millis() as i128),
    }
}

/// Also runs with a clock that differs from the one of the disk.
#[test]
fn own_writes_are_in_the_index_at_once() {
    let files = [
        ("a.md", "- q >> a\n"),
        ("c.md", "# c\n"),
        ("d.md", "# d\n"),
    ];
    let (dir, mut vault) = vault_with(&files);
    std::fs::write(dir.path().join("d.md"), "now\n").unwrap();
    println!("PROBE age of a new file: {}", age(&dir.path().join("d.md")));
    let key = vault.cards().unwrap()[0].card.key.clone();
    let grade = vault.grade(&key, Rating::Good, 0, None, "");
    let grade = grade.map(|_| ()).map_err(|error| error.to_string());
    vault.append("c.md", "- three >> four").unwrap();
    println!("PROBE age of an own write: {}", age(&dir.path().join("c.md")));
    let cards = vault.cards().unwrap().iter();
    let appended = cards.filter(|row| row.card.path == "c.md").count();
    println!("PROBE grade {grade:?}, appended {appended}");
    assert_eq!((grade, appended), (Ok(()), 1));
}

#[test]
fn a_note_that_a_program_adds_to_all_the_time_still_shows_up() {
    for pause in [120, 30] {
        shows_up(pause);
    }
}

fn shows_up(pause: u64) {
    let (dir, _) = vault_with(&[("a.md", "- q >> a\n")]);
    let (vault, _watcher) = watch::open(dir.path(), TimeZone::UTC, |_| {}).unwrap();
    let mut file = std::fs::File::options()
        .append(true)
        .open(dir.path().join("a.md"))
        .unwrap();
    let mut seen = Vec::new();
    for i in 0..4800 / pause {
        writeln!(file, "- q{i} >> a{i}").unwrap();
        std::thread::sleep(Duration::from_millis(pause));
        seen.push(vault.lock().unwrap().cards().unwrap().len());
    }
    println!("PROBE cards seen with an append every {pause} ms: {:?}", seen.iter().step_by(seen.len() / 40).collect::<Vec<_>>());
    assert!(*seen.last().unwrap() > 1);
}

#[test]
fn the_time_of_a_note_never_goes_back() {
    let (dir, mut vault) = vault_with(&[("a.md", "old\n")]);
    let note = dir.path().join("a.md");
    let mut back = Vec::new();
    for _ in 0..5 {
        std::fs::write(&note, "typed\n").unwrap();
        let before = age(&note);
        let start = Instant::now();
        vault.append("a.md", "mine").unwrap();
        back.push(before + start.elapsed().as_millis() as i128 - age(&note));
    }
    println!("PROBE new time minus the one it replaced: {back:?}");
    assert!(back.iter().all(|ms| *ms >= 0));
}

#[test]
fn a_rename_goes_through_while_other_notes_arrive_one_after_the_other() {
    let names: Vec<String> = (0..80).map(|i| format!("n{i}.md")).collect();
    let mut files = vec![("Cell.md", "")];
    files.extend(names.iter().map(|name| (name.as_str(), "[[Cell]]\n")));
    let (dir, _) = vault_with(&files);
    let (vault, _watcher) = watch::open(dir.path(), TimeZone::UTC, |_| {}).unwrap();
    let vault: Arc<Mutex<Vault>> = vault;
    let folder = dir.path().to_owned();
    let copy = std::thread::spawn(move || {
        for name in names {
            std::fs::write(folder.join(name), "[[Cell]] newer\n").unwrap();
            std::thread::sleep(Duration::from_millis(50));
        }
    });
    std::thread::sleep(Duration::from_millis(300));
    let start = Instant::now();
    let renamed = watch::change(&vault, |vault| vault.rename("Cell.md", "Zelle.md"));
    let renamed = renamed.map(|_| ()).map_err(|error| error.to_string());
    println!(
        "PROBE rename while notes arrive: {renamed:?} after {} ms",
        start.elapsed().as_millis()
    );
    copy.join().unwrap();
    assert_eq!(renamed, Ok(()));
}

#[test]
fn a_review_of_another_program_while_a_rename_meets_linking_notes_for_more_than_a_minute() {
    let names: Vec<String> = (0..700).map(|i| format!("n{i:04}.md")).collect();
    let mut files = vec![("Cell.md", ""), ("z.md", "- z >> z ^zzz\n")];
    files.extend(names.iter().map(|name| (name.as_str(), "[[Cell]]\n")));
    let (dir, mut other) = vault_with(&files);
    let (vault, _watcher) = watch::open(dir.path(), TimeZone::UTC, |_| {}).unwrap();
    let folder = dir.path().to_owned();
    let copy = std::thread::spawn(move || {
        for name in names {
            std::fs::write(folder.join(name), "[[Cell]] newer\n").unwrap();
            std::thread::sleep(Duration::from_millis(100));
        }
    });
    std::thread::sleep(Duration::from_millis(500));
    let start = Instant::now();
    let rename = std::thread::spawn(move || {
        let renamed = watch::change(&vault, |vault| vault.rename("Cell.md", "Zelle.md"));
        renamed.map(|_| ()).map_err(|error| error.to_string())
    });
    std::thread::sleep(Duration::from_millis(500));
    let grade = other.grade("zzz:f", Rating::Good, 0, None, "");
    let grade = grade.map(|_| ()).map_err(|error| error.to_string());
    println!("\nPROBE grade of another program: {grade:?} after {} ms", start.elapsed().as_millis());
    let renamed = rename.join().unwrap();
    println!("PROBE rename during a long arrival: {renamed:?} after {} ms", start.elapsed().as_millis());
    copy.join().unwrap();
    assert_eq!((renamed, grade), (Ok(()), Ok(())));
}

#[test]
fn a_vault_answers_while_a_rename_goes_on_behind_a_sync_in_the_same_order() {
    let names: Vec<String> = (0..1000).map(|i| format!("n{i:04}.md")).collect();
    let mut files = vec![("Cell.md", "")];
    files.extend(names.iter().map(|name| (name.as_str(), "[[Cell]]\n")));
    let (dir, _) = vault_with(&files);
    let (vault, _watcher) = watch::open(dir.path(), TimeZone::UTC, |_| {}).unwrap();
    let folder = dir.path().to_owned();
    let renaming = Arc::clone(&vault);
    let start = Instant::now();
    let rename = std::thread::spawn(move || {
        let renamed = watch::change(&renaming, |vault| vault.rename("Cell.md", "Zelle.md"));
        renamed.map(|_| ()).map_err(|error| error.to_string())
    });
    let copy = std::thread::spawn(move || {
        for name in names {
            std::fs::write(folder.join(name), "[[Cell]] newer\n").unwrap();
            std::thread::sleep(Duration::from_millis(40));
        }
    });
    let mut silent = Duration::ZERO;
    while !rename.is_finished() {
        let asked = Instant::now();
        drop(vault.lock().unwrap());
        silent = silent.max(asked.elapsed());
        std::thread::sleep(Duration::from_millis(5));
    }
    println!("\nPROBE rename behind a sync: {:?} after {:?}, longest silence {silent:?}", rename.join().unwrap(), start.elapsed());
    copy.join().unwrap();
    assert!(silent < Duration::from_secs(3));
}
