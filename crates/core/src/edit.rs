use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::cards::cards_from_note;
use crate::frontmatter::to_js_string;
use crate::markdown::{
    BYTE_ORDER_MARK, Block, BlockKind, INDENT, blank, frontmatter_lines, parse_blocks, parse_note,
    strip_eol, trim,
};

pub fn find_block_by_id(source: &str, id: &str) -> Option<Block> {
    let mut blocks = parse_blocks(source).into_iter();
    blocks.find(|block| block.id.as_deref() == Some(id))
}

/// Keeps the marker, the id and the line ending of the block. The id goes to the first new block
/// that can have one, or to a line of its own below code, math, tables and quotes.
pub fn replace_block_text(source: &str, block: &Block, text: &str) -> String {
    let mut marker = block.marker.clone();
    if marker.ends_with(|c| !INDENT.contains(&c)) {
        marker.push(' ');
    }
    let pad: String = match block.kind {
        BlockKind::Item => blank(&marker),
        _ => String::new(),
    };
    let eol = line_ending(source);
    let text = strip_eol(text).replace("\r\n", "\n");
    let text = text.replace('\n', &format!("{eol}{pad}"));
    let (head, tail) = (&source[..block.start], &source[text_end(source, block)..]);
    // Below an empty line, as only the first line of a note starts its properties.
    let mut new = format!("\n{marker}{text}");
    let Some(id) = &block.id else {
        return format!("{head}{}{tail}", &new[1..]);
    };
    let can_hold_id = |new: &Block| {
        use BlockKind::{Heading, Item, Paragraph};
        matches!(new.kind, Heading | Item | Paragraph)
    };
    let holder = parse_blocks(&new).into_iter().find(can_hold_id);
    new = match &holder {
        Some(holder) => insert_block_id(&new, holder, id),
        None if text.is_empty() => format!("{new} ^{id}"),
        None => format!("{new}{eol} ^{id}"),
    };
    let new = &new[1..];
    let place = |above: &str, below: &str| format!("{head}{above}{new}{below}{tail}");
    if text.is_empty() {
        return place("", "");
    }
    // The new block can continue the one above, and the next line the new block. An empty line
    // keeps them apart.
    let is_apart = |above: &str, below: &str| {
        let replaced = place(above, below);
        let start = head.len() + above.len();
        let end = replaced.len() - (source.len() - block.end);
        let is_place = |b: &Block| match &holder {
            Some(holder) => b.start == start + holder.start - 1,
            None => b.start >= start,
        };
        let holds_id = |b: &Block| b.id.as_ref() == Some(id) && is_place(b) && b.end <= end;
        parse_blocks(&replaced).iter().any(holds_id)
    };
    let mut places = [("", ""), ("", eol), (eol, "")].into_iter();
    let apart = places.find(|(above, below)| is_apart(above, below));
    let (above, below) = apart.unwrap_or((eol, eol));
    place(above, below)
}

/// Gives the cards with these temporary ids a permanent one. Returns the note and the new ids by
/// temporary id.
pub fn assign_ids(
    path: &str,
    source: &str,
    temp_ids: &[String],
) -> (String, HashMap<String, String>) {
    let wanted: HashSet<&String> = temp_ids.iter().collect();
    let note = parse_note(path, source);
    let cards = cards_from_note(path, &note).into_iter();
    let mut new: HashMap<usize, String> = cards
        .filter(|card| card.block_id.is_none() && wanted.contains(&card.temp_id))
        .map(|card| (card.line, card.temp_id))
        .collect();
    let mut assigned = String::new();
    let mut at = 0;
    let mut ids = HashMap::new();
    let is_blank = |block: &&Block| block.kind == BlockKind::Blank;
    for block in note.blocks.iter().filter(|block| !is_blank(block)) {
        if let Some(temp_id) = new.remove(&block.line) {
            let id = new_block_id();
            let place = id_place(source, block);
            assigned += &format!("{} ^{id}", &source[at..place]);
            at = place;
            ids.insert(temp_id, id);
        }
    }
    (assigned + &source[at..], ids)
}

pub(crate) fn insert_block_id(source: &str, block: &Block, id: &str) -> String {
    let (before, after) = source.split_at(id_place(source, block));
    format!("{before} ^{id}{after}")
}

pub fn new_block_id() -> String {
    let digits: String = (0..6).map(|_| fastrand::digit(36)).collect();
    format!("g-{digits}")
}

/// The end of the block without its last line ending.
fn text_end(source: &str, block: &Block) -> usize {
    block.start + strip_eol(&source[block.start..block.end]).len()
}

/// The end of the block, or of the line with the fence if it is code in a list item.
fn id_place(source: &str, block: &Block) -> usize {
    match source[block.start..block.end].split_inclusive('\n').next() {
        Some(fence) if block.is_code_item() => block.start + strip_eol(fence).len(),
        _ => text_end(source, block),
    }
}

pub(crate) fn line_ending(source: &str) -> &'static str {
    if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

/// Changes only the lines of the given keys. Null removes a property.
pub fn set_frontmatter(source: &str, patch: &[(&str, Value)]) -> String {
    if let Some(text) = source.strip_prefix(BYTE_ORDER_MARK) {
        return format!("{BYTE_ORDER_MARK}{}", set_frontmatter(text, patch));
    }
    let eol = line_ending(source);
    let mut lines: Vec<&str> = source.split_inclusive('\n').collect();
    let written = patch.iter().map(|(key, value)| {
        let value = to_js_string(value).map(|text| match value {
            Value::String(_) if needs_quotes(&text) => value.to_string(),
            _ => text,
        });
        (
            format!("{key}:"),
            value.map(|value| format!("{key}: {value}{eol}")),
        )
    });
    let written: Vec<_> = written.collect();
    let Some(count) = frontmatter_lines(&source.lines().collect::<Vec<_>>()) else {
        let properties: String = written.into_iter().filter_map(|(_, line)| line).collect();
        return format!("---{eol}{properties}---{eol}{source}");
    };
    let after = lines.split_off(count - 1);
    for (key, line) in &written {
        let place = lines.iter().skip(1).position(|line| line.starts_with(key));
        match (place, line) {
            (Some(i), Some(line)) => lines[i + 1] = line,
            (Some(i), None) => drop(lines.remove(i + 1)),
            (None, Some(line)) => lines.push(line),
            (None, None) => {}
        }
    }
    lines.concat() + &after.concat()
}

fn needs_quotes(text: &str) -> bool {
    text.contains([':', '#', '\n']) || trim(text) != text
}
