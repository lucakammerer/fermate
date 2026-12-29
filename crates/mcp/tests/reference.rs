//! Compares this server with the TypeScript one, which is the reference.

use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use fermate_core::edit::new_block_id;
use fermate_core::vault::Vault;
use fermate_mcp::answer;
use jiff::{Timestamp, tz::TimeZone};
use serde_json::{Value, json};
use tempfile::TempDir;

const ZONE: &str = "Europe/Berlin";
const HOUR: i64 = 3_600_000;

fn repository() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap().map(Result::unwrap) {
        let (from, to) = (entry.path(), to.join(entry.file_name()));
        if entry.file_name() == ".fermate" {
            continue;
        } else if from.is_dir() {
            copy_dir(&from, &to);
        } else {
            fs::copy(from, to).unwrap();
        }
    }
}

fn demo_vault() -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    copy_dir(&repository().join("demo-vault"), dir.path());
    // The end of its path is the whole path of another note, and its lines end as on Windows.
    let note = "# Inbox\r\n\r\n- Bus >> Leitung ^g-crlf01\r\n- RAM >> Speicher\r\n";
    fs::create_dir(dir.path().join("Second")).unwrap();
    fs::write(dir.path().join("Second/Inbox.md"), note).unwrap();
    dir
}

/// The tests of the TypeScript server, with this one behind the client.
#[test]
fn the_old_tests_pass_over_stdio() {
    let status = Command::new("node")
        .args(["node_modules/vitest/vitest.mjs", "run"])
        .arg("packages/mcp/src/mcp.test.ts")
        .current_dir(repository())
        .env("FERMATE_MCP", env!("CARGO_BIN_EXE_fermate-mcp"))
        .status()
        .expect("node is installed");
    assert!(status.success());
}

#[test]
fn the_program_sees_changes_of_others_and_survives_a_broken_line() {
    let dir = tempfile::tempdir().unwrap();
    let mut server = Command::new(env!("CARGO_BIN_EXE_fermate-mcp"))
        .arg("--vault")
        .arg(dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = server.stdin.take().unwrap();
    let mut stdout = BufReader::new(server.stdout.take().unwrap()).lines();
    let mut remaining = || {
        let quiz = json!({ "name": "quiz" });
        let call = json!({ "jsonrpc": "2.0", "id": "a", "method": "tools/call", "params": quiz });
        writeln!(stdin, "{{\"broken\n{call}").unwrap();
        let answer: Value = serde_json::from_str(&stdout.next().unwrap().unwrap()).unwrap();
        assert_eq!(answer["id"], "a");
        let text = answer["result"]["content"][0]["text"].as_str().unwrap();
        serde_json::from_str::<Value>(text).unwrap()["remaining"].clone()
    };
    assert_eq!(remaining(), Value::Null);
    fs::write(dir.path().join("Cell.md"), "- Nucleus >> DNA ^g-aaaaaa\n").unwrap();
    assert_eq!(remaining(), 1);
    // A note that cannot be read does not hide the reviews.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::write(dir.path().join("Secret.md"), "").unwrap();
        let permissions = fs::Permissions::from_mode(0o0);
        fs::set_permissions(dir.path().join("Secret.md"), permissions).unwrap();
    }
    let now = Timestamp::now();
    let review = json!({ "id": "r1", "key": "g-aaaaaa:f", "rating": 4, "ts": now.to_string() });
    fs::write(
        dir.path().join(".fermate/reviews.jsonl"),
        format!("{review}\n"),
    )
    .unwrap();
    assert_eq!(remaining(), Value::Null);
    // Half an emoji and a byte that is no text. The client waits for an answer to both.
    for broken in [&b"\\ud83d"[..], b"\xff"] {
        let start = &b"{\"id\":7,\"method\":\"tools/call\",\"params\":{\"name\":\""[..];
        let end = b"\"}}\n{\"id\":8,\"method\":\"ping\"}\n";
        stdin.write_all(&[start, broken, end].concat()).unwrap();
        let mut answer = || -> Value {
            let line = stdout.next().unwrap().unwrap();
            serde_json::from_str(&line).unwrap()
        };
        let error = answer();
        assert_eq!(error["id"], 7);
        assert_eq!(error["error"]["code"], -32700);
        assert_eq!(answer()["id"], 8);
    }
    drop(stdin);
    assert!(server.wait().unwrap().success());
}

/// The TypeScript program resolves the name of the vault like a path.
#[test]
fn a_vault_without_a_name_is_the_current_folder() {
    let dir = tempfile::tempdir().unwrap();
    // The first use needs a name, as the folder can be any other project.
    for (args, is_vault) in [(&[][..], false), (&["--vault", "."], true), (&[], true)] {
        let output = Command::new(env!("CARGO_BIN_EXE_fermate-mcp"))
            .args(args)
            .env("FERMATE_VAULT", "")
            .current_dir(dir.path())
            .stdin(Stdio::null())
            .output()
            .unwrap();
        assert_eq!(output.status.success(), is_vault, "{args:?}");
        assert_eq!(dir.path().join(".fermate").is_dir(), is_vault);
        let error = String::from_utf8(output.stderr).unwrap();
        assert_eq!(error.contains(" is not a vault, "), !is_vault, "{error}");
    }
}

#[test]
fn a_new_card_does_not_take_the_id_of_another() {
    let dir = tempfile::tempdir().unwrap();
    fastrand::seed(7);
    let id = new_block_id();
    fs::write(
        dir.path().join("Cell.md"),
        format!("- Nucleus >> DNA ^{id}\n"),
    )
    .unwrap();
    let mut vault = Vault::open(dir.path(), TimeZone::UTC).unwrap();
    fastrand::seed(7);
    let arguments = json!({ "path": "New", "cards": [{ "front": "a", "back": "b" }] });
    let params = json!({ "name": "create_cards", "arguments": arguments });
    let message = json!({ "id": 1, "method": "tools/call", "params": params });
    answer(&mut vault, &message, 0).unwrap();
    let note = fs::read_to_string(dir.path().join("New.md")).unwrap();
    assert!(
        note.starts_with("- a >> b ^g-") && !note.contains(&id),
        "{note}"
    );
}

/// Calls to this server, with the time of each and the answer.
struct Session {
    vault: Vault,
    now: i64,
    calls: Vec<Value>,
    /// A card gets another random id in each vault with the first review. The one from before
    /// means the same card in both.
    old_ids: HashMap<String, String>,
}

impl Session {
    fn ask(&mut self, message: Value) -> Option<String> {
        self.now += 1234;
        let answer = answer(&mut self.vault, &message, self.now);
        self.calls.push(json!([message, self.now, answer]));
        answer
    }

    fn call(&mut self, name: &str, arguments: Value) -> Value {
        let params = json!({ "name": name, "arguments": arguments });
        let message = json!({ "id": self.calls.len(), "method": "tools/call", "params": params });
        let answer: Value = serde_json::from_str(&self.ask(message).unwrap()).unwrap();
        let text = answer["result"]["content"][0]["text"].as_str().unwrap();
        serde_json::from_str(text).unwrap_or(Value::Null)
    }

    fn grade(&mut self, key: &str, rating: Value) {
        let (id, variant) = key.split_once(':').unwrap();
        let id = self.old_ids.get(id).cloned().unwrap_or(id.to_owned());
        let key = format!("{id}:{variant}");
        let graded = self.call("grade_card", json!({ "key": key, "rating": rating }));
        let (new_id, _) = graded["key"].as_str().unwrap().split_once(':').unwrap();
        self.old_ids.insert(new_id.to_owned(), id);
    }

    fn overview(&mut self) {
        self.call("get_study_plan", json!({}));
        for course in ["Linear Algebra", "Rechnerarchitektur", "", "Nothing"] {
            let course = json!({ "course": course });
            for tool in ["stats", "get_due_cards", "quiz"] {
                self.call(tool, course.clone());
            }
        }
        for tool in ["stats", "get_due_cards", "quiz"] {
            self.call(tool, json!({}));
        }
        self.call("get_due_cards", json!({ "limit": 500 }));
        self.call("quiz", json!({ "reveal": true }));
    }
}

#[test]
fn every_tool_answers_like_the_reference() {
    let (dir, copy) = (demo_vault(), demo_vault());
    let now: Timestamp = "2026-10-20T08:00:00Z".parse().unwrap();
    let mut session = Session {
        vault: Vault::open(dir.path(), TimeZone::get(ZONE).unwrap()).unwrap(),
        now: now.as_millisecond(),
        calls: Vec::new(),
        old_ids: HashMap::new(),
    };

    for version in ["2025-11-25", "2024-11-05", "2099-01-01"] {
        let client = json!({ "name": "test", "version": "1" });
        let params =
            json!({ "protocolVersion": version, "capabilities": {}, "clientInfo": client });
        session.ask(json!({ "id": "first", "method": "initialize", "params": params }));
    }
    session.ask(json!({ "method": "notifications/initialized" }));
    for method in ["ping", "tools/list", "server/discover", "resources/list"] {
        session.ask(json!({ "id": 0, "method": method }));
    }
    session.ask(json!({ "id": 1, "method": "tools/call", "params": { "name": "stats" } }));
    session.call("delete", json!({}));

    for query in [
        "eigenspace",
        "Cach",
        "sat",
        "the a",
        "**",
        "ü",
        "[[",
        "\" OR a",
    ] {
        session.call("search", json!({ "query": query }));
        session.call("search", json!({ "query": query, "limit": 2.0 }));
    }
    for file in session.vault.files().unwrap() {
        session.call("read", json!({ "path": file.path }));
    }
    for path in [
        "03 eigenvalues",
        "LA",
        "./Inbox.md",
        "nope",
        "a/nope.md",
        "./nope.md",
        ".x",
        "../x",
    ] {
        session.call("read", json!({ "path": path }));
    }
    for id in ["g-hl0001", "^g-hl0002", "^^g-hl0002", "g-crlf01", "nope"] {
        session.call("read", json!({ "path": "Inbox", "blockId": id }));
    }

    let blocks = "- [x] Parent,\r\n      more ^p-1\r\n  - a\r\n\r\n    - b ^p-2\r\n  \r\n- next\r\n\r\n\
        ## Head ^p-3\r\n\r\none\r\n two ^p-4\r\n\r\n- ```c ^p-5\r\n  a >> 1;\r\n    b;\r\n  ```\r\n";
    session.call("create", json!({ "path": "Blocks", "content": blocks }));
    for id in ["p-1", "^p-2", "p-3", "p-4", "p-5"] {
        let block = session.call("read", json!({ "blockId": id }));
        let same = json!({ "blockId": id, "text": block["text"] });
        session.call("update_block", same);
    }
    assert_eq!(session.vault.read("Blocks.md").unwrap().content, blocks);

    let text = "Write-back *delays*\r\n\r\nthe store";
    for id in ["g-hl0002", "^g-hl0003", "nope", "^nope"] {
        session.call("update_block", json!({ "blockId": id, "text": text }));
    }
    for path in [
        "New/Note",
        "New/Note.MD",
        "New/Version 1.2",
        ".x",
        "../x",
        "Inbox.md",
    ] {
        session.call(
            "create",
            json!({ "path": path, "content": "# ä\r\n\r\ntext" }),
        );
    }

    session.overview();
    for round in 0..60 {
        let queue = session.call("get_due_cards", json!({ "limit": 3 }));
        let Some(card) = queue.get(round % 3).or(queue.get(0)) else {
            session.now += 24 * HOUR;
            continue;
        };
        let ratings = json!(["good", 1, "easy", 3.0, "hard", 4, "again", 2, "good", 3]);
        session.grade(card["key"].as_str().unwrap(), ratings[round % 10].clone());
        session.now += if round % 7 == 0 { 20 * HOUR } else { HOUR / 60 };
        if round % 20 == 19 {
            session.overview();
        }
    }

    let texts = [
        "Hund",
        " two\r\n \n lines\t",
        "a {{b}} c",
        "- dash",
        "\u{a0}x\u{feff}",
        "What does std::move, or **a::b**, do?",
        "x::: a>>b.. {{ name }}! {{open >> ;;\u{85}z",
        "a ` or $ or `a >> b`",
        "x <!-- hidden",
        "f(x) ^2",
        "",
    ];
    let backs = [
        "dog",
        "",
        "- one\r\n* two\n\n  -  - three \n-four\n-\n- \n",
        " x\n y ",
        "- one\n-\r",
        "see std::forward ^2\n- {{x\u{1}y}} a`b$ ^id",
        "T&&, <!-- a >> 1 -->",
    ];
    let kinds = [
        "",
        "basic",
        "reverse",
        "concept",
        "descriptor",
        "cloze",
        "multiline",
    ];
    for (i, kind) in kinds.into_iter().enumerate() {
        let path = ["New/Note", "Inbox.md", "Linear Algebra/New"][i % 3];
        for (front, back) in texts.iter().flat_map(|text| backs.map(|back| (text, back))) {
            let mut card = json!({ "front": front, "back": back });
            if !kind.is_empty() {
                card["type"] = json!(kind);
            }
            let mut arguments = json!({ "path": path, "cards": [card, { "front": "{{a}}" }] });
            if i % 2 == 0 {
                arguments["heading"] = json!(front);
            }
            session.call("create_cards", arguments);
        }
    }
    let card = json!([{ "front": "a", "back": "b" }]);
    for path in ["../x", "./New//Note.md", "New/Open", "Templates/Day"] {
        let arguments = json!({ "path": path, "cards": card });
        session.call("create_cards", arguments.clone());
        let open = json!({ "path": "New/Open", "content": "```\nnever closed" });
        session.call("create", open);
        session.call("create_cards", arguments);
    }
    session.call("search", json!({ "query": "three" }));
    session.overview();

    // Every property once with every value, the others are valid.
    let valid = [
        ("search", json!({ "query": "a", "limit": 3 })),
        ("read", json!({ "path": "Welcome", "blockId": "g-hl0001" })),
        ("read", json!({ "path": "Welcome" })),
        ("create", json!({ "path": "Odd/Note", "content": "x" })),
        (
            "update_block",
            json!({ "blockId": "g-hl0002", "text": "x" }),
        ),
        (
            "create_cards",
            json!({ "path": "Odd", "cards": [{ "front": "a" }], "heading": "b" }),
        ),
        (
            "get_due_cards",
            json!({ "course": "Linear Algebra", "limit": 2 }),
        ),
        (
            "quiz",
            json!({ "course": "Linear Algebra", "reveal": true }),
        ),
        (
            "grade_card",
            json!({ "key": "nope", "rating": 3, "reps": 0 }),
        ),
        ("get_study_plan", json!({ "other": 1 })),
        ("stats", json!({ "course": "Linear Algebra" })),
    ];
    let odd = json!([
        null, true, "", "x", 0, 5, -1, 1.5, 501, 1e20, -1e20, [], {}, [{}], [null, "x"],
        [{ "front": "" }, { "front": "a", "back": null, "type": "x" }],
        [{ "front": "a", "type": null, "other": 1 }], [[]], vec![json!({ "front": "a" }); 201],
        vec![json!({ "front": "" }); 201]
    ]);
    for (tool, valid) in valid {
        session.call(tool, json!({}));
        for name in valid.as_object().unwrap().keys() {
            let mut arguments = valid.clone();
            arguments.as_object_mut().unwrap().remove(name);
            session.call(tool, arguments.clone());
            for value in odd.as_array().unwrap() {
                arguments[name] = value.clone();
                session.call(tool, arguments.clone());
            }
        }
    }

    let mut node = Command::new("node")
        .args(["--import", "tsx", "crates/mcp/tests/reference.ts", ZONE])
        .args([dir.path(), copy.path()])
        .current_dir(repository())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("node is installed");
    let calls: String = session
        .calls
        .iter()
        .map(|call| format!("{call}\n"))
        .collect();
    let mut stdin = node.stdin.take().unwrap();
    stdin.write_all(calls.as_bytes()).unwrap();
    drop(stdin);
    let output = node.wait_with_output().unwrap();
    assert!(output.status.success(), "reference.ts failed");
    let differences: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(differences, json!([]), "{differences:#}");
}
