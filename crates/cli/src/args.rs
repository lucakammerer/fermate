//! Reads the command line and prints its help and errors as commander does for the TypeScript CLI.

use std::collections::HashMap;
use std::io::{self, IsTerminal};

pub struct Command {
    pub name: &'static str,
    /// `<required>` and `[optional]`, with one space between them.
    pub args: &'static str,
    pub about: &'static str,
    pub options: &'static [Opt],
    pub commands: &'static [Command],
}

pub struct Opt {
    /// `-s, --long <value>`, the short form and the value are optional.
    pub flags: &'static str,
    pub about: &'static str,
    pub default: Option<&'static str>,
}

const HELP: Opt = Opt {
    flags: "-h, --help",
    about: "display help for command",
    default: None,
};

impl Opt {
    fn names(&self) -> impl Iterator<Item = &'static str> {
        self.flags.split([',', ' ']).filter(|s| s.starts_with('-'))
    }

    fn long(&self) -> &'static str {
        self.names().last().unwrap_or_default()
    }

    fn takes_value(&self) -> bool {
        self.flags.ends_with('>')
    }
}

/// Why no command runs.
pub enum Stop {
    /// Printed to the standard output.
    Answer(String),
    /// Printed as an error.
    Error(String),
}

#[derive(Default)]
pub struct Matches {
    /// The names of the command and the ones it is part of, without the program.
    pub command: Vec<&'static str>,
    pub args: Vec<String>,
    options: HashMap<&'static str, String>,
}

impl Matches {
    /// An option by its long name.
    pub fn option(&self, long: &str) -> Option<&str> {
        self.options.get(long).map(String::as_str)
    }
}

/// `args` does not include the name of the program.
pub fn parse(program: &'static Command, args: Vec<String>) -> Result<Matches, Stop> {
    let mut path = vec![program];
    let mut matches = Matches::default();
    let mut unknown = args;
    loop {
        let command = path[path.len() - 1];
        unknown = parse_options(command, unknown, &mut matches)?;
        let operands = &mut matches.args;
        let name = operands.first().cloned();
        let find = |name: &str| command.commands.iter().find(|c| c.name == name);
        if let Some(found) = name.as_deref().and_then(find) {
            operands.remove(0);
            matches.command.push(found.name);
            path.push(found);
            continue;
        }
        let is_group = !command.commands.is_empty();
        if is_group && name.as_deref() == Some("help") {
            return Err(match operands.get(1).map(|name| find(name)) {
                None => Stop::Answer(help(&path)),
                Some(None) => Stop::Error(help(&path)),
                Some(Some(found)) => {
                    path.push(found);
                    Stop::Answer(help(&path))
                }
            });
        }
        if unknown
            .iter()
            .any(|arg| HELP.names().any(|name| name == arg))
        {
            return Err(Stop::Answer(help(&path)));
        }
        if let (true, Some(name)) = (is_group, &name) {
            let names = command.commands.iter().map(|c| c.name).chain(["help"]);
            let similar = suggestion(name, names);
            return Err(Stop::Error(format!(
                "error: unknown command '{name}'{similar}\n"
            )));
        }
        if let Some(flag) = unknown.first() {
            let options = path.iter().flat_map(|c| c.options).chain([&HELP]);
            let similar = match flag.strip_prefix("--") {
                Some(_) => suggestion(flag, options.map(Opt::long)),
                None => String::new(),
            };
            return Err(Stop::Error(format!(
                "error: unknown option '{flag}'{similar}\n"
            )));
        }
        if is_group {
            return Err(Stop::Error(help(&path)));
        }
        check_count(command, operands)?;
        for option in command.options {
            if let Some(default) = option.default {
                let value = matches.options.entry(option.long());
                value.or_insert_with(|| default.to_owned());
            }
        }
        return Ok(matches);
    }
}

/// Adds the options of this command and the operands before the first unknown option to
/// `matches`. Returns the rest, which may be for a command below this one.
fn parse_options(
    command: &Command,
    args: Vec<String>,
    matches: &mut Matches,
) -> Result<Vec<String>, Stop> {
    let find = |name: &str| {
        command
            .options
            .iter()
            .find(|o| o.names().any(|n| n == name))
    };
    let mut unknown: Vec<String> = Vec::new();
    let mut args = args.into_iter();
    let mut group = None;
    while let Some(arg) = group.take().or_else(|| args.next()) {
        if arg == "--" {
            if unknown.is_empty() {
                matches.args.extend(args);
            } else {
                unknown.push(arg);
                unknown.extend(args);
            }
            break;
        }
        let is_option = arg.len() > 1 && arg.starts_with('-');
        if is_option {
            let mut chars = arg.char_indices().skip(2);
            let after_short = chars
                .next()
                .map(|(i, _)| i)
                .filter(|_| !arg.starts_with("--"));
            let (option, value) = if let Some(option) = find(&arg) {
                let missing = || {
                    let flags = option.flags;
                    Stop::Error(format!("error: option '{flags}' argument missing\n"))
                };
                let value = option
                    .takes_value()
                    .then(|| args.next().ok_or_else(missing));
                (Some(option), value.transpose()?)
            } else if let Some((option, i)) = after_short.and_then(|i| Some((find(&arg[..i])?, i)))
            {
                if !option.takes_value() {
                    group = Some(format!("-{}", &arg[i..]));
                }
                (Some(option), Some(arg[i..].to_owned()))
            } else if let Some((name, value)) = arg.split_once('=') {
                let option = find(name).filter(|o| o.takes_value() && name.starts_with("--"));
                (option, Some(value.to_owned()))
            } else {
                (None, None)
            };
            if let Some(option) = option {
                if option.long() == "--version" {
                    let version = env!("CARGO_PKG_VERSION");
                    return Err(Stop::Answer(format!("{version}\n")));
                }
                let value = value.unwrap_or_default();
                matches.options.insert(option.long(), value);
                continue;
            }
        }
        let number = arg.strip_prefix('-').unwrap_or_default();
        let is_number = number.starts_with(|c: char| c == '.' || c.is_ascii_digit())
            && number.parse::<f64>().is_ok();
        let is_unknown = is_option && !(command.commands.is_empty() && is_number);
        if is_unknown || !unknown.is_empty() {
            unknown.push(arg);
        } else {
            matches.args.push(arg);
        }
    }
    Ok(unknown)
}

fn check_count(command: &Command, args: &[String]) -> Result<(), Stop> {
    let expected: Vec<&str> = command.args.split_terminator(' ').collect();
    let message = match expected.get(args.len()) {
        Some(missing) if missing.starts_with('<') => {
            let name = missing.trim_matches(['<', '>']);
            format!("error: missing required argument '{name}'\n")
        }
        None if args.len() > expected.len() => {
            let (name, count, got) = (command.name, expected.len(), args.len());
            let s = if count == 1 { "" } else { "s" };
            let args = args.join(", ");
            format!(
                "error: too many arguments for '{name}'. Expected {count} argument{s} but got {got}: {args}.\n"
            )
        }
        _ => return Ok(()),
    };
    Err(Stop::Error(message))
}

/// The help of the last command of the path.
fn help(path: &[&Command]) -> String {
    let command = path[path.len() - 1];
    let is_group = !command.commands.is_empty();
    let mut usage: Vec<&str> = path.iter().map(|c| c.name).collect();
    usage.push("[options]");
    usage.extend(is_group.then_some("[command]"));
    usage.extend(Some(command.args).filter(|args| !args.is_empty()));

    let options = command.options.iter().chain([&HELP]).map(|option| {
        let default = option.default.map(|value| format!(" (default: {value:?})"));
        let about = format!("{}{}", option.about, default.unwrap_or_default());
        (option.flags.to_owned(), about)
    });
    let options: Vec<(String, String)> = options.collect();
    let commands = command.commands.iter().map(|c| {
        let options = if c.options.is_empty() {
            ""
        } else {
            " [options]"
        };
        let term = format!("{}{options} {}", c.name, c.args);
        (term.trim_end().to_owned(), c.about.to_owned())
    });
    let mut commands: Vec<(String, String)> = commands.collect();
    if is_group {
        commands.push(("help [command]".to_owned(), HELP.about.to_owned()));
    }

    let size = io::stdout().is_terminal().then(crossterm::terminal::size);
    let size = size.and_then(Result::ok);
    let width = size.map_or(80, |(columns, _)| usize::from(columns));
    let terms = options.iter().chain(&commands).map(|(term, _)| term.len());
    let column = terms.max().unwrap_or(0) + 4;
    let list = |title: &str, items: &[(String, String)]| {
        let lines = items.iter().map(|(term, about)| {
            let about = wrap(about, width.saturating_sub(column), column);
            format!("  {term:<0$}{about}\n", column - 2)
        });
        format!("\n{title}:\n{}", lines.collect::<String>())
    };
    let about = wrap(command.about, width, 0);
    let mut help = format!("Usage: {}\n\n{about}\n", usage.join(" "));
    help += &list("Options", &options);
    if is_group {
        help += &list("Commands", &commands);
    }
    help
}

/// Breaks the text into lines and indents all but the first, unless there is too little room.
fn wrap(text: &str, width: usize, indent: usize) -> String {
    if width < 40 {
        return text.to_owned();
    }
    let mut wrapped = String::new();
    let mut len = 0;
    for word in text.split(' ') {
        if len > 0 && len + 1 + word.len() > width {
            wrapped += &format!("\n{:indent$}", "");
            len = 0;
        } else if len > 0 {
            wrapped.push(' ');
            len += 1;
        }
        wrapped += word;
        len += word.len();
    }
    wrapped
}

fn suggestion<'a>(word: &str, candidates: impl Iterator<Item = &'a str>) -> String {
    const MAX_DISTANCE: usize = 3;
    let mut best = MAX_DISTANCE;
    let mut similar: Vec<&str> = Vec::new();
    let bare = |name: &str| name.trim_start_matches("--").to_owned();
    for candidate in candidates {
        let (a, b) = (bare(word), bare(candidate));
        let distance = edit_distance(&a, &b);
        let len = a.chars().count().max(b.len());
        if (len - distance) * 10 <= len * 4 || distance > best || similar.contains(&candidate) {
            continue;
        }
        if distance < best {
            similar.clear();
            best = distance;
        }
        similar.push(candidate);
    }
    similar.sort();
    match similar.as_slice() {
        [] => String::new(),
        [one] => format!("\n(Did you mean {one}?)"),
        all => format!("\n(Did you mean one of {}?)", all.join(", ")),
    }
}

/// Counts swapped neighbours as one edit.
fn edit_distance(a: &str, b: &str) -> usize {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let mut d = vec![vec![0; b.len() + 1]; a.len() + 1];
    for i in 0..=a.len() {
        for j in 0..=b.len() {
            if i == 0 || j == 0 {
                d[i][j] = i + j;
                continue;
            }
            let replaced = d[i - 1][j - 1] + usize::from(a[i - 1] != b[j - 1]);
            d[i][j] = replaced.min(d[i - 1][j] + 1).min(d[i][j - 1] + 1);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                d[i][j] = d[i][j].min(d[i - 2][j - 2] + 1);
            }
        }
    }
    d[a.len()][b.len()]
}
