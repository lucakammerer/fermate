use std::error::Error;

use gyrus_core::course::Course;
use gyrus_core::edit::new_block_id;
use gyrus_core::fsrs::{Rating, State};
use gyrus_core::markdown::{trim, trim_start};
use gyrus_core::stats::{DayCount, Stats, StudyPlan};
use gyrus_core::vault::{DueCard, Error as VaultError, Vault};
use jiff::Timestamp;
use serde::Serialize;
use serde_json::ser::PrettyFormatter;
use serde_json::{Serializer, Value, json};

use crate::schema;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

/// The same as in the TypeScript server, each line of the file is part of the definition.
const TOOLS: &str = include_str!("tools.json");
const RATINGS: [&str; 4] = ["again", "hard", "good", "easy"];
/// The queue of the TypeScript core ends here if nobody asks for more.
const MAX_QUEUE: usize = 500;

/// On one line, as stdio needs it, and in the order of the file.
pub fn definitions() -> String {
    TOOLS.lines().map(str::trim).collect()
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
        "grade_card" => grade(vault, text("key"), &args["rating"], now),
        "get_study_plan" => to_text(&PlanView::of(&vault.plan(now)?)),
        "stats" => to_text(&StatsView::of(&vault.stats(course, now)?)),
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
    struct Block<'a> {
        path: &'a str,
        line: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<&'a str>,
    }
    let Some(place) = vault.locate_block(without_caret(id))? else {
        return Err(format!("Block ^{id} not found").into());
    };
    let note = vault.read(&place.path)?.content;
    let line = note.split('\n').nth(place.line);
    to_text(&Block {
        path: &place.path,
        line: place.line,
        text: line.map(|line| line.strip_suffix('\r').unwrap_or(line)),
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
    let path = match path.to_ascii_lowercase().ends_with(".md") {
        true => path,
        false => &format!("{path}.md"),
    };
    let cards = cards.as_array().map(Vec::as_slice).unwrap_or_default();
    let mut ids: Vec<String> = Vec::new();
    while ids.len() < cards.len() {
        let id = new_block_id();
        if !ids.contains(&id) && vault.locate_block(&id)?.is_none() {
            ids.push(id);
        }
    }
    let cards = cards.iter().zip(&ids);
    let cards: Vec<String> = cards.map(|(card, id)| card_markdown(card, id)).collect();
    let mut markdown = cards.join("\n");
    if !heading.is_empty() {
        markdown = format!("\n## {heading}\n\n{markdown}");
    }
    vault.append(path, &markdown)?;
    let created = vault.cards()?.iter().map(|row| &row.card).filter(|card| {
        let id = card.block_id.as_ref();
        id.is_some_and(|id| ids.contains(id))
    });
    let created = created.map(|card| CreatedCard {
        key: &card.key,
        front: &card.front,
        back: &card.back,
    });
    to_text(&Created {
        path,
        cards: created.collect(),
    })
}

/// `card` is as in the schema of `create_cards`.
fn card_markdown(card: &Value, id: &str) -> String {
    let text = |name: &str| card[name].as_str().unwrap_or_default();
    let (front, back) = (one_line(text("front")), text("back"));
    let kind = match text("type") {
        "" if back.is_empty() => "cloze",
        "" => "basic",
        kind => kind,
    };
    let delimiter = match kind {
        "cloze" => return format!("- {front} ^{id}"),
        "multiline" => {
            let back = back.replace("\r\n", "\n");
            let lines = back.split('\n').map(without_bullet);
            let lines = lines.filter(|line| !line.is_empty());
            let lines: String = lines.map(|line| format!("\n  - {line}")).collect();
            return format!("- {front} >>> ^{id}{lines}");
        }
        "reverse" => "<>",
        "concept" => "::",
        "descriptor" => ";;",
        _ => ">>",
    };
    format!("- {front} {delimiter} {} ^{id}", one_line(back))
}

fn one_line(text: &str) -> String {
    let lines: Vec<&str> = text.split('\n').map(trim).collect();
    let lines: Vec<&str> = lines.into_iter().filter(|line| !line.is_empty()).collect();
    lines.join(" ")
}

fn without_bullet(line: &str) -> &str {
    let line = trim_start(line);
    match line.strip_prefix(['-', '*']) {
        Some(rest) if trim_start(rest).len() < rest.len() => trim(rest),
        _ => trim(line),
    }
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
    let queue = vault.due(now, course, None, MAX_QUEUE)?;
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

fn grade(vault: &mut Vault, key: &str, rating: &Value, now: i64) -> Result<String> {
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
    let card = vault.grade(key, Rating::ALL[rating], now, None, "mcp")?;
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
        }
    }
}

/// The names of a course and its exam.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CourseView<'a> {
    id: &'a str,
    title: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    exam: Option<String>,
}

impl<'a> CourseView<'a> {
    fn of(course: &'a Course) -> Self {
        Self {
            id: &course.id,
            title: &course.title,
            exam: course.exam.map(|exam| exam.to_string()),
        }
    }
}

#[derive(Serialize)]
struct PlanView<'a> {
    courses: Vec<PlanCourseView<'a>>,
    days: Vec<PlanDayView<'a>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlanCourseView<'a> {
    #[serde(flatten)]
    course: CourseView<'a>,
    #[serde(skip_serializing_if = "Option::is_none")]
    days_left: Option<i32>,
    new_remaining: usize,
    new_per_day: usize,
}

#[derive(Serialize)]
struct PlanDayView<'a> {
    day: String,
    items: Vec<PlanItemView<'a>>,
}

#[derive(Serialize)]
struct PlanItemView<'a> {
    course: &'a str,
    title: &'a str,
    reviews: usize,
    new: usize,
}

impl<'a> PlanView<'a> {
    fn of(plan: &StudyPlan<'a>) -> Self {
        let courses = plan.courses.iter().map(|planned| PlanCourseView {
            course: CourseView::of(planned.course),
            days_left: planned.days_left,
            new_remaining: planned.new_remaining,
            new_per_day: planned.new_per_day,
        });
        let days = plan.days.iter().map(|day| {
            let items = day.items.iter().map(|item| PlanItemView {
                course: &item.course.id,
                title: &item.course.title,
                reviews: item.reviews,
                new: item.new,
            });
            PlanDayView {
                day: day.day.to_string(),
                items: items.collect(),
            }
        });
        Self {
            courses: courses.collect(),
            days: days.collect(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StatsView<'a> {
    total: usize,
    new: usize,
    due: usize,
    reviews_today: usize,
    streak: usize,
    retention: Value,
    heatmap: Vec<DayView>,
    forecast: Vec<DayView>,
    courses: Vec<CourseStatsView<'a>>,
}

#[derive(Serialize)]
struct DayView {
    day: String,
    count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CourseStatsView<'a> {
    #[serde(flatten)]
    course: CourseView<'a>,
    exam_mode: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    days_left: Option<i32>,
    total: usize,
    new: usize,
    due: usize,
    readiness: Value,
}

impl<'a> StatsView<'a> {
    /// The last 30 days and the next 14.
    fn of(stats: &Stats<'a>) -> Self {
        let days = |days: &[DayCount]| {
            let days = days.iter().map(|day| DayView {
                day: day.day.to_string(),
                count: day.count,
            });
            days.collect()
        };
        let courses = stats.courses.iter().map(|stats| CourseStatsView {
            course: CourseView::of(stats.course),
            exam_mode: stats.course.exam_mode,
            days_left: stats.days_left,
            total: stats.total,
            new: stats.new,
            due: stats.due,
            readiness: number(stats.readiness),
        });
        Self {
            total: stats.total,
            new: stats.new,
            due: stats.due,
            reviews_today: stats.reviews_today,
            streak: stats.streak,
            retention: number(stats.retention),
            heatmap: days(&stats.heatmap[stats.heatmap.len() - 30..]),
            forecast: days(&stats.forecast[..14]),
            courses: courses.collect(),
        }
    }
}

/// 0 and 1 without a decimal point, as JavaScript writes them.
fn number(share: Option<f64>) -> Value {
    match share {
        Some(share) if share.fract() == 0.0 => json!(share as i64),
        share => json!(share),
    }
}
