use std::collections::HashMap;

use jiff::{ToSpan, civil::Date, tz::TimeZone};
use serde::{Serialize, Serializer};

use crate::course::{Course, day_start};
use crate::fsrs::{DAY, Rating, State};
use crate::schedule::{CardState, timestamp};

const DEFAULT_NEW_PER_DAY: usize = 20;

#[derive(Clone, Copy, Debug)]
pub struct CardRef<'a> {
    pub key: &'a str,
    pub course: Option<&'a str>,
}

#[derive(Clone, Debug, Serialize)]
pub struct DayCount {
    pub day: Date,
    pub count: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats<'a> {
    pub total: usize,
    pub new: usize,
    pub due: usize,
    pub reviews_today: usize,
    /// Days with reviews in a row, up to today or yesterday.
    pub streak: usize,
    /// How many cards in review were remembered in the last 30 days, from 0 to 1.
    #[serde(serialize_with = "as_share")]
    pub retention: Option<f64>,
    /// Reviews of the last 365 days, today included.
    pub heatmap: Vec<DayCount>,
    /// Cards due in the next 30 days. Overdue cards count for today.
    pub forecast: Vec<DayCount>,
    pub courses: Vec<CourseStats<'a>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CourseStats<'a> {
    pub id: &'a str,
    pub title: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exam: Option<Date>,
    pub exam_mode: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub days_left: Option<i32>,
    pub total: usize,
    pub new: usize,
    pub due: usize,
    /// The share of cards that will be remembered in the exam, or now without one.
    #[serde(serialize_with = "as_share")]
    pub readiness: Option<f64>,
}

/// 0 and 1 without a decimal point, as JavaScript writes them.
fn as_share<S: Serializer>(share: &Option<f64>, serializer: S) -> Result<S::Ok, S::Error> {
    match share {
        Some(share) if share.fract() == 0.0 => serializer.serialize_u8(*share as u8),
        share => share.serialize(serializer),
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct StudyPlan<'a> {
    pub courses: Vec<PlanCourse<'a>>,
    pub days: Vec<PlanDay<'a>>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanCourse<'a> {
    pub id: &'a str,
    pub title: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exam: Option<Date>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub days_left: Option<i32>,
    pub new_remaining: usize,
    pub new_per_day: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct PlanDay<'a> {
    pub day: Date,
    /// Cards without a course come last, with an empty id and title.
    pub items: Vec<PlanItem<'a>>,
}

#[derive(Clone, Debug, Serialize)]
pub struct PlanItem<'a> {
    /// The id of the course.
    pub course: &'a str,
    pub title: &'a str,
    pub reviews: usize,
    pub new: usize,
}

pub fn compute_stats<'a>(
    cards: &[CardRef],
    states: &HashMap<String, CardState>,
    courses: &'a [Course],
    now: i64,
    tz: &TimeZone,
) -> Stats<'a> {
    let today = day_of(now, tz);
    let mut reviews: HashMap<Date, usize> = HashMap::new();
    let (mut passed, mut graded) = (0, 0);
    for review in states.values().flat_map(|state| &state.history) {
        *reviews.entry(day_of(review.at, tz)).or_default() += 1;
        if review.at >= now - 30 * DAY && review.before == State::Review {
            graded += 1;
            passed += usize::from(review.rating > Rating::Again);
        }
    }
    let count_on = |counts: &HashMap<Date, usize>, day| counts.get(&day).copied().unwrap_or(0);
    let mut heatmap: Vec<_> = today
        .series(-1.day())
        .take(365)
        .map(|day| DayCount {
            day,
            count: count_on(&reviews, day),
        })
        .collect();
    heatmap.reverse();
    let reviews_today = count_on(&reviews, today);
    let streak = today
        .series(-1.day())
        .skip(usize::from(reviews_today == 0))
        .take_while(|day| reviews.contains_key(day));

    let due = due_by_day(cards, states, now, tz);
    let forecast = today.series(1.day()).take(30);
    let courses = courses.iter().map(|course| {
        let cards = cards_of(cards, course);
        let exam = course.exam.map_or(now, |exam| day_start(exam, tz).max(now));
        let recall = cards.iter().map(|card| {
            let state = states.get(card.key);
            state.map_or(0.0, |state| state.card.retrievability(exam))
        });
        let recall: f64 = recall.sum();
        CourseStats {
            id: &course.id,
            title: &course.title,
            exam: course.exam,
            exam_mode: course.exam_mode,
            days_left: days_left(course, today),
            total: cards.len(),
            new: count_new(&cards, states),
            due: count_on(&due_by_day(&cards, states, now, tz), today),
            readiness: (!cards.is_empty()).then(|| recall / cards.len() as f64),
        }
    });
    Stats {
        total: cards.len(),
        new: count_new(cards, states),
        due: count_on(&due, today),
        reviews_today,
        streak: streak.count(),
        retention: (graded > 0).then(|| passed as f64 / graded as f64),
        heatmap,
        forecast: forecast
            .map(|day| DayCount {
                day,
                count: count_on(&due, day),
            })
            .collect(),
        courses: courses.collect(),
    }
}

/// What to study on each of the next `horizon` days. Today it is what the queue has. A course ends
/// the day before its exam, and what is still due after the exam is planned from then on.
pub fn study_plan<'a>(
    cards: &[CardRef],
    states: &HashMap<String, CardState>,
    courses: &'a [Course],
    now: i64,
    tz: &TimeZone,
    horizon: usize,
) -> StudyPlan<'a> {
    let today = day_of(now, tz);
    let mut days: Vec<_> = today
        .series(1.day())
        .take(horizon)
        .map(|day| PlanDay {
            day,
            items: Vec::new(),
        })
        .collect();
    // How many cards are new, and how many of them come on a day.
    let mut plan = |mine: &[CardRef], id: &'a str, title: &'a str, course: Option<&Course>| {
        let due = due_by_day(mine, states, now, tz);
        let new_remaining = count_new(mine, states);
        let introduced = introduced_on(today, tz, cards, states, id);
        let per_day = new_per_day(course, new_remaining + introduced, today);
        let exam = course.and_then(|course| course.exam);
        let exam = exam.filter(|exam| *exam > today);
        let mut left = new_remaining;
        for PlanDay { day, items } in &mut days {
            if exam.is_some_and(|exam| exam <= *day) {
                break;
            }
            let introduced = if *day == today { introduced } else { 0 };
            let new = left.min(per_day.saturating_sub(introduced));
            left -= new;
            let reviews = due.get(day).copied().unwrap_or(0);
            if reviews > 0 || new > 0 {
                items.push(PlanItem {
                    course: id,
                    title,
                    reviews,
                    new,
                });
            }
        }
        (new_remaining, per_day.min(new_remaining))
    };
    let planned = courses.iter().map(|course| {
        let mine = cards_of(cards, course);
        let (new_remaining, new_per_day) = plan(&mine, &course.id, &course.title, Some(course));
        PlanCourse {
            id: &course.id,
            title: &course.title,
            exam: course.exam,
            days_left: days_left(course, today),
            new_remaining,
            new_per_day,
        }
    });
    let planned = planned.collect();
    let rest = cards.iter().filter(|card| card.course.is_none());
    plan(&rest.copied().collect::<Vec<_>>(), "", "", None);
    StudyPlan {
        courses: planned,
        days,
    }
}

/// What to study at `now`: overdue cards, then new ones, then those due later today. `all` are the
/// cards of the whole vault if `cards` are only those of a note or a folder. An exam sets the pace
/// for its whole course.
pub fn due_queue<'a>(
    cards: &[CardRef<'a>],
    all: &[CardRef],
    states: &HashMap<String, CardState>,
    courses: &[Course],
    now: i64,
    tz: &TimeZone,
    course: Option<&str>,
) -> Vec<CardRef<'a>> {
    let today = day_of(now, tz);
    let end = day_start(today.tomorrow().expect("not the last day of 9999"), tz);

    let mut scheduled = Vec::new();
    let mut new: Vec<(&str, Vec<CardRef>)> = Vec::new();
    for card in cards.iter().filter(|card| is_in_course(card, course)) {
        if let Some(state) = states.get(card.key) {
            if state.card.due < end {
                scheduled.push((state.card.due, *card));
            }
            continue;
        }
        let id = card.course.unwrap_or_default();
        match new.iter_mut().find(|(course, _)| *course == id) {
            Some((_, cards)) => cards.push(*card),
            None => new.push((id, vec![*card])),
        }
    }
    scheduled.sort_by_key(|(due, _)| *due);
    let overdue = scheduled.partition_point(|(due, _)| *due <= now);

    let mut queue: Vec<CardRef> = scheduled.iter().map(|(_, card)| *card).collect();
    let later = queue.split_off(overdue);
    for (id, new) in new {
        let course = courses.iter().find(|course| course.id == id);
        let in_course = |card: &&CardRef| card.course.unwrap_or_default() == id;
        let is_new = |card: &&CardRef| !states.contains_key(card.key);
        let remaining = all.iter().filter(in_course).filter(is_new).count();
        let introduced = introduced_on(today, tz, all, states, id);
        let per_day = new_per_day(course, remaining + introduced, today);
        let allowed = per_day.saturating_sub(introduced_on(today, tz, cards, states, id));
        queue.extend(new.into_iter().take(allowed));
    }
    queue.extend(later);
    queue
}

pub(crate) fn is_in_course(card: &CardRef, course: Option<&str>) -> bool {
    let Some(course) = course else {
        return true;
    };
    let below = card.course.and_then(|id| id.strip_prefix(course));
    below.is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

fn cards_of<'a>(cards: &[CardRef<'a>], course: &Course) -> Vec<CardRef<'a>> {
    let cards = cards.iter().copied();
    cards
        .filter(|card| card.course == Some(&course.id))
        .collect()
}

fn count_new(cards: &[CardRef], states: &HashMap<String, CardState>) -> usize {
    let new = cards.iter().filter(|card| !states.contains_key(card.key));
    new.count()
}

/// Overdue cards count for today.
fn due_by_day(
    cards: &[CardRef],
    states: &HashMap<String, CardState>,
    now: i64,
    tz: &TimeZone,
) -> HashMap<Date, usize> {
    let mut counts = HashMap::new();
    for state in cards.iter().filter_map(|card| states.get(card.key)) {
        *counts
            .entry(day_of(state.card.due.max(now), tz))
            .or_default() += 1;
    }
    counts
}

/// How many cards of a course had their first review on this day.
fn introduced_on(
    day: Date,
    tz: &TimeZone,
    cards: &[CardRef],
    states: &HashMap<String, CardState>,
    course: &str,
) -> usize {
    let cards = cards
        .iter()
        .filter(|card| card.course.unwrap_or_default() == course);
    let states = cards.filter_map(|card| states.get(card.key));
    let is_first = |state: &&CardState| day_of(state.history[0].at, tz) == day;
    states.filter(is_first).count()
}

/// In exam mode enough to have seen every card two days before the exam. `new` are the cards that
/// were new when the day began.
fn new_per_day(course: Option<&Course>, new: usize, today: Date) -> usize {
    let per_day = course.and_then(|course| course.new_per_day);
    let per_day = per_day.map_or(DEFAULT_NEW_PER_DAY, |per_day| per_day as usize);
    let course = course.filter(|course| course.exam_mode);
    match course.and_then(|course| days_left(course, today)) {
        Some(days @ 1..) => per_day.max(new.div_ceil((days - 2).max(1) as usize)),
        _ => per_day,
    }
}

pub(crate) fn days_left(course: &Course, today: Date) -> Option<i32> {
    Some((course.exam? - today).get_days())
}

pub(crate) fn day_of(time: i64, tz: &TimeZone) -> Date {
    tz.to_datetime(timestamp(time)).date()
}
