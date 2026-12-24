//! Compares this crate with the TypeScript core, which is the reference.

use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use gyrus_core::markdown::{
    Block, extract_links, extract_tags, indent_width, mask_inline, parse_blocks,
};
use serde_json::{Value, json};

/// Takes `(exported TypeScript function, arguments, Rust answer)` and returns the first ten
/// calls that the reference answers differently.
fn differences(calls: impl IntoIterator<Item = (&'static str, Value, Value)>) -> Vec<Value> {
    let mut node = Command::new("node")
        .args(["--import", "tsx", "crates/core/tests/reference.ts"])
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("node is installed");
    let mut stdin = BufWriter::new(node.stdin.take().unwrap());
    for (function, args, rust) in calls {
        writeln!(stdin, "{}", json!([function, args, rust])).expect("reference.ts reads all calls");
    }
    drop(stdin.into_inner().expect("reference.ts reads all calls"));
    let output = node.wait_with_output().unwrap();
    assert!(output.status.success(), "reference.ts failed");
    serde_json::from_slice(&output.stdout).unwrap()
}

/// Every string of `len` characters from `alphabet`.
fn strings(alphabet: &[char], len: u32) -> impl Iterator<Item = String> {
    let base = alphabet.len();
    (0..base.pow(len)).map(move |n| {
        (0..len)
            .map(|digit| alphabet[n / base.pow(digit) % base])
            .collect()
    })
}

#[test]
fn a_deliberate_difference_is_caught() {
    let four_columns_per_tab = |line: &str| {
        let indent = line.chars().take_while(|c| c.is_ascii_whitespace());
        indent.map(|c| if c == '\t' { 4 } else { 1 }).sum::<usize>()
    };
    let found = differences(["\t- a", "  - a", "  \t- a"].map(|line| {
        (
            "indentWidth",
            json!([line]),
            json!(four_columns_per_tab(line)),
        )
    }));
    assert_eq!(
        found,
        [json!({ "function": "indentWidth", "args": ["  \t- a"], "reference": 4, "rust": 6 })]
    );
}

#[test]
fn indent_width_matches() {
    let lines = strings(&[' ', '\t', '\r', '\u{2028}', '\u{a0}', '🧠'], 6);
    let calls = lines.map(|line| ("indentWidth", json!([line]), json!(indent_width(&line))));
    assert_eq!(differences(calls), [] as [Value; 0]);
}

/// Notes made of the fragments the parser decides on, valid or slightly broken. The seed is the
/// number of the note, so a difference stays reproducible.
fn generated_note(seed: u64) -> String {
    const INDENT: &[&str] = &["", "", "", " ", "  ", "   ", "    ", "\t", " \t", "\u{a0}"];
    const OPENER: &[&str] = &[
        "",
        "",
        "",
        "- ",
        "- ",
        "* ",
        "+\t",
        "-",
        "7. ",
        "12) ",
        "1.",
        "- [ ] ",
        "- [x]",
        "-  [🧠] ",
        "- [\u{2028}] ",
        "# ",
        "## ",
        "###\t",
        "###### ",
        "####### ",
        "#",
        "```",
        "````",
        "~~~",
        "``",
        "$$",
        "$$",
        "$$$",
        "$$$$",
        ">",
        "> ",
        ">  ",
        "|",
        "| ",
        "---",
        "---",
        "...",
    ];
    const INLINE: &[&str] = &[
        "a", "ä b", "🧠", " ", "\t", "$", "$$", "`", "```", "|", ">", "#", "- ", "[x]", " ^",
        "^id", "\r", "\u{85}", "\u{a0}", "\u{feff}", "\u{2028}",
    ];
    const TAIL: &[&str] = &[
        "",
        "",
        "",
        " ",
        "$$",
        "$$ ",
        " ^g-1a",
        "\t ^B-2 \t",
        "^c",
        " ^d_e",
    ];
    const EOL: &[&str] = &["\n", "\n", "\n", "\r\n", "\n\n", "\n \t\n", "\r\r\n"];

    let mut rng = fastrand::Rng::with_seed(seed);
    let mut note = String::new();
    if rng.u8(..8) == 0 {
        note += rng.choice(["---\n", "---\r\n", "--- \n"]).unwrap();
    }
    for _ in 0..rng.usize(..12) {
        note += rng.choice(INDENT).unwrap();
        note += rng.choice(OPENER).unwrap();
        for _ in 0..rng.usize(..4) {
            note += rng.choice(INLINE).unwrap();
        }
        note += rng.choice(TAIL).unwrap();
        note += rng.choice(EOL).unwrap();
    }
    if rng.bool() {
        note.pop();
    }
    note
}

fn demo_notes() -> Vec<String> {
    let notes = notes_in(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../demo-vault"));
    assert!(!notes.is_empty());
    notes
}

fn notes_in(dir: &Path) -> Vec<String> {
    let entries = std::fs::read_dir(dir).unwrap();
    let paths: Vec<PathBuf> = entries.map(|entry| entry.unwrap().path()).collect();
    let notes = paths.iter().flat_map(|path| match path.extension() {
        _ if path.is_dir() => notes_in(path),
        Some(extension) if extension == "md" => vec![std::fs::read_to_string(path).unwrap()],
        _ => vec![],
    });
    notes.collect()
}

/// The block as TypeScript has it: offsets count UTF-16 units, no parent is -1.
fn reference_block(note: &str, block: &Block) -> Value {
    let utf16 = |offset: usize| note[..offset].encode_utf16().count();
    let mut json = json!({
        "kind": format!("{:?}", block.kind).to_lowercase(),
        "start": utf16(block.start),
        "end": utf16(block.end),
        "line": block.line,
        "lineCount": block.line_count,
        "indent": block.indent,
        "level": block.level,
        "marker": block.marker,
        "text": block.text,
        "parent": block.parent.map_or(-1, |parent| parent as i64),
    });
    if let Some(id) = &block.id {
        json["id"] = json!(id);
    }
    json
}

#[test]
fn blocks_match_and_cover_every_byte() {
    let calls = demo_notes()
        .into_iter()
        .chain((0..100_000).map(generated_note))
        .map(|note| {
            let blocks = parse_blocks(&note);
            let joined: String = blocks.iter().map(|b| &note[b.start..b.end]).collect();
            assert_eq!(joined, note);
            let rust = blocks
                .iter()
                .map(|block| reference_block(&note, block))
                .collect();
            ("parseBlocks", json!([note]), rust)
        });
    assert_eq!(differences(calls), [] as [Value; 0]);
}

/// Text made of the pieces of links, tags and everything that hides them.
fn generated_text(seed: u64) -> String {
    const PIECES: &[&str] = &[
        "a",
        "a",
        "ä",
        "🧠",
        "é_1/b-c",
        "42",
        " ",
        " ",
        " ",
        "\t",
        "\n",
        "\r\n",
        "\u{85}",
        "\u{a0}",
        "\u{feff}",
        "\u{2028}",
        "`",
        "`",
        "``",
        "```",
        "$",
        "$",
        "$$",
        "\\",
        "\\$",
        "%",
        "%%",
        "%%",
        "<!--",
        "<!--",
        "-->",
        "-->",
        "<!-",
        ">",
        "<",
        "</",
        "<b a=1>",
        "<https:",
        "<http:",
        "http://",
        "https://",
        "https:/",
        "[",
        "[",
        "[[",
        "[[",
        "![[",
        "]]",
        "]]",
        "]",
        "|",
        "#",
        "#",
        " #",
        "(#",
        "!",
        "!",
        "[a](",
        "[a](",
        "![ä](",
        "](",
        "(",
        ")",
        ")",
        ".md",
        ".md)",
        ".md)",
        ".md#",
        ".md#a)",
        ".MD)",
        "%20",
        "%C3%A4",
        "%F0%9F%A7%A0",
        "%C3",
        "%ED%A0%80",
        "%2f",
        "%23",
        "%41",
        "%+1",
        "%4",
    ];
    let mut rng = fastrand::Rng::with_seed(seed);
    (0..rng.usize(1..16))
        .map(|_| *rng.choice(PIECES).unwrap())
        .collect()
}

/// The mask as TypeScript has it: one U+0001 per UTF-16 unit instead of one per byte.
fn reference_mask(text: &str) -> String {
    let mask = mask_inline(text);
    assert_eq!(mask.len(), text.len());
    text.char_indices()
        .map(|(at, c)| match mask.as_bytes()[at] {
            1 => "\u{1}".repeat(c.len_utf16()),
            _ => c.to_string(),
        })
        .collect()
}

#[test]
fn links_tags_and_masks_match() {
    let calls = demo_notes()
        .into_iter()
        .chain((0..100_000).map(generated_text))
        .flat_map(|text| {
            let links: Value = extract_links(&text, 3)
                .iter()
                .map(
                    |link| json!({ "target": link.target, "embed": link.embed, "line": link.line }),
                )
                .collect();
            let tags = json!(extract_tags(&text));
            let mask = json!(reference_mask(&text));
            [
                ("extractLinks", json!([text, 3]), links),
                ("extractTags", json!([text]), tags),
                ("maskInline", json!([text]), mask),
            ]
        });
    assert_eq!(differences(calls), [] as [Value; 0]);
}

#[test]
fn every_character_counts_the_same_in_and_before_a_tag() {
    let chars: Vec<char> = ('\0'..=char::MAX).collect();
    let calls = chars.chunks(256).map(|chars| {
        let text: String = chars.iter().map(|c| format!(" #{c} {c}#a")).collect();
        ("extractTags", json!([text]), json!(extract_tags(&text)))
    });
    assert_eq!(differences(calls), [] as [Value; 0]);
}
