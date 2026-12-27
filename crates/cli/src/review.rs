use std::io::{self, IsTerminal, Write};

use crossterm::event::{self, Event, KeyCode, KeyModifiers};
use crossterm::terminal::{disable_raw_mode, enable_raw_mode};
use gyrus_core::fsrs::Rating;
use gyrus_core::vault::Vault;

use crate::{Result, now};

/// As many as the core returns without a limit in TypeScript.
const LIMIT: usize = 500;

pub fn review(vault: &mut Vault, course: Option<&str>, out: &mut impl Write) -> Result<()> {
    let left = |vault: &Vault| vault.due(now(), course, None, LIMIT).map(|due| due.len());
    if !io::stdin().is_terminal() {
        let due = left(vault)?;
        writeln!(out, "{due} cards due. Run in a terminal to review.")?;
        return Ok(());
    }
    enable_raw_mode()?;
    let reviewed = review_cards(vault, course, out);
    disable_raw_mode()?;
    let reviewed = reviewed?;
    let left = left(vault)?;
    writeln!(out, "\n{reviewed} cards reviewed, {left} left.")?;
    Ok(())
}

/// Returns how many were reviewed.
fn review_cards(vault: &mut Vault, course: Option<&str>, out: &mut impl Write) -> Result<usize> {
    let mut show = |text: &str| -> io::Result<()> {
        // In raw mode a terminal does not return to the first column by itself.
        let eol = if io::stdout().is_terminal() {
            "\r\n"
        } else {
            "\n"
        };
        write!(out, "{}{eol}", text.replace('\n', eol))?;
        out.flush()
    };
    let mut reviewed = 0;
    while let Some(due) = vault.due(now(), course, None, 1)?.pop() {
        let card = &due.row.card;
        show(&format!("\n{}", dim(&card.context)))?;
        show(&format!("\x1b[1m{}\x1b[0m", plain(&card.front)))?;
        show(&dim("space reveal · u undo · q quit"))?;
        match key()? {
            'q' => break,
            'u' => {
                if vault.undo(now())?.is_some() {
                    reviewed = usize::saturating_sub(reviewed, 1);
                }
                continue;
            }
            _ => {}
        }
        show(&format!("\n{}\n", plain(&card.back)))?;
        let labels = ["1 again", "2 hard", "3 good", "4 easy"];
        let labels = labels.iter().zip(due.intervals);
        let labels = labels.map(|(label, at)| format!("{label} {}", interval(at - now())));
        show(&dim(&labels.collect::<Vec<_>>().join("   ")))?;
        let rating = loop {
            match key()? {
                '1' => break Rating::Again,
                '2' => break Rating::Hard,
                '3' | ' ' => break Rating::Good,
                '4' => break Rating::Easy,
                'q' => return Ok(reviewed),
                _ => {}
            }
        };
        vault.grade(&card.key, rating, now(), None, "cli")?;
        reviewed += 1;
    }
    Ok(reviewed)
}

/// Waits for a key. Ctrl+C is `q`, and keys without a character are U+0000.
fn key() -> io::Result<char> {
    loop {
        if let Event::Key(key) = event::read()?
            && key.is_press()
        {
            let is_control = key.modifiers.contains(KeyModifiers::CONTROL);
            return Ok(match key.code {
                KeyCode::Char('c') if is_control => 'q',
                KeyCode::Char(c) if !is_control => c,
                _ => '\0',
            });
        }
    }
}

fn dim(text: &str) -> String {
    format!("\x1b[2m{text}\x1b[0m")
}

fn interval(ms: i64) -> String {
    let minutes = (ms as f64 / 60_000.0).round().max(1.0);
    if minutes < 60.0 {
        format!("{minutes}m")
    } else if minutes < 1440.0 {
        format!("{}h", (minutes / 60.0).round())
    } else {
        format!("{}d", (minutes / 1440.0).round())
    }
}

/// Clozes in orange and no other tags.
fn plain(html: &str) -> String {
    let mut marked = String::new();
    let mut rest = html;
    while let Some((before, cloze)) = rest.split_once("<mark class=\"cloze\">") {
        marked += before;
        match cloze.split_once("</mark>") {
            Some((answer, after)) => {
                marked += &format!("\x1b[38;5;202m{answer}\x1b[0m");
                rest = after;
            }
            None => rest = cloze,
        }
    }
    marked += rest;

    let mut text = String::new();
    let mut rest = marked.as_str();
    while let Some((before, tag)) = rest.split_once('<') {
        text += before;
        match tag.find('>') {
            Some(end) if end > 0 => rest = &tag[end + 1..],
            _ => {
                text.push('<');
                rest = tag;
            }
        }
    }
    text + rest
}
