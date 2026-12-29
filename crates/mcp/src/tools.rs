use std::error::Error;

use fermate_core::fsrs::{Rating, State};
use fermate_core::markdown::{parse_blocks, subtree_end, trim, trim_end};
use fermate_core::new_cards::{NewCard, add_cards};
use fermate_core::vault::{DueCard, Error as VaultError, Shown, Vault};
use jiff::Timestamp;
use serde::Serialize;
use serde_json::ser::PrettyFormatter;
use serde_json::{Serializer, Value};

use crate::schema;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

/// The same as in the TypeScript server, each line of the file is part of the definition.
const TOOLS: &str = include_str!("tools.json");
const RATINGS: [&str; 4] = ["again", "hard", "good", "easy"];

/// On one line, as stdio needs it, and in the order of the file.
pub fn definitions() -> String {
    TOOLS.lines().map(str::trim).collect()
}

pub fn is_write(name: &str) -> bool {
    let tools: Vec<Value> = serde_json::from_str(TOOLS).unwrap_or_default();
    let tool = tools.iter().find(|tool| tool["name"] == name);
    tool.is_some_and(|tool| tool["annotations"]["readOnlyHint"] != true)
}

pub fn call(vault: &mut Vault, name: &str, args: &Value, now: i64) -> Result<String> {
    let tools: Vec<Value> = serde_json::from_str(TOOLS)?;
    let Some(tool) = tools.iter().find(|tool| tool["name"] == name) else {
        return Err(format!("MCP error -32602: Tool {name} not found").into());
    };
    let problems = schema::problems(&tool["inputSchema"], args);
    if !problems.is_empty() {
        let problems = problems.join("\n");
        return Err(format!(
            "MCP error -32602: Input validation error: Invalid arguments for tool {name}: {problems}"
        )
        .into());
    }
    let text = |name: &str| args[name].as_str().unwrap_or_default();
    // Whole numbers may come as `5.0`.
    let limit = |default| {
        args["limit"]
            .as_f64()
            .map_or(default, |limit| limit as usize)
    };
    let course = args["course"].as_str();
    match name {
        "search" => search(vault, text("query"), limit(20)),
        "read" if !text("blockId").is_empty() => read_block(vault, text("blockId")),
        "read" => read(vault, text("path"), now),
        "create" => to_text(&vault.create(text("path"), text("content"))?),
        "update_block" => update_block(vault, text("blockId"), text("text")),
        "create_cards" => create_cards(vault, text("path"), &args["cards"], text("heading")),
        "get_due_cards" => {
            let cards = vault.due(now, course, None, limit(50))?;
            to_text(&cards.iter().map(CardView::of).collect::<Vec<_>>())
        }
        "quiz" => quiz(vault, course, args["reveal"] == true, now),
        "grade_card" => {
            let reps = args["reps"].as_f64().map(|reps| reps as u32);
            grade(vault, text("key"), &args["rating"], reps, now)
        }
        "get_study_plan" => to_text(&vault.plan(now)?),
        "stats" => {
            let mut stats = vault.stats(course, now)?;
            stats.heatmap.drain(..stats.heatmap.len() - 30);
            stats.forecast.truncate(14);
            to_text(&stats)
        }
        _ => unreachable!("every tool of tools.json is above"),
    }
}

fn to_text(value: &impl Serialize) -> Result<String> {
    let mut text = Vec::new();
    let mut serializer = Serializer::with_formatter(&mut text, PrettyFormatter::with_indent(b" "));
    value.serialize(&mut serializer)?;
    Ok(String::from_utf8(text)?)
}

fn search(vault: &Vault, query: &str, limit: usize) -> Result<String> {
    let mut hits = vault.search(query, limit as u32)?;
    for hit in &mut hits {
        hit.snippet = hit.snippet.replace("[[[", "").replace("]]]", "");
    }
    to_text(&hits)
}

fn without_caret(id: &str) -> &str {
    id.strip_prefix('^').unwrap_or(id)
}

fn read_block(vault: &Vault, id: &str) -> Result<String> {
    #[derive(Serialize)]
    struct Found<'a> {
        path: &'a str,
        line: usize,
        marker: &'a str,
        text: &'a str,
        #[serde(skip_serializing_if = "str::is_empty")]
        children: &'a str,
    }
    let id = without_caret(id);
    let not_found = || format!("Block ^{id} not found");
    let path = vault.locate_block(id)?.ok_or_else(not_found)?.path;
    let note = vault.read(&path)?.content;
    let blocks = parse_blocks(&note);
    let at = blocks.iter().position(|b| b.id.as_deref() == Some(id));
    let at = at.ok_or_else(not_found)?;
    let block = &blocks[at];
    to_text(&Found {
        path: &path,
        line: block.line,
        marker: trim(&block.marker),
        text: &block.text,
        children: trim_end(&note[block.end..subtree_end(&blocks, at)]),
    })
}

fn read(vault: &Vault, path: &str, now: i64) -> Result<String> {
    #[derive(Serialize)]
    struct Note<'a> {
        path: &'a str,
        hash: &'a str,
        content: &'a str,
        cards: Vec<CardView>,
    }
    if path.is_empty() {
        return Err("Pass a path or a blockId".into());
    }
    let path = &vault.resolve(path, None)?.unwrap_or(path.to_owned());
    let note = vault.read(path).map_err(|error| match error {
        VaultError::NotFound(_) => VaultError::NotFound(path.clone()),
        error => error,
    })?;
    let cards = vault.cards()?.iter().filter(|row| row.card.path == *path);
    to_text(&Note {
        path,
        hash: &note.hash,
        content: &note.content,
        cards: cards
            .map(|row| CardView::of(&vault.to_due(row, now)))
            .collect(),
    })
}

fn update_block(vault: &mut Vault, id: &str, text: &str) -> Result<String> {
    let id = without_caret(id);
    if vault.locate_block(id)?.is_none() {
        return Err(format!("Block not found: ^{id}").into());
    }
    to_text(&vault.update_block(id, text)?)
}

fn create_cards(vault: &mut Vault, path: &str, cards: &Value, heading: &str) -> Result<String> {
    #[derive(Serialize)]
    struct Created<'a> {
        path: &'a str,
        cards: Vec<CreatedCard<'a>>,
    }
    #[derive(Serialize)]
    struct CreatedCard<'a> {
        key: &'a str,
        front: &'a str,
        back: &'a str,
    }
    let cards: Vec<NewCard> = serde_json::from_value(cards.clone())?;
    let (path, created) = add_cards(vault, path, &cards, heading)?;
    let created = created.iter().map(|card| CreatedCard {
        key: &card.key,
        front: &card.front,
        back: &card.back,
    });
    to_text(&Created {
        path: &path,
        cards: created.collect(),
    })
}

fn quiz(vault: &Vault, course: Option<&str>, reveal: bool, now: i64) -> Result<String> {
    #[derive(Serialize)]
    struct Done {
        done: bool,
        message: &'static str,
    }
    #[derive(Serialize)]
    struct Next {
        remaining: usize,
        card: CardView,
    }
    let queue = vault.due(now, course, None, usize::MAX)?;
    let Some(first) = queue.first() else {
        return to_text(&Done {
            done: true,
            message: "Nothing due right now.",
        });
    };
    let mut card = CardView::of(first);
    if !reveal {
        card.back = None;
    }
    to_text(&Next {
        remaining: queue.len(),
        card,
    })
}

fn grade(
    vault: &mut Vault,
    key: &str,
    rating: &Value,
    reps: Option<u32>,
    now: i64,
) -> Result<String> {
    #[derive(Serialize)]
    struct Graded {
        key: String,
        due: Option<String>,
        state: &'static str,
    }
    if vault.card(key)?.is_none() {
        return Err(format!("Card not found: {key}").into());
    }
    let rating = match rating.as_f64() {
        Some(number) => number as usize - 1,
        None => RATINGS.iter().position(|name| rating == name).unwrap_or(0),
    };
    let shown = Shown { id: None, reps };
    let card = vault.grade_shown(key, Rating::ALL[rating], now, None, "mcp", shown)?;
    let CardView {
        key, due, state, ..
    } = CardView::of(&card);
    to_text(&Graded { key, due, state })
}

#[derive(Serialize)]
struct CardView {
    key: String,
    front: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    back: Option<String>,
    context: String,
    path: String,
    line: usize,
    course: Option<String>,
    state: &'static str,
    due: Option<String>,
    reps: u32,
}

impl CardView {
    fn of(due: &DueCard) -> Self {
        let card = due.row.card.clone();
        Self {
            key: card.key,
            front: card.front,
            back: Some(card.back),
            context: card.context,
            path: card.path,
            line: card.line,
            course: due.row.course.clone(),
            state: match due.state {
                State::New => "new",
                State::Learning => "learning",
                State::Review => "review",
                State::Relearning => "relearning",
            },
            due: due.due.map(|due| {
                let due = Timestamp::from_millisecond(due).unwrap_or(Timestamp::MAX);
                format!("{due:.3}")
            }),
            reps: due.reps,
        }
    }
}
