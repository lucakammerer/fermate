use std::io::{self, IsTerminal, Write};

use crossterm::event::{self, Event, KeyCode, KeyModifiers};
use crossterm::terminal::{disable_raw_mode, enable_raw_mode};
use fermate_core::fsrs::Rating;
use fermate_core::schedule::{LogEntry, last_review};
use fermate_core::vault::{Error, Vault};

use crate::{Result, now};

pub fn review(vault: &mut Vault, course: Option<&str>, out: &mut impl Write) -> Result<()> {
    let left = |vault: &Vault| {
        vault
            .due(now(), course, None, usize::MAX)
            .map(|due| due.len())
    };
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
    let mut reviewed: Vec<String> = Vec::new();
    while let Some(due) = vault.due(now(), course, None, 1)?.pop() {
        let card = &due.row.card;
        show(&format!("\n{}", dim(&card.context)))?;
        show(&format!("\x1b[1m{}\x1b[0m", plain(&card.front)))?;
        show(&dim("space reveal · u undo · q quit"))?;
        match key()? {
            'q' => break,
            'u' => {
                let last = last_review(vault.review_entries());
                let own = reviewed.pop_if(|own| last.is_some_and(|last| last.id == *own));
                if let Some(id) = own {
                    // By its id, as another program may have added a review that is not read yet.
                    vault.undo_review(&id, now())?;
                } else {
                    let text = "nothing to undo, the last review is not from this session";
                    show(&dim(text))?;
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
                'q' => return Ok(reviewed.len()),
                _ => {}
            }
        };
        let graded = match vault.grade(&card.key, rating, now(), None, "cli") {
            // Another program is writing the note, so the card comes again.
            Err(error @ Error::Conflict { .. }) => {
                show(&dim(&error.to_string()))?;
                continue;
            }
            graded => graded?.row.card.key,
        };
        let mut entries = vault.review_entries().iter().rev();
        reviewed.extend(entries.find_map(|entry| match entry {
            LogEntry::Review(review) if review.key == graded => Some(review.id.clone()),
            _ => None,
        }));
    }
    Ok(reviewed.len())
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

/// Clozes in orange.
fn plain(text: &str) -> String {
    let mut plain = String::new();
    let mut rest = text;
    while let Some((before, cloze)) = rest.split_once("<mark class=\"cloze\">")
        && let Some((answer, after)) = cloze.split_once("</mark>")
    {
        plain += &format!("{before}\x1b[38;5;202m{answer}\x1b[0m");
        rest = after;
    }
    plain + rest
}
