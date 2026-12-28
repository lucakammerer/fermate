use std::collections::HashSet;

use fermate_core::cards::find_delimiter;
use fermate_core::markdown::{is_space, strip_extension, trim, trim_end};
use fermate_core::plan::ImportPlan;
use serde_json::Value;

use crate::source::Files;
use crate::text::{decode_uri_component, is_reserved, squeeze_blank_lines, text, without_mark};
use crate::{is_note, planned, with_extension};

pub fn import(files: Files, into: &str) -> ImportPlan {
    let mut plan = ImportPlan::default();
    let notes = files.keys().filter(|path| is_note(path));
    let notes: HashSet<String> = notes.map(|path| without_ids(path)).collect();
    for (path, data) in files {
        let target = without_ids(&path);
        if is_note(&path) {
            let page = convert_page(&path, &text(&data));
            plan.files.push(planned(into, &target, page));
        } else if let Some(table) = strip_extension(&path, "csv") {
            // The same database without its filter, next to the one that the page shows.
            if table.to_ascii_lowercase().ends_with("_all") {
                continue;
            }
            let note = with_extension(&target, "csv", ".md").unwrap_or(target);
            let table = table_note(base(&note), &text(&data));
            let name = match notes.contains(&note) {
                true => with_extension(&note, "md", " table.md").unwrap_or(note),
                false => note,
            };
            plan.files.push(planned(into, &name, table));
        } else {
            plan.files.push(planned(into, &target, data));
        }
    }
    plan
}

/// Notion adds an id to the name of every page and folder.
fn without_ids(path: &str) -> String {
    let names = path.split('/').map(|name| {
        let (stem, extension) = match name.rsplit_once('.') {
            Some((stem, end)) if !end.is_empty() => name.split_at(stem.len()),
            _ => (name, ""),
        };
        let name = match (without_id(stem), without_id(name)) {
            (Some(stem), _) => format!("{stem}{extension}"),
            (None, short) => short.unwrap_or(name).to_owned(),
        };
        trim(&name.replace(is_reserved, "-")).to_owned()
    });
    names.collect::<Vec<_>>().join("/")
}

fn without_id(name: &str) -> Option<&str> {
    let (name, id) = name.split_at_checked(name.len().checked_sub(32)?)?;
    let is_id = name.ends_with(is_space) && id.bytes().all(|b| b.is_ascii_hexdigit());
    is_id.then(|| trim_end(name))
}

/// The name of a note.
fn base(path: &str) -> &str {
    let name = file_name(path);
    strip_extension(name, "md").unwrap_or(name)
}

fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// The path that a link in the note `from` leads to.
fn resolve(from: &str, link: &str) -> String {
    let folder = &from[..from.len() - file_name(from).len()];
    let mut names = Vec::new();
    for name in format!("{folder}{link}").split('/') {
        match name {
            ".." => drop(names.pop()),
            "." => {}
            _ => names.push(name.to_owned()),
        }
    }
    names.join("/")
}

fn convert_page(path: &str, page: &str) -> String {
    let page = convert_links(path, &page.replace("\r\n", "\n"));
    let Some((title, rest)) = page
        .split_once('\n')
        .filter(|(title, _)| title.starts_with("# "))
    else {
        return page;
    };
    let mut lines = rest
        .split('\n')
        .skip_while(|line| line.is_empty())
        .peekable();
    let mut properties = String::new();
    while let Some((name, value)) = lines.peek().and_then(|line| property(line)) {
        let name: Vec<&str> = name
            .split(is_space)
            .filter(|part| !part.is_empty())
            .collect();
        let name = name.join("_").to_lowercase();
        properties += &format!("{name}: {}\n", Value::from(trim(value)));
        lines.next();
    }
    if properties.is_empty() {
        return page;
    }
    let lines: Vec<&str> = [title].into_iter().chain(lines).collect();
    let text = squeeze_blank_lines(&lines.join("\n"));
    format!("---\n{properties}---\n{text}")
}

/// A line like `Name: value`, unless it is a card.
fn property(line: &str) -> Option<(&str, &str)> {
    let (name, value) = line.split_once(':')?;
    let value = value.strip_prefix(' ')?;
    let is_text = |c: char| !is_space(c);
    let is_property = name.starts_with(|c| is_text(c) && !matches!(c, '#' | '>' | '|' | '-'))
        && name.encode_utf16().count() <= 41
        && value.starts_with(is_text)
        && find_delimiter(value).is_none();
    is_property.then_some((name, value))
}

/// Links to files become wikilinks.
fn convert_links(path: &str, page: &str) -> String {
    let mut converted = String::new();
    let mut rest = page;
    while let Some(start) = rest.find('[') {
        let Some(len) = rest[start..].find(']') else {
            break;
        };
        let end = start + len;
        let href = rest[end + 1..].strip_prefix('(').and_then(|href| {
            let stop = href.find(|c: char| c == ')' || is_space(c));
            let (href, after) = href.split_at(stop.unwrap_or(href.len()));
            (!href.is_empty()).then_some((href, after.strip_prefix(')')?))
        });
        let Some((href, after)) = href else {
            // No other bracket before `end` can start a link either.
            converted += &rest[..end];
            rest = &rest[end..];
            continue;
        };
        let is_embed = rest[..start].ends_with('!');
        match wikilink(path, &rest[start + 1..end], href, is_embed) {
            Some(link) => {
                converted += &rest[..start - usize::from(is_embed)];
                converted += &link;
            }
            None => converted += &rest[..rest.len() - after.len()],
        }
        rest = after;
    }
    converted + rest
}

/// None if the link leads to the web or into the page.
fn wikilink(path: &str, label: &str, href: &str, is_embed: bool) -> Option<String> {
    let is_url = href.split_once(':').is_some_and(|(scheme, _)| {
        !scheme.is_empty() && scheme.bytes().all(|b| b.is_ascii_alphabetic())
    });
    if is_url || href.starts_with('#') {
        return None;
    }
    let target = without_ids(&resolve(path, &decode_uri_component(href)?));
    if strip_extension(&target, "md").is_some() {
        let name = base(&target);
        return Some(if label.is_empty() || label == name {
            format!("[[{name}]]")
        } else {
            format!("[[{name}|{label}]]")
        });
    }
    if let Some(note) = with_extension(&target, "csv", ".md") {
        return Some(format!("[[{}]]", base(&note)));
    }
    let name = file_name(&target);
    Some(if is_embed {
        format!("![[{name}]]")
    } else {
        format!("[[{name}|{label}]]")
    })
}

fn table_note(title: &str, csv: &str) -> String {
    let rows = csv_rows(without_mark(csv));
    let Some((head, rows)) = rows.split_first() else {
        return format!("# {title}\n");
    };
    let line = |cells: Vec<String>| format!("| {} |\n", cells.join(" | "));
    let escaped = |cell: &String| cell.replace('|', "\\|").replace('\n', " ");
    let mut note = format!("# {title}\n\n");
    note += &line(head.iter().map(escaped).collect());
    note += &line(vec!["---".to_owned(); head.len()]);
    for row in rows {
        let cells = (0..head.len()).map(|i| row.get(i).map(escaped).unwrap_or_default());
        note += &line(cells.collect());
    }
    note
}

fn csv_rows(csv: &str) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut cell = String::new();
    let mut is_quoted = false;
    let mut chars = csv.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if is_quoted && chars.next_if_eq(&'"').is_some() => cell.push('"'),
            '"' => is_quoted = !is_quoted,
            _ if is_quoted => cell.push(c),
            ',' => row.push(std::mem::take(&mut cell)),
            '\n' | '\r' => {
                if c == '\r' {
                    chars.next_if_eq(&'\n');
                }
                row.push(std::mem::take(&mut cell));
                rows.push(std::mem::take(&mut row));
            }
            _ => cell.push(c),
        }
    }
    row.push(cell);
    rows.push(row);
    rows.retain(|row| row.iter().any(|cell| !trim(cell).is_empty()));
    rows
}
