use std::collections::HashMap;

use fermate_core::cards::find_delimiter;
use fermate_core::import::{Files, file_name, stem};
use fermate_core::markdown::{is_space, strip_extension, trim, trim_end};
use fermate_core::plan::ImportPlan;

use crate::links::{INLINE, frontmatter, outside_code, relink};
use crate::source::{Exported, read_text, sorted};
use crate::text::{is_line_end, is_word, quoted};
use crate::{is_note, planned, with_extension};

type Table = Vec<Vec<String>>;

pub fn import(mut sources: Exported, into: &str) -> ImportPlan {
    let mut plan = ImportPlan::default();
    let mut files = Files::new(into);
    let paths = sorted(&sources);
    let is_csv = |path: &str| strip_extension(path, "csv").is_some();
    for path in paths.iter().filter(|path| !is_csv(path)) {
        files.add(path, &as_markdown(&without_ids(path), "markdown"));
    }
    // The head of the table that the pages of a folder are the rows of.
    let mut heads: HashMap<String, Option<Vec<String>>> = HashMap::new();
    for path in paths.iter().filter(|path| is_csv(path)) {
        let folder = without_all(path);
        // The other CSV of a database only has what its current view shows.
        let all = format!("{folder}_all.csv");
        if *path != all && sources.contains_key(&all) {
            continue;
        }
        let is_all = path.len() > folder.len() + ".csv".len();
        let view = if is_all {
            format!("{folder}.csv")
        } else {
            path.clone()
        };
        let data = std::mem::take(&mut sources[path]);
        let target = without_ids(&view);
        let note = as_markdown(&target, "csv");
        let csv = read_text(path, &data, &mut plan);
        let target = match &csv {
            None => target,
            Some(_) if files.has(&note) => format!("{} table.md", stem(&note)),
            Some(_) => note.clone(),
        };
        files.add(path, &target);
        files.alias(&view, path);
        let Some(csv) = csv else {
            plan.files.push(planned(files.path(path), data));
            continue;
        };
        let table = csv_rows(&csv);
        plan.files.push(planned(
            files.path(path),
            table_note(stem(file_name(&note)), &table),
        ));
        // Newer exports leave the id out of the names of folders.
        for folder in [without_id(folder), folder.to_owned()] {
            heads.insert(folder, table.first().cloned());
        }
    }
    for path in paths.iter().filter(|path| !is_csv(path)) {
        let data = std::mem::take(&mut sources[path]);
        let text = if is_note(path) {
            read_text(path, &data, &mut plan)
        } else {
            None
        };
        let folder = path.rsplit_once('/').map_or("", |(folder, _)| folder);
        let head = heads.get(folder).and_then(Option::as_deref);
        let content = match text {
            Some(page) => convert_page(path, &page, &files, head).into_bytes(),
            None => data,
        };
        plan.files.push(planned(files.path(path), content));
    }
    let is_html = |path: &String| strip_extension(path, "html").is_some();
    if paths.iter().any(is_html) && !paths.iter().any(|path| is_note(path)) {
        plan.warnings.push("This is a HTML export, its pages do not become notes. Export it again in Notion as \"Markdown & CSV\".".to_owned());
    }
    plan
}

/// The path of a CSV without its extension and `_all`.
fn without_all(path: &str) -> &str {
    let name = strip_extension(path, "csv").unwrap_or(path);
    let all = name.len().checked_sub("_all".len());
    match all.and_then(|at| name.split_at_checked(at)) {
        Some((name, end)) if end.eq_ignore_ascii_case("_all") => name,
        _ => name,
    }
}

fn as_markdown(path: &str, extension: &str) -> String {
    with_extension(path, extension, ".md").unwrap_or_else(|| path.to_owned())
}

/// Notion adds an id to the name of every page and folder.
fn without_ids(path: &str) -> String {
    let names = path.split('/').map(|name| {
        let name = without_id(name);
        let is_extension = |end: &str| !end.is_empty() && end.chars().all(is_word);
        match name.strip_prefix('.') {
            Some(end) if is_extension(end) => format!("Untitled{name}"),
            _ => name,
        }
    });
    names.collect::<Vec<_>>().join("/")
}

/// The path without the id of its last name.
fn without_id(path: &str) -> String {
    let (name, extension) = match path.rsplit_once('.') {
        Some((name, end)) if !end.is_empty() && !end.contains('/') => path.split_at(name.len()),
        _ => (path, ""),
    };
    match (before_id(name), before_id(path)) {
        (Some(name), _) => format!("{name}{extension}"),
        (None, short) => short.unwrap_or(path).to_owned(),
    }
}

fn before_id(name: &str) -> Option<&str> {
    let (name, id) = name.split_at_checked(name.len().checked_sub(32)?)?;
    let is_id = name.ends_with(is_space) && id.bytes().all(|b| b.is_ascii_hexdigit());
    is_id.then(|| trim_end(name))
}

fn convert_page(path: &str, page: &str, files: &Files, columns: Option<&[String]>) -> String {
    outside_code(&page.replace("\r\n", "\n"), |page| {
        let body = relink(path, page, files);
        with_frontmatter(&body, columns).unwrap_or(body)
    })
}

/// None for a page without properties below its title.
fn with_frontmatter(page: &str, columns: Option<&[String]>) -> Option<String> {
    let (title, rest) = page.split_once('\n')?;
    let rest = rest.trim_start_matches('\n');
    if !title.starts_with("# ") || rest.is_empty() {
        return None;
    }
    let (lines, rest) = rest.split_once("\n\n").unwrap_or((rest, ""));
    let lines = lines.strip_suffix('\n').unwrap_or(lines).split('\n');
    let properties: Vec<_> = lines
        .map(|line| property(line, columns))
        .collect::<Option<_>>()?;
    let rest = rest.trim_start_matches('\n');
    let gap = if rest.is_empty() { "" } else { "\n" };
    Some(format!("{}{title}\n{gap}{rest}", frontmatter(&properties)))
}

/// A database page starts with its properties. Without the database it can also be a normal first
/// paragraph.
fn property(line: &str, columns: Option<&[String]>) -> Option<(String, String)> {
    let (name, value) = line.split_once(':')?;
    let value = value.strip_prefix(' ')?;
    let is_text = |c: char| !is_space(c);
    let is_line = name.starts_with(|c| is_text(c) && !matches!(c, '#' | '>' | '|' | '-'))
        && name.encode_utf16().count() <= 41
        && value.starts_with(is_text)
        && !value.contains(is_line_end);
    let is_property = match columns {
        Some(columns) => columns.iter().any(|column| column == trim(name)),
        None => !value.ends_with(['.', '!', '?']) && !value.contains("**") && !value.contains('$'),
    };
    if !is_line || !is_property || value.contains(INLINE) || find_delimiter(value).is_some() {
        return None;
    }
    let words = trim(name)
        .to_lowercase()
        .split(is_space)
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join("_");
    Some((words, quoted(trim(value))))
}

fn table_note(title: &str, table: &Table) -> String {
    let Some((head, rows)) = table.split_first() else {
        return format!("# {title}\n");
    };
    let line = |cells: Vec<String>| format!("| {} |\n", cells.join(" | "));
    let escaped = |cell: &String| {
        let cell = cell.replace('|', "\\|").replace("\r\n", " ");
        cell.replace(['\n', '\r'], " ")
    };
    let mut note = format!("# {title}\n\n");
    note += &line(head.iter().map(escaped).collect());
    note += &line(vec!["---".to_owned(); head.len()]);
    for row in rows {
        let cells = (0..head.len()).map(|i| row.get(i).map(escaped).unwrap_or_default());
        note += &line(cells.collect());
    }
    note
}

fn csv_rows(csv: &str) -> Table {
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
