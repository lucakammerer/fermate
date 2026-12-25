use std::collections::{HashMap, HashSet};

use jiff::Timestamp;
use serde_json::{Value, json};

use crate::course::digits_as_zeros;
use crate::fsrs::{DAY, FsrsCard, Rating, State};

/// Times are milliseconds since 1970, as in the log and in JavaScript.
#[derive(Clone, Debug)]
pub struct Review {
    pub id: String,
    pub key: String,
    pub rating: Rating,
    pub at: i64,
    /// How long the answer took.
    pub ms: Option<u64>,
    /// The program it was reviewed in.
    pub src: Option<String>,
}

#[derive(Clone, Debug)]
pub enum LogEntry {
    Review(Review),
    /// The id of the review that does not count.
    Undo(String),
}

#[derive(Clone, Copy, Debug)]
pub struct ScheduleOpts {
    pub retention: f64,
    /// When the day before the exam starts, if the course is in exam mode.
    pub last_day: Option<i64>,
}

#[derive(Clone, Debug)]
pub struct ReviewRecord {
    pub id: String,
    pub at: i64,
    pub rating: Rating,
    pub before: State,
}

#[derive(Clone, Debug)]
pub struct CardState {
    pub card: FsrsCard,
    pub history: Vec<ReviewRecord>,
}

/// Every review once, as conflict copies share most of their lines with the log.
/// Skips every line that is not an entry, for example half a line after a crash.
pub fn parse_log(logs: &[&str]) -> Vec<LogEntry> {
    let mut seen = HashSet::new();
    let lines = logs.iter().flat_map(|log| log.split('\n'));
    let entries = lines.filter_map(parse_entry);
    let is_new = |entry: &LogEntry| match entry {
        LogEntry::Review(review) => seen.insert(review.id.clone()),
        LogEntry::Undo(_) => true,
    };
    entries.filter(is_new).collect()
}

fn parse_entry(line: &str) -> Option<LogEntry> {
    let line = line.strip_prefix('\u{feff}').unwrap_or(line);
    let entry: Value = serde_json::from_str(line).ok()?;
    if let Some(undo) = entry.get("undo") {
        return Some(LogEntry::Undo(undo.as_str()?.to_owned()));
    }
    let text = |name: &str| entry.get(name)?.as_str();
    let rating = entry.get("rating")?.as_f64()?;
    Some(LogEntry::Review(Review {
        id: text("id")?.to_owned(),
        key: text("key")?.to_owned(),
        rating: Rating::ALL
            .into_iter()
            .find(|&r| r as u8 as f64 == rating)?,
        at: parse_time(text("ts")?)?,
        ms: entry.get("ms").and_then(Value::as_u64),
        src: text("src").map(str::to_owned),
    }))
}

pub(crate) fn review_line(review: &Review) -> String {
    let mut line = json!({
        "id": review.id,
        "key": review.key,
        "rating": review.rating as u8,
        "ts": format_time(review.at),
    });
    if let Some(ms) = review.ms {
        line["ms"] = json!(ms);
    }
    if let Some(src) = &review.src {
        line["src"] = json!(src);
    }
    format!("{line}\n")
}

pub(crate) fn undo_line(id: &str, undone: &str, at: i64) -> String {
    let line = json!({ "id": id, "undo": undone, "ts": format_time(at) });
    format!("{line}\n")
}

/// The time makes ids of devices differ even if they draw the same number.
pub(crate) fn new_id(prefix: char, now: i64) -> String {
    format!("{prefix}{now:x}{:08x}", fastrand::u32(..))
}

/// The end of the year 9999 for anything later.
pub(crate) fn timestamp(time: i64) -> Timestamp {
    Timestamp::from_millisecond(time).unwrap_or(Timestamp::MAX)
}

pub(crate) fn format_time(time: i64) -> String {
    format!("{:.3}", timestamp(time))
}

fn parse_time(text: &str) -> Option<i64> {
    let shape = digits_as_zeros(text);
    let end = shape.strip_prefix("0000-00-00T00:00:00")?;
    let offset = end
        .strip_prefix('.')
        .map_or(end, |fraction| fraction.trim_start_matches('0'));
    // The crate also reads leap seconds and offsets of a day, which JavaScript does not.
    let valid = match offset {
        "Z" => true,
        "+00:00" | "-00:00" => text[text.len() - 5..] < *"24",
        _ => false,
    };
    if !valid || &text[17..19] == "60" {
        return None;
    }
    // Programs that know no time write the year 1 or 9999.
    if !("1970".."9999").contains(&text) {
        return None;
    }
    let time: Timestamp = text.parse().ok()?;
    i64::try_from(time.as_nanosecond().div_euclid(1_000_000)).ok()
}

/// The review that undo takes back.
pub fn last_review(entries: &[LogEntry]) -> Option<&Review> {
    counting_reviews(entries).next_back()
}

/// The reviews that were not undone.
pub fn counting_reviews(entries: &[LogEntry]) -> impl DoubleEndedIterator<Item = &Review> {
    let undone: HashSet<&str> = entries
        .iter()
        .filter_map(|entry| match entry {
            LogEntry::Undo(id) => Some(id.as_str()),
            LogEntry::Review(_) => None,
        })
        .collect();
    entries.iter().filter_map(move |entry| match entry {
        LogEntry::Review(review) if !undone.contains(review.id.as_str()) => Some(review),
        _ => None,
    })
}

/// The state of every card that has reviews.
pub fn replay<'a>(
    reviews: impl Iterator<Item = &'a Review>,
    opts_for: impl Fn(&str) -> ScheduleOpts,
) -> HashMap<String, CardState> {
    let mut reviews: Vec<&Review> = reviews.collect();
    reviews.sort_by_key(|review| review.at);
    let mut states: HashMap<String, CardState> = HashMap::new();
    for review in reviews {
        let opts = opts_for(&review.key);
        let previous = states.get(&review.key).map(|state| &state.card);
        let record = ReviewRecord {
            id: review.id.clone(),
            at: review.at,
            rating: review.rating,
            before: previous.map_or(State::New, |card| card.state),
        };
        let card = next_card(previous, review.rating, review.at, &opts);
        match states.get_mut(&review.key) {
            Some(state) => {
                state.card = card;
                state.history.push(record);
            }
            None => {
                let history = vec![record];
                states.insert(review.key.clone(), CardState { card, history });
            }
        }
    }
    states
}

/// When the card is due after each rating.
pub fn preview(card: Option<&FsrsCard>, now: i64, opts: &ScheduleOpts) -> [i64; 4] {
    Rating::ALL.map(|rating| next_card(card, rating, now, opts).due)
}

/// Never before the previous review, which may come from a device whose clock is ahead.
pub(crate) fn review_time(previous: Option<&FsrsCard>, now: i64) -> i64 {
    previous.map_or(now, |card| now.max(card.last_review))
}

fn next_card(
    previous: Option<&FsrsCard>,
    rating: Rating,
    now: i64,
    opts: &ScheduleOpts,
) -> FsrsCard {
    let at = review_time(previous, now);
    let mut card = FsrsCard::next(previous, rating, at, opts.retention);
    // Any later, the last review would come back forever.
    if let Some(last_day) = opts.last_day
        && at < last_day - DAY / 2
    {
        card.due = card.due.min(last_day);
    }
    card
}
