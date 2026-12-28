use jiff::{ToSpan, civil::Date, tz::TimeZone};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::fsrs::DAY;
use crate::markdown::trim;
use crate::schedule::ScheduleOpts;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Course {
    /// The folder of the course.
    pub id: String,
    pub path: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exam: Option<Date>,
    pub exam_mode: bool,
    pub retention: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_per_day: Option<f64>,
}

pub fn course_from_note(path: &str, frontmatter: &Map<String, Value>, title: &str) -> Course {
    let id = path.rsplit_once('/').map_or("", |(folder, _)| folder);
    let number = |name: &str| frontmatter.get(name).and_then(Value::as_f64);
    let exam = frontmatter.get("exam").and_then(Value::as_str);
    let exam = exam.and_then(|exam| parse_day(trim(exam)));
    let exam_mode = frontmatter.get("exam_mode").and_then(Value::as_bool);
    let title = match (title, id.rsplit('/').next()) {
        ("course", None | Some("")) => "Vault",
        ("course", Some(folder)) => folder,
        _ => title,
    };
    Course {
        id: id.to_owned(),
        path: path.to_owned(),
        title: title.to_owned(),
        exam,
        exam_mode: exam_mode.unwrap_or(exam.is_some()),
        retention: number("retention")
            .filter(|retention| (0.7..=0.99).contains(retention))
            .unwrap_or(0.9),
        new_per_day: number("new_per_day"),
    }
}

/// The course of the closest folder.
pub fn course_of<'a>(path: &str, courses: &'a [Course]) -> Option<&'a Course> {
    let is_below = |course: &&Course| {
        let below = path.strip_prefix(&course.id);
        course.id.is_empty() || below.is_some_and(|rest| rest.starts_with('/'))
    };
    courses
        .iter()
        .filter(is_below)
        .max_by_key(|course| course.id.len())
}

pub fn schedule_opts(course: Option<&Course>, tz: &TimeZone) -> ScheduleOpts {
    ScheduleOpts {
        retention: course.map_or(0.9, |course| course.retention),
        last_day: course.and_then(|course| last_day(course, tz)),
    }
}

/// The start of the last day before the exam. That may be 23 or 25 hours before the exam day.
fn last_day(course: &Course, tz: &TimeZone) -> Option<i64> {
    let exam = course.exam.filter(|_| course.exam_mode)?;
    Some(day_start(exam.saturating_sub(1.day()), tz))
}

/// The first moment of the day in milliseconds. That is one o'clock where the clocks change at
/// midnight. The last day of the year 9999 is too late for a timestamp, the one before is not.
pub(crate) fn day_start(day: Date, tz: &TimeZone) -> i64 {
    match tz.to_timestamp(day.at(0, 0, 0, 0)) {
        Ok(start) => start.as_millisecond(),
        Err(_) => day_start(day.saturating_sub(1.day()), tz) + DAY,
    }
}

fn parse_day(text: &str) -> Option<Date> {
    text.parse()
        .ok()
        .filter(|_| digits_as_zeros(text) == "0000-00-00")
}

/// Shows whether a date is written the one way that every reader of a vault understands.
pub(crate) fn digits_as_zeros(text: &str) -> String {
    text.replace(|c: char| c.is_ascii_digit(), "0")
}
