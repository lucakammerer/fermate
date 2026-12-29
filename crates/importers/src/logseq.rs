use std::collections::HashMap;
use std::ops::Range;

use fermate_core::app_name;
use fermate_core::import::{Files, folded, literal, wikilink};
use fermate_core::markdown::{
    is_letter_or_number, is_space, mask_inline, strip_extension, trim, trim_end, trim_start,
};
use fermate_core::plan::ImportPlan;

use crate::links::{BLOCK, frontmatter, outside_code, relink};
use crate::source::{Exported, read_text, sorted};
use crate::text::{decode, decode_uri_component, is_line_end, is_word, quoted, replace_enclosed};
use crate::{is_note, planned, with_extension};

/// Around the id of a block that starts with code, which belongs behind the fence.
const ID: char = '\u{e003}';

const DAYS: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];
const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

struct Graph {
    files: Files,
    /// The file of each page by its name.
    pages: HashMap<String, String>,
    /// The file of each block that has an id.
    blocks: HashMap<String, String>,
}

/// Counts for the warnings.
#[derive(Default)]
struct Lost {
    schedules: usize,
    split: usize,
}

pub fn import(sources: Exported, into: &str) -> ImportPlan {
    let mut plan = ImportPlan::default();
    let config = sources.get("logseq/config.edn").map(|data| decode(data));
    let format = config.as_deref().and_then(title_format);
    let format = format.unwrap_or("MMM do, yyyy");
    let mut graph = Graph {
        files: Files::new(into),
        pages: HashMap::new(),
        blocks: HashMap::new(),
    };
    let mut notes = HashMap::new();
    let mut titles = Vec::new();
    let paths = sorted(&sources);
    for path in paths.clone() {
        if path.starts_with("logseq/") {
            continue;
        }
        if is_note(&path)
            && let Some(text) = read_text(&path, &sources[&path], &mut plan)
        {
            notes.insert(path.clone(), text);
        }
        let copied = |kind| format!("{path} is {kind} and is copied without changes.");
        if strip_extension(&path, "org").is_some() {
            plan.warnings.push(copied("an org-mode file"));
        }
        if path.starts_with("whiteboards/") {
            plan.warnings.push(copied("a whiteboard"));
        }
        let Some((is_journal, file)) = page_file(&path) else {
            let target = with_extension(&path, "markdown", ".md");
            graph.files.add(&path, target.as_ref().unwrap_or(&path));
            continue;
        };
        let name = decode_name(&file.replace("___", "/"));
        let day = if is_journal { day(&name) } else { None };
        let target = match &day {
            Some(day) => format!("Journal/{}.md", day.join("-")),
            None if is_journal => format!("Journal/{name}.md"),
            None => format!("{name}.md"),
        };
        graph.files.add(&path, &target);
        if let Some(title) = notes.get(&path).and_then(|note| page_title(note)) {
            titles.push((folded(title), path.clone()));
        }
        let name = day.map_or_else(|| name.clone(), |day| journal_title(format, day));
        graph.pages.insert(folded(&name), path);
    }
    graph.pages.extend(titles);
    for path in &paths {
        for id in notes
            .get(path)
            .map(|note| block_ids(note))
            .unwrap_or_default()
        {
            graph.blocks.insert(id.to_owned(), path.clone());
        }
    }

    let mut lost = Lost::default();
    let has_pages = !graph.pages.is_empty() || !notes.is_empty();
    for (path, data) in sources {
        if path.starts_with("logseq/") {
            continue;
        }
        let content = match notes.get(&path) {
            Some(note) => convert(&path, note, &graph, &mut lost).into_bytes(),
            None => data,
        };
        plan.files.push(planned(graph.files.path(&path), content));
    }
    let Lost { schedules, split } = lost;
    if schedules > 0 {
        plan.warnings.push(format!("{schedules} cards start again as new cards, because Logseq keeps no log of their reviews."));
    }
    if split > 0 {
        plan.warnings.push(format!("{split} cards have an empty line or code before their answer, so {} does not find the answer.", app_name()));
    }
    if !has_pages {
        plan.warnings.push("No Logseq pages found. Point the importer at the graph folder that contains pages/ and journals/.".to_owned());
    }
    plan
}

/// How the graph writes the titles of its journal pages.
fn title_format(config: &str) -> Option<&str> {
    const KEY: &str = ":journal/page-title-format";
    config.match_indices(KEY).find_map(|(at, _)| {
        let line = config[..at].rsplit(is_line_end).next()?;
        let value = &config[at + KEY.len()..];
        let format = trim_start(value).strip_prefix('"')?.split_once('"')?.0;
        let is_set = !line.contains(';') && value.starts_with(is_space) && !format.is_empty();
        is_set.then_some(format)
    })
}

/// Whether a page is one of the journal, and its name in the export.
fn page_file(path: &str) -> Option<(bool, &str)> {
    let page = strip_extension(path, "md").or_else(|| strip_extension(path, "markdown"))?;
    let (folder, name) = page.split_once('/')?;
    let is_journal = folder.eq_ignore_ascii_case("journals");
    let is_page = is_journal || folder.eq_ignore_ascii_case("pages");
    (is_page && !name.is_empty() && !name.contains(is_line_end)).then_some((is_journal, name))
}

/// Decodes `%3F`. What is no letter then stays.
fn decode_name(name: &str) -> String {
    let is_code = |text: &str| {
        let mut bytes = text.bytes();
        bytes.next() == Some(b'%')
            && bytes.by_ref().take(2).filter(u8::is_ascii_hexdigit).count() == 2
    };
    let mut decoded = String::new();
    let mut rest = name;
    while let Some(at) = rest.find('%') {
        decoded += &rest[..at];
        rest = &rest[at..];
        let mut len = 0;
        while is_code(&rest[len..]) {
            len += 3;
        }
        let (codes, after) = rest.split_at(len.max(1));
        decoded += &decode_uri_component(codes).unwrap_or_else(|| codes.to_owned());
        rest = after;
    }
    decoded + rest
}

/// Year, month and day.
fn day(name: &str) -> Option<[&str; 3]> {
    let is_day = name.len() == 10
        && name.bytes().enumerate().all(|(i, b)| match i {
            4 | 7 => matches!(b, b'_' | b'-'),
            _ => b.is_ascii_digit(),
        });
    is_day.then(|| [&name[..4], &name[5..7], &name[8..]])
}

/// The title of a day in a format like `EEE, dd.MM.yyyy`.
fn journal_title(format: &str, [year, month, day]: [&str; 3]) -> String {
    let number = |digits: &str| digits.parse::<usize>().unwrap_or_default();
    let (m, d) = (number(month), number(day));
    let month_name = m
        .checked_sub(1)
        .and_then(|m| MONTHS.get(m))
        .copied()
        .unwrap_or_default();
    let weekday = weekday(number(year), m, d);
    let ending = match (d, d % 10) {
        (11..=13, _) => "th",
        (_, 1) => "st",
        (_, 2) => "nd",
        (_, 3) => "rd",
        _ => "th",
    };
    let mut title = String::new();
    let mut rest = format;
    while let Some(c) = rest.chars().next() {
        if let Some((quoted, after)) = rest
            .strip_prefix('\'')
            .and_then(|text| text.split_once('\''))
        {
            title += quoted;
            rest = after;
            continue;
        }
        let same = rest.len() - rest.trim_start_matches(c).len();
        let (len, part) = match (c, same) {
            ('y', 4..) => (4, year.to_owned()),
            ('y', 2..) => (2, year[2..].to_owned()),
            ('M', 4..) => (4, month_name.to_owned()),
            ('M', 3) => (3, month_name.chars().take(3).collect()),
            ('M', 2) => (2, month.to_owned()),
            ('M', _) => (1, m.to_string()),
            ('d', _) if rest.starts_with("do") => (2, format!("{d}{ending}")),
            ('d', 2..) => (2, day.to_owned()),
            ('d', _) => (1, d.to_string()),
            ('E', 4..) => (4, weekday.to_owned()),
            ('E', len) => (len, weekday[..3].to_owned()),
            _ => (c.len_utf8(), c.to_string()),
        };
        title += &part;
        rest = &rest[len..];
    }
    title
}

/// Also of days that do not exist: the 31st of April is the 1st of May.
fn weekday(year: usize, month: usize, day: usize) -> &'static str {
    // JavaScript takes the years 0 to 99 for 1900 to 1999.
    let year = if year < 100 { year + 1900 } else { year };
    // March is the first month, so that the odd day comes last.
    let months = year * 12 + month + 12 - 3;
    let (year, month) = (months / 12 - 1, months % 12);
    let days = year * 365 + year / 4 - year / 100 + year / 400 + (month * 153 + 2) / 5 + day;
    DAYS[(days + 2) % 7]
}

/// The title that the properties of a page give it.
fn page_title(note: &str) -> Option<&str> {
    // Up to the first empty line.
    let mut end = note.len();
    for (at, _) in note.match_indices('\n') {
        let after = &note[at + 1..];
        let spaces = &after[..after.len() - trim_start(after).len()];
        if spaces.contains('\n') {
            end = at;
            break;
        }
    }
    let properties = &note[..end];
    properties.match_indices("title::").find_map(|(at, name)| {
        let before = &properties[..at];
        let is_start = before.is_empty() || before.ends_with(is_line_end);
        if !is_start && !before.strip_suffix(' ').is_some_and(ends_in_bullet) {
            return None;
        }
        let value = properties[at + name.len()..].split(is_line_end).next()?;
        (!value.is_empty()).then(|| value.trim_matches(' '))
    })
}

/// Whether a text is at the start of a line, or has only spaces in front of it there.
fn is_line_start(before: &str) -> bool {
    let start = trim_end(before);
    start.is_empty() || before[start.len()..].contains(is_line_end)
}

fn ends_in_bullet(before: &str) -> bool {
    let line = before.strip_suffix(['-', '*', '+']);
    line.is_some_and(is_line_start)
}

/// The ids that stand on a line of their own.
fn block_ids(note: &str) -> Vec<&str> {
    let ids = note.match_indices("id:: ").filter_map(|(at, name)| {
        let (id, rest) = uuid(&note[at + name.len()..])?;
        let rest = rest.split(is_line_end).next()?;
        let before = &note[..at];
        let item = trim_end(before);
        let has_line = is_line_start(before) || item.len() < before.len() && ends_in_bullet(item);
        let is_id = trim(rest).is_empty() && has_line;
        is_id.then_some(id)
    });
    ids.collect()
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

/// The name and the value of a line like `name:: value`.
fn property(line: &str) -> Option<(&str, &str)> {
    let (name, value) = line.split_once("::")?;
    let is_name =
        !name.is_empty() && !name.contains(|c| is_space(c) || ":#[](){}\"'`,".contains(c));
    let has_gap = value.is_empty() || value.starts_with(' ');
    let value = value.trim_start_matches(' ');
    (is_name && has_gap && !value.contains(is_line_end)).then_some((name, value))
}

fn is_dropped(name: &str) -> bool {
    let is_kind = |start: &str, sign: char| {
        let rest = name.strip_prefix(start).filter(|rest| !rest.is_empty());
        rest.is_some_and(|rest| rest.chars().all(|c| c == '-' || c == sign || is_word(c)))
    };
    matches!(name, "id" | "collapsed" | "heading" | "background-color")
        || is_kind("card-", '-')
        || is_kind("logseq.", '.')
}

fn frontmatter_value(name: &str, value: &str) -> String {
    if !matches!(name, "tags" | "alias" | "aliases") && !is_list(value) {
        return quoted(trim(value));
    }
    let mut items = vec![String::new()];
    let mut rest = value;
    while let Some(c) = rest.chars().next() {
        let len = page_len(rest).unwrap_or(c.len_utf8());
        match items.last_mut() {
            Some(item) if c != ',' => *item += &rest[..len],
            _ => items.push(String::new()),
        }
        rest = &rest[len..];
    }
    let items: Vec<String> = items
        .iter()
        .map(|item| plain_item(item))
        .filter(|item| !item.is_empty())
        .map(quoted)
        .collect();
    match &items[..] {
        [item] => item.clone(),
        _ => format!("[{}]", items.join(", ")),
    }
}

/// The length of the `[[page]]` that a text starts with. The name can be empty.
fn page_len(text: &str) -> Option<usize> {
    let name = text.strip_prefix("[[")?;
    let len = name.find(']')?;
    name[len..].starts_with("]]").then_some(len + 4)
}

/// `[[a b]]`, `#[[a b]]` and `#tag` without their signs.
fn plain_item(item: &str) -> &str {
    let item = trim(item);
    let page = item.strip_prefix('#').unwrap_or(item).strip_prefix("[[");
    if let Some(page) = page.and_then(|page| page.strip_suffix("]]")) {
        return page;
    }
    let tag = item.strip_prefix('#');
    tag.filter(|tag| !tag.is_empty() && !tag.contains(is_space))
        .unwrap_or(item)
}

/// Whether a value has at least two pages or tags, and nothing else.
fn is_list(value: &str) -> bool {
    // `#[[a, b]]` is a page, `#[[a` can be a tag. So there can be two places to go on.
    let mut rests = vec![trim_start(value)];
    let mut count = 0;
    loop {
        let mut next = Vec::new();
        for rest in rests {
            let tag = rest.strip_prefix('#');
            let page = tag.unwrap_or(rest);
            if let Some(len) = page_len(page).filter(|len| *len > 4) {
                next.push(trim_start(&page[len..]));
            }
            if let Some(tag) = tag {
                let after = tag.trim_start_matches(|c| c != ',' && !is_space(c));
                if after.len() < tag.len() {
                    next.push(trim_start(after));
                }
            }
        }
        count += 1;
        if count > 1 && next.contains(&"") {
            return true;
        }
        next.dedup();
        rests = next
            .into_iter()
            .filter_map(|rest| rest.strip_prefix(',').map(trim_start))
            .collect();
        if rests.is_empty() {
            return false;
        }
    }
}

impl Graph {
    /// A link to a page, if the graph has it.
    fn page(&self, name: &str, label: &str, is_embed: bool) -> Option<String> {
        let name = trim(name);
        let target = self.files.find(self.pages.get(&folded(name))?)?;
        let link = self.files.link(target);
        let path = target.strip_suffix(".md").unwrap_or(target);
        let is_found = folded(path) == folded(name) && !link.contains('/');
        let label = if label.is_empty() { name } else { label };
        Some(wikilink(
            if is_found { name } else { &link },
            label,
            is_embed,
        ))
    }

    /// A link to a block, if the graph has it.
    fn block(&self, id: &str, label: &str, is_embed: bool) -> Option<String> {
        let target = self.files.find(self.blocks.get(id)?)?;
        let link = self.files.link(target);
        // With its namespace, as in Logseq.
        let path = target.strip_suffix(".md").unwrap_or(target);
        let path = if link.contains('/') { &link } else { path };
        Some(wikilink(
            &format!("{path}#^{}", block_id(id)),
            label,
            is_embed,
        ))
    }
}

/// Links, clozes, macros and tasks.
fn inline(path: &str, body: &str, graph: &Graph) -> String {
    let body = relink(path, &without_sizes(body), &graph.files);
    let body = replace_ids(&body, "{{embed ((", "))}}", |id| graph.block(id, "", true));
    let body = replace_enclosed(&body, "{{embed [[", "]]}}", |name| {
        graph
            .page(name, "", true)
            .unwrap_or_else(|| format!("![[{name}]]"))
    });
    let body = replace_labeled(&body, |label, after| {
        let (id, after) = uuid(after.strip_prefix("((")?)?;
        Some((graph.block(id, label, false)?, after.strip_prefix(")))")?))
    });
    let body = replace_ids(&body, "((", "))", |id| graph.block(id, "", false));
    let body = replace_labeled(&body, |label, after| {
        let (name, after) = after.strip_prefix("[[")?.split_once(']')?;
        let after = after.strip_prefix("])")?;
        if name.is_empty() || name.contains('\n') {
            return None;
        }
        let link = graph.page(name, label, false);
        Some((link.unwrap_or_else(|| wikilink(name, label, false)), after))
    });
    let body = replace_pages(&body, graph);
    let body = replace_clozes(&body);
    let body = replace_macros(&body);
    edit_items(&body, task)
}

/// `![a](b.png){:height 10}` without the size.
fn without_sizes(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find("](") {
        let (before, link) = rest.split_at(at + 2);
        out += before;
        rest = link;
        let size = link.find([')', '\n']).and_then(|end| {
            let size = link[end..].strip_prefix("){:")?;
            let len = size.find(['}', '\n'])?;
            Some((&link[..=end], size[len..].strip_prefix('}')?))
        });
        if let Some((link, after)) = size {
            out += link;
            rest = after;
        }
    }
    out + rest
}

fn replace_ids(
    text: &str,
    open: &str,
    close: &str,
    replacement: impl Fn(&str) -> Option<String>,
) -> String {
    let mut replaced = String::new();
    let mut rest = text;
    while let Some(start) = rest.find(open) {
        replaced += &rest[..start];
        let found = uuid(&rest[start + open.len()..]);
        let found = found.and_then(|(id, end)| Some((replacement(id)?, end.strip_prefix(close)?)));
        if let Some((link, after)) = found {
            replaced += &link;
            rest = after;
        } else {
            replaced += &open[..1];
            rest = &rest[start + 1..];
        }
    }
    replaced + rest
}

/// Replaces links like `[label](address)`. `link` gets the label and what follows the round
/// bracket, and returns the new link and what follows the old one.
fn replace_labeled<'a>(
    text: &'a str,
    link: impl Fn(&str, &'a str) -> Option<(String, &'a str)>,
) -> String {
    let mut replaced = String::new();
    let mut rest = text;
    while let Some(at) = rest.find('[') {
        replaced += &rest[..at];
        let inside = &rest[at + 1..];
        let end = inside.find([']', '\n']);
        let found = end.and_then(|end| link(&inside[..end], inside[end..].strip_prefix("](")?));
        if let Some((link, after)) = found {
            replaced += &link;
            rest = after;
        } else {
            replaced.push('[');
            rest = inside;
        }
    }
    replaced + rest
}

/// `[[page]]`, `#[[tag]]` and `#[[a b]]`, but no embeds.
fn replace_pages(text: &str, graph: &Graph) -> String {
    let mut replaced = String::new();
    let mut done = 0;
    let mut from = 0;
    while let Some(at) = text[from..].find("[[").map(|at| from + at) {
        from = at + 1;
        let before = |at: usize| text[done..at].chars().next_back();
        let is_embed = |at: usize| text[..at].ends_with('!');
        let is_tag = before(at) == Some('#') && !is_embed(at - 1);
        let name = &text[at + 2..];
        let end = name.find([']', '\n', '|']);
        let Some(name) = end
            .filter(|end| name[*end..].starts_with("]]"))
            .map(|end| &name[..end])
        else {
            continue;
        };
        if name.is_empty() || is_embed(at) {
            continue;
        }
        from = at + name.len() + 4;
        if name.eq_ignore_ascii_case("card") {
            continue;
        }
        let is_word = name
            .chars()
            .all(|c| is_letter_or_number(c) || matches!(c, '_' | '/' | '-'));
        let link = match is_tag && is_word {
            true => format!("#{name}"),
            false => graph
                .page(name, "", false)
                .unwrap_or_else(|| format!("[[{name}]]")),
        };
        replaced += &text[done..at - usize::from(is_tag)];
        replaced += &link;
        done = from;
    }
    replaced + &text[done..]
}

/// `{{cloze: text\\hint}}` as `{{text}} (hint)`.
fn replace_clozes(text: &str) -> String {
    const OPEN: &str = "{{cloze";
    let mut replaced = String::new();
    let mut rest = text;
    while let Some(at) = rest.find(OPEN) {
        let after = &rest[at + OPEN.len()..];
        let Some((hidden, end)) = cloze(after) else {
            replaced += &rest[..at + OPEN.len()];
            rest = after;
            continue;
        };
        // In a formula it starts a new line.
        let (hidden, hint) = match mask_inline(hidden).find(r"\\") {
            Some(at) => (&hidden[..at], trim(&hidden[at + 2..])),
            None => (hidden, ""),
        };
        replaced += &format!("{}{{{{{}}}}}", &rest[..at], trim(hidden));
        if !hint.is_empty() {
            replaced += &format!(" ({hint})");
        }
        rest = end;
    }
    replaced + rest
}

/// What a cloze hides and what follows it. The colon and the space can be missing, or be all there
/// is.
fn cloze(text: &str) -> Option<(&str, &str)> {
    let colon = text.strip_prefix(':');
    let space = colon.unwrap_or(text).strip_prefix(' ');
    [space, colon, Some(text)]
        .into_iter()
        .flatten()
        .find_map(|text| {
            let first = text.chars().next()?.len_utf8();
            let ends = text[first..].match_indices('}').map(|(at, _)| first + at);
            let is_end =
                |at: &usize| text[*at..].starts_with("}}") && !text[at + 2..].starts_with('}');
            let end = ends.into_iter().find(is_end)?;
            Some((&text[..end], &text[end + 2..]))
        })
}

/// A video becomes its address. Any other macro is put into code, as Fermate would hide its text on
/// a card.
fn replace_macros(text: &str) -> String {
    let text = replace_each(text, "{{", |rest| {
        let (name, url) = rest[2..].split_once(' ')?;
        let is_video = matches!(
            name,
            "video" | "youtube" | "tweet" | "twitter" | "bilibili" | "vimeo"
        );
        let scheme = ["https://", "http://"]
            .into_iter()
            .find(|scheme| url.starts_with(scheme))?;
        let end = url
            .find(|c| c == '}' || is_space(c))
            .filter(|end| *end > scheme.len())?;
        let after = trim_start(&url[end..])
            .strip_prefix("}}")
            .filter(|_| is_video)?;
        Some((url[..end].to_owned(), rest.len() - after.len()))
    });
    replace_each(&text, "{{", |rest| {
        let inside = &rest[2..];
        let name = &inside[..inside.find(|c| !is_word(c)).unwrap_or(inside.len())];
        let after = &inside[name.len()..];
        let is_macro = match name {
            "query" | "function" | "renderer" | "namespace" | "embed" | "video" | "youtube"
            | "tweet" => true,
            "zotero" => after.strip_prefix('-').is_some_and(|name| {
                let end = name.find(|c| c != '-' && !is_word(c));
                name[..end.unwrap_or(name.len())].contains(is_word)
            }),
            _ => false,
        };
        let line = after.split('\n').next().filter(|_| is_macro)?;
        let end = &line[line.find("}}")?..];
        let len = rest.len() - after.len() + line.len() - end.trim_start_matches('}').len();
        Some((format!("`{}`", &rest[..len]), len))
    })
}

/// `replacement` gets the text from each `open` on, and returns the new text and the length of the
/// old one.
fn replace_each(
    text: &str,
    open: &str,
    replacement: impl Fn(&str) -> Option<(String, usize)>,
) -> String {
    let mut replaced = String::new();
    let mut rest = text;
    while let Some(at) = rest.find(open) {
        replaced += &rest[..at];
        rest = &rest[at..];
        let (new, len) = replacement(rest).unwrap_or_else(|| (rest[..1].to_owned(), 1));
        replaced += &new;
        rest = &rest[len..];
    }
    replaced + rest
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
    const WORDS: [&str; 5] = ["TODO ", "LATER ", "NOW ", "DOING ", "DONE "];
    let word = WORDS.iter().find(|word| item.starts_with(*word))?;
    let task = if *word == "DONE " { "[x] " } else { "[ ] " };
    Some((task.to_owned(), word.len()))
}

/// The first `#card` or `[[card]]` from an offset on, with the spaces before it.
fn card_tag(text: &str, from: usize) -> Option<Range<usize>> {
    let mut starts = text[from..]
        .match_indices(['#', '['])
        .map(|(at, _)| from + at);
    starts.find_map(|at| {
        let tag = ["#card", "#[[card]]", "[[card]]"]
            .into_iter()
            .find(|tag| text[at..].starts_with(tag))?;
        let end = at + tag.len();
        let is_end = |c: char| is_space(c) || ".,;:!?".contains(c);
        let before = &text[..at];
        let start = from.max(before.trim_end_matches([' ', '\t']).len());
        let is_start = start < at || before.chars().next_back().is_none_or(is_line_end);
        (is_start && text[end..].chars().next().is_none_or(is_end)).then_some(start..end)
    })
}

fn without_card_tags(text: &str) -> String {
    let mut without = String::new();
    let mut at = 0;
    while let Some(tag) = card_tag(text, at) {
        without += &text[at..tag.start];
        at = tag.end;
    }
    without + &text[at..]
}

/// Whether Fermate finds a cloze.
fn has_cloze(text: &str) -> bool {
    let masked = mask_inline(text);
    let mut open = masked.match_indices("{{").filter_map(|(at, _)| {
        let first = masked[at + 2..].chars().next()?;
        Some(at + 2 + first.len_utf8())
    });
    open.any(|at| masked[at..].contains("}}"))
}

/// A line that starts a list item.
#[derive(Clone, Copy)]
struct Bullet<'a> {
    indent: &'a str,
    marker: &'a str,
    text: &'a str,
}

fn bullet(line: &str) -> Option<Bullet<'_>> {
    let item = trim_start(line);
    let after = item.strip_prefix(['-', '*', '+'])?;
    let text = after.trim_start_matches([' ', '\t']);
    let is_item = after.is_empty() || text.len() < after.len() && !text.contains(is_line_end);
    is_item.then_some(Bullet {
        indent: &line[..line.len() - item.len()],
        marker: &item[..1],
        text,
    })
}

/// A block of Logseq is a list item with the lines below it, up to the next one.
fn convert_block(block: Bullet, below: &[&str], has_children: bool, lost: &mut Lost) -> String {
    let mut id = String::new();
    let mut is_scheduled = false;
    let mut lines = Vec::new();
    for line in std::iter::once(&block.text).chain(below) {
        let Some((name, value)) = property(trim(line)) else {
            lines.push((*line).to_owned());
            continue;
        };
        match name {
            "id" => id = format!(" ^{}", block_id(trim(value))),
            "card-repeats" => is_scheduled = trim(value).parse().is_ok_and(|n: f64| n > 0.0),
            _ => {}
        }
        if !is_dropped(name) {
            let indent = &line[..line.len() - trim_start(line).len()];
            lines.push(format!("{indent}{name}: {value}"));
        }
    }
    let is_cut = |line: &String| trim(line).is_empty() || trim_start(line).starts_with(BLOCK);
    let cut = lines
        .iter()
        .skip(1)
        .position(is_cut)
        .map_or(lines.len(), |at| at + 1);
    let rest = lines.split_off(cut);
    if let Some(first) = lines.first_mut() {
        *first = trim_start(first).to_owned();
    }
    let mut body = lines.join("\n");
    if card_tag(&body, 0).is_some() {
        body = trim_start(&without_card_tags(&body)).to_owned();
        if !has_cloze(&body) {
            body = format!("{} >>>", trim_end(&literal(&body)));
            let is_split = has_children && rest.iter().any(|line| !trim(line).is_empty());
            lost.split += usize::from(is_split);
        }
        lost.schedules += usize::from(is_scheduled);
    } else if card_tag(&rest.join("\n"), 0).is_some() {
        lost.split += 1;
    }
    let body = match body.starts_with(BLOCK) {
        true if id.is_empty() => body,
        true => format!("{ID}{id}{ID}{body}"),
        false => body + &id,
    };
    let item = format!("{}{} {body}", block.indent, block.marker);
    let lines = std::iter::once(trim_end(&item)).chain(rest.iter().map(String::as_str));
    lines.collect::<Vec<_>>().join("\n")
}

fn convert(path: &str, source: &str, graph: &Graph, lost: &mut Lost) -> String {
    let converted = outside_code(&source.replace("\r\n", "\n"), |page| {
        convert_page(path, page, graph, lost)
    });
    let mut parts = converted.split(ID);
    let mut out = parts.next().unwrap_or_default().to_owned();
    while let (Some(id), Some(text)) = (parts.next(), parts.next()) {
        let line = text.find('\n').unwrap_or(text.len());
        out += &format!("{}{id}{}", &text[..line], &text[line..]);
    }
    out
}

fn convert_page(path: &str, page: &str, graph: &Graph, lost: &mut Lost) -> String {
    let lines: Vec<&str> = page.split('\n').collect();
    let is_filled = |line: &str| !trim(line).is_empty();
    let first = lines
        .iter()
        .position(|line| is_filled(line))
        .unwrap_or_default();
    // In older graphs the properties of the page are its first block.
    let block = bullet(lines[first]).filter(|block| property(block.text).is_some());
    let mut properties = Vec::new();
    let mut start = first;
    while let Some(line) = lines.get(start) {
        let line = match block {
            Some(block) if start == first => block.text,
            Some(_) => trim(line),
            None => line,
        };
        let Some((name, value)) = property(line) else {
            break;
        };
        if !is_dropped(name) {
            let key = if name == "alias" { "aliases" } else { name };
            properties.push((key.to_owned(), frontmatter_value(name, value)));
        }
        start += 1;
    }
    // A block with a text of its own is no list of properties.
    let next = lines.get(start).filter(|line| is_filled(line));
    if block.is_some() && next.is_some_and(|line| bullet(line).is_none()) {
        properties.clear();
        start = first;
    }
    let start = if start == first { 0 } else { start };

    let body = inline(path, &lines[start..].join("\n"), graph);
    let body: Vec<&str> = body.split('\n').collect();
    let mut out = Vec::new();
    let mut at = 0;
    while at < body.len() {
        let Some(block) = bullet(body[at]) else {
            out.push(body[at].to_owned());
            at += 1;
            continue;
        };
        let below = body[at + 1..]
            .iter()
            .take_while(|line| bullet(line).is_none());
        let end = at + 1 + below.count();
        let width = |block: Bullet| block.indent.encode_utf16().count();
        let next = body.get(end).and_then(|line| bullet(line));
        let has_children = next.is_some_and(|next| width(next) > width(block));
        out.push(convert_block(block, &body[at + 1..end], has_children, lost));
        at = end;
    }
    let body = out.join("\n");
    format!(
        "{}{}\n",
        frontmatter(&properties),
        body.trim_end_matches('\n')
    )
}
