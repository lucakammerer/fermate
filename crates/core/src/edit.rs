use std::collections::HashMap;

use crate::cards::block_temp_ids;
use crate::markdown::{Block, BlockKind, INDENT, parse_blocks, strip_eol};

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
        BlockKind::Item => {
            let blank = |c| if c == '\t' { '\t' } else { ' ' };
            marker.chars().map(blank).collect()
        }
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
    match parse_blocks(&replaced).iter().find(|new| holds_id(new)) {
        Some(holder) => replaced.insert_str(text_end(&replaced, holder), &format!(" ^{id}")),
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
            assigned.insert_str(text_end(source, block), &format!(" ^{id}"));
            ids.insert(temp_id, id);
        }
    }
    (assigned, ids)
}

fn new_block_id() -> String {
    let digits: String = (0..6).map(|_| fastrand::digit(36)).collect();
    format!("g-{digits}")
}

/// The end of the block without its last line ending.
fn text_end(source: &str, block: &Block) -> usize {
    block.start + strip_eol(&source[block.start..block.end]).len()
}

fn line_ending(source: &str) -> &'static str {
    if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}
