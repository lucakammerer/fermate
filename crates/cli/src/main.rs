mod args;
mod doctor;
mod generate;
mod review;

use std::env;
use std::fs;
use std::io::{self, ErrorKind, StdoutLock, Write};
use std::path::{Component, PathBuf};
use std::process::ExitCode;

use gyrus_core::vault::{Error, Vault};
use jiff::{Timestamp, tz::TimeZone};

use args::{Command, Matches, Opt, Stop, parse};
use doctor::{Level, doctor};
use generate::{Client, card_markdown, generate};
use review::review;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

const VAULT: Opt = Opt {
    flags: "-v, --vault <dir>",
    about: "vault directory (default: $GYRUS_VAULT or cwd)",
    default: None,
};

const PROGRAM: Command = Command {
    name: "gyrus",
    args: "",
    about: "Local-first notes, flashcards and study planning on plain Markdown",
    options: &[Opt {
        flags: "-V, --version",
        about: "output the version number",
        default: None,
    }],
    commands: &[
        Command {
            name: "init",
            args: "[dir]",
            about: "create a new vault",
            options: &[],
            commands: &[],
        },
        Command {
            name: "doctor",
            args: "",
            about: "check the vault for problems",
            options: &[VAULT],
            commands: &[],
        },
        Command {
            name: "review",
            args: "",
            about: "review due cards in the terminal",
            options: &[
                VAULT,
                Opt {
                    flags: "-c, --course <id>",
                    about: "only cards of this course (folder name)",
                    default: None,
                },
            ],
            commands: &[],
        },
        Command {
            name: "cards",
            args: "",
            about: "flashcard helpers",
            options: &[],
            commands: &[Command {
                name: "generate",
                args: "<note>",
                about: "suggest flashcards for a note with claude-sonnet-5-5 (needs ANTHROPIC_API_KEY)",
                options: &[
                    VAULT,
                    Opt {
                        flags: "-n, --max <n>",
                        about: "maximum number of cards",
                        default: Some("12"),
                    },
                    Opt {
                        flags: "--apply",
                        about: "append the cards to the note instead of printing them",
                        default: None,
                    },
                ],
                commands: &[],
            }],
        },
    ],
};

const WELCOME: &str = "# Welcome

Notes are plain Markdown files in this folder. Any line with card syntax becomes a flashcard:

```markdown
- Question >> Answer
- Word <> Translation
- Term :: Definition
- Paris is the capital of {{France}}.
- A question with a list answer >>>
  - first point
  - second point
```

Type / in the editor for every block and card type, [[ to link a note and (( to reference a block.

Your first card, it shows up under Review:

- The capital of Australia >> Canberra
";

fn main() -> ExitCode {
    let args = env::args_os().skip(1);
    let args = args.map(|arg| arg.to_string_lossy().into_owned());
    let matches = match parse(&PROGRAM, args.collect()) {
        Ok(matches) => matches,
        Err(Stop::Answer(text)) => {
            let _ = io::stdout().write_all(text.as_bytes());
            return ExitCode::SUCCESS;
        }
        Err(Stop::Error(text)) => {
            let _ = write!(io::stderr(), "{text}");
            return ExitCode::FAILURE;
        }
    };
    run(&matches).unwrap_or_else(|error| {
        let _ = writeln!(io::stderr(), "gyrus: {error}");
        ExitCode::FAILURE
    })
}

fn run(matches: &Matches) -> Result<ExitCode> {
    let mut out = Output(io::stdout().lock());
    match matches.command.as_slice() {
        ["init"] => {
            let root = resolve(matches.args.first().map_or(".", String::as_str))?;
            let data = root.join(".gyrus");
            fs::create_dir_all(&data).map_err(|error| Error::File(data, error))?;
            let welcome = root.join("Welcome.md");
            if !welcome.exists() {
                fs::write(&welcome, WELCOME).map_err(|error| Error::File(welcome, error))?;
            }
            writeln!(out, "Vault ready at {}", root.display())?;
        }
        ["doctor"] => {
            let findings = doctor(&open_vault(matches)?)?;
            for finding in &findings {
                let level = finding.level.name();
                writeln!(out, "{level:<5} {}", finding.message)?;
            }
            if findings.iter().any(|f| f.level == Level::Error) {
                return Ok(ExitCode::FAILURE);
            }
        }
        ["review"] => review(
            &mut open_vault(matches)?,
            matches.option("--course"),
            &mut out,
        )?,
        ["cards", "generate"] => {
            let client = Client::from_env()?;
            let mut vault = open_vault(matches)?;
            let note = &matches.args[0];
            let path = vault.resolve(note, None)?.unwrap_or_else(|| note.clone());
            let max = matches.option("--max").unwrap_or_default();
            let cards = generate(&client, &vault.read(&path)?.content, max)?;
            let markdown: Vec<String> = cards.iter().map(card_markdown).collect();
            let markdown = markdown.join("\n");
            if matches.option("--apply").is_some() {
                vault.append(&path, &markdown)?;
                writeln!(out, "Added {} cards to {path}", cards.len())?;
            } else {
                writeln!(out, "{markdown}")?;
            }
        }
        command => unreachable!("{command:?} is in the table without an action"),
    }
    Ok(ExitCode::SUCCESS)
}

/// The standard output. Who closes it early, as `head` does, has seen enough, so that is no error.
struct Output(StdoutLock<'static>);

impl Write for Output {
    fn write(&mut self, text: &[u8]) -> io::Result<usize> {
        let written = self.0.write(text);
        written.or_else(|error| unless_closed(error, text.len()))
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.flush().or_else(|error| unless_closed(error, ()))
    }
}

fn unless_closed<T>(error: io::Error, done: T) -> io::Result<T> {
    if error.kind() == ErrorKind::BrokenPipe {
        Ok(done)
    } else {
        Err(error)
    }
}

fn now() -> i64 {
    Timestamp::now().as_millisecond()
}

/// The absolute path without `.` and `..`, also if nothing is there.
fn resolve(dir: &str) -> io::Result<PathBuf> {
    let mut path = PathBuf::new();
    for component in env::current_dir()?.join(dir).components() {
        match component {
            Component::ParentDir => {
                path.pop();
            }
            Component::CurDir => {}
            component => path.push(component),
        }
    }
    Ok(path)
}

fn open_vault(matches: &Matches) -> Result<Vault> {
    let option = matches.option("--vault");
    let from_env = env::var_os("GYRUS_VAULT").unwrap_or_default();
    let root = resolve(option.unwrap_or(&from_env.to_string_lossy()))?;
    if !root.exists() {
        let (root, dir) = (root.display(), option.unwrap_or("."));
        return Err(format!("No vault at {root}. Run \"gyrus init {dir}\" first.").into());
    }
    if !root.is_dir() {
        return Err(format!("Vault not found: {}", root.display()).into());
    }
    Ok(Vault::open(root, TimeZone::system())?)
}
