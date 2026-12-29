//! Code, properties and links, which the Markdown of all exports has.

use std::collections::HashSet;

use fermate_core::import::{Files, file_name, stem, wikilink};
use fermate_core::markdown::{is_letter_or_number, is_space, strip_extension, trim_start};

use crate::text::{decode_uri_component, is_line_end, quoted};

/// Stands for a code block, up to `END`.
pub const BLOCK: char = '\u{e000}';
/// Stands for inline code, up to `END`.
pub const INLINE: char = '\u{e001}';
const END: char = '\u{e002}';

/// YAML with values that are written already. A key that comes twice would make all of it
/// unreadable.
pub fn frontmatter(properties: &[(String, String)]) -> String {
    if properties.is_empty() {
        return String::new();
    }
    let mut names = HashSet::new();
    let mut yaml = "---\n".to_owned();
    for (name, value) in properties {
        let numbered = (2..).map(|n| format!("{name} ({n})"));
        let mut keys = std::iter::once(name.clone()).chain(numbered);
        let key = keys
            .find(|key| names.insert(key.clone()))
            .unwrap_or_default();
        let is_plain = key.starts_with(is_letter_or_number)
            && key
                .chars()
                .all(|c| is_letter_or_number(c) || "_()/.-".contains(c));
        let key = if is_plain { key } else { quoted(&key) };
        yaml += &format!("{key}: {value}\n");
    }
    yaml + "---\n"
}

/// Hides the code of a note from `edit`.
pub fn outside_code(text: &str, edit: impl FnOnce(&str) -> String) -> String {
    let mut blocks = Vec::new();
    let hidden = hide(text, BLOCK, &mut blocks, next_block);
    let mut inline = Vec::new();
    let hidden = hide(&hidden, INLINE, &mut inline, next_inline);
    // Inline code can have a block in it.
    let shown = show(&edit(&hidden), INLINE, &inline);
    show(&shown, BLOCK, &blocks)
}

/// Without code behind it, the mark is a letter of the text.
fn show(text: &str, mark: char, code: &[&str]) -> String {
    let mut shown = String::new();
    let mut rest = text;
    while let Some(at) = rest.find(mark) {
        let number = &rest[at + mark.len_utf8()..];
        let hidden = number.split_once(END).and_then(|(i, after)| {
            let i: usize = i.parse().ok().filter(|_| !i.starts_with('+'))?;
            Some((*code.get(i)?, after))
        });
        let (code, after) = hidden.unwrap_or((&rest[at..rest.len() - number.len()], number));
        shown += &rest[..at];
        shown += code;
        rest = after;
    }
    shown + rest
}

/// `next` returns the start and the end of the next code from an offset on.
fn hide<'a>(
    text: &'a str,
    mark: char,
    code: &mut Vec<&'a str>,
    next: fn(&str, usize) -> Option<(usize, usize)>,
) -> String {
    let mut hidden = String::new();
    let mut at = 0;
    while let Some((start, end)) = next(text, at) {
        hidden += &format!("{}{mark}{}{END}", &text[at..start], code.len());
        code.push(&text[start..end]);
        at = end;
    }
    hidden + &text[at..]
}

fn is_blank(c: char) -> bool {
    matches!(c, ' ' | '\t')
}

/// A code block, also one in list items and quotes.
fn next_block(text: &str, from: usize) -> Option<(usize, usize)> {
    let is_start = |at: usize| text[..at].chars().next_back().is_none_or(is_line_end);
    let mut line = from;
    loop {
        if is_start(line) {
            let start = text.len() - after_markers(&text[line..]).len();
            if let Some(len) = block_len(&text[start..]) {
                return Some((start, start + len));
            }
        }
        line += text[line..].find(is_line_end)?;
        line += text[line..].chars().next().map_or(0, char::len_utf8);
    }
}

fn after_markers(line: &str) -> &str {
    let mut rest = line.trim_start_matches(is_blank);
    while let Some(after) = rest.strip_prefix(['-', '*', '+', '>'])
        && after.starts_with(is_blank)
    {
        rest = after.trim_start_matches(is_blank);
    }
    rest
}

/// The length of the code block that a text starts with. Without an end it goes on to the end of
/// the text.
fn block_len(text: &str) -> Option<usize> {
    let bar = text.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    let info = text.trim_start_matches(bar);
    let (fence, info) = (&text[..text.len() - info.len()], info.split_once('\n')?.0);
    if fence.len() < 3 || bar == '`' && info.contains(bar) {
        return None;
    }
    let mut at = fence.len() + info.len() + 1;
    loop {
        let line = text[at..].trim_start_matches(is_blank);
        if let Some(after) = line.strip_prefix(fence) {
            return Some(text.len() - after.trim_start_matches(['`', '~']).len());
        }
        match text[at..].find('\n') {
            Some(len) => at += len + 1,
            None => return Some(text.len()),
        }
    }
}

/// Between as many backticks on one line.
fn next_inline(text: &str, from: usize) -> Option<(usize, usize)> {
    let mut at = from;
    loop {
        let start = at + text[at..].find('`')?;
        let ticks = |at: usize| text[at..].len() - text[at..].trim_start_matches('`').len();
        let len = ticks(start);
        at = start + len;
        let line = at + text[at..].find('\n').unwrap_or(text.len() - at);
        let mut close = at;
        while let Some(next) = text[close..line].find('`') {
            let found = ticks(close + next);
            close += next + found;
            if found == len {
                return Some((start, close));
            }
        }
    }
}

struct Link<'a> {
    label: &'a str,
    href: &'a str,
    len: usize,
}

/// The Markdown link that a text starts with, from its first bracket on. The label and the address
/// can have brackets in them.
fn link(text: &str) -> Option<Link<'_>> {
    let label = nested(text, '[', ']', |c| c == '\n')?;
    let address = &text[label.len() + 2..];
    let href = nested(address, '(', ')', is_space).filter(|href| !href.is_empty())?;
    Some(Link {
        label,
        href,
        len: label.len() + href.len() + 4,
    })
}

/// What is between two brackets, with at most one more pair in it at a time.
fn nested(text: &str, open: char, close: char, is_end: fn(char) -> bool) -> Option<&str> {
    let inside = text.strip_prefix(open)?;
    let mut depth = 0;
    for (at, c) in inside.char_indices() {
        if c == open {
            depth += 1;
        } else if c == close && depth == 0 {
            return Some(&inside[..at]);
        } else if c == close {
            depth -= 1;
        }
        if depth > 1 || is_end(c) {
            return None;
        }
    }
    None
}

/// Turns relative links into wikilinks. Links to files that are not in the export stay.
pub fn relink(path: &str, text: &str, files: &Files) -> String {
    let folder = &path[..path.len() - file_name(path).len()];
    let lines = text.split('\n').map(|line| {
        if line.contains("](") {
            relink_line(folder, line, files, trim_start(line).starts_with('|'))
        } else {
            line.to_owned()
        }
    });
    lines.collect::<Vec<_>>().join("\n")
}

fn relink_line(folder: &str, line: &str, files: &Files, in_table: bool) -> String {
    let mut relinked = String::new();
    let mut rest = line;
    while let Some(at) = rest.find('[') {
        let Some(link) = link(&rest[at..]) else {
            relinked += &rest[..=at];
            rest = &rest[at + 1..];
            continue;
        };
        let before = &rest[..at];
        rest = &rest[at + link.len..];
        let is_embed = before.ends_with('!');
        relinked += before.strip_suffix('!').unwrap_or(before);
        relinked += &convert(folder, &link, files, is_embed, in_table);
    }
    relinked + rest
}

fn convert(folder: &str, link: &Link, files: &Files, is_embed: bool, in_table: bool) -> String {
    let Link { label, href, .. } = *link;
    let inner = || relink_line(folder, label, files, in_table);
    let href_path = href.split('#').next().unwrap_or_default();
    // A name with a plain % is not encoded.
    let decoded = decode_uri_component(href_path).unwrap_or_else(|| href_path.to_owned());
    let source = resolve(folder, &decoded);
    let Some(target) = files.find(&source).filter(|_| !decoded.is_empty()) else {
        let label = if label.contains("](") {
            inner()
        } else {
            label.to_owned()
        };
        return format!("{}[{label}]({href})", if is_embed { "!" } else { "" });
    };
    let name = files.link(target);
    let is_note = strip_extension(target, "md").is_some();
    if in_table && !is_embed && !label.is_empty() && label != name && is_note {
        return format!("[{label}]({})", encode_uri(&files.path(&source)));
    }
    // A wikilink cannot hold the image in it.
    if label.contains("](") {
        return format!("{} {}", inner(), wikilink(&name, "", false));
    }
    let file = file_name(&decoded);
    let without_end = file.rsplit_once('.').map_or(file, |(name, _)| name);
    let is_same = label == file || stem(label) == stem(file) || label == without_end;
    let label = if in_table || is_same { "" } else { label };
    wikilink(&name, label, is_embed)
}

/// The path that a link in a note of `folder` leads to.
fn resolve(folder: &str, link: &str) -> String {
    let mut names: Vec<&str> = folder.split_terminator('/').collect();
    for name in link.split('/') {
        match name {
            ".." => drop(names.pop()),
            "." => {}
            _ => names.push(name),
        }
    }
    names.join("/")
}

/// `encodeURI` in JavaScript, and brackets, which would end the link.
fn encode_uri(path: &str) -> String {
    let is_plain = |b: u8| b.is_ascii_alphanumeric() || b";,/?:@&=+$-_.!~*'#".contains(&b);
    let encoded = path.bytes().map(|b| match b {
        b if is_plain(b) => char::from(b).to_string(),
        b => format!("%{b:02X}"),
    });
    encoded.collect()
}
