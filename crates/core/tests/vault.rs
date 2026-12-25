//! The tests of the TypeScript vault, on what this crate can do so far.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use gyrus_core::fsrs::Rating;
use gyrus_core::schedule::Review;
use gyrus_core::vault::{Base, Error, Vault};
use jiff::{Timestamp, civil::date, tz::TimeZone};
use rusqlite::Connection;
use serde_json::json;
use tempfile::TempDir;

const CARD: &str = "- Nucleus >> DNA ^g-aaaaaa\n";
const KEY: &str = "g-aaaaaa:f";
const LOG: &str = ".gyrus/reviews.jsonl";

fn vault_with<T: AsRef<[u8]>>(files: &[(&str, T)]) -> (TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    for (path, content) in files {
        let path = dir.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }
    let vault = open(dir.path());
    (dir, vault)
}

fn open(dir: &Path) -> Vault {
    Vault::open(dir, TimeZone::UTC).unwrap()
}

/// Every file of the demo vault.
fn demo_vault() -> (TempDir, Vault) {
    let demo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../demo-vault");
    let files = snapshot(&demo).into_iter();
    let files: Vec<_> = files
        .map(|(path, bytes)| (path.strip_prefix(&demo).unwrap().to_owned(), bytes))
        .collect();
    let files = files
        .iter()
        .map(|(path, bytes)| (path.to_str().unwrap(), bytes));
    vault_with(&files.collect::<Vec<_>>())
}

fn time(text: &str) -> i64 {
    text.parse::<Timestamp>().unwrap().as_millisecond()
}

fn review_line(id: &str, ts: &str) -> String {
    format!("{{\"id\":\"{id}\",\"key\":\"{KEY}\",\"rating\":3,\"ts\":\"{ts}\"}}\n")
}

/// The ids of the reviews that count.
fn history<'a>(vault: &'a Vault, key: &str) -> Vec<&'a str> {
    let state = vault.state(key).into_iter();
    let history = state.flat_map(|state| &state.history);
    history.map(|review| review.id.as_str()).collect()
}

/// The schedule has to be the one that reading the whole log gives.
fn assert_same_after_opening(dir: &Path, vault: &Vault, key: &str) {
    let states = [vault, &open(dir)].map(|vault| format!("{:?}", vault.state(key)));
    assert_eq!(states[0], states[1]);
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
    let key = format!("{}:f", alt[0]);
    let hash = vault.read("Alt.md").unwrap().hash;
    let results = [
        vault.ensure_ids("Alt.md", &alt).map(drop),
        vault.ensure_block_at("Alt.md", 0).map(drop),
        vault.update_block("g-latin1", "neu >> alt").map(drop),
        vault.append("Alt.md", "- neu").map(drop),
        vault.write("Alt.md", "neu\n", Base::Hash(&hash)).map(drop),
        vault.write("Alt.md", "neu\n", Base::Any).map(drop),
        vault.rename("Ziel.md", "Neues Ziel.md").map(drop),
        vault.grade(&key, Rating::Good, 0, None, "").map(drop),
    ];
    for result in results {
        let error = result.unwrap_err().to_string();
        assert!(error.starts_with("Alt.md is not valid UTF-8"), "{error}");
    }
    assert_eq!(snapshot(dir.path()), before);
    assert!(vault.review_entries().is_empty());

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
    vault = open(&dir.path().join("vault"));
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
    let (_dir, mut vault) = demo_vault();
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

#[test]
fn grading_every_new_card_only_adds_ids_to_the_notes() {
    let (dir, mut vault) = demo_vault();
    let before = snapshot(dir.path());
    let new = vault.cards().unwrap().iter().map(|row| &row.card);
    let new = new.filter(|card| card.block_id.is_none());
    // As a browser has them that loaded the queue before the first review.
    let keys: Vec<String> = new.map(|card| card.key.clone()).collect();
    assert!(keys.len() > 10);

    let mut graded = HashSet::new();
    for key in &keys {
        let card = vault
            .grade(key, Rating::Good, 0, Some(5200), "web")
            .unwrap();
        assert_eq!(history(&vault, &card.row.card.key).len(), 1);
        graded.insert(card.row.card.key);
    }
    assert_eq!(graded.len(), keys.len());
    let without_ids = |bytes: &Vec<u8>| {
        let ids = graded.iter().map(|key| key.split(':').next().unwrap());
        let text = String::from_utf8_lossy(bytes).into_owned();
        ids.fold(text, |text, id| text.replace(&format!(" ^{id}"), ""))
    };
    let after = snapshot(dir.path());
    assert!(before.keys().eq(after.keys()));
    for (path, bytes) in &after {
        assert!(
            without_ids(bytes) == String::from_utf8_lossy(&before[path]),
            "{path:?}"
        );
    }

    let log = std::fs::read_to_string(dir.path().join(LOG)).unwrap();
    let line: serde_json::Value = serde_json::from_str(log.lines().next().unwrap()).unwrap();
    let id = &line["id"];
    let expected = json!({
        "id": id, "key": line["key"], "rating": 3, "ts": "1970-01-01T00:00:00.000Z", "ms": 5200, "src": "web",
    });
    assert_eq!(line, expected);
    let vault = open(dir.path());
    assert!(graded.iter().all(|key| history(&vault, key).len() == 1));
}

#[test]
fn undo_takes_back_one_review_after_the_other() {
    let (dir, mut vault) = vault_with(&[("Bio.md", CARD)]);
    for (n, rating) in [Rating::Easy, Rating::Again].into_iter().enumerate() {
        vault.grade(KEY, rating, n as i64, None, "").unwrap();
    }
    for left in [1, 0] {
        assert_eq!(vault.undo(2).unwrap().as_deref(), Some(KEY));
        assert_eq!(history(&vault, KEY).len(), left);
        assert_same_after_opening(dir.path(), &vault, KEY);
    }
    assert_eq!(vault.undo(2).unwrap(), None);
    assert_eq!(vault.due(2, None, None, 1).unwrap()[0].reps, 0);
}

#[test]
fn imported_reviews_count_once_and_in_the_order_of_their_time() {
    // The phone reviewed offline, so the copy has a later review than the log.
    let copy = ".gyrus/reviews (conflicted copy).jsonl";
    let (dir, mut vault) = vault_with(&[
        ("Bio.md", CARD),
        (LOG, &review_line("laptop", "2026-10-01T08:00:00Z")),
        (copy, &review_line("phone", "2026-10-10T08:00:00Z")),
    ]);
    let review = |id: &str, ts| Review {
        id: id.to_owned(),
        key: KEY.to_owned(),
        rating: Rating::Good,
        at: time(ts),
        ms: None,
        src: Some("anki".to_owned()),
    };
    let reviews = [
        review("b", "2026-10-07T08:00:00Z"),
        review("phone", "2026-10-10T08:00:00Z"),
        review("a", "2026-10-05T08:00:00Z"),
    ];
    assert_eq!(vault.import_reviews(&reviews).unwrap(), 2);
    assert_eq!(vault.import_reviews(&reviews).unwrap(), 0);
    assert_eq!(history(&vault, KEY), ["laptop", "a", "b", "phone"]);
    assert_same_after_opening(dir.path(), &vault, KEY);
}

#[test]
fn log_lines_that_are_json_but_no_reviews_are_skipped() {
    let valid = review_line("ok", "2026-10-19T08:12:44.120Z");
    let broken = [
        "null\n".to_owned(),
        "5\n".to_owned(),
        valid.replace(":3", ":0"),
        valid.replace(":3", ":\"3\""),
        valid.replace("ts", "time"),
        valid.replace("10-19", "02-30"),
        valid.replace("\"id\"", "\"name\""),
    ];
    let odd = valid.replace('}', ",\"ms\":{},\"src\":[]}");
    let log = broken.concat() + &odd;
    let (_dir, vault) = vault_with(&[("Bio.md", CARD), (LOG, &log)]);
    assert_eq!(history(&vault, KEY), ["ok"]);
    let queue = vault.due(time("2026-10-30T08:00:00Z"), None, None, 10);
    assert_eq!(queue.unwrap()[0].row.card.key, KEY);
}

#[test]
fn a_log_of_300_000_reviews_opens_and_takes_one_more() {
    let start = time("2020-01-01T00:00:00Z");
    let review = |i: i64| {
        let ts = Timestamp::from_millisecond(start + i * 600_000).unwrap();
        let key = i % 10_000;
        format!("{{\"id\":\"r{i}\",\"key\":\"g-{key}:f\",\"rating\":3,\"ts\":\"{ts}\"}}\n")
    };
    let log: String = (0..300_000).map(review).collect();
    let (_dir, mut vault) = vault_with(&[("Bio.md", "- Nucleus >> DNA ^g-9999\n"), (LOG, &log)]);
    assert_eq!(vault.review_entries().len(), 300_000);
    let key = "g-9999:f";
    assert_eq!(history(&vault, key).len(), 30);
    let now = time("2026-10-01T00:00:00Z");
    vault.grade(key, Rating::Good, now, None, "").unwrap();
    assert_eq!(history(&vault, key).len(), 31);
}

#[test]
fn the_next_review_is_kept_when_a_crash_left_half_a_line() {
    let (dir, mut vault) = vault_with(&[("Bio.md", CARD)]);
    let log = dir.path().join(LOG);
    // Also in the middle of a character.
    let torn = &"{\"id\":\"torn\",\"key\":\"g-ä".as_bytes()[..23];
    assert!(std::str::from_utf8(torn).is_err());
    let first = review_line("first", "2026-10-19T08:00:00Z");
    for (before, reviews) in [(torn, 1), (first.trim_end().as_bytes(), 2)] {
        std::fs::write(&log, before).unwrap();
        let now = time("2026-10-20T08:00:00Z");
        vault.grade(KEY, Rating::Good, now, None, "").unwrap();
        assert_eq!(history(&vault, KEY).len(), reviews);
        assert!(std::fs::read(&log).unwrap().starts_with(before));
    }
}

#[test]
fn an_append_schedules_the_same_as_opening() {
    let first = review_line("first", "2026-10-19T09:00:00Z");
    let undo = "{\"id\":\"u\",\"undo\":\"later\",\"ts\":\"2026-10-21T09:00:00Z\"}\n";
    let with = |before: &str, id, ts| before.to_owned() + &review_line(id, ts);
    let undone = first.clone() + undo;
    let cases = [
        // Earlier, in another time zone.
        (&first, with(&first, "zone", "2026-10-19T10:00:00+05:00")),
        // Undone before it arrives.
        (&undone, with(&undone, "later", "2026-10-20T09:00:00Z")),
        // Replaced by a folder sync.
        (
            &first,
            review_line("other", "2026-10-18T09:00:00Z") + &first,
        ),
    ];
    for (before, after) in cases {
        let (dir, mut vault) = vault_with(&[("Bio.md", CARD), (LOG, before)]);
        std::fs::write(dir.path().join(LOG), after).unwrap();
        assert!(vault.load_reviews().unwrap());
        assert!(!vault.load_reviews().unwrap());
        assert_same_after_opening(dir.path(), &vault, KEY);
    }
}

#[test]
fn the_reviews_in_conflict_copies_count_once_on_both_devices() {
    let mut devices = [
        vault_with(&[("Bio.md", CARD)]),
        vault_with(&[("Bio.md", CARD)]),
    ];
    let path = |device: &(TempDir, Vault), name| device.0.path().join(".gyrus").join(name);
    let read =
        |device: &(TempDir, Vault)| std::fs::read_to_string(path(device, "reviews.jsonl")).unwrap();
    let mut counted = Vec::new();
    let mut now = 0;
    let mut grade = |(_, vault): &mut (TempDir, Vault), counted: &mut Vec<i64>, rating| {
        now += 86_400_000;
        vault.grade(KEY, rating, now, None, "").unwrap();
        counted.push(now);
    };
    let undo = |(_, vault): &mut (TempDir, Vault), counted: &mut Vec<i64>| {
        vault.undo(0).unwrap();
        counted.pop();
    };
    let assert_counted = |(dir, vault): &mut (TempDir, Vault), counted: &[i64]| {
        vault.load_reviews().unwrap();
        let state = vault.state(KEY).unwrap();
        let history: Vec<i64> = state.history.iter().map(|review| review.at).collect();
        assert_eq!(history, counted);
        assert_same_after_opening(dir.path(), vault, KEY);
    };

    grade(&mut devices[0], &mut counted, Rating::Good);
    grade(&mut devices[0], &mut counted, Rating::Good);
    std::fs::write(path(&devices[1], "reviews.jsonl"), read(&devices[0])).unwrap();
    assert_counted(&mut devices[1], &counted);
    undo(&mut devices[1], &mut counted);

    let copies = [
        "reviews.sync-conflict-20261001-120000-ABCDEFG.jsonl",
        "reviews (conflicted copy).jsonl",
    ];
    for (i, name) in copies.into_iter().enumerate() {
        for device in &mut devices {
            grade(device, &mut counted, Rating::Good);
            grade(device, &mut counted, Rating::Again);
            undo(device, &mut counted);
        }
        let (kept, copy) = (read(&devices[i]), read(&devices[1 - i]));
        for device in &mut devices {
            std::fs::write(path(device, name), &copy).unwrap();
            std::fs::write(path(device, "reviews.jsonl"), &kept).unwrap();
            assert_counted(device, &counted);
        }
        grade(&mut devices[0], &mut counted, Rating::Again);
        undo(&mut devices[0], &mut counted);
        assert_counted(&mut devices[0], &counted);
        assert!(read(&devices[0]).starts_with(&kept));
        assert_eq!(
            std::fs::read_to_string(path(&devices[0], name)).unwrap(),
            copy
        );
    }
}

#[test]
fn the_queue_ends_with_the_local_day_also_when_the_clock_of_a_device_is_ahead() {
    for (zone, is_due_today) in [("Europe/Berlin", true), ("UTC", false)] {
        let (dir, _) = vault_with(&[("Bio.md", CARD), ("New.md", "- a >> b\n")]);
        let mut vault = Vault::open(dir.path(), TimeZone::get(zone).unwrap()).unwrap();
        let ahead = time("2026-10-20T00:00:05Z");
        vault.grade(KEY, Rating::Again, ahead, None, "").unwrap();
        let queue = |now| -> Vec<String> {
            let queue = vault.due(time(now), None, None, 10).unwrap().into_iter();
            queue.map(|due| due.row.card.key).collect()
        };
        let before = queue("2026-10-19T23:59:55Z");
        assert!(before[0].starts_with("h-"));
        assert_eq!(
            before[1..].contains(&KEY.to_owned()),
            is_due_today,
            "{zone}"
        );
        assert!(queue("2026-10-20T00:00:00Z").contains(&KEY.to_owned()));
    }
}

#[test]
fn a_card_is_scheduled_for_the_course_its_note_was_moved_to() {
    let days = ["01", "02", "06"].map(|day| review_line(day, &format!("2026-10-{day}T08:00:00Z")));
    let (dir, mut vault) = vault_with(&[
        ("Bio/course.md", "---\nexam: 2026-10-12\n---\n"),
        ("Bio/Cell.md", CARD),
        ("Chemistry/course.md", ""),
        (LOG, &days.concat()),
    ]);
    let due = |vault: &Vault| vault.state(KEY).unwrap().card.due;
    let before = due(&vault);
    vault.rename("Bio/Cell.md", "Chemistry/Cell.md").unwrap();
    let moved = due(&vault);
    assert_ne!(moved, before);
    assert_same_after_opening(dir.path(), &vault, KEY);

    // Of two copies the first counts.
    vault.create("Bio/Copy", CARD).unwrap();
    assert_eq!(due(&vault), before);
    vault.trash("Bio/Copy.md").unwrap();
    assert_eq!(due(&vault), moved);

    let exam = [("exam", json!("2026-10-12"))];
    vault
        .update_frontmatter("Chemistry/course.md", &exam)
        .unwrap();
    assert_eq!(due(&vault), before);
}

#[test]
fn exam_mode_keeps_every_due_date_before_the_exam() {
    let (_dir, mut vault) = demo_vault();
    let now = time("2026-10-19T10:00:00Z");
    let course = Some("Linear Algebra");
    let queue = vault.due(now, course, None, 5).unwrap();
    assert_eq!(queue.len(), 5);
    let last_day = TimeZone::UTC
        .to_timestamp(date(2026, 11, 8).at(0, 0, 0, 0))
        .unwrap()
        .as_millisecond();
    for card in queue {
        assert!(card.intervals[3] <= last_day);
        let graded = vault
            .grade(&card.row.card.key, Rating::Easy, now, None, "")
            .unwrap();
        assert_eq!(graded.due, Some(card.intervals[3]));
    }
}

/// Another program that keeps the index locked as long as reading a large vault for the first time
/// takes, and then has changed it with this.
fn use_index(dir: &Path, sql: &str) -> std::thread::JoinHandle<()> {
    let index = Connection::open(dir.join(".gyrus/index.db")).unwrap();
    index
        .execute_batch(&format!("BEGIN IMMEDIATE; {sql}"))
        .unwrap();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(5500));
        index.execute_batch("COMMIT").unwrap();
    })
}

#[test]
fn a_program_that_uses_the_index_at_the_same_time_is_waited_for() {
    let (dir, mut vault) = vault_with(&[("Bio.md", "- Nucleus >> DNA\n")]);
    let key = vault.cards().unwrap()[0].card.key.clone();
    let other = use_index(dir.path(), "UPDATE files SET title = 'Bio'");
    let graded = vault.grade(&key, Rating::Good, 0, None, "").unwrap();
    other.join().unwrap();
    assert_eq!(history(&vault, &graded.row.card.key).len(), 1);

    // Both found the same new note.
    std::fs::write(dir.path().join("Cell.md"), CARD).unwrap();
    let sql = "INSERT INTO files (path, mtime, size) VALUES ('Cell.md', 0, 0)";
    let other = use_index(dir.path(), sql);
    vault.sync().unwrap();
    other.join().unwrap();
    assert_eq!(card_paths(&vault), ["Bio.md", "Cell.md"]);
}

#[test]
fn several_programs_can_open_a_vault_without_a_current_index_at_once() {
    for round in 0..20 {
        let (dir, vault) = vault_with(&[("Bio.md", CARD)]);
        drop(vault);
        let index = dir.path().join(".gyrus/index.db");
        if round % 2 == 0 {
            std::fs::remove_file(index).unwrap();
        } else {
            let index = Connection::open(index).unwrap();
            index.pragma_update(None, "user_version", 8).unwrap();
        }
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| assert_eq!(card_paths(&open(dir.path())), ["Bio.md"]));
            }
        });
    }
}

#[test]
fn a_vault_opens_with_every_other_card_and_review_while_files_are_deleted() {
    let paths: Vec<String> = (0..50).map(|i| format!("{i}.md")).collect();
    let mut files: Vec<_> = paths
        .iter()
        .map(|path| (&**path, "- a >> b\n".to_owned()))
        .collect();
    files.push(("z/Cell.md", CARD.to_owned()));
    files.push((LOG, review_line("a", "2026-10-01T08:00:00Z")));
    let (dir, vault) = vault_with(&files);
    drop(vault);
    let is_over = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let other = scope.spawn(|| {
            let folders: Vec<_> = (0..10)
                .map(|i| dir.path().join(format!("gone/{i}")))
                .collect();
            let note = |i| dir.path().join(format!("gone {i}.md"));
            let copy = |i| dir.path().join(format!(".gyrus/reviews ({i}).jsonl"));
            while !is_over.load(Ordering::Relaxed) {
                for (i, folder) in folders.iter().enumerate() {
                    std::fs::create_dir_all(folder).unwrap();
                    for j in 0..5 {
                        std::fs::write(folder.join(format!("{j}.md")), "- gone >> gone").unwrap();
                    }
                    std::fs::write(note(i), "- gone >> gone").unwrap();
                    std::fs::write(copy(i), "").unwrap();
                }
                for (i, folder) in folders.iter().enumerate() {
                    std::fs::remove_dir_all(folder).unwrap();
                    std::fs::remove_file(note(i)).unwrap();
                    std::fs::remove_file(copy(i)).unwrap();
                }
            }
        });
        let opened: Result<Vec<_>, Error> = (0..300)
            .map(|_| {
                let vault = Vault::open(dir.path(), TimeZone::UTC)?;
                let paths = card_paths(&vault).into_iter();
                let others = paths.filter(|path| !path.starts_with("gone")).count();
                Ok((others, history(&vault, KEY).len()))
            })
            .collect();
        is_over.store(true, Ordering::Relaxed);
        other.join().unwrap();
        assert_eq!(opened.unwrap(), [(51, 1); 300]);
    });
}

#[test]
fn what_several_programs_write_to_the_same_note_at_once_is_kept() {
    const NAME: &str = "what_several_programs_write_to_the_same_note_at_once_is_kept";
    if let Ok(program) = std::env::var("GYRUS_TEST_PROGRAM") {
        let mut vault = open(Path::new(&std::env::var_os("GYRUS_TEST_VAULT").unwrap()));
        if program != "grade" {
            for i in 0..1000 {
                vault.append("Bio.md", &format!("- {program} {i}")).unwrap();
            }
            return;
        }
        let cards = vault.cards().unwrap().iter();
        let keys: Vec<String> = cards.map(|row| row.card.key.clone()).collect();
        for key in keys {
            vault.grade(&key, Rating::Good, 0, None, "").unwrap();
        }
        return;
    }
    let lines = |name, end, count| (0..count).map(move |i| format!("- {name} {i}{end}"));
    let cards: Vec<String> = lines("question", " >> answer", 100).collect();
    let (dir, vault) = vault_with(&[("Bio.md", cards.join("\n") + "\n")]);
    drop(vault);
    let programs = ["a", "b", "grade"].map(|program| {
        std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", NAME])
            .env("GYRUS_TEST_VAULT", dir.path())
            .env("GYRUS_TEST_PROGRAM", program)
            .spawn()
            .unwrap()
    });
    // All of them have to end before the folder is deleted.
    let ends = programs.map(|mut program| program.wait().unwrap());
    assert!(ends.iter().all(|end| end.success()));

    let vault = open(dir.path());
    let note = content(&vault, "Bio.md");
    let appended = |name| note.lines().filter(move |line| line.starts_with(name));
    assert!(appended("- a ").eq(lines("a", "", 1000)));
    assert!(appended("- b ").eq(lines("b", "", 1000)));
    let questions = note.lines().take(100);
    assert!(
        questions.eq(vault
            .cards()
            .unwrap()
            .iter()
            .zip(&cards)
            .map(|(row, line)| {
                let id = row.card.block_id.as_ref().unwrap();
                assert_eq!(history(&vault, &row.card.key).len(), 1);
                format!("{line} ^{id}")
            }))
    );
    assert_eq!(note.lines().count(), 2100);
}

#[test]
fn links_are_kept_when_two_programs_rename_a_note_at_once_and_a_third_adds_some() {
    const NAME: &str =
        "links_are_kept_when_two_programs_rename_a_note_at_once_and_a_third_adds_some";
    if let Ok(program) = std::env::var("GYRUS_TEST_PROGRAM") {
        let dir = PathBuf::from(std::env::var_os("GYRUS_TEST_VAULT").unwrap());
        let mut vault = open(&dir);
        let has = |path| dir.join(path).exists();
        if program != "link" {
            while !has("new 9.md") {
                std::thread::yield_now();
            }
            vault.rename("Cell.md", &program).unwrap();
            return;
        }
        for i in 0.. {
            if !has("Cell.md") {
                return;
            }
            let link = |_: &str| Ok(if has("Cell.md") { "[[Cell]]\n" } else { "" }.to_owned());
            vault.edit(&format!("new {i}.md"), link).unwrap();
        }
    }
    let paths: Vec<String> = (0..100).map(|i| format!("{i}.md")).collect();
    let mut notes: Vec<_> = paths.iter().map(|path| (&**path, "[[Cell]]\n")).collect();
    notes.push(("Cell.md", CARD));
    let (dir, vault) = vault_with(&notes);
    drop(vault);
    let programs = ["X.md", "Y.md", "link"].map(|program| {
        std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", NAME])
            .env("GYRUS_TEST_VAULT", dir.path())
            .env("GYRUS_TEST_PROGRAM", program)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap()
    });
    let [x, y, link] = programs.map(|mut program| program.wait().unwrap().success());
    assert!(link && x != y);

    let name = if x { "X" } else { "Y" };
    let mut notes = snapshot(dir.path());
    let moved = notes.remove(&dir.path().join(format!("{name}.md")));
    assert_eq!(moved.as_deref(), Some(CARD.as_bytes()));
    assert!(notes.len() >= 110);
    let link = format!("[[{name}]]\n");
    let is_dead = |content: &Vec<u8>| content != link.as_bytes();
    assert_eq!(notes.values().filter(|note| is_dead(note)).count(), 0);
    let backlinks = open(dir.path()).backlinks(&format!("{name}.md")).unwrap();
    assert_eq!(backlinks.len(), notes.len());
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
        let result = open(Path::new(&dir)).write("a.md", &"x".repeat(4_000_000), Base::Any);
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
    let vault = open(dir.path());
    assert_eq!(card_paths(&vault), ["a.md"]);
    assert_eq!(vault.files().unwrap().len(), 1);
}

#[cfg(unix)]
#[test]
fn a_rename_that_is_killed_can_be_repeated_and_one_that_fails_changes_nothing() {
    use std::os::unix::process::ExitStatusExt;
    const NAME: &str = "a_rename_that_is_killed_can_be_repeated_and_one_that_fails_changes_nothing";
    const NOTES: [&str; 3] = ["1.md", "Cell.md", "z.md"];
    if let Some(dir) = std::env::var_os("GYRUS_TEST_VAULT") {
        let result = open(Path::new(&dir)).rename("Cell.md", "Bio/Zelle.md");
        assert!(matches!(result, Err(Error::File(..))), "{result:?}");
        return;
    }
    // The process ends at the one note that is too large for it to write.
    for large in NOTES {
        let notes = NOTES.map(|path| {
            let start = if path == "Cell.md" {
                CARD
            } else {
                "[[Cell#Core]]\n"
            };
            let code = if path == large { 2_100_000 } else { 0 };
            (path, format!("{start}```\n{}\n```\n", "x".repeat(code)))
        });
        let (dir, vault) = vault_with(&notes);
        drop(vault);
        let before = snapshot(dir.path());
        let full = run_with_file_limit(NAME, dir.path(), "trap '' XFSZ;");
        assert!(full.success());
        assert!(snapshot(dir.path()) == before, "{large}");

        let killed = run_with_file_limit(NAME, dir.path(), "");
        assert!(killed.signal().is_some(), "{killed}");
        let mut vault = open(dir.path());
        vault.rename("Cell.md", "Bio/Zelle.md").unwrap();
        let files = vault.files().unwrap().into_iter().map(|file| file.path);
        assert!(files.eq(["1.md", "Bio/Zelle.md", "z.md"]));
        for (path, content_before) in &notes {
            let path = if *path == "Cell.md" {
                "Bio/Zelle.md"
            } else {
                path
            };
            let expected = content_before.replace("[[Cell", "[[Zelle");
            assert!(content(&vault, path) == expected, "{large}: {path}");
        }
    }
}

#[cfg(unix)]
#[test]
fn a_file_that_cannot_be_deleted_gets_no_second_copy() {
    use std::os::unix::fs::PermissionsExt;
    let (dir, mut vault) = vault_with(&[("Locked/Cell.md", CARD), ("links.md", "[[Cell]]\n")]);
    let before = snapshot(dir.path());
    let set_mode = |mode| {
        let permissions = std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(dir.path().join("Locked"), permissions).unwrap();
    };
    set_mode(0o500);
    let renamed = vault.rename("Locked/Cell.md", "Zelle.md");
    let trashed = vault.trash("Locked/Cell.md");
    set_mode(0o700);
    assert!(matches!(renamed, Err(Error::File(..))), "{renamed:?}");
    assert!(matches!(trashed, Err(Error::File(..))), "{trashed:?}");
    assert_eq!(snapshot(dir.path()), before);
}
