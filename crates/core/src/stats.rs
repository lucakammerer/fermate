use std::collections::HashMap;

use jiff::{Timestamp, tz::TimeZone};

use crate::course::{Course, day_start, exam_in_exam_mode};
use crate::fsrs::DAY;
use crate::schedule::CardState;

const DEFAULT_NEW_PER_DAY: f64 = 20.0;

#[derive(Clone, Copy, Debug)]
pub struct CardRef<'a> {
    pub key: &'a str,
    pub course: Option<&'a str>,
}

/// What to study at `now`: overdue cards, then new ones, then those due later today.
pub fn due_queue<'a>(
    cards: &[CardRef<'a>],
    states: &HashMap<String, CardState>,
    courses: &[Course],
    now: i64,
    tz: &TimeZone,
    course: Option<&str>,
) -> Vec<CardRef<'a>> {
    let today = Timestamp::from_millisecond(now).expect("the clock shows a year before 9999");
    let today = tz.to_datetime(today).date();
    let start = day_start(today, tz);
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
        let introduced = cards.iter().filter(|card| {
            let first = states.get(card.key).map(|state| state.history[0].at);
            card.course.unwrap_or_default() == id && first.is_some_and(|at| at >= start)
        });
        let course = courses.iter().find(|course| course.id == id);
        let per_day = new_per_day(course, new.len(), start, tz);
        let allowed = per_day - introduced.count() as f64;
        queue.extend(new.into_iter().take(allowed as usize));
    }
    queue.extend(later);
    queue
}

fn is_in_course(card: &CardRef, course: Option<&str>) -> bool {
    let Some(course) = course else {
        return true;
    };
    let below = card.course.and_then(|id| id.strip_prefix(course));
    below.is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// In exam mode enough to have seen every card two days before the exam.
fn new_per_day(course: Option<&Course>, new: usize, today: i64, tz: &TimeZone) -> f64 {
    let per_day = course.and_then(|course| course.new_per_day);
    let per_day = per_day.unwrap_or(DEFAULT_NEW_PER_DAY);
    let Some(exam) = course.and_then(|course| exam_in_exam_mode(course, tz)) else {
        return per_day;
    };
    let days = ((exam - today) as f64 / DAY as f64).round();
    if days <= 0.0 {
        return per_day;
    }
    per_day.max((new as f64 / (days - 2.0).max(1.0)).ceil())
}
