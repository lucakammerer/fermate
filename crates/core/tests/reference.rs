//! Compares this crate with the TypeScript core, which is the reference.

use std::collections::{BTreeMap, HashMap};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, UNIX_EPOCH};

use fermate_core::cards::{Card, cards_from_note};
use fermate_core::course::{course_from_note, schedule_opts};
use fermate_core::edit::{assign_ids, find_block_by_id, replace_block_text};
use fermate_core::fsrs::Rating;
use fermate_core::markdown::{
    Block, BlockKind, Link, extract_links, extract_tags, indent_width, mask_inline, parse_blocks,
    parse_note,
};
use fermate_core::notes::{
    daily_note, link_mention, preview as preview_note, save_attachment, tagged, unlinked,
};
use fermate_core::plan::{Action, ImportPlan, PlannedFile, apply_plan, resolve_plan};
use fermate_core::schedule::{Review, counting_reviews, last_review, parse_log, preview, replay};
use fermate_core::stats::{CardRef, DayCount, Stats, compute_stats, due_queue, study_plan};
use fermate_core::vault::{Base, DueCard, Error, FileInfo, FileKind, Vault, Written};
use jiff::{Timestamp, tz::TimeZone};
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

/// Code on the line of a list item. Its lines are indented as they should be, less or more, and
/// some fences close late or never.
fn generated_code_item(rng: &mut fastrand::Rng, indent: &str, eol: &str) -> String {
    const MARKER: &[&str] = &["- ", "- ", "* ", "-   ", "+\t", "1. ", "12) ", "- [ ] "];
    const FENCE: &[&str] = &["```", "```", "````", "~~~"];
    const INFO: &[&str] = &["", "", "js", " a >> b", " `", " ^id", " ^g-1a "];
    const OFFSET: &[&str] = &["", "", "", "", " ", "  ", "    ", "\t"];
    const CODE: &[&str] = &[
        "a >> 2",
        "{{a}}",
        "- a :: b",
        "# a",
        "[[ä]] #b",
        "```",
        "~~~",
        "`",
        "$$",
        "",
        " ",
        "a ^id",
    ];
    let marker = *rng.choice(MARKER).unwrap();
    let fence = *rng.choice(FENCE).unwrap();
    let blank = |c| if c == '\t' { '\t' } else { ' ' };
    let mut pad: String = indent.chars().chain(marker.chars()).map(blank).collect();
    if rng.u8(..8) == 0 {
        pad.pop();
    }
    let info = rng.choice(INFO).unwrap();
    let mut item = format!("{indent}{marker}{fence}{info}{eol}");
    for _ in 0..rng.usize(..4) {
        let (offset, code) = (rng.choice(OFFSET).unwrap(), rng.choice(CODE).unwrap());
        item += &format!("{pad}{offset}{code}{eol}");
    }
    if rng.u8(..8) > 0 {
        let offset = rng.choice(OFFSET).unwrap();
        item += &format!("{pad}{offset}{fence}{eol}");
    }
    item
}

/// Text or a list item in which a formula starts, or only seems to, and lines that can be in it or
/// not.
fn generated_formula(rng: &mut fastrand::Rng, indent: &str, eol: &str) -> String {
    const TEXT: &[&str] = &[
        "It is ",
        "It is ",
        "- It is ",
        "1. ",
        "Q >> ",
        "`$$` or ",
        "# ",
        "> ",
        "| ",
        "$$x$$ or ",
        "",
    ];
    const OPEN: &[&str] = &["$$", "$$", "$$", "$$ ", "$$ x ^2", "$$ >> a", "$", "`$$`"];
    const LINE: &[&str] = &[
        "x ^2",
        "= y",
        "+ y",
        "- y",
        "> 0",
        "2. x",
        "\\frac{{a}}{b}",
        "x_{{a}}",
        "}ä{{a}}",
        "{{a}}",
        "{{a}",
        "`a >> b`",
        "- a :: b",
        "a <> b",
        "a ;; b",
        "|x|",
        "# a",
        "```",
        "- ~~~",
        "",
        "$$x$$",
        "- a $$ b",
        "x $$ or $$ y",
    ];
    const CLOSE: &[&str] = &[
        "$$",
        "$$",
        "$$",
        "$$",
        "$$ ^g-1a",
        "$$ ^a_b",
        "$$\u{a0}^id",
        "$$\r",
        "$$^id",
        "$$ or",
        "$$ where x is",
        "$$ >> a",
        "$$ or $$",
        "+ y $$",
        "- y $$ a",
        "y $$",
        "$$ {{a}}",
    ];
    const NEXT: &[&str] = &["", "c >> d", "- c >> d", "  - c ;; d", "^id", "$$", "a"];
    let start = [TEXT, OPEN].map(|of| *rng.choice(of).unwrap()).concat();
    let mut lines = Vec::new();
    let mut indent = indent.to_owned();
    if rng.u8(..4) == 0 {
        lines.push(format!("{indent}- Q >>"));
        indent += "  ";
    }
    lines.push(format!("{indent}{start}"));
    let below = if rng.bool() { "  " } else { "" };
    for _ in 0..rng.usize(..4) {
        lines.push(format!("{indent}{below}{}", rng.choice(LINE).unwrap()));
    }
    lines.push(format!("{indent}{below}{}", rng.choice(CLOSE).unwrap()));
    lines.push(format!("{indent}{}", rng.choice(NEXT).unwrap()));
    lines.iter().map(|line| format!("{line}{eol}")).collect()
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
        "- ```",
        "1. [ ] ~~~",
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
        "^id", "\r", "\u{85}", "\u{a0}", "\u{feff}", "\u{2028}", "[[ä]]", " #b",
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
        let indent = rng.choice(INDENT).unwrap();
        if rng.u8(..16) == 0 {
            let eol = rng.choice(EOL).unwrap();
            note += &generated_code_item(&mut rng, indent, eol);
            continue;
        }
        if rng.u8(..8) == 0 {
            let eol = rng.choice(EOL).unwrap();
            note += &generated_formula(&mut rng, indent, eol);
            continue;
        }
        note += indent;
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
    // Some programs on Windows start every file with it.
    if seed % 16 == 7 {
        note.insert(0, '\u{feff}');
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
        "](a.pdf",
        "<../a.b>",
        " \"",
        "\")",
        " (",
        " '",
        "' )",
        "\\|",
        "://",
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
        "*",
        "*",
        "**",
        "**",
        "_",
        "_",
        "~~",
        "~~",
        "==",
        "==",
    ];
    let mut rng = fastrand::Rng::with_seed(seed);
    (0..rng.usize(1..16))
        .map(|_| *rng.choice(PIECES).unwrap())
        .collect()
}

fn reference_links(links: &[Link]) -> Value {
    let json = |link: &Link| {
        json!({
            "target": link.target,
            "embed": link.embed,
            "isMarkdown": link.is_markdown,
            "line": link.line,
        })
    };
    links.iter().map(json).collect()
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
            let links = reference_links(&extract_links(&text, 3));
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

/// Properties of every kind, one line in ten of them broken or out of place.
fn generated_frontmatter(seed: u64) -> String {
    const KEY: &[&str] = &[
        "title: ",
        "title: ",
        "tags: ",
        "tags: ",
        "a: ",
        "über b: ",
        "\"c\": ",
        "'it''s' : ",
        "1: ",
        "1.0: ",
        "1e21: ",
        "1.5e-7: ",
        "0x1F: ",
        "true: ",
        "d:\t",
        "&x e: ",
        "f: &x ",
        "g: *x #",
        "h: !!str ",
        "i: !!int ",
        "j: !!float ",
        "k: !u ",
        "tags:\n  - ",
        "tags:\n- ",
        "l:\n    m: ",
        "n:\n  - ",
        "o:\n  - p: ",
        "# ",
    ];
    const VALUE: &[&str] = &[
        "a",
        "a b",
        "ä 🧠",
        "#a",
        "a, #b c/d",
        "'##a'",
        "a:b #c",
        "2026-10-19",
        "42",
        "-0",
        "0",
        "+7",
        "0.88",
        ".5",
        "1.",
        "-1.5E+3",
        "1e-9",
        "1e999",
        "123456789012345678901",
        "0o17",
        "0o8",
        "0xfF",
        "1_000",
        "-.inf",
        ".NaN",
        "infinity",
        "true",
        "False",
        "no",
        "~",
        "null",
        "",
        "",
        "[a, b]",
        "[1, 'b', \"c\", ~, 0, false]",
        "[a: b, [c, [\"#d\"]]]",
        "[]",
        "{a: 1, \"b\":2, c}",
        "{{title}}",
        "[[Note]]",
        "[[Note|x]]",
        "'[[It''s]] `'",
        "'a [x](It''s%20\u{feff}ä.md) ''[[b]]'''",
        r#""[[\xC4 \ud83e\udde0\\\"|x]] [[b\_c]]""#,
        "\"[[a\\/b\\\n      c \\\r\n        d]] ` [[e\\n]]\"",
        "\"ä [[a \r\n      b]]\\t[[c\n\n      d]]\" # ä [[e]]",
        "[\"\\ud83e\\udde0\", '\0🧠\u{2028}', \"[[a\\u0027]]\", [[b]], '[[c''d]]']",
        "a [[b]] `",
        "[a,\n  b]",
        "[\n  a, # c\n  \tb,\n]",
        "{\n    a: b\n  }",
        "'it''s'",
        "\"\\u00e4\\x41\\n\\/\\_\"",
        "\"\\ud83e\\udde0\\\\ud83e\\udde0\"",
        "\"\\ud83e\\udde0\\\\ud83e\\\\udde0\"",
        "\\ud83e",
        "\"a\\\n      b\n\n      c\"",
        "'a\n\n      b'",
        "a\n      b\n\n      c",
        "--",
        "|\n      a\n       b\n      c",
        "|-\n      a\n",
        ">+\n      a\n      b\n\n        c\n\n",
        "|2\n        a",
        ">\n      \ta\n      # b",
        "http://a.b/c?d#e",
        "a\u{a0}",
        "\u{feff}a",
        "\u{85}",
        "a\u{2028}b",
        "a\rb",
        "a\tb",
    ];
    const BROKEN: &[&str] = &[
        "  - a",
        "- a",
        "  r: ",
        "  a",
        "a",
        "\t",
        "\ta: b",
        "\t# a",
        "~: a",
        "a: b: c",
        "a: - b",
        "a: -",
        "a: [a",
        "a: [a, , b]",
        "a: [|b]",
        "a: {b: >c}",
        "a: {b: 1, b: 2}",
        "a: [[b]], [[c]]",
        "a: 'b' c",
        "a: 'b'#c",
        "a: \"b",
        "a: \"\\q\"",
        "a: \"\\ud83e\"",
        "a: *y",
        "a: &x [*x]",
        "a: &x {b: *x}",
        "a: [*x, *x]",
        "a: |",
        "a: @b",
        "a: `b`",
        "a: %b",
        "a: ? b",
        "a:b",
        "--- ",
        "---a",
        "a: [b],",
        "a: 'b':",
        "a: [b]:",
    ];
    const TAIL: &[&str] = &["", "", "", "", "", "", " ", "\t", " # c", " #"];
    const EOL: &[&str] = &[
        "\n", "\n", "\n", "\n", "\n", "\r\n", "\n\n", "\n  \n", "\n\t\n", "\n# c\n",
    ];

    let mut rng = fastrand::Rng::with_seed(seed);
    // Only first: the reference fails on such a key below an empty line.
    let first = ["{{date}}: a\n", "", "", "", ""];
    let mut yaml = rng.choice(first).unwrap().to_owned();
    for _ in 0..rng.usize(1..5) {
        let line: &[&[&str]] = match rng.u8(..10) {
            0 => &[BROKEN, EOL],
            _ => &[KEY, VALUE, TAIL, EOL],
        };
        for piece in line {
            yaml += rng.choice(*piece).unwrap();
        }
    }
    yaml
}

#[test]
fn notes_match() {
    const PATHS: &[&str] = &[
        "Note",
        "a/Über.md",
        "a.md/b.MD",
        "a/.md",
        "md",
        "🧠d",
        "a.md.txt",
    ];
    let generated = (0..100_000).map(|seed| match seed % 10 {
        0 => generated_note(seed),
        _ => {
            let close = if seed % 10 == 1 { "..." } else { "---" };
            let yaml = generated_frontmatter(seed);
            let mark = if seed % 10 == 2 { "\u{feff}" } else { "" };
            format!("{mark}---\n{yaml}{close}\n{}", generated_note(seed))
        }
    });
    let calls = demo_notes()
        .into_iter()
        .chain(generated)
        .zip(PATHS.iter().cycle());
    let calls = calls.map(|(text, path)| {
        let note = parse_note(path, &text);
        let blocks = note
            .blocks
            .iter()
            .map(|block| reference_block(&text, block));
        let rust = json!({
            "frontmatter": note.frontmatter,
            "blocks": blocks.collect::<Value>(),
            "links": reference_links(&note.links),
            "tags": note.tags,
            "title": note.title,
        });
        ("parseNote", json!([path, text]), rust)
    });
    assert_eq!(differences(calls), [] as [Value; 0]);
}

/// Nested blocks made of the pieces of cards and everything that hides them. Some lines appear
/// twice, because only their number tells such blocks apart.
fn generated_cards(seed: u64) -> String {
    const INDENT: &[&str] = &["", "", "  ", "  ", "    ", "\t", "\t\t", " \t"];
    const OPENER: &[&str] = &[
        "- ", "- ", "- ", "-\t", "* ", "1. ", "- [ ] ", "-", "# ", "## ", "#", "$$", "", "> ",
        "```", "- ```",
    ];
    const PIECES: &[&str] = &[
        "a",
        "a",
        "b c",
        "ä",
        "🧠",
        " ",
        " ",
        "\t",
        "\u{a0}",
        "\u{feff}",
        "\u{85}",
        "\r",
        " >> ",
        " << ",
        " <> ",
        " :: ",
        " ;; ",
        ";;",
        ">>",
        " >>>",
        " <<<",
        " <><",
        " :::",
        " ;;;",
        " >>1.",
        ">",
        "<",
        ":",
        ";",
        "1.",
        "{{a}}",
        "{{ä b}}",
        "{{c1::a}}",
        "{{c2::🧠}}",
        "{{c01::a}}",
        "{{c::a}}",
        "{{case::a}}",
        "{{}}",
        "{{c1::}}",
        "{{",
        "{{c3::",
        "}}",
        "}",
        "{{$\\frac{a}{b}}$}}",
        "$x^{{ab}}$",
        "`{{a}}`",
        "`a >> b`",
        "[[a::b]]",
        "https://a.b/c::d",
        "<b>",
        "$",
        "`",
        "%%",
    ];
    const TAIL: &[&str] = &[
        "", "", "", "", " ", " >>>", " >>1.", " ::", " ;;", " ^g-1a", "\t^b ",
    ];
    const EOL: &[&str] = &["\n", "\n", "\n", "\r\n", "\r\n", "\n\n"];

    let mut rng = fastrand::Rng::with_seed(seed);
    let mut lines: Vec<String> = Vec::new();
    for _ in 0..rng.usize(1..8) {
        if !lines.is_empty() && rng.u8(..6) == 0 {
            lines.push(rng.choice(&lines).unwrap().clone());
            continue;
        }
        if rng.u8(..8) == 0 {
            let (indent, eol) = (rng.choice(INDENT).unwrap(), rng.choice(EOL).unwrap());
            lines.push(generated_code_item(&mut rng, indent, eol));
            continue;
        }
        if rng.u8(..8) == 0 {
            let (indent, eol) = (rng.choice(INDENT).unwrap(), rng.choice(EOL).unwrap());
            lines.push(generated_formula(&mut rng, indent, eol));
            continue;
        }
        let mut line = [INDENT, OPENER].map(|of| *rng.choice(of).unwrap()).concat();
        for _ in 0..rng.usize(..6) {
            line += rng.choice(PIECES).unwrap();
        }
        line += rng.choice(TAIL).unwrap();
        line += rng.choice(EOL).unwrap();
        lines.push(line);
    }
    let mut note = lines.concat();
    if rng.bool() {
        note.pop();
    }
    note
}

fn card_notes() -> impl Iterator<Item = (&'static str, String)> {
    const PATHS: &[&str] = &[
        "a/Über 🧠.md",
        "a/Templates/b.md",
        "b.md",
        "b .md",
        "TEMPLATES/a.md",
    ];
    let notes = demo_notes().into_iter();
    let notes = notes.chain((0..100_000).map(generated_cards));
    PATHS.iter().copied().cycle().zip(notes)
}

fn cards(path: &str, note: &str) -> Vec<Card> {
    cards_from_note(path, &parse_note(path, note))
}

#[test]
fn cards_match() {
    // The text above the card is cut in one of the pieces.
    let long = (0..20_000).map(|seed| {
        let [first, second, third] = [0, 1, 2].map(|n| generated_text(3 * seed + n));
        let words = "ä ".repeat(85);
        (
            "b.md",
            format!("- {first}{words}{second}{third}\n  - a ;; b"),
        )
    });
    let calls = card_notes().chain(long).map(|(path, note)| {
        let rust = json!(cards(path, &note));
        ("parseCards", json!([path, note]), rust)
    });
    assert_eq!(differences(calls), [] as [Value; 0]);
}

#[test]
fn assigned_ids_match_and_keep_every_card_and_byte() {
    let calls = card_notes().enumerate().map(|(n, (path, note))| {
        let before = cards(path, &note);
        let mut temp_ids: Vec<String> = before.iter().map(|card| card.temp_id.clone()).collect();
        if n % 2 == 0 {
            temp_ids.truncate(1);
        }
        let (assigned, ids) = assign_ids(path, &note, &temp_ids);

        let mut undone = assigned.clone();
        let mut with_temp_ids = assigned.clone();
        for (temp_id, id) in &ids {
            undone = undone.replacen(&format!(" ^{id}"), "", 1);
            with_temp_ids = with_temp_ids.replacen(&format!("^{id}"), &format!("^{temp_id}"), 1);
        }
        assert_eq!(undone, note);

        let after = cards(path, &assigned);
        assert_eq!(after.len(), before.len(), "{note:?}");
        for (before, after) in before.iter().zip(&after) {
            let id = ids.get(&before.temp_id).or(before.block_id.as_ref());
            assert_eq!(after.block_id.as_ref(), id, "{note:?}");
            assert_eq!(
                (&after.front, &after.back, &after.temp_id),
                (&before.front, &before.back, &before.temp_id),
                "{note:?}"
            );
        }
        (
            "assignIds",
            json!([path, note, temp_ids]),
            json!(with_temp_ids),
        )
    });
    assert_eq!(differences(calls), [] as [Value; 0]);
}

/// Notes that take minutes if a search starts again at each piece, or hundreds of megabytes if every
/// card has all of the text above it.
fn long_notes() -> Vec<String> {
    let row = |piece: &str| piece.repeat(100_000 / piece.len());
    let cards = "- a ;; b\n".repeat(200);
    let mut notes = vec![
        format!("{}b{}", "`".repeat(20_001), row(" a")),
        format!("{}] ](a](b)c [a](<b.md> \"c\")", row("[")),
        format!("# a{}\n{cards}", "🧠".repeat(150)),
        format!("---\ntitle: {}\n---\n{cards}", "ä ".repeat(300)),
        format!("- {} >> b\n  {cards}", "{{ä}} ".repeat(300)),
        format!("- {}\n  {cards}", row("*a **b")),
        format!("- {}\n  {cards}", row("**a** $b$ ")),
        "{{ä}} ".repeat(5000),
        "{{c1::ä}} {{c2::🧠}} {{b}} ".repeat(3000),
        format!("[a](b.md \"{}\")", "🧠".repeat(500)),
        format!("[a](b.md \"{}\")", "🧠".repeat(501)),
    ];
    let rows = [
        "a `` b ` c ``` ",
        "- a >> b\n",
        "```a\n",
        "[[a ",
        "[a](b",
        "[a](b.md \"",
        "[a]( b.md (",
        "{{a ",
        "<!-- ",
        "<!-- %% ",
        "<http:",
        "<http://a",
        "\\$a ",
        "[[a]] [b](c.md)\n",
    ];
    notes.extend(rows.map(row));
    let in_formula: Vec<String> = notes.iter().map(|note| format!("$$ a\n{note}")).collect();
    notes.extend(in_formula);
    notes
}

#[test]
fn long_notes_match_and_take_a_time_that_grows_with_their_length() {
    let calls = long_notes().into_iter().flat_map(|note| {
        let start = Instant::now();
        let parsed = parse_note("a.md", &note);
        let cards = cards_from_note("a.md", &parsed);
        let temp_ids: Vec<String> = cards.iter().map(|card| card.temp_id.clone()).collect();
        assign_ids("a.md", &note, &temp_ids);
        let took = start.elapsed();
        let shape: String = note.chars().take(20).collect();
        assert!(took < Duration::from_secs(40), "{shape:?} took {took:?}");
        let links = reference_links(&parsed.links);
        [
            ("extractLinks", json!([note, 0]), links),
            ("maskInline", json!([note]), json!(reference_mask(&note))),
            ("parseCards", json!(["a.md", note]), json!(cards)),
        ]
    });
    assert_eq!(differences(calls), [] as [Value; 0]);
}

const TEXTS: &[&str] = &[
    "new",
    "new >> ä 🧠",
    "",
    "a\nb\r\nc",
    "a\n",
    "a\r\n",
    "a\n\n",
    "a\r\r\nb\r",
    "a >>>\n- b\n- c",
    "a\n\nb",
    "```\na\n```",
    "a $$ b",
    "It costs $$",
    "It costs $$\nb",
    "$$ is the shell",
    "$$x$$ is the area",
    "It is $$\n+ y\n$$",
    "It is $$\n+ y\nz $$",
    "It is $$ x\n$$",
    "It is\n$$\nx\n\ny\n$$",
];

#[test]
fn replaced_text_matches_and_keeps_the_block_and_other_bytes() {
    let calls = card_notes()
        .zip(TEXTS.iter().cycle())
        .flat_map(|((_, note), text)| {
            let blocks = parse_blocks(&note);
            let calls = blocks.iter().map(|block| {
                let replaced = replace_block_text(&note, block, text);
                assert!(replaced.starts_with(&note[..block.start]));
                assert!(replaced.ends_with(&note[block.end..]));
                if let Some(id) = &block.id
                    && let Some(first_line) = text.lines().next()
                    && find_block_by_id(&note, id).unwrap().start == block.start
                {
                    // Another block can have the same id, and the new text can show one that a
                    // formula hid.
                    let place = block.start..=replaced.len() - (note.len() - block.end);
                    let is_new = |b: &Block| place.contains(&b.start) && place.contains(&b.end);
                    let mut found = parse_blocks(&replaced).into_iter();
                    let found = found.find(|b| is_new(b) && b.id.as_ref() == Some(id));
                    // A formula can hide a short id, which looks like an exponent.
                    let may_hide = note.contains("$$") && id.len() < 4;
                    assert!(found.is_some() || may_hide, "{note:?} {text:?}");
                    if let Some(found) = found
                        && (block.kind != BlockKind::Paragraph || !text.starts_with("```"))
                    {
                        let kept = (found.kind, found.indent, found.level);
                        let expected = (block.kind, block.indent, block.level);
                        assert_eq!(kept, expected, "{note:?} {text:?}");
                        // Only a formula above can take in the new text without an empty line.
                        let above = &replaced[block.start..found.start];
                        let is_apart = note.contains("$$") && ["\n", "\r\n"].contains(&above);
                        assert!(above.is_empty() || is_apart, "{note:?} {text:?}");
                        // Before a line feed, a lone carriage return becomes part of the line ending.
                        let first = found.text.split('\n').next().unwrap();
                        assert_eq!(
                            first.trim_end_matches('\r'),
                            first_line.trim_end_matches('\r')
                        );
                        assert!(found.line_count <= text.lines().count());
                    }
                }
                let args = json!([note, reference_block(&note, block), text]);
                ("replaceBlockText", args, json!(replaced))
            });
            calls.collect::<Vec<_>>()
        });
    assert_eq!(differences(calls), [] as [Value; 0]);
}

fn frontmatter_call(yaml: &str) -> (&'static str, Value, Value) {
    let raw = format!("---\n{yaml}\n---\n");
    let rust = json!(parse_note("Note", &raw).frontmatter);
    ("parseFrontmatter", json!([raw]), rust)
}

#[test]
fn frontmatter_that_exhausts_memory_or_stack_is_ignored() {
    let uses = |n| format!("a: &x b\nc: [{}]", "*x, ".repeat(n));
    let bomb = (1..30).fold(String::from("a0: &x0 [b, b]\n"), |yaml, n| {
        let alias = format!("*x{}", n - 1);
        format!("{yaml}a{n}: &x{n} [{alias}, {alias}]\n")
    });
    let nested = [
        format!("a: {}", "[".repeat(5000)),
        format!("a:\n  {}b", "- ".repeat(5000)),
    ];
    let calls = [uses(99), uses(100), bomb].into_iter().chain(nested);
    let calls: Vec<_> = calls.map(|yaml| frontmatter_call(&yaml)).collect();
    let is_ignored = |(_, _, rust): &(_, _, Value)| rust == &json!({});
    assert_eq!(
        calls.iter().map(is_ignored).collect::<Vec<_>>(),
        [false, true, true, true, true]
    );
    assert_eq!(differences(calls), [] as [Value; 0]);
}

/// Where the YAML parsers themselves differ. Fails when an update of either
/// closes a gap.
#[test]
fn known_frontmatter_differences() {
    let known = [
        // Invalid, and only the reference notices.
        ("a:\n- \"b\nc\"", json!({}), json!({ "a": ["b c"] })),
        ("a:\n  -\tb: c", json!({}), json!({ "a": [{ "b": "c" }] })),
        // Invalid, and only Rust notices.
        ("a: b\nc\n  : d", json!({ "a": "b", "c": "d" }), json!({})),
        ("? a\n- b", json!({ "a": null }), json!({})),
        // Valid, and only Rust reads it.
        ("a: b\n\n{{c}}: d", json!({}), json!({ "a": "b" })),
        // Valid, and only the reference reads it.
        ("a: |2\n # b", json!({ "a": "" }), json!({})),
    ];
    let calls = known.iter().map(|(yaml, ..)| frontmatter_call(yaml));
    let found: Vec<_> = differences(calls)
        .into_iter()
        .map(|d| (d["reference"].clone(), d["rust"].clone()))
        .collect();
    let expected: Vec<_> = known
        .iter()
        .map(|(_, reference, rust)| (reference.clone(), rust.clone()))
        .collect();
    assert_eq!(found, expected);
}

const MINUTE: i64 = 60_000;
const DAY: i64 = 1440 * MINUTE;

/// Time as people study: minutes within a session, then days, then months. The longest pauses
/// take a card to the limits of its interval.
fn generated_pause(rng: &mut fastrand::Rng) -> i64 {
    const MINUTES: &[i64] = &[
        0, 1, 15, 15, 600, 3000, 3000, 20_000, 20_000, 200_000, 9_000_000,
    ];
    let longest = *rng.choice(MINUTES).unwrap();
    match rng.u8(..4) {
        0 => rng.i64(0..=longest) * MINUTE,
        _ => rng.i64(0..=longest * MINUTE),
    }
}

/// One line in seven is an undo, broken, or something only another program would write.
fn generated_log(rng: &mut fastrand::Rng, keys: &[String], at: &mut i64) -> String {
    const BROKEN: &[&str] = &[
        "",
        " ",
        "null",
        "5",
        "[]",
        "{",
        "{\"id\":\"a\",\"key\":\"k0\",\"rat",
        "\0\0\0",
        "{\"undo\":null}",
        "{\"undo\":5}",
    ];
    const RATING: &[&str] = &["0", "5", "2.5", "3.0", "\"3\"", "null", "-1"];
    const TIME: &[&str] = &[
        "2026-02-30T08:00:00Z",
        "2026-13-01T08:00:00Z",
        "2026-01-01T24:00:00Z",
        "2026-01-01T23:59:60Z",
        "2026-01-01T08:60:00Z",
        "2026-01-01T08:00:00",
        "2026-01-01T08:00Z",
        "2026-01-01 08:00:00Z",
        "2026-01-01t08:00:00z",
        "2026-01-01T08:00:00.Z",
        "2026-01-01T08:00:00.1239Z",
        "2026-01-01T08:00:00.123999999Z",
        "2026-01-01T08:00:00+0200",
        "2026-01-01T08:00:00+02",
        "2026-01-01T08:00:00-23:59",
        "2026-01-01T08:00:00+24:00",
        "2026-01-01T08:00:00+02:00[Europe/Berlin]",
        "2026-01-01",
        "20260101T080000Z",
        "2026-01-01T08:00:00ä",
        "",
        // Of a device without a clock, or what programs write when they know no time.
        "1970-01-01T00:00:00Z",
        "1969-12-31T23:59:59.9995Z",
        "0001-01-01T00:00:00Z",
        "0099-12-31T23:59:59Z",
        "2099-01-01T08:00:00Z",
        "9998-12-31T23:59:59Z",
        "9999-12-31T08:00:00Z",
        "9999-12-31T23:59:59.999Z",
    ];
    let mut lines = Vec::new();
    for n in 0..rng.usize(..40) {
        *at += generated_pause(rng);
        let ts = Timestamp::from_millisecond(*at).unwrap();
        let mut time = match rng.u8(..8) {
            0 => ts
                .display_with_offset(jiff::tz::offset(rng.i8(-11..=14)))
                .to_string(),
            _ => format!("{ts:.3}"),
        };
        let mut rating = rng.choice(["1", "2", "3", "3", "3", "3", "4"]).unwrap();
        let key = rng.choice(keys).unwrap();
        let known = rng.usize(..=n);
        let line = match rng.u8(..40) {
            0 => rng.choice(BROKEN).unwrap().to_string(),
            1 | 2 => format!(r#"{{"id":"u{n}","undo":"r{known}","ts":"{time}"}}"#),
            other => {
                match other {
                    3 => rating = rng.choice(RATING).unwrap(),
                    4 => time = rng.choice(TIME).unwrap().to_string(),
                    _ => {}
                }
                let id = if other == 5 { known } else { n };
                format!(
                    r#"{{"id":"r{id}","key":"{key}","rating":{rating},"ts":"{time}","ms":5200}}"#
                )
            }
        };
        // Devices and imports append what happened earlier.
        let place = match rng.u8(..10) {
            0 => rng.usize(..=lines.len()),
            _ => lines.len(),
        };
        lines.insert(place, line);
    }
    let mut log = lines.join(rng.choice(["\n", "\n", "\r\n"]).unwrap());
    if rng.bool() {
        log.push('\n');
    }
    if rng.u8(..8) == 0 {
        log.insert(0, '\u{feff}');
    }
    log
}

/// Two devices went on with the same log, and the sync kept both.
fn generated_conflict(rng: &mut fastrand::Rng, log: &str) -> [String; 2] {
    let lines: Vec<&str> = log.split('\n').collect();
    let (shared, later) = lines.split_at(rng.usize(..=lines.len()));
    let mut logs = [shared.to_vec(), shared.to_vec()];
    for line in later {
        logs[rng.usize(..2)].push(line);
    }
    logs.map(|lines| lines.join("\n"))
}

fn generated_course(rng: &mut fastrand::Rng, now: i64) -> Value {
    const NO_EXAM: &[&str] = &[
        "2026-11-31",
        "2027-02-29",
        "2026-1-1",
        "20261019",
        "2026-10-19T10:00",
        "soon",
        "",
        "9999-12-31",
    ];
    let mut course = json!({});
    if rng.u8(..4) > 0 {
        let exam = Timestamp::from_millisecond(now + rng.i64(-10..60) * DAY);
        let exam = exam.unwrap().strftime("%Y-%m-%d").to_string();
        course["exam"] = match rng.u8(..10) {
            0 => json!(rng.choice(NO_EXAM).unwrap()),
            1 => json!(format!(" {exam}\u{feff}")),
            2 => json!(20261019),
            _ => json!(exam),
        };
    }
    let mut add = |name: &str, values: &[Value]| {
        if rng.bool() {
            course[name] = rng.choice(values).unwrap().clone();
        }
    };
    add("exam_mode", &[json!(true), json!(false), json!("no")]);
    let retention = [0.7, 0.71, 0.8, 0.85, 0.9, 0.95, 0.97, 0.989, 0.99, 1.0];
    add("retention", &retention.map(|r| json!(r)));
    let per_day = [
        json!(0),
        json!(1),
        json!(2.5),
        json!(3),
        json!(-1),
        json!("5"),
        Value::Null,
    ];
    add("new_per_day", &per_day);
    course
}

#[test]
fn schedules_queues_and_statistics_match() {
    // In Santiago and Cairo the clocks change at midnight, so some days start at one.
    const ZONES: &[&str] = &[
        "Europe/Berlin",
        "America/Santiago",
        "Africa/Cairo",
        "Asia/Kolkata",
        "Pacific/Auckland",
        // Has a day with two midnights, and one that is half an hour longer.
        "Atlantic/Azores",
        "Australia/Lord_Howe",
        "UTC",
    ];
    const PATHS: &[&str] = &[
        "course.md",
        "Bio/course.md",
        "Bio/Über/course.md",
        "Bio 2/course.md",
    ];
    let calls = (0..100_000).map(|seed| {
        let mut rng = fastrand::Rng::with_seed(seed);
        let zone = ZONES[seed as usize * ZONES.len() / 100_000];
        let tz = TimeZone::get(zone).unwrap();

        let mut at = match rng.u8(..20) {
            0 => rng.i64(0..DAY),
            _ => rng.i64(1_600_000_000_000..1_800_000_000_000),
        };
        if rng.bool()
            && let Some(clock_change) = tz.following(Timestamp::from_millisecond(at).unwrap()).next()
        {
            at = clock_change.timestamp().as_millisecond() - rng.i64(0..4 * DAY);
        }
        let keys: Vec<String> = (0..rng.usize(1..8)).map(|n| format!("k{n}")).collect();
        let log = generated_log(&mut rng, &keys, &mut at);
        let logs = match rng.bool() {
            true => generated_conflict(&mut rng, &log).to_vec(),
            false => vec![log],
        };
        // The clock of the last device may have been ahead.
        let now = match rng.u8(..8) {
            0 => at - generated_pause(&mut rng),
            _ => at + generated_pause(&mut rng),
        };

        let mut notes = Vec::new();
        for path in PATHS {
            if rng.bool() {
                let title = rng.choice(["course", "Biology"]).unwrap();
                notes.push((path, generated_course(&mut rng, now), title));
            }
        }
        let courses: Vec<_> = notes
            .iter()
            .map(|(path, note, title)| course_from_note(path, note.as_object().unwrap(), title))
            .collect();
        let ids: Vec<Option<&str>> = courses.iter().map(|c| Some(c.id.as_str())).chain([None]).collect();
        // Some cards of the log are gone, others are new.
        let card_keys: Vec<String> = (1..rng.usize(2..50)).map(|n| format!("k{n}")).collect();
        let cards: Vec<CardRef> = card_keys
            .iter()
            .map(|key| CardRef { key, course: *rng.choice(&ids).unwrap() })
            .collect();
        let course = rng.choice([None, None, None, Some(""), Some("Bio"), Some("Bio/Über")]).unwrap();
        let horizon = rng.usize(1..=60);

        let entries = parse_log(&logs.iter().map(String::as_str).collect::<Vec<_>>());
        let opts_for = |key: &str| {
            let card = cards.iter().find(|card| card.key == key);
            let id = card.and_then(|card| card.course);
            schedule_opts(courses.iter().find(|c| Some(c.id.as_str()) == id), &tz)
        };
        let states = replay(counting_reviews(&entries), opts_for);
        let queue = due_queue(&cards, &cards, &states, &courses, now, &tz, course);

        let scheduled = states.iter().map(|(key, state)| {
            let history = state.history.iter().map(|review| {
                json!({ "id": review.id, "ts": review.at, "rating": review.rating as u8, "before": review.before as u8 })
            });
            let card = &state.card;
            let json = json!({
                "card": {
                    "due": card.due,
                    "stability": card.stability,
                    "difficulty": card.difficulty,
                    "scheduled_days": card.scheduled_days,
                    "learning_steps": card.learning_steps,
                    "reps": card.reps,
                    "lapses": card.lapses,
                    "state": card.state as u8,
                    "last_review": card.last_review,
                },
                "history": history.collect::<Value>(),
                "next": preview(Some(card), now, &opts_for(key)),
            });
            (key.clone(), json)
        });
        let mut rust = json!({
            "courses": courses,
            "states": scheduled.collect::<serde_json::Map<_, _>>(),
            "queue": queue.iter().map(|card| card.key).collect::<Value>(),
            "stats": reference_stats(&compute_stats(&cards, &states, &courses, now, &tz)),
            "plan": study_plan(&cards, &states, &courses, now, &tz, horizon),
        });
        if let Some(review) = last_review(&entries) {
            rust["undo"] = json!(review.id);
        }

        let card = |card: &CardRef| match card.course {
            Some(course) => json!({ "key": card.key, "course": course }),
            None => json!({ "key": card.key }),
        };
        let mut study = json!({
            "zone": zone,
            "logs": logs,
            "courses": notes,
            "cards": cards.iter().map(card).collect::<Value>(),
            "now": now,
            "horizon": horizon,
        });
        if let Some(course) = course {
            study["course"] = json!(course);
        }
        ("study", json!([study]), rust)
    });
    assert_eq!(differences(calls), [] as [Value; 0]);
}

/// Like `daysWithReviews` in `reference.ts`.
fn days_with_reviews(days: &[DayCount]) -> Value {
    let counted = days.iter().filter(|day| day.count > 0);
    json!([days[0].day, days.len(), counted.collect::<Vec<_>>()])
}

fn reference_stats(stats: &Stats) -> Value {
    let mut json = json!(stats);
    json["heatmap"] = days_with_reviews(&stats.heatmap);
    json["forecast"] = days_with_reviews(&stats.forecast);
    json
}

/// Paths that differ in case, folder, accents and extension only, or in how they sort.
const VAULT_PATHS: &[&str] = &[
    "Cell.md",
    "Bio/Cell.md",
    "Bio/cell copy.md",
    "Microbio/Cell.md",
    "Bio/Äpfel/Cell.MD",
    "Bio/Äpfel/1 a.md",
    "Bio/Äpfel/10 a.md",
    "Bio/apfel.md",
    "Bio\\apfel.md",
    "ÄÖ/cell copy.md",
    "Zebra.md",
    "a_b-c.md",
    "Straße/Größe.md",
    "Bio/U\u{308}bung.md",
    "细胞.md",
    "C#.md",
    "C# basics.md",
    "C#/Cell.md",
    "Bio/[1] it's \"a\".md",
    "README.md",
    "Bio/README.md",
    "Bio/Cell.pdf",
    "Bio/Cell.pdf.md",
    "Bio/cell.png",
    "a\u{308}.pdf",
    "Cell",
    "course.md",
    "Bio/course.md",
    "Bio/Äpfel/course.md",
    "Templates/Daily.md",
    "node_modules/a.md",
    ".trash/Cell.md",
];

const LINKS: &[&str] = &[
    "Cell",
    "cell.md",
    "bio/Cell",
    "/Bio/cell",
    "./Cell",
    "Cell#Membrane",
    "Cell.pdf",
    "Bio/Cell.pdf",
    "cell.png",
    "CELL COPY",
    "Äpfel/Cell",
    "äpfel",
    "apfel",
    "DNA",
    "dna 2",
    "42",
    "null",
    "Größe",
    "Gro\u{308}ße",
    "Übung",
    "细胞",
    "course",
    "C",
    "C#",
    "C# basics",
    "c# basics#Cell",
    "C#/Cell",
    "[1] it's \"a\"",
    "README",
    "./README",
    "",
    "Nowhere",
    "../Cell.md",
    "../Bio/Cell.pdf",
    "../bio/äpfel/../cell",
    "../../Bio/Cell",
    "../Cell/",
];

fn generated_vault_note(rng: &mut fastrand::Rng) -> Vec<u8> {
    const PROPERTIES: &[&str] = &[
        "title: Cell",
        "title: äpfel",
        "title: 42",
        "title: \" \"",
        "aliases: [Zellkern, 细胞]",
        "aliases: DNA, dna 2",
        "aliases: [DNA, 42, null, [dna 2], {a: b}]",
        "aliases:\n  -",
        "aliases:\nalias: DNA",
        "alias: 42",
        "tags: [b, a]",
        "exam: 2026-10-19",
        "retention: 0.8",
        "new_per_day: 7",
        "up: \"[[Cell]]\"",
        "up: '[[course|x]]'",
        "up: [[Bio/Cell]]",
        "see:\n  - \"[[DNA]]\"\n  - \"![x](Bio/Cell.md#Core)\"",
        r#"more: ['[[Cell]] `it''s`', "[x](Bio/C\x65ll.md) \"[[dna 2]]\"", [[Crohn's]]]"#,
        "up: '[[Cell]]'",
        "up: \"[[C# basics]]\"",
        "up: [[README]]",
        "up: '[a](README.md)'",
        "note: on [[Cell]] here",
    ];
    const LINES: &[&str] = &[
        "# Cell",
        "- cell >> nucleus ^g-a",
        "- cell :: DNA ^g-b",
        "- Äpfel und apfel #a",
        "cell membrane #b #ä/c",
        "a_b-c 42 cells",
        "U\u{308}bung zu 细胞分裂 #U\u{308}bung #B",
        "DNA复制 の細胞 हिन्दी ^cell",
        "2细胞x, die U\u{308}bung und Zellkerne\u{301} zu Gro\u{308}ße",
        "^cell",
        "# ",
        "The cell, `cell` and DNA.",
        "[a cell](Cell.md) #cell ^cell",
        "[cell `a` #C cell\t^g-a ^cell",
        "[a [cell](x (1).pdf \"cell\") cell] cell, C# basics cell\u{2028}",
        "cell](x) !cell [cell]: cell) a@cell.md\u{a0}cell ^cell\t",
        "> [!cell] The [a] Cell \\[cell] ](cell",
        "cell [[a cell",
        "## C#: a cell/DNA",
        "| cell | Größe #b |",
        "  - deep apfel ^g-c",
        "\t\t- Zebra (#A) ^g-b",
        "## Cell ^g-1a",
        "## äpfel",
        "cell ^ä",
        "```",
        "{{date}} {{ time }} {{{title}}} {{ date }",
        "$$\ncell ^2\n^2\n$$\n^cell",
        "- cell >> #a $$ x ^2\n  $$ ^g-a",
        "The cell is $$\nx ^2\n+ cell ^2\n$$ ^cell",
        "- cell >>\n  $$\n  x ^2\n  $$\n  ^g-b",
        "- ```js ^g-b\n  cell ^2\n  ```",
        "> cell ^2\n> #b ^cell ",
        "",
    ];
    let mut note = String::new();
    if rng.u8(..3) == 0 {
        let properties = rng.choose_multiple(PROPERTIES, 3).into_iter();
        let mut names = std::collections::HashSet::new();
        for property in properties.filter(|text| names.insert(text.split(':').next())) {
            note += property;
            note.push('\n');
        }
        note = format!("---\n{note}---\n");
    }
    for _ in 0..rng.usize(..5) {
        note += &match rng.u8(..6) {
            0 => {
                let line = rng.choice(["see [[|x]]", "| [[\\|x]] |"]).unwrap();
                line.replace("[[", &format!("[[{}", rng.choice(LINKS).unwrap()))
            }
            1 => format!("![[{}]] cell", rng.choice(LINKS).unwrap()),
            2 => {
                let target = rng.choice(LINKS).unwrap();
                let bare = target.replace(' ', "%20");
                let bare = bare.strip_suffix(".md").unwrap_or(&bare);
                format!("a [cell]({bare}.md 'x') and [x](<{target}#Cell>) [x]({bare}.pdf)")
            }
            _ => rng.choice(LINES).unwrap().to_string(),
        };
        note += rng.choice(["\n", "\n", "\r\n"]).unwrap();
    }
    note += &match rng.u8(..4) {
        0 => generated_note(rng.u64(..)),
        1 => generated_cards(rng.u64(..)),
        2 => generated_text(rng.u64(..)),
        _ => String::new(),
    };
    let mut note = note.into_bytes();
    if rng.u8(..8) == 0 {
        note.extend(b"\n- Gr\xf6\xdfe >> Ma\xdf\n");
    }
    note
}

/// Writes, replaces, moves and removes notes like another program does.
fn change_vault(rng: &mut fastrand::Rng, dir: &Path) {
    for _ in 0..rng.usize(1..12) {
        let path = dir.join(rng.choice(VAULT_PATHS).unwrap());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        match rng.u8(..8) {
            0 => drop(std::fs::remove_file(path)),
            1 => drop(std::fs::rename(
                dir.join(rng.choice(VAULT_PATHS).unwrap()),
                path,
            )),
            _ => {
                std::fs::write(&path, generated_vault_note(rng)).unwrap();
                let modified = Duration::from_nanos(rng.u64(..1_800_000_000_000_000_000));
                let file = std::fs::File::options().write(true).open(path).unwrap();
                file.set_modified(UNIX_EPOCH + modified).unwrap();
            }
        }
    }
}

/// Every file with its bytes, except those of the index.
fn snapshot(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.ends_with(".fermate") {
            continue;
        } else if path.is_dir() {
            files.extend(snapshot(&path));
        } else {
            files.insert(path.clone(), std::fs::read(path).unwrap());
        }
    }
    files
}

const SEARCHES: &[&str] = &[
    "cell",
    "CELL mem",
    "apfel",
    "gro",
    "a_b",
    "4",
    "a\"b*",
    "ä🧠x",
    "nucleus",
    " ",
    "细胞",
    "分",
    "a复 dna",
    "Übung",
    "u\u{308}b",
    "Zellkern",
    "zebra cell",
    "हिन्",
    "🧠 cell NOT",
    "カ\u{3099}",
];

const PREVIEWS: &[&str] = &[
    "",
    "#^g-a",
    "#^g-b",
    "#^g-1a",
    "#cell",
    "Cell",
    "Cell# Äpfel ",
    "Bio/course#Nowhere",
    "C#^none",
    "C# basics",
    "C# basics#Cell",
    "Cell#c a cell dna",
    "Cell#Cell#äpfel",
    "Cell#C#: a?",
    "Cell.pdf",
    "Nowhere",
];

const TAGS: &[&str] = &["a", "#B", "Ä/c", "ä", "Übung", ""];

const BLOCK_IDS: &[&str] = &["g-a", "g-b", "g-1a", "id", "none"];

/// The clocks change on 25 October 2026, six days after the exam of the generated courses.
const VAULT_ZONE: &str = "Europe/Berlin";
const OCTOBER: i64 = 1_790_805_600_000;

fn open(dir: &Path) -> Vault {
    Vault::open(dir, TimeZone::get(VAULT_ZONE).unwrap()).unwrap()
}

fn questions(now: i64) -> Value {
    json!({ "links": LINKS, "searches": SEARCHES, "ids": BLOCK_IDS, "previews": PREVIEWS, "tags": TAGS, "zone": VAULT_ZONE, "now": now })
}

/// Like `dueCard` in `reference.ts`.
fn reference_due(card: &DueCard) -> Vec<Value> {
    let mut json = vec![json!(card.state as u8), json!(card.due), json!(card.reps)];
    json.extend(card.intervals.map(Value::from));
    json
}

/// Like `schedule` in `reference.ts`.
fn vault_schedule(vault: &Vault, now: i64) -> Value {
    let folders = [None, Some(""), Some("Bio"), Some("Bio/Äpfel")];
    let paths = [None, Some(""), Some("Cell.md"), Some("Bio/")];
    let cards = vault.cards().unwrap().iter();
    let queue = |course, path| -> Value {
        let queue = vault.due(now, course, path, 30).unwrap().into_iter();
        let with_key = |card: DueCard| {
            let key = json!(card.row.card.key);
            json!([vec![key], reference_due(&card)].concat())
        };
        queue.map(with_key).collect()
    };
    let queues = folders.map(|course| paths.map(|path| queue(course, path)));
    json!({
        "cards": cards.map(|row| json!(reference_due(&vault.to_due(row, now)))).collect::<Value>(),
        "undo": last_review(vault.review_entries()).map(|review| &review.id),
        "queues": queues,
        "stats": folders.map(|course| reference_stats(&vault.stats(course, now).unwrap())),
        "plan": vault.plan(now).unwrap(),
    })
}

fn error_kind(error: &Error) -> Value {
    json!(format!("{error:?}").split(['(', ' ']).next())
}

/// Like `answers` in `reference.ts`.
fn vault_answers(vault: &Vault, now: i64) -> Value {
    let files = vault.files().unwrap();
    let notes = files.iter().filter(|file| file.kind == FileKind::Note);
    let notes: Vec<&str> = notes.map(|file| file.path.as_str()).collect();
    let tags_of = |path: &&str| json!(vault.tags_of(path).unwrap());
    let backlinks = |file: &FileInfo| json!(vault.backlinks(&file.path).unwrap());
    let search = |text: &&str| json!(vault.search(text, 20).unwrap());
    let locate = |id: &&str| json!(vault.locate_block(id).unwrap());
    let resolve_all = |from: Option<&str>| -> Value {
        let resolve = |link: &&str| -> Value {
            let lead = |is_markdown| match vault.lead(link, is_markdown, from).unwrap() {
                Some(lead) => json!(lead),
                None => json!([]),
            };
            [false, true].into_iter().map(lead).collect()
        };
        LINKS.iter().map(resolve).collect()
    };
    let preview_all = |from: &&str| -> Value {
        let preview = |target: &&str| match preview_note(vault, target, Some(from)) {
            Ok(preview) => json!(preview),
            Err(error) => error_kind(&error),
        };
        PREVIEWS.iter().map(preview).collect()
    };
    let tagged = |tag: &&str| json!(tagged(vault, tag).unwrap());
    let mentions = |file: &FileInfo| json!(unlinked(vault, &file.path).unwrap());
    let origins = std::iter::once(None).chain(notes.iter().copied().map(Some));
    json!({
        "files": files,
        "courses": vault.courses,
        "cards": vault.cards().unwrap(),
        "tags": vault.tags().unwrap(),
        "noteTags": notes.iter().map(tags_of).collect::<Value>(),
        "backlinks": files.iter().map(backlinks).collect::<Value>(),
        "links": origins.map(resolve_all).collect::<Value>(),
        "searches": SEARCHES.iter().map(search).collect::<Value>(),
        "blocks": BLOCK_IDS.iter().map(locate).collect::<Value>(),
        "previews": notes.iter().map(preview_all).collect::<Value>(),
        "tagged": TAGS.iter().map(tagged).collect::<Value>(),
        "mentions": files.iter().map(mentions).collect::<Value>(),
        "schedule": vault_schedule(vault, now),
    })
}

#[test]
fn vaults_match_after_changes_and_opening_changes_no_file() {
    let root = tempfile::tempdir().unwrap();
    let demo = root.path().join("demo");
    let original = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../demo-vault");
    copy_dir(&original, &demo);
    // Both cores leave out names that are not valid UTF-8. macOS refuses them.
    #[cfg(target_os = "linux")]
    for name in [&b"Gr\xf6\xdfe.md"[..], b"\xdcbung/a.md"] {
        use std::os::unix::ffi::OsStrExt;
        let path = demo.join(std::ffi::OsStr::from_bytes(name));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "a").unwrap();
    }
    let demo = (open(&demo), demo);
    let generated = (0..1000).map(|seed| {
        let dir = root.path().join(seed.to_string());
        let mut rng = fastrand::Rng::with_seed(seed);
        change_vault(&mut rng, &dir);
        let mut vault = open(&dir);
        change_vault(&mut rng, &dir);
        let before = snapshot(&dir);
        if rng.bool() {
            vault = open(&dir);
        } else {
            vault.sync().unwrap();
        }
        assert_eq!(snapshot(&dir), before);
        (vault, dir)
    });
    let mut answered = Vec::new();
    let calls = std::iter::once(demo).chain(generated).map(|(vault, dir)| {
        let answers = vault_answers(&vault, OCTOBER);
        let args = json!([dir, questions(OCTOBER)]);
        answered.push((dir, answers.clone()));
        let rust = json!({ "keptIndex": true, "shared": answers, "own": answers });
        ("vault", args, rust)
    });
    assert_eq!(differences(calls), [] as [Value; 0]);
    for (dir, answers) in answered {
        // Now with the index of the reference.
        assert_eq!(vault_answers(&open(&dir), OCTOBER), answers);
    }
}

/// A review, an undo or what another program or a folder sync does to the logs.
fn generated_review_step(rng: &mut fastrand::Rng, keys: &[String], now: i64) -> Value {
    const LOGS: &[&str] = &[
        "reviews.jsonl",
        "reviews.jsonl",
        "reviews (conflicted copy).jsonl",
        "reviews.sync-conflict-20261001-120000-ABCDEFG.jsonl",
        "Reviews.jsonl",
    ];
    // Only the vault that gave a card its id knows the key from before.
    let with_ids = keys.iter().filter(|key| !key.starts_with("h-"));
    let with_ids: Vec<String> = with_ids.cloned().chain(["g-a:f".to_owned()]).collect();
    match rng.u8(..8) {
        0..4 if !keys.is_empty() => {
            let ms = rng.bool().then(|| rng.u32(..60_000));
            json!(["grade", rng.choice(keys).unwrap(), rng.u8(1..=4), now, ms])
        }
        4 => json!(["undo", "", now]),
        5 => {
            let review = |n: i64| {
                let at = now - rng.i64(0..60 * DAY);
                let ts = format!("{:.3}", Timestamp::from_millisecond(at).unwrap());
                let id = rng.usize(..60);
                json!({ "id": format!("r{id}"), "key": rng.choice(&with_ids).unwrap(), "rating": 3, "ts": ts, "ms": n, "src": "anki" })
            };
            json!(["importReviews", "", (0..5).map(review).collect::<Value>()])
        }
        _ => {
            let log = generated_log(rng, &with_ids, &mut (now - 60 * DAY));
            let flag = rng.choice(["a", "a", "w", ""]).unwrap();
            json!(["changeLog", rng.choice(LOGS).unwrap(), log, flag])
        }
    }
}

/// A write of the note helpers or an import plan.
fn generated_note_step(rng: &mut fastrand::Rng, files: &[String], now: i64) -> Value {
    const NAMES: &[&str] = &["cell.png", "a/b:\t [c].v1.PNG", " ", "LICENSE", ".cell"];
    let file = |rng: &mut fastrand::Rng| match rng.choice(files) {
        Some(path) => path.clone(),
        None => "Cell.md".to_owned(),
    };
    match rng.u8(..6) {
        0 => json!(["dailyNote", "", now]),
        1 => json!(["saveAttachment", rng.choice(NAMES).unwrap(), "a"]),
        2 => {
            const PATHS: &[&str] = &["Bio//Cell.md", "./Neu.md", "Neu.md", "Cell", "Bio"];
            let last = if rng.u8(..8) == 0 { "../a.md" } else { "a.md" };
            let mut plan = vec![json!([last, "- a >> b\n"])];
            for _ in 0..rng.usize(..6) {
                let path = match rng.bool() {
                    true => file(rng),
                    false => rng.choice(PATHS).unwrap().to_string(),
                };
                plan.push(json!([path, rng.choice(["", "- cell >> b\n"]).unwrap()]));
            }
            plan.reverse();
            json!(["applyPlan", "", plan])
        }
        _ => json!(["linkMention", file(rng), rng.usize(..10), file(rng)]),
    }
}

/// The arguments of one write, most of them to a file that exists.
fn generated_step(rng: &mut fastrand::Rng, vault: &Vault) -> Value {
    const PATHS: &[&str] = &[
        "Bio",
        "/Bio/./Cell.md",
        "Bio\\cell copy.md",
        "New 1.2",
        "Neu/Cell",
        "Neu/apfel.txt",
        "Bio/../b.md",
        ".trash/Cell.md",
        "",
    ];
    const VALUES: &[&str] = &[
        "null",
        "true",
        "42",
        "0.85",
        "1e21",
        "\"2026-10-19\"",
        "\"DNA\"",
        "\"a: \\\"ä\\\"\"",
        "\" x\"",
        "\"a\\nb\"",
        "\"\"",
    ];
    let files: Vec<String> = vault.files().unwrap().into_iter().map(|f| f.path).collect();
    let path = match (rng.u8(..8), rng.choice(&files)) {
        (0, _) | (_, None) => rng.choice(PATHS).unwrap().to_string(),
        (_, Some(path)) => path.clone(),
    };
    let text = *rng.choice(TEXTS).unwrap();
    match rng.u8(..13) {
        0 => {
            let note = generated_vault_note(rng);
            let base = rng.choice(["any", "new", "current", "other"]).unwrap();
            json!(["write", path, String::from_utf8_lossy(&note), base])
        }
        1 => json!(["create", rng.choice(PATHS).unwrap(), text]),
        2 => json!(["writeBinary", rng.choice(PATHS).unwrap(), text]),
        3 => json!(["append", path, text]),
        4 => json!(["updateBlock", rng.choice(BLOCK_IDS).unwrap(), text]),
        5 => {
            let keys = ["title", "aliases", "exam", "exam_mode"];
            let keys = rng.choose_multiple(keys, 2).into_iter();
            let value = |rng: &mut fastrand::Rng| -> Value {
                serde_json::from_str(rng.choice(VALUES).unwrap()).unwrap()
            };
            let patch: Vec<_> = keys.map(|key| json!([key, value(rng)])).collect();
            json!(["updateFrontmatter", path, patch])
        }
        6 => json!(["ensureIds", path]),
        7 => json!(["ensureBlockAt", path, rng.usize(..8)]),
        8 => {
            let folder = rng.choice(["Bio", "Bio/Äpfel/", "Neu", "b"]).unwrap();
            let to = rng
                .choice(["Neu", "Bio/v1.2", "Bio/", "", "Alt/Bio"])
                .unwrap();
            json!(["renameFolder", folder, to])
        }
        // Both refuse to rename a folder, for different reasons if the new name is taken.
        9..12 if path != "Bio" => {
            let to = rng
                .choice(&[PATHS, VAULT_PATHS].concat())
                .unwrap()
                .to_string();
            let to = if rng.bool() {
                to.replace(".md", "")
            } else {
                to
            };
            json!(["rename", path, to])
        }
        _ => json!(["trash", path]),
    }
}

/// Like `writes` in `reference.ts`.
fn run_step(dir: &Path, vault: &mut Vault, step: &Value) -> Result<Value, Error> {
    let text = |i: usize| step[i].as_str().unwrap();
    let path = text(1);
    let is_current = |vault: &Vault, written: &Written| {
        assert!(vault.read(&written.path).unwrap().hash == written.hash);
        json!({ "isCurrent": true })
    };
    let with_path = |vault: &Vault, written: &Written| {
        let mut answer = is_current(vault, written);
        answer["path"] = json!(written.path);
        answer
    };
    Ok(match text(0) {
        "write" => {
            let current = match text(3) {
                "current" => vault.read(path)?.hash,
                _ => String::new(),
            };
            let base = match text(3) {
                "any" => Base::Any,
                "new" => Base::New,
                "current" => Base::Hash(&current),
                other => Base::Hash(other),
            };
            let written = vault.write(path, text(2), base)?;
            is_current(vault, &written)
        }
        "create" => {
            let written = vault.create(path, text(2))?;
            with_path(vault, &written)
        }
        "writeBinary" => json!(vault.write_binary(|_| path.to_owned(), text(2).as_bytes())?),
        "append" => {
            let written = vault.append(path, text(2))?;
            is_current(vault, &written)
        }
        "updateBlock" => {
            let written = vault.update_block(path, text(2))?;
            with_path(vault, &written)
        }
        "updateFrontmatter" => {
            let patch = step[2].as_array().unwrap().iter();
            let patch: Vec<_> = patch
                .map(|change| (change[0].as_str().unwrap(), change[1].clone()))
                .collect();
            let written = vault.update_frontmatter(path, &patch)?;
            is_current(vault, &written)
        }
        "ensureIds" => {
            let cards = vault.cards()?.iter().map(|row| &row.card);
            let new = cards.filter(|card| card.path == path && card.block_id.is_none());
            let temp_ids: Vec<String> = new.map(|card| card.temp_id.clone()).collect();
            let ids = vault.ensure_ids(path, &temp_ids)?;
            temp_ids.iter().map(|id| json!(ids.get(id))).collect()
        }
        "ensureBlockAt" => {
            let line = step[2].as_u64().unwrap();
            json!(vault.ensure_block_at(path, line as usize)?)
        }
        "linkMention" => {
            let line = step[2].as_u64().unwrap() as usize;
            json!(link_mention(vault, path, line, text(3))?)
        }
        "saveAttachment" => json!(save_attachment(vault, path, text(2).as_bytes())?),
        "dailyNote" => json!(daily_note(vault, step[2].as_i64().unwrap())?),
        "applyPlan" => {
            let files = step[2].as_array().unwrap().iter().map(|file| PlannedFile {
                path: file[0].as_str().unwrap().to_owned(),
                content: file[1].as_str().unwrap().into(),
            });
            let plan = ImportPlan {
                files: files.collect(),
                ..ImportPlan::default()
            };
            let planned = resolve_plan(vault, &plan)?;
            let applied = apply_plan(vault, &plan)?;
            let done = |action| {
                applied
                    .steps
                    .iter()
                    .filter(move |step| step.action == action)
            };
            let paths = |action| done(action).map(|step| &step.path).collect::<Vec<_>>();
            let renamed = done(Action::Rename);
            let renamed = renamed.map(|step| json!({ "from": step.path, "to": step.target }));
            let applied = json!({
                "written": paths(Action::Write),
                "renamed": renamed.collect::<Value>(),
                "skipped": paths(Action::Skip),
                "reviews": applied.reviews,
            });
            json!([planned, applied])
        }
        "trash" => json!({ "path": vault.trash(path)? }),
        "rename" => json!(vault.rename(path, text(2))?),
        "renameFolder" => json!({ "moved": vault.rename_folder(path, text(2))? }),
        "grade" => {
            let rating = Rating::ALL[step[2].as_u64().unwrap() as usize - 1];
            let (now, ms) = (step[3].as_i64().unwrap(), step[4].as_u64());
            let card = vault.grade(path, rating, now, ms, "test")?;
            let key = card.row.card.key.split(':').map(Value::from);
            key.chain(reference_due(&card)).collect()
        }
        "undo" => {
            let key = vault.undo(step[2].as_i64().unwrap())?;
            json!(key.map(|key| key.split(':').map(Value::from).collect::<Value>()))
        }
        "importReviews" => {
            let reviews = step[2].as_array().unwrap().iter();
            let text = |review: &Value, name: &str| review[name].as_str().unwrap().to_owned();
            let review = |review: &Value| Review {
                id: text(review, "id"),
                key: text(review, "key"),
                rating: Rating::Good,
                at: text(review, "ts")
                    .parse::<Timestamp>()
                    .unwrap()
                    .as_millisecond(),
                ms: review["ms"].as_u64(),
                src: Some(text(review, "src")),
            };
            json!(vault.import_reviews(&reviews.map(review).collect::<Vec<_>>())?)
        }
        "changeLog" => {
            let log = dir.join(".fermate").join(path);
            match text(3) {
                "" => drop(std::fs::remove_file(log)),
                flag => {
                    let mut options = std::fs::File::options();
                    let options = options.create(true).append(flag == "a").write(true);
                    let mut log = options.truncate(flag == "w").open(log).unwrap();
                    log.write_all(text(2).as_bytes()).unwrap();
                }
            }
            json!(vault.load_reviews()?)
        }
        name => panic!("{name}"),
    })
}

/// Gives the ids that a step returned the same names as `writes` in `reference.ts`.
fn name_new_ids(answer: &Value) -> Value {
    let is_new = |id: &&str| {
        let digits = id.strip_prefix("g-").unwrap_or_default();
        digits.len() == 6 && digits.chars().all(|c| matches!(c, '0'..='9' | 'a'..='z'))
    };
    let mut ids: Vec<&str> = Vec::new();
    for result in answer["results"].as_array().unwrap() {
        let results = result
            .as_array()
            .map_or(std::slice::from_ref(result), Vec::as_slice);
        for id in results.iter().filter_map(Value::as_str).filter(is_new) {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    let mut text = answer.to_string();
    for (i, id) in ids.iter().enumerate() {
        text = text.replace(id, &format!("new-{i}"));
    }
    serde_json::from_str(&text).unwrap()
}

/// Like `reviewLogs` in `reference.ts`.
fn review_logs(dir: &Path) -> Value {
    let mut logs = BTreeMap::new();
    for entry in std::fs::read_dir(dir.join(".fermate")).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name().into_string().unwrap();
        if name.ends_with(".jsonl") {
            logs.insert(name, std::fs::read_to_string(entry.path()).unwrap());
        }
    }
    let is_new = |word: &&str| {
        let digits = word.strip_prefix(['r', 'u']).unwrap_or_default();
        digits.len() >= 9 && digits.chars().all(|c| matches!(c, '0'..='9' | 'a'..='z'))
    };
    let mut ids: Vec<&str> = Vec::new();
    for word in logs.values().flat_map(|log| log.split('"')).filter(is_new) {
        if !ids.contains(&word) {
            ids.push(word);
        }
    }
    let parse = |line: &str| {
        let named = ids
            .iter()
            .enumerate()
            .fold(line.to_owned(), |line, (i, id)| {
                line.replace(id, &format!("review-{i}"))
            });
        serde_json::from_str(&named).unwrap_or(json!(line))
    };
    let logs = logs.iter().map(|(name, log)| {
        let lines = log.split('\n').map(parse);
        json!([name, lines.collect::<Value>()])
    });
    logs.collect()
}

#[test]
fn writes_and_reviews_match_and_the_index_and_the_schedule_follow() {
    let root = tempfile::tempdir().unwrap();
    let calls = (0..1000).flat_map(|seed| {
        let dir = root.path().join(seed.to_string());
        let copy = root.path().join(format!("{seed} copy"));
        let mut rng = fastrand::Rng::with_seed(seed);
        change_vault(&mut rng.clone(), &copy);
        change_vault(&mut rng, &dir);
        if let Some(exam) = rng
            .choice([
                Some("2026-10-19"),
                Some("2026-11-20"),
                Some("2027-03-01"),
                None,
            ])
            .unwrap()
        {
            for vault in [&dir, &copy] {
                std::fs::create_dir_all(vault.join("Bio")).unwrap();
                let course = format!("---\nexam: {exam}\nretention: 0.8\n---\n");
                std::fs::write(vault.join("Bio/course.md"), course).unwrap();
            }
        }
        let mut vault = open(&dir);
        let (mut steps, mut results) = (Vec::new(), Vec::new());
        // The keys stay the same like in a browser that loaded the cards before.
        let cards = vault.cards().unwrap().iter();
        let keys: Vec<String> = cards.map(|row| row.card.key.clone()).collect();
        let mut now = OCTOBER + rng.i64(0..30 * DAY);
        for _ in 0..20 {
            now += rng.i64(0..DAY);
            let step = match rng.u8(..5) {
                0 | 1 => generated_step(&mut rng, &vault),
                2 | 3 => generated_review_step(&mut rng, &keys, now),
                _ => {
                    let files = vault.files().unwrap().into_iter().map(|file| file.path);
                    generated_note_step(&mut rng, &files.collect::<Vec<_>>(), now)
                }
            };
            let result = run_step(&dir, &mut vault, &step);
            results.push(result.unwrap_or_else(|error| error_kind(&error)));
            steps.push(step);
        }
        let written =
            json!({ "results": results, "logs": review_logs(&dir), "files": files_at(&dir) });
        let written = name_new_ids(&written);
        let answers = vault_answers(&vault, now);
        let same = json!({ "keptIndex": true, "shared": answers, "own": answers });
        [
            ("writes", json!([copy, steps, VAULT_ZONE]), written),
            ("vault", json!([dir, questions(now)]), same),
        ]
    });
    assert_eq!(differences(calls), [] as [Value; 0]);
}

/// The properties of a note with the number of links in each, and its links.
type Leads = (Vec<(String, usize)>, Vec<Lead>);

#[derive(Debug)]
struct Lead {
    link: String,
    file: Option<String>,
    /// Whether other programs find the file as well.
    is_exact: bool,
}

fn folder_of(path: &str) -> &str {
    path.rfind('/').map_or("", |at| &path[..=at])
}

fn leads(vault: &Vault) -> BTreeMap<String, Leads> {
    let files = vault.files().unwrap().into_iter();
    let files: HashMap<String, FileKind> = files.map(|file| (file.path, file.kind)).collect();
    let notes = files.iter().filter(|(_, kind)| **kind == FileKind::Note);
    let leads = notes.map(|(path, _)| {
        let note = parse_note(path, &vault.read(path).unwrap().content);
        let links = note.links.into_iter().map(|link| {
            let target = link.target;
            let lead = vault.lead(&target, link.is_markdown, Some(path)).unwrap();
            let file = lead.map(|(file, _)| file);
            // A file with exactly this path, for a Markdown link seen from its note.
            let name = target.split('#').next().unwrap_or_default();
            let exact = match link.is_markdown {
                true => format!("{}{name}", folder_of(path)),
                false => format!("{target}.md"),
            };
            if files.contains_key(&exact) && !target.ends_with(".pdf") {
                assert_eq!(file.as_ref(), Some(&exact), "{target} in {path}");
            }
            // Links to `Cell.MD` are only found when they end in `.md`.
            let exact = Some(exact.to_lowercase());
            let is_exact = file.as_ref().map(|file| file.to_lowercase()) == exact;
            Lead {
                link: target,
                file,
                is_exact: is_exact && link.is_markdown,
            }
        });
        let links = links.collect();
        let count = |value: &Value| extract_links(&value.to_string(), 0).len();
        let properties = note.frontmatter.iter();
        let properties = properties.map(|(name, value)| (name.clone(), count(value)));
        (path.clone(), (properties.collect(), links))
    });
    leads.collect()
}

#[test]
fn every_link_leads_to_the_same_file_after_a_rename_in_both_cores() {
    const FOLDERS: &[&str] = &["Bio", "Bio/Äpfel", "Microbio", "Neu", "C#"];
    const NEW_FOLDERS: &[&str] = &[
        "", "Bio/v1.2", "Alt/Bio", "b 2", "Bio/Cell", "a|b", "Bio [1]", "C#/a's",
    ];
    const NEW_PATHS: &[&str] = &[
        "Neu/Cell",
        "Neu/course.md",
        "Zelle",
        "Bio/DNA.md",
        "Bio/dna 2",
        "100% (a).md",
        "Crohn's",
        "the \"cell\"",
        "a: b",
        "a]].md",
        "a|b",
        "C#",
        "Neu/C# Cell",
        "#1 Cell.md",
        "Bio [1]/Cell",
        "[a]",
        "Newton's 'laws'",
        "Lecture #3",
        "Neu/\"DNA\"",
        "README.md",
        "Neu/README",
        "Cell.pdf.md",
    ];
    let root = tempfile::tempdir().unwrap();
    let calls = (0..1000).map(|seed| {
        let dir = root.path().join(seed.to_string());
        let copy = root.path().join(format!("{seed} copy"));
        let mut rng = fastrand::Rng::with_seed(seed);
        change_vault(&mut rng.clone(), &copy);
        change_vault(&mut rng, &dir);
        let mut vault = open(&dir);
        let (mut steps, mut results) = (Vec::new(), Vec::new());
        for _ in 0..5 {
            let files: Vec<FileInfo> = vault.files().unwrap();
            let Some(file) = rng.choice(&files) else {
                break;
            };
            let from_to = if rng.u8(..3) == 0 {
                let to = rng.choice([FOLDERS, NEW_FOLDERS].concat()).unwrap();
                ["renameFolder", rng.choice(FOLDERS).unwrap(), to].map(str::to_owned)
            } else {
                let to = rng.choice([VAULT_PATHS, NEW_PATHS].concat()).unwrap();
                let to = match file.kind {
                    FileKind::Note => to.to_owned(),
                    _ => to.replace(".md", "").replace(".MD", ""),
                };
                ["rename".to_owned(), file.path.clone(), to]
            };
            let (before, old_files) = (leads(&vault), snapshot(&dir));
            let result = run_step(&dir, &mut vault, &json!(from_to));
            if result.is_err() {
                assert_eq!(snapshot(&dir), old_files, "{seed}: {from_to:?}");
            }
            let place = |path: &str| {
                let [step, from, to] = &from_to;
                let below = path.strip_prefix(&format!("{from}/"));
                match (&result, below) {
                    (Ok(_), Some(name)) if step == "renameFolder" => format!("{to}/{name}"),
                    // A file can have the name of a folder that is to be renamed.
                    (Ok(renamed), None) if step == "rename" && path == from => {
                        renamed["path"].as_str().unwrap().to_owned()
                    }
                    _ => path.to_owned(),
                }
            };
            let after = leads(&vault);
            for (note, (properties, links)) in before {
                let (properties_now, now) = &after[&place(&note)];
                let context = format!("{seed}: {from_to:?} in {note}: {links:?} are now {now:?}");
                assert_eq!(properties, *properties_now, "{context}");
                assert_eq!(links.len(), now.len(), "{context}");
                let folder = place(&note);
                let folder = folder_of(&folder);
                for (link, now) in links.iter().zip(now) {
                    let Some(expected) = link.file.as_deref().map(place) else {
                        continue;
                    };
                    let is_below = expected.starts_with(folder);
                    assert_eq!(now.file, Some(expected), "{context}");
                    if link.is_exact && is_below && link.link != now.link {
                        assert!(now.is_exact, "{context}");
                    }
                }
            }
            results.push(result.unwrap_or_else(|error| error_kind(&error)));
            steps.push(json!(from_to));
        }
        let written = json!({ "results": results, "logs": [], "files": files_at(&dir) });
        std::fs::remove_dir_all(dir).unwrap();
        ("writes", json!([copy, steps, VAULT_ZONE]), written)
    });
    assert_eq!(differences(calls), [] as [Value; 0]);
}

/// Every file with its bytes as Latin-1.
fn files_at(dir: &Path) -> Value {
    let files = snapshot(dir).into_iter().map(|(path, bytes)| {
        let path = path.strip_prefix(dir).unwrap().to_str().unwrap();
        let latin1 = bytes.into_iter().map(char::from).collect::<String>();
        (path.to_owned(), json!(latin1))
    });
    Value::Object(files.collect())
}

fn copy_dir(from: &Path, to: &Path) {
    for (path, bytes) in snapshot(from) {
        let copy = to.join(path.strip_prefix(from).unwrap());
        std::fs::create_dir_all(copy.parent().unwrap()).unwrap();
        std::fs::write(copy, bytes).unwrap();
    }
}
