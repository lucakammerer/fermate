use std::collections::{HashMap, HashSet};
use std::ops::Range;

use serde::{Deserialize, Serialize};

use crate::markdown::{
    Block, BlockKind, MAX_ABOVE, ParsedNote, children, delimited, find_all, mask, mask_inline,
    shortened, trim,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CardKind {
    Basic,
    Concept,
    Descriptor,
    Cloze,
    List,
}

/// `key` is the block id, or the temporary id as long as the block has none, and the variant.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    pub temp_id: String,
    pub variant: String,
    pub path: String,
    pub line: usize,
    pub kind: CardKind,
    pub front: String,
    pub back: String,
    pub context: String,
}

struct Sides {
    variant: String,
    kind: CardKind,
    front: String,
    back: String,
}

pub(crate) struct Cloze<'a> {
    range: Range<usize>,
    group: Option<&'a str>,
    answer: &'a str,
}

/// Where one starts with another, the longer one comes first.
const DELIMITERS: [&str; 11] = [
    ">>1.", "<><", ">>>", "<<<", ":::", ";;;", "<>", ">>", "<<", "::", ";;",
];
const CLOZE_BLANK: &str = "<mark class=\"cloze\">[…]</mark>";
/// Every cloze has the text around it. This is enough for a page of text with a hundred of them.
const MAX_CLOZE_TEXT: usize = 1_000_000;

pub fn cards_from_note(path: &str, note: &ParsedNote, source: &str) -> Vec<Card> {
    use BlockKind::{Heading, Item, Paragraph};
    let mut cards = Vec::new();
    if is_template(path) {
        return cards;
    }
    let temp_ids = block_temp_ids(path, source, &note.blocks);
    // Of the blocks that have others below them.
    let mut fronts = vec![None; note.blocks.len()];
    for parent in note.blocks.iter().filter_map(|block| block.parent) {
        fronts[parent].get_or_insert_with(|| front_of(&note.blocks[parent]));
    }
    let front_above = |block: &Block| fronts[block.parent?].as_deref();
    for (i, (block, temp_id)) in note.blocks.iter().zip(temp_ids).enumerate() {
        if !matches!(block.kind, Heading | Item | Paragraph) || block.is_code_item() {
            continue;
        }
        let mut sides = cloze_sides(&block.text);
        if sides.is_empty() {
            sides = delimiter_sides(note, i, front_above(block));
        }
        for side in sides {
            let (front, back) = (trim(&side.front), trim(&side.back));
            if front.is_empty() || back.is_empty() {
                continue;
            }
            let id = block.id.as_ref().unwrap_or(&temp_id);
            cards.push(Card {
                key: format!("{id}:{}", side.variant),
                block_id: block.id.clone(),
                temp_id: temp_id.clone(),
                variant: side.variant,
                path: path.to_owned(),
                line: block.line,
                kind: side.kind,
                front: front.to_owned(),
                back: back.to_owned(),
                context: context(note, block, front_above),
            });
        }
    }
    cards
}

fn is_template(path: &str) -> bool {
    path.split_once('/')
        .is_some_and(|(folder, _)| folder.eq_ignore_ascii_case("templates"))
}

/// Equal blocks are numbered. The ids stay the same when a block gets a permanent one, so a queue
/// from before still finds every card.
pub(crate) fn block_temp_ids(path: &str, source: &str, blocks: &[Block]) -> Vec<String> {
    let mut seen = HashMap::new();
    let temp_id = |block: &Block| {
        let mut text = source[block.start..block.end].to_owned();
        if let Some(id) = &block.id {
            text = text.replacen(&format!(" ^{id}"), "", 1);
        }
        let count = seen.entry(text.clone()).or_insert(0);
        let number = match *count {
            0 => String::new(),
            n => format!("\n{n}"),
        };
        *count += 1;
        format!("h-{}", hash(&format!("{path}\n{text}{number}")))
    };
    blocks.iter().map(temp_id).collect()
}

fn hash(s: &str) -> String {
    let (mut h1, mut h2) = (0xdead_beef_u32, 0x41c6_ce57_u32);
    for unit in s.encode_utf16() {
        h1 = (h1 ^ u32::from(unit)).wrapping_mul(2_654_435_761);
        h2 = (h2 ^ u32::from(unit)).wrapping_mul(1_597_334_677);
    }
    let mix = |a: u32, b: u32| {
        (a ^ a >> 16).wrapping_mul(2_246_822_507) ^ (b ^ b >> 13).wrapping_mul(3_266_489_909)
    };
    h1 = mix(h1, h2);
    h2 = mix(h2, h1);
    base36(u64::from(h2 & 0x1f_ffff) << 32 | u64::from(h1))
}

fn base36(mut n: u64) -> String {
    let mut digits = Vec::new();
    while n > 0 || digits.is_empty() {
        digits.extend(char::from_digit((n % 36) as u32, 36));
        n /= 36;
    }
    digits.iter().rev().collect()
}

fn cloze() -> impl FnMut(&str) -> Option<usize> {
    delimited("{{", "}}")
}

pub(crate) fn clozes(text: &str) -> Vec<Cloze<'_>> {
    let parse = |range: Range<usize>| {
        let inside = &text[range.start + 2..range.end - 2];
        let numbered = inside
            .strip_prefix('c')
            .and_then(|rest| rest.split_once("::"))
            .filter(|(n, _)| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()));
        Cloze {
            range,
            group: numbered.map(|(n, _)| n),
            answer: numbered.map_or(inside, |(_, answer)| answer),
        }
    };
    let found = find_all(&mask_inline(text), cloze());
    found.into_iter().map(parse).collect()
}

fn replace_clozes(text: &str, clozes: &[Cloze], with: impl Fn(usize, &Cloze) -> String) -> String {
    let mut replaced = String::new();
    let mut at = 0;
    for (i, cloze) in clozes.iter().enumerate() {
        replaced += &text[at..cloze.range.start];
        replaced += &with(i, cloze);
        at = cloze.range.end;
    }
    replaced + &text[at..]
}

/// One card per group. Clozes without a number count up from 1.
fn cloze_sides(text: &str) -> Vec<Sides> {
    let clozes = clozes(text);
    let mut unnumbered = 0;
    let group = |cloze: &Cloze| match cloze.group {
        Some(group) => group.to_owned(),
        None => {
            unnumbered += 1;
            unnumbered.to_string()
        }
    };
    let groups: Vec<String> = clozes.iter().map(group).collect();
    let side = |group: &String| {
        let render = |asked: &dyn Fn(&str) -> String| {
            replace_clozes(text, &clozes, |i, cloze| {
                if groups[i] == *group {
                    asked(cloze.answer)
                } else {
                    cloze.answer.to_owned()
                }
            })
        };
        Sides {
            variant: format!("c{group}"),
            kind: CardKind::Cloze,
            front: render(&|_| CLOZE_BLANK.to_owned()),
            back: render(&|answer| format!("<mark class=\"cloze\">{answer}</mark>")),
        }
    };
    let mut seen = HashSet::new();
    let firsts = groups.iter().filter(|group| seen.insert(*group));
    let most = MAX_CLOZE_TEXT / text.encode_utf16().count().max(1);
    firsts.take(most.max(1)).map(side).collect()
}

fn delimiter_sides(note: &ParsedNote, i: usize, front_above: Option<&str>) -> Vec<Sides> {
    use CardKind::{Basic, Concept, Descriptor, List};
    let block = &note.blocks[i];
    let Some((at, delimiter)) = find_delimiter(&block.text) else {
        return Vec::new();
    };
    let front = trim(&block.text[..at]);
    let mut back = trim(&block.text[at + delimiter.len()..]).to_owned();
    let is_list = delimiter == ">>1.";
    if is_list || back.is_empty() {
        back = child_answer(note, i, is_list);
    }
    let side = |variant: &str, kind, front: &str, back: &str| Sides {
        variant: variant.to_owned(),
        kind,
        front: front.to_owned(),
        back: back.to_owned(),
    };
    let forward = |kind| side("f", kind, front, &back);
    let backward = |kind| side("b", kind, &back, front);
    match &delimiter[..2] {
        ">>" if is_list => vec![forward(List)],
        ">>" => vec![forward(Basic)],
        "<<" => vec![backward(Basic)],
        "<>" => vec![forward(Basic), backward(Basic)],
        "::" => vec![forward(Concept), backward(Concept)],
        _ => {
            let parent = front_above.unwrap_or(&note.title);
            let front = format!("{parent} › {front}");
            vec![side("f", Descriptor, &front, &back)]
        }
    }
}

/// The first delimiter outside of clozes, code, math and links, and its offset.
pub fn find_delimiter(text: &str) -> Option<(usize, &'static str)> {
    let masked = mask(&mask_inline(text), cloze());
    masked.char_indices().find_map(|(at, _)| {
        let starts = |delimiter: &&str| masked[at..].starts_with(delimiter);
        DELIMITERS.into_iter().find(starts).map(|found| (at, found))
    })
}

fn child_answer(note: &ParsedNote, i: usize, is_list: bool) -> String {
    let line = |(n, child): (usize, &Block)| {
        let bullet = if is_list {
            format!("{}. ", n + 1)
        } else {
            "- ".to_owned()
        };
        let below = format!("\n{}", " ".repeat(bullet.len()));
        bullet + &trim(&child.text).replace('\n', &below)
    };
    let lines: Vec<String> = children(&note.blocks, i).enumerate().map(line).collect();
    lines.join("\n")
}

/// The title and the blocks above, outermost first.
fn context<'a>(
    note: &'a ParsedNote,
    mut block: &'a Block,
    front_above: impl Fn(&Block) -> Option<&'a str>,
) -> String {
    let mut parts = Vec::new();
    while let Some(parent) = block.parent {
        parts.extend(front_above(block).filter(|part| !part.is_empty()));
        block = &note.blocks[parent];
    }
    if parts.last() != Some(&note.title.as_str()) {
        parts.push(&note.title);
    }
    parts.reverse();
    parts.join(" › ")
}

/// The front, with the answers of clozes in place. Code has none.
fn front_of(block: &Block) -> String {
    if block.is_code_item() {
        return String::new();
    }
    let text = &block.text;
    let front = find_delimiter(text).map_or(text.as_str(), |(at, _)| trim(&text[..at]));
    let front = replace_clozes(front, &clozes(front), |_, cloze| cloze.answer.to_owned());
    shortened(trim(&front), MAX_ABOVE)
}
