use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use fermate_core::app_name;
use fermate_core::import::{Files, literal, wikilink};
use fermate_core::markdown::{is_space, shortened, strip_extension, trim, trim_end, trim_start};
use fermate_core::plan::ImportPlan;
use indexmap::{IndexMap, IndexSet};
use serde_json::Value;

use crate::links::{BLOCK, outside_code, relink};
use crate::source::{Exported, read_text, sorted};
use crate::text::{convert_tags, decode, squeeze_blank_lines};
use crate::{is_note, planned, with_extension};

/// Protects the memory from rems that contain each other many times, in bytes for one export.
const MAX_TEXT: usize = 1 << 28;
/// How many rems a name can go through, as two can have each other in their names.
const MAX_DEPTH: usize = 5;
/// What the address of a file of the export starts with.
const LOCAL_FILE: &str = "%LOCAL_FILE%";

pub fn import(mut sources: Exported, into: &str) -> ImportPlan {
    let mut plan = ImportPlan::default();
    let mut files = Files::new(into);
    let paths = sorted(&sources);
    let is_json = |path: &str| strip_extension(path, "json").is_some();
    for path in paths.iter().filter(|path| !is_json(path)) {
        let note = with_extension(path, "txt", ".md");
        let note = note.or_else(|| with_extension(path, "markdown", ".md"));
        files.add(path, note.as_ref().unwrap_or(path));
    }
    let mut backups = Vec::new();
    for path in &paths {
        let data = std::mem::take(&mut sources[path]);
        if is_json(path) {
            match read_rems(&data) {
                Some(rems) => backups.push((path, rems)),
                None => plan
                    .warnings
                    .push(format!("Could not read {path} as a RemNote JSON export")),
            }
            continue;
        }
        let is_outline = strip_extension(path, "txt").is_some();
        let is_text = is_outline || is_note(path);
        let text = if is_text {
            read_text(path, &data, &mut plan)
        } else {
            None
        };
        let content = match text {
            Some(text) if is_outline => {
                format!("{}\n", trim_end(&outline_from_text(&text))).into_bytes()
            }
            Some(text) => {
                let note = text.replace("\r\n", "\n");
                let convert = |note: &str| convert_tags(&relink(path, note, &files));
                outside_code(&note, convert).into_bytes()
            }
            None => data,
        };
        plan.files.push(planned(files.path(path), content));
    }
    let sources: Vec<String> = sources.into_keys().collect();
    for (path, rems) in &backups {
        let backup = Backup::new(path, rems, &sources, &mut files);
        if backup.convert(&mut plan).is_none() {
            plan.warnings
                .push(format!("Could not read {path} as a RemNote JSON export"));
        }
    }
    plan
}

/// Every line becomes a list item, indented by two spaces for a tab.
fn outline_from_text(source: &str) -> String {
    outside_code(&source.replace("\r\n", "\n"), |source| {
        let lines = source.split('\n').map(|line| {
            let text = trim(line);
            if text.is_empty() {
                return String::new();
            }
            let start = trim_start(line);
            let indent = line[..line.len() - start.len()].replace('\t', "  ");
            let has_marker = is_item(start) || text.starts_with(BLOCK);
            format!("{indent}{}{text}", if has_marker { "" } else { "- " })
        });
        squeeze_blank_lines(&lines.collect::<Vec<_>>().join("\n"))
    })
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

/// The rems of a backup by their ids. None if it is damaged or no backup.
fn read_rems(data: &[u8]) -> Option<IndexMap<String, Value>> {
    let mut json: Value = serde_json::from_str(&without_half_letters(&decode(data))).ok()?;
    let Value::Array(docs) = json.get_mut("docs")?.take() else {
        return None;
    };
    let mut rems = IndexMap::new();
    for rem in docs {
        let id = string(&rem["_id"])?.into_owned();
        let lists = ["key", "value", "children"].map(|name| &rem[name]);
        if lists
            .iter()
            .any(|list| !list.is_null() && parts(list).is_none())
        {
            return None;
        }
        rems.insert(id, rem);
    }
    Some(rems)
}

/// None if this is no list or has nothing in one of its places.
fn parts(list: &Value) -> Option<&[Value]> {
    let list = list.as_array()?.as_slice();
    (!list.contains(&Value::Null)).then_some(list)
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

/// What counts as yes in JavaScript.
fn is_set(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(is_set) => *is_set,
        Value::String(text) => !text.is_empty(),
        _ => true,
    }
}

/// The id of the rem that a part of a text refers to.
fn reference(part: &Value) -> Option<Cow<'_, str>> {
    let is_reference = part["i"] == "q";
    string(&part["_id"]).filter(|id| is_reference && !id.is_empty())
}

fn parent(rem: &Value) -> Option<Cow<'_, str>> {
    string(&rem["parent"]).filter(|id| !id.is_empty())
}

fn rem_id(id: &str) -> String {
    let mut safe = "rn-".to_owned();
    for unit in id.encode_utf16() {
        match u8::try_from(unit).map(char::from) {
            Ok(c) if c == '-' || c.is_ascii_alphanumeric() => safe.push(c),
            _ => safe += &format!("-{unit}"),
        }
    }
    safe
}

struct Note {
    path: String,
    /// The rem that is the title. The note of loose rems has none.
    rem: Option<String>,
    children: Vec<String>,
}

/// Rems that nothing contains become notes, or lines of one note if they contain nothing either.
struct Backup<'a> {
    name: &'a str,
    rems: &'a IndexMap<String, Value>,
    children: HashMap<&'a str, Vec<String>>,
    linked: HashSet<String>,
    written: HashSet<String>,
    /// The path in the export of the note that each rem is in.
    note_of: HashMap<String, String>,
    /// The files of the export.
    sources: &'a [String],
    files: &'a mut Files,
    names: HashMap<(String, usize), String>,
    unknown: usize,
    text_left: usize,
}

impl<'a> Backup<'a> {
    fn new(
        name: &'a str,
        rems: &'a IndexMap<String, Value>,
        sources: &'a [String],
        files: &'a mut Files,
    ) -> Self {
        let mut children: HashMap<&str, Vec<String>> = HashMap::new();
        for (id, rem) in rems {
            let ids = rem["children"].as_array().into_iter().flatten();
            let ids = ids.filter_map(string).map(Cow::into_owned);
            children.insert(id, ids.filter(|id| rems.contains_key(id)).collect());
        }
        let listed: HashSet<String> = children.values().flatten().cloned().collect();
        for (id, rem) in rems.iter().filter(|(id, _)| !listed.contains(*id)) {
            if let Some(parent) = parent(rem)
                && let Some(siblings) = children.get_mut(&*parent)
            {
                siblings.push(id.clone());
            }
        }
        let texts = rems.values().flat_map(|rem| [&rem["key"], &rem["value"]]);
        let parts = texts.filter_map(Value::as_array).flatten();
        Self {
            name,
            rems,
            children,
            linked: parts.filter_map(reference).map(Cow::into_owned).collect(),
            written: HashSet::new(),
            note_of: HashMap::new(),
            sources,
            files,
            names: HashMap::new(),
            unknown: 0,
            text_left: MAX_TEXT,
        }
    }

    /// None if the rems contain each other so often that the text gets too long.
    fn convert(mut self, plan: &mut ImportPlan) -> Option<()> {
        let notes = self.notes()?;
        let mut planned_files = Vec::new();
        for note in &notes {
            let mut lines = Vec::new();
            let mut title = "Loose rems".to_owned();
            let mut is_linked = false;
            if let Some(id) = &note.rem {
                let rem = &self.rems[id];
                let is_filled = rem["value"]
                    .as_array()
                    .is_some_and(|value| !value.is_empty());
                let mut key = rem["key"].as_array().into_iter().flatten();
                // The title has only the text of the rem.
                if is_filled || key.any(|part| part["i"] == "i") {
                    lines.push(self.line(id)?);
                }
                title = literal(&self.plain(id, 0)?);
                is_linked = self.linked.contains(id);
            }
            self.outline(&note.children, &mut lines)?;
            if lines.is_empty() && (note.rem.is_none() || title.is_empty() && !is_linked) {
                continue;
            }
            let title = if title.is_empty() { "Untitled" } else { &title };
            let mut content = format!("# {title}\n");
            if !lines.is_empty() {
                content += &format!("\n{}\n", lines.join("\n"));
            }
            planned_files.push(planned(self.files.path(&note.path), content));
        }
        plan.files.extend(planned_files);
        let (name, lost) = (self.name, self.rems.len() - self.note_of.len());
        if lost > 0 {
            plan.warnings.push(format!(
                "{lost} rems of {name} belong to no document and are missing."
            ));
        }
        if self.unknown > 0 {
            plan.warnings.push(format!("{} places of {name} have content that {} does not know, like a portal. It is missing.", self.unknown, app_name()));
        }
        Some(())
    }

    /// Gives every note its file, and every rem its note.
    fn notes(&mut self) -> Option<Vec<Note>> {
        let mut notes = Vec::new();
        let mut loose = Vec::new();
        for (id, rem) in self.rems {
            if parent(rem).is_some_and(|parent| self.rems.contains_key(&*parent)) {
                continue;
            }
            let children = self.children[&**id].clone();
            if children.is_empty() {
                loose.push(id.clone());
                continue;
            }
            let path = self.note_path(id);
            let title = self.plain(id, 0)?.replace('/', "-");
            let title = if title.is_empty() { "Untitled" } else { &title };
            self.files.add(&path, &format!("{title}.md"));
            notes.push(Note {
                path,
                rem: Some(id.clone()),
                children,
            });
        }
        if !loose.is_empty() {
            self.files.add(self.name, "Loose rems.md");
            notes.push(Note {
                path: self.name.to_owned(),
                rem: None,
                children: loose,
            });
        }
        for note in &notes {
            if let Some(id) = &note.rem {
                self.note_of.insert(id.clone(), note.path.clone());
            }
            let mut ids = note.children.clone();
            while let Some(id) = ids.pop() {
                if !self.note_of.contains_key(&id) {
                    ids.extend_from_slice(&self.children[&*id]);
                    self.note_of.insert(id, note.path.clone());
                }
            }
        }
        Some(notes)
    }

    fn note_path(&self, id: &str) -> String {
        format!("{}#{id}", self.name)
    }

    /// The rems and those below them as list items, each only once in the export.
    fn outline(&mut self, ids: &[String], lines: &mut Vec<String>) -> Option<()> {
        let mut left: Vec<(String, usize)> = ids.iter().rev().map(|id| (id.clone(), 0)).collect();
        while let Some((id, depth)) = left.pop() {
            if !self.written.insert(id.clone()) {
                continue;
            }
            let line = self.line(&id)?;
            let children = &self.children[&*id];
            if line != "-" || !children.is_empty() {
                lines.push(format!("{}{line}", "  ".repeat(depth)));
            }
            left.extend(children.iter().rev().map(|id| (id.clone(), depth + 1)));
            self.spend(2 * depth + line.len())?;
        }
        Some(())
    }

    fn line(&mut self, id: &str) -> Option<String> {
        let rem = &self.rems[id];
        let front = self.rich_text(&rem["key"])?;
        let back = self.rich_text(&rem["value"])?;
        let delimiter = match string(&rem["type"]).as_deref() {
            Some("1") => "::",
            Some("2") => ";;",
            _ => ">>",
        };
        let mut line = format!("- {front}");
        if !back.is_empty() {
            line += &format!(" {delimiter} {back}");
        }
        if self.linked.contains(id) {
            line += &format!(" ^{}", rem_id(id));
        }
        Some(trim_end(&line).to_owned())
    }

    /// The text of a rem without its format. Rems can name each other, so a name in it is shortened
    /// and ends after five.
    fn plain(&mut self, id: &str, depth: usize) -> Option<String> {
        let place = (id.to_owned(), depth);
        if let Some(name) = self.names.get(&place) {
            return Some(name.clone());
        }
        let mut text = String::new();
        let key = self.rems.get(id).and_then(|rem| rem["key"].as_array());
        for part in key.into_iter().flatten() {
            text += &match (string(part), reference(part)) {
                (Some(text), _) => text,
                (_, Some(id)) if depth < MAX_DEPTH => {
                    shortened(&self.plain(&id, depth + 1)?, 200).into()
                }
                (_, Some(_)) => Cow::default(),
                _ => string(&part["text"]).unwrap_or_default(),
            };
        }
        self.spend(text.len() + 1)?;
        let words = text.split(is_space).filter(|word| !word.is_empty());
        let name = words.collect::<Vec<_>>().join(" ");
        self.names.insert(place, name.clone());
        Some(name)
    }

    fn link(&mut self, id: &str, part: &Value) -> Option<String> {
        let name = self.plain(id, 0)?;
        let Some(path) = self.note_of.get(id) else {
            let deleted = match name.is_empty() {
                true => self.rich_text(&part["textOfDeletedRem"])?,
                false => format!("[[{name}]]"),
            };
            return Some(if deleted.is_empty() {
                format!("[[{id}]]")
            } else {
                deleted
            });
        };
        let mut target = self.files.link(self.files.find(path).unwrap_or(path));
        if *path != self.note_path(id) {
            target += &format!("#^{}", rem_id(id));
        }
        Some(wikilink(&target, &name, false))
    }

    fn media(&self, url: &str) -> String {
        let Some(file) = url.strip_prefix(LOCAL_FILE) else {
            return format!("![]({url})");
        };
        let is_file = |source: &&String| {
            let before = source.strip_suffix(file);
            before.is_some_and(|before| before.is_empty() || before.ends_with('/'))
        };
        let mut found = self.sources.iter().filter(is_file);
        match found.find_map(|source| self.files.find(source)) {
            Some(target) => wikilink(&self.files.link(target), "", true),
            None => format!("![]({file})"),
        }
    }

    /// Rich text is a list of strings and objects.
    fn rich_text(&mut self, content: &Value) -> Option<String> {
        let parts = parts(content).unwrap_or_default();
        let cloze_of = |part: &Value| {
            string(&part["cId"])
                .filter(|id| !id.is_empty())
                .map(Cow::into_owned)
        };
        let clozes: Vec<String> = parts.iter().filter_map(cloze_of).collect();
        let groups: IndexSet<&String> = clozes.iter().collect();
        let mut text = String::new();
        for part in parts {
            if let Some(plain) = string(part) {
                text += &literal(&plain);
                continue;
            }
            let hide = |text: String| match cloze_of(part).and_then(|id| groups.get_index_of(&id)) {
                Some(i) if groups.len() < clozes.len() => format!("{{{{c{}::{text}}}}}", i + 1),
                Some(_) => format!("{{{{{text}}}}}"),
                None => text,
            };
            let kind = part["i"].as_str().unwrap_or_default();
            let content = string(&part["text"]);
            if let Some(id) = reference(part) {
                text += &hide(self.link(&id, part)?);
            } else if let Some(url) = part["url"].as_str().filter(|url| !url.is_empty()) {
                text += &hide(match kind == "i" || url.starts_with(LOCAL_FILE) {
                    true => self.media(url),
                    false => format!("[{}]({url})", content.as_deref().unwrap_or(kind)),
                });
            } else if kind != "s" {
                // An `s` is the delimiter between front and back.
                self.unknown += usize::from(part.get("text").is_none());
                let content = content.unwrap_or_default();
                text += &formatted(&content, kind, part, hide);
            }
        }
        self.spend(text.len() + 1)?;
        Some(trim(&one_line(&text)).to_owned())
    }

    fn spend(&mut self, text: usize) -> Option<()> {
        self.text_left = self.text_left.checked_sub(text)?;
        Some(())
    }
}

/// Spaces next to the marks would show them as text.
fn formatted(text: &str, kind: &str, part: &Value, hide: impl Fn(String) -> String) -> String {
    let start = trim_start(text);
    let inner = trim_end(start);
    if inner.is_empty() {
        return text.to_owned();
    }
    let mut marked = if kind == "x" {
        format!("${inner}$")
    } else if is_set(&part["code"]) || is_set(&part["q"]) {
        format!("`{inner}`")
    } else {
        literal(inner)
    };
    if is_set(&part["b"]) {
        marked = format!("**{marked}**");
    }
    if is_set(&part["l"]) {
        marked = format!("*{marked}*");
    }
    if let Some(url) = part["iUrl"].as_str().filter(|url| !url.is_empty()) {
        marked = format!("[{marked}]({url})");
    }
    let before = &text[..text.len() - start.len()];
    format!("{before}{}{}", hide(marked), &start[inner.len()..])
}

/// Line breaks and the spaces next to them become one space.
fn one_line(text: &str) -> String {
    let mut line = String::new();
    let mut rest = text;
    while let Some(at) = rest.find('\n') {
        line += trim_end(&rest[..at]);
        line.push(' ');
        rest = trim_start(&rest[at..]);
    }
    line + rest
}
