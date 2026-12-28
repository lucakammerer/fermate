//! The patterns that the exports have in common. JavaScript decides what a space or a line is, as
//! in the core.

use fermate_core::markdown::is_space;

/// `TextDecoder` in JavaScript, which removes a byte order mark.
pub fn decode(bytes: &[u8]) -> String {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    String::from_utf8_lossy(bytes).into_owned()
}

pub fn text(bytes: &[u8]) -> String {
    without_mark(&decode(bytes)).to_owned()
}

pub fn without_mark(text: &str) -> &str {
    text.strip_prefix('\u{feff}').unwrap_or(text)
}

pub fn is_line_end(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// `\w` in JavaScript.
pub fn is_word(c: char) -> bool {
    c == '_' || c.is_ascii_alphanumeric()
}

pub fn is_reserved(c: char) -> bool {
    matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|')
}

/// At most one blank line after the other.
pub fn squeeze_blank_lines(text: &str) -> String {
    let mut line_ends = 0;
    let is_kept = |c: &char| {
        line_ends = if *c == '\n' { line_ends + 1 } else { 0 };
        line_ends <= 2
    };
    text.chars().filter(is_kept).collect()
}

/// Replaces `open`, a text without the first character of `close`, and `close`.
pub fn replace_enclosed(
    text: &str,
    open: &str,
    close: &str,
    replacement: impl Fn(&str) -> String,
) -> String {
    let stop = &close[..1];
    let mut replaced = String::new();
    let mut rest = text;
    while let Some(start) = rest.find(open) {
        let inside = start + open.len();
        let Some(len) = rest[inside..].find(stop) else {
            break;
        };
        let end = inside + len;
        if let Some(after) = rest[end..].strip_prefix(close).filter(|_| len > 0) {
            replaced += &rest[..start];
            replaced += &replacement(&rest[inside..end]);
            rest = after;
        } else {
            // All that open before `end` do not close either.
            replaced += &rest[..end];
            rest = &rest[end..];
        }
    }
    replaced + rest
}

/// `#[[a b]]` as a link, `#[[tag]]` as a tag.
pub fn convert_tags(text: &str) -> String {
    replace_enclosed(text, "#[[", "]]", |tag| {
        if tag.contains(is_space) {
            format!("[[{tag}]]")
        } else {
            format!("#{tag}")
        }
    })
}

/// `decodeURIComponent` in JavaScript, none if it throws an error.
pub fn decode_uri_component(text: &str) -> Option<String> {
    let mut parts = text.split('%');
    let mut decoded = parts.next()?.as_bytes().to_vec();
    for part in parts {
        let (hex, rest) = part.split_at_checked(2)?;
        let digit = |at: usize| char::from(hex.as_bytes()[at]).to_digit(16);
        decoded.push((digit(0)? * 16 + digit(1)?) as u8);
        decoded.extend_from_slice(rest.as_bytes());
    }
    String::from_utf8(decoded).ok()
}
