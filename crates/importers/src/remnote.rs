use std::borrow::Cow;
use std::collections::HashMap;

use fermate_core::markdown::{is_space, strip_extension, trim, trim_end, trim_start};
use fermate_core::plan::ImportPlan;
use serde_json::Value;

use crate::source::Files;
use crate::text::{convert_tags, is_reserved, squeeze_blank_lines, text};
use crate::{is_note, planned, with_extension};

/// Protects the stack from rems that contain each other.
const MAX_DEPTH: usize = 500;
/// Protects the memory from rems that contain each other many times, in bytes for one export.
const MAX_TEXT: usize = 1 << 28;

pub fn import(files: Files, into: &str) -> ImportPlan {
    let mut plan = ImportPlan::default();
    for (path, data) in files {
        if strip_extension(&path, "json").is_some() {
            if import_json(&text(&data), into, &mut plan).is_none() {
                plan.warnings
                    .push(format!("Could not read {path} as a RemNote JSON export"));
            }
        } else if let Some(note) = with_extension(&path, "txt", ".md") {
            let outline = outline_from_text(&text(&data));
            plan.files
                .push(planned(into, &note, format!("{}\n", trim_end(&outline))));
        } else if is_note(&path) {
            let note = convert_tags(&text(&data).replace("\r\n", "\n"));
            plan.files.push(planned(into, &path, note));
        } else {
            plan.files.push(planned(into, &path, data));
        }
    }
    plan
}

/// Every line becomes a list item, indented by two spaces for a tab.
fn outline_from_text(source: &str) -> String {
    let source = source.replace("\r\n", "\n");
    let lines = source.split('\n').map(|line| {
        let text = trim(line);
        if text.is_empty() {
            return String::new();
        }
        let start = trim_start(line);
        let indent = line[..line.len() - start.len()].replace('\t', "  ");
        let marker = if is_item(start) { "" } else { "- " };
        format!("{indent}{marker}{text}")
    });
    squeeze_blank_lines(&lines.collect::<Vec<_>>().join("\n"))
}

fn is_item(text: &str) -> bool {
    let number = text.trim_start_matches(|c: char| c.is_ascii_digit());
    let after = if number.len() < text.len() {
        number.strip_prefix(['.', ')'])
    } else {
        text.strip_prefix(['-', '*', '+'])
    };
    after.is_some_and(|after| after.starts_with(is_space))
}

/// The backup of RemNote. Rems without a parent become notes. None if it is damaged, with the notes
/// up to there in the plan.
fn import_json(json: &str, into: &str, plan: &mut ImportPlan) -> Option<()> {
    let json: Value = serde_json::from_str(&without_half_letters(json)).ok()?;
    let docs = match json.get("docs") {
        None | Some(Value::Null) => return (!json.is_null()).then_some(()),
        Some(docs) => docs.as_array()?,
    };
    if docs.iter().any(Value::is_null) {
        return None;
    }
    let by_id = docs
        .iter()
        .filter_map(|rem| Some((string(&rem["_id"])?, rem)));
    let mut rems = Rems {
        by_id: by_id.collect(),
        text_left: MAX_TEXT,
    };
    for rem in docs {
        let has_parent = string(&rem["parent"]).is_some_and(|id| !id.is_empty());
        if has_parent || children(rem).is_empty() {
            continue;
        }
        let title = rems.text(&rem["key"], 0)?;
        let title = title.replace(|c: char| matches!(c, '\\' | '/') || is_reserved(c), "-");
        let title = trim(&title);
        if title.is_empty() {
            continue;
        }
        let mut outline = String::new();
        for child in children(rem) {
            rems.add_outline(child, 0, &mut outline)?;
        }
        if !outline.is_empty() {
            let note = format!("# {title}\n\n{outline}");
            plan.files.push(planned(into, &format!("{title}.md"), note));
        }
    }
    Some(())
}

/// JavaScript writes and reads letters that a program has cut in half, like the first half of an
/// emoji. `serde_json` refuses the whole file for one.
fn without_half_letters(json: &str) -> String {
    let unit = |escape: &str| u16::from_str_radix(escape.strip_prefix("\\u")?.get(..4)?, 16).ok();
    let mut whole = String::new();
    let mut rest = json;
    while let Some(at) = rest.find('\\') {
        whole += &rest[..at];
        rest = &rest[at..];
        let next = unit(rest).and_then(|_| unit(&rest[6..]));
        let (escape, len) = match (unit(rest), next) {
            (Some(0xd800..0xdc00), Some(0xdc00..0xe000)) => (&rest[..12], 12),
            (Some(0xd800..0xe000), _) => ("\u{fffd}", 6),
            _ => {
                let len = 1 + rest[1..].chars().next().map_or(0, char::len_utf8);
                (&rest[..len], len)
            }
        };
        whole += escape;
        rest = &rest[len..];
    }
    whole + rest
}

/// JavaScript turns numbers into text where they are used as such.
fn string(value: &Value) -> Option<Cow<'_, str>> {
    match value {
        Value::String(text) => Some(text.into()),
        Value::Number(number) => Some(number.to_string().into()),
        _ => None,
    }
}

fn children(rem: &Value) -> &[Value] {
    rem["children"].as_array().map_or(&[], Vec::as_slice)
}

struct Rems<'a> {
    by_id: HashMap<Cow<'a, str>, &'a Value>,
    text_left: usize,
}

impl Rems<'_> {
    /// A rem and those below it as list items.
    fn add_outline(&mut self, id: &Value, depth: usize, outline: &mut String) -> Option<()> {
        let Some(&rem) = string(id).and_then(|id| self.by_id.get(&*id)) else {
            return Some(());
        };
        let front = self.text(&rem["key"], depth)?;
        let back = self.text(&rem["value"], depth)?;
        let item = match (front.is_empty(), back.is_empty()) {
            (true, true) => String::new(),
            (_, true) => format!("{}- {front}\n", "  ".repeat(depth)),
            _ => format!("{}- {front} >> {back}\n", "  ".repeat(depth)),
        };
        // Rems without a text cost time as well.
        self.spend(item.len() + 64)?;
        outline.push_str(&item);
        for child in children(rem) {
            self.add_outline(child, depth + 1, outline)?;
        }
        Some(())
    }

    /// Rich text is a list of strings and objects. References show the text of the other rem.
    fn text(&mut self, parts: &Value, depth: usize) -> Option<String> {
        if depth > MAX_DEPTH {
            return None;
        }
        if parts.is_null() {
            return Some(String::new());
        }
        let mut joined = String::new();
        for part in parts.as_array()? {
            let text = string(&part["text"]).unwrap_or_default();
            let id = string(&part["_id"]).filter(|id| !id.is_empty());
            let is = |style: &str| part[style] == true;
            joined += &match (part, part["i"].as_str(), id) {
                (Value::Null, ..) => return None,
                (Value::String(text), ..) => text.clone(),
                (_, Some("q"), Some(id)) => {
                    let rem = self.by_id.get(&*id).copied().unwrap_or(&Value::Null);
                    let name = self.text(&rem["key"], depth + 1)?;
                    format!("[[{}]]", if name.is_empty() { &*id } else { &name })
                }
                (_, Some("m"), _) => {
                    let code = if is("code") { "`" } else { "" };
                    let bold = if is("b") { "**" } else { "" };
                    format!("{bold}{code}{text}{code}{bold}")
                }
                (_, Some("x"), _) => format!("${text}$"),
                _ => text.into_owned(),
            };
        }
        let text = joined.replace('\n', " ");
        self.spend(text.len() + 1)?;
        Some(trim(&text).to_owned())
    }

    fn spend(&mut self, text: usize) -> Option<()> {
        self.text_left = self.text_left.checked_sub(text)?;
        Some(())
    }
}
