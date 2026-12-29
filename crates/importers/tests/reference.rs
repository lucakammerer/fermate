//! Compares this crate with `packages/importers`, which is the reference.

mod exports;

use std::fs;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::process::{Command, Stdio};

use exports::{BLOCK, Export, edit_headers, fixtures, write_folder, zipped};
use fermate_core::plan::ImportPlan;
use fermate_importers::{Kind, import};
use serde_json::{Value, json};
use tempfile::TempDir;

const KINDS: [(&str, Kind); 4] = [
    ("remnote", Kind::RemNote),
    ("logseq", Kind::Logseq),
    ("notion", Kind::Notion),
    ("markdown", Kind::Markdown),
];

/// Takes `(importer, source, folder in the vault, plan from Rust)` and returns the first ten that
/// the reference plans differently.
fn differences(imports: impl IntoIterator<Item = Value>) -> Vec<Value> {
    let mut node = Command::new("node")
        .args(["--import", "tsx", "crates/importers/tests/reference.ts"])
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("node is installed");
    let mut stdin = BufWriter::new(node.stdin.take().unwrap());
    for import in imports {
        writeln!(stdin, "{import}").expect("reference.ts reads all imports");
    }
    drop(stdin.into_inner().expect("reference.ts reads all imports"));
    let output = node.wait_with_output().unwrap();
    assert!(output.status.success(), "reference.ts failed");
    serde_json::from_slice(&output.stdout).unwrap()
}

/// Every byte of a file as one character.
fn plan_json(plan: &ImportPlan) -> Value {
    let files = plan.files.iter().map(|file| {
        let content: String = file.content.iter().copied().map(char::from).collect();
        json!([file.path, content])
    });
    json!({ "files": files.collect::<Vec<_>>(), "warnings": plan.warnings })
}

fn imported((name, kind): (&str, Kind), source: &Path, into: Option<&str>) -> Value {
    let plan = import(kind, source, into).unwrap();
    json!([name, source, into, plan_json(&plan)])
}

#[test]
fn a_deliberate_difference_is_caught() {
    let dir = TempDir::new().unwrap();
    let [_, (_, logseq), ..] = fixtures();
    write_folder(dir.path(), &logseq);
    let mut import = imported(KINDS[1], dir.path(), None);
    import[3]["files"][1][1] = json!("- See ");
    assert_eq!(differences([import]).len(), 1);
}

type Rng = fastrand::Rng;

fn pick<'a>(rng: &mut Rng, from: &[&'a str]) -> &'a str {
    rng.choice(from).unwrap()
}

const ID: &str = "0123456789abcdef0123456789abcdef";

fn generated_path(rng: &mut Rng, is_zip: bool) -> String {
    const FOLDERS: &[&str] = &[
        "",
        "",
        "pages/",
        "pages/",
        "journals/",
        "Journals/",
        "assets/",
        "logseq/",
        "Kurs/",
        "Kurs ID/",
        "Kurs  ID/a.b/",
        "a|b/",
        "Äpfel /",
        ".obsidian/",
        "a/.trash/",
        "__MACOSX/",
        "node_modules/x/",
        "whiteboards/",
        "LICENSE ID/",
        "con/",
    ];
    const ZIP_FOLDERS: &[&str] = &["../", "a/../", "/", "a//b/", "C:/", "a\\..\\", "./"];
    const NAMES: &[&str] = &[
        "Zelle",
        "Zelle",
        "Äpfel",
        "a\u{308}",
        "🧠",
        "Week 1 ID",
        "Week 1 ID",
        "Week 1ID",
        "Week 1 IDf",
        " ID",
        "Tasks ID",
        "Tasks ID_all",
        "Tasks_ALL",
        "Tasks",
        "Bio___Zelle",
        "Bio%2fZelle",
        "Bio%2f100%",
        "%C3%A4 b",
        "100%",
        "%C3",
        "%E2%80%A8",
        "..%2F..%2Fa",
        "a%2F..%2F..%2F..%2Fa",
        "2024_03_01",
        "2024_3_1",
        "2024-03-01",
        "a:b?",
        "a\"<b>*",
        "a\nb",
        "a\u{2028}b",
        " a ",
        "\u{feff}a",
        "a.b",
        ".hidden",
        "node_modules",
        "zelle",
        "\u{e4}pfel ID",
        "LICENSE",
        "LICENSE",
        ".NET ID",
        ".NET",
        "._a",
        "con",
        "LPT1",
        "Untitled",
        "a[b]#c^",
        "a_all",
        "What is it%3F",
        "%3F%C3",
        "Mar 1st, 2024",
        "0099_13_00",
        "SIGMA Σ",
        "LONG",
        "LONG a",
    ];
    const EXTENSIONS: &[&str] = &[
        ".md",
        ".md",
        ".md",
        ".MD",
        ".markdown",
        ".Markdown",
        ".txt",
        ".TXT",
        ".csv",
        ".csv",
        ".Csv",
        ".json",
        ".png",
        ".org",
        ".zip",
        ".rem",
        ".edn",
        ".html",
        "",
        ".",
    ];
    let folder = match is_zip && rng.u8(..8) == 0 {
        true => pick(rng, ZIP_FOLDERS),
        false => pick(rng, FOLDERS),
    };
    let path = format!("{folder}{}{}", pick(rng, NAMES), pick(rng, EXTENSIONS));
    let id = if rng.bool() { ID } else { &ID.to_uppercase() };
    path.replace("ID", id).replace("LONG", &"ü".repeat(99))
}

/// Text made of what the importers decide on, valid or slightly broken.
fn generated_text(rng: &mut Rng) -> String {
    const START: &[&str] = &[
        "",
        "",
        "",
        "\u{feff}",
        "\u{feff}\u{feff}",
        "# Zelle\n\n",
        "# Zelle\n",
        "\n",
    ];
    const PROPERTY: &[&str] = &[
        "title:: Zelle",
        "tags:: [[bio]], [[a b]]",
        "tags:: #bio #[[a b]]",
        "tags:: a, \"b\\\u{1}\"",
        "type:: [[bio]] x",
        "type:: [[bio]], #x, #[[a, b]]",
        "type:: [[bio]], ",
        "type:: #[[a, #b",
        "tags:: [[a, b]], #card",
        "tags:: x,  [[card]] , #",
        "tags:: cards",
        "übung:: 3",
        "a/b::  \tc",
        "logseq.order-list-type:: number",
        "card-repeats:: 3",
        "card-repeats:: 0",
        "- title:: Äpfel ",
        "  title:: a \u{2028}",
        "- id:: BLOCK",
        "@who: a: b",
        "Note: a sentence.",
        "a: $5",
        "empty::",
        "alias:: A,B",
        "id:: BLOCK",
        "id::  BLOCK \u{a0}",
        "id:: abc-ä🧠🧠🧠🧠🧠🧠e",
        "collapsed:: true",
        "card-last-score:: 5",
        "card-:: 5",
        "logseq.order:: number",
        "background-color:: red",
        "Status: Active",
        "Dr. Σ Straße  ΑΣ: \u{a0}Who: \"me\" ",
        "🧠: a",
        "Card: a >> b",
        "Code: `a >> b`",
        "A name of 41 letters, the longest allowed: a",
        "🧠 name of 41 letters, UTF-16 has one more: a",
        "A name of 42 letters, that is one too many: a",
        "#a: b",
        "a:b",
        "a: ",
    ];
    const OPENER: &[&str] = &[
        "",
        "",
        "",
        "- ",
        "- ",
        "- ",
        "  - ",
        "\t- ",
        "- WAITING ",
        "- IN-PROGRESS ",
        "- ```js\n",
        "```\n",
        "```md\n",
        "~~~~\n",
        "~~~ `\n",
        "> ```\n",
        "| ",
        "  | ",
        "* ",
        "+\t",
        "-",
        "- - ",
        "1. ",
        "12) ",
        "1.",
        "> ",
        "- TODO ",
        "- LATER ",
        "* DOING ",
        "- NOW",
        "- DONE ",
        "-  DONE TODO ",
        "-\n  TODO ",
        "-\n\n#card",
        "TODO ",
    ];
    const INLINE: &[&str] = &[
        "a",
        "ä b",
        "🧠",
        "std::vector",
        "a::b,",
        "*x>>*",
        "`",
        "`",
        "``",
        "```",
        "`a >> b`",
        "`#card`",
        "$a::b$",
        "$$a\\\\b$$",
        "**a: b**",
        "[[card]]",
        " #[[card]].",
        "\t[[card]]!",
        "#card,",
        "[[Zelle]]",
        "[[zelle|x]]",
        "[[Bio/Zelle]]",
        "![[Zelle]]",
        "!#[[Zelle]]",
        "[[[Zelle]]",
        "[[Äpfel ]]",
        "[[Mar 1st, 2024]]",
        "[[2024-03-01]]",
        "[a](((BLOCK)))",
        "[a[b](((BLOCK)))",
        "[](((BLOCK)))",
        "[a]([[Zelle]])",
        "[a|b]([[no page]])",
        "[]([[Zelle]])",
        "{{embed [[Zelle]]}}",
        "{{embed ((aaaaaaaa-1111-4222-8333-000000000000))}}",
        "((aaaaaaaa-1111-4222-8333-000000000000))",
        "{{cloze a\\\\b}}",
        "{{cloze $\\frac{a}{b}$}}",
        "{{cloze $a\\\\b$\\\\ hint\\\\2 }}",
        "{{cloze: a}}}",
        "{{query (todo)}}",
        "{{query}}}",
        "{{queryx}}",
        "{{renderer :a, b}}",
        "{{zotero-a b}}",
        "{{zotero--}}",
        "{{youtube-timestamp 5}}",
        "{{video https://a.b/c }}",
        "{{twitter http://}}",
        "{{video a}}",
        "{:height 10, :width 20}",
        "[a](b.png){:width 5}",
        "[![](Bild.png)](Week%201%20ID.md)",
        "[a [b]](Zelle.md)",
        "[Zelle](Zelle.md)",
        "[Zelle.md](Zelle.md#a)",
        "[x](pages/Zelle.md)",
        "[x](../pages/Zelle.md)",
        "[x](Kurs%20ID/Zelle.md)",
        "[LICENSE](LICENSE)",
        "[x](LICENSE%20ID/Zelle.md)",
        "![](assets/Zelle.png)",
        "[x](Zelle.csv)",
        "[x](Tasks%20ID.csv)",
        "[x](Tasks%20ID_all.csv)",
        "[x](a%22%3Cb%3E*.md)",
        "[x](a(b).md)",
        "[x](a((b)).md)",
        " ",
        " ",
        "\t",
        "\u{a0}",
        "\u{feff}",
        "\u{85}",
        "\u{2028}",
        "\r",
        "\u{e000}0\u{e002}",
        "\u{e001}0\u{e002}",
        "#card",
        " #card",
        " #card ",
        "#cards",
        "#card-a",
        "#card\n#card",
        " ^id",
        " ^id ",
        "^a-1",
        " ^",
        ">>",
        " :: ",
        "<>",
        "{{a}}",
        "[[a]]",
        "#[[a b]]",
        "#[[tag]]",
        "#[[a]",
        "#[[]]",
        "#tag",
        "((BLOCK))",
        "(((BLOCK))",
        "((BLOCK)",
        "{{embed ((BLOCK))}}",
        "{{embed [[a b]]}}",
        "{{embed [[a]}}",
        "{{cloze a}}",
        "{{cloze: a}}",
        "{{cloze:a}}",
        "{{cloze:}}",
        "{{cloze }}",
        "{{cloze: }}",
        "{{clozes}}",
        "{{cloze}}",
        "{{cloze a}",
        "[Week 1](Kurs%20ID/Week%201%20ID.md)",
        "[a](../Week%201%20ID.md)",
        "![a](Bild.png)",
        "![](./a/../Bild%20ID.png)",
        "[a](Tasks%20ID.csv)",
        "[](a.MD)",
        "[a](a.md#b)",
        "[a [b](a.md)",
        "[a](b [c](d.md)",
        "![a]!(b)",
        "!![a](b.md)",
        "[a](https://a.b/c.md)",
        "[a](mailto:a)",
        "[a](1:b)",
        "[a](#b)",
        "[a](%zz.md)",
        "[a](%E4.md)",
        "[a](a%2Fb.md)",
        "[a](../../../a/)",
        "[a]()",
        "[a](b",
        "[",
        "]",
        "(",
        ")",
        "!",
        "{{",
        "}}",
        "((",
        "))",
        "|",
        "\\|",
        "\"",
        "\"\"",
        ",",
        ",",
        "\\",
    ];
    const EOL: &[&str] = &[
        "\n", "\n", "\n", "\r\n", "\n\n", "\n\n\n\n", "\n \n", "\r", "",
    ];
    let mut text = pick(rng, START).to_owned();
    let mut properties = rng.usize(..5);
    for _ in 0..rng.usize(..16) {
        text += pick(
            rng,
            &["", "", "  ", "\t", " \t", "\u{a0}"][..if properties > 0 { 2 } else { 6 }],
        );
        if properties > 0 || rng.u8(..5) == 0 {
            text += pick(rng, PROPERTY);
        } else {
            text += pick(rng, OPENER);
            for _ in 0..rng.usize(..6) {
                text += pick(rng, INLINE);
            }
        }
        properties = properties.saturating_sub(1);
        text += pick(rng, EOL);
    }
    let block = [
        BLOCK,
        BLOCK,
        "aaaaaaaa-1111-4222-8333-444455556666",
        "Aaaaaaaa-1111-4222-8333-444455556666",
    ];
    text.replace("BLOCK", pick(rng, &block)).replace("ID", ID)
}

fn generated_table(rng: &mut Rng) -> String {
    const CELLS: &[&str] = &[
        "Name",
        "a",
        "ä b",
        "",
        "",
        " ",
        "\"a, b\"",
        "\"a \"\"b\"\"\"",
        "\"a\nb\r\nc\"",
        "a|b",
        "a\"b",
        "\"",
        "\"a\"b",
        "\u{feff}",
    ];
    let mut table = pick(
        rng,
        &["", "\u{feff}", "\u{feff}\u{feff}\u{feff}", "\n", ",,\n"],
    )
    .to_owned();
    for _ in 0..rng.usize(..6) {
        let cells: Vec<&str> = (0..rng.usize(1..5)).map(|_| pick(rng, CELLS)).collect();
        table += &cells.join(",");
        table += pick(rng, &["\n", "\n", "\r\n", "\r", "\n\n", ""]);
    }
    table
}

/// A backup of RemNote with references and children in all directions, also in circles. The ids of
/// some are numbers.
fn generated_rems(rng: &mut Rng) -> String {
    const WORDS: &[&str] = &[
        "Zelle",
        "std::vector",
        "ä",
        " b ",
        "a \n b",
        "a/b:c\\",
        "",
        " ",
        ">>",
        "\"",
        "🧠",
        "\\ud83e",
        "HALVES",
    ];
    let count = rng.usize(..12);
    let has_numbers = rng.u8(..8) == 0;
    let id_of = |i: usize| match has_numbers {
        true => json!(i + 1),
        false => json!(format!("rem{i}")),
    };
    let id = |rng: &mut Rng| id_of(rng.usize(..count + 2));
    let rich_text = |rng: &mut Rng| {
        let part = |rng: &mut Rng| {
            let text = pick(rng, WORDS);
            match rng.u8(..20) {
                0..6 => json!(text),
                14 => {
                    json!({ "i": "m", "text": text, "cId": pick(rng, &["1", "2", ""]), "b": rng.bool() })
                }
                15 => {
                    json!({ "i": "q", "_id": id(rng), "cId": "1", "textOfDeletedRem": ["gone ", { "i": "x", "text": "a" }] })
                }
                16 => {
                    json!({ "i": "m", "text": text, "l": true, "q": rng.bool(), "iUrl": "https://a.b" })
                }
                17 => {
                    json!({ "i": pick(rng, &["i", "a"]), "url": pick(rng, &["%LOCAL_FILE%Zelle.png", "%LOCAL_FILE%no.png", "https://a.b/c.mp3"]), "cId": "3" })
                }
                18 => json!({ "i": pick(rng, &["s", "p", "o"]) }),
                19 => json!({ "i": "a", "url": "https://a.b", "text": text }),
                6 => json!({ "i": "m", "text": text, "b": rng.bool(), "code": rng.bool() }),
                7 => json!({ "i": "x", "text": text }),
                8 => json!({ "i": "q", "_id": id(rng) }),
                9 => json!({ "i": "i", "url": "a.png" }),
                10 => json!({ "i": "u", "text": text }),
                11 => json!({ "i": "m", "text": 5, "b": rng.bool() }),
                12 => json!({ "i": "q", "_id": "" }),
                _ => json!({ "i": "q" }),
            }
        };
        match rng.u8(..16) {
            0 => Value::Null,
            1 if rng.u8(..8) == 0 => json!("text"),
            2 if rng.u8(..8) == 0 => json!([null]),
            _ => (0..rng.usize(..4)).map(|_| part(rng)).collect(),
        }
    };
    let docs = (0..count).map(|i| {
        let mut rem = json!({ "_id": id_of(i), "key": rich_text(rng), "n": 1 });
        if rng.bool() {
            rem["value"] = rich_text(rng);
        }
        if rng.u8(..3) == 0 {
            rem["type"] = json!(rng.u8(..4));
        }
        if rng.u8(..3) > 0 {
            // Most of them have a higher number than their parent.
            let from = if rng.u8(..20) == 0 { 0 } else { i + 1 };
            let children = (0..rng.usize(..4)).map(|_| id_of(rng.usize(from..count + 2)));
            rem["children"] = children.collect();
        }
        if rng.bool() {
            rem["parent"] = [id(rng), json!(""), Value::Null][rng.usize(..3)].clone();
        }
        rem
    });
    let docs: Vec<Value> = docs.collect();
    let json = match rng.u8(..24) {
        0 => json!(docs).to_string(),
        1 => json!({ "userId": 1 }).to_string(),
        2 => "null".to_owned(),
        3 => json!({ "docs": null }).to_string(),
        4 => json!({ "docs": {} }).to_string(),
        5 => json!({ "docs": docs }).to_string() + ",",
        6 => json!({ "docs": [docs, null] }).to_string(),
        _ => json!({ "docs": docs }).to_string(),
    };
    // Halves of an emoji in the wrong order, and a whole one.
    json.replace("HALVES", r"a\udde0\ud83ea\ud83e\udde0")
}

/// The settings of a Logseq graph.
fn generated_config(rng: &mut Rng) -> String {
    let format = pick(
        rng,
        &[
            "MMM do, yyyy",
            "yyyy-MM-dd",
            "EEE, dd.MM.yy",
            "EEEE 'the' do MMMM",
            "E d/M 'x",
            "",
        ],
    );
    let start = pick(rng, &["{", "\n {:a 1 ", ";; ", "{\n\u{2028}"]);
    format!("{start}:journal/page-title-format  \"{format}\"\n}}")
}

/// The seed is the number of the export, so a difference stays reproducible.
fn generated_export(rng: &mut Rng, is_zip: bool) -> Export {
    let folder = pick(rng, &["", "", "", "Export/", "Export ID/"]).to_owned();
    let count = rng.usize(..10);
    let file = |_| {
        let path = generated_path(rng, is_zip);
        let extension = path.rsplit('.').next().unwrap_or_default();
        let content = match extension.to_ascii_lowercase().as_str() {
            "json" | "rem" => generated_rems(rng),
            "edn" => generated_config(rng),
            "csv" if rng.u8(..4) > 0 => generated_table(rng),
            _ => generated_text(rng),
        };
        let mut content = content.into_bytes();
        if rng.u8(..30) == 0 {
            let text = format!("\u{feff}{}", String::from_utf8_lossy(&content));
            content = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
            content.truncate(content.len() - rng.usize(..2));
        } else if rng.u8(..20) == 0 {
            // Cuts letters apart.
            content.retain(|_| rng.u8(..20) > 0);
        }
        (format!("{folder}{path}"), content)
    };
    let mut files: Export = (0..count).map(file).collect();
    if rng.u8(..8) == 0 {
        files.push((
            format!("{folder}logseq/config.edn"),
            generated_config(rng).into(),
        ));
    }
    if rng.u8(..12) == 0 {
        let names = ["Export-Part-1.zip", "a/x-part-20.ZIP", "Export-Part-.zip"];
        let files_in_part = files.split_off(rng.usize(..=files.len()));
        files.push((
            format!("{folder}{}", pick(rng, &names)),
            zipped(&files_in_part),
        ));
    }
    files
}

#[test]
fn plans_match() {
    let dir = TempDir::new().unwrap();
    let mut sources = Vec::new();
    for (i, (_, files)) in fixtures().into_iter().enumerate() {
        let source = dir.path().join(format!("fixture {i}"));
        write_folder(&source, &files);
        fs::write(source.with_extension("zip"), zipped(&files)).unwrap();
        sources.extend([source.with_extension("zip"), source]);
    }
    for seed in 0..3_000 {
        let mut rng = Rng::with_seed(seed);
        let source = dir.path().join(format!("export {seed}"));
        match seed % 3 {
            0 => {
                write_folder(&source, &generated_export(&mut rng, false));
                sources.push(source);
            }
            1 => {
                let mut zip = zipped(&generated_export(&mut rng, true));
                if zip.len() > 46 && rng.bool() {
                    // The names are the same bytes, but no longer said to be UTF-8.
                    edit_headers(&mut zip, |header| header[9] &= !8);
                }
                fs::write(source.with_extension("ZIP"), zip).unwrap();
                sources.push(source.with_extension("ZIP"));
            }
            _ => {
                let path = generated_path(&mut rng, false);
                let extension = path.rsplit(['.', '/']).next().unwrap_or_default();
                let source = match rng.u8(..8) {
                    0 => dir.path().join(format!("a\\export {seed}")),
                    _ => source,
                };
                let source = source.with_extension(extension.replace("zip", "md"));
                let text = generated_text(&mut rng);
                fs::write(&source, text).unwrap();
                sources.push(source);
            }
        }
    }
    let intos = [None, None, Some(""), Some("Uni/Bio/"), Some("a//b")];
    let imports = sources.iter().enumerate().flat_map(|(i, source)| {
        let into = intos[i % intos.len()];
        KINDS.map(|kind| imported(kind, source, into))
    });
    let found = differences(imports);
    assert!(found.is_empty(), "{:#}", json!(found[..found.len().min(2)]));
}
