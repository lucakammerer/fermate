//! What the interface shows of notes and adds to them, on top of the vault.

use std::collections::HashSet;
use std::ops::Range;

use serde::{Deserialize, Serialize};

use crate::edit::new_block_id;
use crate::markdown::{
    Block, BlockKind, basename, find_all, is_letter_or_number, is_mark, is_space, is_unspaced,
    mask_inline, mask_unlinkable, masked_tags, nfc, parse_blocks, strip_eol, strip_extension,
    subtree_end, trim, without_id,
};
use crate::new_cards::{NewCard, NewCardKind, card_markdown, literal};
use crate::schedule::timestamp;
use crate::vault::{Base, Error, NoteLine, Result, Vault, split_extension};

const PREVIEW_LINES: usize = 40;

#[derive(Clone, Debug, Serialize)]
pub struct Preview {
    pub path: String,
    pub title: String,
    pub markdown: String,
}

/// The start of what a link in the note `from` points to: a note, or a block or heading in it.
pub fn preview(vault: &Vault, target: &str, from: Option<&str>) -> Result<Preview> {
    let not_found = || Error::NotFound(target.to_owned());
    let lead = vault.lead(target, false, from)?;
    let lead = lead.filter(|(path, _)| strip_extension(path, "md").is_some());
    let (path, anchor) = lead.ok_or_else(not_found)?;
    let anchor = anchor.strip_prefix('#').unwrap_or_default();
    let source = vault.read(&path)?.content;
    let title = title_of(vault, &path)?.unwrap_or_else(|| basename(&path).to_owned());

    let blocks = parse_blocks(&source);
    let first = blocks.first();
    let frontmatter = first.filter(|block| block.kind == BlockKind::Frontmatter);
    let mut shown = frontmatter.map_or(0, |block| block.end)..source.len();
    let mut indent = 0;
    if let Some(id) = anchor.strip_prefix('^') {
        let i = blocks.iter().position(|b| b.id.as_deref() == Some(id));
        let i = i.ok_or_else(not_found)?;
        shown = blocks[i].start..subtree_end(&blocks, i);
        let line = source[shown.clone()].split('\n').next();
        indent = line.map_or(0, |line| line.chars().take_while(|c| is_space(*c)).count());
    } else if !anchor.is_empty() {
        let headings = blocks.iter().filter(|b| b.kind == BlockKind::Heading);
        let headings: Vec<&Block> = headings.collect();
        if let Some(at) = heading_at(&headings, anchor) {
            let mut below = headings[at + 1..].iter();
            let next = below.find(|b| b.level <= headings[at].level);
            shown = headings[at].end..next.map_or(source.len(), |next| next.start);
        }
    } else {
        let mut text = blocks
            .iter()
            .filter(|b| !matches!(b.kind, BlockKind::Frontmatter | BlockKind::Blank));
        if let Some(heading) = text.next().filter(|b| b.level == 1) {
            shown.start = heading.end;
        }
    }

    let is_shown = |block: &&Block| shown.start <= block.start && block.end <= shown.end;
    let text = blocks.iter().filter(is_shown);
    let text: String = text.map(|block| without_id(&source, block)).collect();
    let lines = text.split_inclusive('\n').map(|line| {
        let margin = line.chars().take(indent).take_while(|c| is_space(*c));
        let margin: usize = margin.map(char::len_utf8).sum();
        strip_eol(line.get(margin..).unwrap_or_default())
    });
    let text = lines.collect::<Vec<_>>().join("\n");
    let lines: Vec<&str> = trim(&text).split('\n').collect();
    let start = lines[..lines.len().min(PREVIEW_LINES)].join("\n");
    let more = if lines.len() > PREVIEW_LINES {
        "\n…"
    } else {
        ""
    };
    Ok(Preview {
        path,
        title,
        markdown: format!("{}{more}", trim(&start)),
    })
}

/// The heading that a link means. Obsidian leaves out punctuation and can name the headings above
/// it first, as in `Cell#Parts#Wall`.
fn heading_at(headings: &[&Block], anchor: &str) -> Option<usize> {
    let without_punctuation = |text: &str| {
        let is_word = |c: char| matches!(c, '-' | '_' | '\'') || !c.is_ascii_punctuation();
        let words = text.split(|c| is_space(c) || !is_word(c));
        let words: Vec<&str> = words.filter(|word| !word.is_empty()).collect();
        words.join(" ").to_lowercase()
    };
    let nested = |names: Vec<&str>| {
        let mut found = None;
        for name in names.into_iter().map(without_punctuation) {
            if name.is_empty() {
                continue;
            }
            let from = found.map_or(0, |at| at + 1);
            let mut rest = headings[from..].iter();
            found = Some(from + rest.position(|b| without_punctuation(&b.text) == name)?);
        }
        found
    };
    let wanted = trim(anchor).to_lowercase();
    let exact = |b: &&Block| trim(&b.text).to_lowercase() == wanted;
    let found = headings.iter().position(exact);
    found
        .or_else(|| nested(vec![anchor]))
        .or_else(|| nested(anchor.split('#').collect()))
}

fn title_of(vault: &Vault, path: &str) -> Result<Option<String>> {
    let mut files = vault.files()?.into_iter();
    Ok(files.find(|file| file.path == path).map(|file| file.title))
}

#[derive(Clone, Debug, Serialize)]
pub struct Tagged {
    /// The notes that have the tag only in their frontmatter.
    pub notes: Vec<NoteRef>,
    pub lines: Vec<NoteLine>,
}

#[derive(Clone, Debug, Serialize)]
pub struct NoteRef {
    pub path: String,
    pub title: String,
}

/// A line in which links and tags count.
struct ProseLine<'a> {
    kind: BlockKind,
    line: usize,
    start: usize,
    text: &'a str,
    /// The same without the id of the block.
    shown: String,
    /// The same with a mask on what hides links and tags.
    masked: String,
}

impl ProseLine<'_> {
    fn found_in(&self, path: &str, title: &str) -> NoteLine {
        NoteLine {
            path: path.to_owned(),
            title: title.to_owned(),
            line: self.line,
            text: trim(&self.shown).to_owned(),
        }
    }
}

fn prose_lines(source: &str, mask: fn(&str) -> String) -> Vec<ProseLine<'_>> {
    let mut lines = Vec::new();
    for block in parse_blocks(source).iter().filter(|block| block.is_prose()) {
        let text = &source[block.start..block.end];
        let masked = mask(text);
        let shown = without_id(source, block);
        let mut shown = shown.split_inclusive('\n');
        let mut at = 0;
        for (i, text) in text.split_inclusive('\n').enumerate() {
            lines.push(ProseLine {
                kind: block.kind,
                line: block.line + i,
                start: block.start + at,
                text,
                shown: shown.next().unwrap_or_default().to_owned(),
                masked: masked[at..at + text.len()].to_owned(),
            });
            at += text.len();
        }
    }
    lines
}

/// Where a tag is, with or without its `#`.
pub fn tagged(vault: &Vault, tag: &str) -> Result<Tagged> {
    let wanted = nfc(tag.strip_prefix('#').unwrap_or(tag)).to_lowercase();
    let is_meant = |tag: &str| tag.to_lowercase() == wanted;
    let (mut notes, mut lines) = (Vec::new(), Vec::new());
    for file in vault.files()? {
        if !vault.tags_of(&file.path)?.iter().any(|tag| is_meant(tag)) {
            continue;
        }
        // Another program may have deleted the note a moment ago.
        let Some(source) = vault.text(&file.path)? else {
            continue;
        };
        let mut found = prose_lines(&source, mask_inline);
        found.retain(|line| masked_tags(&line.masked).any(|tag| is_meant(&tag)));
        lines.extend(
            found
                .iter()
                .map(|line| line.found_in(&file.path, &file.title)),
        );
        if found.is_empty() {
            let (path, title) = (file.path, file.title);
            notes.push(NoteRef { path, title });
        }
    }
    Ok(Tagged { notes, lines })
}

/// The names under which other notes may mention this one, but not very short ones and none that
/// `[[...]]` cannot hold.
fn names(title: &str, path: &str) -> Vec<String> {
    if path.contains([']', '|']) {
        return Vec::new();
    }
    let mut names = vec![nfc(title), nfc(basename(path))];
    names.dedup();
    names.retain(|name| {
        if name.contains(']') {
            return false;
        }
        let chars: Vec<char> = name.chars().collect();
        let mut pairs = chars.windows(2);
        name.encode_utf16().count() >= 3 || pairs.any(|pair| pair.iter().all(|c| is_unspaced(*c)))
    });
    names
}

/// In a table the `|` of a link would start a new cell, and other links name a heading by its text.
fn linkable(source: &str) -> impl Iterator<Item = ProseLine<'_>> {
    let lines = prose_lines(source, mask_unlinkable).into_iter();
    lines.filter(|line| !matches!(line.kind, BlockKind::Table | BlockKind::Heading))
}

/// The first place of the name as whole words, in any case. One in Chinese or Japanese can stand
/// right next to other letters. Both texts are in NFC.
fn find_name(text: &str, name: &str) -> Option<Range<usize>> {
    let is_same = |a: char, b: char| a == b || a.to_lowercase().eq(b.to_lowercase());
    let is_in_word = |c: char| is_letter_or_number(c) && !is_unspaced(c);
    text.char_indices().find_map(|(start, _)| {
        let mut rest = text[start..].chars();
        let is_name = name
            .chars()
            .all(|c| rest.next().is_some_and(|other| is_same(c, other)));
        if !is_name {
            return None;
        }
        let end = text.len() - rest.as_str().len();
        let mut before = text[..start].chars().rev().skip_while(|c| is_mark(*c));
        let after = rest.next();
        let is_start = name.starts_with(is_unspaced) || !before.next().is_some_and(is_in_word);
        let is_end = name.ends_with(is_unspaced) || !after.is_some_and(is_in_word);
        (is_start && is_end && !after.is_some_and(is_mark)).then_some(start..end)
    })
}

/// How long the start of a text is that is `composed` in NFC.
fn length_of(text: &str, composed: &str) -> usize {
    let mut lengths = text.char_indices().map(|(at, _)| at);
    let length = lengths.find(|at| nfc(&text[..*at]) == composed);
    length.unwrap_or(text.len())
}

/// The lines of notes without a link to this one that mention its name.
pub fn unlinked(vault: &Vault, path: &str) -> Result<Vec<NoteLine>> {
    let Some(title) = title_of(vault, path)? else {
        return Ok(Vec::new());
    };
    let names = names(&title, path);
    let linked = vault.backlinks(path)?.into_iter().map(|link| link.path);
    let mut done: HashSet<String> = linked.chain([path.to_owned()]).collect();
    let mut mentions = Vec::new();
    for name in &names {
        for (note, title) in vault.notes_with(name)? {
            if mentions.len() >= 50 || !done.insert(note.clone()) {
                continue;
            }
            let source = vault.text(&note)?.unwrap_or_default();
            let has_name = |line: &ProseLine| {
                let text = nfc(&line.masked);
                names.iter().any(|name| find_name(&text, name).is_some())
            };
            let found = linkable(&source).filter(has_name);
            mentions.extend(found.map(|line| line.found_in(&note, &title)));
        }
    }
    mentions.truncate(50);
    Ok(mentions)
}

/// Makes a link of the first mention of `target` on this line. Does nothing if it is gone.
pub fn link_mention(vault: &mut Vault, path: &str, line: usize, target: &str) -> Result<()> {
    vault.edit_with(path, |vault, source| {
        let title = title_of(vault, target)?;
        let title = title.ok_or_else(|| Error::NotFound(target.to_owned()))?;
        let mut link = nfc(basename(target));
        if vault.resolve(&link, Some(path))?.as_deref() != Some(target) {
            link = strip_extension(target, "md").unwrap_or(target).to_owned();
        }
        let mut linked = source.to_owned();
        if let Some(place) = linkable(source).find(|place| place.line == line) {
            let composed = nfc(&place.masked);
            let names = names(&title, target).into_iter();
            if let Some(found) = names.filter_map(|name| find_name(&composed, &name)).next() {
                let length_to = |at| length_of(&place.masked, &composed[..at]);
                let found = length_to(found.start)..length_to(found.end);
                let text = &place.text[found.clone()];
                let link = if nfc(text) == link {
                    text.to_owned()
                } else {
                    format!("{link}|{text}")
                };
                let range = place.start + found.start..place.start + found.end;
                linked.replace_range(range, &format!("[[{link}]]"));
            }
        }
        Ok(linked)
    })?;
    Ok(())
}

/// The path of the note of this day, which is made from `Templates/Daily.md` if there is none.
pub fn daily_note(vault: &mut Vault, now: i64) -> Result<String> {
    let now = vault.time_zone().to_datetime(timestamp(now));
    let day = now.date().to_string();
    let path = format!("Daily/{day}.md");
    if vault.root().join(&path).exists() {
        return Ok(path);
    }
    let mut files = vault.files()?.into_iter().map(|file| file.path);
    let body = match files.find(|path| path.eq_ignore_ascii_case("templates/daily.md")) {
        Some(template) => {
            let time = now.strftime("%H:%M").to_string();
            fill_template(&vault.read(&template)?.content, &day, &time)
        }
        None => format!("# {day}\n\n- "),
    };
    match vault.write(&path, &body, Base::New) {
        // With a conflict, another program was faster.
        Ok(_) | Err(Error::Conflict { .. }) => Ok(path),
        Err(error) => Err(error),
    }
}

fn fill_template(template: &str, day: &str, time: &str) -> String {
    let value = |text: &str| {
        let (name, _) = text.strip_prefix("{{")?.split_once("}}")?;
        let value = match trim(name) {
            "date" | "title" => day,
            "time" => time,
            _ => return None,
        };
        Some((name.len() + 4, value))
    };
    let mut filled = template.to_owned();
    for place in find_all(template, |text| Some(value(text)?.0))
        .into_iter()
        .rev()
    {
        if let Some((_, value)) = value(&template[place.clone()]) {
            filled.replace_range(place, value);
        }
    }
    filled
}

/// Returns the path that the file got.
pub fn save_attachment(vault: &mut Vault, name: &str, content: &[u8]) -> Result<String> {
    let name = name.replace(|c| r#"\/:*?"<>|#^[]"#.contains(c), "-");
    let mut name = single_spaced(&name);
    if name.is_empty() {
        name = "file".to_owned();
    }
    let (stem, extension) = split_extension(&name);
    let mut path = format!("Attachments/{name}");
    let find = |vault: &Vault| {
        let mut n = 2;
        while vault.root().join(&path).exists() {
            path = format!("Attachments/{stem} {n}{extension}");
            n += 1;
        }
        path.clone()
    };
    vault.write_binary(find, content)?;
    Ok(path)
}

fn single_spaced(text: &str) -> String {
    let words = text.split(is_space).filter(|word| !word.is_empty());
    words.collect::<Vec<_>>().join(" ")
}

/// What was marked in a PDF, as it is or as a card.
#[derive(Clone, Debug, Deserialize)]
pub struct Highlight {
    pub pdf: String,
    pub page: u32,
    pub text: String,
    /// Where it goes if not to the note with the highlights of the PDF.
    pub note: Option<String>,
    pub card: Option<HighlightCard>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct HighlightCard {
    pub front: String,
    pub back: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Highlighted {
    pub path: String,
    pub block_id: String,
}

pub fn add_highlight(vault: &mut Vault, highlight: &Highlight) -> Result<Highlighted> {
    let pdf = &highlight.pdf;
    let stem = strip_extension(pdf, "pdf").unwrap_or(pdf);
    let default = || format!("{stem} highlights.md");
    let note = highlight.note.clone().unwrap_or_else(default);
    let name = pdf.rsplit('/').next().unwrap_or(pdf);
    let link = format!("[[{name}#page={}]]", highlight.page);
    let id = new_block_id();
    let markdown = match &highlight.card {
        Some(HighlightCard { front, back }) => {
            let card = NewCard {
                kind: Some(NewCardKind::Basic),
                front: single_spaced(front),
                back: single_spaced(back),
            };
            format!("{}\n  - {link}", card_markdown(&card, &id)?)
        }
        None => {
            let text = literal(&single_spaced(&highlight.text));
            format!("- {text} {link} ^{id}")
        }
    };
    let title = basename(stem);
    let start = format!("---\nsource: \"[[{name}]]\"\n---\n# {title}\n\n");
    let path = vault.append_after(&note, &start, &markdown)?.path;
    Ok(Highlighted { path, block_id: id })
}
