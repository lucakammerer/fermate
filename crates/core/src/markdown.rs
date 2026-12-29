use std::collections::{HashMap, HashSet};
use std::ops::Range;

use icu_normalizer::ComposingNormalizerBorrowed;
use serde_json::{Map, Value};
use unicode_properties::{GeneralCategoryGroup, UnicodeGeneralCategory};

use crate::frontmatter::{parse_frontmatter, quoted_texts, to_js_string, unquote};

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

    fn has_links(&self) -> bool {
        self.is_prose() || self.kind == BlockKind::Frontmatter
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
/// Some programs on Windows start every file with it.
pub(crate) const BYTE_ORDER_MARK: char = '\u{feff}';
/// What `.` does not match in JavaScript.
const LINE_TERMINATORS: [char; 4] = ['\n', '\r', '\u{2028}', '\u{2029}'];

/// For a title or a text above a card.
pub(crate) const MAX_ABOVE: usize = 200;

/// For text that stands with every line or card below it, which would otherwise take a hundred
/// times the size of the note. What would lose its end, like a formula, code or bold text, is left
/// out. `length` is in UTF-16 units, as in TypeScript.
pub fn shortened(text: &str, length: usize) -> String {
    let mut units = 0;
    let first_out = text.char_indices().find(|(_, c)| {
        units += c.len_utf16();
        units > length
    });
    let Some((limit, _)) = first_out else {
        return text.to_owned();
    };
    let masked = mask_inline(text);
    let mut end = limit;
    while end > 0 && masked.as_bytes()[end - 1..=end] == [1, 1] {
        end -= 1;
    }
    let is_text = |c: Option<char>| c.is_some_and(|c| !is_space(c));
    let mut open: HashMap<&str, usize> = HashMap::new();
    for place in find_all(&masked, emphasis) {
        let sign = &masked[place.clone()];
        let is_after_text = is_text(masked[..place.start].chars().next_back());
        if is_after_text && let Some(start) = open.remove(sign) {
            // Of a text that is bold as a whole, something has to be left.
            if start > 0 && start < limit && place.end > limit {
                end = end.min(start);
            }
        } else if is_text(masked[place.end..].chars().next())
            && !(sign.starts_with('_') && is_after_text)
        {
            open.insert(sign, place.start);
        }
    }
    format!("{}…", &text[..end])
}

/// The signs around text that is bold, in italics, crossed out or marked.
fn emphasis(s: &str) -> Option<usize> {
    let sign = s.chars().next()?;
    let len = s.len() - s.trim_start_matches(sign).len();
    match sign {
        '*' | '_' => Some(len),
        '~' | '=' if len > 1 => Some(len),
        _ => None,
    }
}

pub fn parse_note(path: &str, note: &str) -> ParsedNote {
    let blocks = parse_blocks(note);
    let first = blocks.first();
    let raw = first.filter(|block| block.kind == BlockKind::Frontmatter);
    let frontmatter = raw.map_or_else(Map::new, |block| parse_frontmatter(&note[..block.end]));
    let mut links = Vec::new();
    let mut tags = frontmatter_tags(&frontmatter);
    for block in blocks.iter().filter(|block| block.has_links()) {
        let text = &note[block.start..block.end];
        links.extend(with_line(links_of(block, text), text, block.line));
        tags.extend(extract_tags(&block.text));
    }
    let mut seen = HashSet::new();
    tags.retain(|tag| seen.insert(tag.clone()));

    let h1 = |block: &&Block| {
        block.kind == BlockKind::Heading && block.level == 1 && !is_blank(&block.text)
    };
    let title = match frontmatter.get("title") {
        Some(Value::String(title)) if !is_blank(title) => title.clone(),
        _ => match blocks.iter().find(h1) {
            Some(heading) => trim(&heading.text).to_owned(),
            None => nfc(basename(path)),
        },
    };
    ParsedNote {
        title: shortened(&title, MAX_ABOVE),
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
        *tag = nfc(tag);
    }
    tags
}

pub fn basename(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    strip_extension(name, "md").unwrap_or(name)
}

/// The path without this extension, in upper or lower case, if it has it.
pub fn strip_extension<'a>(path: &'a str, extension: &str) -> Option<&'a str> {
    let (stem, found) = path.rsplit_once('.')?;
    found.eq_ignore_ascii_case(extension).then_some(stem)
}

pub fn parse_blocks(note: &str) -> Vec<Block> {
    let text = note.strip_prefix(BYTE_ORDER_MARK).unwrap_or(note);
    let mark = note.len() - text.len();
    let mut offsets = vec![mark];
    let mut lines = Vec::new();
    for line in text.split_inclusive('\n') {
        offsets.push(offsets[lines.len()] + line.len());
        lines.push(strip_eol(line));
    }

    let formulas = find_formulas(&lines);
    let mut blocks = Vec::new();
    let mut line = 0;
    while line < lines.len() {
        let mut block = if line == 0
            && let Some(count) = frontmatter_lines(&lines)
        {
            Block::new(BlockKind::Frontmatter, count)
        } else {
            first_block(&lines, line, &formulas)
        };
        block.line = line;
        block.start = offsets[line];
        line += block.line_count;
        block.end = offsets[line];
        blocks.push(block);
    }
    if mark > 0 {
        match blocks.first_mut() {
            Some(block) if block.kind == BlockKind::Frontmatter => block.start = 0,
            _ => {
                let mut block = Block::new(BlockKind::Blank, 0);
                block.end = mark;
                blocks.insert(0, block);
            }
        }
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

fn first_block(note: &[&str], start: usize, formulas: &Formulas) -> Block {
    let lines = &note[start..];
    let first = lines[0];
    // The number of lines up to the end of the formulas that start in the text of line `i`.
    let after_formulas = |i: usize, indent: usize| formulas.text_end(start + i, indent) + 1 - start;
    let run = |continues: &dyn Fn(&str) -> bool| {
        1 + lines[1..].iter().take_while(|l| continues(l)).count()
    };

    if let Some(fence) = fence(first) {
        return Block::new(BlockKind::Code, fenced_lines(lines, fence, "", None));
    }
    let own = formulas.own[start];
    if let Some(formula) = own.filter(|formula| formula.is_block) {
        return Block::new(BlockKind::Math, formula.end + 1 - start);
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
            Some(fence) => fenced_lines(lines, fence, marker, None),
            None => {
                let mut count = after_formulas(0, indent);
                while lines.get(count).is_some_and(|l| is_in_item(l, indent)) {
                    count = after_formulas(count, indent);
                }
                count
            }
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
        // The next line is a new block, as after a formula that is a block of its own or in front of
        // a card.
        let is_text = own.is_some_and(|formula| formula.is_text);
        let is_closed =
            |i: usize, end: usize| is_text || end > i + 1 && is_closing_line(lines[end - 1]);
        let first_end = own.map_or(after_formulas(0, NO_ITEM), |formula| {
            formula.end + 1 - start
        });
        let (mut last, mut count) = (0, first_end);
        while !is_closed(last, count) && lines.get(count).is_some_and(|l| goes_on(l)) {
            (last, count) = (count, after_formulas(count, NO_ITEM));
        }
        (BlockKind::Paragraph, count)
    };
    let mut block = Block::new(kind, count);
    block.text = lines[..count].join("\n");
    block
}

/// The number of lines of the code that a fence opens on the first line, at most to the end of the
/// list item with this marker. `next` is the line of the next fence like it, and the line after its
/// code.
fn fenced_lines(lines: &[&str], fence: &str, marker: &str, next: Option<(usize, usize)>) -> usize {
    let column = indent_width(&blank(marker)) + 4;
    let is_outside =
        |l: &str| !marker.is_empty() && !is_blank(l) && indent_width(l) <= indent_width(marker);
    let closes = |l: &str| {
        let more = l.trim_matches(INDENT).strip_prefix(fence);
        indent_width(l) < column
            && more.is_some_and(|more| more.chars().all(|c| fence.starts_with(c)))
    };
    let (last, end_below) = next.unwrap_or((lines.len() - 1, lines.len()));
    let end = (1..=last).find(|&i| is_outside(lines[i]) || closes(lines[i]));
    end.map_or(end_below, |i| i + usize::from(!is_outside(lines[i])))
}

fn starts_block(line: &str) -> bool {
    is_blank(line) || heading(line).is_some() || fence(line).is_some() || item_text(line).is_some()
}

/// Whether a paragraph goes on with this line.
fn goes_on(line: &str) -> bool {
    !starts_block(line) && quote_text(line).is_none() && !opens_math(line)
}

/// Whether it has what no formula has: cards and ids. Short ids are exponents.
fn is_text_only(text: &str) -> bool {
    has_long_id(text) || has_card(text)
}

/// Double braces after a command, `^`, `_` or another brace are LaTeX.
fn has_card(text: &str) -> bool {
    let masked = mask_inline(text);
    let opens_cloze = |at: &usize| {
        let is_letter = |c: char| c.is_ascii_alphabetic();
        let latex = ['\\', '^', '_', '}'];
        masked[*at..].starts_with("{{")
            && !masked[..*at].trim_end_matches(is_letter).ends_with(latex)
    };
    let mut places = masked.char_indices().map(|(at, _)| at);
    [">>", "<<", "<>", "::", ";;"]
        .iter()
        .any(|d| masked.contains(d))
        || places
            .find(opens_cloze)
            .is_some_and(|at| masked[at + 2..].contains("}}"))
}

/// Whether a formula starts here, unlike `$$ is the shell`, which is text.
fn starts_formula(line: &str) -> bool {
    let after = trim_start(line).strip_prefix("$$");
    after.is_some_and(|after| is_blank(after) || !after.starts_with(is_space))
}

/// Whether it starts with `$$` and has no other one, as `$$x$$` has.
fn has_only_first(line: &str) -> bool {
    let after = trim_start(line).strip_prefix("$$");
    after.is_some_and(|after| !after.contains("$$"))
}

/// Whether it has a single `$$`, unlike `Q >> $$x$$`.
fn has_one(line: &str) -> bool {
    line.matches("$$").count() == 1
}

/// Whether it has only the `$$` that closes a formula and maybe an id.
fn is_closing_line(line: &str) -> bool {
    ends_math(line) && trim_start(line).rfind("$$") == Some(0)
}

fn has_long_id(text: &str) -> bool {
    let ends_in_one = |text: &str| trailing_id(text).is_some_and(|id| id.len() >= 4);
    ends_in_one(text) && ends_in_one(&mask_inline(text))
}

#[derive(Clone, Copy)]
struct Close {
    line: usize,
    /// The indent of what follows an empty line in the formula, which then has to be in a list item.
    indent: Option<usize>,
    /// Whether a card or an id is in between, so that it is none.
    hides_text: bool,
}

/// The line that closes the formula that `text`, the end of the line `from`, leaves open.
fn formula_close(lines: &[&str], from: usize, text: &str) -> Option<Close> {
    let line = lines[from];
    let open = mask_inline(text).find("$$")?;
    if heading(line).is_some() || quote_text(line).is_some() || trim_start(line).starts_with('|') {
        return None;
    }
    let mut hides_text = is_text_only(&text[open + 2..]);
    let mut indent = None;
    let margin = indent_width(line) + usize::from(item_text(line).is_some());
    for (i, l) in lines.iter().enumerate().skip(from + 1) {
        if is_blank(l) {
            indent = indent.or(Some(NO_ITEM));
            continue;
        }
        indent = indent.map(|indent: usize| indent.min(indent_width(l)));
        let item = item_text(l);
        let close = l.find("$$");
        if heading(l).is_some()
            || fence(item.unwrap_or(l)).is_some()
            || item.is_some() && indent_width(l) < margin
        {
            return None;
        }
        hides_text = hides_text || is_text_only(&l[..close.unwrap_or(l.len())]);
        if close.is_some() {
            let close = Close {
                line: i,
                indent,
                hides_text,
            };
            if indent.is_some() {
                return has_only_first(l).then_some(close);
            }
            // `- y $$` ends a formula, but `- Hotel $$` with more in it is an item.
            let below = lines.get(i + 1).map_or(0, |l| indent_width(l));
            let has_more = !ends_math(l) || below > indent_width(l);
            return (item.is_none() || !has_more).then_some(close);
        }
    }
    None
}

#[derive(Clone, Copy)]
struct Formula {
    /// The line that closes it.
    end: usize,
    /// What the ids and cards that are hidden from its line to the end of the note and the formulas
    /// that stay open cost.
    cost: usize,
    /// Whether it is a block of its own, without text after it.
    is_block: bool,
    /// Whether it is none but a paragraph, as `$$ is the shell` that nothing closes.
    is_text: bool,
    /// Whether the first of these formulas has an empty line.
    is_apart: bool,
}

/// By the indent of the list item that the line with `$$` is in.
type ByItem = HashMap<usize, Formula>;

/// The indent of the list item that text outside of all of them is in.
const NO_ITEM: usize = usize::MAX;

/// For each line with `$$` the last formula that starts in its text, and the one that is a block of
/// its own if a block starts with this line.
struct Formulas {
    in_text: Vec<ByItem>,
    own: Vec<Option<Formula>>,
}

impl Formulas {
    fn text_end(&self, line: usize, indent: usize) -> usize {
        let formula = self.in_text[line].get(&indent);
        formula.map_or(line, |formula| formula.end)
    }
}

fn is_in_item(line: &str, indent: usize) -> bool {
    !is_blank(line)
        && item_text(line).is_none()
        && fence(line).is_none()
        && indent_width(line) > indent
}

/// For each line with `$$` the indents of the list items that it can be in.
fn items_of(lines: &[&str]) -> Vec<Vec<usize>> {
    let mut indents = vec![NO_ITEM];
    let mut is_below_blank = false;
    let items = lines.iter().map(|line| {
        let indent = indent_width(line);
        // Below an empty line only a formula can go on with an item, if it is indented more.
        if is_below_blank && !is_blank(line) {
            indents.retain(|item| *item == NO_ITEM || *item < indent);
        }
        is_below_blank = is_blank(line);
        if item_text(line).is_some() && !indents.contains(&indent) {
            indents.push(indent);
        }
        if line.contains("$$") {
            indents.clone()
        } else {
            Vec::new()
        }
    });
    items.collect()
}

/// A line with `$$` can close a formula or open one. Going up from the end of the note, the reading
/// that costs least is chosen.
fn find_formulas(lines: &[&str]) -> Formulas {
    let count = lines.len();
    let mut in_text = vec![ByItem::new(); count];
    let mut own = vec![None; count];
    if !lines.iter().any(|line| line.contains("$$")) {
        return Formulas { in_text, own };
    }
    let formula = |end, cost, is_block| Formula {
        end,
        cost,
        is_block,
        is_text: false,
        is_apart: false,
    };
    let items = items_of(lines);
    // More than all formulas together that have what looks like a card, as `x ::= y` does.
    let card_cost = count;
    // More than all cards and open formulas together. Text that is replaced can lose cards, but
    // keeps its id.
    let id_cost = 2 * count * card_cost;
    let mut cost = vec![0; count + 1];
    let mut text_from = cost.clone();
    // Whether the first formula from this line on has an empty line.
    let mut apart = vec![false; count + 1];
    // What follows the first `$$` of a line.
    let mut rests = in_text.clone();
    // The next lines with `$$`, with `$$` at the end, without text and with a code fence.
    let (mut next, mut close) = (None::<usize>, None::<usize>);
    let (mut empty, mut code) = (count, count);
    // Whether this `$$` at the end is in a text that has an id or goes on, but not with a card.
    let mut closes_text = false;
    // The next fence with the same marker, and the line after its code.
    let mut fences = HashMap::new();
    for (i, line) in lines.iter().enumerate().rev() {
        let text_cost = |line: &str| {
            if has_long_id(line) {
                id_cost
            } else if is_text_only(line) {
                card_cost
            } else {
                0
            }
        };
        // The id after a formula does not count, so that writing one changes no reading.
        text_from[i] = text_from[i + 1] + text_cost(math_end(line).unwrap_or(line));
        let text = item_text(line).unwrap_or(line);
        let marker = &line[..line.len() - text.len()];
        let indent = item_text(line).map_or(NO_ITEM, |_| indent_width(line));
        let hide = |from: usize, end: usize| text_from[from] - text_from[end] + cost[end];
        // The cost from the next line on, and whether the first formula there has an empty line.
        let read_in = |indent: usize, in_text: &[ByItem]| {
            let inside = (i + 1..count).take_while(|&i| is_in_item(lines[i], indent));
            for i in inside.clone() {
                if let Some(formula) = in_text[i].get(&indent) {
                    return (formula.cost, formula.is_apart);
                }
            }
            let end = i + 1 + inside.count();
            (cost[end], apart[end])
        };
        let mut closed = None;
        if let Some((_, after)) = line.split_once("$$") {
            let read = |text: &str, closed: Option<Close>| -> ByItem {
                let below = closed.and_then(|close| close.indent);
                // Over an empty line `It costs $$` is as likely to be text above a formula.
                let start = item_text(text).unwrap_or(text);
                let is_sure = below.is_none() || starts_formula(start) && has_only_first(start);
                let by_item = items[i].iter().map(|item| {
                    let (next_cost, is_next_apart) = read_in(*item, &in_text);
                    // Otherwise this `$$` would stay open for a formula with an empty line that
                    // starts with its end.
                    let is_torn =
                        *item != NO_ITEM && closed.is_some() && below.is_none() && is_next_apart;
                    let single_cost = next_cost + if is_torn { card_cost } else { 0 };
                    let rest = closed
                        .filter(|close| {
                            !close.hides_text && below.is_none_or(|below| *item < below)
                        })
                        .and_then(|close| rests[close.line].get(item))
                        .filter(|rest| {
                            rest.cost < single_cost || is_sure && rest.cost == single_cost
                        });
                    let best = rest.map_or(formula(i, single_cost, false), |rest| Formula {
                        is_apart: below.is_some(),
                        ..*rest
                    });
                    (*item, best)
                });
                by_item.collect()
            };
            closed = formula_close(lines, i, line);
            let whole = read(line, closed);
            let rest = read(after, formula_close(lines, i, after));
            (in_text[i], rests[i]) = (whole, rest);
        }
        if is_one_line_math(line) && opens_math(line) {
            own[i] = Some(formula(i, cost[i + 1], true));
        } else if opens_math(line) {
            // But no formula opens with an id.
            let text_here = text_from[i + 1] + text_cost(line);
            // One that is never closed ends with its paragraph, at the latest in front of a card.
            // An id of a text stays visible.
            let is_text = !starts_formula(line) && !ends_math(line);
            let is_in = |l: &&&str| match is_text {
                true => goes_on(l) && !has_card(l),
                false => !starts_block(l) && !is_text_only(l),
            };
            let below = &lines[i + 1..next.unwrap_or(count)];
            let stop = i + 1 + below.iter().take_while(is_in).count();
            let hidden = match is_text {
                true => card_cost * usize::from(has_card(line)),
                false => text_here - text_from[stop],
            };
            let open = Formula {
                is_text,
                ..formula(stop - 1, hidden + cost[stop] + card_cost, !is_text)
            };
            // With text after it, which can be a card. Over an empty line only `$$` at the start
            // of a line closes it, and right below one that line is a text of its own.
            let rest = next.filter(|&next| {
                let is_closed = closed.is_some_and(|close| !close.hides_text)
                    || next < code
                        && text_here == text_from[next]
                        && trim_start(lines[next]).starts_with("$$");
                is_closed
                    && !is_blank(lines[next - 1])
                    && (close != Some(next) || rests[next][&NO_ITEM].end > next)
            });
            // One with both a card and an empty line in it is two single `$$`, as is one that ends
            // in a text with an id or more lines, and none goes over code or another `$$`.
            let closed = close.filter(|&close| {
                let is_end = !closes_text || is_closing_line(lines[close]);
                let is_formula = is_end && text_here == text_from[close + 1];
                let is_first = next == Some(close) && has_one(lines[close]);
                close < code && is_first && (empty > close || is_formula)
            });
            let ways = [
                rest.map(|next| rests[next][&NO_ITEM]),
                closed.map(|close| {
                    let hidden = text_here - text_from[close + 1];
                    // `- Q >> It is $$` starts one, but `v ::= z $$` ends a grammar.
                    let ends_in_item = item_text(lines[close]).is_some() && has_card(lines[close]);
                    let is_formula = starts_formula(line) && hidden < id_cost && !ends_in_item;
                    let hidden = if is_formula { hidden.min(1) } else { hidden };
                    formula(close, hidden + cost[close + 1], true)
                }),
                Some(open),
            ];
            let way = ways.into_iter().flatten().min_by_key(|way| way.cost);
            own[i] = way.map(|way| Formula {
                is_apart: next.is_some_and(|next| empty < next && next <= way.end),
                ..way
            });
        }
        (cost[i], apart[i]) = if let Some(fence) = fence(text) {
            // The id of code in a list item is on the line of the fence and stays visible.
            let below = fences.get(&(marker, fence));
            let below = below.map(|(line, end)| (line - i, end - i));
            let end = i + fenced_lines(&lines[i..], fence, marker, below);
            fences.insert((marker, fence), (i, end));
            (hide(i + 1, end), false)
        } else {
            let formula = own[i].or(in_text[i].get(&indent).copied());
            formula.map_or_else(
                || read_in(indent, &in_text),
                |formula| (formula.cost, formula.is_apart),
            )
        };
        if ends_math(line) {
            close = Some(i);
            let below = &lines[i + 1..next.map_or(count, |next| next + 1)];
            let has_formula = in_text[i].get(&indent).is_some_and(|text| text.end > i);
            let is_more = |l: &str| goes_on(l) || has_formula && !opens_math(l);
            closes_text = if heading(line).is_none() && below.first().is_some_and(|l| is_more(l)) {
                !below.iter().take_while(|l| goes_on(l)).any(|l| has_card(l))
            } else {
                trailing_id(line).is_some()
            };
        }
        if line.contains("$$") {
            next = Some(i);
        }
        if is_blank(line) {
            empty = i;
        }
        if fence(text).is_some() {
            code = i;
        }
    }
    Formulas { in_text, own }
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
        if let Some(id) = trailing_id(line).map(str::to_owned) {
            let text = line[..line.len() - id.len() - 1].trim_end_matches(INDENT);
            block.text.replace_range(text.len()..end, "");
            block.id = Some(id);
        }
    }
}

fn is_id_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '-'
}

/// The block in the note without its id, which other programs can also write in a line of its own.
pub(crate) fn without_id(note: &str, block: &Block) -> String {
    let source = &note[block.start..block.end];
    let first = if block.is_code_item() {
        source.split_inclusive('\n').next().unwrap_or_default()
    } else if block.is_prose() {
        source
    } else {
        return source.to_owned();
    };
    let line = strip_eol(first);
    let text = line.trim_end_matches(INDENT);
    let before = text.trim_end_matches(is_id_char);
    match before.strip_suffix('^') {
        Some(shown) if before.len() < text.len() && !shown.ends_with(|c| !is_space(c)) => {
            shown.trim_end_matches(INDENT).to_owned() + &source[line.len()..]
        }
        _ => source.to_owned(),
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
pub fn subtree_end(blocks: &[Block], i: usize) -> usize {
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
pub fn is_space(c: char) -> bool {
    c == '\u{feff}' || c.is_whitespace() && c != '\u{85}'
}

pub fn trim_start(s: &str) -> &str {
    s.trim_start_matches(is_space)
}

pub fn trim_end(s: &str) -> &str {
    s.trim_end_matches(is_space)
}

/// Trims what JavaScript trims.
pub fn trim(s: &str) -> &str {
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

/// A line that ends in `$$`, also with an id after it, so that writing one changes no formula.
fn ends_math(line: &str) -> bool {
    math_end(line).is_some()
}

/// Such a line without the id.
fn math_end(line: &str) -> Option<&str> {
    let line = trim_end(line);
    let before = trailing_id(line).map_or(line, |id| trim_end(&line[..line.len() - id.len() - 1]));
    before.ends_with("$$").then_some(before)
}

/// The name of an id at the end of a line.
fn trailing_id(line: &str) -> Option<&str> {
    let (before, id) = line.trim_end_matches(INDENT).rsplit_once('^')?;
    let is_id = before.ends_with(INDENT) && !id.is_empty() && id.chars().all(is_id_char);
    is_id.then_some(id)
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
    let masked = mask(text, comment());
    let masked = mask_ranges(&masked, code_spans(&masked));
    let masked = mask(&masked, math());
    let masked = mask(&masked, wikilink());
    let mut target = link_target();
    let masked = mask(&masked, |s| Some(target(s)?.1));
    let masked = mask(&masked, url());
    mask(&masked, html_tag)
}

/// Like `mask_inline`, but also masks what another link would break: labels, footnotes and callout
/// types, addresses, tags and block ids.
pub(crate) fn mask_unlinkable(text: &str) -> String {
    let mut masked = mask_inline(text);
    for (at, _) in text.match_indices("](") {
        // `mask_inline` takes this bracket for a part of the target.
        masked.replace_range(at..=at, "]");
    }
    let masked = mask(&masked, definition);
    let masked = mask_ranges(&masked, outer_brackets(&masked));
    let words = masked.split_inclusive(is_space).map(|word| {
        let end = trim_end(word).len();
        match word.contains('@') || word.contains("www.") {
            true => "\u{1}".repeat(end) + &word[end..],
            false => word.to_owned(),
        }
    });
    mask(&words.collect::<String>(), unlinkable)
}

/// The definition of where a reference leads.
fn definition(s: &str) -> Option<usize> {
    let label = s
        .strip_prefix('[')
        .filter(|label| !label.starts_with('^'))?;
    let end = label.find(['[', ']', '\n'])?;
    let is_definition = label[end..].starts_with("]:");
    is_definition.then(|| s.find('\n').unwrap_or(s.len()))
}

fn outer_brackets(text: &str) -> Vec<Range<usize>> {
    let mut open = Vec::new();
    let mut outer: Vec<Range<usize>> = Vec::new();
    let mut chars = text.char_indices();
    while let Some((at, c)) = chars.next() {
        match c {
            '\\' => {
                chars.next();
            }
            '[' => open.push(at),
            ']' => {
                let Some(start) = open.pop() else { continue };
                while outer.pop_if(|inside| inside.start > start).is_some() {}
                outer.push(start..at + 1);
            }
            _ => {}
        }
    }
    outer
}

/// What an open `[[` could take in, a word that a link must not begin with, a tag or a block id.
fn unlinkable(s: &str) -> Option<usize> {
    if s.starts_with("[[") {
        return Some(s.find('\n').unwrap_or(s.len()));
    }
    if let Some(word) = s.strip_prefix(['[', '!', '\\']) {
        let rest = word.trim_start_matches(is_letter_or_number);
        return (rest.len() < word.len()).then(|| s.len() - rest.len());
    }
    if let Some(tag) = s.strip_prefix('#') {
        let rest = tag.trim_start_matches(is_tag_char);
        return (rest.len() < tag.len()).then(|| s.len() - rest.len());
    }
    let id = s.strip_prefix([' ', '\t'])?.strip_prefix('^')?;
    let rest = id.trim_start_matches(is_id_char);
    let end = rest.split('\n').next().unwrap_or_default();
    (rest.len() < id.len() && is_blank(end)).then(|| s.len() - rest.len() + end.len())
}

/// `line` is the line of the note that `text` starts on.
pub fn extract_links(text: &str, line: usize) -> Vec<Link> {
    with_line(find_links(text, &mask_spans(text)), text, line).collect()
}

fn with_line(links: Vec<FoundLink>, text: &str, line: usize) -> impl Iterator<Item = Link> {
    let ends: Vec<usize> = text.match_indices('\n').map(|(at, _)| at).collect();
    links.into_iter().map(move |link| Link {
        target: link.target,
        embed: link.embed,
        is_markdown: link.is_markdown,
        line: line + ends.partition_point(|end| *end < link.place.start),
    })
}

struct FoundLink {
    /// Where its target is in the text.
    place: Range<usize>,
    /// Where each `#` of the target is.
    hashes: Vec<usize>,
    target: String,
    embed: bool,
    is_markdown: bool,
    /// Of the text in the properties that it is in.
    quote: Option<char>,
}

fn links_of(block: &Block, text: &str) -> Vec<FoundLink> {
    match block.kind {
        BlockKind::Frontmatter => property_links(text),
        _ => find_links(text, &mask_spans(text)),
    }
}

/// The links in the properties as YAML reads them, which knows no code.
fn property_links(raw: &str) -> Vec<FoundLink> {
    if !raw.contains("[[") && !raw.contains("](") {
        return Vec::new();
    }
    let mut unquoted = raw.to_owned();
    let mut links = Vec::new();
    for start in quoted_texts(raw) {
        let (text, places) = unquote(&raw[start..]);
        let place = |at: usize| start + places[at];
        links.extend(find_links(&text, &text).into_iter().map(|link| FoundLink {
            place: place(link.place.start)..place(link.place.end),
            hashes: link.hashes.iter().map(|at| place(*at)).collect(),
            quote: raw[start..].chars().next(),
            ..link
        }));
        let end = place(text.len()) + 1;
        unquoted.replace_range(start..end, &"\u{1}".repeat(end - start));
    }
    let mut found = find_links(raw, &unquoted);
    found.extend(links);
    found
}

fn mask_spans(text: &str) -> String {
    mask(&mask_ranges(text, code_spans(text)), html_comment())
}

/// The wikilinks and then the Markdown links to files in `text` where `code`, the same with a mask
/// over some of it, has them.
fn find_links(text: &str, code: &str) -> Vec<FoundLink> {
    let hashes = |place: &Range<usize>| {
        let found = text[place.clone()].match_indices('#');
        found.map(|(at, _)| place.start + at).collect()
    };
    let mut links = Vec::new();
    for link in find_all(code, wikilink()) {
        let embed = code[link.start..].starts_with('!');
        let start = link.start + if embed { 3 } else { 2 };
        let inside = &code[start..link.end - 2];
        let (name, rest) = inside.split_at(inside.find('|').unwrap_or(inside.len()));
        // In a table, a backslash keeps the `|` from starting a new cell.
        let escaped = name.strip_suffix('\\').filter(|_| !rest.is_empty());
        let end = start + escaped.unwrap_or(name).len();
        let target = trim(&text[start..end]);
        if !target.is_empty() && !target.starts_with('#') {
            links.push(FoundLink {
                hashes: hashes(&(start..end)),
                place: start..end,
                target: target.to_owned(),
                embed,
                is_markdown: false,
                quote: None,
            });
        }
    }
    let mut target = link_target();
    let mut at = 0;
    while let Some(label) = code[at..].find('[').map(|start| at + start)
        && let Some(len) = code[label..].find([']', '\n'])
    {
        let close = label + len;
        at = close + 1;
        if !code[close..].starts_with("](") {
            continue;
        }
        let Some((place, len)) = target(&code[close..]) else {
            continue;
        };
        at = close + len;
        let place = close + place.start..close + place.end;
        if is_file(code[place.clone()].split('#').next().unwrap_or_default()) {
            links.push(FoundLink {
                target: decode_target(&text[place.clone()]),
                hashes: hashes(&place),
                place,
                embed: code[..label].ends_with('!'),
                is_markdown: true,
                quote: None,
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
        if !block.has_links() {
            continue;
        }
        let text = &note[block.start..block.end];
        let mut links = links_of(&block, text);
        links.sort_by_key(|link| link.place.start);
        let mut changes: Vec<Change> = Vec::new();
        for link in links {
            let start = link.place.start;
            let changed = change(&link.target, link.is_markdown);
            // A link can be in the target of another one.
            let is_free = changes.last().is_none_or(|last| start >= last.place.end);
            let Some((name, anchor)) = changed.filter(|_| is_free) else {
                continue;
            };
            let anchors = anchor.matches('#').count();
            let end = match anchors {
                0 => link.place.end,
                _ => link.hashes[link.hashes.len() - anchors],
            };
            changes.push(Change {
                place: start..end,
                name: match link.is_markdown {
                    true => encode_path(&name),
                    false => name,
                },
                quote: link.quote,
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
        if block.kind == BlockKind::Frontmatter && !changes.is_empty() {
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

fn quoted(text: &str, quote: Option<char>) -> String {
    match quote {
        Some('\'') => text.replace('\'', "''"),
        Some(_) => text.replace('\\', r"\\").replace('"', "\\\""),
        None => text.to_owned(),
    }
}

/// Only what would end the target of a Markdown link or be decoded in it.
fn encode_path(path: &str) -> String {
    let mut encoded = String::new();
    for c in path.chars() {
        if is_space(c) || matches!(c, '%' | '(' | ')' | '<' | '>') {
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
    masked_tags(&masked).collect()
}

/// The tags in a text from `mask_inline`.
pub(crate) fn masked_tags(masked: &str) -> impl Iterator<Item = String> {
    masked.match_indices('#').filter_map(|(at, _)| {
        let before = masked[..at].chars().next_back();
        if before.is_some_and(|c| c != '(' && !is_space(c)) {
            return None;
        }
        let rest = &masked[at + 1..];
        let tag = &rest[..rest.find(|c| !is_tag_char(c)).unwrap_or(rest.len())];
        let is_tag = tag.starts_with(|c| c == '_' || is_letter_or_number(c));
        (is_tag && !tag.chars().all(|c| c.is_ascii_digit())).then(|| nfc(tag))
    })
}

fn is_tag_char(c: char) -> bool {
    matches!(c, '_' | '/' | '-') || is_letter_or_number(c) || is_mark(c)
}

/// Accents that are characters of their own, and vowel signs.
pub(crate) fn is_mark(c: char) -> bool {
    c.general_category_group() == GeneralCategoryGroup::Mark
}

/// Characters of Chinese and Japanese, which have no spaces between words.
pub(crate) fn is_unspaced(c: char) -> bool {
    matches!(c, '\u{3005}'..='\u{3007}' | '\u{3031}'..='\u{3035}' | '\u{3041}'..='\u{30ff}'
        | '\u{31f0}'..='\u{31ff}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}'
        | '\u{f900}'..='\u{faff}' | '\u{ff66}'..='\u{ff9f}' | '\u{20000}'..='\u{3ffff}')
}

/// The same characters for the same text. Names of files on macOS often have separate accents.
pub(crate) fn nfc(text: &str) -> String {
    let normalizer = ComposingNormalizerBorrowed::new_nfc();
    normalizer.normalize(text).into_owned()
}

/// `is_alphanumeric` would also take vowel signs and circled letters.
pub fn is_letter_or_number(c: char) -> bool {
    use GeneralCategoryGroup::{Letter, Number};
    matches!(c.general_category_group(), Letter | Number)
}

/// The matches of `matcher`, which returns the length of the match a string starts with. It sees
/// the text from every place on, so what it gets only becomes shorter.
pub(crate) fn find_all(
    text: &str,
    mut matcher: impl FnMut(&str) -> Option<usize>,
) -> Vec<Range<usize>> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(c) = text[at..].chars().next() {
        let len = matcher(&text[at..]);
        found.extend(len.map(|len| at..at + len));
        at += len.unwrap_or(c.len_utf8());
    }
    found
}

pub(crate) fn mask(text: &str, matcher: impl FnMut(&str) -> Option<usize>) -> String {
    mask_ranges(text, find_all(text, matcher))
}

fn mask_ranges(text: &str, ranges: Vec<Range<usize>>) -> String {
    let mut masked = text.to_owned();
    for range in ranges {
        let mask = "\u{1}".repeat(range.len());
        masked.replace_range(range, &mask);
    }
    masked
}

/// Remembers what a matcher found further on. Without it, every bracket that nothing closes would
/// search the rest of the text again.
#[derive(Default)]
struct Ahead {
    /// How much of the text is left where the last search ended, or nothing if it found nothing.
    left: Option<Option<usize>>,
}

impl Ahead {
    fn find(&mut self, s: &str, search: impl FnOnce(&str) -> Option<usize>) -> Option<usize> {
        let left = match self.left {
            Some(left) if left.is_none_or(|left| left <= s.len()) => left,
            _ => search(s).map(|at| s.len() - at),
        };
        self.left = Some(left);
        left.map(|left| s.len() - left)
    }

    /// The length of `s` through `close`, if that is what the first `stop` in its end `rest` is.
    fn closed(
        &mut self,
        s: &str,
        rest: &str,
        stop: impl Fn(char) -> bool,
        close: &str,
    ) -> Option<usize> {
        let end = self.find(rest, |rest| rest.find(stop))?;
        let is_closed = rest[end..].starts_with(close);
        is_closed.then(|| s.len() - rest.len() + end + close.len())
    }
}

pub(crate) fn delimited(
    open: &'static str,
    close: &'static str,
) -> impl FnMut(&str) -> Option<usize> {
    let mut end = Ahead::default();
    move |s| {
        let rest = s.strip_prefix(open)?;
        let inside = end.find(rest, |rest| rest.find(close))?;
        Some(open.len() + inside + close.len())
    }
}

fn html_comment() -> impl FnMut(&str) -> Option<usize> {
    delimited("<!--", "-->")
}

fn comment() -> impl FnMut(&str) -> Option<usize> {
    let (mut html, mut obsidian) = (html_comment(), delimited("%%", "%%"));
    move |s| html(s).or_else(|| obsidian(s))
}

/// Each closes at as many backticks as it opens with, or at fewer if there are none.
fn code_spans(text: &str) -> Vec<Range<usize>> {
    let runs = find_all(text, |s| {
        let ticks = s.len() - s.trim_start_matches('`').len();
        (ticks > 0).then_some(ticks)
    });
    let mut longest_below = vec![0; runs.len()];
    for i in (1..runs.len()).rev() {
        longest_below[i - 1] = longest_below[i].max(runs[i].len());
    }
    let mut spans = Vec::new();
    let (mut i, mut start) = (0, 0);
    while i < runs.len() {
        start = runs[i].start.max(start);
        let len = runs[i].end - start;
        let ticks = len.min(longest_below[i]).max(len / 2);
        if ticks == 0 {
            i += 1;
            continue;
        }
        let mut close = start + ticks;
        if close + ticks > runs[i].end {
            i += 1;
            while runs[i].len() < ticks {
                i += 1;
            }
            close = runs[i].start;
        }
        spans.push(start..close + ticks);
        start = close + ticks;
    }
    spans
}

fn math() -> impl FnMut(&str) -> Option<usize> {
    let mut block = delimited("$$", "$$");
    move |s| block(s).or_else(|| inline_math(s))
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

fn wikilink() -> impl FnMut(&str) -> Option<usize> {
    let mut end = Ahead::default();
    move |s| {
        let rest = s.strip_prefix('!').unwrap_or(s).strip_prefix("[[")?;
        end.closed(s, rest, |c| matches!(c, ']' | '\n'), "]]")
    }
}

/// The target and the length of what follows the label of a Markdown link: the target, in `<>` or
/// with brackets in pairs, and maybe a title.
fn link_target() -> impl FnMut(&str) -> Option<(Range<usize>, usize)> {
    let mut plain = Ahead::default();
    // How much is left of the text after a target that is not closed. No other one in it is.
    let mut open = usize::MAX;
    move |s| {
        let inside = s.strip_prefix("](")?;
        if s.len() > open {
            return None;
        }
        let target = skip_blanks(inside);
        let start = s.len() - target.len();
        let len = |rest: &str| s.len() - rest.len();
        if let Some(quoted) = target.strip_prefix('<') {
            let end = quoted.find(['<', '>', '\n'])?;
            let rest = after_title(quoted[end..].strip_prefix('>')?)?;
            return Some((start + 1..start + 1 + end, len(rest)));
        }
        let end = plain.find(target, |s| s.find(|c| c == ')' || is_space(c)));
        let found = [Some(len_in_pairs(target)), end].into_iter().flatten();
        let mut found = found.filter_map(|end| {
            let rest = after_title(&target[end..])?;
            Some((start..start + end, len(rest)))
        });
        let found = found.next();
        if found.is_none() {
            let ends = |at: usize| {
                let rest = &inside[at..];
                let is_apart = |open: &str| rest.starts_with(open);
                rest.starts_with(|c| c == ')' || is_space(c))
                    || ["](<", "]( ", "](\t"].into_iter().any(is_apart)
            };
            let mut places = inside.char_indices().map(|(at, _)| at);
            open = inside.len() - places.find(|at| ends(*at)).unwrap_or(inside.len());
        }
        found
    }
}

fn skip_blanks(s: &str) -> &str {
    s.trim_start_matches([' ', '\t'])
}

/// The length up to a space or a bracket that is not one of a pair.
fn len_in_pairs(s: &str) -> usize {
    fn skip(s: &str) -> &str {
        s.trim_start_matches(|c| !matches!(c, '(' | ')') && !is_space(c))
    }
    let mut rest = skip(s);
    while let Some(pair) = rest.strip_prefix('(')
        && let Some(after) = skip(pair).strip_prefix(')')
    {
        rest = skip(after);
    }
    s.len() - rest.len()
}

const MAX_LINK_TITLE: usize = 1000;

/// What follows the title, if there is one, and the bracket that closes a link.
fn after_title(s: &str) -> Option<&str> {
    let rest = skip_blanks(s);
    let close = match rest.chars().next()? {
        '(' => ')',
        quote @ ('"' | '\'') => quote,
        _ => return rest.strip_prefix(')'),
    };
    if rest.len() == s.len() {
        return None;
    }
    // In UTF-16 units, as in TypeScript.
    let mut len = 0;
    for (at, c) in rest[1..].char_indices() {
        if c == '\n' || len > MAX_LINK_TITLE {
            return None;
        }
        if c == close
            && let Some(after) = skip_blanks(&rest[at + 2..]).strip_prefix(')')
        {
            return Some(after);
        }
        len += c.len_utf16();
    }
    None
}

/// Without an extension it can also be `P[X](t)` in a formula.
fn is_file(target: &str) -> bool {
    let Some((name, extension)) = target.rsplit_once('.') else {
        return false;
    };
    let is_word = |c: char| c == '_' || c.is_ascii_alphanumeric();
    !name.is_empty()
        && !name.ends_with('/')
        && !extension.is_empty()
        && extension.chars().all(is_word)
        && !target.contains("://")
}

fn url() -> impl FnMut(&str) -> Option<usize> {
    let mut end = Ahead::default();
    move |s| {
        if let Some(link) = s.strip_prefix('<') {
            return end.closed(s, after_scheme(link)?, |c| c == '>' || is_space(c), ">");
        }
        let rest = after_scheme(s)?.strip_prefix("//")?;
        let end = rest.find(|c| matches!(c, ')' | '>' | ']') || is_space(c));
        let len = end.unwrap_or(rest.len());
        (len > 0).then(|| s.len() - rest.len() + len)
    }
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
    Ahead::default().closed(s, name, |c| matches!(c, '<' | '>' | '\n'), ">")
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
