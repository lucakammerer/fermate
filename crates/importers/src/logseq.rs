use std::collections::HashMap;

use fermate_core::markdown::{is_space, strip_extension, trim, trim_end, trim_start};
use fermate_core::plan::ImportPlan;
use serde_json::Value;

use crate::source::Files;
use crate::text::{
    convert_tags, decode_uri_component, is_line_end, is_reserved, is_word, replace_enclosed, text,
};
use crate::{is_note, planned};

/// The path of a page without its extension by the ids of the blocks in it.
type Refs = HashMap<String, String>;

pub fn import(files: Files, into: &str) -> ImportPlan {
    let mut plan = ImportPlan::default();
    let mut refs = Refs::new();
    for (path, data) in &files {
        let Some(page) = page_path(path) else {
            continue;
        };
        for line in text(data).split(is_line_end) {
            let id = trim_start(line).strip_prefix("id:: ").and_then(uuid);
            if let Some((id, rest)) = id
                && trim(rest).is_empty()
            {
                refs.insert(id.to_owned(), page.clone());
            }
        }
    }
    for (path, data) in files {
        if path.starts_with("logseq/") {
            continue;
        }
        if let Some(page) = page_path(&path) {
            let content = convert(&text(&data), &refs);
            plan.files
                .push(planned(into, &format!("{page}.md"), content));
        } else if path.starts_with("assets/") {
            plan.files.push(planned(into, &path, data));
        } else if strip_extension(&path, "org").is_some() {
            plan.warnings.push(format!("Skipped org-mode file {path}"));
        } else if is_note(&path) {
            plan.files
                .push(planned(into, &path, convert(&text(&data), &refs)));
        }
    }
    if plan.files.is_empty() {
        plan.warnings.push("No Logseq pages found. Point the importer at the graph folder that contains pages/ and journals/.".to_owned());
    }
    plan
}

/// Where a page goes, without the extension. None for other files.
fn page_path(path: &str) -> Option<String> {
    let page = strip_extension(path, "md").or_else(|| strip_extension(path, "markdown"))?;
    let (folder, name) = page.split_once('/')?;
    let is_page = ["pages", "journals"]
        .iter()
        .any(|pages| folder.eq_ignore_ascii_case(pages));
    if !is_page || name.is_empty() || name.contains(is_line_end) {
        return None;
    }
    let name = name
        .replace("%2F", "/")
        .replace("%2f", "/")
        .replace("___", "/");
    // Names with a literal % stay.
    let mut name = decode_uri_component(&name).unwrap_or(name);
    if folder == "journals" {
        let digits_as_zeros = name.replace(|c: char| c.is_ascii_digit(), "0");
        if digits_as_zeros == "0000_00_00" {
            name = name.replace('_', "-");
        }
        name = format!("Journal/{name}");
    }
    Some(name.replace(is_reserved, "-"))
}

/// The id at the start of a text and what follows.
fn uuid(text: &str) -> Option<(&str, &str)> {
    let (id, rest) = text.split_at_checked(36)?;
    let is_id = id
        .bytes()
        .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f' | b'-'));
    is_id.then_some((id, rest))
}

fn block_id(uuid: &str) -> String {
    let id: Vec<u16> = uuid.replace('-', "").encode_utf16().collect();
    let end = &id[id.len().saturating_sub(12)..];
    format!("lq-{}", String::from_utf16_lossy(end))
}

/// The indentation, the name and the value of a line like `  name:: value`.
fn property(line: &str) -> Option<(&str, &str, &str)> {
    let start = trim_start(line);
    let (name, value) = start.split_once("::")?;
    let is_name = name.starts_with(|c: char| c.is_ascii_alphabetic())
        && name.chars().all(|c| c == '-' || is_word(c));
    let value = value.strip_prefix(' ').unwrap_or(value);
    let indent = &line[..line.len() - start.len()];
    (is_name && !value.contains(is_line_end)).then_some((indent, name, value))
}

fn is_dropped(name: &str) -> bool {
    matches!(name, "collapsed" | "heading" | "background-color")
        || name.strip_prefix("card-").is_some_and(|of| !of.is_empty())
}

fn frontmatter_value(value: &str) -> String {
    let quoted = |text: &str| Value::from(trim(text)).to_string();
    let links = links(value);
    if links.len() < 2 && !value.contains(',') {
        return quoted(links.first().unwrap_or(&value));
    }
    let values: Vec<String> = if links.is_empty() {
        value.split(',').map(quoted).collect()
    } else {
        links.into_iter().map(quoted).collect()
    };
    format!("[{}]", values.join(", "))
}

/// What `[[a b]]` and `#tag` name.
fn links(value: &str) -> Vec<&str> {
    let mut links = Vec::new();
    let mut rest = value;
    while let Some(at) = rest.find(['[', '#']) {
        rest = &rest[at..];
        let page = rest.strip_prefix("[[").and_then(|page| {
            let (page, end) = page.split_at(page.find(']')?);
            Some((page, end.strip_prefix("]]")?))
        });
        let tag = rest.strip_prefix('#');
        let tag = tag.map(|tag| tag.split_at(tag.find(is_space).unwrap_or(tag.len())));
        match page.or(tag).filter(|(link, _)| !link.is_empty()) {
            Some((link, after)) => {
                links.push(link);
                rest = after;
            }
            None => rest = &rest[1..],
        }
    }
    links
}

fn convert(source: &str, refs: &Refs) -> String {
    let source = source.replace("\r\n", "\n");
    let mut lines = source.split('\n').peekable();
    let mut properties = Vec::new();
    while let Some(("", name, value)) = lines.peek().and_then(|line| property(line)) {
        if !is_dropped(name) {
            let name = if name == "alias" { "aliases" } else { name };
            properties.push(format!("{name}: {}\n", frontmatter_value(value)));
        }
        lines.next();
    }
    let mut body: Vec<String> = Vec::new();
    for line in lines {
        match (property(line), body.last_mut()) {
            (Some((_, "id", id)), Some(block)) => *block += &format!(" ^{}", block_id(trim(id))),
            (Some((_, name, _)), Some(_)) if is_dropped(name) => {}
            (Some((indent, name, value)), Some(_)) => {
                body.push(format!("{indent}{name}: {value}"));
            }
            _ => body.push(line.to_owned()),
        }
    }

    let body = body.join("\n");
    let link = |id: &str| {
        let page = refs.get(id).map_or("", String::as_str);
        format!("[[{page}#^{}]]", block_id(id))
    };
    let body = replace_ids(&body, "{{embed ((", "))}}", |id| format!("!{}", link(id)));
    let body = replace_enclosed(&body, "{{embed [[", "]]}}", |page| format!("![[{page}]]"));
    let body = replace_ids(&body, "((", "))", link);
    let body = replace_enclosed(&body, "{{cloze", "}}", |cloze| {
        format!("{{{{{}}}}}", cloze_text(cloze))
    });
    let body = convert_tags(&body);
    let body = edit_items(&body, task);
    let body = edit_items(&body, card);
    let frontmatter = match properties.is_empty() {
        true => String::new(),
        false => format!("---\n{}---\n", properties.concat()),
    };
    format!("{frontmatter}{}\n", body.trim_end_matches('\n'))
}

fn replace_ids(
    text: &str,
    open: &str,
    close: &str,
    replacement: impl Fn(&str) -> String,
) -> String {
    let mut replaced = String::new();
    let mut rest = text;
    while let Some(start) = rest.find(open) {
        replaced += &rest[..start];
        let found = uuid(&rest[start + open.len()..]);
        if let Some((id, after)) = found.and_then(|(id, end)| Some((id, end.strip_prefix(close)?)))
        {
            replaced += &replacement(id);
            rest = after;
        } else {
            replaced += &open[..1];
            rest = &rest[start + 1..];
        }
    }
    replaced + rest
}

/// What `{{cloze: text}}` hides. The colon and the space can be missing, or be all there is.
fn cloze_text(cloze: &str) -> &str {
    let text = cloze.strip_prefix(':').unwrap_or(cloze);
    let text = text.strip_prefix(' ').unwrap_or(text);
    if text.is_empty() {
        &cloze[cloze.len() - 1..]
    } else {
        text
    }
}

/// `edit` gets the rest of the note from the text of a list item. It returns the new text and the
/// length of the old one.
fn edit_items(note: &str, edit: fn(&str) -> Option<(String, usize)>) -> String {
    let mut edited = String::new();
    let mut done = 0;
    let mut line_start = 0;
    for line in note.split_inclusive(is_line_end) {
        let start = line_start;
        line_start += line.len();
        let Some(item) = trim_start(line).strip_prefix(['-', '*', '+']) else {
            continue;
        };
        // The text can start some lines below.
        let after = &note[line_start - item.len()..];
        let text = trim_start(after);
        if start < done || text.len() == after.len() {
            continue;
        }
        if let Some((new, len)) = edit(text) {
            let at = note.len() - text.len();
            edited += &note[done..at];
            edited += &new;
            done = at + len;
        }
    }
    edited + &note[done..]
}

fn task(item: &str) -> Option<(String, usize)> {
    const WORDS: [(&str, &str); 5] = [
        ("TODO ", "[ ] "),
        ("LATER ", "[ ] "),
        ("NOW ", "[ ] "),
        ("DOING ", "[ ] "),
        ("DONE ", "[x] "),
    ];
    let (word, done) = WORDS.iter().find(|(word, _)| item.starts_with(word))?;
    Some(((*done).to_owned(), word.len()))
}

/// The front of a card has the tag `#card`, its back are the items below.
fn card(item: &str) -> Option<(String, usize)> {
    const TAG: &str = "#card";
    let is_tag = |at: &usize| {
        let after = item[*at..].strip_prefix(TAG);
        after.is_some_and(|after| !after.starts_with(is_word))
    };
    let line = item.split(is_line_end).next().unwrap_or(item);
    let on_line = line.match_indices(TAG).map(|(at, _)| at).find(is_tag);
    let below = || Some(item.len() - trim_start(&item[line.len()..]).len()).filter(is_tag);
    let at = on_line.or_else(below)?;
    let after = item[at + TAG.len()..].split(is_line_end).next()?;
    let text = format!("{}{after}", trim_end(&item[..at]));
    let id = trailing_id(trim_end(&text)).map(|at| &trim_end(&text)[at..]);
    let front = trim_end(trailing_id(&text).map_or(&text, |at| &text[..at]));
    let has_card = [">>", "<<", "<>", "::", ";;", "{{"]
        .iter()
        .any(|syntax| front.contains(syntax));
    let delimiter = if has_card { "" } else { " >>>" };
    let id = id.map_or_else(String::new, |id| format!(" {id}"));
    Some((
        format!("{front}{delimiter}{id}"),
        at + TAG.len() + after.len(),
    ))
}

/// Where the id of the block starts, if the text ends with one.
fn trailing_id(text: &str) -> Option<usize> {
    let (before, id) = text.rsplit_once('^')?;
    let is_id = !id.is_empty() && id.chars().all(|c| c == '-' || is_word(c));
    (is_id && before.ends_with(is_space)).then_some(before.len())
}
