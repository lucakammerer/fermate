//! The tests of the TypeScript vault, on what this crate can do so far.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, mpsc};
use std::time::{Duration, Instant};

use fermate_core::fsrs::Rating;
use fermate_core::markdown::extract_links;
use fermate_core::notes::{
    Highlight, add_highlight, daily_note, link_mention, preview, save_attachment, tagged, unlinked,
};
use fermate_core::plan::{Action, ImportPlan, PlannedFile, Step, apply_plan, resolve_plan};
use fermate_core::schedule::Review;
use fermate_core::vault::{Base, Error, Event, NoteLine, SaveId, Shown, Vault};
use fermate_core::watch::{self, Watcher};
use jiff::{Timestamp, civil::date, tz::TimeZone};
use rusqlite::Connection;
use serde_json::json;
use tempfile::TempDir;

const CARD: &str = "- Nucleus >> DNA ^g-aaaaaa\n";
const KEY: &str = "g-aaaaaa:f";
const LOG: &str = ".fermate/reviews.jsonl";

fn vault_with<T: AsRef<[u8]>>(files: &[(&str, T)]) -> (TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    for (path, content) in files {
        let path = dir.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, content).unwrap();
        // As if nobody had written it just now.
        let file = std::fs::File::options().write(true).open(path).unwrap();
        let before = std::time::SystemTime::now() - Duration::from_secs(60);
        file.set_modified(before).unwrap();
    }
    let vault = open(dir.path());
    (dir, vault)
}

fn open(dir: &Path) -> Vault {
    Vault::open(dir, TimeZone::UTC).unwrap()
}

/// A vault that notices what other programs change.
struct Watched {
    dir: TempDir,
    vault: Arc<Mutex<Vault>>,
    events: mpsc::Receiver<Event>,
    _watcher: Watcher,
}

impl Watched {
    fn new((dir, _): (TempDir, Vault)) -> Self {
        Self::open(dir)
    }

    fn open(dir: TempDir) -> Self {
        let (sender, events) = mpsc::channel();
        let listener = move |event| drop(sender.send(event));
        let (vault, watcher) = watch::open(dir.path(), TimeZone::UTC, listener).unwrap();
        Self {
            _watcher: watcher,
            dir,
            vault,
            events,
        }
    }

    fn vault(&self) -> MutexGuard<'_, Vault> {
        self.vault.lock().unwrap()
    }

    fn write(&self, path: &str, content: &str) {
        std::fs::write(self.dir.path().join(path), content).unwrap();
    }

    fn wait_until(&self, is_met: impl Fn(&Vault) -> bool) {
        let start = Instant::now();
        while !is_met(&self.vault()) {
            assert!(start.elapsed() < Duration::from_secs(5), "not noticed");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Waits for these events and allows no others. Afterwards the vault has to give the same as
    /// one that was just opened.
    fn expect_events(&self, expected: &[&str]) {
        let expected: Vec<String> = expected.iter().map(|event| event.to_string()).collect();
        let mut events = Vec::new();
        while !expected.iter().all(|event| events.contains(event)) {
            match self.events.recv_timeout(Duration::from_secs(5)) {
                Ok(event) => events.push(event_name(event)),
                Err(_) => panic!("{events:?} instead of {expected:?}"),
            }
        }
        events.extend(self.events.try_iter().map(event_name));
        events.sort();
        assert_eq!(events, expected);
        let (vault, fresh) = (self.vault(), open(self.dir.path()));
        assert_eq!(json!(vault.cards().unwrap()), json!(fresh.cards().unwrap()));
        for row in fresh.cards().unwrap() {
            let states = [&*vault, &fresh].map(|vault| vault.state(&row.card.key));
            assert_eq!(format!("{:?}", states[0]), format!("{:?}", states[1]));
        }
    }
}

fn listen(vault: &mut Vault) -> mpsc::Receiver<Event> {
    let (sender, events) = mpsc::channel();
    vault.on_event(move |event| drop(sender.send(event)));
    events
}

fn event_name(event: Event) -> String {
    match event {
        Event::File {
            path,
            hash,
            deleted,
        } => {
            assert_eq!(hash.is_some(), !deleted && path.ends_with(".md"));
            format!("{}{path}", if deleted { '-' } else { '+' })
        }
        Event::Reviews => "reviews".to_owned(),
    }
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

/// Every file outside of `.fermate` with its bytes.
fn snapshot(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() && !path.ends_with(".fermate") {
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
fn a_save_is_made_only_once() {
    let (dir, mut vault) = vault_with(&[("a.md", "old\n")]);
    let hash = vault.read("a.md").unwrap().hash;
    let save = |vault: &mut Vault, base, n| {
        let save = SaveId {
            page: "p".into(),
            n,
        };
        match vault.save("a.md", "mine\n", Base::Hash(base), Some(&save)) {
            Ok(_) => Ok(()),
            Err(Error::Conflict { arrived, .. }) => Err(arrived),
            Err(error) => panic!("{error}"),
        }
    };
    assert_eq!(save(&mut vault, &hash, 2), Ok(()));
    drop(vault);
    // As it was before, in a vault that is opened again.
    std::fs::write(dir.path().join("a.md"), "old\n").unwrap();
    let mut vault = open(dir.path());
    for n in [1, 2] {
        assert_eq!(save(&mut vault, &hash, n), Err(true));
    }
    assert_eq!(save(&mut vault, "stale", 3), Err(false));
    assert_eq!(content(&vault, "a.md"), "old\n");
    assert_eq!(save(&mut vault, &hash, 3), Ok(()));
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
        assert_eq!(
            error,
            "Alt.md is not valid UTF-8, so it cannot be changed. Save it as UTF-8 first."
        );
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
        ".fermate/b.md",
        "a/.b",
        "b\0.md",
        "node_modules/b.md",
        "",
        "/",
        ".",
    ] {
        let refused = |result: Result<(), Error>| {
            assert!(matches!(result, Err(Error::InvalidPath(_))), "{path:?}");
        };
        refused(vault.write(path, "b", Base::Any).map(drop));
        refused(vault.write_binary(|_| path.to_owned(), b"b"));
        refused(vault.rename("a.md", &format!("{path}/.md")).map(drop));
        refused(vault.trash(path).map(drop));
        refused(vault.read(path).map(drop));
    }
    assert_eq!(snapshot(dir.path()), before);
    vault.write("/./b//c.md", "c", Base::New).unwrap();
    assert_eq!(content(&vault, "b\\c.md"), "c");
    assert_eq!(vault.files().unwrap()[1].path, "b/c.md");
}

/// Bad zip files leave such names on macOS and Linux.
#[cfg(unix)]
#[test]
fn a_note_with_a_backslash_in_its_name_is_not_taken_for_another() {
    const NOTE: &str = "Bio\\Cell.md";
    let (dir, mut vault) = vault_with(&[("Bio/Cell.md", CARD), (NOTE, "- a >> b\n")]);
    let mut cards = vault.cards().unwrap().iter();
    let key = cards.find(|row| row.card.path == NOTE).unwrap();
    let key = key.card.key.clone();
    let graded = vault.grade(&key, Rating::Good, 0, None, "").unwrap();
    assert_eq!(graded.reps, 1);
    vault.append(NOTE, "- c >> d").unwrap();
    let note = content(&vault, NOTE);
    assert!(note.starts_with("- a >> b ^g-") && note.ends_with("\n- c >> d\n"));
    assert_eq!(vault.trash(NOTE).unwrap(), format!(".trash/{NOTE}"));
    // A path from Windows still means the folder.
    assert_eq!(content(&vault, NOTE), CARD);
    assert_eq!(vault.create("Bio\\Core", "").unwrap().path, "Bio/Core.md");
    assert!(dir.path().join("Bio/Core.md").exists());
}

#[cfg(unix)]
#[test]
fn a_backslash_stays_in_the_name_of_a_file_that_is_imported_or_moves_with_its_folder() {
    let (dir, mut vault) = vault_with(&[
        ("Bio\\Cell.md", "a"),
        ("Bio/x\\y.md", "[[Bio/z]]\n"),
        ("Bio/z.md", ""),
    ]);
    let import = plan(&[("Bio\\Cell.md", "new")]);
    let target = "Bio\\Cell (imported).md";
    for action in [Action::Rename, Action::Skip] {
        let step = apply_plan(&mut vault, &import).unwrap().steps.remove(0);
        assert_eq!((step.action, step.target.as_str()), (action, target));
    }
    let moved = vault.rename_folder("Bio", "Chem").unwrap();
    assert_eq!(moved, ["Chem/x\\y.md", "Chem/z.md"]);
    let paths = [target, "Bio\\Cell.md", "Chem/x\\y.md", "Chem/z.md"];
    assert!(paths.iter().all(|path| dir.path().join(path).exists()));
    let files = vault.files().unwrap().into_iter().map(|file| file.path);
    assert_eq!(files.collect::<Vec<_>>(), paths);
    assert_eq!(content(&vault, "Chem/x\\y.md"), "[[z]]\n");
}

#[cfg(unix)]
#[test]
fn notes_stay_in_a_folder_with_a_backslash_in_its_name() {
    let (dir, mut vault) = vault_with(&[("Bio\\Sub/a.md", CARD)]);
    vault.rename("Bio\\Sub/a.md", "Bio\\Sub/b.md").unwrap();
    vault.create("Bio\\Sub/New/c", "").unwrap();
    let paths = ["Bio\\Sub/New/c.md", "Bio\\Sub/b.md"].map(|path| dir.path().join(path));
    assert!(snapshot(dir.path()).into_keys().eq(paths));
}

#[test]
fn a_copied_note_keeps_its_cards_without_the_original() {
    let (_dir, mut vault) = vault_with(&[("a.md", CARD), ("b.md", CARD)]);
    assert_eq!(card_paths(&vault), ["a.md"]);
    vault.trash("a.md").unwrap();
    assert_eq!(card_paths(&vault), ["b.md"]);
}

#[test]
fn what_an_import_added_next_to_a_note_does_not_replace_its_cards() {
    let (_dir, vault) = vault_with(&[("a (imported).md", CARD), ("a.md", CARD)]);
    assert_eq!(card_paths(&vault), ["a.md"]);
    let place = vault.locate_block("g-aaaaaa").unwrap().unwrap();
    assert_eq!(place.path, "a.md");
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
fn the_notes_of_a_folder_are_forgotten_when_a_file_has_taken_its_place() {
    let (dir, mut vault) = vault_with(&[("Bio/Sub/Cell.md", CARD), ("a.md", "")]);
    std::fs::remove_dir_all(dir.path().join("Bio")).unwrap();
    std::fs::write(dir.path().join("Bio"), "").unwrap();
    assert!(vault.ensure_ids("Bio/Sub/Cell.md", &[]).unwrap().is_empty());
    let files = vault.files().unwrap();
    assert_eq!(files.len(), 1, "{files:?}");
    assert!(vault.cards().unwrap().is_empty());
}

#[test]
fn links_are_kept_that_a_move_would_break_or_give_to_another_file() {
    let (dir, mut vault) = vault_with(&[
        ("Bio/course.md", ""),
        ("Chem/course.md", ""),
        (
            "Bio/Cell.md",
            "[[course]], [a](course.md#Exam), [b](Bio/Guard.md) and `[[course]]`\n",
        ),
        (
            "Bio/Guard.md",
            "---\nup: '[[Cell]]'\nsee: the [[Cell]]\n---\n[a](Cell.md#Core) `[b](Cell.md)`\n",
        ),
        (
            "Chem/Acid.md",
            "[a](./Bio/Cell.md#README.md) ![[Bio/Cell|b]]\n",
        ),
        ("Gone.md", "[[Cell]]\n"),
    ]);
    std::fs::remove_file(dir.path().join("Gone.md")).unwrap();
    let before = snapshot(dir.path());
    // The second one would make the text without quotes a mapping, and YAML could read none of the
    // properties. Other programs would take the third one for the file `C` in the links of
    // Chem/Acid.md.
    for name in ["Chem/a|b", "Chem/the: cell", "Chem/C# cell"] {
        let refused = vault.rename("Bio/Cell.md", name);
        assert!(matches!(refused, Err(Error::InvalidPath(_))), "{refused:?}");
        assert_eq!(snapshot(dir.path()), before);
    }

    let renamed = vault.rename("Bio/Cell.md", "Chem/100% (new) cell").unwrap();
    assert!(!dir.path().join("Gone.md").exists());
    let expected = [
        (
            "Chem/100% (new) cell.md",
            "[[Bio/course]], [a](../Bio/course.md#Exam), [b](Bio/Guard.md) and `[[course]]`\n",
        ),
        (
            "Bio/Guard.md",
            "---\nup: '[[100% (new) cell]]'\nsee: the [[100% (new) cell]]\n---\n[a](../Chem/100%25%20%28new%29%20cell.md#Core) `[b](Cell.md)`\n",
        ),
        (
            "Chem/Acid.md",
            "[a](100%25%20%28new%29%20cell.md#README.md) ![[100% (new) cell|b]]\n",
        ),
    ];
    assert_eq!(renamed.updated, expected.map(|(path, _)| path));
    for (path, text) in expected {
        assert_eq!(content(&vault, path), text);
    }
}

#[test]
fn links_as_other_programs_write_them_are_found_and_kept() {
    let links = r#"[a](../Bio/Cell.md#Core)
| [[Cell\|b]] | ![[Cell#Core\|c]] |
[d](<../Bio/My cell.md>)
- [e](../Bio/Cell.md "The 'cell' (1)") and [f]( <Bio/Cell.md#a b> 'x' )
([g](../Bio/Cell.pdf#page=2)) ![h](../Bio/My%20cell%20(1).pdf (x))
[web](https://example.com/Cell.pdf) $P[X](t)$"#;
    let (_dir, mut vault) = vault_with(&[
        ("Bio/Cell.md", ""),
        ("Bio/Cell.pdf", ""),
        ("Bio/My cell.md", ""),
        ("Bio/My cell (1).pdf", ""),
        ("Chem/Cell.md", ""),
        ("t.md", ""),
        ("Notes/a.md", links),
    ]);
    let lines = |vault: &Vault, path: &str| -> Vec<usize> {
        let links = vault.backlinks(path).unwrap().into_iter();
        links.map(|link| link.line).collect()
    };
    assert_eq!(lines(&vault, "Bio/Cell.md"), [0, 1, 3]);
    assert_eq!(lines(&vault, "Bio/My cell.md"), [2]);
    assert_eq!(lines(&vault, "Bio/Cell.pdf"), [4]);
    assert_eq!(lines(&vault, "Bio/My cell (1).pdf"), [4]);
    assert_eq!(lines(&vault, "Chem/Cell.md"), [] as [usize; 0]);
    assert_eq!(lines(&vault, "t.md"), [] as [usize; 0]);

    vault.rename("Notes/a.md", "Bio/Notes/a.md").unwrap();
    vault
        .rename("Bio/Cell.md", "Bio/Notes/<b> cell.md")
        .unwrap();
    vault.rename("t.md", "time.md").unwrap();
    vault.rename_folder("Bio", "Life").unwrap();
    vault.rename("Life/Cell.pdf", "Cell.pdf").unwrap();
    vault.rename("Life/My cell.md", "Chem/My cell.md").unwrap();
    let expected = r#"[a](%3Cb%3E%20cell.md#Core)
| [[<b> cell\|b]] | ![[<b> cell#Core\|c]] |
[d](<../../Chem/My%20cell.md>)
- [e](%3Cb%3E%20cell.md "The 'cell' (1)") and [f]( <%3Cb%3E%20cell.md#a b> 'x' )
([g](../../Cell.pdf#page=2)) ![h](../My%20cell%20%281%29.pdf (x))
[web](https://example.com/Cell.pdf) $P[X](t)$"#;
    assert_eq!(content(&vault, "Life/Notes/a.md"), expected);
    assert_eq!(lines(&vault, "Life/Notes/<b> cell.md"), [0, 1, 3]);
    assert_eq!(lines(&vault, "Chem/My cell.md"), [2]);
    assert_eq!(lines(&vault, "Cell.pdf"), [4]);
    assert_eq!(lines(&vault, "Life/My cell (1).pdf"), [4]);
}

#[test]
fn links_are_kept_in_notes_that_have_them_only_in_their_properties() {
    let (_dir, mut vault) = vault_with(&[
        ("Bio/course.md", ""),
        ("Chem/course.md", ""),
        ("Bio/Cell.md", "---\nup: \"[[course]]\"\n---\n"),
        (
            "Index.md",
            "---\nparts:\n  - \"[[Cell|the cell]]\"\n  - \"[x](Bio/Cell.md)\"\n---\n",
        ),
    ]);
    let renamed = vault.rename("Bio/Cell.md", "Chem/Zelle.md").unwrap();
    assert_eq!(renamed.updated, ["Chem/Zelle.md", "Index.md"]);
    assert_eq!(
        content(&vault, "Chem/Zelle.md"),
        "---\nup: \"[[Bio/course]]\"\n---\n"
    );
    assert_eq!(
        content(&vault, "Index.md"),
        "---\nparts:\n  - \"[[Zelle|the cell]]\"\n  - \"[x](Chem/Zelle.md)\"\n---\n"
    );
    let backlinks = vault.backlinks("Chem/Zelle.md").unwrap().into_iter();
    let backlinks: Vec<_> = backlinks.map(|b| (b.path, b.line, b.text)).collect();
    let index = |line, text: &str| ("Index.md".to_owned(), line, text.to_owned());
    assert_eq!(
        backlinks,
        [
            index(2, "- \"[[Zelle|the cell]]\""),
            index(3, "- \"[x](Chem/Zelle.md)\""),
        ]
    );
}

#[test]
fn links_in_properties_are_read_and_kept_like_yaml_does() {
    let before = r##"---
title: Crohn's `a
up: '[[Crohn''s disease]]'
see: ['it''s [[Cell]]', "[[Cell|\"b\"]]", [[Cell]]] # it's
more: "\xC4 🧠 [[Cell]] \
  [[Crohn's disease#a]]"
aliases: ['`', DNA]
---
"##;
    let folded = r#"---
up:
  - "[[\xC4pfel
    und Zellen]]"
  - '[x](<Bio/Crohn''s disease.md>)'
---
"#;
    let (_dir, mut vault) = vault_with(&[
        ("Bio/Crohn's disease.md", ""),
        ("Bio/Äpfel und Zellen.md", ""),
        ("Cell.md", ""),
        ("a.md", &before.replace('\n', "\r\n")),
        ("b.md", folded),
    ]);
    let lines = |vault: &Vault, path: &str| -> Vec<String> {
        let links = vault.backlinks(path).unwrap().into_iter();
        links.map(|l| format!("{}:{}", l.path, l.line)).collect()
    };
    assert_eq!(
        lines(&vault, "Bio/Crohn's disease.md"),
        ["a.md:2", "a.md:5", "b.md:4"]
    );
    assert_eq!(lines(&vault, "Bio/Äpfel und Zellen.md"), ["b.md:2"]);
    assert_eq!(lines(&vault, "Cell.md"), ["a.md:3", "a.md:4"]);

    vault.rename("Cell.md", r#"The "cell's" core"#).unwrap();
    vault.rename("Bio/Crohn's disease.md", "Bio/Crohn").unwrap();
    vault
        .rename("Bio/Äpfel und Zellen.md", "Bio/Äpfel")
        .unwrap();
    let after = r##"---
title: Crohn's `a
up: '[[Crohn]]'
see: ['it''s [[The "cell''s" core]]', "[[The \"cell's\" core|\"b\"]]", [[The "cell's" core]]] # it's
more: "\xC4 🧠 [[The \"cell's\" core]] \
  [[Crohn#a]]"
aliases: ['`', DNA]
---
"##;
    assert_eq!(content(&vault, "a.md"), after.replace('\n', "\r\n"));
    assert_eq!(
        content(&vault, "b.md"),
        "---\nup:\n  - \"[[Äpfel]]\"\n  - '[x](<Bio/Crohn.md>)'\n---\n"
    );
    assert_eq!(vault.resolve("DNA", None).unwrap().as_deref(), Some("a.md"));

    vault.rename("Bio/Crohn.md", "Bio/Crohn's").unwrap();
    assert!(content(&vault, "a.md").contains("\nup: '[[Crohn''s]]'\r\n"));
    assert_eq!(
        lines(&vault, "Bio/Crohn's.md"),
        ["a.md:2", "a.md:5", "b.md:3"]
    );
}

#[test]
fn links_to_names_with_a_hash_stay_when_another_note_moves() {
    const LINK: &str = "[[C#/Basics]] [b](C#/Basics.md)\n";
    const OTHER: &str = "[[C# generics]] [[C# generics|g]]\n";
    let (_dir, mut vault) = vault_with(&[
        ("C#/Arrays.md", ""),
        ("C#/Basics.md", ""),
        ("Java/Basics.md", ""),
        ("Java/a.md", LINK),
    ]);
    vault.rename("C#/Arrays.md", "Java/Arrays.md").unwrap();
    assert_eq!(content(&vault, "Java/a.md"), LINK);

    let (_dir, mut vault) = vault_with(&[
        ("C# basics.md", ""),
        ("C# generics.md", ""),
        ("b.md", OTHER),
    ]);
    vault.rename("C# basics.md", "Intro.md").unwrap();
    assert_eq!(content(&vault, "b.md"), OTHER);

    let (_dir, mut vault) = vault_with(&[
        ("C.md", ""),
        ("C# basics.md", ""),
        ("a.md", "[[C]] [[C#Pointers]]\n"),
    ]);
    vault.rename("C# basics.md", "Basics.md").unwrap();
    assert_eq!(content(&vault, "a.md"), "[[C]] [[C#Pointers]]\n");
}

#[test]
fn properties_stay_readable_when_a_new_name_has_a_quotation_mark() {
    let course = |single: &str, double: &str, link: &str| {
        let double = double.replace(' ', "%20");
        format!(
            "---\nup: '[[{single}]]'\nsee: [Bio's, \"[a](../{double}.md#Core)\"]\naliases: [Neuro]\n---\n[[{link}]]\n"
        )
    };
    for (name, in_single, in_double) in [
        (
            "Alzheimer's disease",
            "Alzheimer''s disease",
            "Alzheimer's disease",
        ),
        (
            "The \"good\" one",
            "The \"good\" one",
            r#"The \"good\" one"#,
        ),
    ] {
        let before = course("Alzheimer", "Alzheimer", "Alzheimer");
        let (_dir, mut vault) = vault_with(&[
            ("Alzheimer.md", ""),
            ("Bio/course.md", before.as_str()),
            ("a.md", "[[Neuro]]\n"),
        ]);
        vault.rename("Alzheimer.md", name).unwrap();
        let expected = course(in_single, in_double, name);
        assert_eq!(content(&vault, "Bio/course.md"), expected);
        let lead = vault.resolve("Neuro", Some("a.md")).unwrap();
        assert_eq!(lead.as_deref(), Some("Bio/course.md"), "{name}");
        vault.rename(&format!("{name}.md"), "Dementia").unwrap();
        let expected = course("Dementia", "Dementia", "Dementia");
        assert_eq!(content(&vault, "Bio/course.md"), expected);
    }
}

#[test]
fn a_name_that_yaml_would_read_as_something_else_is_refused() {
    for (property, name) in [
        ("up: [[Cell]]", "'Big five' traits"),
        ("title: Notes on [[Cell]] for the exam", "Lecture #3"),
        ("see:\n  - about [[Cell]] now", "Lecture #3"),
        ("title: On [[Cell]]", "Part 1: Cell"),
    ] {
        let note = format!("---\n{property}\nexam: 2027-02-01\n---\n[[Cell]]\n");
        let (dir, mut vault) = vault_with(&[("Cell.md", ""), ("a.md", note.as_str())]);
        let before = snapshot(dir.path());
        let refused = vault.rename("Cell.md", name);
        assert!(matches!(refused, Err(Error::InvalidPath(_))), "{property}");
        assert_eq!(snapshot(dir.path()), before);
    }
    let note = |name| {
        format!(
            "---\n# [[{name}]]\ntitle: \"On [[{name}]], once\"\nnote: |\n  '[[{name}]]' is\nup: [[Cells]]\n---\n[[{name}]]\n"
        )
    };
    let (_dir, mut vault) = vault_with(&[("Cell.md", String::new()), ("a.md", note("Cell"))]);
    vault.rename("Cell.md", "Lecture #3's").unwrap();
    assert_eq!(content(&vault, "a.md"), note("Lecture #3's"));
    // YAML reads two links here, but the name is whole for Fermate.
    let note = "---\nup: [[Cell]]\nsee: 'It''s [[Cell]]'\n---\n[[Cell]]\n";
    let (_dir, mut vault) = vault_with(&[("Cell.md", ""), ("a.md", note)]);
    vault.rename("Cell.md", "Newton's, laws").unwrap();
    assert_eq!(
        content(&vault, "a.md"),
        "---\nup: [[Newton's, laws]]\nsee: 'It''s [[Newton''s, laws]]'\n---\n[[Newton's, laws]]\n"
    );
}

#[test]
fn markdown_links_stay_right_for_other_programs_when_a_folder_is_renamed() {
    const FILES: &[(&str, &str)] = &[
        ("Bio/README.md", "[a](A.md)\n"),
        ("Bio/A.md", "[up](README.md) [z](Z.md) [[README]]\n"),
        ("Bio/Z.md", "[up](README.md#Top)\n"),
        ("Bio/Sub/README.md", ""),
        ("Bio/Sub/B.md", "[up](README.md)\n"),
    ];
    const TOP: (&str, &str) = ("README.md", "[a](Bio/A.md) [r](Bio/README.md)\n");
    const THERE: &[(&str, &str)] = &[("Alt/README.md", ""), ("Alt/A.md", "")];
    const NONE: &[(&str, &str)] = &[];
    for (to, there) in [("Neu", NONE), ("Alt/Neu", THERE)] {
        let (_dir, mut vault) = vault_with(&[FILES, &[TOP], there].concat());
        let moved = vault.rename_folder("Bio", to).unwrap();
        assert_eq!(moved.len(), FILES.len());
        for (path, text) in FILES {
            let path = path.replacen("Bio", to, 1);
            assert_eq!(content(&vault, &path), *text, "{path}");
        }
        let expected = format!("[a]({to}/A.md) [r]({to}/README.md)\n");
        assert_eq!(content(&vault, "README.md"), expected);
    }
}

#[test]
fn a_markdown_link_gets_a_relative_path_when_its_note_moves_next_to_the_file() {
    const LINK: &str = "[b](Neu/B.md#Top) [[Neu/B.md]]\n";
    let (_dir, mut vault) = vault_with(&[("Neu/B.md", ""), ("Neu/C.md", LINK), ("Alt/A.md", LINK)]);
    // Only in the note that moves to another folder.
    vault.rename("Neu/C.md", "Neu/D").unwrap();
    let renamed = vault.rename("Alt/A.md", "Neu/A").unwrap();
    assert_eq!(renamed.updated, ["Neu/A.md"]);
    let expected = "[b](B.md#Top) [[Neu/B.md]]\n";
    assert_eq!(content(&vault, "Neu/A.md"), expected);
    assert_eq!(content(&vault, "Neu/D.md"), LINK);
}

#[test]
fn a_markdown_link_to_a_file_next_to_its_note_is_written_without_the_folder() {
    let (_dir, mut vault) = vault_with(&[
        ("README.md", ""),
        ("Bio/Start.md", ""),
        ("Bio/A.md", "[up](Start.md#Top) [[Start]]\n"),
    ]);
    vault.rename("Bio/Start.md", "Bio/README").unwrap();
    let expected = "[up](README.md#Top) [[Bio/README]]\n";
    assert_eq!(content(&vault, "Bio/A.md"), expected);
    // From the one at the top, the path begins at the folder of the note.
    let (_dir, mut vault) = vault_with(&[
        ("Start.md", ""),
        ("Bio/README.md", ""),
        ("Bio/A.md", "[up](Start.md#Top)\n"),
    ]);
    vault.rename("Start.md", "README").unwrap();
    assert_eq!(content(&vault, "Bio/A.md"), "[up](../README.md#Top)\n");
    assert_eq!(vault.backlinks("README.md").unwrap().len(), 1);
}

#[test]
fn a_hash_in_the_target_of_a_markdown_link_is_no_part_of_the_name() {
    let (_dir, mut vault) = vault_with(&[
        ("C.md", ""),
        ("C# basics.md", ""),
        ("a.md", "[x](C#.md) [y](C#%20basics.md) [z](C.md#Types)\n"),
    ]);
    let count = |path| vault.backlinks(path).unwrap().len();
    assert_eq!([count("C.md"), count("C# basics.md")], [1, 0]);
    vault.rename("C.md", "D").unwrap();
    let expected = "[x](C#.md) [y](C#%20basics.md) [z](D.md#Types)\n";
    assert_eq!(content(&vault, "a.md"), expected);
    let refused = vault.rename("D.md", "D# intro");
    assert!(matches!(refused, Err(Error::InvalidPath(_))), "{refused:?}");
}

#[test]
fn a_link_leads_to_a_file_and_the_rest_of_it_is_the_anchor() {
    let (_dir, vault) = vault_with(&[
        ("README.md", ""),
        ("Bio/README.md", "# Bio\n"),
        ("Bio/a.md", "---\naliases: ['C# sharp']\n---\n"),
        ("C# basics.md", "# C\n## Types\nint\n## Loops\nfor\n"),
    ]);
    for (link, is_markdown, from, path, anchor) in [
        ("README.md#Top", true, "Bio/a.md", "Bio/README.md", "#Top"),
        ("README.md", false, "Bio/a.md", "README.md", ""),
        ("/README.md", true, "Bio/a.md", "README.md", ""),
        (
            "C# basics#Types",
            false,
            "Bio/a.md",
            "C# basics.md",
            "#Types",
        ),
        ("c# SHARP#Types", false, "README.md", "Bio/a.md", "#Types"),
    ] {
        let lead = vault.lead(link, is_markdown, Some(from)).unwrap();
        assert_eq!(lead, Some((path.to_owned(), anchor.to_owned())), "{link}");
    }
    assert_eq!(vault.lead("C", false, None).unwrap(), None);
    assert_eq!(vault.lead("C# basics.md", true, None).unwrap(), None);
    let shown = preview(&vault, "C# basics", None).unwrap();
    assert_eq!([shown.path, shown.title], ["C# basics.md", "C"]);
    assert_eq!(shown.markdown, "## Types\nint\n## Loops\nfor");
    let shown = preview(&vault, "C# basics#Types", Some("Bio/a.md")).unwrap();
    assert_eq!(shown.markdown, "int");
}

#[test]
fn a_markdown_link_means_the_file_next_to_its_note() {
    const LINKS: &str = "[up](README.md)\n[up](./README.md)\n";
    let (_dir, mut vault) = vault_with(&[
        ("README.md", ""),
        ("Bio/README.md", ""),
        ("Bio/Cell.md", LINKS),
    ]);
    let count = |path| vault.backlinks(path).unwrap().len();
    assert_eq!([count("README.md"), count("Bio/README.md")], [0, 2]);
    let renamed = vault.rename("README.md", "Start.md").unwrap();
    assert_eq!(renamed.updated, [] as [&str; 0]);
    assert_eq!(content(&vault, "Bio/Cell.md"), LINKS);
    // Nor does a new file at the top take the link.
    let renamed = vault.rename("Start.md", "README.md").unwrap();
    assert_eq!(renamed.updated, [] as [&str; 0]);
    assert_eq!(content(&vault, "Bio/Cell.md"), LINKS);
}

#[test]
fn a_link_to_a_note_stays_when_a_file_with_its_name_but_for_md_is_renamed() {
    let (_dir, mut vault) = vault_with(&[
        ("Paper.pdf", ""),
        ("Paper.pdf.md", ""),
        ("a.md", "[notes](Paper.pdf.md) ![[Paper.pdf]]\n"),
    ]);
    vault.rename("Paper.pdf", "Script.pdf").unwrap();
    let expected = "[notes](Paper.pdf.md) ![[Script.pdf]]\n";
    assert_eq!(content(&vault, "a.md"), expected);
    vault.rename("Paper.pdf.md", "Notes").unwrap();
    let expected = "[notes](Notes.md) ![[Script.pdf]]\n";
    assert_eq!(content(&vault, "a.md"), expected);
    // Without an ending the note comes first.
    let (_dir, vault) = vault_with(&[("v1.2/LICENSE", ""), ("v1.2/LICENSE.md", "")]);
    for link in ["LICENSE", "v1.2/LICENSE"] {
        let lead = vault.resolve(link, None).unwrap();
        assert_eq!(lead.as_deref(), Some("v1.2/LICENSE.md"));
    }
}

#[test]
fn a_link_in_the_target_of_another_one_does_not_mix_up_the_note() {
    let (dir, mut vault) = vault_with(&[
        ("Bio/Cell.md", ""),
        ("Bio/[[Bio/Cell]].md", ""),
        ("a.md", "[x](Bio/[[Bio/Cell]].md)\n"),
    ]);
    let before = snapshot(dir.path());
    let refused = vault.rename_folder("Bio", "Neu");
    assert!(matches!(refused, Err(Error::InvalidPath(_))), "{refused:?}");
    assert_eq!(snapshot(dir.path()), before);
}

#[test]
fn a_link_to_a_heading_of_its_own_note_is_none_and_an_anchor_may_have_a_percent_sign() {
    let targets = |text| {
        let links = extract_links(text, 0).into_iter();
        links.map(|link| link.target).collect::<Vec<_>>()
    };
    assert_eq!(targets("[[#Top]] [[Cell#Top]]"), ["Cell#Top"]);
    assert_eq!(targets("[x](My%20Cell.md#100%)"), ["My Cell.md#100%"]);
}

#[test]
fn a_note_gets_a_name_with_a_hash_and_its_links_find_it() {
    let (_dir, mut vault) = vault_with(&[
        ("C.md", ""),
        ("Intro.md", "[[Intro#Loops]]\n"),
        (
            "a.md",
            "[[C]]\n[[C#Intro]]\n[[Intro]]\n[[Intro #Loops|x]]\n",
        ),
    ]);
    vault.rename("Intro.md", "C#Intro").unwrap();
    assert_eq!(
        content(&vault, "a.md"),
        "[[C]]\n[[C.md#Intro]]\n[[C#Intro]]\n[[C#Intro#Loops|x]]\n"
    );
    let count = |path| vault.backlinks(path).unwrap().len();
    assert_eq!([count("C#Intro.md"), count("C.md")], [2, 2]);
    vault.rename("C#Intro.md", "Start").unwrap();
    assert_eq!(content(&vault, "Start.md"), "[[Start#Loops]]\n");
    assert_eq!(
        content(&vault, "a.md"),
        "[[C]]\n[[C.md#Intro]]\n[[Start]]\n[[Start#Loops|x]]\n"
    );
    // The name now has the heading of the link in it.
    let (_dir, mut vault) = vault_with(&[("C.md", ""), ("a.md", "[[C#Intro]]\n")]);
    vault.rename("C.md", "C#Intro").unwrap();
    assert_eq!(content(&vault, "a.md"), "[[C#Intro#Intro]]\n");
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
fn a_folder_is_renamed_whole_or_not_at_all() {
    let (dir, mut vault) = vault_with(&[
        ("Bio/A.md", "[[course]] and [b](Bio/Sub/b.md)\n"),
        ("Bio/Sub/b.md", CARD),
        ("Bio/Z.md", "[[A]]\n"),
        ("Bio/course.md", ""),
        ("Biology/A.md", ""),
        (
            "Chem/course.md",
            "[[Bio/course]], [[Biology/A]] and [z](Bio/Z.md)\n",
        ),
    ]);
    let before = snapshot(dir.path());
    // The first one would only break the link to `course.md`.
    for name in ["a|b", "Chem", "Chem/course.md", "Bio/Sub/Bio", ""] {
        let refused = vault.rename_folder("Bio", name);
        assert!(matches!(refused, Err(Error::InvalidPath(_))), "{refused:?}");
        assert_eq!(snapshot(dir.path()), before);
    }
    // Fails when the links are already changed.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let set_mode = |mode| {
            let permissions = std::fs::Permissions::from_mode(mode);
            std::fs::set_permissions(dir.path(), permissions).unwrap();
        };
        set_mode(0o500);
        let locked = vault.rename_folder("Bio", "New");
        set_mode(0o700);
        assert!(matches!(locked, Err(Error::File(..))), "{locked:?}");
        assert_eq!(snapshot(dir.path()), before);

        // Would only be noticed when the index reads the moved notes.
        let note = dir.path().join("Bio/Sub/b.md");
        std::fs::set_permissions(&note, PermissionsExt::from_mode(0o000)).unwrap();
        let unreadable = vault.rename_folder("Bio", "New");
        std::fs::set_permissions(&note, PermissionsExt::from_mode(0o600)).unwrap();
        assert!(matches!(unreadable, Err(Error::File(..))), "{unreadable:?}");
        assert_eq!(snapshot(dir.path()), before);
    }
    std::fs::create_dir(dir.path().join("Empty")).unwrap();
    for name in ["Bi", "Empty"] {
        let unknown = vault.rename_folder(name, "New");
        assert!(matches!(unknown, Err(Error::NotFound(_))), "{unknown:?}");
    }

    // A folder without files is not shown anywhere, so its name counts as free.
    let events = listen(&mut vault);
    let moved = vault.rename_folder("Bio/", "Empty").unwrap();
    let expected = [
        ("Empty/A.md", "[[course]] and [b](Sub/b.md)\n"),
        ("Empty/Sub/b.md", CARD),
        ("Empty/Z.md", "[[A]]\n"),
        ("Empty/course.md", ""),
        ("Biology/A.md", ""),
        (
            "Chem/course.md",
            "[[Empty/course]], [[Biology/A]] and [z](../Empty/Z.md)\n",
        ),
    ];
    assert_eq!(
        moved,
        expected[..4]
            .iter()
            .map(|(path, _)| *path)
            .collect::<Vec<_>>()
    );
    let expected = expected.map(|(path, text)| (dir.path().join(path), text.into()));
    assert_eq!(snapshot(dir.path()), expected.into());
    assert_eq!(events.try_iter().count(), 9);
    assert_eq!(card_paths(&vault), ["Empty/Sub/b.md"]);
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
fn every_review_of_a_queue_counts_for_the_card_that_was_shown() {
    let facts = "  - {{Shape}} and {{size}}\r\n  - Location ;; cytoplasm\r\n";
    let note = format!("# Cell\r\n- Ribosome\r\n{facts}- Vesicle\r\n{facts}");
    let (dir, mut server) = vault_with(&[("Cell.md", note)]);
    // Neither sees what the other writes, and the last one starts after the queue was loaded.
    let mut agent = open(dir.path());
    let queue = server.due(0, None, None, 10).unwrap();
    assert_eq!(queue.len(), 6);
    for (i, shown) in queue.iter().map(|due| &due.row.card).enumerate() {
        let mut started;
        let vault = match i {
            4 => {
                started = open(dir.path());
                &mut started
            }
            _ if i % 2 == 0 => &mut server,
            _ => &mut agent,
        };
        let counted = vault.grade(&shown.key, Rating::Good, 0, None, "").unwrap();
        let counted = counted.row.card;
        assert_eq!(
            (counted.line, counted.variant),
            (shown.line, shown.variant.clone())
        );
    }
    let vault = open(dir.path());
    let mut cards = vault.cards().unwrap().iter().map(|row| &row.card.key);
    assert!(cards.all(|key| history(&vault, key).len() == 1));
}

#[test]
fn a_review_counts_for_the_card_that_was_shown_when_its_text_has_changed_since() {
    let line = "- {{Shape}} and {{size}}\n";
    let (_dir, mut vault) = vault_with(&[("Cell.md", line.repeat(2))]);
    let queue = vault.due(0, None, None, 10).unwrap();
    for due in [&queue[0], &queue[2]] {
        vault
            .grade(&due.row.card.key, Rating::Good, 0, None, "")
            .unwrap();
    }
    let changed = content(&vault, "Cell.md").replacen("Shape", "Form", 1);
    vault.write("Cell.md", &changed, Base::Any).unwrap();
    let key = &queue[1].row.card.key;
    let counted = vault.grade(key, Rating::Good, 0, None, "").unwrap();
    assert_eq!(counted.row.card.line, 0);
}

#[test]
fn no_review_counts_for_another_card_with_the_same_text_when_the_note_changes() {
    let equal = "- Nucleus >> DNA\n";
    let (a, b) = ("- Parts >>>\n  - a\n", "- Parts >>>\n  - b\n");
    // The lines that the reviews of the cards from before count for. None: the review is refused.
    let changes = [
        (
            format!("{equal}\n# B\n\n{equal}"),
            format!("{equal}\n{equal}\n# B\n\n{equal}"),
            [None, None],
        ),
        (
            format!("{equal}- RNA\n{equal}"),
            format!("- RNA\n{equal}"),
            [None, None],
        ),
        (
            format!("# A\n{equal}# B\n{equal}"),
            format!("# B\n{equal}# C\n{equal}"),
            [None, Some(1)],
        ),
        (
            format!("# A\n{equal}# B\n{equal}"),
            format!("# B\n{equal}# A\n{equal}"),
            [Some(3), Some(1)],
        ),
        (
            format!("# A\n{a}# B\n{b}"),
            format!("# B\n{b}# A\n{a}"),
            [Some(4), Some(1)],
        ),
        (
            format!("{equal}{}", equal.trim_end()),
            format!("# Cell\n{equal}{equal}- Membrane >> lipids\n"),
            [Some(1), Some(2)],
        ),
    ];
    for (before, after, lines) in &changes {
        for (i, line) in lines.iter().enumerate() {
            let (dir, mut vault) = vault_with(&[("Bio.md", before)]);
            let key = vault.cards().unwrap()[i].card.key.clone();
            std::fs::write(dir.path().join("Bio.md"), after).unwrap();
            let result = vault.grade(&key, Rating::Good, 0, None, "");
            assert_eq!(result.ok().map(|due| due.row.card.line), *line, "{after:?}");
            if line.is_none() {
                assert_eq!(&content(&vault, "Bio.md"), after);
                assert!(vault.review_entries().is_empty());
            }
        }
    }
}

#[test]
fn the_key_from_before_the_first_review_of_a_card_is_forgotten_when_another_card_has_it() {
    let cloze = "- {{Nucleus}} holds {{DNA}}\n";
    let (_dir, mut vault) = vault_with(&[("Bio.md", cloze)]);
    let keys = vault.cards().unwrap().iter();
    let keys: Vec<String> = keys.map(|row| row.card.key.clone()).collect();
    let first = vault.grade(&keys[0], Rating::Good, 0, None, "").unwrap();
    let id = first.row.card.block_id.unwrap();
    let text = "{{Nucleus}} contains {{DNA}}";
    vault.update_block(&id, text).unwrap();
    vault.append("Bio.md", cloze).unwrap();
    let mut cards = vault.cards().unwrap().iter();
    assert!(cards.any(|row| row.card.key == keys[1]));
    let change = |note: &str| Ok(note.replace(cloze, "- {{Nucleus}} stores {{DNA}}\n"));
    vault.edit("Bio.md", change).unwrap();
    assert!(vault.grade(&keys[1], Rating::Good, 0, None, "").is_err());
}

#[test]
fn the_reviews_of_cards_with_the_same_text_are_kept_from_an_older_version() {
    let equal = "- Nucleus >> DNA\n";
    let log = ["2026-10-01T08:00:00Z", "2026-10-02T08:00:00Z"].map(|ts| review_line(ts, ts));
    let (dir, vault) = vault_with(&[
        ("Bio.md", format!("{equal}{CARD}{equal}")),
        (LOG, log.concat()),
    ]);
    drop(vault);
    let index = Connection::open(dir.path().join(".fermate/index.db")).unwrap();
    let old = "UPDATE cards SET key = 'h-' || rowid || ':f', data = json_set(data, '$.key', 'h-' || rowid || ':f', '$.tempId', 'h-' || rowid) WHERE key <> 'g-aaaaaa:f'; PRAGMA user_version = 31";
    index.execute_batch(old).unwrap();
    drop(index);
    let mut vault = open(dir.path());
    let counts = |vault: &Vault| {
        let cards = vault.cards().unwrap().iter();
        let count = |key| vault.state(key).map_or(0, |state| state.history.len());
        cards.map(|row| count(&row.card.key)).collect::<Vec<_>>()
    };
    assert_eq!(counts(&vault), [0, 2, 0]);
    for i in [0, 2] {
        let key = vault.cards().unwrap()[i].card.key.clone();
        vault.grade(&key, Rating::Good, 0, None, "").unwrap();
    }
    assert_eq!(counts(&vault), [1, 2, 1]);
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
    let copy = ".fermate/reviews (conflicted copy).jsonl";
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
fn an_answer_counts_once_and_only_for_the_card_as_it_was_shown() {
    let (dir, mut vault) = vault_with(&[("Bio.md", "- Nucleus >> DNA\n")]);
    let temp_key = vault.cards().unwrap()[0].card.key.clone();
    let send = |vault: &mut Vault, id, reps| {
        let shown = Shown {
            id: Some(id),
            reps: Some(reps),
        };
        vault.grade_shown(&temp_key, Rating::Good, 0, None, "web", shown)
    };
    let key = send(&mut vault, "r1", 0).unwrap().row.card.key;
    send(&mut vault, "r1", 0).unwrap();
    // Also when the server was started again in between.
    let again = send(&mut open(dir.path()), "r1", 0).unwrap();
    assert_eq!((&again.row.card.key, again.reps), (&key, 1));

    open(dir.path())
        .grade(&key, Rating::Good, 1, None, "cli")
        .unwrap();
    let late = send(&mut vault, "r2", 1);
    assert!(matches!(late, Err(Error::Graded(graded)) if graded == key));
    send(&mut vault, "r3", 2).unwrap();
    assert_eq!(vault.review_entries().len(), 3);
    assert_same_after_opening(dir.path(), &vault, &key);
}

#[test]
fn undo_takes_back_the_review_it_is_asked_to_once() {
    let (_dir, mut vault) = vault_with(&[("Bio.md", CARD)]);
    for (reps, id) in ["mine", "later"].into_iter().enumerate() {
        let shown = Shown {
            id: Some(id),
            reps: Some(reps as u32),
        };
        vault
            .grade_shown(KEY, Rating::Good, 0, None, "", shown)
            .unwrap();
    }
    assert_eq!(vault.undo_review("unknown", 1).unwrap(), None);
    for _ in 0..2 {
        assert_eq!(vault.undo_review("mine", 1).unwrap().as_deref(), Some(KEY));
    }
    assert_eq!(history(&vault, KEY), ["later"]);
    assert_eq!(vault.review_entries().len(), 3);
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

/// Nothing that is written to `/dev/null` can be flushed to a disk.
#[cfg(unix)]
#[test]
fn a_review_that_does_not_reach_the_disk_is_not_reported_as_saved() {
    let (dir, mut vault) = vault_with(&[("a.md", CARD)]);
    std::os::unix::fs::symlink("/dev/null", dir.path().join(LOG)).unwrap();
    let graded = vault.grade(KEY, Rating::Good, 0, None, "");
    assert!(matches!(graded, Err(Error::File(..))), "{graded:?}");
}

/// Errors of the disk for the thread of one test.
#[cfg(target_os = "linux")]
mod disk {
    use std::cell::{Cell, RefCell};
    use std::ffi::CStr;

    use libc::{AT_FDCWD, c_char, c_int, c_long};

    thread_local! {
        /// For the log, the only file that is flushed without its times.
        pub static LOG_ERROR: Cell<c_int> = const { Cell::new(0) };
        pub static FOLDER_ERROR: Cell<c_int> = const { Cell::new(0) };
        /// For notes and folders, not for the temporary files that take the place of a note.
        pub static RENAME_ERROR: Cell<c_int> = const { Cell::new(0) };
        pub static LINK_ERROR: Cell<c_int> = const { Cell::new(0) };
        pub static TIME_ERROR: Cell<c_int> = const { Cell::new(0) };
        /// For reading a temporary file, as one is the second name of a note.
        pub static OPEN_ERROR: Cell<c_int> = const { Cell::new(0) };
        static ON_FLUSH: RefCell<Option<Box<dyn FnMut()>>> = const { RefCell::new(None) };
        static ON_RENAME: RefCell<Option<Box<dyn FnMut()>>> = const { RefCell::new(None) };
    }

    /// Runs `renamed` right before every rename by `run`.
    pub fn with_rename<T>(renamed: impl FnMut() + 'static, run: impl FnOnce() -> T) -> T {
        ON_RENAME.set(Some(Box::new(renamed)));
        let result = run();
        ON_RENAME.set(None);
        result
    }

    /// Runs `flushed` at every flush of a file or folder by `run`.
    pub fn with_flush<T>(flushed: impl FnMut() + 'static, run: impl FnOnce() -> T) -> T {
        ON_FLUSH.set(Some(Box::new(flushed)));
        let result = run();
        ON_FLUSH.set(None);
        result
    }

    /// Takes the place of the one in libc.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn rename(from: *const c_char, to: *const c_char) -> c_int {
        ON_RENAME.with_borrow_mut(|renamed| {
            if let Some(renamed) = renamed {
                renamed();
            }
        });
        // SAFETY: Callers of the one in libc promise the same.
        let is_temporary = unsafe { CStr::from_ptr(from) }
            .to_bytes()
            .ends_with(b".tmp");
        let error = RENAME_ERROR.get();
        if error == 0 || is_temporary {
            // SAFETY: As above.
            let call =
                unsafe { libc::syscall(libc::SYS_renameat2, AT_FDCWD, from, AT_FDCWD, to, 0) };
            return call as c_int;
        }
        // SAFETY: The place belongs to this thread.
        unsafe { *libc::__errno_location() = error };
        -1
    }

    /// Takes the place of the one in libc.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn linkat(
        from_dir: c_int,
        from: *const c_char,
        to_dir: c_int,
        to: *const c_char,
        flags: c_int,
    ) -> c_int {
        let error = LINK_ERROR.get();
        if error == 0 {
            // SAFETY: Callers of the one in libc promise the same.
            let call =
                unsafe { libc::syscall(libc::SYS_linkat, from_dir, from, to_dir, to, flags) };
            return call as c_int;
        }
        // SAFETY: The place belongs to this thread.
        unsafe { *libc::__errno_location() = error };
        -1
    }

    /// Takes the place of the one in libc.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn futimens(file: c_int, times: *const libc::timespec) -> c_int {
        let error = TIME_ERROR.get();
        if error == 0 {
            let none = std::ptr::null::<c_char>();
            // SAFETY: Callers of the one in libc promise the same.
            return unsafe { libc::syscall(libc::SYS_utimensat, file, none, times, 0) as c_int };
        }
        // SAFETY: The place belongs to this thread.
        unsafe { *libc::__errno_location() = error };
        -1
    }

    /// Takes the place of the one in libc.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn open64(
        path: *const c_char,
        flags: c_int,
        mode: libc::mode_t,
    ) -> c_int {
        // SAFETY: Callers of the one in libc promise the same.
        let is_temporary = unsafe { CStr::from_ptr(path) }
            .to_bytes()
            .ends_with(b".tmp");
        let error = OPEN_ERROR.get();
        if error == 0 || !is_temporary || flags & libc::O_ACCMODE != libc::O_RDONLY {
            // SAFETY: As above.
            let call = unsafe { libc::syscall(libc::SYS_openat, AT_FDCWD, path, flags, mode) };
            return call as c_int;
        }
        // SAFETY: The place belongs to this thread.
        unsafe { *libc::__errno_location() = error };
        -1
    }

    fn flush(call: c_long, file: c_int, error: c_int) -> c_int {
        if error == 0 {
            // SAFETY: The call takes any number.
            return unsafe { libc::syscall(call, file) as c_int };
        }
        // SAFETY: The place belongs to this thread.
        unsafe { *libc::__errno_location() = error };
        -1
    }

    /// Takes the place of the one in libc.
    #[unsafe(no_mangle)]
    pub extern "C" fn fdatasync(file: c_int) -> c_int {
        flush(libc::SYS_fdatasync, file, LOG_ERROR.get())
    }

    /// Takes the place of the one in libc.
    #[unsafe(no_mangle)]
    pub extern "C" fn fsync(file: c_int) -> c_int {
        // SAFETY: All zeros are valid, and the call fills it.
        let mut stat: libc::stat = unsafe { std::mem::zeroed() };
        // SAFETY: The pointer is valid for the call.
        unsafe { libc::fstat(file, &mut stat) };
        let is_folder = stat.st_mode & libc::S_IFMT == libc::S_IFDIR;
        let error = if is_folder { FOLDER_ERROR.get() } else { 0 };
        ON_FLUSH.with_borrow_mut(|flushed| {
            if let Some(flushed) = flushed {
                flushed();
            }
        });
        flush(libc::SYS_fsync, file, error)
    }
}

#[cfg(target_os = "linux")]
#[test]
fn what_did_not_reach_the_disk_is_written_again_and_counts_once() {
    type Send = fn(&mut Vault) -> Result<(), Error>;
    let sent: [(&str, Send, usize); 4] = [
        (
            "\"id\":\"r1\"",
            |vault| {
                let shown = Shown {
                    id: Some("r1"),
                    reps: Some(1),
                };
                let graded = vault.grade_shown(KEY, Rating::Good, 0, None, "web", shown);
                graded.map(drop)
            },
            2,
        ),
        (
            "\"src\":\"mcp\"",
            |vault| vault.grade(KEY, Rating::Good, 0, None, "mcp").map(drop),
            2,
        ),
        (
            "\"undo\":\"first\"",
            |vault| vault.undo_review("first", 0).map(drop),
            0,
        ),
        (
            "\"id\":\"anki-1\"",
            |vault| {
                let review = Review {
                    id: "anki-1".to_owned(),
                    key: KEY.to_owned(),
                    rating: Rating::Good,
                    at: 0,
                    ms: None,
                    src: None,
                };
                vault.import_reviews(&[review]).map(drop)
            },
            2,
        ),
    ];
    for (line, send, reviews) in sent {
        let first = review_line("first", "2026-10-19T08:00:00Z");
        let (dir, mut vault) = vault_with(&[("a.md", CARD), (LOG, &first)]);
        disk::LOG_ERROR.set(libc::EIO);
        let failed = send(&mut vault);
        assert!(matches!(failed, Err(Error::File(..))), "{failed:?}");
        disk::LOG_ERROR.set(0);
        send(&mut vault).unwrap();
        // The system forgets what it could not write, so flushing it again would not be enough.
        let log = std::fs::read_to_string(dir.path().join(LOG)).unwrap();
        assert_eq!(log.matches(line).count(), 2, "{log}");
        assert_eq!(history(&vault, KEY).len(), reviews);
        assert_same_after_opening(dir.path(), &vault, KEY);
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_note_stays_until_the_name_of_its_copy_is_on_the_disk_unless_folders_cannot_be_flushed() {
    let (dir, mut vault) = vault_with(&[("a.md", CARD), (".trash/old.md", "")]);
    let before = snapshot(dir.path());
    for error in [libc::EIO, libc::ENOSPC] {
        disk::FOLDER_ERROR.set(error);
        let trashed = vault.trash("a.md").map(drop);
        let renamed = vault.rename("a.md", "b.md").map(drop);
        disk::FOLDER_ERROR.set(0);
        for moved in [trashed, renamed] {
            assert!(matches!(moved, Err(Error::File(..))), "{moved:?}");
        }
        assert_eq!(snapshot(dir.path()), before);
    }
    for (error, from, to) in [
        (libc::EINVAL, "a.md", "b.md"),
        (libc::EOPNOTSUPP, "b.md", "c.md"),
    ] {
        disk::FOLDER_ERROR.set(error);
        let renamed = vault.rename(from, to);
        disk::FOLDER_ERROR.set(0);
        renamed.unwrap();
        assert_eq!(card_paths(&vault), [to]);
    }
}

#[test]
fn one_of_the_grades_counts_that_two_programs_give_a_card_at_once() {
    const NAME: &str = "one_of_the_grades_counts_that_two_programs_give_a_card_at_once";
    if let Ok(program) = std::env::var("FERMATE_TEST_PROGRAM") {
        let mut vault = open(Path::new(&std::env::var_os("FERMATE_TEST_VAULT").unwrap()));
        for reps in 0..500 {
            let shown = Shown {
                id: Some(&format!("{reps} {program}")),
                reps: Some(reps),
            };
            let graded = vault.grade_shown(KEY, Rating::Good, 0, None, "", shown);
            assert!(
                matches!(graded, Ok(_) | Err(Error::Graded(_))),
                "{graded:?}"
            );
        }
        return;
    }
    let (dir, vault) = vault_with(&[("a.md", CARD)]);
    drop(vault);
    let programs = ["a", "b"].map(|program| {
        std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", NAME])
            .env("FERMATE_TEST_VAULT", dir.path())
            .env("FERMATE_TEST_PROGRAM", program)
            .spawn()
            .unwrap()
    });
    // All of them have to end before the folder is deleted.
    let ends = programs.map(|mut program| program.wait().unwrap());
    assert!(ends.iter().all(|end| end.success()));
    let vault = open(dir.path());
    let graded = history(&vault, KEY).into_iter();
    let graded = graded.map(|id| id.split(' ').next().unwrap().parse().unwrap());
    assert_eq!(graded.collect::<Vec<u32>>(), Vec::from_iter(0..500));
}

#[test]
fn every_line_counts_with_a_byte_order_mark_and_without_a_last_line_ending() {
    let line = |id, day| review_line(id, &format!("2026-10-0{day}T08:00:00Z"));
    let log = format!("\u{feff}{}{}", line("a", 1), line("b", 2).trim_end());
    let (dir, mut vault) = vault_with(&[("Bio.md", CARD), (LOG, &log)]);
    assert_eq!(history(&vault, KEY), ["a", "b"]);

    let path = dir.path().join(LOG);
    let append = |text: &str| {
        let mut log = std::fs::File::options().append(true).open(&path).unwrap();
        std::io::Write::write_all(&mut log, text.as_bytes()).unwrap();
    };
    append("\n");
    vault.load_reviews().unwrap();
    let (half, rest) = (line("c", 3), line("d", 4));
    append(&half[..40]);
    assert!(!vault.load_reviews().unwrap());
    append(half[40..].trim_end());
    assert!(vault.load_reviews().unwrap());
    assert_eq!(history(&vault, KEY), ["a", "b", "c"]);
    append(&format!("\r\n{rest}"));
    vault.load_reviews().unwrap();
    append(line("e", 5).trim_end());
    assert_eq!(vault.undo(0).unwrap().as_deref(), Some(KEY));
    assert_eq!(history(&vault, KEY), ["a", "b", "c", "d"]);
    // Another program that adds to a line breaks it.
    append(line("f", 6).trim_end());
    vault.load_reviews().unwrap();
    append(&line("g", 7));
    vault.load_reviews().unwrap();
    assert_same_after_opening(dir.path(), &vault, KEY);
}

#[test]
fn undo_and_import_know_what_another_program_has_just_logged() {
    let (dir, mut vault) = vault_with(&[("Bio.md", CARD)]);
    let mut other = open(dir.path());
    for now in [1, 2] {
        vault.grade(KEY, Rating::Good, now, None, "").unwrap();
    }
    other.load_reviews().unwrap();
    vault.undo(3).unwrap();
    other.undo(3).unwrap();
    assert!(history(&other, KEY).is_empty());

    let review = Review {
        id: "anki-1".to_owned(),
        key: KEY.to_owned(),
        rating: Rating::Good,
        at: 0,
        ms: None,
        src: None,
    };
    let added = vault.import_reviews(std::slice::from_ref(&review)).unwrap();
    assert_eq!(added, 1);
    assert_eq!(other.import_reviews(&[review]).unwrap(), 0);
}

#[test]
fn a_card_is_due_when_the_button_said_also_after_a_clock_that_was_ahead() {
    // The phone is five minutes ahead.
    let phone = |id, ts| review_line(id, ts).replace(":3", ":1");
    let log = phone("phone", "2026-10-19T10:05:00Z");
    let (dir, mut vault) = vault_with(&[("Bio.md", CARD), (LOG, &log)]);
    let now = time("2026-10-19T10:02:00Z");
    let shown = vault.due(now, None, None, 1).unwrap()[0].intervals[2];
    let graded = vault.grade(KEY, Rating::Good, now, None, "").unwrap();
    assert_eq!(graded.due, Some(shown));
    // Also when the phone has only just logged.
    let log = std::fs::read_to_string(dir.path().join(LOG)).unwrap();
    let log = log + &phone("later", "2026-10-19T10:20:00Z");
    std::fs::write(dir.path().join(LOG), log).unwrap();
    vault.grade(KEY, Rating::Good, now, None, "").unwrap();
    assert_eq!(history(&vault, KEY)[2], "later");
    assert_same_after_opening(dir.path(), &vault, KEY);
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
    let devices = [(); 2].map(|()| Watched::new(vault_with(&[("Bio.md", CARD)])));
    let path = |device: &Watched, name| device.dir.path().join(".fermate").join(name);
    let read = |device: &Watched| std::fs::read_to_string(path(device, "reviews.jsonl")).unwrap();
    let mut counted = Vec::new();
    let mut now = 0;
    let mut grade = |device: &Watched, counted: &mut Vec<i64>, rating| {
        now += 86_400_000;
        let mut vault = device.vault();
        vault.grade(KEY, rating, now, None, "").unwrap();
        counted.push(now);
    };
    let undo = |device: &Watched, counted: &mut Vec<i64>| {
        device.vault().undo(0).unwrap();
        counted.pop();
    };
    let assert_counted = |device: &Watched, counted: &[i64]| {
        device.wait_until(|vault| {
            let history = vault
                .state(KEY)
                .into_iter()
                .flat_map(|state| &state.history);
            history.map(|review| review.at).eq(counted.iter().copied())
        });
        assert_same_after_opening(device.dir.path(), &device.vault(), KEY);
    };

    grade(&devices[0], &mut counted, Rating::Good);
    grade(&devices[0], &mut counted, Rating::Good);
    std::fs::write(path(&devices[1], "reviews.jsonl"), read(&devices[0])).unwrap();
    assert_counted(&devices[1], &counted);
    undo(&devices[1], &mut counted);

    let copies = [
        "reviews.sync-conflict-20261001-120000-ABCDEFG.jsonl",
        "reviews (conflicted copy).jsonl",
    ];
    for (i, name) in copies.into_iter().enumerate() {
        for device in &devices {
            grade(device, &mut counted, Rating::Good);
            grade(device, &mut counted, Rating::Again);
            undo(device, &mut counted);
        }
        let (kept, copy) = (read(&devices[i]), read(&devices[1 - i]));
        for device in &devices {
            std::fs::write(path(device, name), &copy).unwrap();
            std::fs::write(path(device, "reviews.jsonl"), &kept).unwrap();
            assert_counted(device, &counted);
        }
        grade(&devices[0], &mut counted, Rating::Again);
        undo(&devices[0], &mut counted);
        assert_counted(&devices[0], &counted);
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

/// The cards `g-0` to `g-9`, one per line.
fn ten_cards() -> String {
    (0..10).map(|n| format!("- a{n} >> b ^g-{n}\n")).collect()
}

#[test]
fn all_new_cards_come_before_the_exam_while_they_are_learned_one_after_the_other() {
    let course = "---\nexam: 2026-10-22\nnew_per_day: 1\n---\n";
    let (_dir, mut vault) =
        vault_with(&[("Bio/course.md", course), ("Bio/Cards.md", &ten_cards())]);
    let now = time("2026-10-19T10:00:00Z");
    for learned in 0..10 {
        let queue = vault.due(now, None, None, 10).unwrap();
        let new = queue.iter().filter(|card| card.reps == 0).count();
        assert_eq!(new, 10 - learned);
        assert_eq!(vault.plan(now).unwrap().days[0].items[0].new, new);
        let key = &queue[0].row.card.key;
        vault.grade(key, Rating::Easy, now, None, "").unwrap();
    }
}

#[test]
fn new_cards_still_come_after_reviews_on_a_device_whose_clock_is_years_ahead() {
    let ahead = |n| review_line(&format!("r{n}"), "2099-01-01T08:00:00Z").replace("aaaaaa", n);
    let (_dir, vault) = vault_with(&[
        ("Bio/course.md", "---\nnew_per_day: 2\n---\n"),
        ("Bio/Cards.md", &ten_cards()),
        (LOG, &["0", "1", "2"].map(ahead).concat()),
    ]);
    let now = time("2026-10-19T10:00:00Z");
    assert_eq!(vault.due(now, None, None, 10).unwrap().len(), 2);
    assert_eq!(vault.plan(now).unwrap().days[0].items[0].new, 2);
}

/// The button in a note asks for its cards alone.
#[test]
fn a_note_has_as_many_new_cards_as_its_course_needs_before_the_exam() {
    let other: String = (0..90).map(|n| format!("- c{n} >> d ^g-c{n}\n")).collect();
    let (_dir, mut vault) = vault_with(&[
        (
            "Bio/course.md",
            "---\nexam: 2026-10-31\nnew_per_day: 1\n---\n",
        ),
        ("Bio/Cards.md", &ten_cards()),
        ("Bio/Other.md", &other),
    ]);
    let now = time("2026-10-19T12:00:00Z");
    let count = |vault: &Vault, path| vault.due(now, None, path, 50).unwrap().len();
    assert_eq!(count(&vault, None), 10);
    assert_eq!(count(&vault, Some("Bio/Cards.md")), 10);
    // Whoever opens a note asks for its cards, whatever was learned in others.
    for key in ["g-c0:f", "g-c1:f", "g-c2:f"] {
        vault.grade(key, Rating::Easy, now, None, "").unwrap();
    }
    assert_eq!(count(&vault, None), 7);
    assert_eq!(count(&vault, Some("Bio/Cards.md")), 10);
}

#[test]
fn the_statistics_of_a_course_count_only_its_reviews() {
    let other = |id, ts| review_line(id, ts).replace("aaaaaa", "bbbbbb");
    let (first, today) = ("2026-10-01T08:00:00Z", "2026-10-15T08:00:00Z");
    let log = [
        review_line("a", first).replace(":3", ":4"),
        other("b", first).replace(":3", ":4"),
        review_line("c", today).replace(":3", ":1"),
        other("d", today),
    ];
    let (_dir, vault) = vault_with(&[
        ("Bio/course.md", ""),
        ("Bio/Cell.md", CARD),
        ("Physics.md", "- Proton >> positive ^g-bbbbbb\n"),
        (LOG, &log.concat()),
    ]);
    let stats = |course| {
        let stats = vault.stats(course, time("2026-10-15T09:00:00Z")).unwrap();
        (stats.reviews_today, stats.retention)
    };
    assert_eq!(stats(None), (2, Some(0.5)));
    assert_eq!(stats(Some("Bio")), (1, Some(0.0)));
}

#[test]
fn the_highest_and_the_lowest_retention_are_kept() {
    for retention in [0.7, 0.99] {
        let course = format!("---\nretention: {retention}\n---\n");
        let (_dir, vault) = vault_with(&[("Bio/course.md", &course)]);
        assert_eq!(vault.courses[0].retention, retention);
    }
}

#[test]
fn a_card_waits_for_the_day_before_the_exam_when_the_clocks_change_on_it() {
    let (dir, _) = vault_with(&[
        ("Bio/course.md", "---\nexam: 2026-03-30\n---\n"),
        ("Bio/Cell.md", CARD),
    ]);
    let berlin = TimeZone::get("Europe/Berlin").unwrap();
    let mut vault = Vault::open(dir.path(), berlin).unwrap();
    let now = time("2026-03-28T08:00:00Z");
    let graded = vault.grade(KEY, Rating::Easy, now, None, "").unwrap();
    assert_eq!(graded.due, Some(time("2026-03-28T23:00:00Z")));
    assert!(vault.due(now, None, None, 1).unwrap().is_empty());
}

#[test]
fn blocks_are_referenced_previewed_and_mentions_linked_in_the_demo_vault() {
    let (dir, mut vault) = demo_vault();
    let path = "Linear Algebra/02 Linear Maps.md";
    let before = content(&vault, path);
    let id = vault.ensure_block_at(path, 18).unwrap();
    assert_eq!(
        content(&vault, path).replace(&format!(" ^{id}"), ""),
        before
    );
    let block = preview(&vault, &format!("02 Linear Maps#^{id}"), None).unwrap();
    assert_eq!(
        block.markdown,
        "- Three ways to compute the rank of a matrix >>1.\n  - Row echelon form and count the nonzero rows\n  - Maximal number of independent columns\n  - Largest nonzero minor"
    );
    let lines = tagged(&vault, "example").unwrap().lines;
    let paths: Vec<_> = lines.iter().map(|line| line.path.as_str()).collect();
    assert_eq!(paths, ["Linear Algebra/01 Vector Spaces.md"]);

    let text = "Remember the Pipelining hazards.\n";
    vault.write("Notes.md", text, Base::New).unwrap();
    let pipelining = "Rechnerarchitektur/04 Pipelining.md";
    let mentions = unlinked(&vault, pipelining).unwrap();
    assert!(mentions.iter().any(|line| line.path == "Notes.md"));
    link_mention(&mut vault, "Notes.md", 0, pipelining).unwrap();
    assert_eq!(
        content(&vault, "Notes.md"),
        "Remember the [[04 Pipelining|Pipelining]] hazards.\n"
    );

    let now = time("2026-10-20T07:05:00Z");
    let day = daily_note(&mut vault, now).unwrap();
    assert_eq!(day, "Daily/2026-10-20.md");
    let from_template = "# 2026-10-20\n\n## Plan\n- \n\n## Notes\n- \n";
    assert_eq!(content(&vault, &day), from_template);
    vault.append(&day, "mine").unwrap();
    daily_note(&mut vault, now).unwrap();
    assert!(content(&vault, &day).ends_with("mine\n"));

    // The day and the time are those of the vault.
    let mut vault = Vault::open(dir.path(), TimeZone::get("Asia/Tokyo").unwrap()).unwrap();
    let template = "{{date}} {{ time }} {{title}}";
    vault
        .write("Templates/Daily.md", template, Base::Any)
        .unwrap();
    let day = daily_note(&mut vault, time("2026-10-21T22:05:00Z")).unwrap();
    assert_eq!(content(&vault, &day), "2026-10-22 07:05 2026-10-22");
}

#[test]
fn a_mention_is_linked_to_its_note_and_only_where_a_link_can_be() {
    let mentions = "---\nabout: my cell\n---\n```\nnew Cell()\n```\n| cell | 1 |\n\n`Cell` %% the\ncell %% Subcell, Cell2, the cell and a cell.\r\n";
    let (_dir, mut vault) = vault_with(&[
        ("Bio/Cell.md", ""),
        ("Prison/Cell.md", ""),
        ("Prison/Guard.md", mentions),
        ("Empty.md", "---\ntitle: \"\"\n---\n"),
    ]);
    let found = unlinked(&vault, "Bio/Cell.md").unwrap();
    assert_eq!(found.iter().map(|line| line.line).collect::<Vec<_>>(), [9]);
    for line in [1, 4, 6, 8] {
        link_mention(&mut vault, "Prison/Guard.md", line, "Bio/Cell.md").unwrap();
    }
    link_mention(&mut vault, "Prison/Guard.md", 9, "Empty.md").unwrap();
    assert_eq!(content(&vault, "Prison/Guard.md"), mentions);
    link_mention(&mut vault, "Prison/Guard.md", 9, "Bio/Cell.md").unwrap();
    assert_eq!(
        content(&vault, "Prison/Guard.md"),
        mentions.replace("the cell and", "the [[Bio/Cell|cell]] and")
    );
    assert_eq!(vault.backlinks("Bio/Cell.md").unwrap().len(), 1);
}

#[test]
fn no_mention_is_offered_where_a_link_would_break_something() {
    let text = [
        "## The cell",
        "see [the wall of the\ncell](https://x.org/a) now",
        "A fact.[^cell] and [text][cell]",
        "[^cell]: Source",
        "[cell]: wall.pdf 'The cell'",
        r#"[a](wall(1).pdf "The cell") and [the `x` cell](<my wall.pdf>)"#,
        "[![wall](a.png) of a cell](b.pdf)",
        "> [!cell] Osmosis",
        "cell@example.com, www.cell.com",
        "[[wall of a cell",
        r"[cell and !cell and $x$ \cell",
    ]
    .join("\n\n");
    let (_dir, mut vault) = vault_with(&[("Cell.md", ""), ("a.md", text.as_str())]);
    assert_eq!(json!(unlinked(&vault, "Cell.md").unwrap()), json!([]));
    for line in 0..22 {
        link_mention(&mut vault, "a.md", line, "Cell.md").unwrap();
    }
    assert_eq!(content(&vault, "a.md"), text);
}

#[test]
fn a_mention_behind_a_label_and_in_the_text_of_a_footnote_or_callout_is_linked() {
    let text = "- [ ] [wall](a.pdf) (cell)\n\n[^1]: The cell\n\n> [!note] The cell\n> \\[a cell\n";
    let (_dir, mut vault) = vault_with(&[("Cell.md", ""), ("a.md", text)]);
    let found = unlinked(&vault, "Cell.md").unwrap();
    let lines: Vec<_> = found.iter().map(|line| line.line).collect();
    assert_eq!(lines, [0, 2, 4, 5]);
    for line in lines {
        link_mention(&mut vault, "a.md", line, "Cell.md").unwrap();
    }
    let linked = text.replace("cell", "[[Cell|cell]]");
    assert_eq!(content(&vault, "a.md"), linked);
    assert_eq!(vault.backlinks("Cell.md").unwrap().len(), 4);
}

#[test]
fn no_mention_is_offered_of_a_name_that_no_link_can_hold() {
    let text = "Algebra and Physics] now\n";
    let (_dir, mut vault) = vault_with(&[
        ("[SS24] Maths.md", "# Algebra\n"),
        ("B.md", "# Physics] now\n"),
        ("a.md", text),
    ]);
    for path in ["[SS24] Maths.md", "B.md"] {
        assert_eq!(json!(unlinked(&vault, path).unwrap()), json!([]));
        link_mention(&mut vault, "a.md", 0, path).unwrap();
    }
    assert_eq!(content(&vault, "a.md"), text);
}

#[test]
fn the_section_of_a_heading_is_previewed_as_obsidian_links_to_it() {
    let note = "intro\n## Definition: Cell (a/b)\nthe unit\n## Wall\n### Parts\nof the wall\n## C# parts\nsharp\n### Parts\nof C\n";
    let (_dir, vault) = vault_with(&[("Cell.md", note)]);
    for (anchor, markdown) in [
        ("Definition Cell (a b)", "the unit"),
        ("C# parts", "sharp\n### Parts\nof C"),
        ("C parts#Parts", "of C"),
        ("Wall#Parts", "of the wall"),
        ("Parts#Wall", note.trim_end()),
    ] {
        let shown = preview(&vault, &format!("Cell#{anchor}"), None).unwrap();
        assert_eq!(shown.markdown, markdown, "{anchor}");
    }
}

#[test]
fn the_ids_tags_and_links_on_a_line_are_kept_when_a_mention_is_linked() {
    let line = "- [the cell](a.pdf) #cell/wall >> a cell ^cell-wall\n";
    let without_mention = "- #cell >> [cell](a.pdf) ^cell\n";
    let notes = [("Cell.md", ""), ("a.md", line), ("b.md", without_mention)];
    let (_dir, mut vault) = vault_with(&notes);
    let found = unlinked(&vault, "Cell.md").unwrap();
    assert_eq!(found.len(), 1);
    for path in ["a.md", "b.md"] {
        link_mention(&mut vault, path, 0, "Cell.md").unwrap();
    }
    let linked = line.replace("a cell", "a [[Cell|cell]]");
    assert_eq!(content(&vault, "a.md"), linked);
    assert_eq!(content(&vault, "b.md"), without_mention);
}

fn found(vault: &Vault, text: &str) -> Vec<(String, usize)> {
    let hits = vault.search(text, 30).unwrap().into_iter();
    hits.map(|hit| (hit.path, hit.line)).collect()
}

fn snippets(vault: &Vault, text: &str) -> Vec<String> {
    let hits = vault.search(text, 30).unwrap().into_iter();
    hits.map(|hit| hit.snippet).collect()
}

#[test]
fn words_in_chinese_and_japanese_which_have_no_spaces_and_in_hindi_are_found() {
    let text = "细胞分裂是生物学的基础\n\nDNA复制\n\n東京タワーに登った\n\nहिन्दी भाषा\n";
    let notes = [("Zellen.md", text), ("分裂.md", ""), ("其他.md", "没有\n")];
    let (_dir, mut vault) = vault_with(&notes);
    let division = "细胞[[[分裂]]]是生物学的基础";
    assert_eq!(snippets(&vault, "分裂"), ["", division]);
    assert_eq!(snippets(&vault, "分 细胞").len(), 1);
    assert_eq!(snippets(&vault, "dna复"), ["[[[DNA复]]]制"]);
    assert_eq!(snippets(&vault, "タワー"), ["東京[[[タワー]]]に登った"]);
    assert_eq!(snippets(&vault, "裂分"), [""; 0]);
    assert_eq!(snippets(&vault, "हिन्").len(), 1);

    let mentions = unlinked(&vault, "分裂.md").unwrap();
    assert_eq!(mentions.len(), 1);
    link_mention(&mut vault, "Zellen.md", 0, "分裂.md").unwrap();
    let linked = text.replace("分裂", "[[分裂]]");
    assert_eq!(content(&vault, "Zellen.md"), linked);
}

/// Names of files on macOS often have separate accents.
#[test]
fn letters_with_separate_accents_are_the_same() {
    let separate = "U\u{308}bung";
    let file = format!("{separate}.md");
    let neighbor = format!("Bio/{separate}/e.md");
    let (_dir, vault) = vault_with(&[
        (&*file, &*format!("[[{separate}]] #{separate}\n")),
        (
            "a.md",
            "---\naliases: Größe\n---\nDie Übung [[Übung]] #Übung\n",
        ),
        ("b.md", &*format!("---\ntags: {separate}\n---\n")),
        (&*format!("Bio/{separate}/c/d.md"), "[e](../e.md)\n"),
        (&*neighbor, ""),
        ("e.md", ""),
    ]);
    for text in ["Übung", separate] {
        let paths: HashSet<_> = found(&vault, text).into_iter().map(|hit| hit.0).collect();
        assert_eq!(paths, HashSet::from([file.clone(), "a.md".to_owned()]));
        let linked = vault.resolve(text, Some("a.md")).unwrap();
        assert_eq!(linked.as_ref(), Some(&file));
        let tagged = tagged(&vault, text).unwrap();
        assert_eq!(tagged.notes.len(), 1);
        assert_eq!(tagged.lines.len(), 2);
    }
    let files = vault.files().unwrap();
    assert!(files.iter().any(|note| note.title == "Übung"));
    let alias = vault.resolve("Gro\u{308}ße", None).unwrap();
    assert_eq!(alias.as_deref(), Some("a.md"));
    assert_eq!(vault.backlinks(&file).unwrap().len(), 1);
    assert_eq!(vault.backlinks(&neighbor).unwrap().len(), 1);
    let below = vault.resolve("Übung/e", None).unwrap();
    assert_eq!(below.as_ref(), Some(&neighbor));
    let new = format!("Bio/{separate}/new.md");
    let (beside, _) = vault.lead("e.md", true, Some(&new)).unwrap().unwrap();
    assert_eq!(beside, neighbor);
    let tags = json!(vault.tags().unwrap());
    assert_eq!(tags, json!([{ "tag": "Übung", "count": 3 }]));
}

#[test]
fn mentions_can_have_separate_accents_and_in_chinese_be_right_next_to_other_letters() {
    let cafe = "Cafe\u{301}";
    let file = &*format!("{cafe}.md");
    let text =
        "- He\u{301}, das Cafe\u{301}, café\n- Cafés, Cafe\u{301}\u{30c}\n- Ein CAFE\u{301}\n";
    let chinese = "在DNA复制中\n\n复制2次\n\nmDNA复\n\n制复\n";
    let (_dir, mut vault) = vault_with(&[
        (file, ""),
        ("复制.md", ""),
        ("DNA.md", ""),
        ("a.md", text),
        ("b.md", chinese),
    ]);
    let lines = |path| -> Vec<_> {
        let mentions = unlinked(&vault, path).unwrap().into_iter();
        mentions
            .map(|mention| (mention.path, mention.line))
            .collect()
    };
    let line = |path: &str, line| (path.to_owned(), line);
    assert_eq!(lines(file), [line("a.md", 0), line("a.md", 2)]);
    assert_eq!(lines("复制.md"), [line("b.md", 0), line("b.md", 2)]);
    assert_eq!(lines("DNA.md"), [line("b.md", 0)]);

    for line in 0..3 {
        link_mention(&mut vault, "a.md", line, file).unwrap();
    }
    let linked = text.replacen(cafe, "[[Cafe\u{301}]]", 1);
    let linked = linked.replace("CAFE\u{301}", "[[Café|CAFE\u{301}]]");
    assert_eq!(content(&vault, "a.md"), linked);
    assert_eq!(vault.backlinks(file).unwrap().len(), 2);
    link_mention(&mut vault, "b.md", 0, "复制.md").unwrap();
    assert!(content(&vault, "b.md").starts_with("在DNA[[复制]]中\n"));
}

#[test]
fn a_note_is_found_by_its_names_and_its_lines_by_one_of_them_and_a_word_of_their_own() {
    let lines: Vec<String> = (0..80).map(|i| format!("- Zeile {i}\n")).collect();
    let note = "---\naliases: [DNS, Erbgut]\n---\n# Desoxyribonukleinsäure\n\n".to_owned();
    let (_dir, vault) = vault_with(&[
        ("Bio/DNA.md", &*(note + &lines.concat())),
        ("Mention.md", "- Viren mit Desoxyribonukleinsäure\n"),
        ("Leer.md", "---\naliases: Vakuum\n---\n"),
    ]);
    let found = |text| found(&vault, text);
    let title = ("Bio/DNA.md".to_owned(), 3);
    for name in ["DNA", "dns", "Erbgut"] {
        assert_eq!(found(name), std::slice::from_ref(&title), "{name}");
    }
    let mention = ("Mention.md".to_owned(), 0);
    assert_eq!(found("Desoxy"), [title, mention]);
    assert_eq!(found("Erbgut 42"), [("Bio/DNA.md".to_owned(), 47)]);
    assert!(found("42 Viren").is_empty());
    assert_eq!(found("Vakuum"), [("Leer.md".to_owned(), 0)]);
    let mentions = unlinked(&vault, "Bio/DNA.md").unwrap();
    assert_eq!(mentions.len(), 1);
    assert_eq!(mentions[0].path, "Mention.md");
}

#[test]
fn lines_that_have_all_words_come_before_those_that_have_one_only_in_the_name_of_their_note() {
    let lines: String = (0..40).map(|i| format!("- helix {i}\n")).collect();
    let long = "- A long line about many other things, a helix and in the end also DNA\n";
    let (_dir, vault) = vault_with(&[("DNA.md", &*lines), ("Long.md", long)]);
    let mut expected = vec![("DNA.md".to_owned(), 0), ("Long.md".to_owned(), 0)];
    expected.extend((1..29).map(|line| ("DNA.md".to_owned(), line)));
    assert_eq!(found(&vault, "DNA helix"), expected);
    assert_eq!(vault.search("DNA helix", 2).unwrap().len(), 2);
}

#[test]
fn a_line_that_links_to_a_note_twice_is_one_backlink() {
    let (_dir, vault) = vault_with(&[
        ("DNA.md", "---\naliases: DNS\n---\n"),
        ("a.md", "[[DNA]] or [[dns]]\n\n[[DNA]]\n"),
        ("b.md", "[[DNA]]\n"),
    ]);
    let backlinks = vault.backlinks("DNA.md").unwrap().into_iter();
    let lines: Vec<_> = backlinks.map(|link| (link.path, link.line)).collect();
    let line = |path: &str, line| (path.to_owned(), line);
    assert_eq!(lines, [line("a.md", 0), line("a.md", 2), line("b.md", 0)]);
}

#[test]
fn block_ids_are_not_found() {
    let note = "- cell ^block-a\n\n| b |\n\n^block-b\n\n```\n^block-c\n```\n";
    let (_dir, vault) = vault_with(&[("a.md", note)]);
    assert_eq!(found(&vault, "block"), [("a.md".to_owned(), 6)]);
}

#[test]
fn a_note_without_a_title_is_called_by_its_file_name() {
    let (_dir, vault) = vault_with(&[
        ("a.md", "---\ntitle: \"\"\n---\ntext\n"),
        ("b.md", "# \n\n# B\n"),
        ("c.md", "---\ntitle: \" \"\n---\n#  \n"),
    ]);
    let titles = vault.files().unwrap().into_iter().map(|file| file.title);
    assert_eq!(titles.collect::<Vec<_>>(), ["a", "B", "c"]);
}

#[test]
fn a_tag_counts_once_however_it_is_written() {
    let (_dir, vault) = vault_with(&[
        ("a.md", "#bio #Bio #chemie\n"),
        ("b.md", "---\ntags: [BIO, Chemie]\n---\n"),
        ("c.md", "#Bio\n"),
    ]);
    let tags = json!(vault.tags().unwrap());
    let expected = json!([{ "tag": "bio", "count": 3 }, { "tag": "chemie", "count": 2 }]);
    assert_eq!(tags, expected);
}

#[test]
fn operators_quotes_and_any_other_characters_in_a_search_are_what_they_are() {
    let notes = [("a.md", "NEAR(cell) OR title AND x*\n"), ("b.md", "cell\n")];
    let (_dir, vault) = vault_with(&notes);
    let count = |text| found(&vault, text).len();
    for text in [
        "NEAR(cell",
        "cell OR",
        "\"cell\" AND",
        "title:x",
        "-x ^near",
    ] {
        assert_eq!(count(text), 1, "{text}");
    }
    for text in [
        "",
        " ",
        "\"",
        "*",
        "_",
        "🙂",
        "\0",
        "\u{308}",
        "cell NOT* near",
    ] {
        assert_eq!(count(text), 0, "{text}");
    }
    assert_eq!(count("cell \0 🙂 _"), 2);
    assert_eq!(count(&"cell ".repeat(3000)), 2);
}

#[test]
fn all_of_a_note_that_is_short_enough_is_previewed() {
    let lines: Vec<String> = (0..40).map(|i| i.to_string()).collect();
    let lines = lines.join("\n");
    let (_dir, vault) = vault_with(&[
        ("Short.md", format!("---\n---\n\n# Short\n{lines}\n")),
        ("Long.md", format!("{lines}\n40\n")),
    ]);
    let markdown = |name| preview(&vault, name, None).unwrap().markdown;
    assert_eq!(markdown("Short"), lines);
    assert_eq!(markdown("Long"), format!("{lines}\n…"));
}

#[test]
fn previews_hide_the_ids_of_blocks_but_not_the_exponents_of_formulas() {
    let formula = "$$\nx ^2\n= y\n^2\n$$";
    let nested = formula.replace('\n', "\n  ");
    let shown = format!(
        "{formula}\n\n- What? >>\n  {nested}\n- ```js\n  a ^b\n  ```\n\nThe area is {}\n\nE = mc^2\n\n> quote\n\nr ^2\nis it",
        formula.replace('=', "+")
    );
    let note = shown.replace("  $$\n-", "  $$ ^i\n-");
    let note = note.replace("js", "js ^c").replace("quote", "quote ^q") + " ^p \n\n^m\n";
    let (_dir, vault) = vault_with(&[("a.md", note), ("open.md", "$$\nx ^2".into())]);
    let markdown = |name| preview(&vault, name, None).unwrap().markdown;
    assert_eq!(markdown("a"), shown);
    assert_eq!(markdown("open"), "$$\nx ^2");
    assert_eq!(markdown("a#^i"), format!("- What? >>\n  {nested}"));
    assert_eq!(vault.cards().unwrap()[0].card.back, formula);
}

#[test]
fn a_second_attachment_of_the_same_name_gets_its_own_place() {
    let (_dir, mut vault) = vault_with::<&str>(&[]);
    for (name, path) in [
        ("a/b:  c.png", "a-b- c.png"),
        ("a-b- c.png", "a-b- c 2.png"),
        ("LICENSE", "LICENSE"),
        ("LICENSE", "LICENSE 2"),
        (" ", "file"),
    ] {
        let saved = save_attachment(&mut vault, name, path.as_bytes()).unwrap();
        assert_eq!(saved, format!("Attachments/{path}"));
        assert_eq!(content(&vault, &saved), path);
    }
}

fn plan(files: &[(&str, &str)]) -> ImportPlan {
    let files = files.iter().map(|(path, content)| PlannedFile {
        path: path.to_string(),
        content: content.as_bytes().to_vec(),
    });
    ImportPlan {
        files: files.collect(),
        ..ImportPlan::default()
    }
}

#[test]
fn a_plan_never_overwrites_a_file_not_even_its_own_and_is_applied_once() {
    let (dir, mut vault) = vault_with(&[("a.md", "mine"), ("Bio/b.md", "same"), ("c/d.md", "")]);
    let files = [
        ("a.md", "1"),
        ("./a.md", "2"),
        ("a.md", "2"),
        ("Bio/b.md", "same"),
        ("new.md", CARD),
        ("new.md", "4"),
        ("c", "5"),
        ("link.md", "6"),
    ];
    let mut plan = plan(&files);
    plan.reviews.push(Review {
        id: "anki-1".to_owned(),
        key: KEY.to_owned(),
        rating: Rating::Good,
        at: 0,
        ms: None,
        src: None,
    });
    // It leads nowhere, but writing there would still replace it.
    #[cfg(unix)]
    std::os::unix::fs::symlink("nowhere", dir.path().join("link.md")).unwrap();
    let before = snapshot(dir.path());
    let mut invalid = plan.clone();
    invalid.files.push(PlannedFile {
        path: "../b.md".to_owned(),
        content: Vec::new(),
    });
    let refused = apply_plan(&mut vault, &invalid);
    assert!(matches!(refused, Err(Error::InvalidPath(_))));

    let targets = |steps: &[Step]| -> Vec<(Action, String)> {
        let steps = steps.iter();
        steps
            .map(|step| (step.action, step.target.clone()))
            .collect()
    };
    let steps = targets(&resolve_plan(&vault, &plan).unwrap());
    assert_eq!(snapshot(dir.path()), before);
    let expected = [
        (Action::Rename, "a (imported).md"),
        (Action::Rename, "a (imported 2).md"),
        (Action::Skip, "a (imported 2).md"),
        (Action::Skip, "Bio/b.md"),
        (Action::Write, "new.md"),
        (Action::Rename, "new (imported).md"),
        (Action::Rename, "c (imported)"),
        #[cfg(unix)]
        (Action::Rename, "link (imported).md"),
        #[cfg(not(unix))]
        (Action::Write, "link.md"),
    ];
    assert_eq!(
        steps,
        expected.map(|(action, path)| (action, path.to_owned()))
    );

    let applied = apply_plan(&mut vault, &plan).unwrap();
    assert_eq!(targets(&applied.steps), steps);
    assert_eq!(applied.reviews, 1);
    assert_eq!(history(&vault, KEY), ["anki-1"]);
    assert_eq!(card_paths(&vault), ["new.md"]);
    let after = snapshot(dir.path());
    assert!(before.iter().all(|(path, bytes)| after[path] == *bytes));
    for ((_, target), (_, content)) in steps.iter().zip(files) {
        assert_eq!(
            after[&dir.path().join(target)],
            content.as_bytes(),
            "{target}"
        );
    }

    let again = apply_plan(&mut vault, &plan).unwrap();
    assert!(again.steps.iter().all(|step| step.action == Action::Skip));
    assert_eq!(again.reviews, 0);
    assert_eq!(snapshot(dir.path()), after);
}

#[cfg(unix)]
#[test]
fn a_plan_writes_nothing_if_a_folder_of_it_is_a_link_or_a_file() {
    let (dir, mut vault) = vault_with(&[("LICENSE", "mine")]);
    let outside = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(outside.path(), dir.path().join("Linked")).unwrap();
    for path in ["Linked/b.md", "Linked/new/b.md", "LICENSE/b.md"] {
        let plan = plan(&[("a.md", "x"), (path, "x")]);
        for refused in [
            resolve_plan(&vault, &plan).err(),
            apply_plan(&mut vault, &plan).err(),
        ] {
            assert!(matches!(refused, Some(Error::InvalidPath(_))), "{path}");
        }
        assert!(!dir.path().join("a.md").exists());
    }
    assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0);
}

#[test]
fn the_files_of_both_are_kept_when_two_programs_apply_a_plan_at_once() {
    let (dir, vault) = vault_with::<&str>(&[]);
    let paths: Vec<String> = (0..300).map(|i| format!("{i}.md")).collect();
    let vaults = [("a", vault), ("b", open(dir.path()))];
    std::thread::scope(|scope| {
        for (name, mut vault) in vaults {
            let files: Vec<_> = paths.iter().map(|path| (path.as_str(), name)).collect();
            scope.spawn(move || apply_plan(&mut vault, &plan(&files)).unwrap());
        }
    });
    let files = snapshot(dir.path());
    for path in &paths {
        let copy = path.replace(".md", " (imported).md");
        let mut contents = [path, &copy].map(|path| files[&dir.path().join(path)].as_slice());
        contents.sort();
        assert_eq!(contents, [b"a", b"b"], "{path}");
    }
}

/// Another program that keeps the index locked as long as reading a large vault for the first time
/// takes, and then has changed it with this.
fn use_index(dir: &Path, sql: &str) -> std::thread::JoinHandle<()> {
    let index = Connection::open(dir.join(".fermate/index.db")).unwrap();
    index
        .execute_batch(&format!("BEGIN IMMEDIATE; {sql}"))
        .unwrap();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(5500));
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
fn a_write_looks_for_its_place_once_others_can_no_longer_take_or_move_it() {
    let day = "Daily/1970-01-01.md";
    let run = |write: fn(&mut Vault) -> String| {
        let (dir, mut vault) = vault_with(&[("Cell.md", CARD), ("a.md", "The cell\n")]);
        let lock = Connection::open(dir.path().join(".fermate/lock.db")).unwrap();
        lock.execute_batch("BEGIN IMMEDIATE").unwrap();
        let root = dir.path().to_owned();
        let other = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            std::fs::rename(root.join("Cell.md"), root.join("Zelle.md")).unwrap();
            let index = Connection::open(root.join(".fermate/index.db")).unwrap();
            for table in ["ids", "cards", "files"] {
                let sql = format!("UPDATE {table} SET path = 'Zelle.md' WHERE path = 'Cell.md'");
                index.execute_batch(&sql).unwrap();
            }
            for path in ["Attachments/a.png", day, "Bio/highlights.md"] {
                std::fs::create_dir(root.join(path).parent().unwrap()).unwrap();
                std::fs::write(root.join(path), "theirs").unwrap();
            }
            drop(lock);
        });
        let path = write(&mut vault);
        other.join().unwrap();
        (content(&vault, &path), path)
    };
    let changed = run(|vault| vault.update_block("g-aaaaaa", "Changed").unwrap().path);
    assert_eq!(changed.0, "- Changed ^g-aaaaaa\n");
    let saved = run(|vault| save_attachment(vault, "a.png", b"mine").unwrap());
    assert_eq!(saved, ("mine".into(), "Attachments/a 2.png".into()));
    let daily = run(|vault| daily_note(vault, 0).unwrap());
    assert_eq!(daily, ("theirs".into(), day.into()));
    let marked = run(|vault| {
        let highlight = Highlight {
            pdf: "Bio.pdf".into(),
            page: 1,
            text: "Nucleus".into(),
            note: Some("Bio/highlights.md".into()),
            card: None,
        };
        add_highlight(vault, &highlight).unwrap().path
    });
    assert!(marked.0.starts_with("theirs\n- Nucleus "), "{}", marked.0);
    let linked = run(|vault| {
        link_mention(vault, "a.md", 0, "Cell.md").unwrap_err();
        "a.md".into()
    });
    assert_eq!(linked.0, "The cell\n");
}

#[test]
fn several_programs_can_open_a_vault_without_a_current_index_at_once() {
    for round in 0..20 {
        let (dir, vault) = vault_with(&[("Bio.md", CARD)]);
        drop(vault);
        let index = dir.path().join(".fermate/index.db");
        if round % 2 == 0 {
            std::fs::remove_file(index).unwrap();
        } else {
            let index = Connection::open(index).unwrap();
            index.pragma_update(None, "user_version", 13).unwrap();
        }
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| assert_eq!(card_paths(&open(dir.path())), ["Bio.md"]));
            }
        });
    }
}

#[test]
fn a_vault_opens_with_all_cards_and_takes_edits_whatever_part_of_the_index_is_damaged() {
    let paths: Vec<String> = (10..50).map(|i| format!("{i}.md")).collect();
    let card = |path| format!("- question {path} >> answer [[{path}]]\n");
    let mut files: Vec<_> = paths.iter().map(|path| (&**path, card(path))).collect();
    files.push(("log.md", String::new()));
    let (dir, vault) = vault_with(&files);
    drop(vault);
    let index = dir.path().join(".fermate/index.db");
    let older = std::fs::read(&index).unwrap();
    open(dir.path()).append("10.md", "- more").unwrap();
    let intact = std::fs::read(&index).unwrap();
    let pages: Vec<&[u8]> = intact.chunks(4096).collect();
    assert!(pages.len() > 15);
    let with = |i, page| {
        let mut pages = pages.clone();
        pages[i] = page;
        pages.concat()
    };
    let garbled = (0..pages.len()).map(|i| with(i, &[0xaa; 4096]));
    let half = intact[..intact.len() / 2].to_vec();
    let mut text = intact.clone();
    let name = b"\"tempId\"";
    for i in 0..text.len() {
        if text[i..].starts_with(name) {
            text[i..][..name.len()].fill(0);
        }
    }
    // A sync that copies the index while it is written gets some pages from before.
    let stale = older.chunks(4096).enumerate();
    let stale = stale.filter(|(i, page)| page != &pages[*i]);
    let stale = stale.map(|(i, page)| (with(i, page), false));
    // Every page is valid here, but one is in the wrong place, which the search may not survive.
    let places = (0..pages.len()).flat_map(|i| (0..pages.len()).map(move |from| (i, from)));
    let mixed = places.filter(|(i, from)| i != from);
    let mixed = mixed.map(|(i, from)| (with(i, pages[from]), false));
    let unmixed = garbled.chain([half, text]).map(|damaged| (damaged, true));
    for (i, (damaged, is_searched)) in unmixed.chain(stale).chain(mixed).enumerate() {
        std::fs::remove_file(&index).unwrap();
        std::fs::write(&index, damaged).unwrap();
        std::fs::write(dir.path().join("log.md"), format!("- changed {i}\n")).unwrap();
        let mut vault = open(dir.path());
        assert_eq!(card_paths(&vault), paths, "damage {i}");
        if is_searched {
            assert_eq!(vault.search("question", 100).unwrap().len(), 40);
        }
        vault.append("log.md", "- read").unwrap();
    }
}

#[test]
fn damage_that_only_shows_in_use_stops_neither_the_search_nor_an_edit() {
    let notes = [
        ("Bio.md", "- Nucleus >> DNA of a heart\n"),
        ("Cell.md", "- Cell >> small\n"),
    ];
    let (dir, mut vault) = vault_with(&notes);
    let other = open(dir.path());
    let damage = || {
        let index = Connection::open(dir.path().join(".fermate/index.db")).unwrap();
        let sql = "UPDATE fts_data SET block = x'ffffffffffffffff' WHERE id >= 10";
        index.execute(sql, []).unwrap();
    };
    let found = |vault: &Vault| -> Vec<String> {
        let hits = vault.search("nucleus", 10).unwrap().into_iter();
        hits.map(|hit| hit.path).collect()
    };
    damage();
    assert_eq!(found(&vault), ["Bio.md"]);
    assert_eq!(found(&other), ["Bio.md"]);
    damage();
    let events = listen(&mut vault);
    vault.append("Cell.md", "- Nucleus >> centre").unwrap();
    assert_eq!(events.try_iter().count(), 1);
    let cell = "- Cell >> small\n- Nucleus >> centre\n";
    assert_eq!(content(&vault, "Cell.md"), cell);
    assert_eq!(found(&vault).len(), 2);
    // The new index has a change of another program already, which is still to be reported.
    damage();
    std::fs::write(dir.path().join("Cell.md"), "- Nucleus >> core\n").unwrap();
    vault
        .edit("Cell.md", |source| Ok(source.to_owned()))
        .unwrap();
    assert_eq!(events.try_iter().count(), 1);
    damage();
    std::fs::write(dir.path().join("Heart.md"), "- Nucleus >> none\n").unwrap();
    vault.sync().unwrap();
    assert_eq!(found(&vault).len(), 3);
    assert_eq!(found(&other).len(), 3);
    damage();
    assert_eq!(unlinked(&other, "Heart.md").unwrap().len(), 1);
    // The new index is kept, not made again for each search.
    std::fs::remove_file(dir.path().join(".fermate/index.db")).unwrap();
    assert_eq!(found(&other).len(), 3);
    assert!(!dir.path().join(".fermate/index.db").exists());
}

/// A copy may write into the file that is there instead of replacing it.
#[test]
fn an_index_that_is_overwritten_stops_neither_an_edit_nor_what_follows_a_search() {
    for damage in [
        |index: &mut Vec<u8>| index.truncate(index.len() / 2),
        |index: &mut Vec<u8>| index.fill(0xa5),
    ] {
        for is_searched in [false, true] {
            let (dir, mut vault) = vault_with(&[("Bio.md", "- Nucleus >> DNA\n")]);
            let mut other = open(dir.path());
            let events = listen(&mut vault);
            let path = dir.path().join(".fermate/index.db");
            let mut index = std::fs::read(&path).unwrap();
            damage(&mut index);
            std::fs::write(&path, index).unwrap();
            if is_searched {
                assert_eq!(vault.search("nucleus", 10).unwrap().len(), 1);
                assert_eq!(vault.files().unwrap().len(), 1);
            }
            vault.append("Bio.md", "- Nucleus >> centre").unwrap();
            other.append("Bio.md", "- Nucleus >> core").unwrap();
            vault.append("Bio.md", "- Nucleus >> last").unwrap();
            let lines = "- Nucleus >> DNA\n- Nucleus >> centre\n- Nucleus >> core\n";
            let expected = format!("{lines}- Nucleus >> last\n");
            assert_eq!(content(&vault, "Bio.md"), expected);
            assert_eq!(events.try_iter().count(), 2);
            for vault in [&vault, &other] {
                assert_eq!(vault.search("nucleus", 10).unwrap().len(), 4);
            }
        }
    }
}

#[test]
fn an_edit_is_reported_as_saved_although_the_index_cannot_be_read_after_it() {
    let notes = [
        ("Bio/course.md", "---\ntitle: Bio\n---\n"),
        ("Bio/a.md", CARD),
    ];
    let (dir, mut vault) = vault_with(&notes);
    vault.grade(KEY, Rating::Good, 0, None, "").unwrap();
    for (damage, title) in [
        ("ALTER TABLE files RENAME fm TO damaged", "Cells"),
        ("ALTER TABLE cards RENAME data TO damaged", "Biology"),
    ] {
        let index = Connection::open(dir.path().join(".fermate/index.db")).unwrap();
        index.execute_batch(damage).unwrap();
        let course = format!("---\ntitle: {title}\n---\n");
        vault.write("Bio/course.md", &course, Base::Any).unwrap();
        assert_eq!(vault.courses[0].title, title);
        assert_eq!(vault.state(KEY).unwrap().card.reps, 1);
    }
}

#[test]
fn a_damaged_index_makes_no_review_count_twice_or_get_lost() {
    let (dir, mut vault) = vault_with(&[("Bio.md", CARD), ("Cell.md", "")]);
    let index = dir.path().join(".fermate/index.db");
    let reps = |vault: &Vault| vault.state(KEY).map_or(0, |state| state.card.reps);
    let damage = |vault: &mut Vault| {
        // After an edit, the cards are read again.
        vault.append("Cell.md", "- a >> b").unwrap();
        std::fs::write(&index, "damaged".repeat(1000)).unwrap();
    };
    for at in 0..3 {
        vault.grade(KEY, Rating::Good, at, None, "").unwrap();
    }
    damage(&mut vault);
    // Now the index cannot be made again either.
    std::fs::remove_file(&index).unwrap();
    std::fs::create_dir(&index).unwrap();
    assert!(vault.undo(3).is_err());
    std::fs::remove_dir(&index).unwrap();
    assert_eq!(vault.undo(3).unwrap().as_deref(), Some(KEY));
    assert_eq!(reps(&vault), 2);

    damage(&mut vault);
    assert_eq!(vault.undo(3).unwrap().as_deref(), Some(KEY));
    assert_eq!(reps(&vault), 1);

    damage(&mut vault);
    let mut other = open(dir.path());
    other.grade(KEY, Rating::Good, 4, None, "").unwrap();
    std::fs::write(&index, "damaged".repeat(1000)).unwrap();
    assert!(vault.load_reviews().unwrap());
    assert_eq!(reps(&vault), 2);
    assert_eq!(reps(&open(dir.path())), 2);
}

#[test]
fn a_rename_that_a_damaged_index_stopped_can_be_repeated() {
    let notes = [("Bio.md", CARD), ("Cell.md", "See [[Bio]].\n")];
    let (dir, mut vault) = vault_with(&notes);
    let index = Connection::open(dir.path().join(".fermate/index.db")).unwrap();
    index.execute_batch("DROP TABLE links").unwrap();
    assert!(vault.rename("Bio.md", "Biology.md").is_err());
    assert_eq!(content(&vault, "Cell.md"), "See [[Bio]].\n");
    vault.rename("Bio.md", "Biology.md").unwrap();
    assert_eq!(content(&vault, "Cell.md"), "See [[Biology]].\n");
}

#[test]
fn a_vault_opens_when_a_file_of_the_write_lock_is_damaged() {
    let (dir, _) = vault_with(&[("Bio.md", CARD)]);
    for name in ["turn.db", "lock.db"] {
        let path = dir.path().join(".fermate").join(name);
        std::fs::write(path, "damaged".repeat(1000)).unwrap();
        let card = format!("- {name} >> kept");
        open(dir.path()).append("Bio.md", &card).unwrap();
    }
    assert_eq!(card_paths(&open(dir.path())).len(), 3);
}

#[test]
fn an_index_whose_tables_are_from_different_times_is_made_again() {
    let notes = [
        ("Bio.md", "- Nucleus >> DNA\n\nSee [[Cell]].\n"),
        ("Cell.md", "- Cell >> small\n"),
    ];
    let (dir, _) = vault_with(&notes);
    for sql in [
        "DELETE FROM files WHERE path = 'Bio.md'",
        "DELETE FROM fts WHERE rowid >> 32 = (SELECT id FROM files WHERE path = 'Bio.md')",
    ] {
        let index = Connection::open(dir.path().join(".fermate/index.db")).unwrap();
        assert!(index.execute(sql, []).unwrap() > 0);
        drop(index);
        let vault = open(dir.path());
        assert_eq!(card_paths(&vault), ["Bio.md", "Cell.md"]);
        assert_eq!(vault.search("nucleus", 10).unwrap().len(), 1);
        assert_eq!(vault.backlinks("Cell.md").unwrap().len(), 1);
    }
}

#[test]
fn an_index_is_kept_whose_note_has_nothing_to_search_in() {
    let (dir, _) = vault_with(&[("Empty.md", "- \u{a0}\n")]);
    let index = Connection::open(dir.path().join(".fermate/index.db")).unwrap();
    index
        .execute("UPDATE files SET title = 'kept'", [])
        .unwrap();
    drop(index);
    assert_eq!(open(dir.path()).files().unwrap()[0].title, "kept");
}

#[cfg(unix)]
#[test]
fn a_damaged_index_is_made_again_and_the_one_of_another_user_stays() {
    const NAME: &str = "a_damaged_index_is_made_again_and_the_one_of_another_user_stays";
    if let Some(dir) = std::env::var_os("FERMATE_TEST_VAULT") {
        let dir = Path::new(&dir);
        let of_another = || std::fs::read(dir.join(".fermate/index.db")).unwrap();
        let before = of_another();
        let mut vault = open(dir);
        let index = dir.join(".fermate/index-12345.db");
        assert!(index.exists());
        let damage = || std::fs::write(&index, "damaged".repeat(1000)).unwrap();
        damage();
        assert_eq!(vault.search("nucleus", 9).unwrap().len(), 1);
        damage();
        vault.append("Bio.md", "- Nucleus >> centre").unwrap();
        damage();
        assert_eq!(open(dir).search("nucleus", 9).unwrap().len(), 2);
        assert!(of_another() == before);
        return;
    }
    let (dir, _vault) = vault_with(&[("Bio.md", CARD)]);
    let status = run_with_file_limit(NAME, dir.path(), &as_another_user(dir.path()));
    assert!(status.success());
}

#[cfg(unix)]
#[test]
fn a_file_of_the_write_lock_that_links_to_a_note_leaves_the_note_as_it_is() {
    let link = |note: &Path, file: &Path, is_hard| match is_hard {
        true => std::fs::hard_link(note, file),
        false => std::os::unix::fs::symlink(note, file),
    };
    let names = ["turn.db", "lock.db"];
    for (name, is_hard) in names.iter().flat_map(|name| [(name, false), (name, true)]) {
        let (dir, vault) = vault_with(&[("Bio.md", CARD)]);
        drop(vault);
        let note = dir.path().join("Bio.md");
        let file = dir.path().join(".fermate").join(name);
        std::fs::remove_file(&file).unwrap();
        link(&note, &file, is_hard).unwrap();
        let opened = Vault::open(dir.path(), TimeZone::UTC);
        assert_eq!(std::fs::read_to_string(&note).unwrap(), CARD);
        assert!(matches!(opened, Err(Error::Index(_))));
    }
}

/// Otherwise programs would not wait for each other.
#[cfg(unix)]
#[test]
fn a_vault_does_not_open_without_the_right_to_change_the_write_lock() {
    use std::os::unix::fs::PermissionsExt;
    let (dir, _other) = vault_with(&[("Bio.md", CARD)]);
    for name in ["turn.db", "lock.db"] {
        let file = dir.path().join(".fermate").join(name);
        let set_mode = |mode| {
            let permissions = std::fs::Permissions::from_mode(mode);
            std::fs::set_permissions(&file, permissions).unwrap();
        };
        set_mode(0o444);
        assert!(matches!(
            Vault::open(dir.path(), TimeZone::UTC),
            Err(Error::File(path, _)) if path == file
        ));
        set_mode(0o600);
    }
}

#[test]
fn a_vault_opens_when_a_sync_replaces_the_index_of_a_running_program_with_a_damaged_one() {
    const NAME: &str =
        "a_vault_opens_when_a_sync_replaces_the_index_of_a_running_program_with_a_damaged_one";
    let is_in = |dir: &Path, text: &str| {
        let note = std::fs::read_to_string(dir.join("Bio.md")).unwrap();
        note.contains(text)
    };
    if let Some(dir) = std::env::var_os("FERMATE_TEST_VAULT") {
        let dir = Path::new(&dir);
        let mut vault = open(dir);
        vault.append("Bio.md", "- a >> b").unwrap();
        std::fs::write(dir.join(".fermate/running"), "").unwrap();
        while !is_in(dir, "- c >> d") {
            std::thread::yield_now();
        }
        vault.append("Bio.md", "- e >> f").unwrap();
        return;
    }
    let (dir, vault) = vault_with(&[("Bio.md", CARD)]);
    drop(vault);
    let mut program = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", NAME])
        .env("FERMATE_TEST_VAULT", dir.path())
        .spawn()
        .unwrap();
    let place = |name| dir.path().join(".fermate").join(name);
    while !place("running").exists() {
        assert!(program.try_wait().unwrap().is_none(), "ended early");
        std::thread::yield_now();
    }
    std::fs::write(place("synced"), "damaged").unwrap();
    std::fs::rename(place("synced"), place("index.db")).unwrap();
    let mut vault = open(dir.path());
    assert_eq!(card_paths(&vault).len(), 2);
    vault.append("Bio.md", "- c >> d").unwrap();
    assert!(program.wait().unwrap().success());
    assert_eq!(card_paths(&open(dir.path())).len(), 4);
}

#[test]
fn what_two_programs_append_while_a_sync_replaces_the_index_with_an_older_one_is_kept() {
    const NAME: &str =
        "what_two_programs_append_while_a_sync_replaces_the_index_with_an_older_one_is_kept";
    if let Ok(program) = std::env::var("FERMATE_TEST_PROGRAM") {
        let mut vault = open(Path::new(&std::env::var_os("FERMATE_TEST_VAULT").unwrap()));
        for i in 0..200 {
            vault.append("Bio.md", &format!("- {program} {i}")).unwrap();
        }
        return;
    }
    let (dir, vault) = vault_with(&[("Bio.md", CARD)]);
    drop(vault);
    let place = |name| dir.path().join(".fermate").join(name);
    std::fs::copy(place("index.db"), place("older")).unwrap();
    let replace = || {
        std::fs::copy(place("older"), place("synced")).unwrap();
        std::fs::rename(place("synced"), place("index.db")).unwrap();
    };
    let append = |program| {
        std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", NAME])
            .env("FERMATE_TEST_VAULT", dir.path())
            .env("FERMATE_TEST_PROGRAM", program)
            .spawn()
            .unwrap()
    };
    let note = || std::fs::read_to_string(dir.path().join("Bio.md")).unwrap();
    let mut first = append("a");
    while note() == CARD {
        assert!(first.try_wait().unwrap().is_none(), "ended early");
    }
    replace();
    let mut programs = [first, append("b")];
    let mut replaced = 1;
    while programs
        .iter_mut()
        .any(|program| program.try_wait().unwrap().is_none())
    {
        std::thread::sleep(Duration::from_millis(replaced % 20));
        replace();
        replaced += 1;
    }
    assert!(replaced > 10);
    for mut program in programs {
        assert!(program.wait().unwrap().success());
    }
    let note = note();
    for name in ["a", "b"] {
        let start = format!("- {name} ");
        let appended = note.lines().filter(|line| line.starts_with(&start));
        assert!(appended.eq((0..200).map(|i| format!("- {name} {i}"))));
    }
    assert_eq!(note.lines().count(), 401);
}

#[cfg(unix)]
#[test]
fn an_edit_is_kept_during_which_a_sync_replaces_the_index_and_another_program_reads_the_new_one() {
    let (dir, mut vault) = vault_with(&[("Bio.md", CARD)]);
    let place = |name| dir.path().join(".fermate").join(name);
    let [index, journal, synced] = ["index.db", "index.db-journal", "synced"].map(place);
    std::fs::copy(&index, &synced).unwrap();
    let mut runs = 0;
    let edit = |source: &str| {
        runs += 1;
        assert!(journal.exists());
        std::fs::rename(&synced, &index).unwrap();
        // SQLite takes the journal for one that a crash has left behind in the new index, and
        // deletes it.
        let reader = Connection::open(&index).unwrap();
        let count = "SELECT count(*) FROM files";
        reader
            .query_row(count, [], |row| row.get::<_, i64>(0))
            .unwrap();
        assert!(!journal.exists());
        Ok(format!("{source}- a >> b\n"))
    };
    vault.edit("Bio.md", edit).unwrap();
    assert_eq!(runs, 1);
    vault.append("Bio.md", "- c >> d").unwrap();
    let text = format!("{CARD}- a >> b\n- c >> d\n");
    assert_eq!(content(&vault, "Bio.md"), text);
    assert_as_on_disk(dir.path(), &vault);
}

#[cfg(unix)]
#[test]
fn changes_of_other_programs_are_known_and_reported_after_a_sync_replaced_the_index() {
    use std::os::unix::fs::PermissionsExt;
    let notes = [("Cell.md", CARD), ("links.md", ""), ("Secret.md", "")];
    let watched = Watched::new(vault_with(&notes));
    let dir = watched.dir.path();
    let place = |name| dir.join(".fermate").join(name);
    let set_mode = |mode| {
        let permissions = std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(dir.join("Secret.md"), permissions).unwrap();
    };
    let mut other = open(dir);
    // Held, so that the watcher does not notice the changes first.
    let mut vault = watched.vault();
    std::fs::copy(place("index.db"), place("synced")).unwrap();
    vault.append("Secret.md", "newer than the index").unwrap();
    std::fs::rename(place("synced"), place("index.db")).unwrap();
    set_mode(0);
    let refused = vault.rename("Cell.md", "Zelle.md");
    assert!(matches!(refused, Err(Error::File(..))));
    set_mode(0o600);
    other.append("links.md", "[[Cell]]").unwrap();
    vault.rename("Cell.md", "Zelle.md").unwrap();
    assert_eq!(content(&vault, "links.md"), "[[Zelle]]\n");

    other.append("Other.md", "- a >> b").unwrap();
    std::fs::rename(place("index.db"), place("synced")).unwrap();
    vault.append("Mine.md", "- c >> d").unwrap();
    drop(vault);
    let mut events = Vec::new();
    while !events.contains(&"+Other.md".to_owned()) {
        let event = watched.events.recv_timeout(Duration::from_secs(5));
        events.push(event_name(event.unwrap()));
    }
    let paths = ["Mine.md", "Other.md", "Zelle.md"];
    assert_eq!(card_paths(&watched.vault()), paths);
}

#[test]
fn a_new_index_that_another_program_puts_in_the_place_of_a_damaged_one_is_kept() {
    let (dir, vault) = vault_with(&[("Bio.md", CARD)]);
    drop(vault);
    let place = |name| dir.path().join(".fermate").join(name);
    std::fs::copy(place("index.db"), place("rebuilt")).unwrap();
    let rebuilt = Connection::open(place("rebuilt")).unwrap();
    let sql = "UPDATE files SET title = 'Rebuilt'";
    rebuilt.execute(sql, []).unwrap();
    drop(rebuilt);
    std::fs::write(place("index.db"), "damaged").unwrap();
    let turn = Connection::open(place("turn.db")).unwrap();
    turn.execute_batch("BEGIN IMMEDIATE").unwrap();
    std::thread::scope(|scope| {
        let vault = scope.spawn(|| open(dir.path()));
        std::thread::sleep(Duration::from_millis(500));
        std::fs::rename(place("rebuilt"), place("index.db")).unwrap();
        turn.execute_batch("COMMIT").unwrap();
        assert_eq!(vault.join().unwrap().files().unwrap()[0].title, "Rebuilt");
    });
}

/// Takes the 60 seconds that a vault waits for others.
#[test]
fn an_index_that_another_program_keeps_locked_is_not_deleted() {
    let (dir, vault) = vault_with(&[("Bio.md", CARD)]);
    drop(vault);
    let index = dir.path().join(".fermate/index.db");
    let other = Connection::open(&index).unwrap();
    let lock = "PRAGMA journal_mode = DELETE; UPDATE files SET title = 'Kept'; BEGIN EXCLUSIVE";
    other.execute_batch(lock).unwrap();
    assert!(matches!(
        Vault::open(dir.path(), TimeZone::UTC),
        Err(Error::Index(_))
    ));
    drop(other);
    assert_eq!(open(dir.path()).files().unwrap()[0].title, "Kept");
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
            let copy = |i| dir.path().join(format!(".fermate/reviews ({i}).jsonl"));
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
    if let Ok(program) = std::env::var("FERMATE_TEST_PROGRAM") {
        let mut vault = open(Path::new(&std::env::var_os("FERMATE_TEST_VAULT").unwrap()));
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
            .env("FERMATE_TEST_VAULT", dir.path())
            .env("FERMATE_TEST_PROGRAM", program)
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
    if let Ok(program) = std::env::var("FERMATE_TEST_PROGRAM") {
        let dir = PathBuf::from(std::env::var_os("FERMATE_TEST_VAULT").unwrap());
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
            .env("FERMATE_TEST_VAULT", dir.path())
            .env("FERMATE_TEST_PROGRAM", program)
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
        .env("FERMATE_TEST_VAULT", dir)
        .stdout(std::process::Stdio::null())
        .status()
        .unwrap()
}

#[cfg(unix)]
#[test]
fn a_write_that_is_killed_or_finds_the_disk_full_keeps_the_old_note() {
    use std::os::unix::process::ExitStatusExt;
    const NAME: &str = "a_write_that_is_killed_or_finds_the_disk_full_keeps_the_old_note";
    if let Some(dir) = std::env::var_os("FERMATE_TEST_VAULT") {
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
fn a_note_keeps_who_may_read_and_write_it_when_it_is_changed_and_moved() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt, chown};
    let (dir, mut vault) = vault_with(&[("Cell.md", CARD), ("links.md", "[[Cell]]\n")]);
    let path = |path| dir.path().join(path);
    let set_mode = |note, mode| {
        std::fs::set_permissions(path(note), PermissionsExt::from_mode(mode)).unwrap();
    };
    let mode = |note| std::fs::metadata(path(note)).unwrap().mode() & 0o777;
    // Not all users are in a second group.
    let groups = std::process::Command::new("id").arg("-G").output().unwrap();
    let groups = String::from_utf8(groups.stdout).unwrap();
    let group = groups.split_whitespace().last().unwrap().parse().unwrap();
    let mode_of_new = mode("links.md");
    set_mode("Cell.md", 0o600);
    chown(path("links.md"), None, Some(group)).unwrap();
    set_mode("links.md", 0o664);
    vault.create("other.md", "").unwrap();
    assert_eq!(mode("other.md"), mode_of_new);

    vault
        .edit("Cell.md", |note| Ok(format!("{note}more\n")))
        .unwrap();
    assert_eq!(mode("Cell.md"), 0o600);
    let renamed = vault.rename("Cell.md", "Bio/Zelle.md").unwrap();
    assert_eq!(renamed.updated, ["links.md"]);
    assert_eq!((mode("Bio/Zelle.md"), mode("links.md")), (0o600, 0o664));
    assert_eq!(std::fs::metadata(path("links.md")).unwrap().gid(), group);
}

#[cfg(target_os = "linux")]
#[test]
fn a_note_whose_permissions_cannot_be_kept_is_written_but_not_for_more_readers() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt, fchown};
    const NAME: &str =
        "a_note_whose_permissions_cannot_be_kept_is_written_but_not_for_more_readers";
    if let Some(dir) = std::env::var_os("FERMATE_TEST_VAULT") {
        let mut vault = open(Path::new(&dir));
        let cell = std::fs::File::open(Path::new(&dir).join("Cell.md")).unwrap();
        fchown(&cell, None, None).unwrap_err();
        vault.edit("Cell.md", |_| Ok(CARD.to_owned())).unwrap();
        vault.rename("Cell.md", "Zelle.md").unwrap();
        return;
    }
    // The first is a note of a group that the user is not in, the second a file system without
    // permissions. Both need root, so the calls are replaced.
    const REFUSE_OWNERS: &str = "#include <errno.h>
        int fchown(int file, unsigned user, unsigned group) { errno = EPERM; return -1; }";
    const REFUSE_MODES: &str = "
        int fchmod(int file, unsigned mode) { errno = EPERM; return -1; }";
    let refuse_all = [REFUSE_OWNERS, REFUSE_MODES].concat();
    for (refuse, before, after) in [
        (REFUSE_OWNERS, 0o660, 0o600),
        (REFUSE_OWNERS, 0o664, 0o644),
        (&refuse_all, 0o664, 0o600),
    ] {
        let (dir, vault) = vault_with(&[("Cell.md", "old")]);
        drop(vault);
        let cell = dir.path().join("Cell.md");
        std::fs::set_permissions(cell, PermissionsExt::from_mode(before)).unwrap();
        let (source, library) = (dir.path().join(".refuse.c"), dir.path().join(".refuse.so"));
        std::fs::write(&source, refuse).unwrap();
        let mut compiler = std::process::Command::new("cc");
        compiler
            .args(["-shared", "-fPIC", "-o"])
            .arg(&library)
            .arg(source);
        assert!(compiler.status().unwrap().success());
        let setup = format!("export LD_PRELOAD='{}';", library.display());
        assert!(run_with_file_limit(NAME, dir.path(), &setup).success());
        let zelle = dir.path().join("Zelle.md");
        assert_eq!(std::fs::read(&zelle).unwrap(), CARD.as_bytes());
        let mode = std::fs::metadata(zelle).unwrap().mode() & 0o777;
        assert_eq!(mode, after, "{mode:o} after {before:o}");
    }
}

#[cfg(unix)]
#[test]
fn what_only_the_owner_may_read_stays_private_in_the_index_the_trash_and_new_folders() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let (dir, vault) = vault_with(&[
        ("Secret.md", CARD),
        ("Private/Sub/a.md", ""),
        ("Private/Sub/b.md", ""),
        ("Private/Sub/c.md", ""),
        ("Hall/Room/a.md", ""),
        ("Bio/a.md", ""),
        (".trash/Private/old.md", ""),
    ]);
    drop(vault);
    let path = |path| dir.path().join(path);
    let set_mode = |place, mode| {
        std::fs::set_permissions(path(place), PermissionsExt::from_mode(mode)).unwrap();
    };
    let mode = |place| std::fs::metadata(path(place)).unwrap().mode() & 0o777;
    const INDEX: &str = ".fermate/index.db";
    for (place, mode) in [
        ("Secret.md", 0o600),
        ("Private", 0o700),
        ("Private/Sub", 0o755),
        ("Bio", 0o750),
        ("Hall", 0o711),
        ("Hall/Room", 0o750),
        (".trash/Private", 0o755),
        (INDEX, 0o644),
    ] {
        set_mode(place, mode);
    }
    let mut vault = open(dir.path());
    assert_eq!(mode(INDEX), 0o600);
    // A sync may give its copy other permissions.
    std::fs::copy(path(INDEX), path(".fermate/synced")).unwrap();
    set_mode(".fermate/synced", 0o644);
    std::fs::rename(path(".fermate/synced"), path(INDEX)).unwrap();
    vault.append("Secret.md", "- a >> b").unwrap();
    assert_eq!(mode(INDEX), 0o600);
    std::fs::remove_file(path(INDEX)).unwrap();
    vault.append("Secret.md", "- c >> d").unwrap();
    assert_eq!(mode(INDEX), 0o600);

    // The old folder in the trash shows its names to everyone.
    for (place, trashed) in [
        ("Private/Sub/a.md", ".trash/Private 2/Sub/a.md"),
        ("Private/Sub/b.md", ".trash/Private 2/Sub/b.md"),
        ("Bio/a.md", ".trash/Bio/a.md"),
    ] {
        assert_eq!(vault.trash(place).unwrap(), trashed);
    }
    let modes = [".trash/Private 2", ".trash/Private 2/Sub", ".trash/Bio"].map(mode);
    assert_eq!(modes, [0o700, 0o755, 0o750]);

    vault.rename_folder("Private/Sub", "New/Deep/Sub").unwrap();
    vault.rename("New/Deep/Sub/c.md", "Newer/c.md").unwrap();
    let modes = ["New", "New/Deep", "New/Deep/Sub", "Newer"].map(mode);
    assert_eq!(modes, [0o700, 0o700, 0o755, 0o700]);
    // Others can open what they know the name of in the outer folder, but not in the inner one.
    vault.rename("Hall/Room/a.md", "Newest/a.md").unwrap();
    assert_eq!(mode("Newest"), 0o710);
}

/// The setup for `run_with_file_limit` that gives this user another number.
#[cfg(unix)]
fn as_another_user(dir: &Path) -> String {
    const SOURCE: &str = "
        #ifdef __APPLE__
        unsigned geteuid(void);
        static unsigned another(void) { return 12345; }
        __attribute__((used, section(\"__DATA,__interpose\")))
        static const void *replaced[] = {(void *)another, (void *)geteuid};
        #else
        unsigned geteuid(void) { return 12345; }
        #endif\n";
    let (source, library) = (dir.join(".user.c"), dir.join(".user.so"));
    std::fs::write(&source, SOURCE).unwrap();
    let mut compiler = std::process::Command::new("cc");
    let compiler = compiler.args(["-shared", "-fPIC", "-o"]);
    let compiled = compiler.arg(&library).arg(source).status().unwrap();
    assert!(compiled.success());
    let variable = if cfg!(target_os = "macos") {
        "DYLD_INSERT_LIBRARIES"
    } else {
        "LD_PRELOAD"
    };
    format!("export {variable}='{}';", library.display())
}

#[cfg(target_os = "linux")]
#[test]
fn a_vault_opens_for_several_users_of_whom_each_has_notes_that_no_other_may_read() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    const NAME: &str =
        "a_vault_opens_for_several_users_of_whom_each_has_notes_that_no_other_may_read";
    const SECRETS: [&str; 2] = ["Shared/Secret.md", "Group/Private"];
    let set_mode = |dir: &Path, path, mode| {
        std::fs::set_permissions(dir.join(path), PermissionsExt::from_mode(mode)).unwrap();
    };
    if let Some(dir) = std::env::var_os("FERMATE_TEST_VAULT") {
        let dir = Path::new(&dir);
        let mut other = open(dir);
        let files = other.files().unwrap().into_iter().map(|file| file.path);
        assert!(files.eq(["Bio.md", "Group/a.md", "Later/e.md"]));
        assert!(other.search("Secret", 9).unwrap().is_empty());
        let index = std::fs::metadata(dir.join(".fermate/index-12345.db")).unwrap();
        assert_eq!(index.mode() & 0o777, 0o600);
        other.append("Bio.md", "- a >> b").unwrap();
        let taken = other.create("Shared/Secret.md", "");
        assert!(matches!(taken, Err(Error::File(..))), "{taken:?}");
        // They could have links that would have to change.
        other.append("Shared/Bio.md", "[[Bio]]").unwrap();
        for folder in ["Shared", "Group"] {
            let refused = other.rename_folder(folder, "New");
            assert!(matches!(refused, Err(Error::File(..))), "{refused:?}");
        }
        // A private folder can also come later and take the place of another one.
        let (vault, _watcher) = watch::open(dir, TimeZone::UTC, |_| {}).unwrap();
        std::fs::create_dir(dir.join("Hidden")).unwrap();
        set_mode(dir, "Hidden", 0);
        std::fs::rename(dir.join("Later"), dir.join("Moved")).unwrap();
        std::fs::rename(dir.join("Hidden"), dir.join("Later")).unwrap();
        let start = Instant::now();
        while card_paths(&vault.lock().unwrap()) != ["Bio.md", "Bio.md", "Moved/e.md"] {
            assert!(start.elapsed() < Duration::from_secs(5), "not noticed");
            std::thread::sleep(Duration::from_millis(10));
        }
        return;
    }
    let (dir, mut vault) = vault_with(&[
        ("Bio.md", CARD),
        ("Shared/Secret.md", "- Secret >> Plan\n"),
        ("Group/a.md", ""),
        ("Group/Private/b.md", "- Hidden >> Card\n"),
        ("Listed/c.md", "- Listed >> Name\n"),
        ("Listed/Sub/d.md", ""),
        ("Later/e.md", "- Later >> Date\n"),
    ]);
    // The other user is this one under another number, who may no longer read the notes either.
    for path in SECRETS {
        set_mode(dir.path(), path, 0);
    }
    // Shows its names, but nothing about the files.
    set_mode(dir.path(), "Listed", 0o400);
    let status = run_with_file_limit(NAME, dir.path(), &as_another_user(dir.path()));
    for path in SECRETS.into_iter().chain(["Listed", "Later"]) {
        set_mode(dir.path(), path, 0o700);
    }
    assert!(status.success());
    vault.sync().unwrap();
    let paths = [
        "Bio.md",
        "Bio.md",
        "Group/Private/b.md",
        "Listed/c.md",
        "Moved/e.md",
        "Shared/Secret.md",
    ];
    assert_eq!(card_paths(&vault), paths);
}

#[cfg(unix)]
#[test]
fn a_rename_that_is_killed_can_be_repeated_and_one_that_fails_changes_nothing() {
    use std::os::unix::process::ExitStatusExt;
    const NAME: &str = "a_rename_that_is_killed_can_be_repeated_and_one_that_fails_changes_nothing";
    const NOTES: [&str; 3] = ["1.md", "Cell.md", "z.md"];
    if let Some(dir) = std::env::var_os("FERMATE_TEST_VAULT") {
        let result = open(Path::new(&dir)).rename("Cell.md", "Bio/Zelle.md");
        assert!(matches!(result, Err(Error::File(..))), "{result:?}");
        return;
    }
    // The process ends at the one note that is too large for it to write.
    for large in NOTES {
        let notes = NOTES.map(|path| {
            let start = if path == "Cell.md" {
                format!("[[Cell]]\n{CARD}")
            } else {
                "[[Cell#Core]]\n".to_owned()
            };
            let code = if path == large { 2_100_000 } else { 0 };
            (path, format!("{start}```\n{}\n```\n", "x".repeat(code)))
        });
        let (dir, vault) = vault_with(&notes);
        drop(vault);
        // Until the note moves, `[[Zelle]]` leads here.
        std::fs::create_dir_all(dir.path().join("zoo/a")).unwrap();
        std::fs::write(dir.path().join("zoo/a/Zelle.md"), "").unwrap();
        let before = snapshot(dir.path());
        let full = run_with_file_limit(NAME, dir.path(), "trap '' XFSZ;");
        assert!(full.success());
        assert!(snapshot(dir.path()) == before, "{large}");

        let killed = run_with_file_limit(NAME, dir.path(), "");
        assert!(killed.signal().is_some(), "{killed}");
        let mut vault = open(dir.path());
        vault.rename("Cell.md", "Bio/Zelle.md").unwrap();
        let files = vault.files().unwrap().into_iter().map(|file| file.path);
        assert!(files.eq(["1.md", "Bio/Zelle.md", "z.md", "zoo/a/Zelle.md"]));
        for (path, content_before) in &notes {
            let path = if *path == "Cell.md" {
                "Bio/Zelle.md"
            } else {
                path
            };
            let expected = content_before.replace("[[Cell", "[[Bio/Zelle");
            assert!(content(&vault, path) == expected, "{large}: {path}");
        }
    }
}

/// This is what is left when the program is killed after it changed the links.
#[test]
fn a_folder_rename_that_was_killed_can_be_repeated() {
    let files = [
        ("Cell.md", "x\n"),
        ("Bio/Cell.md", "y\n"),
        ("Bio/a.md", "[[Bio/Cell]]\n"),
        ("b.md", "[[Bio/Cell]] [[a]]\n"),
    ];
    let texts = |vault: &Vault| {
        let paths = vault.files().unwrap().into_iter().map(|file| file.path);
        let texts = paths.map(|path| (content(vault, &path), path));
        texts.collect::<Vec<_>>()
    };
    let (_dir, mut vault) = vault_with(&files);
    vault.rename_folder("Bio", "Chem").unwrap();
    let expected = texts(&vault);
    let (a, b) = (content(&vault, "Chem/a.md"), content(&vault, "b.md"));
    assert_eq!([&*a, &*b], ["[[Chem/Cell]]\n", "[[Chem/Cell]] [[a]]\n"]);
    let [cell, other, ..] = files;
    let killed = [cell, other, ("Bio/a.md", &*a), ("b.md", &*b)];
    let (_dir, mut vault) = vault_with(&killed);
    vault.rename_folder("Bio", "Chem").unwrap();
    assert_eq!(texts(&vault), expected);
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

#[test]
fn an_edit_reports_what_another_program_changed_also_without_a_change_of_its_own() {
    let (dir, mut vault) = vault_with(&[("Bio.md", "old\n")]);
    let events = listen(&mut vault);
    std::fs::write(dir.path().join("Bio.md"), CARD).unwrap();
    vault
        .edit("Bio.md", |source| Ok(source.to_owned()))
        .unwrap();
    assert_eq!(card_paths(&vault), ["Bio.md"]);
    assert!(events.try_iter().map(event_name).eq(["+Bio.md"]));
}

#[test]
fn changes_of_other_programs_are_noticed_and_own_ones_reported_once() {
    let days = ["01", "02", "06"].map(|day| review_line(day, &format!("2026-10-{day}T08:00:00Z")));
    let watched = Watched::new(vault_with(&[
        ("Bio/course.md", "---\nexam: 2026-10-12\n---\n"),
        ("Bio/Cell.md", CARD),
        ("Chemistry/course.md", ""),
        ("Mine.md", "mine\n"),
        ("Old.md", "old\n"),
        ("Gone.md", "gone\n"),
        ("Theirs.md", "- Theirs >> Card\n"),
        (LOG, &days.concat()),
    ]));
    let mut other = open(watched.dir.path());
    let mut vault = watched.vault();
    vault.append("Mine.md", "more\n").unwrap();
    vault.rename("Old.md", "New.md").unwrap();
    vault.trash("Gone.md").unwrap();
    vault.write_binary(|_| "cell.png".into(), b"1").unwrap();
    drop(vault);
    std::thread::sleep(Duration::from_millis(500));
    watched.expect_events(&["+Mine.md", "+New.md", "+cell.png", "-Gone.md", "-Old.md"]);

    other
        .append("Bio/Cell.md", "- Ribosome >> Protein\n")
        .unwrap();
    watched.expect_events(&["+Bio/Cell.md"]);
    let key = other.cards().unwrap()[1].card.key.clone();
    let now = time("2026-10-06T08:00:00Z");
    other.grade(&key, Rating::Easy, now, None, "").unwrap();
    watched.expect_events(&["+Bio/Cell.md", "reviews"]);
    other.rename("Bio/Cell.md", "Chemistry/Cell.md").unwrap();
    let now = time("2026-10-08T08:00:00Z");
    other.grade(KEY, Rating::Good, now, None, "").unwrap();
    watched
        .vault()
        .append("Mine.md", "- Atom >> Nucleus\n")
        .unwrap();
    watched.expect_events(&["+Chemistry/Cell.md", "+Mine.md", "-Bio/Cell.md", "reviews"]);
    other.trash("Theirs.md").unwrap();
    other.trash("cell.png").unwrap();
    watched.expect_events(&["-Theirs.md", "-cell.png"]);

    // Programs without the index.
    watched.write("Inbox.md", "- Fresh card >> from outside ^g-ext001\n");
    watched.expect_events(&["+Inbox.md"]);
    let review = review_line("x", "2026-10-09T08:00:00Z").replace(KEY, "g-ext001:f");
    let log = std::fs::read_to_string(watched.dir.path().join(LOG)).unwrap();
    watched.write(LOG, &(log + &review));
    watched.expect_events(&["reviews"]);
    assert_eq!(history(&watched.vault(), "g-ext001:f"), ["x"]);
}

#[test]
fn the_cards_of_whole_folders_that_appear_move_and_disappear_are_noticed() {
    let watched = Watched::new(vault_with(&[("Bio/a.md", CARD), ("Biology.md", "")]));
    let outside = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(outside.path().join("New/Deep")).unwrap();
    for path in ["New/b.md", "New/Deep/c.md"] {
        std::fs::write(outside.path().join(path), format!("- {path} >> b")).unwrap();
    }
    let root = watched.dir.path();
    // The watcher of the system may only learn of the folder when its files are there already.
    for path in ["New/Deep", "New"] {
        std::fs::create_dir_all(root.join(path)).unwrap();
    }
    for path in ["New/b.md", "New/Deep/c.md"] {
        std::fs::copy(outside.path().join(path), root.join(path)).unwrap();
    }
    watched.expect_events(&["+New/Deep/c.md", "+New/b.md"]);

    std::fs::rename(root.join("Bio"), root.join("New/Bio")).unwrap();
    watched.expect_events(&["+New/Bio/a.md", "-Bio/a.md"]);
    watched.write("New/Bio/a.md", "");
    watched.expect_events(&["+New/Bio/a.md"]);
    std::fs::rename(root.join("New"), outside.path().join("Away")).unwrap();
    watched.expect_events(&["-New/Bio/a.md", "-New/Deep/c.md", "-New/b.md"]);
    std::fs::rename(outside.path().join("Away"), root.join("Back")).unwrap();
    watched.expect_events(&["+Back/Bio/a.md", "+Back/Deep/c.md", "+Back/b.md"]);
    std::fs::remove_dir_all(root.join("Back")).unwrap();
    watched.expect_events(&["-Back/Bio/a.md", "-Back/Deep/c.md", "-Back/b.md"]);
}

#[test]
fn notes_that_another_program_adds_and_deletes_while_a_vault_opens_are_noticed() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_owned();
    for i in 0..1000 {
        std::fs::write(root.join(format!("{i}.md")), "- old >> card\n").unwrap();
    }
    let (is_running, is_open) = (AtomicBool::new(false), AtomicBool::new(false));
    let watched = std::thread::scope(|scope| {
        scope.spawn(|| {
            for i in 0.. {
                if is_open.load(Ordering::Relaxed) {
                    return;
                }
                std::fs::write(root.join(format!("new {i}.md")), "- new >> card\n").unwrap();
                let _ = std::fs::remove_file(root.join(format!("{i}.md")));
                is_running.store(true, Ordering::Relaxed);
                std::thread::sleep(Duration::from_millis(1));
            }
        });
        while !is_running.load(Ordering::Relaxed) {
            std::thread::yield_now();
        }
        let watched = Watched::open(dir);
        is_open.store(true, Ordering::Relaxed);
        watched
    });
    let names = std::fs::read_dir(&root).unwrap();
    let names = names.map(|entry| entry.unwrap().file_name().into_string().unwrap());
    let on_disk: HashSet<String> = names.filter(|name| name.ends_with(".md")).collect();
    watched.wait_until(|vault| {
        let cards = vault.cards().unwrap().iter();
        cards
            .map(|row| row.card.path.clone())
            .collect::<HashSet<_>>()
            == on_disk
    });
}

#[test]
fn a_card_is_kept_when_another_program_moves_its_note() {
    for (from, to) in [("a.md", "b.md"), ("b.md", "a.md")] {
        let (dir, vault) = vault_with(&[(from, CARD)]);
        drop(vault);
        let root = dir.path().to_owned();
        std::fs::rename(root.join(from), root.join(to)).unwrap();
        let vault = open(&root);
        assert_eq!(card_paths(&vault), [to]);
        let watched = Watched::new((dir, vault));
        std::fs::rename(root.join(to), root.join("c.md")).unwrap();
        watched.expect_events(&["+c.md", &format!("-{to}")]);
    }
}

#[test]
fn five_thousand_notes_are_indexed_in_seconds() {
    let paths: Vec<String> = (0..5000).map(|i| format!("{i}.md")).collect();
    let body = "- a\n".repeat(20);
    let notes: Vec<_> = paths.iter().map(|path| (&**path, &body)).collect();
    let start = Instant::now();
    vault_with(&notes);
    assert!(start.elapsed() < Duration::from_secs(15));
}

#[test]
fn a_change_is_noticed_while_a_folder_sync_writes_other_files_without_a_break() {
    let watched = Watched::new(vault_with(&[("Bio.md", "")]));
    let is_over = AtomicBool::new(false);
    let other = watched.dir.path().join("Other.md");
    std::thread::scope(|scope| {
        scope.spawn(|| {
            for i in 0.. {
                if is_over.load(Ordering::Relaxed) {
                    return;
                }
                std::fs::write(&other, format!("{i}")).unwrap();
                std::thread::sleep(Duration::from_millis(10));
            }
        });
        watched.write("Bio.md", CARD);
        let start = Instant::now();
        let is_noticed = || !watched.vault().cards().unwrap().is_empty();
        while !is_noticed() && start.elapsed() < Duration::from_secs(4) {
            std::thread::sleep(Duration::from_millis(10));
        }
        is_over.store(true, Ordering::Relaxed);
        assert!(is_noticed());
    });
}

#[cfg(unix)]
#[test]
fn files_that_cannot_be_read_do_not_hide_the_changes_of_others() {
    use std::os::unix::fs::PermissionsExt;
    let first = review_line("a", "2026-10-01T08:00:00Z");
    let watched = Watched::new(vault_with(&[("Bio.md", CARD), (LOG, &first)]));
    let locked = ["Locked.md", ".fermate/reviews (conflicted copy).jsonl"];
    let set_mode = |path, mode| {
        let permissions = std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(watched.dir.path().join(path), permissions).unwrap();
    };
    watched.write("Zoology.md", "- Animal >> Cell\n");
    for path in locked {
        let review = review_line("b", "2026-10-02T08:00:00Z");
        watched.write(path, if path == "Locked.md" { "" } else { &review });
        set_mode(path, 0);
    }
    watched.wait_until(|vault| card_paths(vault) == ["Bio.md", "Zoology.md"]);
    for path in locked {
        set_mode(path, 0o600);
    }
    watched.wait_until(|vault| history(vault, KEY) == ["a", "b"]);
    watched.wait_until(|vault| vault.files().unwrap().len() == 3);
}

#[cfg(unix)]
#[test]
fn the_file_that_a_link_leads_to_is_written_and_the_link_stays() {
    let (dir, mut vault) = vault_with(&[("Bio/Inbox.md", "a\n")]);
    let (file, link) = (dir.path().join("Bio/Inbox.md"), dir.path().join("Inbox.md"));
    std::os::unix::fs::symlink(&file, &link).unwrap();
    vault.append("Inbox.md", "b").unwrap();
    let text = content(&vault, "Inbox.md") + "c\n";
    vault.write("Inbox.md", &text, Base::Any).unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "a\nb\nc\n");
    // The new name would get a copy.
    let renamed = vault.rename("Inbox.md", "Start.md");
    assert!(matches!(renamed, Err(Error::InvalidPath(_))), "{renamed:?}");
    assert_eq!(std::fs::read_link(&link).unwrap(), file);
    std::fs::remove_file(&file).unwrap();
    assert!(vault.append("Inbox.md", "d").is_err());
    assert_eq!(std::fs::read_link(&link).unwrap(), file);
}

#[cfg(unix)]
#[test]
fn files_behind_links_stay_out_of_the_vault_when_they_change() {
    let outside = tempfile::tempdir().unwrap();
    let write = |content| std::fs::write(outside.path().join("a.md"), content).unwrap();
    write("");
    let (dir, vault) = vault_with(&[("Bio.md", CARD), ("Moved/b.md", "- Moved >> Card\n")]);
    std::os::unix::fs::symlink(outside.path(), dir.path().join("Folder")).unwrap();
    let watched = Watched::new((dir, vault));
    let link = watched.dir.path().join("Note.md");
    std::os::unix::fs::symlink(outside.path().join("a.md"), link).unwrap();
    write("- Link >> Card\n");
    let (moved, to) = (
        watched.dir.path().join("Moved"),
        outside.path().join("Moved"),
    );
    std::fs::rename(&moved, &to).unwrap();
    std::os::unix::fs::symlink(&to, &moved).unwrap();
    std::thread::sleep(Duration::from_millis(500));
    watched.write("Bio.md", "");
    watched.expect_events(&["+Bio.md", "-Moved/b.md"]);
}

#[cfg(unix)]
#[test]
fn nothing_moves_behind_a_link_where_it_would_leave_the_vault() {
    let outside = tempfile::tempdir().unwrap();
    let (dir, mut vault) = vault_with(&[("Bio/a.md", CARD), ("Index.md", "[[Bio/a]]\n")]);
    std::os::unix::fs::symlink(outside.path(), dir.path().join("Link")).unwrap();
    std::os::unix::fs::symlink("nowhere", dir.path().join("gone.md")).unwrap();
    let refused = [
        vault.rename("Bio/a.md", "Link/a").map(|_| ()),
        vault.rename("Bio/a.md", "gone").map(|_| ()),
        vault.rename_folder("Bio", "Link").map(|_| ()),
        vault.rename_folder("Bio", "Link/Bio").map(|_| ()),
    ];
    for refused in refused {
        assert!(matches!(refused, Err(Error::InvalidPath(_))), "{refused:?}");
    }
    assert_eq!(content(&vault, "Index.md"), "[[Bio/a]]\n");
    assert_eq!(card_paths(&vault), ["Bio/a.md"]);
}

#[cfg(unix)]
#[test]
fn a_file_behind_a_link_is_read_but_never_written() {
    use std::os::unix::fs::symlink;
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("b.md"), CARD).unwrap();
    let (dir, mut vault) = vault_with::<&str>(&[]);
    for folder in ["Linked", "Daily", "Attachments"] {
        symlink(outside.path(), dir.path().join(folder)).unwrap();
    }
    symlink(outside.path().join("b.md"), dir.path().join("file.md")).unwrap();
    symlink(outside.path().join("new.md"), dir.path().join("gone.md")).unwrap();
    let before = snapshot(outside.path());
    let refused = [
        vault.write("Linked/b.md", "", Base::Any).map(drop),
        vault.create("Linked/new/c", "").map(drop),
        vault.append("Linked/b.md", "- more").map(drop),
        daily_note(&mut vault, 0).map(drop),
        save_attachment(&mut vault, "a.png", b"").map(drop),
        vault.append("file.md", "- more").map(drop),
    ];
    for refused in refused {
        assert!(matches!(refused, Err(Error::InvalidPath(_))), "{refused:?}");
    }
    assert!(vault.append("gone.md", "- more").is_err());
    assert!(dir.path().join("file.md").is_symlink());
    assert_eq!(snapshot(outside.path()), before);
    assert_eq!(content(&vault, "Linked/b.md"), CARD);
}

#[cfg(unix)]
#[test]
fn no_file_is_taken_away_from_behind_a_link() {
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("b.md"), CARD).unwrap();
    let (dir, mut vault) = vault_with::<&str>(&[]);
    std::os::unix::fs::symlink(outside.path(), dir.path().join("Linked")).unwrap();
    let refused = [
        vault.rename("Linked/b.md", "b.md").map(drop),
        vault.trash("Linked/b.md").map(drop),
    ];
    for refused in refused {
        assert!(matches!(refused, Err(Error::InvalidPath(_))), "{refused:?}");
    }
    assert!(outside.path().join("b.md").exists());
}

#[cfg(unix)]
#[test]
fn a_link_in_the_trash_is_not_used_as_a_folder() {
    let outside = tempfile::tempdir().unwrap();
    let (dir, mut vault) = vault_with(&[("Bio/a.md", CARD), (".trash/old.md", "")]);
    // Obsidian moves a link that is deleted there as it is.
    std::os::unix::fs::symlink(outside.path(), dir.path().join(".trash/Bio")).unwrap();
    assert_eq!(vault.trash("Bio/a.md").unwrap(), ".trash/Bio 2/a.md");
    assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0);
}

#[test]
fn a_vault_answers_while_a_change_waits_for_another_program() {
    let watched = Watched::new(vault_with(&[("Bio.md", CARD)]));
    let other = Connection::open(watched.dir.path().join(".fermate/lock.db")).unwrap();
    other.execute_batch("BEGIN IMMEDIATE").unwrap();
    watched.write("Cell.md", "- Cell >> small\n");
    // Until the change is noticed.
    std::thread::sleep(Duration::from_millis(500));
    let start = Instant::now();
    assert_eq!(card_paths(&watched.vault()), ["Bio.md"]);
    assert!(start.elapsed() < Duration::from_secs(5));
    drop(other);
    watched.expect_events(&["+Cell.md"]);
}

#[cfg(target_os = "linux")]
#[test]
fn folders_whose_events_were_dropped_are_watched_too() {
    const NAME: &str = "folders_whose_events_were_dropped_are_watched_too";
    if let Some(dir) = std::env::var_os("FERMATE_TEST_VAULT") {
        let dir = PathBuf::from(dir);
        let (vault, _watcher) = watch::open(&dir, TimeZone::UTC, |_| {}).unwrap();
        std::fs::write(dir.join(".fermate/ready"), "").unwrap();
        for path in ["New/a.md", "New/b.md"] {
            if path == "New/b.md" {
                std::fs::write(dir.join(path), "- a >> b\n").unwrap();
            }
            let start = Instant::now();
            while !card_paths(&vault.lock().unwrap()).contains(&path) {
                assert!(start.elapsed() < Duration::from_secs(20), "{path}");
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        return;
    }
    let (dir, vault) = vault_with(&[("Bio.md", "")]);
    drop(vault);
    let mut program = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", NAME])
        .env("FERMATE_TEST_VAULT", dir.path())
        .spawn()
        .unwrap();
    while !dir.path().join(".fermate/ready").exists() {
        assert!(program.try_wait().unwrap().is_none());
        std::thread::sleep(Duration::from_millis(10));
    }
    let signal = |name: &str| {
        let mut kill = std::process::Command::new("kill");
        let id = program.id().to_string();
        assert!(kill.args([name, id.as_str()]).status().unwrap().success());
    };
    // A program that does not run cannot empty its queue of events.
    signal("-STOP");
    let limit = std::fs::read_to_string("/proc/sys/fs/inotify/max_queued_events").unwrap();
    for i in 0..limit.trim().parse().unwrap() {
        std::fs::write(dir.path().join(["Bio.md", "Cell.md"][i % 2]), "a").unwrap();
    }
    std::fs::create_dir(dir.path().join("New")).unwrap();
    std::fs::write(dir.path().join("New/a.md"), "- a >> b\n").unwrap();
    signal("-CONT");
    assert!(program.wait().unwrap().success());
}

/// Fermate was called Gyrus before.
#[test]
fn a_vault_of_gyrus_goes_on_in_its_folder() {
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join(".gyrus");
    std::fs::create_dir(&old).unwrap();
    std::fs::write(dir.path().join("a.md"), "- Q >> A ^g-aaaaaa\n").unwrap();
    let review = |id: &str, day: &str| {
        format!(
            "{{\"id\":\"{id}\",\"key\":\"g-aaaaaa:f\",\"rating\":3,\"ts\":\"{day}T08:00:00Z\"}}\n"
        )
    };
    std::fs::write(old.join("reviews.jsonl"), review("1", "2026-01-01")).unwrap();
    std::fs::write(old.join("reviews (1).jsonl"), review("2", "2026-01-02")).unwrap();
    let vault = open(dir.path());
    assert_eq!(vault.state("g-aaaaaa:f").unwrap().history.len(), 2);
    assert!(old.join("index.db").exists());
    assert!(!dir.path().join(".fermate").exists());
}

fn paths(vault: &Vault) -> Vec<String> {
    let files = vault.files().unwrap().into_iter();
    files.map(|file| file.path).collect()
}

/// The vault has to have the files as the folders list them, as one that is opened now.
fn assert_as_on_disk(dir: &Path, vault: &Vault) {
    let files = snapshot(dir).into_keys();
    let on_disk = files.map(|path| path.strip_prefix(dir).unwrap().to_str().unwrap().to_owned());
    let mut on_disk: Vec<String> = on_disk.collect();
    on_disk.sort();
    let fresh = open(dir);
    assert_eq!(paths(vault), on_disk);
    assert_eq!(json!(vault.cards().unwrap()), json!(fresh.cards().unwrap()));
}

/// The name with `ö` as two characters, as macOS often writes it, and as one.
const DECOMPOSED: &str = "Zellko\u{308}rper";
const COMPOSED: &str = "Zellk\u{f6}rper";

#[test]
fn a_new_case_or_unicode_form_of_a_name_is_no_other_file() {
    let old = format!("bio/{DECOMPOSED}.md");
    let (dir, mut vault) = vault_with(&[
        ("bio/cell.md", CARD),
        (&old, "- a >> b\n"),
        ("links.md", "[[bio/cell]]\n"),
    ]);
    let renamed = vault.rename("bio/cell.md", "bio/Cell").unwrap();
    assert_eq!(renamed.path, "bio/Cell.md");
    let old = format!("Bio/{DECOMPOSED}.md");
    assert_eq!(
        vault.rename_folder("bio", "Bio").unwrap(),
        ["Bio/Cell.md", &old]
    );
    let new = format!("Bio/{COMPOSED}.md");
    assert_eq!(vault.rename(&old, &new).unwrap().path, new);
    assert_eq!(paths(&vault), ["Bio/Cell.md", &new, "links.md"]);
    assert_eq!(vault.backlinks("Bio/Cell.md").unwrap().len(), 1);
    assert_as_on_disk(dir.path(), &vault);
}

#[test]
fn a_note_that_is_written_under_a_name_in_another_case_or_unicode_form_is_there_once() {
    let name = |stem| format!("{stem}.md");
    let (dir, mut vault) = vault_with(&[
        ("Bio/Cell.md", "- a >> b\n"),
        (&name(DECOMPOSED), "- c >> d\n"),
    ]);
    vault.append("bio/cell.md", "- e >> f").unwrap();
    vault.append("bio/new.md", "- g >> h").unwrap();
    vault.append(&name(COMPOSED), "- i >> j").unwrap();
    apply_plan(&mut vault, &plan(&[("BIO/plan.md", "- k >> l\n")])).unwrap();
    assert_as_on_disk(dir.path(), &vault);
}

#[test]
fn a_name_whose_case_another_program_changes_is_noticed() {
    let watched = Watched::new(vault_with(&[
        ("cell.md", CARD),
        ("bio/deep/a.md", "- a >> b\n"),
    ]));
    let dir = watched.dir.path();
    std::fs::rename(dir.join("cell.md"), dir.join("Cell.md")).unwrap();
    watched.wait_until(|vault| paths(vault) == ["Cell.md", "bio/deep/a.md"]);
    std::fs::rename(dir.join("bio"), dir.join("Bio")).unwrap();
    watched.wait_until(|vault| paths(vault) == ["Bio/deep/a.md", "Cell.md"]);
    assert_as_on_disk(dir, &watched.vault());
}

#[test]
fn what_an_editor_saves_while_a_note_is_renamed_or_put_in_the_trash_is_kept() {
    use std::io::Write;
    let (dir, mut vault) = vault_with::<&str>(&[]);
    let note = dir.path().join("a.md");
    let moves: [fn(&mut Vault) -> String; 2] = [
        |vault| vault.rename("a.md", "b.md").unwrap().path,
        |vault| vault.trash("a.md").unwrap(),
    ];
    for move_note in moves {
        std::fs::write(&note, "0       ").unwrap();
        let (sender, saved) = mpsc::channel();
        let (path, saves) = std::thread::scope(|scope| {
            let editor = scope.spawn(|| {
                let mut saves = 0;
                while let Ok(mut file) = std::fs::File::options().write(true).open(&note) {
                    saves += 1;
                    file.write_all(saves.to_string().as_bytes()).unwrap();
                    let _ = sender.send(());
                }
                saves
            });
            saved.recv().unwrap();
            (move_note(&mut vault), editor.join().unwrap())
        });
        let text = std::fs::read_to_string(dir.path().join(path)).unwrap();
        assert_eq!(text.trim(), saves.to_string());
    }
}

#[test]
fn what_an_editor_saves_while_an_edit_writes_the_note_is_kept() {
    let (dir, mut vault) = vault_with(&[("a.md", "start\n")]);
    let mut is_saved = false;
    let edit = |source: &str| {
        if !is_saved {
            is_saved = true;
            std::fs::write(dir.path().join("a.md"), format!("{source}typed\n")).unwrap();
        }
        Ok(format!("{source}added\n"))
    };
    vault.edit("a.md", edit).unwrap();
    assert_eq!(content(&vault, "a.md"), "start\ntyped\nadded\n");
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
}

/// Like Obsidian, which empties the file before it writes the text, and a long one in parts.
fn save_in_parts(note: PathBuf, text: String) -> std::thread::JoinHandle<()> {
    use std::io::Write;
    let mut file = std::fs::File::create(note).unwrap();
    std::thread::spawn(move || {
        let (start, end) = text.as_bytes().split_at(text.len() / 2);
        for part in [start, end] {
            std::thread::sleep(Duration::from_millis(90));
            file.write_all(part).unwrap();
        }
    })
}

#[test]
fn all_that_another_program_is_writing_is_kept_by_every_change() {
    let changes: [fn(&mut Vault); 4] = [
        |vault| drop(vault.append("a.md", "- new").unwrap()),
        |vault| {
            let exam = ("exam", json!("2030-01-01"));
            vault.update_frontmatter("a.md", &[exam]).unwrap();
        },
        |vault| {
            let key = vault.cards().unwrap()[0].card.key.clone();
            vault.grade(&key, Rating::Good, 0, None, "").unwrap();
        },
        |vault| drop(vault.rename("Cell.md", "Zelle.md").unwrap()),
    ];
    let text = format!("[[Cell]]\n{}", "- one >> two\n".repeat(300));
    for change in changes {
        let (dir, mut vault) = vault_with(&[("a.md", &*text), ("Cell.md", "")]);
        let note = dir.path().join("a.md");
        let editor = save_in_parts(note.clone(), format!("{text}typed\n"));
        change(&mut vault);
        editor.join().unwrap();
        let after = std::fs::read_to_string(note).unwrap();
        assert_eq!(after.matches("- one >> two").count(), 300);
        assert_eq!(after.matches("typed\n").count(), 1);
        assert_ne!(after, format!("{text}typed\n"));
    }
}

#[test]
fn all_that_another_program_is_writing_into_an_empty_note_from_fermate_is_kept() {
    let (dir, mut vault) = vault_with::<&str>(&[]);
    vault.write("a.md", "", Base::New).unwrap();
    std::thread::sleep(Duration::from_millis(20));
    let editor = save_in_parts(dir.path().join("a.md"), "half and half\n".to_owned());
    vault.append("a.md", "mine").unwrap();
    editor.join().unwrap();
    assert_eq!(content(&vault, "a.md"), "half and half\nmine\n");
}

#[test]
fn a_save_is_compared_with_all_of_the_note_that_another_program_is_writing() {
    let (dir, mut vault) = vault_with(&[("a.md", "old\n")]);
    let hash = vault.read("a.md").unwrap().hash;
    let editor = save_in_parts(dir.path().join("a.md"), "half and half\n".to_owned());
    let saved = vault.write("a.md", "mine\n", Base::Hash(&hash));
    editor.join().unwrap();
    let is_whole =
        matches!(&saved, Err(Error::Conflict { current, .. }) if current == "half and half\n");
    assert!(is_whole, "{saved:?}");
    assert_eq!(content(&vault, "a.md"), "half and half\n");
}

#[cfg(target_os = "linux")]
#[test]
fn what_another_program_writes_that_empties_the_note_at_the_last_moment_is_kept() {
    let (dir, mut vault) = vault_with(&[("a.md", "old\n")]);
    let note = dir.path().join("a.md");
    let mut editor = None;
    let save = move || {
        editor.get_or_insert_with(|| save_in_parts(note.clone(), "typed\n".to_owned()));
    };
    disk::with_rename(save, || vault.append("a.md", "mine").unwrap());
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(content(&vault, "a.md"), "typed\nmine\n");
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
}

#[cfg(target_os = "linux")]
#[test]
fn all_of_a_note_that_another_program_is_writing_is_copied_to_another_file_system() {
    let (dir, mut vault) = vault_with(&[("a.md", CARD)]);
    let text = format!("{CARD}typed\n");
    let editor = save_in_parts(dir.path().join("a.md"), text.clone());
    disk::RENAME_ERROR.set(libc::EXDEV);
    let renamed = vault.rename("a.md", "b.md");
    disk::RENAME_ERROR.set(0);
    renamed.unwrap();
    editor.join().unwrap();
    let copy = BTreeMap::from([(dir.path().join("b.md"), text.into_bytes())]);
    assert_eq!(snapshot(dir.path()), copy);
}

#[test]
fn the_cards_of_a_note_stay_while_another_program_writes_it() {
    let watched = Watched::new(vault_with(&[("a.md", CARD)]));
    let mut other = open(watched.dir.path());
    let text = format!("{CARD}- c >> d\n");
    let editor = save_in_parts(watched.dir.path().join("a.md"), text);
    let synced = std::thread::spawn(move || {
        other.sync().unwrap();
        other.cards().unwrap().len()
    });
    watched.wait_until(|vault| match vault.cards().unwrap().len() {
        0 => panic!("the cards are gone"),
        cards => cards == 2,
    });
    editor.join().unwrap();
    assert_eq!(synced.join().unwrap(), 2);
}

#[test]
fn a_vault_answers_while_a_change_waits_for_the_program_that_writes_its_note() {
    let watched = Watched::new(vault_with(&[("a.md", CARD)]));
    let editor = save_in_parts(watched.dir.path().join("a.md"), format!("{CARD}typed\n"));
    let vault = Arc::clone(&watched.vault);
    let change =
        std::thread::spawn(move || watch::change(&vault, |vault| vault.append("a.md", "mine")));
    let mut longest = Duration::ZERO;
    while !change.is_finished() {
        let start = Instant::now();
        assert_eq!(watched.vault().cards().unwrap().len(), 1);
        longest = longest.max(start.elapsed());
        std::thread::sleep(Duration::from_millis(1));
    }
    change.join().unwrap().unwrap();
    editor.join().unwrap();
    assert!(longest < Duration::from_millis(80), "{longest:?}");
    assert_eq!(
        content(&watched.vault(), "a.md"),
        format!("{CARD}typed\nmine\n")
    );
}

#[cfg(target_os = "linux")]
#[test]
fn own_writes_are_known_at_once_where_no_time_can_be_set() {
    let notes = [("a.md", "- a >> b\n"), ("b.md", "# b\n"), ("Cell.md", "")];
    let (_dir, mut vault) = vault_with(&notes);
    disk::TIME_ERROR.set(libc::EPERM);
    let key = vault.cards().unwrap()[0].card.key.clone();
    vault.grade(&key, Rating::Good, 0, None, "").unwrap();
    vault.append("b.md", "- c >> d [[Cell]]").unwrap();
    assert_eq!(vault.cards().unwrap().len(), 2);
    vault.rename("Cell.md", "Zelle.md").unwrap();
    assert_eq!(content(&vault, "b.md"), "# b\n- c >> d [[Zelle]]\n");
    let start = Instant::now();
    for _ in 0..10 {
        vault.append("b.md", "more").unwrap();
    }
    disk::TIME_ERROR.set(0);
    let time = start.elapsed();
    assert!(time < Duration::from_millis(1500), "{time:?}");
}

#[test]
fn no_version_is_older_than_the_one_that_it_replaces() {
    // The other device has written it just now, or with a clock that is ahead.
    for ahead in [0, 60] {
        let (dir, mut vault) = vault_with(&[("a.md", "old\n")]);
        let note = dir.path().join("a.md");
        std::fs::write(&note, "typed\n").unwrap();
        let time = || std::fs::metadata(&note).unwrap().modified().unwrap();
        if ahead > 0 {
            let file = std::fs::File::options().write(true).open(&note).unwrap();
            file.set_modified(time() + Duration::from_secs(ahead))
                .unwrap();
        }
        let before = time();
        vault.append("a.md", "mine").unwrap();
        assert!(time() > before, "{before:?} {:?}", time());
    }
}

#[test]
fn what_another_program_adds_to_a_note_all_the_time_is_shown() {
    use std::io::Write;
    let watched = Watched::new(vault_with(&[("a.md", CARD)]));
    let note = watched.dir.path().join("a.md");
    let start = Instant::now();
    let mut cards = Vec::new();
    while start.elapsed() < Duration::from_secs(3) {
        let i = cards.len();
        let mut file = std::fs::File::options().append(true).open(&note).unwrap();
        writeln!(file, "- c{i} >> d").unwrap();
        std::thread::sleep(Duration::from_millis(if i % 2 == 1 { 30 } else { 120 }));
        cards.push(watched.vault().cards().unwrap().len());
    }
    let third = cards.len() / 3;
    assert!(cards[2 * third + 1] > third / 2, "{cards:?}");
    assert!(cards.is_sorted(), "{cards:?}");
}

#[test]
fn a_note_is_renamed_while_others_that_link_to_it_arrive_one_after_the_other() {
    let names: Vec<String> = (0..40).map(|i| format!("{i}.md")).collect();
    let mut notes = vec![("Cell.md", "")];
    notes.extend(names.iter().map(|name| (name.as_str(), "[[Cell]]\n")));
    let (dir, vault) = vault_with(&notes);
    let vault = Mutex::new(vault);
    std::thread::scope(|scope| {
        let (sender, begun) = mpsc::channel();
        let (dir, names) = (&dir, &names);
        scope.spawn(move || {
            for name in names {
                std::fs::write(dir.path().join(name), "[[Cell]] newer\n").unwrap();
                let _ = sender.send(());
                std::thread::sleep(Duration::from_millis(50));
            }
        });
        begun.recv().unwrap();
        watch::change(&vault, |vault| vault.rename("Cell.md", "Zelle.md")).unwrap();
    });
    let vault = vault.into_inner().unwrap();
    for name in &names {
        assert_eq!(content(&vault, name), "[[Zelle]] newer\n");
    }
}

#[test]
fn a_rename_is_given_up_while_notes_that_link_to_it_never_stop_arriving() {
    let names: Vec<String> = (0..150).map(|i| format!("{i}.md")).collect();
    let mut notes = vec![("Cell.md", "")];
    notes.extend(names.iter().map(|name| (name.as_str(), "[[Cell]]\n")));
    let (dir, vault) = vault_with(&notes);
    let vault = Mutex::new(vault);
    std::thread::scope(|scope| {
        let (sender, begun) = mpsc::channel();
        let (dir, names) = (&dir, &names);
        scope.spawn(move || {
            for name in names {
                std::fs::write(dir.path().join(name), "[[Cell]] newer\n").unwrap();
                let _ = sender.send(());
                std::thread::sleep(Duration::from_millis(100));
            }
        });
        begun.recv().unwrap();
        let start = Instant::now();
        let renamed = watch::change(&vault, |vault| vault.rename("Cell.md", "Zelle.md"));
        assert!(matches!(renamed, Err(Error::Conflict { .. })));
        assert!(start.elapsed() < Duration::from_secs(12));
    });
    let vault = vault.into_inner().unwrap();
    for name in &names {
        assert_eq!(content(&vault, name), "[[Cell]] newer\n");
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_vault_answers_soon_if_notes_begin_to_arrive_once_a_rename_has_changed_the_first_link() {
    let names: Vec<String> = (100..500).map(|i| format!("{i}.md")).collect();
    let mut notes = vec![("Cell.md", "")];
    notes.extend(names.iter().map(|name| (name.as_str(), "[[Cell]]\n")));
    let (dir, vault) = vault_with(&notes);
    let vault = Mutex::new(vault);
    std::thread::scope(|scope| {
        let (sender, begun) = mpsc::channel();
        let (dir, names, vault) = (&dir, &names, &vault);
        scope.spawn(move || {
            begun.recv().unwrap();
            for (i, name) in names.iter().enumerate().skip(1) {
                std::fs::write(dir.path().join(name), "[[Cell]] newer\n").unwrap();
                if i > 150 {
                    std::thread::sleep(Duration::from_millis(40));
                }
            }
        });
        let rename = scope.spawn(move || {
            let mut is_first = true;
            let first = move || {
                if std::mem::take(&mut is_first) {
                    sender.send(()).unwrap();
                    std::thread::sleep(Duration::from_millis(40));
                }
            };
            let run = || watch::change(vault, |vault| vault.rename("Cell.md", "Zelle.md"));
            disk::with_rename(first, run)
        });
        let mut silent = Duration::ZERO;
        while !rename.is_finished() {
            let start = Instant::now();
            drop(vault.lock().unwrap());
            silent = silent.max(start.elapsed());
            std::thread::sleep(Duration::from_millis(5));
        }
        let renamed = rename.join().unwrap();
        assert!(matches!(renamed, Err(Error::Conflict { .. })));
        assert!(silent < Duration::from_secs(4), "{silent:?}");
    });
    let vault = vault.into_inner().unwrap();
    assert_eq!(content(&vault, &names[0]), "[[Cell]]\n");
    for name in &names[1..] {
        assert_eq!(content(&vault, name), "[[Cell]] newer\n");
    }
}

/// SMB under Linux does this while another program has the file open.
#[cfg(target_os = "linux")]
#[test]
fn a_note_whose_second_name_cannot_be_opened_is_changed_unless_another_program_goes_on_writing() {
    use std::io::Write;
    for writes in [false, true] {
        let (dir, mut vault) = vault_with(&[("a.md", "old\n")]);
        let note = std::fs::File::options()
            .append(true)
            .open(dir.path().join("a.md"));
        let mut note = Some(note.unwrap());
        let save = move || {
            let Some(mut note) = note.take_if(|_| writes) else {
                return;
            };
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(60));
                note.write_all(b"typed\n").unwrap();
            });
        };
        disk::OPEN_ERROR.set(libc::EINVAL);
        let changed = disk::with_rename(save, || vault.append("a.md", "mine"));
        disk::OPEN_ERROR.set(0);
        assert_eq!(changed.is_err(), writes);
        let added = if writes { "typed" } else { "mine" };
        assert_eq!(content(&vault, "a.md"), format!("old\n{added}\n"));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_note_that_another_program_never_stops_changing_is_given_up_and_left_to_that_one() {
    let notes = [
        ("Cell.md", ""),
        ("a.md", "[[Cell]]\n"),
        ("b.md", "[[Cell]]\n"),
    ];
    let (dir, mut vault) = vault_with(&notes);
    let [a, b] = ["a.md", "b.md"].map(|note| dir.path().join(note));
    let start = Instant::now();
    let save = move || {
        // The test has an end also if the vault does not give up.
        if start.elapsed() < Duration::from_secs(10) {
            std::fs::write(&b, format!("[[Cell]] {:?}\n", start.elapsed())).unwrap();
        }
        if std::fs::read_to_string(&a).unwrap() == "[[Zelle]]\n" {
            std::fs::write(&a, "[[Zelle]]\ntyped\n").unwrap();
        }
    };
    let given_up = disk::with_flush(save, || {
        [
            vault.append("b.md", "mine").map(drop),
            vault.rename("Cell.md", "Zelle.md").map(drop),
        ]
    });
    for change in given_up {
        let is_conflict = matches!(&change, Err(Error::Conflict { path, .. }) if path == "b.md");
        assert!(is_conflict, "{change:?}");
    }
    let theirs = content(&vault, "b.md");
    let is_theirs = theirs.starts_with("[[Cell]] ") && !theirs.contains("mine");
    assert!(is_theirs, "{theirs}");
    assert_eq!(content(&vault, "a.md"), "[[Cell]]\ntyped\n");
    let left: Vec<PathBuf> = snapshot(dir.path()).into_keys().collect();
    assert_eq!(left, notes.map(|(note, _)| dir.path().join(note)));
}

#[cfg(target_os = "linux")]
#[test]
fn a_file_that_another_program_adds_under_the_name_of_one_that_is_written_is_kept() {
    // Some file systems have no hard links.
    for error in [0, libc::EPERM] {
        let (dir, mut vault) = vault_with(&[("Attachments/a.png", ""), ("Bio/a.md", "")]);
        let takes = |path: &str| {
            let path = dir.path().join(path);
            move || {
                if !path.exists() {
                    std::fs::write(&path, "theirs").unwrap();
                }
            }
        };
        let plan = ImportPlan {
            files: vec![PlannedFile {
                path: "Bio/Cell.md".to_owned(),
                content: b"mine".to_vec(),
            }],
            ..ImportPlan::default()
        };
        disk::LINK_ERROR.set(error);
        let attached = disk::with_flush(takes("Attachments/cell.png"), || {
            save_attachment(&mut vault, "cell.png", b"mine")
        });
        let applied = disk::with_flush(takes("Bio/Cell.md"), || apply_plan(&mut vault, &plan));
        disk::LINK_ERROR.set(0);
        let step = &applied.unwrap().steps[0];
        let new = [attached.unwrap(), step.target.clone()];
        assert_eq!(new, ["Attachments/cell 2.png", "Bio/Cell (imported).md"]);
        assert_eq!(step.action, Action::Rename);
        let files = snapshot(dir.path());
        assert_eq!(files.len(), 6);
        for (path, text) in [
            ("Attachments/cell.png", "theirs"),
            ("Bio/Cell.md", "theirs"),
            (new[0].as_str(), "mine"),
            (new[1].as_str(), "mine"),
        ] {
            assert_eq!(files[&dir.path().join(path)], text.as_bytes(), "{path}");
        }
    }
}

#[cfg(target_os = "linux")]
#[test]
fn what_another_program_saves_while_a_file_goes_to_another_file_system_is_copied() {
    let (dir, mut vault) = vault_with(&[("Cell.md", CARD)]);
    let [old, new] = ["Cell.md", "Zelle.md"].map(|note| dir.path().join(note));
    disk::RENAME_ERROR.set(libc::EXDEV);
    let (note, mut saves) = (old.clone(), 0);
    let save = move || {
        if saves < 5 {
            saves += 1;
            std::fs::write(&note, saves.to_string()).unwrap();
        }
    };
    let moved = disk::with_flush(save, || vault.rename("Cell.md", "Zelle.md").map(drop));
    let after = snapshot(dir.path());

    let (note, start) = (new.clone(), Instant::now());
    let never_stop = move || {
        if start.elapsed() < Duration::from_secs(10) {
            std::fs::write(&note, format!("{:?}", start.elapsed())).unwrap();
        }
    };
    let given_up = disk::with_flush(never_stop, || vault.rename("Zelle.md", "Cell.md"));
    disk::RENAME_ERROR.set(0);
    moved.unwrap();
    assert_eq!(after, BTreeMap::from([(new.clone(), b"5".to_vec())]));
    let is_conflict = matches!(given_up, Err(Error::Conflict { .. }));
    assert!(is_conflict, "{given_up:?}");
    assert!(new.exists() && !old.exists());
}

#[test]
fn a_block_is_changed_while_other_programs_move_it() {
    const NAME: &str = "a_block_is_changed_while_other_programs_move_it";
    if let Some(dir) = std::env::var_os("FERMATE_TEST_VAULT") {
        let mut vault = open(Path::new(&dir));
        for _ in 0..50 {
            vault.rename("a.md", "b.md").unwrap();
            vault.rename("b.md", "a.md").unwrap();
        }
        return;
    }
    let (dir, mut vault) = vault_with(&[("a.md", "- one ^b-1\n"), ("c.md", "- two ^b-2\n")]);
    let mut mover = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", NAME])
        .env("FERMATE_TEST_VAULT", dir.path())
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let mut updates = 0;
    let end = loop {
        updates += 1;
        let updated = vault.update_block("b-1", &format!("new {updates}"));
        if let Some(end) = mover.try_wait().unwrap() {
            updated.unwrap();
            break end;
        }
        if updated.is_err() {
            mover.wait().unwrap();
        }
        updated.unwrap();
        std::thread::sleep(Duration::from_millis(1));
    };
    assert!(end.success());
    assert_eq!(content(&vault, "a.md"), format!("- new {updates} ^b-1\n"));

    std::fs::write(dir.path().join("c.md"), "").unwrap();
    std::fs::write(dir.path().join("d.md"), "- two ^b-2\n").unwrap();
    assert_eq!(vault.update_block("b-2", "new").unwrap().path, "d.md");
    assert_eq!(content(&vault, "d.md"), "- new ^b-2\n");
    let unknown = vault.update_block("b-3", "new");
    assert!(matches!(unknown, Err(Error::NotFound(_))), "{unknown:?}");
}

#[test]
fn links_tags_and_mentions_are_listed_while_another_program_deletes_notes() {
    const NOTE: &str = "[[Cell]] #bio\n\nThe cell.\n";
    let (dir, vault) = vault_with(&[
        ("Cell.md", CARD),
        ("a.md", NOTE),
        ("b.md", NOTE),
        ("c.md", "a cell\n"),
        ("d.md", "a cell\n"),
    ]);
    for path in ["a.md", "c.md"] {
        std::fs::remove_file(dir.path().join(path)).unwrap();
    }
    let paths =
        |lines: Vec<NoteLine>| -> Vec<String> { lines.into_iter().map(|line| line.path).collect() };
    assert_eq!(paths(vault.backlinks("Cell.md").unwrap()), ["b.md"]);
    assert_eq!(paths(tagged(&vault, "bio").unwrap().lines), ["b.md"]);
    assert_eq!(paths(unlinked(&vault, "Cell.md").unwrap()), ["d.md"]);
}

#[test]
fn a_vault_keeps_working_when_the_folder_of_its_index_is_deleted() {
    let (dir, mut vault) = vault_with(&[("a.md", CARD), ("b.md", "- a >> b\n")]);
    let index = dir.path().join(".fermate");
    std::fs::remove_dir_all(&index).unwrap();
    vault.append("a.md", "- new >> card").unwrap();
    std::fs::remove_dir_all(&index).unwrap();
    vault.grade(KEY, Rating::Good, 0, None, "").unwrap();
    for vault in [&vault, &open(dir.path())] {
        assert_eq!(vault.cards().unwrap().len(), 3);
        assert_eq!(history(vault, KEY).len(), 1);
    }
    std::fs::remove_dir_all(dir.path()).unwrap();
    assert!(vault.append("a.md", "x").is_err());
    assert!(!dir.path().exists());
}

#[test]
fn a_card_comes_from_the_note_and_not_from_a_copy_that_a_sync_or_the_user_made() {
    const OLD: &str = "- Nucleus >> old ^g-aaaaaa\n";
    let (_dir, mut vault) = vault_with(&[
        ("Bio/Cell.md", CARD),
        ("Bio 2/Cell.md", OLD),
        ("Bio copy/Cell.md", OLD),
        ("Bio/Cell 2.md", OLD),
        ("Bio/Cell (conflicted copy 2026-12-01).md", OLD),
        ("Bio/Cell-PC.md", OLD),
        ("Bio/Cell.sync-conflict-20261201-101010-ABCDEFG.md", OLD),
    ]);
    assert_eq!(card_paths(&vault), ["Bio/Cell.md"]);
    let updated = vault.update_block("g-aaaaaa", "Nucleus >> RNA").unwrap();
    assert_eq!(updated.path, "Bio/Cell.md");
}

#[test]
fn what_a_killed_program_left_behind_is_deleted_but_not_what_another_one_is_writing() {
    const LEFT: &str = "Bio/.0123456789abcdef.tmp";
    const WRITTEN: &str = "Bio/.fedcba9876543210.tmp";
    const FOREIGN: &str = "Bio/.backup.tmp";
    let (dir, _vault) = vault_with(&[(LEFT, "half"), (WRITTEN, "half"), (FOREIGN, "mine")]);
    for path in [LEFT, FOREIGN] {
        let file = std::fs::File::options()
            .write(true)
            .open(dir.path().join(path));
        file.unwrap().set_modified(std::time::UNIX_EPOCH).unwrap();
    }
    open(dir.path());
    let left = snapshot(dir.path()).into_keys();
    let left: Vec<PathBuf> = left.collect();
    assert_eq!(left, [FOREIGN, WRITTEN].map(|path| dir.path().join(path)));
}

#[test]
fn a_folder_that_does_not_exist_is_not_made_a_vault() {
    let dir = tempfile::tempdir().unwrap();
    let opened = Vault::open(dir.path().join("Volt"), TimeZone::UTC);
    assert!(matches!(opened, Err(Error::File(..))));
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn a_change_is_noticed_by_the_time_or_the_size_of_the_file() {
    let (dir, mut vault) = vault_with(&[("a.md", "- a >> b\n")]);
    let path = dir.path().join("a.md");
    let before = std::fs::metadata(&path).unwrap().modified().unwrap();
    // The same size later, and then another one at the same time.
    for note in ["- a >> c\n", "- a >> long\n"] {
        std::fs::write(&path, note).unwrap();
        let file = std::fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(before + Duration::from_secs(1)).unwrap();
        vault.sync().unwrap();
        let back = &vault.cards().unwrap()[0].card.back;
        assert_eq!(note, format!("- a >> {back}\n"));
    }
}

#[test]
fn an_old_index_is_updated_in_place_as_another_program_may_have_it_open() {
    let (dir, _) = vault_with(&[("vault/Bio.md", CARD)]);
    let root = dir.path().join("vault");
    std::fs::create_dir(root.join(".fermate")).unwrap();
    let other = Connection::open(root.join(".fermate/index.db")).unwrap();
    let old = "PRAGMA journal_mode = WAL; CREATE TABLE cards (old TEXT); PRAGMA user_version = 8";
    other.execute_batch(old).unwrap();
    open(&root);
    let key = other.query_row("SELECT key FROM cards", [], |row| row.get::<_, String>(0));
    assert_eq!(key.unwrap(), KEY);
}

#[test]
fn many_changed_notes_are_read_about_as_fast_as_new_ones() {
    let note = "- a\n".repeat(20);
    let paths: Vec<String> = (0..5000).map(|i| format!("{i}.md")).collect();
    let (dir, mut vault) = vault_with::<&str>(&[]);
    let mut read = |note: &str| {
        for path in &paths {
            std::fs::write(dir.path().join(path), note).unwrap();
        }
        let start = Instant::now();
        vault.sync().unwrap();
        start.elapsed()
    };
    let new = read(&note);
    let changed = read(&(note.clone() + "- b\n"));
    assert!(changed < new * 4, "{new:?}, then {changed:?}");
}

#[cfg(unix)]
#[test]
fn links_of_the_file_system_are_not_followed() {
    let (dir, mut vault) = vault_with(&[("Bio/Cell.md", CARD)]);
    std::os::unix::fs::symlink("Cell.md", dir.path().join("Bio/Link.md")).unwrap();
    std::os::unix::fs::symlink(".", dir.path().join("Bio/Loop")).unwrap();
    vault.sync().unwrap();
    assert_eq!(paths(&vault), ["Bio/Cell.md"]);
}

/// Unlike a new link, a rename of the file system would replace a note that has taken the new name.
#[cfg(target_os = "linux")]
#[test]
fn a_note_that_takes_the_new_name_while_the_links_change_is_kept() {
    let notes = [
        ("a.md", "[[Cell]]\n"),
        ("b.md", "[[Cell]]\n"),
        ("Cell.md", CARD),
    ];
    let (dir, mut vault) = vault_with(&notes);
    let mut expected = snapshot(dir.path());
    let theirs = dir.path().join("Zelle.md");
    let (first, new) = (dir.path().join("a.md"), theirs.clone());
    let take = move || {
        if std::fs::read(&first).unwrap() == b"[[Zelle]]\n" && !new.exists() {
            std::fs::write(&new, "theirs\n").unwrap();
        }
    };
    let renamed = disk::with_flush(take, || vault.rename("Cell.md", "Zelle.md"));
    assert!(matches!(renamed, Err(Error::InvalidPath(_))), "{renamed:?}");
    expected.insert(theirs, b"theirs\n".to_vec());
    assert_eq!(snapshot(dir.path()), expected);
}

#[cfg(unix)]
#[test]
fn a_conflict_copy_that_may_not_be_read_stops_opening_and_grading() {
    use std::os::unix::fs::PermissionsExt;
    let review = review_line("a", "2026-10-01T08:00:00Z");
    let (dir, mut vault) = vault_with(&[("Bio.md", CARD), (LOG, &review)]);
    let copy = dir.path().join(".fermate/reviews (conflicted copy).jsonl");
    std::fs::write(&copy, review_line("b", "2026-10-02T08:00:00Z")).unwrap();
    std::fs::set_permissions(&copy, std::fs::Permissions::from_mode(0)).unwrap();
    let graded = vault.grade(KEY, Rating::Good, 0, None, "").map(drop);
    let opened = Vault::open(dir.path(), TimeZone::UTC).map(drop);
    for result in [graded, opened] {
        assert!(
            matches!(&result, Err(Error::File(path, _)) if *path == copy),
            "{result:?}"
        );
    }
    let log = std::fs::read_to_string(dir.path().join(LOG)).unwrap();
    assert_eq!(log, review);
}

#[cfg(unix)]
#[test]
fn changes_are_noticed_in_a_vault_that_is_opened_through_a_link() {
    let (dir, _) = vault_with(&[("vault/Bio/Cell.md", "")]);
    let [link, folder] = ["link", "vault"].map(|name| dir.path().join(name));
    std::fs::create_dir(folder.join(".fermate")).unwrap();
    std::os::unix::fs::symlink(&folder, &link).unwrap();
    let (vault, _watcher) = watch::open(link, TimeZone::UTC, |_| {}).unwrap();
    let review = review_line("a", "2026-10-01T08:00:00Z");
    std::fs::write(folder.join(LOG), review).unwrap();
    std::fs::write(folder.join("Bio/Cell.md"), CARD).unwrap();
    let start = Instant::now();
    let is_noticed = |vault: &Vault| card_paths(vault).len() + history(vault, KEY).len() == 2;
    while !is_noticed(&vault.lock().unwrap()) {
        assert!(start.elapsed() < Duration::from_secs(5));
        std::thread::sleep(Duration::from_millis(10));
    }
}
