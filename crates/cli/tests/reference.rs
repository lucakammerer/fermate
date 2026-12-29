//! Runs the same commands with the TypeScript CLI, which is the reference, and with this one.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::os::unix::{
    ffi::OsStrExt,
    fs::{OpenOptionsExt, symlink},
};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::Duration;

use jiff::{SignedDuration, Timestamp, tz::TimeZone};
use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};
use serde_json::{Value, json};
use tempfile::TempDir;

type Files = BTreeMap<String, String>;

fn repository() -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    root.canonicalize().unwrap()
}

/// The TypeScript CLI and this one, both in a zone where it is noon. So no day ends while a card
/// waits for its next review a few minutes later.
fn programs() -> [Command; 2] {
    let mut node = Command::new("node");
    node.args(["--no-warnings", "--import"])
        .arg(repository().join("node_modules/tsx/dist/loader.mjs"))
        .arg(repository().join("packages/cli/src/main.ts"));
    let hour = TimeZone::UTC.to_datetime(Timestamp::now()).hour();
    [node, Command::new(env!("CARGO_BIN_EXE_fermate"))].map(|mut program| {
        let kept = ["PATH", "HOME", "TMPDIR"].map(|name| (name, std::env::var_os(name)));
        let kept = kept
            .into_iter()
            .filter_map(|(name, value)| Some((name, value?)));
        program.env_clear().envs(kept);
        program.env("TZ", format!("Etc/GMT{:+}", hour - 12));
        // tsx compiles with esbuild when its cache is empty, and the thread of esbuild makes Node
        // crash as soon as nobody reads its output. The built CLI has no such thread.
        program.env("ESBUILD_WORKER_THREADS", "0");
        program
    })
}

#[derive(Debug, PartialEq)]
struct Answer {
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

impl Answer {
    /// The folder of the program is `~` in it, and new ids are all the same.
    fn new(output: Output, dir: &Path) -> Self {
        let text = |bytes| {
            let text = String::from_utf8(bytes).unwrap();
            without_new_ids(&text.replace(dir.to_str().unwrap(), "~"))
        };
        Self {
            code: output.status.code(),
            stdout: text(output.stdout),
            stderr: text(output.stderr),
        }
    }
}

/// Runs both programs, each in a folder of its own that `prepare` fills, and compares what they
/// print and leave. `~` is that folder. Returns the result of the reference.
fn compare(args: &[&str], env: &[(&str, &str)], prepare: impl Fn(&Path)) -> (Answer, Files) {
    let [reference, rust] = programs().map(|mut program| {
        let dir = TempDir::new().unwrap();
        let root = dir.path().canonicalize().unwrap();
        prepare(&root);
        let full = |text: &str| text.replace('~', root.to_str().unwrap());
        program.args(args.iter().map(|arg| full(arg)));
        program.envs(env.iter().map(|(name, value)| (name, full(value))));
        program.current_dir(&root).stdin(Stdio::null());
        let answer = Answer::new(program.output().unwrap(), &root);
        (answer, files(&root))
    });
    assert_eq!(reference.0, rust.0, "{args:?}");
    assert_eq!(reference.1, rust.1, "{args:?}");
    reference
}

/// The content of every file, but only the name of an index, which has times and random ids.
fn files(root: &Path) -> Files {
    fn walk(root: &Path, dir: &Path, found: &mut Files) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(root, &path, found);
                continue;
            }
            let name = path.strip_prefix(root).unwrap().to_str().unwrap();
            let bytes = fs::read(&path).unwrap();
            let content = match path.extension().and_then(OsStr::to_str) {
                Some("db") => String::new(),
                Some("jsonl") => log(&String::from_utf8(bytes).unwrap()),
                // As Latin-1, which shows every byte.
                _ => without_new_ids(&bytes.into_iter().map(char::from).collect::<String>()),
            };
            found.insert(name.to_owned(), content);
        }
    }
    let mut found = Files::new();
    walk(root, root, &mut found);
    found
}

/// Only the length is left of an id that Fermate made.
fn without_new_ids(text: &str) -> String {
    let mut parts = text.split("^g-");
    let first = parts.next().unwrap().to_owned();
    parts.fold(first, |text, part| {
        let id = part.bytes().take_while(u8::is_ascii_alphanumeric).count();
        format!("{text}^g-id{id}{}", &part[id..])
    })
}

/// The log without times and with sorted fields. Its reviews and cards have numbers in place of ids.
fn log(lines: &str) -> String {
    let mut ids: Vec<String> = Vec::new();
    let mut log = String::new();
    for line in lines.lines() {
        let mut entry: Value = serde_json::from_str(line).unwrap();
        assert!(entry["ts"].take().is_string(), "{line}");
        let mut line = entry.to_string();
        let card = entry["key"].as_str().and_then(|key| key.split(':').next());
        for id in entry["id"].as_str().into_iter().chain(card) {
            if !ids.iter().any(|known| known == id) {
                ids.push(id.to_owned());
            }
        }
        for (i, id) in ids.iter().enumerate() {
            line = line.replace(&format!("\"{id}"), &format!("\"#{i}"));
        }
        log += &format!("{line}\n");
    }
    log
}

fn write(path: &Path, content: impl AsRef<[u8]>) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

/// The demo vault with some reviews in the folder `vault`.
fn demo(root: &Path) {
    fn copy(from: &Path, to: &Path) {
        for entry in fs::read_dir(from).unwrap() {
            let entry = entry.unwrap();
            let (path, to) = (entry.path(), to.join(entry.file_name()));
            if !path.is_dir() {
                write(&to, fs::read(&path).unwrap());
            } else if entry.file_name() != ".fermate" {
                copy(&path, &to);
            }
        }
    }
    let vault = root.join("vault");
    copy(&repository().join("demo-vault"), &vault);
    let keys = ["g-x4cc5k:f", "g-q0nkws:f", "g-gone00:f", "g-x4cc5k:f"];
    let reviews = keys.iter().zip(0..).map(|(key, i)| {
        let time = Timestamp::now() - SignedDuration::from_hours(24 * 9 - i);
        format!("{{\"id\":\"old-{i}\",\"key\":\"{key}\",\"rating\":3,\"ts\":\"{time:.3}\"}}\n")
    });
    write(
        &vault.join(".fermate/reviews.jsonl"),
        reviews.collect::<String>(),
    );
}

#[test]
fn help_and_wrong_usage_match() {
    let commands = [
        "--version",
        "doctor -V",
        "init --help",
        "init -h x",
        "help init",
        "doctor --help",
        "review --help",
        "help review",
        "cards --help",
        "help cards generate",
        "cards help generate",
        "cards help nothing",
        "cards generate --help",
        "cards",
        "docter",
        "dcotro",
        "cards generat x",
        "zzz",
        "zzz -x",
        "init a b",
        "init a b c",
        "init --valt",
        "doctor --valt x",
        "doctor --cource",
        "doctor --versoin",
        "doctor -x",
        "doctor --help=1",
        "doctor x",
        "doctor -5",
        "doctor -- --vault",
        "doctor --vault",
        "doctor --vault x y",
        "--vault x doctor",
        "review -c",
        "review --course",
        "cards --vault x generate y",
        "cards generate",
        "cards generate --max 3",
        "cards generate a b",
        "cards generate a -ab",
        "cards generate a --apply=b",
    ];
    for command in commands {
        let args: Vec<&str> = command.split(' ').collect();
        let (answer, files) = compare(&args, &[], |_| {});
        assert_eq!(files, Files::new(), "{command}");
        let is_error = answer.code == Some(1) && !answer.stderr.is_empty();
        assert!(is_error || !answer.stdout.is_empty(), "{command}");
    }
}

/// The help of the program lists its commands, and this one does not have all yet.
#[test]
fn help_lists_the_commands_of_the_reference() {
    const MISSING: [&str; 5] = [
        "serve [options] run the web app and API, or with FERMATE_DEMO=1 the website and a demo \
         without a vault ",
        "mcp [options] run the MCP server on stdio for Claude Code, Codex or Claude Desktop ",
        "import [options] <kind> <source> import notes and cards (kind: remnote, logseq, notion, \
         markdown, apkg) from a folder or .zip. Shows a dry run unless --apply is given; never \
         overwrites files ",
        "export export cards ",
        "anki Anki integration ",
    ];
    for args in [&["--help"][..], &["help"], &[], &["help", "nothing"]] {
        let [reference, rust] = programs().map(|mut program| {
            let output = program.args(args).output().unwrap();
            let words = |bytes: &[u8]| {
                let text = String::from_utf8_lossy(bytes);
                text.split_whitespace().collect::<Vec<_>>().join(" ")
            };
            let (stdout, stderr) = (words(&output.stdout), words(&output.stderr));
            (output.status.code(), stdout, stderr)
        });
        let has = |help: &str| {
            MISSING.iter().fold(help.to_owned(), |help, command| {
                assert!(help.is_empty() || help.contains(command), "{command}");
                help.replace(command, "")
            })
        };
        let reference = (reference.0, has(&reference.1), has(&reference.2));
        assert_eq!(reference, rust, "{args:?}");
    }
}

#[test]
fn init_matches() {
    let nothing = |_: &Path| {};
    let (answer, files) = compare(&["init", "a/../b/./notes/"], &[], nothing);
    assert_eq!(answer.stdout, "Vault ready at ~/b/notes\n");
    assert!(files["b/notes/Welcome.md"].contains(">> Canberra\n"));

    let env = [("FERMATE_VAULT", "~/other")];
    for (args, place) in [
        (&["init"][..], "other/Welcome.md"),
        (&["init", "--vault", "b"], "b/Welcome.md"),
        (&["init", ".", "--vault", "b"], "Welcome.md"),
    ] {
        let (_, files) = compare(args, &env, nothing);
        assert_eq!(files.keys().collect::<Vec<_>>(), [place]);
    }

    let (_, files) = compare(&["init", "~"], &[], |root| {
        write(&root.join("Welcome.md"), "mine");
    });
    assert_eq!(files["Welcome.md"], "mine");
}

/// The words for errors of the system differ, but both name the path.
#[test]
fn init_on_a_file_names_it() {
    for mut program in programs() {
        let dir = TempDir::new().unwrap();
        write(&dir.path().join("file"), "");
        let output = program.args(["init", "file"]).current_dir(dir.path());
        let output = output.output().unwrap();
        let error = String::from_utf8(output.stderr).unwrap();
        assert!(
            error.starts_with("fermate: ") && error.contains("/file/.fermate"),
            "{error}"
        );
        assert_eq!(output.status.code(), Some(1));
        let files = files(dir.path());
        assert_eq!(files.keys().collect::<Vec<_>>(), ["file"]);
    }
}

#[test]
fn init_writes_no_file_that_a_link_leads_to() {
    let written = programs().map(|mut program| {
        let dir = TempDir::new().unwrap();
        let outside = dir.path().join("outside.md");
        symlink(&outside, dir.path().join("Welcome.md")).unwrap();
        let output = program.arg("init").current_dir(dir.path()).output();
        assert!(output.unwrap().status.success());
        outside.exists()
    });
    assert_eq!(written, [false, false]);
}

#[test]
fn vaults_are_found_the_same_way() {
    let (answer, _) = compare(&["doctor"], &[("FERMATE_VAULT", "~/vault")], demo);
    assert!(answer.stdout.contains(" 2 courses\n"));
    compare(&["doctor", "-vvault"], &[("FERMATE_VAULT", "~/no")], demo);
    compare(&["doctor", "--vault=x/../vault/"], &[], demo);
    // The folder it runs in, which has no `.fermate` yet.
    let (_, files) = compare(&["doctor"], &[], demo);
    assert!(files.contains_key(".fermate/index.db"));
    compare(&["doctor"], &[("FERMATE_VAULT", "")], demo);

    let (answer, files) = compare(&["doctor", "--vault", "no/vault"], &[], |_| {});
    let expected = "fermate: No vault at ~/no/vault. Run fermate init \"~/no/vault\" first.\n";
    assert_eq!((answer.stderr.as_str(), answer.code), (expected, Some(1)));
    assert_eq!(files, Files::new());
    compare(&["review"], &[("FERMATE_VAULT", "no")], |_| {});
    // Ids of cards would get into a project that is no vault.
    let project = |root: &Path| write(&root.join("README.md"), "Call std::sort to sort.\n");
    let (answer, files) = compare(&["review"], &[], project);
    assert!(answer.stderr.contains(" is not a vault, "), "{answer:?}");
    assert_eq!(files.keys().collect::<Vec<_>>(), ["README.md"]);
    let (answer, _) = compare(&["review", "--vault", "."], &[], project);
    assert_eq!(answer.code, Some(0));
    compare(&["doctor", "--vault", "file"], &[], |root| {
        write(&root.join("file"), "");
    });
}

#[test]
fn doctor_matches() {
    let doctor = ["doctor", "--vault", "vault"];
    let (answer, _) = compare(&doctor, &[], demo);
    assert_eq!(answer.code, Some(0));
    assert!(answer.stdout.contains("warn  1 reviewed cards no longer"));

    let broken = "# Broken\r\n- a >> b ^g-x4cc5k\r\n- c >> d ^same \t\r\ntext ^same\n^same\nx^same\n\
        ```\n[[in code]] ^same\n```\n[[ Nowhere |alias]] [[]] [[#Broken]] ![[no.png]]\n\
        [[01 Vector Spaces#x]] [[[odd]] [[a]b]] [[open\n]] [[\u{feff}Welcome\u{a0}]] [[../up]]\n\
        [[LA]] ^two words ^la-st\n```` [[after|\n```\n[[Broken#a|b]] [[never closed ^s\u{f6}me\n\
        ```\n[[in open code]] ^last\r";
    let (answer, _) = compare(&doctor, &[], |root| {
        demo(root);
        write(&root.join("vault/Broken.md"), broken);
        write(&root.join("vault/Later/course.md"), "[[gone]] ^last");
        write(
            &root.join("vault/latin.md"),
            b"\xfcber >> \xe4 [[\xfc]] ^same",
        );
        // Two different notes.
        write(&root.join("vault/AC\\DC.md"), "[[nowhere]] ^back");
        write(&root.join("vault/AC/DC.md"), "[[no]] ^slash");
        let links = "---\nup: '[[Lost#Top]]'\n---\n[a](Bio/Gone.md#a) [b](mailto:a@b.org) `[[code]]`\n\
            [c](http://b.org/a.md) [[http://b.org]] [[Bio: a]] [d](/Welcome.md) [e](../Welcome.md)\n\
            ~~~\n[[code]] ^same\n~~~\n<!-- [[hidden]] -->\n";
        write(&root.join("vault/Links.md"), links);
    });
    assert_eq!(answer.code, Some(1));
    let expected = [
        "error Duplicate block id ^same in Broken.md and latin.md\n",
        "warn  Broken link to Nowhere in Broken.md\n",
        "warn  Broken link to nowhere in AC\\DC.md\n",
        "warn  Broken link to Lost#Top in Links.md\n",
        "warn  Broken link to Bio/Gone.md#a in Links.md\n",
        "info  Course \"Later\" has no exam date\n",
    ];
    for line in expected {
        assert!(answer.stdout.contains(line), "{line}");
    }
}

/// As in `fermate doctor | head -1`.
#[test]
fn a_reader_that_stops_early_is_no_error() {
    for (last, code) in [("", 0), ("- a ^same\n- b ^same\n", 1)] {
        for mut program in programs() {
            let dir = TempDir::new().unwrap();
            // More than fits into a pipe.
            let links = "[[gone]]\n".repeat(5000);
            write(&dir.path().join("Links.md"), links + last);
            program.arg("doctor").current_dir(dir.path());
            program.stdout(Stdio::piped()).stderr(Stdio::piped());
            let mut child = program.spawn().unwrap();
            let mut line = String::new();
            let mut stdout = BufReader::new(child.stdout.take().unwrap());
            stdout.read_line(&mut line).unwrap();
            drop(stdout);
            assert_eq!(line, "info  1 notes, 0 other files, 0 cards, 0 courses\n");
            let output = child.wait_with_output().unwrap();
            assert_eq!(String::from_utf8(output.stderr).unwrap(), "");
            assert_eq!(output.status.code(), Some(code));
        }
    }
}

#[test]
fn errors_that_nobody_reads_keep_their_exit_code() {
    for args in [&["zzz"][..], &["doctor", "--vault", "no"]] {
        for mut program in programs() {
            let dir = TempDir::new().unwrap();
            let (reader, writer) = io::pipe().unwrap();
            drop(reader);
            program.args(args).current_dir(dir.path()).stderr(writer);
            assert_eq!(program.status().unwrap().code(), Some(1), "{args:?}");
        }
    }
}

#[test]
fn review_without_a_terminal_matches() {
    let count = |args: &[&str]| {
        let (answer, _) = compare(&[&["review", "-v", "vault"], args].concat(), &[], demo);
        let (count, _) = answer.stdout.split_once(" cards due. Run in").unwrap();
        count.parse::<usize>().unwrap()
    };
    let (all, one) = (count(&[]), count(&["-c", "Linear Algebra"]));
    assert!(0 < one && one < all, "{one} of {all}");
    assert_eq!(count(&["--course", "Unknown"]), 0);
}

/// Types the keys in a terminal, each when the program asks for one. Of several keys in one step,
/// with commas between them, the first ones are ignored. Returns the exit code and the output.
fn in_terminal(
    mut program: Command,
    keys: &[&str],
    before: impl Fn(&str),
) -> (Option<i32>, String) {
    let terminal = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY).unwrap();
    grantpt(&terminal).unwrap();
    unlockpt(&terminal).unwrap();
    let name = ptsname(&terminal, Vec::new()).unwrap();
    let side = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(rustix::fs::OFlags::NOCTTY.bits() as i32)
        .open(OsStr::from_bytes(name.as_bytes()))
        .unwrap();
    program.stdin(side.try_clone().unwrap());
    program.stdout(side.try_clone().unwrap()).stderr(side);
    let mut child = program.spawn().unwrap();
    // Only the program has the other side now, so the output ends with it.
    drop(program);

    let mut terminal = File::from(terminal);
    let mut reader = terminal.try_clone().unwrap();
    let (sender, output) = mpsc::channel();
    thread::spawn(move || {
        let mut buffer = [0; 4096];
        // Linux ends with an error instead of 0.
        while let Ok(n @ 1..) = reader.read(&mut buffer) {
            let _ = sender.send(buffer[..n].to_vec());
        }
    });
    let mut printed = Vec::new();
    for step in keys {
        let start = printed.len();
        loop {
            let new = String::from_utf8_lossy(&printed[start..]);
            let last = new.trim_end().lines().last().unwrap_or_default();
            if new.ends_with('\n') && (last.contains("q quit") || last.contains("4 easy")) {
                break;
            }
            match output.recv_timeout(Duration::from_secs(60)) {
                Ok(bytes) => printed.extend(bytes),
                Err(_) => {
                    let _ = child.kill();
                    panic!("no prompt for {step:?} after {new:?}");
                }
            }
        }
        before(step);
        for key in step.split(',') {
            terminal.write_all(key.as_bytes()).unwrap();
            if step.contains(',') {
                thread::sleep(Duration::from_millis(500));
            }
        }
    }
    loop {
        match output.recv_timeout(Duration::from_secs(60)) {
            Ok(bytes) => printed.extend(bytes),
            Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {
                let _ = child.kill();
                panic!("not finished after {keys:?}");
            }
        }
    }
    let code = child.wait().unwrap().code();
    (code, String::from_utf8(printed).unwrap())
}

/// A review of a course with five cards.
fn compare_sessions(keys: &[&str]) -> (String, Files) {
    let [reference, rust] = programs().map(|mut program| {
        let dir = TempDir::new().unwrap();
        demo(dir.path());
        let vault = dir.path().join("vault");
        write(&vault.join("Session/course.md"), "# Session\n");
        let note = "# Cards\n\n\
            - First <b>one</b> >> Answer <i>1</i>\n\
            - The capital of {{France}} is {{Paris,\n  Lutetia}}, 1 < 2.\n\
            - List >>>\n  - a\n  - b\n\
            - Known >> yes ^known1\n";
        write(&vault.join("Session/Cards.md"), note);
        program.args(["review", "--course", "Session"]);
        program.current_dir(&vault);
        let (code, output) = in_terminal(program, keys, |_| {});
        (code, without_days(&output), files(&vault))
    });
    assert_eq!((reference.0, &reference.1), (rust.0, &rust.1));
    assert_eq!(reference.2, rust.2);
    let (code, output, files) = reference;
    assert_eq!(code, Some(0));
    (output, files)
}

/// Intervals of days are partly random.
fn without_days(text: &str) -> String {
    let parts = text.split_inclusive('d').map(|part| {
        let before = part.trim_end_matches('d');
        let label = before.trim_end_matches(|c: char| c.is_ascii_digit());
        let is_days = label.len() < before.len();
        if is_days {
            format!("{label}#d")
        } else {
            part.to_owned()
        }
    });
    parts.collect()
}

#[test]
fn review_in_a_terminal_matches() {
    let keys = [
        // Again, undone, but not the last review of the demo vault. Now any key reveals.
        " ",
        "1",
        "u",
        "u",
        "x",
        "x,0,\r,\u{1b}[A,2",
        // With an arrow and space, Ctrl+Q, return.
        "\u{1b}[A",
        " ",
        "\u{11}",
        "4",
        "\r",
        "3",
        " ",
        "1",
        // The four that are due again today.
        " ",
        "4",
        " ",
        "4",
        " ",
        "4",
        " ",
        "4",
    ];
    let (output, files) = compare_sessions(&keys);
    assert!(
        output.contains("\x1b[1mFirst <b>one</b>\x1b[0m\r\n"),
        "{output}"
    );
    let answer = "\x1b[38;5;202mParis,\r\nLutetia\x1b[0m, 1 < 2.";
    assert!(output.contains(answer), "{output}");
    assert_eq!(output.matches("nothing to undo").count(), 1);
    assert!(output.contains("\x1b[38;5;202m[…]\x1b[0m"), "{output}");
    assert!(
        output.ends_with("\r\n9 cards reviewed, 0 left.\r\n"),
        "{output}"
    );
    let log = &files[".fermate/reviews.jsonl"];
    // Four of the demo vault, ten new ones and one undo.
    assert_eq!(log.lines().count(), 15, "{log}");
    assert_eq!(files["Session/Cards.md"].matches("^g-id6").count(), 3);
}

#[test]
fn undo_in_a_terminal_leaves_the_review_of_another_program() {
    let undone = programs().map(|mut program| {
        let dir = TempDir::new().unwrap();
        let note = "- One >> 1 ^g-aaaaaa\n- Two >> 2 ^g-bbbbbb\n";
        write(&dir.path().join("a.md"), note);
        let log = dir.path().join(".fermate/reviews.jsonl");
        let lines = || fs::read_to_string(&log).unwrap();
        let grade_elsewhere = |key: &str| {
            if key == "u" {
                let mut review: Value = serde_json::from_str(&lines()).unwrap();
                review["id"] = json!("theirs");
                review["key"] = json!("g-bbbbbb:f");
                let mut log = OpenOptions::new().append(true).open(&log).unwrap();
                writeln!(log, "{review}").unwrap();
            }
        };
        program.arg("review").arg("--vault").arg(dir.path());
        let (code, output) = in_terminal(program, &[" ", "3", "u", "q"], grade_elsewhere);
        assert_eq!(code, Some(0), "{output}");
        let entries = lines();
        let entries = entries.lines().map(serde_json::from_str::<Value>);
        let entries: Vec<Value> = entries.collect::<Result<_, _>>().unwrap();
        (entries[0]["id"].clone(), entries[2]["undo"].clone())
    });
    let is_own = undone.iter().all(|(own, undone)| own == undone);
    assert!(is_own, "{undone:?}");
}

#[test]
fn quitting_a_review_matches() {
    for (keys, reviewed) in [(&["q"][..], 0), (&[" ", "q"], 0), (&[" ", "3", "\u{3}"], 1)] {
        let (output, _) = compare_sessions(keys);
        assert!(
            output.contains(&format!("\n{reviewed} cards reviewed, ")),
            "{output}"
        );
    }
}

/// The status, which may be followed by headers, and the body.
type ApiAnswer = (&'static str, String);

/// An API that gives one of these answers per request. Returns its address and the requests.
fn fake_api(answers: Vec<ApiAnswer>) -> (String, mpsc::Receiver<Value>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}/", listener.local_addr().unwrap());
    let (sender, requests) = mpsc::channel();
    thread::spawn(move || {
        for (status, answer) in answers {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut head = String::new();
            while !head.ends_with("\r\n\r\n") {
                reader.read_line(&mut head).unwrap();
            }
            let header = |name: &str| {
                let mut headers = head.lines().filter_map(|line| line.split_once(": "));
                let found = headers.find(|(found, _)| found.eq_ignore_ascii_case(name));
                found.map(|(_, value)| value.to_owned())
            };
            let mut body = vec![0; header("content-length").unwrap().parse().unwrap()];
            reader.read_exact(&mut body).unwrap();
            let names = [
                "x-api-key",
                "authorization",
                "anthropic-version",
                "content-type",
            ];
            let order = card_properties(str::from_utf8(&body).unwrap());
            let body: Value = serde_json::from_slice(&body).unwrap();
            let request = json!([head.lines().next(), names.map(header), body, order]);
            sender.send(request).unwrap();
            let head = "content-type: application/json\r\nretry-after: 0.01\r\nconnection: close";
            let len = answer.len();
            let answer = format!("{head}\r\ncontent-length: {len}\r\n\r\n{answer}");
            write!(stream, "HTTP/1.1 {status}\r\n{answer}").unwrap();
        }
    });
    (address, requests)
}

/// In the order of the schema, which is lost in a `Value`. The model writes them in this order.
fn card_properties(body: &str) -> [&'static str; 3] {
    let body = body.replace(' ', "");
    let mut names = ["back", "front", "type"];
    names.sort_by_key(|name| body.find(&format!("\"{name}\":{{")).unwrap());
    names
}

/// As `compare`, but both run in the demo vault and ask an API with these answers.
fn compare_generate(args: &[&str], answers: &[ApiAnswer]) -> (Answer, Files, Vec<Value>) {
    let [reference, rust] = programs().map(|mut program| {
        let dir = TempDir::new().unwrap();
        let root = dir.path().canonicalize().unwrap();
        demo(&root);
        let vault = root.join("vault");
        let (address, requests) = fake_api(answers.to_vec());
        program
            .args(["cards", "generate"])
            .args(args)
            .current_dir(&vault);
        program.env("ANTHROPIC_BASE_URL", address);
        program.env("ANTHROPIC_API_KEY", " key ");
        let answer = Answer::new(program.output().unwrap(), &vault);
        let requests: Vec<Value> = requests.try_iter().collect();
        (answer, files(&vault), requests)
    });
    assert_eq!(reference.0, rust.0, "{args:?}");
    assert_eq!(reference.1, rust.1, "{args:?}");
    assert_eq!(reference.2, rust.2, "{args:?}");
    reference
}

fn message(text: &str, stop_reason: &str) -> ApiAnswer {
    let content = json!([{ "type": "text", "text": text }]);
    let message = json!({ "type": "message", "content": content, "stop_reason": stop_reason });
    ("200 X", message.to_string())
}

const NO_CARDS: &str = r#"{"cards":[]}"#;

#[test]
fn cards_generate_matches() {
    let cards = json!({ "cards": [
        { "type": "basic", "front": " What\n is\r\n\n x? ", "back": "y\n" },
        { "type": "reverse", "front": "Hund", "back": "dog" },
        { "type": "concept", "front": "Term", "back": "Definition", "extra": 1 },
        { "type": "cloze", "front": "A {{b}} c", "back": "" },
        { "type": "multiline", "front": "List", "back": "- a\r\n\n  * b\n*c\n-\n- \n d - e" },
    ] });
    let answer = [message(&cards.to_string(), "end_turn")];
    let (printed, _, requests) = compare_generate(&["Inbox"], &answer);
    assert!(printed.stdout.starts_with("- What is x? >> y ^g-id6\n"));
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0][3], json!(["type", "front", "back"]));

    let (applied, files, _) = compare_generate(&["--apply", "la", "--max", "3.0"], &answer);
    assert_eq!(
        applied.stdout,
        "Added 5 cards to Linear Algebra/course.md\n"
    );
    assert!(files["Linear Algebra/course.md"].ends_with(&printed.stdout));

    compare_generate(&["Inbox.md", "-nx"], &[message(NO_CARDS, "end_turn")]);
    let (none, files, _) = compare_generate(&["--apply", "la"], &[message(NO_CARDS, "end_turn")]);
    assert_eq!(none.stdout, "Added 0 cards to Linear Algebra/course.md\n");
    let course = fs::read(repository().join("demo-vault/Linear Algebra/course.md")).unwrap();
    assert_eq!(files["Linear Algebra/course.md"].len(), course.len());
}

#[test]
fn errors_of_cards_generate_match() {
    let error = |status| {
        let error = json!({ "type": "error", "error": { "type": "x", "message": "Too \"much\"" } });
        (status, error.to_string())
    };
    let (refused, ..) = compare_generate(&["Inbox"], &[error("400 X")]);
    assert!(refused.stderr.starts_with("fermate: 400 {"), "{refused:?}");
    let busy = [
        error("429 X"),
        error("529 X"),
        message(NO_CARDS, "end_turn"),
    ];
    let (_, _, requests) = compare_generate(&["Inbox"], &busy);
    assert_eq!(requests.len(), 3);
    let down = [error("500 X"), error("500 X"), ("500 X", String::new())];
    compare_generate(&["Inbox"], &down);
    // The API may decide itself.
    let last = [error("429 X\r\nx-should-retry: false")];
    let (_, _, requests) = compare_generate(&["Inbox"], &last);
    assert_eq!(requests.len(), 1);
    let again = [
        error("400 X\r\nx-should-retry: true"),
        message(NO_CARDS, "end_turn"),
    ];
    let (_, _, requests) = compare_generate(&["Inbox"], &again);
    assert_eq!(requests.len(), 2);
    let (declined, ..) = compare_generate(&["Inbox"], &[message(NO_CARDS, "refusal")]);
    assert!(declined.stderr.contains("declined"), "{declined:?}");

    for note in ["Missing", "./Missing.md", "../Inbox.md", ".fermate/x"] {
        let (answer, ..) = compare_generate(&[note], &[]);
        assert_eq!(answer.code, Some(1), "{note}");
    }

    let generate = ["cards", "generate", "Inbox", "--vault", "vault"];
    let (answer, files) = compare(&generate, &[], demo);
    assert_eq!(
        answer.stderr,
        "fermate: Set ANTHROPIC_API_KEY to generate cards\n"
    );
    assert!(!files.contains_key("vault/.fermate/index.db"));
    let nobody = [
        ("ANTHROPIC_AUTH_TOKEN", "a"),
        ("ANTHROPIC_BASE_URL", "http://127.0.0.1:1"),
    ];
    let (answer, _) = compare(&generate, &nobody, demo);
    assert_eq!(answer.stderr, "fermate: Connection error.\n");
}

/// Half an answer, as at the limit of tokens. Each program adds the words of its JSON parser.
#[test]
fn a_broken_answer_adds_no_cards() {
    for mut program in programs() {
        let dir = TempDir::new().unwrap();
        demo(dir.path());
        let daily = dir.path().join("vault/Daily");
        let before = files(&daily);
        let (address, requests) = fake_api(vec![message("{\"cards\":[{", "max_tokens")]);
        program.args(["cards", "generate", "2026-10-19", "--apply", "-v", "vault"]);
        program.env("ANTHROPIC_BASE_URL", address);
        program.env("ANTHROPIC_AUTH_TOKEN", "token");
        let output = program.current_dir(dir.path()).output().unwrap();
        let error = String::from_utf8(output.stderr).unwrap();
        assert!(
            error.starts_with("fermate: Failed to parse structured output"),
            "{error}"
        );
        assert_eq!(output.status.code(), Some(1));
        assert_eq!(files(&daily), before);
        assert_eq!(requests.recv().unwrap()[1][1], "Bearer token");
    }
}
