mod args;
mod doctor;
mod review;

use std::env;
use std::fs;
use std::io::{self, ErrorKind, StdoutLock, Write};
use std::path::{Component, PathBuf};
use std::process::ExitCode;

use fermate_core::edit::new_block_id;
use fermate_core::new_cards::{add_cards, card_markdown};
use fermate_core::vault::{Error, Vault};
use fermate_server::ai::Ai;
use jiff::{Timestamp, tz::TimeZone};
use tokio::runtime::Builder;

use args::{Command, Matches, Opt, Stop, parse};
use doctor::{Level, doctor};
use review::review;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

const VAULT: Opt = Opt {
    flags: "-v, --vault <dir>",
    about: "vault directory (default: $FERMATE_VAULT or cwd)",
    default: None,
};

const PROGRAM: Command = Command {
    name: "fermate",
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
            options: &[VAULT],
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

Notes are plain Markdown files in this folder. Any list item with card syntax becomes a flashcard:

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
        let _ = writeln!(io::stderr(), "fermate: {error}");
        ExitCode::FAILURE
    })
}

fn run(matches: &Matches) -> Result<ExitCode> {
    let mut out = Output(io::stdout().lock());
    match matches.command.as_slice() {
        ["init"] => {
            let dir = matches.args.first().cloned();
            let root = resolve(&dir.unwrap_or_else(|| vault_name(matches)))?;
            let data = fermate_core::vault_dir(&root);
            fs::create_dir_all(&data).map_err(|error| Error::File(data, error))?;
            let welcome = root.join("Welcome.md");
            if fs::symlink_metadata(&welcome).is_err() {
                fs::write(&welcome, WELCOME).map_err(|error| Error::File(welcome, error))?;
            }
            writeln!(out, "Vault ready at {}", root.display())?;
        }
        ["doctor"] => {
            let findings = doctor(&open_vault(matches, false)?)?;
            for finding in &findings {
                let level = finding.level.name();
                writeln!(out, "{level:<5} {}", finding.message)?;
            }
            if findings.iter().any(|f| f.level == Level::Error) {
                return Ok(ExitCode::FAILURE);
            }
        }
        ["review"] => review(
            &mut open_vault(matches, true)?,
            matches.option("--course"),
            &mut out,
        )?,
        ["cards", "generate"] => {
            let ai = Ai::from_env()?.ok_or("Set ANTHROPIC_API_KEY to generate cards")?;
            let is_applied = matches.option("--apply").is_some();
            let mut vault = open_vault(matches, is_applied)?;
            let note = &matches.args[0];
            let path = vault.resolve(note, None)?.unwrap_or_else(|| note.clone());
            let max = matches.option("--max").unwrap_or_default();
            let max = max.trim().parse().unwrap_or(f64::NAN);
            let note = vault.read(&path)?.content;
            let runtime = Builder::new_current_thread().enable_all().build()?;
            let cards = runtime.block_on(ai.cards(&note, max))?;
            if is_applied {
                if !cards.is_empty() {
                    add_cards(&mut vault, &path, &cards, "")?;
                }
                writeln!(out, "Added {} cards to {path}", cards.len())?;
            } else {
                let cards = cards
                    .iter()
                    .map(|card| card_markdown(card, &new_block_id()));
                let cards = cards.collect::<std::result::Result<Vec<_>, _>>()?;
                writeln!(out, "{}", cards.join("\n"))?;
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

/// Empty if nobody names one, which is the current folder.
fn vault_name(matches: &Matches) -> String {
    let from_env = || fermate_core::setting("VAULT").unwrap_or_default();
    let name = matches.option("--vault").map(str::to_owned);
    name.unwrap_or_else(|| from_env().to_string_lossy().into_owned())
}

/// `adds_ids` is for commands that write into the notes.
fn open_vault(matches: &Matches, adds_ids: bool) -> Result<Vault> {
    let name = vault_name(matches);
    let root = resolve(&name)?;
    let shown = root.display();
    if !root.exists() {
        return Err(format!("No vault at {shown}. Run fermate init \"{shown}\" first.").into());
    }
    // Without a name it can be any other project.
    if adds_ids && name.is_empty() && !fermate_core::vault_dir(&root).exists() {
        return Err(format!("{shown} is not a vault, and this command would write card ids into its notes. Name your vault with --vault or FERMATE_VAULT, or run fermate init here first.").into());
    }
    if !root.is_dir() {
        return Err(format!("Vault not found: {}", root.display()).into());
    }
    Ok(Vault::open(root, TimeZone::system())?)
}
