//! The tests of the TypeScript vault, on what this crate can do so far.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use gyrus_core::vault::{Base, Error, Vault};
use serde_json::json;
use tempfile::TempDir;

const CARD: &str = "- Nucleus >> DNA ^g-aaaaaa\n";

fn vault_with<T: AsRef<[u8]>>(files: &[(&str, T)]) -> (TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    for (path, content) in files {
        let path = dir.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }
    let vault = Vault::open(dir.path()).unwrap();
    (dir, vault)
}

fn content(vault: &Vault, path: &str) -> String {
    vault.read(path).unwrap().content
}

fn card_paths(vault: &Vault) -> Vec<&str> {
    let cards = vault.cards().unwrap().iter();
    cards.map(|row| row.card.path.as_str()).collect()
}

/// Every file outside of `.gyrus` with its bytes.
fn snapshot(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() && !path.ends_with(".gyrus") {
            files.extend(snapshot(&path));
        } else if path.is_file() {
            files.insert(path.clone(), std::fs::read(path).unwrap());
        }
    }
    files
}

#[test]
fn parallel_block_updates_to_one_note_are_all_kept() {
    let note: String = (0..20).map(|i| format!("- item {i} ^b-{i}\n")).collect();
    let (_dir, vault) = vault_with(&[("Inbox.md", note)]);
    let vault = Mutex::new(vault);
    std::thread::scope(|scope| {
        for i in 0..20 {
            let vault = &vault;
            scope.spawn(move || {
                let mut vault = vault.lock().unwrap();
                vault.update_block(&format!("b-{i}"), &format!("changed {i}"))
            });
        }
    });
    let changed: String = (0..20).map(|i| format!("- changed {i} ^b-{i}\n")).collect();
    assert_eq!(content(&vault.into_inner().unwrap(), "Inbox.md"), changed);
}

#[test]
fn a_write_based_on_an_old_version_is_refused() {
    let (dir, mut vault) = vault_with(&[("a.md", "old\n")]);
    let hash = vault.read("a.md").unwrap().hash;
    let first = vault.write("a.md", "first\n", Base::Hash(&hash)).unwrap();
    let refused = |result: Result<_, Error>| match result {
        Err(Error::Conflict { current, hash, .. }) => (current, hash),
        other => panic!("{other:?}"),
    };
    let current = ("first\n".to_owned(), first.hash.clone());
    assert_eq!(
        refused(vault.write("a.md", "second\n", Base::Hash(&hash))),
        current
    );
    assert_eq!(refused(vault.create("a", "second\n")), current);

    // The index does not know yet what another program wrote.
    std::fs::write(dir.path().join("a.md"), "other\n").unwrap();
    refused(vault.write("a.md", "second\n", Base::Hash(&first.hash)));
    std::fs::remove_file(dir.path().join("a.md")).unwrap();
    refused(vault.write("a.md", "second\n", Base::Hash(&first.hash)));
    assert!(!dir.path().join("a.md").exists());
}

#[test]
fn a_note_that_is_not_valid_utf_8_is_never_written() {
    let latin1 =
        b"- L\xe4nge >> Meter\n- Gr\xf6\xdfe >> Ma\xdf ^g-latin1\n\n[[Ziel]], [[Ziel|\xdc]]\n";
    let (dir, mut vault) = vault_with(&[
        ("Alt.md", &latin1[..]),
        ("Ziel.md", "\u{feff}- Fläche >> Quadratmeter\n".as_bytes()),
    ]);
    let before = snapshot(dir.path());
    let temp_id = |vault: &Vault, path: &str| {
        let mut cards = vault.cards().unwrap().iter().map(|row| &row.card);
        let card = cards.find(|card| card.path == path && card.block_id.is_none());
        vec![card.unwrap().temp_id.clone()]
    };
    let alt = temp_id(&vault, "Alt.md");
    let hash = vault.read("Alt.md").unwrap().hash;
    let results = [
        vault.ensure_ids("Alt.md", &alt).map(drop),
        vault.ensure_block_at("Alt.md", 0).map(drop),
        vault.update_block("g-latin1", "neu >> alt").map(drop),
        vault.append("Alt.md", "- neu").map(drop),
        vault.write("Alt.md", "neu\n", Base::Hash(&hash)).map(drop),
        vault.write("Alt.md", "neu\n", Base::Any).map(drop),
        vault.rename("Ziel.md", "Neues Ziel.md").map(drop),
    ];
    for result in results {
        let error = result.unwrap_err().to_string();
        assert!(error.starts_with("Alt.md is not valid UTF-8"), "{error}");
    }
    assert_eq!(snapshot(dir.path()), before);

    let ziel = temp_id(&vault, "Ziel.md");
    let id = &vault.ensure_ids("Ziel.md", &ziel).unwrap()[&ziel[0]];
    let expected = format!("\u{feff}- Fläche >> Quadratmeter ^{id}\n");
    assert_eq!(content(&vault, "Ziel.md"), expected);

    vault.rename("Alt.md", "Archiv/Alt").unwrap();
    vault.trash("Archiv/Alt.md").unwrap();
    let trashed = std::fs::read(dir.path().join(".trash/Archiv/Alt.md")).unwrap();
    assert_eq!(trashed, latin1);
}

#[test]
fn a_path_outside_of_the_vault_or_hidden_is_refused() {
    let (dir, mut vault) = vault_with(&[("vault/a.md", "a")]);
    drop(vault);
    let before = snapshot(dir.path());
    vault = Vault::open(dir.path().join("vault")).unwrap();
    for path in [
        "../b.md",
        "a/../../b.md",
        "..\\b.md",
        ".gyrus/b.md",
        "a/.b",
        "node_modules/b.md",
        "",
        "/",
        ".",
    ] {
        let refused = |result: Result<(), Error>| {
            assert!(matches!(result, Err(Error::InvalidPath(_))), "{path:?}");
        };
        refused(vault.write(path, "b", Base::Any).map(drop));
        refused(vault.write_binary(path, b"b"));
        refused(vault.rename("a.md", &format!("{path}/.md")).map(drop));
        refused(vault.trash(path).map(drop));
        refused(vault.read(path).map(drop));
    }
    assert_eq!(snapshot(dir.path()), before);
    vault.write("/./b//c.md", "c", Base::New).unwrap();
    assert_eq!(content(&vault, "b\\c.md"), "c");
    assert_eq!(vault.files().unwrap()[1].path, "b/c.md");
}

#[test]
fn a_copied_note_keeps_its_cards_without_the_original() {
    let (_dir, mut vault) = vault_with(&[("a.md", CARD), ("b.md", CARD)]);
    assert_eq!(card_paths(&vault), ["a.md"]);
    vault.trash("a.md").unwrap();
    assert_eq!(card_paths(&vault), ["b.md"]);
}

#[test]
fn a_second_file_of_the_same_name_gets_its_own_place_in_the_trash() {
    let (dir, mut vault) = vault_with::<&str>(&[]);
    let mut expected = BTreeMap::new();
    for (path, second) in [
        ("Bio.v1/a.md", ".trash/Bio.v1/a 2.md"),
        ("Bio.v1/LICENSE", ".trash/Bio.v1/LICENSE 2"),
    ] {
        for (content, place) in [("1", format!(".trash/{path}")), ("2", second.to_owned())] {
            vault.write(path, content, Base::New).unwrap();
            assert_eq!(vault.trash(path).unwrap(), place);
            expected.insert(dir.path().join(place), content.as_bytes().to_vec());
        }
    }
    assert_eq!(snapshot(dir.path()), expected);
}

#[test]
fn both_notes_are_kept_when_they_are_renamed_to_the_same_name() {
    let (_dir, mut vault) = vault_with(&[("a.md", "a"), ("b.md", "b")]);
    vault.rename("a.md", "c.md").unwrap();
    assert!(vault.rename("b.md", "c.md").is_err());
    assert_eq!(
        [content(&vault, "b.md"), content(&vault, "c.md")],
        ["b", "a"]
    );
}

#[test]
fn a_rename_keeps_every_link_to_the_note_and_leaves_those_to_others_with_its_name() {
    let (_dir, mut vault) = vault_with(&[
        ("Biology/bio/Cell.md", "[[#Core]], [[Cell#Core]]\n"),
        ("Prison/Cell.md", ""),
        (
            "Prison/Guard.md",
            "[[Cell]], ![[bio/Cell#Core|that one]], [[ Biology/bio/cell.md ]]\n",
        ),
    ]);
    let renamed = vault
        .rename("Biology/bio/Cell.md", "Biology/bio/Zelle")
        .unwrap();
    assert_eq!(renamed.updated, ["Biology/bio/Zelle.md", "Prison/Guard.md"]);
    assert_eq!(
        content(&vault, "Biology/bio/Zelle.md"),
        "[[#Core]], [[Zelle#Core]]\n"
    );
    assert_eq!(
        content(&vault, "Prison/Guard.md"),
        "[[Cell]], ![[Zelle#Core|that one]], [[Zelle]]\n"
    );
}

#[test]
fn renamed_moved_and_trashed_notes_of_the_demo_vault_stay_linked() {
    let demo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../demo-vault");
    let files = snapshot(&demo).into_iter();
    let files: Vec<_> = files
        .map(|(path, bytes)| (path.strip_prefix(&demo).unwrap().to_owned(), bytes))
        .collect();
    let files = files
        .iter()
        .map(|(path, bytes)| (path.to_str().unwrap(), bytes));
    let (_dir, mut vault) = vault_with(&files.collect::<Vec<_>>());

    let to = "Linear Algebra/Eigen/Eigenvalues and Eigenvectors.md";
    let renamed = vault
        .rename("Linear Algebra/03 Eigenvalues.md", to)
        .unwrap();
    assert_eq!(renamed.updated, ["Inbox.md", "Linear Algebra/course.md"]);
    let link = "[[Eigenvalues and Eigenvectors#Diagonalization]]";
    assert!(content(&vault, "Inbox.md").contains(link));
    let list = "- [[Eigenvalues and Eigenvectors]]\n- [[04 Determinants]]";
    assert!(content(&vault, "Linear Algebra/course.md").contains(list));
    assert!(card_paths(&vault).contains(&to));

    let moved = vault
        .rename_folder("Linear Algebra/Eigen", "Archive/Eigen")
        .unwrap();
    assert_eq!(moved, ["Archive/Eigen/Eigenvalues and Eigenvectors.md"]);
    assert!(content(&vault, "Inbox.md").contains(link));
    vault.trash("Inbox.md").unwrap();
    assert!(
        vault
            .files()
            .unwrap()
            .iter()
            .all(|file| file.path != "Inbox.md")
    );
}

#[test]
fn notes_with_a_dot_in_their_name_stay_notes_and_other_files_what_they_are() {
    let (_dir, mut vault) = vault_with(&[("Code/LICENSE", "MIT"), ("Code/a.md", CARD)]);
    assert_eq!(
        vault.create("Chapter 1.2", "").unwrap().path,
        "Chapter 1.2.md"
    );
    let renamed = vault.rename("Chapter 1.2.md", "Chapter 1.3").unwrap();
    assert_eq!(renamed.path, "Chapter 1.3.md");
    let moved = vault.rename_folder("Code/", "Old 0.9").unwrap();
    assert_eq!(moved, ["Old 0.9/LICENSE", "Old 0.9/a.md"]);
}

#[test]
fn a_card_never_gets_the_id_of_another_note() {
    let (_dir, mut vault) =
        vault_with(&[("a.md", ""), ("b.md", "- Ribosome >> RNA\n- Membrane\n")]);
    let temp_id = vault.cards().unwrap()[0].card.temp_id.clone();
    fastrand::seed(1);
    let taken = vault.ensure_block_at("b.md", 1).unwrap();
    vault
        .write("b.md", "- Ribosome >> RNA\n- Membrane\n", Base::Any)
        .unwrap();
    vault
        .write("a.md", &format!("- Nucleus ^{taken}\n"), Base::Any)
        .unwrap();
    fastrand::seed(1);
    let ids = vault
        .ensure_ids("b.md", std::slice::from_ref(&temp_id))
        .unwrap();
    assert_ne!(ids[&temp_id], taken);
    fastrand::seed(1);
    assert_ne!(vault.ensure_block_at("b.md", 1).unwrap(), taken);
}

#[test]
fn a_block_gets_one_id_and_keeps_every_other_byte() {
    let note = "# Maps\r\n\r\n- Kernel >> null space\r\n  of a map\r\n- Image\r\n";
    let (_dir, mut vault) = vault_with(&[("a.md", note)]);
    let temp_id = vault.cards().unwrap()[0].card.temp_id.clone();
    let id = vault.ensure_block_at("a.md", 3).unwrap();
    assert_eq!(vault.ensure_block_at("a.md", 2).unwrap(), id);
    assert_eq!(
        content(&vault, "a.md").replace(&format!(" ^{id}"), ""),
        note
    );
    assert!(vault.ensure_block_at("a.md", 1).is_err());

    // A device that still shows the card with its temporary id finds the one it got.
    vault.write("a.md", note, Base::Any).unwrap();
    let first = vault
        .ensure_ids("a.md", std::slice::from_ref(&temp_id))
        .unwrap();
    let again = vault
        .ensure_ids("a.md", std::slice::from_ref(&temp_id))
        .unwrap();
    assert_eq!(first, again);
    assert_eq!(first.len(), 1);
}

#[test]
fn only_the_lines_of_the_given_keys_change_in_the_frontmatter() {
    let note = "---\r\nexam: 2026-10-19\r\ntags: a\n...\r\n# Bio\nCell\r\n";
    let (_dir, mut vault) = vault_with(&[("course.md", note)]);
    let patch = [("exam", json!("2026-10-20")), ("exam_mode", json!(true))];
    vault.update_frontmatter("course.md", &patch).unwrap();
    assert_eq!(
        content(&vault, "course.md"),
        "---\r\nexam: 2026-10-20\r\ntags: a\nexam_mode: true\r\n...\r\n# Bio\nCell\r\n"
    );
    assert_eq!(vault.courses[0].exam.unwrap().to_string(), "2026-10-20");
}

/// Runs the test of this name again in a process that may only write files up to 1 MB. More than
/// that kills it in the middle of a write, or fails like a full disk if it ignores the signal.
#[cfg(unix)]
fn run_with_file_limit(test: &str, dir: &Path, setup: &str) -> std::process::ExitStatus {
    std::process::Command::new("sh")
        .args([
            "-c",
            &format!("{setup} ulimit -c 0; ulimit -f 2000; exec \"$@\""),
            "sh",
        ])
        .arg(std::env::current_exe().unwrap())
        .args(["--exact", test])
        .env("GYRUS_TEST_VAULT", dir)
        .stdout(std::process::Stdio::null())
        .status()
        .unwrap()
}

#[cfg(unix)]
#[test]
fn a_write_that_is_killed_or_finds_the_disk_full_keeps_the_old_note() {
    use std::os::unix::process::ExitStatusExt;
    const NAME: &str = "a_write_that_is_killed_or_finds_the_disk_full_keeps_the_old_note";
    if let Some(dir) = std::env::var_os("GYRUS_TEST_VAULT") {
        let result = Vault::open(dir)
            .unwrap()
            .write("a.md", &"x".repeat(4_000_000), Base::Any);
        assert!(matches!(result, Err(Error::File(..))), "{result:?}");
        return;
    }
    let (dir, vault) = vault_with(&[("a.md", CARD)]);
    drop(vault);
    let before = snapshot(dir.path());
    let full = run_with_file_limit(NAME, dir.path(), "trap '' XFSZ;");
    assert!(full.success());
    assert_eq!(snapshot(dir.path()), before);

    let killed = run_with_file_limit(NAME, dir.path(), "");
    assert!(killed.signal().is_some(), "{killed}");
    assert_eq!(
        std::fs::read(dir.path().join("a.md")).unwrap(),
        CARD.as_bytes()
    );
    let vault = Vault::open(dir.path()).unwrap();
    assert_eq!(card_paths(&vault), ["a.md"]);
    assert_eq!(vault.files().unwrap().len(), 1);
}
