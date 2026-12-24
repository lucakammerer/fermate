use jiff::{Timestamp, civil::Date, tz::TimeZone};
use serde_json::{Map, Value};

use crate::markdown::trim;
use crate::schedule::ScheduleOpts;

#[derive(Clone, Debug)]
pub struct Course {
    /// The folder of the course.
    pub id: String,
    pub path: String,
    pub title: String,
    pub exam: Option<Date>,
    pub exam_mode: bool,
    pub retention: f64,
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
            .filter(|&retention| retention > 0.7 && retention < 0.99)
            .unwrap_or(0.9),
        new_per_day: number("new_per_day"),
    }
}

pub fn schedule_opts(course: Option<&Course>, tz: &TimeZone) -> ScheduleOpts {
    ScheduleOpts {
        retention: course.map_or(0.9, |course| course.retention),
        exam: course.and_then(|course| exam_in_exam_mode(course, tz)),
    }
}

pub(crate) fn exam_in_exam_mode(course: &Course, tz: &TimeZone) -> Option<i64> {
    let exam = course.exam.filter(|_| course.exam_mode)?;
    Some(day_start(exam, tz))
}

/// The first moment of the day in milliseconds. That is one o'clock where the clocks change at
/// midnight. The last day of the year 9999 has none, so it starts when time ends.
pub(crate) fn day_start(day: Date, tz: &TimeZone) -> i64 {
    let start = tz.to_timestamp(day.at(0, 0, 0, 0));
    start.unwrap_or(Timestamp::MAX).as_millisecond()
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
