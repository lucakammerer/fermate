use std::collections::HashMap;

use saphyr_parser::{Event, Marker, Parser, ScalarStyle, ScanError, StrInput, Tag};
use serde_json::{Map, Value};

use crate::markdown::trim_start;

/// Protects the stack, no note nests its properties this deep.
const MAX_DEPTH: usize = 100;
/// Protects the memory from aliases of aliases, with the limit of the `yaml` package.
const MAX_ALIASES: usize = 100;

/// Something that is not YAML, or that JSON has no value for.
struct Invalid;

impl From<ScanError> for Invalid {
    fn from(_: ScanError) -> Self {
        Self
    }
}

/// The properties between the `---` lines of `raw`, none if they are not a valid YAML mapping.
pub fn parse_frontmatter(raw: &str) -> Map<String, Value> {
    let Some(yaml) = yaml_of(raw, "") else {
        return Map::new();
    };
    let mut composer = Composer {
        parser: Parser::new_from_str(&yaml),
        anchors: HashMap::new(),
        depth: 0,
    };
    match composer.document() {
        Ok(Value::Object(properties)) => properties,
        _ => Map::new(),
    }
}

/// The YAML between the `---` lines without what the parsers stumble over, or with `fill` in place
/// of each such character in a line that is not empty then. None if a tab makes it invalid.
fn yaml_of(raw: &str, fill: &str) -> Option<String> {
    let raw = join_surrogates(&raw.replace(['\r', '\0', '\u{feff}'], fill), fill);
    let mut lines: Vec<&str> = raw.lines().skip(1).collect();
    lines.pop();
    let mut yaml = String::new();
    for line in lines {
        match (line.chars().next(), trim_start(line).chars().next()) {
            (Some('\t' | '#'), None | Some('#')) => {}
            (Some('\t'), _) => return None,
            _ => yaml += line,
        }
        yaml.push('\n');
    }
    Some(yaml)
}

/// Where the texts in quotes start, none if YAML cannot read the properties.
pub(crate) fn quoted_texts(raw: &str) -> Vec<usize> {
    let mut quoted = Vec::new();
    if parse_frontmatter(raw).is_empty() {
        return quoted;
    }
    let yaml = yaml_of(raw, " ").unwrap_or_default();
    // The index of a marker counts some characters in comments as more than one.
    let place = |marker: Marker| {
        let lines = raw.split_inclusive('\n').take(marker.line());
        let start = lines.map(str::len).sum();
        let before = raw[start..].chars().take(marker.col());
        start + before.map(char::len_utf8).sum::<usize>()
    };
    // The parser repeats an error forever.
    for (event, at) in Parser::new_from_str(&yaml).map_while(Result::ok) {
        let quote = match event {
            Event::Scalar(_, ScalarStyle::SingleQuoted, ..) => '\'',
            Event::Scalar(_, ScalarStyle::DoubleQuoted, ..) => '"',
            _ => continue,
        };
        let start = place(at.start);
        // A tag or an anchor in front of the text counts as a part of it, and so does a comment
        // after it.
        let is_start = |at: &usize| *at == start || raw[..*at].ends_with([' ', '\t', '\n']);
        let mut quotes = raw[start..].match_indices(quote).map(|(at, _)| start + at);
        quoted.extend(quotes.find(is_start));
    }
    quoted
}

/// What the text in quotes that `source` starts with stands for, and where each byte of it and the
/// quote after it come from.
pub(crate) fn unquote(source: &str) -> (String, Vec<usize>) {
    let (quote, inside) = source.split_at(1);
    let mut text = String::new();
    let mut places = Vec::new();
    let mut at = 0;
    while let Some(c) = inside[at..].chars().next() {
        let token = token(&inside[at..], quote);
        if token == quote {
            break;
        }
        if token.len() > c.len_utf8() {
            text += &unquoted_token(&format!("{quote}{token}{quote}"));
        } else {
            text.push(c);
        }
        places.resize(text.len(), at + 1);
        at += token.len();
    }
    places.push(at + 1);
    (text, places)
}

/// The line break, escape or character that this text in quotes starts with.
fn token<'a>(text: &'a str, quote: &str) -> &'a str {
    let blank = |s: &str| s.len() - s.trim_start_matches([' ', '\t', '\r', '\n']).len();
    let gap = blank(text);
    if text[..gap].contains('\n') {
        return &text[..gap];
    }
    let escape = text.strip_prefix('\\').filter(|_| quote == "\"");
    let Some(escape) = escape else {
        let len = if quote == "'" && text.starts_with("''") {
            2
        } else {
            1
        };
        return first_chars(text, len);
    };
    if escape.starts_with(['\n', '\r']) {
        return &text[..1 + blank(escape)];
    }
    let pair = first_chars(text, 12);
    first_chars(
        text,
        match escape.chars().next() {
            Some('u') if join_surrogates(pair, "") != pair => 12,
            Some('x') => 4,
            Some('u') => 6,
            Some('U') => 10,
            _ => 2,
        },
    )
}

fn first_chars(text: &str, count: usize) -> &str {
    let len = text.chars().take(count).map(char::len_utf8).sum();
    &text[..len]
}

fn unquoted_token(quoted: &str) -> String {
    let yaml = join_surrogates(quoted, "");
    let mut events = Parser::new_from_str(&yaml).map_while(Result::ok);
    let text = events.find_map(|(event, _)| match event {
        Event::Scalar(text, ..) => Some(text.into_owned()),
        _ => None,
    });
    text.unwrap_or_default()
}

/// JSON writes characters beyond U+FFFF as two escapes, `\ud83e\udde0`, the YAML parser wants one.
/// That one is two characters shorter.
fn join_surrogates(yaml: &str, fill: &str) -> String {
    let mut joined = String::new();
    let mut rest = yaml;
    while let Some(at) = rest.find('\\') {
        joined += &rest[..at];
        rest = &rest[at..];
        let unit = |at| u16::from_str_radix(rest.get(at..at + 6)?.strip_prefix("\\u")?, 16).ok();
        let pair = unit(0).zip(unit(6)).map(|(high, low)| [high, low]);
        if let Some(Ok(c)) = pair.and_then(|pair| char::decode_utf16(pair).next())
            && c.len_utf16() == 2
        {
            joined += &format!("\\U{:08x}{fill}{fill}", u32::from(c));
            rest = &rest[12..];
        } else {
            let escaped = rest.chars().take(2).map(char::len_utf8).sum();
            joined += &rest[..escaped];
            rest = &rest[escaped..];
        }
    }
    joined + rest
}

struct Anchor {
    value: Value,
    aliases: usize,
    uses: usize,
}

struct Composer<'a> {
    parser: Parser<'a, StrInput<'a>>,
    anchors: HashMap<usize, Anchor>,
    depth: usize,
}

/// A value and the most copies that any alias in it adds up to.
type Node = Result<(Value, usize), Invalid>;

impl<'a> Composer<'a> {
    fn next(&mut self) -> Result<Event<'a>, Invalid> {
        let (event, _) = self.parser.next_event().ok_or(Invalid)??;
        Ok(event)
    }

    fn document(&mut self) -> Result<Value, Invalid> {
        let mut document = None;
        loop {
            match self.next()? {
                Event::StreamEnd => return document.ok_or(Invalid),
                Event::StreamStart | Event::DocumentEnd => {}
                Event::DocumentStart(_) if document.is_none() => {
                    let root = self.next()?;
                    document = Some(self.node(root)?.0);
                }
                _ => return Err(Invalid),
            }
        }
    }

    fn node(&mut self, event: Event<'a>) -> Node {
        let (anchor, (value, aliases)) = match event {
            Event::Alias(anchor) => return self.alias(anchor),
            Event::Scalar(text, style, anchor, tag) => {
                (anchor, (scalar(&text, style, tag.as_deref())?, 1))
            }
            _ if self.depth == MAX_DEPTH => return Err(Invalid),
            Event::SequenceStart(anchor, _) => (anchor, self.nested(Self::sequence)?),
            Event::MappingStart(anchor, _) => (anchor, self.nested(Self::mapping)?),
            _ => return Err(Invalid),
        };
        if anchor > 0 {
            let kept = Anchor {
                value: value.clone(),
                aliases,
                uses: 1,
            };
            self.anchors.insert(anchor, kept);
        }
        Ok((value, aliases))
    }

    /// Fails inside of the node that the alias is for, which has no end then.
    fn alias(&mut self, anchor: usize) -> Node {
        let anchor = self.anchors.get_mut(&anchor).ok_or(Invalid)?;
        anchor.uses += 1;
        let aliases = anchor.uses * anchor.aliases;
        if aliases > MAX_ALIASES {
            return Err(Invalid);
        }
        Ok((anchor.value.clone(), aliases))
    }

    fn nested(&mut self, collection: fn(&mut Self) -> Node) -> Node {
        self.depth += 1;
        let node = collection(self);
        self.depth -= 1;
        node
    }

    fn sequence(&mut self) -> Node {
        let mut items = Vec::new();
        let mut most = 0;
        loop {
            let item = self.next()?;
            if item == Event::SequenceEnd {
                return Ok((Value::Array(items), most));
            }
            let (item, aliases) = self.node(item)?;
            most = most.max(aliases);
            items.push(item);
        }
    }

    /// Leaves out properties whose key is a collection, like `{{title}}` in a template.
    fn mapping(&mut self) -> Node {
        let mut properties = Map::new();
        let mut keys = Vec::new();
        let mut most = 0;
        loop {
            let key = self.next()?;
            if key == Event::MappingEnd {
                return Ok((Value::Object(properties), most));
            }
            let (key, key_aliases) = self.node(key)?;
            let value = self.next()?;
            let (value, aliases) = self.node(value)?;
            most = most.max(key_aliases).max(aliases);
            if key.is_null() || keys.contains(&key) {
                return Err(Invalid);
            }
            if let Some(name) = to_js_string(&key) {
                properties.insert(name, value);
                keys.push(key);
            }
        }
    }
}

fn scalar(text: &str, style: ScalarStyle, tag: Option<&Tag>) -> Result<Value, Invalid> {
    let is_plain = style == ScalarStyle::Plain;
    if is_plain && text.starts_with(['|', '>']) {
        return Err(Invalid);
    }
    let (kind, value) = resolve(text);
    let is_kind = tag.map_or(is_plain, |tag| {
        tag.is_yaml_core_schema() && tag.suffix == kind
    });
    Ok(if is_kind { value } else { Value::from(text) })
}

fn resolve(text: &str) -> (&'static str, Value) {
    match text {
        "" | "~" | "null" | "Null" | "NULL" => ("null", Value::Null),
        "true" | "True" | "TRUE" => ("bool", Value::Bool(true)),
        "false" | "False" | "FALSE" => ("bool", Value::Bool(false)),
        _ => number(text).unwrap_or_else(|| ("str", Value::from(text))),
    }
}

fn number(text: &str) -> Option<(&'static str, Value)> {
    for (prefix, radix) in [("0o", 8), ("0x", 16)] {
        if let Some(digits) = text.strip_prefix(prefix) {
            let digits = digits.chars().map(|c| c.to_digit(radix));
            let number = digits
                .map(|d| d.map(f64::from))
                .reduce(|a, b| Some(a? * f64::from(radix) + b?));
            return Some(("int", json_number(number??)));
        }
    }
    let unsigned = text.strip_prefix(['-', '+']).unwrap_or(text);
    if matches!(unsigned, ".inf" | ".Inf" | ".INF") || matches!(text, ".nan" | ".NaN" | ".NAN") {
        return Some(("float", Value::Null));
    }
    // Rust also reads `infinity` and `nan`.
    if !unsigned.starts_with(|c: char| c.is_ascii_digit() || c == '.') {
        return None;
    }
    let kind = if unsigned.contains(['.', 'e', 'E']) {
        "float"
    } else {
        "int"
    };
    Some((kind, json_number(text.parse().ok()?)))
}

/// Whole numbers as integers, so that `1` and `1.0` are the same key.
fn json_number(number: f64) -> Value {
    let is_whole = number.fract() == 0.0 && number.abs() < 2f64.powi(53);
    if is_whole {
        Value::from(number as i64)
    } else {
        Value::from(number)
    }
}

/// `String(value)` in JavaScript for all but null and collections.
pub fn to_js_string(value: &Value) -> Option<String> {
    match value {
        Value::Bool(value) => Some(value.to_string()),
        Value::String(value) => Some(value.clone()),
        Value::Number(number) => {
            let number = number.as_f64()?;
            let size = number.abs();
            Some(if size >= 1e21 {
                format!("{number:e}").replace('e', "e+")
            } else if size < 1e-6 && size > 0.0 {
                format!("{number:e}")
            } else {
                number.to_string()
            })
        }
        _ => None,
    }
}
