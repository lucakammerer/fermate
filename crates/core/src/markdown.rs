use std::collections::HashSet;
use std::ops::Range;

use serde_json::{Map, Value};
use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};

use crate::frontmatter::{parse_frontmatter, to_js_string};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlockKind {
    Frontmatter,
    Heading,
    Item,
    Paragraph,
    Code,
    Math,
    Table,
    Quote,
    Blank,
}

/// `start` and `end` are byte offsets into the note, `parent` is an index into its blocks.
#[derive(Clone, Debug)]
pub struct Block {
    pub kind: BlockKind,
    pub start: usize,
    pub end: usize,
    pub line: usize,
    pub line_count: usize,
    pub indent: usize,
    pub level: usize,
    pub marker: String,
    pub text: String,
    pub id: Option<String>,
    pub parent: Option<usize>,
}

impl Block {
    fn new(kind: BlockKind, line_count: usize) -> Self {
        Self {
            kind,
            start: 0,
            end: 0,
            line: 0,
            line_count,
            indent: 0,
            level: 0,
            marker: String::new(),
            text: String::new(),
            id: None,
            parent: None,
        }
    }

    /// A list item with a code fence on its line.
    pub(crate) fn is_code_item(&self) -> bool {
        self.kind == BlockKind::Item && fence(&self.text).is_some()
    }

    /// Whether links and tags in it count.
    pub(crate) fn is_prose(&self) -> bool {
        use BlockKind::{Blank, Code, Frontmatter, Math};
        !matches!(self.kind, Code | Frontmatter | Blank | Math) && !self.is_code_item()
    }
}

#[derive(Clone, Debug)]
pub struct Link {
    /// With the anchor. In a wikilink the name of a file may have a `#` as well, so only the vault
    /// knows where it ends.
    pub target: String,
    pub embed: bool,
    pub is_markdown: bool,
    pub line: usize,
}

#[derive(Clone, Debug)]
pub struct ParsedNote {
    pub frontmatter: Map<String, Value>,
    pub blocks: Vec<Block>,
    pub links: Vec<Link>,
    pub tags: Vec<String>,
    pub title: String,
}

pub(crate) const INDENT: [char; 2] = [' ', '\t'];
/// What `.` does not match in JavaScript.
const LINE_TERMINATORS: [char; 4] = ['\n', '\r', '\u{2028}', '\u{2029}'];

pub fn parse_note(path: &str, note: &str) -> ParsedNote {
    let blocks = parse_blocks(note);
    let first = blocks.first();
    let raw = first.filter(|block| block.kind == BlockKind::Frontmatter);
    let frontmatter = raw.map_or_else(Map::new, |block| parse_frontmatter(&note[..block.end]));
    let mut links = Vec::new();
    let mut tags = frontmatter_tags(&frontmatter);
    for block in blocks.iter().filter(|block| block.is_prose()) {
        links.extend(extract_links(&note[block.start..block.end], block.line));
        tags.extend(extract_tags(&block.text));
    }
    let mut seen = HashSet::new();
    tags.retain(|tag| seen.insert(tag.clone()));

    let h1 = |block: &&Block| block.kind == BlockKind::Heading && block.level == 1;
    let title = match frontmatter.get("title") {
        Some(Value::String(title)) => title,
        _ => match blocks.iter().find(h1) {
            Some(heading) => trim(&heading.text),
            None => basename(path),
        },
    };
    ParsedNote {
        title: title.to_owned(),
        frontmatter,
        blocks,
        links,
        tags,
    }
}

fn frontmatter_tags(frontmatter: &Map<String, Value>) -> Vec<String> {
    fn collect(value: &Value, tags: &mut Vec<String>) {
        match value {
            Value::Array(items) => items.iter().for_each(|item| collect(item, tags)),
            Value::Bool(false) => {}
            _ => tags.extend(to_js_string(value).filter(|tag| !tag.is_empty() && *value != 0)),
        }
    }
    let mut tags = Vec::new();
    match frontmatter.get("tags") {
        Some(Value::String(list)) => {
            let names = list.split(|c| c == ',' || is_space(c));
            tags.extend(names.filter(|name| !name.is_empty()).map(str::to_owned));
        }
        Some(list @ Value::Array(_)) => collect(list, &mut tags),
        _ => {}
    }
    for tag in &mut tags {
        if tag.starts_with('#') {
            tag.remove(0);
        }
    }
    tags
}

pub fn basename(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    strip_extension(name, "md").unwrap_or(name)
}

pub(crate) fn strip_extension<'a>(path: &'a str, extension: &str) -> Option<&'a str> {
    let (stem, found) = path.rsplit_once('.')?;
    found.eq_ignore_ascii_case(extension).then_some(stem)
}

pub fn parse_blocks(note: &str) -> Vec<Block> {
    let mut offsets = vec![0];
    let mut lines = Vec::new();
    for line in note.split_inclusive('\n') {
        offsets.push(offsets[lines.len()] + line.len());
        lines.push(strip_eol(line));
    }

    let mut blocks = Vec::new();
    let mut line = 0;
    while line < lines.len() {
        let mut block = if line == 0
            && let Some(count) = frontmatter_lines(&lines)
        {
            Block::new(BlockKind::Frontmatter, count)
        } else {
            first_block(&lines[line..])
        };
        block.line = line;
        block.start = offsets[line];
        line += block.line_count;
        block.end = offsets[line];
        blocks.push(block);
    }
    split_ids(&mut blocks);
    link_parents(&mut blocks);
    blocks
}

pub(crate) fn frontmatter_lines(lines: &[&str]) -> Option<usize> {
    let (&"---", rest) = lines.split_first()? else {
        return None;
    };
    let close = rest.iter().position(|l| matches!(*l, "---" | "..."))?;
    Some(close + 2)
}

fn first_block(lines: &[&str]) -> Block {
    let first = lines[0];
    let run = |continues: &dyn Fn(&str) -> bool| {
        1 + lines[1..].iter().take_while(|l| continues(l)).count()
    };

    if let Some(fence) = fence(first) {
        return Block::new(BlockKind::Code, fenced_lines(lines, fence, ""));
    }
    if opens_math(first) {
        let count = if is_one_line_math(first) {
            1
        } else {
            (run(&|l| !trim_end(l).ends_with("$$")) + 1).min(lines.len())
        };
        return Block::new(BlockKind::Math, count);
    }
    if is_blank(first) {
        return Block::new(BlockKind::Blank, run(&is_blank));
    }
    if let Some((level, text)) = heading(first) {
        let mut block = Block::new(BlockKind::Heading, 1);
        block.level = level;
        block.marker = first[..first.len() - text.len()].to_owned();
        block.text = text.to_owned();
        return block;
    }
    if let Some(text) = item_text(first) {
        let indent = indent_width(first);
        let marker = &first[..first.len() - text.len()];
        let fence_of_item = fence(text);
        let count = match fence_of_item {
            Some(fence) => fenced_lines(lines, fence, marker),
            None => run(&|l| {
                !is_blank(l)
                    && item_text(l).is_none()
                    && fence(l).is_none()
                    && indent_width(l) > indent
            }),
        };
        let mut block = Block::new(BlockKind::Item, count);
        block.indent = indent;
        block.marker = marker.to_owned();
        block.text = text.to_owned();
        let below = &lines[1..count];
        let filled = below.iter().filter(|l| !is_blank(l));
        let margin = filled.map(|l| indent_width(l)).min();
        for line in below {
            block.text.push('\n');
            if fence_of_item.is_none() {
                block.text.push_str(trim(line));
            } else {
                let indent = margin.map_or(0, |margin| indent_width(line).saturating_sub(margin));
                block.text.push_str(&" ".repeat(indent));
                block.text.push_str(line.trim_start_matches(INDENT));
            }
        }
        return block;
    }
    if quote_text(first).is_some() {
        let quoted: Vec<&str> = lines.iter().map_while(|l| quote_text(l)).collect();
        let mut block = Block::new(BlockKind::Quote, quoted.len());
        block.text = quoted.join("\n");
        return block;
    }
    let is_row = |l: &str| trim_start(l).starts_with('|');
    let (kind, count) = if is_row(first) {
        (BlockKind::Table, run(&is_row))
    } else {
        let count = run(&|l| {
            !is_blank(l)
                && fence(l).is_none()
                && heading(l).is_none()
                && item_text(l).is_none()
                && quote_text(l).is_none()
                && !opens_math(l)
        });
        (BlockKind::Paragraph, count)
    };
    let mut block = Block::new(kind, count);
    block.text = lines[..count].join("\n");
    block
}

/// The number of lines of the code that a fence opens on the first line, at most to the end of the
/// list item with this marker.
fn fenced_lines(lines: &[&str], fence: &str, marker: &str) -> usize {
    let column = indent_width(&blank(marker)) + 4;
    let is_outside =
        |l: &str| !marker.is_empty() && !is_blank(l) && indent_width(l) <= indent_width(marker);
    let closes = |l: &str| {
        let more = l.trim_matches(INDENT).strip_prefix(fence);
        indent_width(l) < column
            && more.is_some_and(|more| more.chars().all(|c| fence.starts_with(c)))
    };
    let end = (1..lines.len()).find(|&i| is_outside(lines[i]) || closes(lines[i]));
    end.map_or(lines.len(), |i| i + usize::from(!is_outside(lines[i])))
}

/// The marker with spaces for everything but tabs, to indent the lines below it.
pub(crate) fn blank(marker: &str) -> String {
    let blank = |c| if c == '\t' { '\t' } else { ' ' };
    marker.chars().map(blank).collect()
}

/// Moves a trailing ` ^id` from the text to the id. With code in a list item it is on the line of
/// the fence.
fn split_ids(blocks: &mut [Block]) {
    use BlockKind::{Heading, Item, Paragraph};
    for block in blocks {
        if !matches!(block.kind, Heading | Item | Paragraph) {
            continue;
        }
        let end = match block.text.find('\n') {
            Some(end) if block.is_code_item() => end,
            _ => block.text.len(),
        };
        let line = block.text[..end].trim_end_matches(INDENT);
        let Some((before, id)) = line.rsplit_once('^') else {
            continue;
        };
        let text = before.trim_end_matches(INDENT).len();
        let is_id = |c: char| c.is_ascii_alphanumeric() || c == '-';
        if text < before.len() && !id.is_empty() && id.chars().all(is_id) {
            block.id = Some(id.to_owned());
            block.text.replace_range(text..end, "");
        }
    }
}

fn link_parents(blocks: &mut [Block]) {
    let mut heading: Option<usize> = None;
    let mut items: Vec<usize> = Vec::new();
    for i in 0..blocks.len() {
        match blocks[i].kind {
            BlockKind::Blank => {}
            BlockKind::Heading => {
                items.clear();
                while let Some(above) = heading
                    && blocks[above].level >= blocks[i].level
                {
                    heading = blocks[above].parent;
                }
                blocks[i].parent = heading;
                heading = Some(i);
            }
            BlockKind::Item => {
                while let Some(&above) = items.last()
                    && blocks[above].indent >= blocks[i].indent
                {
                    items.pop();
                }
                blocks[i].parent = items.last().copied().or(heading);
                items.push(i);
            }
            _ => {
                items.clear();
                blocks[i].parent = heading;
            }
        }
    }
}

pub(crate) fn children(blocks: &[Block], i: usize) -> impl Iterator<Item = &Block> {
    let below = blocks[i + 1..].iter();
    below
        .filter(|block| block.kind != BlockKind::Blank)
        .take_while(move |block| block.kind == BlockKind::Item && block.indent > blocks[i].indent)
        .filter(move |block| block.parent == Some(i))
}

/// The end of a block with everything below it in its list.
pub(crate) fn subtree_end(blocks: &[Block], i: usize) -> usize {
    let below = blocks[i + 1..].iter();
    let below = below
        .filter(|block| block.kind != BlockKind::Blank)
        .take_while(|block| {
            let are_items = [&blocks[i], block].map(|block| block.kind == BlockKind::Item);
            are_items == [true; 2] && block.indent > blocks[i].indent
        });
    below.last().unwrap_or(&blocks[i]).end
}

pub(crate) fn strip_eol(line: &str) -> &str {
    match line.strip_suffix('\n') {
        Some(line) => line.strip_suffix('\r').unwrap_or(line),
        None => line,
    }
}

/// `\s` in JavaScript, which counts the byte order mark but not U+0085.
pub(crate) fn is_space(c: char) -> bool {
    c == '\u{feff}' || c.is_whitespace() && c != '\u{85}'
}

pub(crate) fn trim_start(s: &str) -> &str {
    s.trim_start_matches(is_space)
}

pub(crate) fn trim_end(s: &str) -> &str {
    s.trim_end_matches(is_space)
}

pub(crate) fn trim(s: &str) -> &str {
    trim_start(trim_end(s))
}

fn is_blank(line: &str) -> bool {
    trim_start(line).is_empty()
}

/// The line without its leading spaces, at most three as Markdown allows before a fence.
fn unindent(line: &str) -> Option<&str> {
    let rest = line.trim_start_matches(' ');
    (line.len() - rest.len() <= 3).then_some(rest)
}

fn fence(line: &str) -> Option<&str> {
    let rest = unindent(line)?;
    let bar = rest.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    let len = rest.len() - rest.trim_start_matches(bar).len();
    let info = rest[len..].split('\n').next().unwrap_or_default();
    (len >= 3 && !(bar == '`' && info.contains(bar))).then_some(&rest[..len])
}

/// A line starting with `$$`, except text that only starts with a formula: `$$x$$ is x`.
fn opens_math(line: &str) -> bool {
    let Some(math) = trim_start(line).strip_prefix("$$") else {
        return false;
    };
    let first = math.chars().next().map_or(0, char::len_utf8);
    let Some((more, after)) = math[first..].split_once("$$") else {
        return true;
    };
    math[..first + more.len()].contains(LINE_TERMINATORS) || is_blank(after)
}

fn is_one_line_math(line: &str) -> bool {
    trim(line)
        .strip_prefix("$$")
        .and_then(|rest| rest.strip_suffix("$$"))
        .is_some_and(|math| !math.is_empty() && !math.contains(LINE_TERMINATORS))
}

/// Level and text.
fn heading(line: &str) -> Option<(usize, &str)> {
    let rest = unindent(line)?;
    let after = rest.trim_start_matches('#');
    let level = rest.len() - after.len();
    let text = after_gap(after)?;
    (1..=6).contains(&level).then_some((level, text))
}

/// What follows the bullet or number and the task box of a list item.
fn item_text(line: &str) -> Option<&str> {
    let rest = line.trim_start_matches(INDENT);
    let after = rest.strip_prefix(['-', '*', '+']).or_else(|| {
        let after = rest.trim_start_matches(|c: char| c.is_ascii_digit());
        (after.len() < rest.len()).then(|| after.strip_prefix(['.', ')']))?
    })?;
    after_task_box(after)
        .and_then(after_gap)
        .or_else(|| after_gap(after))
}

fn after_task_box(s: &str) -> Option<&str> {
    let mut inside = after_gap(s)?.strip_prefix('[')?.chars();
    // The reference reads one UTF-16 unit here, so `[🧠]` is text.
    let state = inside.next()?;
    let is_box = state.len_utf16() == 1 && !LINE_TERMINATORS.contains(&state);
    is_box.then(|| inside.as_str().strip_prefix(']'))?
}

fn after_gap(s: &str) -> Option<&str> {
    let rest = s.trim_start_matches(INDENT);
    (rest.len() < s.len() || s.is_empty()).then_some(rest)
}

fn quote_text(line: &str) -> Option<&str> {
    let text = unindent(line)?.strip_prefix('>')?;
    Some(text.strip_prefix(' ').unwrap_or(text))
}

pub fn indent_width(line: &str) -> usize {
    let mut width = 0;
    for ch in line.chars() {
        match ch {
            '\t' => width += 4 - width % 4,
            ' ' => width += 1,
            _ => break,
        }
    }
    width
}

/// Overwrites comments, code, math, link targets, URLs and HTML tags with U+0001, one per byte
/// so that offsets stay valid.
pub fn mask_inline(text: &str) -> String {
    let matchers = [
        comment,
        code_span,
        math,
        wikilink,
        link_target,
        url,
        html_tag,
    ];
    matchers
        .into_iter()
        .fold(text.to_owned(), |text, matcher| mask(&text, matcher))
}

/// The label of a link, a tag or the block id at the start of what is left of a line from
/// `mask_inline`. Another link in them would break them.
pub(crate) fn unlinkable(s: &str) -> Option<usize> {
    if let Some(label) = s.strip_prefix('[') {
        return closed(s, label, |c| matches!(c, ']' | '\u{1}'), "\u{1}");
    }
    if let Some(tag) = s.strip_prefix('#') {
        let rest = tag.trim_start_matches(is_tag_char);
        return (rest.len() < tag.len()).then(|| s.len() - rest.len());
    }
    let id = s.strip_prefix([' ', '\t'])?.strip_prefix('^')?;
    let rest = id.trim_start_matches(|c: char| c == '-' || c.is_ascii_alphanumeric());
    (rest.len() < id.len() && trim(rest).is_empty()).then_some(s.len())
}

/// `line` is the line of the note that `text` starts on.
pub fn extract_links(text: &str, line: usize) -> Vec<Link> {
    let links = find_links(text).into_iter().map(|link| Link {
        target: link.target,
        embed: link.embed,
        is_markdown: link.is_markdown,
        line: line + text[..link.place.start].matches('\n').count(),
    });
    links.collect()
}

struct FoundLink {
    /// Where its target is in the text.
    place: Range<usize>,
    target: String,
    embed: bool,
    is_markdown: bool,
}

/// The wikilinks and then the Markdown links to notes.
fn find_links(text: &str) -> Vec<FoundLink> {
    let code = mask(&mask(text, code_span), html_comment);
    let is_embed = |start: usize| code[start..].starts_with('!');
    let mut links = Vec::new();
    for link in find_all(&code, wikilink) {
        let start = link.start + if is_embed(link.start) { 3 } else { 2 };
        let inside = &code[start..link.end - 2];
        let end = start + inside.find('|').unwrap_or(inside.len());
        let target = trim(&text[start..end]);
        if !target.is_empty() && !target.starts_with('#') {
            links.push(FoundLink {
                place: start..end,
                target: target.to_owned(),
                embed: is_embed(link.start),
                is_markdown: false,
            });
        }
    }
    for link in find_all(&code, |s| markdown_link(s).map(|(_, len)| len)) {
        if let Some((target, _)) = markdown_link(&code[link.clone()]) {
            let place = link.start + target.start..link.start + target.end;
            links.push(FoundLink {
                target: decode_target(&text[place.clone()]),
                place,
                embed: is_embed(link.start),
                is_markdown: true,
            });
        }
    }
    links
}

/// Replaces the names in the links of a note, also in its properties, by those that `change` returns
/// with the anchor that stays. If the properties would then be read as others, their links stay.
pub(crate) fn relink(
    note: &str,
    mut change: impl FnMut(&str, bool) -> Option<(String, String)>,
) -> String {
    struct Change {
        place: Range<usize>,
        name: String,
        quote: Option<char>,
    }
    let mut relinked = String::new();
    let mut at = 0;
    for block in parse_blocks(note) {
        let is_yaml = block.kind == BlockKind::Frontmatter;
        if !block.is_prose() && !is_yaml {
            continue;
        }
        let text = &note[block.start..block.end];
        let mut links = find_links(text);
        links.sort_by_key(|link| link.place.start);
        let mut changes: Vec<Change> = Vec::new();
        for link in links {
            let start = link.place.start;
            let quote = is_yaml.then(|| quote_at(&text[..start])).flatten();
            let changed = change(&unquoted(&link.target, quote), link.is_markdown);
            // A link can be in the target of another one.
            let is_free = changes.last().is_none_or(|last| start >= last.place.end);
            let Some((name, anchor)) = changed.filter(|_| is_free) else {
                continue;
            };
            let old = &text[link.place];
            let anchors = anchor.matches('#').count();
            let anchor = old.rmatch_indices('#').take(anchors).last();
            changes.push(Change {
                place: start..start + anchor.map_or(old.len(), |(at, _)| at),
                name: match link.is_markdown {
                    true => encode_path(&name),
                    false => name,
                },
                quote,
            });
        }
        let written = |names: &[String]| {
            let mut written = String::new();
            let mut end = 0;
            for (change, name) in changes.iter().zip(names) {
                written += &text[end..change.place.start];
                written += name;
                end = change.place.end;
            }
            written + &text[end..]
        };
        let names = changes
            .iter()
            .map(|change| quoted(&change.name, change.quote));
        let changed = written(&names.collect::<Vec<_>>());
        if is_yaml && !changes.is_empty() {
            let marks = (0..changes.len()).map(|i| format!("\u{e000}{i}\u{e001}"));
            let marks: Vec<String> = marks.collect();
            let mut expected = property_values(&written(&marks));
            for (change, mark) in changes.iter().zip(&marks) {
                let name = Value::from(change.name.as_str()).to_string();
                expected = expected.replace(mark, &name[1..name.len() - 1]);
            }
            if property_values(&changed) != expected {
                continue;
            }
        }
        relinked += &note[at..block.start];
        relinked += &changed;
        at = block.end;
    }
    relinked + &note[at..]
}

/// The properties as JSON. For YAML `[[Cell]]` is a list in a list, which no text can be read from,
/// so what is in one does not count.
fn property_values(yaml: &str) -> String {
    fn without_nested(value: &mut Value) {
        match value {
            Value::Array(items) => items.iter_mut().for_each(|item| match item {
                Value::Array(_) => *item = Value::Null,
                _ => without_nested(item),
            }),
            Value::Object(properties) => properties.values_mut().for_each(without_nested),
            _ => {}
        }
    }
    let mut properties = Value::Object(parse_frontmatter(yaml));
    without_nested(&mut properties);
    properties.to_string()
}

/// The quotation mark of the YAML string that is still open at the end of this text, if it began
/// on the last line.
fn quote_at(yaml: &str) -> Option<char> {
    let mut quote = None;
    let mut can_begin = true;
    let mut chars = yaml.rsplit('\n').next().unwrap_or(yaml).chars().peekable();
    while let Some(c) = chars.next() {
        match quote {
            None if can_begin && matches!(c, '\'' | '"') => quote = Some(c),
            None => can_begin = ":,[{-".contains(c) || can_begin && INDENT.contains(&c),
            Some('"') if c == '\\' => {
                chars.next();
            }
            Some('\'') if c == '\'' && chars.peek() == Some(&'\'') => {
                chars.next();
            }
            Some(open) if c == open => quote = None,
            Some(_) => {}
        }
    }
    quote
}

fn quoted(text: &str, quote: Option<char>) -> String {
    match quote {
        Some('\'') => text.replace('\'', "''"),
        Some(_) => text.replace('\\', r"\\").replace('"', "\\\""),
        None => text.to_owned(),
    }
}

fn unquoted(yaml: &str, quote: Option<char>) -> String {
    match quote {
        Some('\'') => yaml.replace("''", "'"),
        Some(_) => {
            let mut text = String::new();
            let mut chars = yaml.chars().peekable();
            while let Some(c) = chars.next() {
                let escaped = chars.next_if(|next| c == '\\' && matches!(next, '"' | '\\'));
                text.push(escaped.unwrap_or(c));
            }
            text
        }
        None => yaml.to_owned(),
    }
}

/// Only what would end the target of a Markdown link or be decoded in it.
fn encode_path(path: &str) -> String {
    let mut encoded = String::new();
    for c in path.chars() {
        if is_space(c) || matches!(c, '%' | '(' | ')') {
            let bytes = c.to_string().into_bytes();
            encoded.extend(bytes.iter().map(|byte| format!("%{byte:02X}")));
        } else {
            encoded.push(c);
        }
    }
    encoded
}

pub fn extract_tags(text: &str) -> Vec<String> {
    let masked = mask_inline(text);
    masked_tags(&masked).map(str::to_owned).collect()
}

/// The tags in a text from `mask_inline`.
pub(crate) fn masked_tags(masked: &str) -> impl Iterator<Item = &str> {
    masked.match_indices('#').filter_map(|(at, _)| {
        let before = masked[..at].chars().next_back();
        if before.is_some_and(|c| c != '(' && !is_space(c)) {
            return None;
        }
        let rest = &masked[at + 1..];
        let tag = &rest[..rest.find(|c| !is_tag_char(c)).unwrap_or(rest.len())];
        let is_tag = !tag.starts_with(['/', '-']) && !tag.chars().all(|c| c.is_ascii_digit());
        is_tag.then_some(tag)
    })
}

fn is_tag_char(c: char) -> bool {
    matches!(c, '_' | '/' | '-') || is_letter_or_number(c)
}

/// `is_alphanumeric` would also take vowel signs and circled letters.
pub(crate) fn is_letter_or_number(c: char) -> bool {
    use GeneralCategoryGroup::{Letter, Number};
    matches!(c.general_category_group(), Letter | Number)
}

/// The matches of `matcher`, which returns the length of the match a string starts with.
pub(crate) fn find_all(text: &str, matcher: impl Fn(&str) -> Option<usize>) -> Vec<Range<usize>> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(c) = text[at..].chars().next() {
        let len = matcher(&text[at..]);
        found.extend(len.map(|len| at..at + len));
        at += len.unwrap_or(c.len_utf8());
    }
    found
}

pub(crate) fn mask(text: &str, matcher: fn(&str) -> Option<usize>) -> String {
    let mut masked = text.to_owned();
    for found in find_all(text, matcher) {
        masked.replace_range(found.clone(), &"\u{1}".repeat(found.len()));
    }
    masked
}

pub(crate) fn delimited(s: &str, open: &str, close: &str) -> Option<usize> {
    let inside = s.strip_prefix(open)?.find(close)?;
    Some(open.len() + inside + close.len())
}

/// The length of `s` through `close`, if that is what the first `stop` in its end `rest` is.
fn closed(s: &str, rest: &str, stop: impl Fn(char) -> bool, close: &str) -> Option<usize> {
    let end = rest.find(stop)?;
    let is_closed = rest[end..].starts_with(close);
    is_closed.then(|| s.len() - rest.len() + end + close.len())
}

fn html_comment(s: &str) -> Option<usize> {
    delimited(s, "<!--", "-->")
}

fn comment(s: &str) -> Option<usize> {
    html_comment(s).or_else(|| delimited(s, "%%", "%%"))
}

/// Closes at as many backticks as it opens with, or at fewer if there are none.
fn code_span(s: &str) -> Option<usize> {
    let ticks = s.len() - s.trim_start_matches('`').len();
    (1..=ticks)
        .rev()
        .find_map(|n| delimited(s, &s[..n], &s[..n]))
}

fn math(s: &str) -> Option<usize> {
    delimited(s, "$$", "$$").or_else(|| inline_math(s))
}

fn inline_math(s: &str) -> Option<usize> {
    let math = s.strip_prefix('$')?;
    if math.starts_with(is_space) {
        return None;
    }
    for (at, c) in math.char_indices() {
        let end = at + c.len_utf8();
        if !is_space(c) && math[end..].starts_with('$') {
            return Some(end + 2);
        }
        if matches!(c, '$' | '\n') {
            return None;
        }
    }
    None
}

fn wikilink(s: &str) -> Option<usize> {
    let rest = s.strip_prefix('!').unwrap_or(s).strip_prefix("[[")?;
    closed(s, rest, |c| matches!(c, ']' | '\n'), "]]")
}

fn link_target(s: &str) -> Option<usize> {
    closed(s, s.strip_prefix("](")?, |c| c == ')' || is_space(c), ")")
}

/// The target and the length of a link to a note.
fn markdown_link(s: &str) -> Option<(Range<usize>, usize)> {
    let label = s.strip_prefix('!').unwrap_or(s).strip_prefix('[')?;
    let start = closed(s, label, |c| matches!(c, ']' | '\n'), "](")?;
    let len = start - 2 + link_target(&s[start - 2..])?;
    let target = &s[start..len - 1];
    let name = target.split('#').next()?;
    let is_note = name.len() > 3 && name.ends_with(".md");
    is_note.then_some((start..len - 1, len))
}

fn url(s: &str) -> Option<usize> {
    if let Some(link) = s.strip_prefix('<') {
        return closed(s, after_scheme(link)?, |c| c == '>' || is_space(c), ">");
    }
    let rest = after_scheme(s)?.strip_prefix("//")?;
    let end = rest.find(|c| matches!(c, ')' | '>' | ']') || is_space(c));
    let len = end.unwrap_or(rest.len());
    (len > 0).then(|| s.len() - rest.len() + len)
}

fn after_scheme(s: &str) -> Option<&str> {
    s.strip_prefix("https:").or_else(|| s.strip_prefix("http:"))
}

fn html_tag(s: &str) -> Option<usize> {
    let rest = s.strip_prefix('<')?;
    let name = rest.strip_prefix('/').unwrap_or(rest);
    if !name.starts_with(|c: char| c.is_ascii_alphabetic()) {
        return None;
    }
    closed(s, name, |c| matches!(c, '<' | '>' | '\n'), ">")
}

/// An anchor with a broken escape does not keep the name from being decoded.
fn decode_target(target: &str) -> String {
    let parts: Vec<String> = target.split('#').map(decode_uri).collect();
    parts.join("#")
}

/// `decodeURI` in JavaScript: escaped URI syntax stays escaped. Broken escapes leave all as it is.
fn decode_uri(uri: &str) -> String {
    let decode = || {
        let mut parts = uri.split('%');
        let mut decoded = parts.next()?.as_bytes().to_vec();
        for part in parts {
            let (hex, rest) = part.split_at_checked(2)?;
            let digit = |at: usize| char::from(hex.as_bytes()[at]).to_digit(16);
            let byte = (digit(0)? * 16 + digit(1)?) as u8;
            if b";/?:@&=+$,#".contains(&byte) {
                decoded.push(b'%');
                decoded.extend_from_slice(hex.as_bytes());
            } else {
                decoded.push(byte);
            }
            decoded.extend_from_slice(rest.as_bytes());
        }
        String::from_utf8(decoded).ok()
    };
    decode().unwrap_or_else(|| uri.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tabs_after_spaces_advance_to_the_next_stop() {
        assert_eq!(indent_width("  \t- a"), 4);
        assert_eq!(indent_width("\t  - a"), 6);
        assert_eq!(indent_width(" \t \t- a"), 8);
    }
}
