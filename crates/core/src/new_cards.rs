//! Cards that agents, highlights and suggestions add to notes.

use serde::{Deserialize, Serialize};

use crate::cards::{Card, CardKind, cards_from_note, clozes, find_delimiter};
use crate::edit::new_block_id;
use crate::markdown::{
    find_all, is_space, mask_inline, parse_note, strip_extension, trim, trim_start,
};
use crate::vault::{Error, Result, Vault};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NewCardKind {
    Basic,
    Reverse,
    Concept,
    Descriptor,
    Cloze,
    /// The back has an item on each line.
    Multiline,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct NewCard {
    /// Basic, or cloze if the back is empty.
    #[serde(rename = "type")]
    pub kind: Option<NewCardKind>,
    pub front: String,
    #[serde(default)]
    pub back: String,
}

fn as_code(text: &str) -> String {
    format!("`{}`", text.replace('`', "'"))
}

/// Text in which `std::vector`, `a >> b` or `{{ name }}` makes no card, because it is code.
pub fn literal(text: &str) -> String {
    let mut literal = String::new();
    let mut at = 0;
    for place in find_all(&mask_inline(text), card_syntax()) {
        literal += &text[at..place.start];
        literal += &as_code(&text[place.clone()]);
        at = place.end;
    }
    literal += &text[at..];
    if find_delimiter(&literal).is_some() || !clozes(&literal).is_empty() {
        return as_code(text);
    }
    literal
}

/// The length of the word with a delimiter or a cloze that `s` starts with, without the punctuation
/// at its end.
fn card_syntax() -> impl FnMut(&str) -> Option<usize> {
    const SYNTAX: [&str; 6] = [">>", "<<", "<>", "::", ";;", "{{"];
    /// No cloze is that long, and each one that nothing closes would search all of the text.
    const MAX_CLOZE: usize = 1000;
    // How much is left of the text after the last word without a delimiter.
    let mut left = usize::MAX;
    move |s| {
        if s.len() > left {
            return None;
        }
        let is_end = |c: char| c == '*' || c.is_control() || is_space(c);
        let word = &s[..s.find(is_end).unwrap_or(s.len())];
        let is_syntax = |at: &usize| SYNTAX.iter().any(|syntax| word[*at..].starts_with(syntax));
        let mut starts = word.char_indices().rev().map(|(at, _)| at);
        let Some(start) = starts.find(is_syntax) else {
            left = s.len() - word.len();
            return None;
        };
        let inside = &s[start + 2..];
        let mut places = inside
            .char_indices()
            .take(MAX_CLOZE + 1)
            .take_while(|(_, c)| s[start..].starts_with("{{") && !c.is_control());
        let close = places.find(|(at, _)| inside[*at..].starts_with("}}"));
        let start = start + 2 + close.map_or(0, |(at, _)| at + 2);
        let rest = &s[start..];
        let is_last = |at: &usize| {
            let after = &rest[*at..];
            let after = after.strip_prefix(['.', ',', '?', '!', ':']);
            let after = after.unwrap_or(&rest[*at..]);
            after.is_empty() || after.starts_with(is_end)
        };
        let mut ends = rest.char_indices().map(|(at, _)| at).chain([rest.len()]);
        ends.find(is_last).map(|len| start + len)
    }
}

/// At the end of a block the exponent in `x ^2` would be its id.
fn without_id(text: &str) -> String {
    let is_id = |c: char| c == '-' || c.is_ascii_alphanumeric();
    let start = text.trim_end_matches(is_id).strip_suffix('^');
    match start.filter(|start| !text.ends_with('^') && start.ends_with(is_space)) {
        Some(start) => format!("{start}{}", as_code(&text[start.len()..])),
        None => text.to_owned(),
    }
}

fn one_line(text: &str) -> String {
    let lines = text.split('\n').map(trim).filter(|line| !line.is_empty());
    lines.collect::<Vec<_>>().join(" ")
}

fn without_bullet(line: &str) -> &str {
    let item = trim_start(line).strip_prefix(['-', '*']);
    let item = item.filter(|item| item.starts_with(is_space));
    trim(item.unwrap_or(line))
}

/// The list item of a card. Fails if there is nothing to ask.
pub fn card_markdown(card: &NewCard, id: &str) -> Result<String> {
    let has_back = !trim(&card.back).is_empty();
    let kind = card.kind.unwrap_or(if has_back {
        NewCardKind::Basic
    } else {
        NewCardKind::Cloze
    });
    let front = one_line(&card.front);
    let back = card.back.replace("\r\n", "\n");
    let items = back.split('\n').map(without_bullet);
    let items: Vec<&str> = items.filter(|item| !item.is_empty()).collect();
    // A lone backtick or dollar sign can pair with one on the other side and hide the delimiter.
    for text in [literal as fn(&str) -> String, as_code] {
        let list = items.iter().map(|item| without_id(&text(item)));
        let list: String = list.map(|item| format!("\n  - {item}")).collect();
        let delimiter = match kind {
            NewCardKind::Basic => ">>",
            NewCardKind::Reverse => "<>",
            NewCardKind::Concept => "::",
            NewCardKind::Descriptor => ";;",
            NewCardKind::Cloze | NewCardKind::Multiline => ">>>",
        };
        let question = text(&front);
        let line = match kind {
            NewCardKind::Cloze => format!("- {front} ^{id}{list}"),
            NewCardKind::Multiline => format!("- {question} {delimiter} ^{id}{list}"),
            _ => {
                let back = text(&one_line(&card.back));
                format!("- {question} {delimiter} {back} ^{id}")
            }
        };
        let made = cards_from_note("", &parse_note("", &line), &line);
        let is_asked = made.first().is_some_and(|made| match kind {
            NewCardKind::Cloze => made.kind == CardKind::Cloze,
            _ => !front.is_empty() && has_back && made.front.ends_with(&question),
        });
        if is_asked && made.iter().all(|card| card.block_id.as_deref() == Some(id)) {
            return Ok(line);
        }
    }
    Err(Error::NoCard(format!(
        "\"{front}\" makes no card. It needs a back, or for a cloze {{{{braces}}}} around what is hidden, and no comment that hides them."
    )))
}

/// Adds the cards to the end of a note, which is created if it is missing. Returns its path and the
/// cards.
pub fn add_cards(
    vault: &mut Vault,
    path: &str,
    cards: &[NewCard],
    heading: &str,
) -> Result<(String, Vec<Card>)> {
    let is_note = strip_extension(path, "md").is_some();
    let path = vault.canonical(&format!("{path}{}", if is_note { "" } else { ".md" }))?;
    let mut ids: Vec<String> = Vec::new();
    while ids.len() < cards.len() {
        let id = new_block_id();
        if !ids.contains(&id) && vault.locate_block(&id)?.is_none() {
            ids.push(id);
        }
    }
    let lines = cards.iter().zip(&ids);
    let lines = lines.map(|(card, id)| card_markdown(card, id));
    let mut markdown = lines.collect::<Result<Vec<_>>>()?.join("\n");
    if !heading.is_empty() {
        let heading = without_id(&literal(&one_line(heading)));
        markdown = format!("\n## {heading}\n\n{markdown}");
    }
    let before = match vault.read(&path) {
        Err(Error::NotFound(_)) => String::new(),
        note => note?.content,
    };
    let is_new = |card: &Card| card.block_id.as_ref().is_some_and(|id| ids.contains(id));
    let after = format!("{before}\n{markdown}");
    let made = cards_from_note(&path, &parse_note(&path, &after), &after);
    let counts = |id: &String| made.iter().any(|card| card.block_id.as_ref() == Some(id));
    if !ids.iter().all(counts) {
        return Err(Error::NoCard(format!(
            "Cards at the end of {path} would not count. Either code there is not closed, or the note is a template."
        )));
    }
    vault.append(&path, &markdown)?;
    let cards = vault.cards()?.iter().map(|row| &row.card);
    let cards = cards.filter(|card| is_new(card)).cloned().collect();
    Ok((path, cards))
}
