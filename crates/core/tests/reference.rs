//! Compares this crate with the TypeScript core, which is the reference.

use std::io::{BufWriter, Write};
use std::path::Path;
use std::process::{Command, Stdio};

use gyrus_core::markdown::indent_width;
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
