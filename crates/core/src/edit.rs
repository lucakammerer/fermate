use std::collections::HashMap;

use serde_json::Value;

use crate::cards::block_temp_ids;
use crate::frontmatter::to_js_string;
use crate::markdown::{
    Block, BlockKind, INDENT, blank, frontmatter_lines, parse_blocks, strip_eol, trim,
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
    let mut replaced = source.to_owned();
    replaced.replace_range(
        block.start..text_end(source, block),
        &format!("{marker}{text}"),
    );
    let Some(id) = &block.id else {
        return replaced;
    };
    let end = block.start + marker.len() + text.len();
    let holds_id = |new: &Block| {
        use BlockKind::{Heading, Item, Paragraph};
        (block.start..end).contains(&new.start) && matches!(new.kind, Heading | Item | Paragraph)
    };
    let find_holder = |replaced: &str| parse_blocks(replaced).into_iter().find(holds_id);
    let mut holder = find_holder(&replaced);
    let below = replaced.len() - (source.len() - block.end);
    if holder.as_ref().is_some_and(|holder| holder.end > below) {
        // The next line continues the new block, an empty line keeps it apart.
        replaced.insert_str(end, eol);
        holder = find_holder(&replaced);
    }
    match &holder {
        Some(holder) => return insert_block_id(&replaced, holder, id),
        None if text.is_empty() => replaced.insert_str(end, &format!(" ^{id}")),
        None => replaced.insert_str(end, &format!("{eol} ^{id}")),
    }
    replaced
}

/// Gives the blocks with these temporary ids a permanent one. Returns the note and the new ids by
/// temporary id.
pub fn assign_ids(
    path: &str,
    source: &str,
    temp_ids: &[String],
) -> (String, HashMap<String, String>) {
    let blocks = parse_blocks(source);
    let block_temp_ids = block_temp_ids(path, source, &blocks);
    let mut assigned = source.to_owned();
    let mut ids = HashMap::new();
    for (block, temp_id) in blocks.iter().zip(block_temp_ids).rev() {
        if block.id.is_none() && temp_ids.contains(&temp_id) {
            let id = new_block_id();
            assigned = insert_block_id(&assigned, block, &id);
            ids.insert(temp_id, id);
        }
    }
    (assigned, ids)
}

pub(crate) fn insert_block_id(source: &str, block: &Block, id: &str) -> String {
    let (before, after) = source.split_at(id_place(source, block));
    format!("{before} ^{id}{after}")
}

pub(crate) fn new_block_id() -> String {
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
