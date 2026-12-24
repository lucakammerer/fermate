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
}

const INDENT: [char; 2] = [' ', '\t'];
/// What `.` does not match in JavaScript.
const LINE_TERMINATORS: [char; 4] = ['\n', '\r', '\u{2028}', '\u{2029}'];

pub fn parse_blocks(note: &str) -> Vec<Block> {
    let mut offsets = vec![0];
    let mut lines = Vec::new();
    for line in note.split_inclusive('\n') {
        offsets.push(offsets[lines.len()] + line.len());
        lines.push(strip_eol(line));
    }

    let mut blocks = Vec::new();
    let mut line = 0;
    while line < lines.len() {
        let mut block = if line == 0
            && let Some(count) = frontmatter_lines(&lines)
        {
            Block::new(BlockKind::Frontmatter, count)
        } else {
            first_block(&lines[line..])
        };
        block.line = line;
        block.start = offsets[line];
        line += block.line_count;
        block.end = offsets[line];
        blocks.push(block);
    }
    split_ids(&mut blocks);
    link_parents(&mut blocks);
    blocks
}

fn frontmatter_lines(lines: &[&str]) -> Option<usize> {
    let (&"---", rest) = lines.split_first()? else {
        return None;
    };
    let close = rest.iter().position(|l| matches!(*l, "---" | "..."))?;
    Some(close + 2)
}

fn first_block(lines: &[&str]) -> Block {
    let first = lines[0];
    let run = |continues: &dyn Fn(&str) -> bool| {
        1 + lines[1..].iter().take_while(|l| continues(l)).count()
    };
    let through = |closes: &dyn Fn(&str) -> bool| (run(&|l| !closes(l)) + 1).min(lines.len());

    if let Some(fence) = fence(first) {
        return Block::new(BlockKind::Code, through(&|l| closes_fence(l, fence)));
    }
    if opens_math(first) {
        let count = if is_one_line_math(first) {
            1
        } else {
            through(&|l| trim_end(l).ends_with("$$"))
        };
        return Block::new(BlockKind::Math, count);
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
        let count = run(&|l| {
            !is_blank(l) && item_text(l).is_none() && fence(l).is_none() && indent_width(l) > indent
        });
        let mut block = Block::new(BlockKind::Item, count);
        block.indent = indent;
        block.marker = first[..first.len() - text.len()].to_owned();
        block.text = text.to_owned();
        for line in &lines[1..count] {
            block.text.push('\n');
            block.text.push_str(trim_start(trim_end(line)));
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
        let count = run(&|l| {
            !is_blank(l)
                && fence(l).is_none()
                && heading(l).is_none()
                && item_text(l).is_none()
                && quote_text(l).is_none()
                && !opens_math(l)
        });
        (BlockKind::Paragraph, count)
    };
    let mut block = Block::new(kind, count);
    block.text = lines[..count].join("\n");
    block
}

/// Moves a trailing ` ^id` from the text to the id.
fn split_ids(blocks: &mut [Block]) {
    use BlockKind::{Heading, Item, Paragraph};
    for block in blocks {
        if !matches!(block.kind, Heading | Item | Paragraph) {
            continue;
        }
        let Some((before, id)) = block.text.trim_end_matches(INDENT).rsplit_once('^') else {
            continue;
        };
        let text = before.trim_end_matches(INDENT).len();
        let is_id = |c: char| c.is_ascii_alphanumeric() || c == '-';
        if text < before.len() && !id.is_empty() && id.chars().all(is_id) {
            block.id = Some(id.to_owned());
            block.text.truncate(text);
        }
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

fn strip_eol(line: &str) -> &str {
    match line.strip_suffix('\n') {
        Some(line) => line.strip_suffix('\r').unwrap_or(line),
        None => line,
    }
}

/// `\s` in JavaScript, which counts the byte order mark but not U+0085.
fn is_space(c: char) -> bool {
    c == '\u{feff}' || c.is_whitespace() && c != '\u{85}'
}

fn trim_start(s: &str) -> &str {
    s.trim_start_matches(is_space)
}

fn trim_end(s: &str) -> &str {
    s.trim_end_matches(is_space)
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
    (len >= 3).then_some(&rest[..len])
}

fn closes_fence(line: &str, open: &str) -> bool {
    unindent(line)
        .and_then(|rest| rest.trim_end_matches(INDENT).strip_prefix(open))
        .is_some_and(|more| more.chars().all(|c| open.starts_with(c)))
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
    trim_start(trim_end(line))
        .strip_prefix("$$")
        .and_then(|rest| rest.strip_suffix("$$"))
        .is_some_and(|math| !math.is_empty() && !math.contains(LINE_TERMINATORS))
}

/// Level and text.
fn heading(line: &str) -> Option<(usize, &str)> {
    let rest = unindent(line)?;
    let after = rest.trim_start_matches('#');
    let level = rest.len() - after.len();
    let text = after.trim_start_matches(INDENT);
    ((1..=6).contains(&level) && text.len() < after.len()).then_some((level, text))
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
