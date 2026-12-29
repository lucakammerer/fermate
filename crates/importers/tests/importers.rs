mod exports;

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use exports::{Export, edit_headers, export, fixtures, write_folder, zipped, zipped_with};
use fermate_core::plan::{Action, ImportPlan, PlannedFile, apply_plan, resolve_plan};
use fermate_core::vault::Vault;
use fermate_importers::{Kind, import};
use jiff::tz::TimeZone;
use serde_json::{Value, json};
use tempfile::TempDir;
use zip::CompressionMethod;

fn plan_of_fixture(kind: Kind) -> BTreeMap<String, String> {
    let dir = TempDir::new().unwrap();
    let fixture = fixtures().into_iter().find(|(of, _)| *of == kind);
    write_folder(dir.path(), &fixture.unwrap().1);
    contents(import(kind, dir.path(), None).unwrap())
}

fn contents(plan: ImportPlan) -> BTreeMap<String, String> {
    let files = plan.files.into_iter();
    files
        .map(|file| (file.path, String::from_utf8(file.content).unwrap()))
        .collect()
}

fn write_zip(dir: &TempDir, zip: &[u8]) -> PathBuf {
    let path = dir.path().join("Export.zip");
    fs::write(&path, zip).unwrap();
    path
}

fn paths(plan: &ImportPlan) -> Vec<&str> {
    plan.files.iter().map(|file| file.path.as_str()).collect()
}

fn open(dir: &Path) -> Vault {
    Vault::open(dir, TimeZone::UTC).unwrap()
}

#[test]
fn remnote_text_becomes_an_outline_of_cards() {
    let plan = plan_of_fixture(Kind::RemNote);
    assert_eq!(
        plan["RemNote/Bio.md"],
        "- Mitose >> Zellteilung\n- Meiose >>>\n  - Reduktionsteilung\n  - Keimzellen\n- Hund <> dog\n"
    );
}

#[test]
fn code_after_a_lone_carriage_return_and_private_letters_stay() {
    let source = TempDir::new().unwrap();
    let note = "see ` x\r~~~\nWORDS\n~~~ ` more \u{e001}5\u{e002} `\u{e001}0\u{e002}`\n";
    write_folder(source.path(), &export([("P.md", note)]));
    let plan = contents(import(Kind::RemNote, source.path(), None).unwrap());
    assert_eq!(plan["RemNote/P.md"], note);
}

#[test]
fn logseq_properties_references_cards_and_names_are_converted() {
    let plan = plan_of_fixture(Kind::Logseq);
    let paths: Vec<&String> = plan.keys().collect();
    assert_eq!(
        paths,
        ["Logseq/Biology/Cells.md", "Logseq/Journal/2024-03-01.md"]
    );
    assert_eq!(
        plan["Logseq/Biology/Cells.md"],
        "---\ntitle: \"Cells\"\ntags: [\"bio\", \"exam\"]\n---\n\n- Mitochondria >>> ^lq-444455556666\n  - powerhouse of the cell\n- [ ] read chapter 2\n- The {{nucleus}} holds DNA\n"
    );
    assert_eq!(
        plan["Logseq/Journal/2024-03-01.md"],
        "- See [[Biology/Cells#^lq-444455556666]]\n"
    );
}

#[test]
fn notion_ids_links_properties_and_databases_are_converted() {
    let plan = plan_of_fixture(Kind::Notion);
    let paths: Vec<&String> = plan.keys().collect();
    assert_eq!(
        paths,
        [
            "Notion/Course.md",
            "Notion/Course/Week 1.md",
            "Notion/Course/diagram.png",
            "Notion/Tasks.md"
        ]
    );
    assert_eq!(
        plan["Notion/Course.md"],
        "---\nstatus: \"Active\"\nteacher: \"Dr. Who\"\n---\n# Course\n\nSee [[Week 1]] and ![[diagram.png]]."
    );
    assert!(plan["Notion/Course/Week 1.md"].contains("Back to [[Course]]"));
    assert!(plan["Notion/Tasks.md"].contains("| Read, then summarize | Yes |"));
}

#[test]
fn markdown_is_copied_byte_for_byte_and_overwrites_nothing() {
    let (source, dir) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let [.., (_, markdown)] = fixtures();
    write_folder(source.path(), &markdown);
    write_folder(dir.path(), &export([("Imported/a.md", "mine\n")]));
    let read = |path: &str| fs::read_to_string(dir.path().join(path)).unwrap();
    let mut vault = open(dir.path());
    let plan = import(Kind::Markdown, source.path(), None).unwrap();

    let steps = resolve_plan(&vault, &plan).unwrap();
    let steps: Vec<_> = steps
        .iter()
        .map(|step| (step.target.as_str(), step.action))
        .collect();
    assert_eq!(
        steps,
        [
            ("Imported/a (imported).md", Action::Rename),
            ("Imported/img/p.png", Action::Write)
        ]
    );
    assert!(!dir.path().join("Imported/img").exists());

    apply_plan(&mut vault, &plan).unwrap();
    assert_eq!(read("Imported/a.md"), "mine\n");
    assert_eq!(read("Imported/a (imported).md"), "# A\r\n\r\n- x >> y\r\n");
    let again = apply_plan(&mut vault, &plan).unwrap();
    assert!(again.steps.iter().all(|step| step.action == Action::Skip));
}

#[test]
fn nothing_is_written_outside_of_the_vault() {
    let dir = TempDir::new().unwrap();
    let vault = dir.path().join("a/b/vault");
    fs::create_dir_all(&vault).unwrap();
    let names = [
        "ok.md",
        "../../up.md",
        "x/../../../up.md",
        "/up.md",
        "x\\..\\..\\..\\up.md",
    ];
    let source = write_zip(&dir, &zipped(&export(names.map(|name| (name, "text")))));
    let plan = import(Kind::Markdown, &source, None).unwrap();
    assert_eq!(paths(&plan), ["Imported/ok.md", "Imported/up.md"]);
    for name in ["../../up.md", "x/../../../up.md"] {
        let warning = format!("Skipped {name}, which leads out of the export");
        assert!(plan.warnings.contains(&warning), "{:?}", plan.warnings);
    }
    apply_plan(&mut open(&vault), &plan).unwrap();

    // Logseq escapes the slashes in the name of a page.
    let page = export([("a.md", "text"), ("pages/x%2F..%2F..%2F..%2Fup.md", "text")]);
    let source = write_zip(&dir, &zipped(&page));
    let plan = import(Kind::Logseq, &source, None).unwrap();
    assert_eq!(paths(&plan), ["Logseq/a.md", "Logseq/x/-/-/-/up.md"]);
    apply_plan(&mut open(&vault), &plan).unwrap();
    let outside: Vec<_> = fs::read_dir(dir.path().join("a/b")).unwrap().collect();
    assert_eq!(outside.len(), 1);
    assert!(!dir.path().join("a/up.md").exists());
}

#[cfg(unix)]
#[test]
fn links_in_a_folder_are_left_out() {
    let (source, other) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    write_folder(other.path(), &export([("private.md", "text")]));
    write_folder(source.path(), &export([("a.md", "text")]));
    let link = |to: &Path, name| {
        std::os::unix::fs::symlink(to, source.path().join(name)).unwrap();
    };
    link(&other.path().join("private.md"), "file.md");
    link(other.path(), "folder");
    link(source.path(), "loop");
    let plan = import(Kind::Markdown, source.path(), None).unwrap();
    assert_eq!(paths(&plan), ["Imported/a.md"]);
    let skipped =
        ["file.md", "folder", "loop"].map(|n| format!("Skipped {n}, a link to another place"));
    assert_eq!(plan.warnings, skipped);
}

/// Other systems have no such names.
#[cfg(target_os = "linux")]
#[test]
fn names_that_are_not_unicode_matter_only_for_what_is_read() {
    use std::ffi::OsStr;
    use std::os::unix::{ffi::OsStrExt, fs::symlink};

    let source = TempDir::new().unwrap();
    let path = |name: &[u8]| source.path().join(OsStr::from_bytes(name));
    fs::write(path(b"a.md"), "text").unwrap();
    fs::write(path(b"._Gr\xfc.md"), "text").unwrap();
    fs::create_dir(path(b".Gr\xfc")).unwrap();
    symlink(path(b"a.md"), path(b"Gr\xfc.md")).unwrap();
    let plan = import(Kind::Markdown, source.path(), None).unwrap();
    assert_eq!(paths(&plan), ["Imported/a.md"]);

    fs::write(path(b"M\xfcll.md"), "text").unwrap();
    let error = import(Kind::Markdown, source.path(), None).unwrap_err();
    let error = error.to_string();
    assert!(
        error.ends_with("M\u{fffd}ll.md: the name is not Unicode"),
        "{error}"
    );
}

#[cfg(unix)]
#[test]
fn a_device_is_not_read() {
    let error = import(Kind::Markdown, Path::new("/dev/null"), None).unwrap_err();
    assert!(error.to_string().starts_with("/dev/null: "), "{error}");
}

#[test]
fn zip_files_that_unpack_to_more_than_they_say_or_too_much_are_refused() {
    let dir = TempDir::new().unwrap();
    let bomb = vec![0; 1 << 20];
    let files: Export = vec![("a.md".to_owned(), bomb.clone()), ("b.md".to_owned(), bomb)];
    let error_for_size = |size: u32| {
        let mut zip = zipped(&files);
        edit_headers(&mut zip, |header| {
            header[24..28].copy_from_slice(&size.to_le_bytes());
        });
        let path = write_zip(&dir, &zip);
        let error = import(Kind::Markdown, &path, None).unwrap_err().to_string();
        error.replace(path.to_str().unwrap(), "Export.zip")
    };
    assert_eq!(
        error_for_size(3 << 29),
        "Export.zip cannot be read: it unpacks to more than 2 GB. Unpack it and import the folder."
    );
    assert_eq!(
        error_for_size(1000),
        "Export.zip cannot be read: a.md: i/o error: File is larger than its declared uncompressed size"
    );
}

#[test]
fn a_file_with_a_wrong_checksum_is_named() {
    let dir = TempDir::new().unwrap();
    for method in [CompressionMethod::Stored, CompressionMethod::Deflated] {
        let files = export([("a.md", "text"), ("b.md", "damaged")]);
        let mut zip = zipped_with(method, &files);
        edit_headers(&mut zip, |header| {
            if usize::from(header[24]) == "damaged".len() {
                header[16] ^= 1;
            }
        });
        let path = write_zip(&dir, &zip);
        let error = import(Kind::Markdown, &path, None).unwrap_err().to_string();
        let start = format!("{} cannot be read: b.md: ", path.display());
        assert!(error.starts_with(&start), "{method}: {error}");
    }
}

#[test]
fn damaged_zip_files_give_an_error_that_names_them() {
    let dir = TempDir::new().unwrap();
    let text = "- a >> b\n".repeat(50);
    let intact = zipped(&export([
        ("a.md", &text),
        ("b/ä.md", "text"),
        ("c.png", ""),
    ]));
    let mut rng = fastrand::Rng::with_seed(0);
    let mut errors = 0;
    for i in 0..intact.len() + 3_000 {
        let mut zip = intact.clone();
        if i < intact.len() {
            zip.truncate(i);
        } else {
            for _ in 0..rng.usize(1..4) {
                let at = rng.usize(..zip.len());
                zip[at] = rng.u8(..);
            }
        }
        let path = write_zip(&dir, &zip);
        match import(Kind::Notion, &path, None) {
            Ok(_) => assert!(i >= intact.len(), "cut off after {i} bytes"),
            Err(error) => {
                errors += 1;
                let start = format!("{} cannot be read: ", path.display());
                assert!(error.to_string().starts_with(&start), "{error}");
            }
        }
    }
    assert!(errors > intact.len() + 1_000, "{errors}");
}

#[test]
fn names_that_are_not_unicode_are_read_as_well_as_possible() {
    let dir = TempDir::new().unwrap();
    let mut zip = zipped(&export([("aä.md", "text"), ("bä.md", "text")]));
    for at in 0..zip.len() - 1 {
        // The first byte of the letter.
        if zip[at..].starts_with("ä.".as_bytes()) {
            zip[at] = b'-';
        }
    }
    let plan = import(Kind::Markdown, &write_zip(&dir, &zip), None).unwrap();
    assert_eq!(
        paths(&plan),
        ["Imported/a-\u{fffd}.md", "Imported/b-\u{fffd}.md"]
    );
}

#[test]
fn rems_that_contain_each_other_are_written_once() {
    let rem = |id: &str, key: Value, children: Value| json!({ "_id": id, "key": key, "children": children });
    let reference = |id: &str| json!({ "i": "q", "_id": id });
    let fine = rem("fine", json!(["Fine"]), json!(["leaf"]));
    let leaf = json!({ "_id": "leaf", "key": ["leaf"], "parent": "fine" });
    let plan_of = |rems: Vec<Value>| {
        let source = TempDir::new().unwrap();
        let docs: Vec<Value> = [fine.clone(), leaf.clone()]
            .into_iter()
            .chain(rems)
            .collect();
        let json = json!({ "docs": docs }).to_string();
        write_folder(source.path(), &export([("rem.json", &json)]));
        import(Kind::RemNote, source.path(), None).unwrap()
    };
    // Each level doubles the text of an outline that follows all children.
    let doubled = (0..64).map(|i| json!({ "_id": i.to_string(), "key": ["A"], "children": [(i + 1).to_string(), (i + 1).to_string()], "parent": if i == 0 { "" } else { "0" } }));
    let cases = [
        (vec![rem("a", json!(["A"]), json!(["a"]))], 2),
        (
            vec![
                rem("a", json!(["A", reference("b")]), json!(["b"])),
                json!({ "_id": "b", "key": [reference("a")], "children": ["b"], "parent": "a" }),
            ],
            2,
        ),
        (doubled.collect(), 64),
        // A depth that would end the program if it was followed on the stack.
        (
            (0..5_000).map(|i| json!({ "_id": i.to_string(), "key": ["A"], "children": [(i + 1).to_string()], "parent": if i == 0 { "" } else { "0" } })).collect(),
            5_000,
        ),
    ];
    for (i, (case, lines)) in cases.into_iter().enumerate() {
        let plan = plan_of(case);
        assert_eq!(plan.warnings, Vec::<String>::new(), "case {i}");
        let text = |file: &PlannedFile| String::from_utf8(file.content.clone()).unwrap();
        let written: String = plan.files.iter().map(text).collect();
        assert!(written.contains("# Fine\n\n- leaf\n"), "case {i}");
        let count = written
            .lines()
            .filter(|line| line.starts_with("# A") || line.trim_start().starts_with("- "))
            .count();
        assert!(count >= lines, "case {i}: {count} lines");
        assert!(count <= lines + 64, "case {i}: {count} lines");
    }

    // A name that would have 60 to the power of 5 parts.
    let mut many = vec![reference("a"); 60];
    many.push(json!("x"));
    let plan = plan_of(vec![
        rem("a", many.into(), json!(["b"])),
        json!({ "_id": "b", "key": ["y"], "parent": "a" }),
    ]);
    assert_eq!(plan.warnings, Vec::<String>::new());
    assert!(plan.files.iter().all(|file| file.content.len() < 100_000));
}
