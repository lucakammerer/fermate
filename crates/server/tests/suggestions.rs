use std::collections::VecDeque;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::net::TcpListener;
use tokio::process::{Child, Command};

const KEY: &str = "sk-ant-secret-key";
const TOKEN: &str = "secret-token";

/// Takes the place of the Anthropic API.
#[derive(Default)]
struct StandIn {
    requests: Vec<String>,
    /// The next answers. With the status 0 the connection ends without one.
    answers: VecDeque<(u16, String)>,
}

async fn answer(State(api): State<Arc<Mutex<StandIn>>>, request: Request) -> Response {
    let (head, body) = request.into_parts();
    let body = axum::body::to_bytes(body, usize::MAX).await.unwrap();
    let headers = [
        "x-api-key",
        "authorization",
        "anthropic-version",
        "content-type",
    ]
    .map(|name| format!("{name}: {:?}", head.headers.get(name)));
    let body = str::from_utf8(&body).unwrap();
    let request = format!(
        "{} {}\n{}\n{body}",
        head.method,
        head.uri,
        headers.join("\n")
    );
    let mut api = api.lock().unwrap();
    api.requests.push(request);
    let (status, answer) = api.answers.pop_front().expect("no request too many");
    drop(api);
    if status == 0 {
        std::panic::resume_unwind(Box::new("the connection ends"));
    }
    let headers = [
        ("content-type", "application/json"),
        ("retry-after-ms", "1"),
    ];
    (StatusCode::from_u16(status).unwrap(), headers, answer).into_response()
}

/// What the model answers with these texts.
fn message(stop: &str, texts: &[&str]) -> (u16, String) {
    let texts = texts
        .iter()
        .map(|text| json!({ "type": "text", "text": text }));
    let thinking = json!({ "type": "thinking", "thinking": "", "signature": "x" });
    let content: Vec<Value> = [thinking].into_iter().chain(texts).collect();
    (
        200,
        json!({ "type": "message", "content": content, "stop_reason": stop }).to_string(),
    )
}

/// A server that says its address in the first line.
async fn start(mut command: Command, vault: &Path, api: &str, key: &str) -> (Child, String) {
    command
        .env("FERMATE_VAULT", vault)
        .env("PORT", "0")
        .env("ANTHROPIC_BASE_URL", api)
        .env("ANTHROPIC_API_KEY", key)
        .env("ANTHROPIC_AUTH_TOKEN", TOKEN)
        .env_remove("FERMATE_PASSWORD")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut server = command.spawn().unwrap();
    let mut line = String::new();
    let mut output = BufReader::new(server.stdout.as_mut().unwrap());
    output.read_line(&mut line).await.unwrap();
    assert!(line.starts_with(fermate_core::app_name()), "{line:?}");
    let url = line.split(' ').find(|word| word.starts_with("http"));
    let url = url.unwrap_or_else(|| panic!("no address in {line:?}"));
    (server, url.to_owned())
}

async fn suggest(url: &str, path: &str) -> (u16, String) {
    let request = reqwest::Client::new().post(format!("{url}/api/ai/cards"));
    let request = request.header("content-type", "application/json");
    let response = request.body(json!({ "path": path }).to_string()).send();
    let response = response.await.unwrap();
    (response.status().as_u16(), response.text().await.unwrap())
}

#[tokio::test(flavor = "multi_thread")]
async fn requests_and_suggestions_match_the_reference_and_the_key_is_in_no_log() {
    let vault = tempfile::tempdir().unwrap();
    let note = "# Zelle\n\n- \"Ä\" \\ $x$ \u{1f9ec}\u{2028}\u{7}\r\n\tb\n";
    std::fs::write(vault.path().join("Cell.md"), note).unwrap();
    let stand_in = Arc::<Mutex<StandIn>>::default();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api = format!("http://{}/proxy/", listener.local_addr().unwrap());
    let app = Router::new().fallback(answer).with_state(stand_in.clone());
    tokio::spawn(async { axum::serve(listener, app).await });

    let suggested = json!([
        { "type": "basic", "front": "Ä?", "back": "B" },
        { "type": "reverse", "front": "a", "back": "b" },
        { "type": "concept", "front": "a", "back": "b" },
        { "type": "cloze", "front": "{{a}} b", "back": "" },
        { "type": "multiline", "front": "a", "back": "b\nc" },
    ]);
    let cards = json!({ "cards": suggested }).to_string();
    let no_gap = json!({ "type": "cloze", "front": "a star", "back": "" });
    let some = json!({ "cards": [no_gap, suggested[3]] }).to_string();
    let unknown = r#"{"cards":[{"type":"essay","front":"a","back":"b"}]}"#;
    let error = |status: u16, kind: &str| {
        let error = json!({ "type": kind, "message": "no" });
        (
            status,
            json!({ "error": error, "type": "error" }).to_string(),
        )
    };
    let done = message("end_turn", &[&cards]);
    let failed = |words: &str| (500, json!({ "error": words }));
    let said = |(status, text): &(u16, String)| failed(&format!("{status} {text}"));
    let declined = failed("The model declined to generate cards for this note.");
    let unreadable = failed("Failed to parse structured output");
    let invalid = error(400, "invalid_request_error");
    let limited = error(429, "rate_limit_error");
    let overloaded = error(529, "overloaded_error");
    let ended = (0, String::new());
    // The answers of the API, all of which have to be asked for, and that of Fermate.
    let cases = [
        (vec![done.clone()], (200, suggested.clone())),
        (vec![message("end_turn", &[])], (200, json!([]))),
        // What cannot be asked is left out.
        (
            vec![message("end_turn", &[&some])],
            (200, json!([suggested[3]])),
        ),
        (vec![message("refusal", &[])], declined.clone()),
        (vec![message("refusal", &[r#"{"cards":[{"ty"#])], declined),
        (
            vec![message("max_tokens", &[r#"{"cards":[{"ty"#])],
            unreadable.clone(),
        ),
        (vec![message("end_turn", &[unknown])], unreadable),
        (vec![invalid.clone()], said(&invalid)),
        (vec![limited, ended.clone(), done], (200, suggested)),
        (vec![overloaded.clone(); 3], said(&overloaded)),
        (
            vec![(502, String::new()); 3],
            failed("502 status code (no body)"),
        ),
        (vec![ended; 3], failed("Connection error.")),
    ];

    let repository = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut requests = Vec::new();
    for is_rust in [false, true] {
        let command = || {
            if is_rust {
                return Command::new(env!("CARGO_BIN_EXE_fermate-server"));
            }
            let mut node = Command::new("node");
            node.args(["--import", "tsx", "apps/server/src/dev.ts"]);
            node.current_dir(&repository);
            node
        };
        let (mut server, url) = start(command(), vault.path(), &api, KEY).await;
        for (answers, expected) in &cases {
            stand_in.lock().unwrap().answers = answers.clone().into();
            let (status, text) = suggest(&url, "Cell.md").await;
            let mut answer: Value = serde_json::from_str(&text).unwrap();
            // What is wrong with the text is said by the JSON parser.
            if let Some(Value::String(words)) = answer.get_mut("error")
                && words.starts_with("Failed to parse structured output")
            {
                words.truncate("Failed to parse structured output".len());
            }
            assert_eq!(&(status, answer), expected, "rust: {is_rust}, {answers:?}");
            assert!(stand_in.lock().unwrap().answers.is_empty(), "{answers:?}");
        }
        assert_eq!(suggest(&url, "none.md").await.0, 404);
        let available = reqwest::get(format!("{url}/api/ai")).await.unwrap();
        assert_eq!(available.text().await.unwrap(), r#"{"available":true}"#);
        server.kill().await.unwrap();
        let mut logs = vec![server];

        // Two keys in one variable, as left by a paste.
        let two = format!("{KEY}\n{KEY}");
        let (mut server, url) = start(command(), vault.path(), &api, &two).await;
        let (status, text) = suggest(&url, "Cell.md").await;
        assert_eq!(status, 500);
        assert!(text.contains("ANTHROPIC_API_KEY"), "{text}");
        assert!(!text.contains(KEY), "{text}");
        server.kill().await.unwrap();
        logs.push(server);

        for mut server in logs {
            let mut log = String::new();
            server
                .stdout
                .take()
                .unwrap()
                .read_to_string(&mut log)
                .await
                .unwrap();
            server
                .stderr
                .take()
                .unwrap()
                .read_to_string(&mut log)
                .await
                .unwrap();
            assert!(!log.is_empty(), "failures are in the log");
            assert!(!log.contains(KEY) && !log.contains(TOKEN), "{log}");
        }
        requests.push(std::mem::take(&mut stand_in.lock().unwrap().requests));
    }
    assert!(requests[0][0].contains(KEY) && requests[0][0].contains(TOKEN));
    assert_eq!(requests[0], requests[1]);
}
