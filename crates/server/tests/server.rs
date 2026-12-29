use std::net::SocketAddr;
use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode};
use axum::response::Response;
use fermate_core::vault::Vault;
use fermate_core::watch::{self, Watcher};
use jiff::tz::TimeZone;
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::process::Command;
use tokio::time::{sleep, timeout};
use tower::ServiceExt;

/// The first of October 2026. The reference has the same clock, as due dates are partly random and
/// the time is their seed.
const NOW: i64 = 1_790_805_600_000;

fn open(dir: &Path) -> (Arc<Mutex<Vault>>, Watcher) {
    watch::open(dir, TimeZone::system(), |_| {}).unwrap()
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let (path, copy) = (entry.path(), to.join(entry.file_name()));
        if path.is_dir() {
            copy_dir(&path, &copy);
        } else {
            std::fs::copy(path, copy).unwrap();
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn answers_events_and_notes_match_the_reference() {
    let repository = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let root = tempfile::tempdir().unwrap();
    let [ours, theirs, web] = ["rust", "reference", "web"].map(|name| root.path().join(name));
    for dir in [&ours, &theirs] {
        copy_dir(&repository.join("demo-vault"), dir);
        std::fs::write(dir.join("Script.js"), "alert(1)").unwrap();
        std::fs::write(dir.join("Latin.md"), b"- Gr\xf6\xdfe >> x\n").unwrap();
    }
    std::fs::create_dir_all(web.join("assets")).unwrap();
    for (path, content) in [
        (
            "web/index.html",
            "<html data-base=\"/\"><i src=\"/i.svg\"><script>theme()</script>",
        ),
        ("web/assets/app-1.js", "app()"),
        ("web/pdf.worker.mjs", "work()"),
        ("secret.txt", "secret"),
    ] {
        std::fs::write(root.path().join(path), content).unwrap();
    }

    let (vault, _watcher) = open(&ours);
    let app = fermate_server::app(vault, Some(&web), None, None, None, || NOW);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(fermate_server::serve(listener, app));

    let node = Command::new("node")
        .args(["--import", "tsx", "crates/server/tests/reference.ts", &url])
        .args([&ours, &theirs, &web])
        .arg(NOW.to_string())
        .current_dir(repository)
        .output();
    let output = node.await.expect("node is installed");
    let errors = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "reference.ts failed: {errors}");
    let differences: Vec<Value> = serde_json::from_slice(&output.stdout).unwrap();
    assert!(differences.is_empty(), "{differences:#?}");
}

fn guarded(password: Option<&str>) -> (TempDir, Router) {
    guarded_at(password, || NOW)
}

fn guarded_at(password: Option<&str>, now: fn() -> i64) -> (TempDir, Router) {
    guarded_with(password, None, now)
}

fn guarded_with(
    password: Option<&str>,
    token: Option<&str>,
    now: fn() -> i64,
) -> (TempDir, Router) {
    let dir = tempfile::tempdir().unwrap();
    let vault = Vault::open(dir.path(), TimeZone::UTC).unwrap();
    let vault = Arc::new(Mutex::new(vault));
    let app = fermate_server::app(vault, None, password, token, None, now);
    (dir, app)
}

async fn status(app: &Router, path: &str, headers: &[(&str, &str)]) -> StatusCode {
    send(app, "GET", path, headers).await
}

async fn send(app: &Router, method: &str, path: &str, headers: &[(&str, &str)]) -> StatusCode {
    let mut request = Request::builder().method(method).uri(path);
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let response = app.clone().oneshot(request.body(Body::empty()).unwrap());
    response.await.unwrap().status()
}

const PING: &str = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;

/// What an agent sends.
async fn mcp(app: &Router, headers: &[(&str, &str)], message: &str) -> Response {
    let mut request = Request::post("/mcp")
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream");
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let request = request.body(Body::from(message.to_owned())).unwrap();
    app.clone().oneshot(request).await.unwrap()
}

fn tool(name: &str, arguments: Value) -> String {
    let params = json!({ "name": name, "arguments": arguments });
    let call = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": params });
    call.to_string()
}

#[tokio::test]
async fn everything_but_health_needs_the_password() {
    let (_dir, app) = guarded(Some("pä:ss"));
    let host = ("host", "fermate.example");
    let refused = Request::get("/").body(Body::empty()).unwrap();
    let refused = app.clone().oneshot(refused).await.unwrap();
    let realm = format!("Basic realm=\"{}\"", fermate_core::app_name());
    assert_eq!(refused.headers()["www-authenticate"], realm);
    // `gyrus:pä:ss`, `gyrus:pä:s` and `other:pä:ss`. Any name will do.
    let [right, short, other] = ["Z3lydXM6cMOkOnNz", "Z3lydXM6cMOkOnM=", "b3RoZXI6cMOkOnNz"]
        .map(|login| format!("Basic {login}"));
    assert_eq!(status(&app, "/api/health", &[host]).await, 200);
    for path in ["/api/files", "/api/events", "/", "/api/none"] {
        assert_eq!(status(&app, path, &[host]).await, 401, "{path}");
    }
    for (login, expected) in [(right, 200), (short, 401), (other, 200)] {
        let headers = [host, ("authorization", login.as_str())];
        assert_eq!(status(&app, "/api/files", &headers).await, expected);
    }
}

#[tokio::test]
async fn an_address_that_guesses_waits_for_a_minute() {
    static CLOCK: AtomicI64 = AtomicI64::new(NOW);
    let (_dir, app) = guarded_at(Some("pw"), || CLOCK.load(Ordering::Relaxed));
    // `gyrus:pw`
    let login = async |from: &str, login: &str| {
        let headers = [("x-forwarded-for", from), ("authorization", login)];
        status(&app, "/api/files", &headers).await
    };
    let right = "Basic Z3lydXM6cHc=";
    for _ in 0..20 {
        let headers = [("x-forwarded-for", "203.0.113.1")];
        assert_eq!(status(&app, "/api/files", &headers).await, 401);
    }
    for _ in 0..10 {
        assert_eq!(login("203.0.113.1", "Basic wrong").await, 401);
    }
    assert_eq!(login("203.0.113.1", right).await, 429);
    assert_eq!(login("203.0.113.2", right).await, 200);
    CLOCK.fetch_add(59_999, Ordering::Relaxed);
    assert_eq!(login("203.0.113.1", right).await, 429);
    CLOCK.fetch_add(1, Ordering::Relaxed);
    assert_eq!(login("203.0.113.1", right).await, 200);
}

/// Who comes straight from the internet can write any address into the header.
#[tokio::test]
async fn only_a_proxy_that_is_near_says_who_asks() {
    for (peer, expected) in [
        ("203.0.113.9:1", 429),
        ("10.18.0.2:1", 401),
        ("[::ffff:10.0.0.2]:1", 401),
        ("[2001:db8::1]:1", 429),
    ] {
        let (_dir, app) = guarded(Some("pw"));
        let mut last = StatusCode::OK;
        for n in 0..11 {
            let mut request = Request::get("/api/files")
                .header("x-forwarded-for", format!("198.51.100.{n}"))
                .header("authorization", "Basic wrong")
                .body(Body::empty())
                .unwrap();
            let peer: SocketAddr = peer.parse().unwrap();
            request.extensions_mut().insert(ConnectInfo(peer));
            last = app.clone().oneshot(request).await.unwrap().status();
        }
        assert_eq!(last, expected, "{peer}");
    }
}

#[tokio::test]
async fn an_ipv6_network_guesses_no_longer_than_an_address_and_nobody_locks_out_others() {
    let (_dir, app) = guarded(Some("pw"));
    let login = async |peer: &str, visitor: &str, login: &str| {
        let mut request = Request::get("/api/files")
            .header("x-forwarded-for", visitor)
            .header("authorization", login)
            .body(Body::empty())
            .unwrap();
        let peer: SocketAddr = peer.parse().unwrap();
        request.extensions_mut().insert(ConnectInfo(peer));
        app.clone().oneshot(request).await.unwrap().status()
    };
    // `gyrus:pw`
    let right = "Basic Z3lydXM6cHc=";
    let proxy = "172.18.0.2:1";
    assert_eq!(login("[2001:db8:5:fff::1]:1", "", right).await, 200);
    for n in 0..100 {
        login(proxy, &format!("198.51.100.{n}"), "Basic wrong").await;
        login(&format!("[2001:db8:5:{n:x}::1]:1"), "", "Basic wrong").await;
    }
    assert_eq!(login("[2001:db8:5:ffff::1]:1", "", right).await, 429);
    assert_eq!(login("[2001:db8:5:fff::1]:1", "", right).await, 200);
    assert_eq!(login("[2001:db8:6::1]:1", "", right).await, 200);
    assert_eq!(login(proxy, "203.0.113.7", right).await, 200);
}

#[tokio::test]
async fn large_bodies_and_too_many_pages_with_events_are_refused() {
    let (_dir, app) = guarded(None);
    let host = ("host", "localhost");
    let json = ("content-type", "application/json");
    let large = vec![b' '; 30_000_000];
    for (path, expected) in [
        ("/api/file", 413),
        ("/mcp", 413),
        ("/api/upload?name=a.pdf", 200),
    ] {
        let request = Request::post(path).header(host.0, host.1);
        let request = request
            .header(json.0, json.1)
            .body(Body::from(large.clone()));
        let got = app.clone().oneshot(request.unwrap()).await.unwrap();
        assert_eq!(got.status(), expected, "{path}");
    }
    let mut pages = Vec::new();
    for _ in 0..200 {
        let request = Request::get("/api/events").header(host.0, host.1);
        let page = app.clone().oneshot(request.body(Body::empty()).unwrap());
        pages.push(page.await.unwrap());
    }
    assert_eq!(status(&app, "/api/events", &[host]).await, 503);
    pages.pop();
    assert_eq!(status(&app, "/api/events", &[host]).await, 200);
}

/// Otherwise a website could reach the server through a name that leads to 127.0.0.1.
#[tokio::test]
async fn without_a_password_only_this_computer_is_a_host() {
    let (_dir, app) = guarded(None);
    for (host, expected) in [
        ("127.0.0.1:4747", 200),
        ("localhost", 200),
        ("[::1]:4747", 200),
        ("attacker.example:4747", 403),
        ("localhost.attacker.example", 403),
        ("127.0.0.1.attacker.example:4747", 403),
    ] {
        let got = status(&app, "/api/files", &[("host", host)]).await;
        assert_eq!(got, expected, "{host}");
    }
    assert_eq!(status(&app, "/api/files", &[]).await, 403);
}

/// A page of another website that is open in the same browser. The browser sends the password along.
#[tokio::test]
async fn another_website_cannot_change_the_vault() {
    for password in [None, Some("pw")] {
        let (dir, app) = guarded(password);
        let host = ("host", "localhost:4747");
        let login = ("authorization", "Basic Z3lydXM6cHc=");
        let writes = [
            ("POST", "/api/daily"),
            ("POST", "/api/undo"),
            ("POST", "/api/upload?name=a.pdf"),
            ("DELETE", "/api/file?path=a.md"),
        ];
        let origin = |origin| ("origin", origin);
        let site = |site| ("sec-fetch-site", site);
        for from in [
            vec![origin("https://attacker.example"), site("cross-site")],
            // Another program on this computer.
            vec![origin("http://localhost:3000"), site("same-site")],
            // Browsers only send the site to `https` and to this computer.
            vec![origin("https://attacker.example")],
            vec![origin("http://localhost:3000")],
            vec![origin("null")],
        ] {
            for (method, path) in writes {
                let headers = [&from[..], &[host, login]].concat();
                let got = send(&app, method, path, &headers).await;
                assert_eq!(got, 403, "{method} {path} {from:?} {password:?}");
            }
        }
        assert!(!dir.path().join("Daily").exists() && !dir.path().join("Attachments").exists());

        for from in [
            vec![],
            vec![origin("http://localhost:4747"), site("same-origin")],
            vec![origin("http://localhost:4747")],
            // The proxy in front of the server has the certificate.
            vec![origin("https://localhost:4747")],
        ] {
            let headers = [&from[..], &[host, login]].concat();
            let got = send(&app, "POST", "/api/daily", &headers).await;
            assert_eq!(got, 200, "{from:?} {password:?}");
        }
    }
}

#[tokio::test]
async fn reads_are_answered_while_a_write_waits_for_another_program() {
    for is_agent in [false, true] {
        let (dir, app) = guarded(None);
        let (started, is_writing) = mpsc::channel();
        let (end, is_over) = mpsc::channel::<()>();
        let mut other = Vault::open(dir.path(), TimeZone::UTC).unwrap();
        let other = std::thread::spawn(move || {
            let write = |_: &str| {
                started.send(()).unwrap();
                let _ = is_over.recv();
                Ok("theirs\n".to_owned())
            };
            other.edit("a.md", write).unwrap();
        });
        is_writing.recv().unwrap();
        let host = [("host", "localhost")];
        let write = tokio::spawn({
            let app = app.clone();
            async move {
                if is_agent {
                    let create = tool("create", json!({ "path": "b.md", "content": "" }));
                    mcp(&app, &host, &create).await.status()
                } else {
                    send(&app, "POST", "/api/daily", &host).await
                }
            }
        });
        sleep(Duration::from_millis(300)).await;
        let reads = async {
            let search = tool("search", json!({ "query": "a" }));
            let found = mcp(&app, &host, &search).await.status();
            [status(&app, "/api/files", &host).await, found]
        };
        let read = timeout(Duration::from_secs(5), reads).await;
        end.send(()).unwrap();
        other.join().unwrap();
        assert_eq!(read, Ok([StatusCode::OK; 2]), "{is_agent}");
        assert_eq!(write.await.unwrap(), StatusCode::OK);
    }
}

/// Like the app, an agent waits for a note that another program has just written.
#[tokio::test]
async fn an_agent_waits_for_a_note_that_was_just_written() {
    let (dir, app) = guarded(None);
    std::fs::write(dir.path().join("a.md"), "a\n").unwrap();
    let cards = json!({ "path": "a.md", "cards": [{ "front": "b", "back": "c" }] });
    let create = tool("create_cards", cards);
    let answer = mcp(&app, &[("host", "localhost")], &create).await;
    let answer = to_bytes(answer.into_body(), usize::MAX).await.unwrap();
    let answer: Value = serde_json::from_slice(&answer).unwrap();
    assert_eq!(answer["result"]["isError"], Value::Null, "{answer}");
    let note = std::fs::read_to_string(dir.path().join("a.md")).unwrap();
    assert!(note.starts_with("a\n- b >> c ^g-"), "{note}");
}

/// The token of agents opens nothing but `/mcp`.
#[tokio::test]
async fn agents_need_the_token_or_else_the_password() {
    // `gyrus:pw`
    let basic = "Basic Z3lydXM6cHc=";
    let logins = [
        None,
        Some(basic),
        Some("Bearer tok"),
        Some("bearer  tok"),
        Some("Bearer to"),
    ];
    let away = "fermate.example";
    for (password, token, host, expected) in [
        (Some("pw"), Some("tok"), away, [401, 401, 200, 200, 401]),
        (Some("pw"), None, away, [401, 200, 401, 401, 401]),
        (None, Some("tok"), "localhost", [401, 401, 200, 200, 401]),
        (None, Some("tok"), away, [401, 401, 403, 403, 401]),
        (None, None, "localhost", [200; 5]),
        (None, None, away, [403; 5]),
    ] {
        let (_dir, app) = guarded_with(password, token, || NOW);
        for (login, expected) in logins.into_iter().zip(expected) {
            let mut headers = vec![("host", host)];
            headers.extend(login.map(|login| ("authorization", login)));
            let got = mcp(&app, &headers, PING).await.status();
            assert_eq!(got, expected, "{password:?} {token:?} {host} {login:?}");
        }
    }
    let (_dir, app) = guarded_with(Some("pw"), Some("tok"), || NOW);
    let refused = mcp(&app, &[], PING).await;
    let realm = format!("Bearer realm=\"{}\"", fermate_core::app_name());
    assert_eq!(refused.headers()["www-authenticate"], realm);
    let agent = [("authorization", "Bearer tok")];
    assert_eq!(status(&app, "/api/files", &agent).await, 401);
    // An address has one limit for the password and the token.
    for _ in 0..10 {
        mcp(&app, &[("authorization", "Bearer wrong")], PING).await;
    }
    let right = [("authorization", basic)];
    assert_eq!(status(&app, "/api/files", &right).await, 429);
}

/// The last save of a page that closes.
#[tokio::test(flavor = "multi_thread")]
async fn a_request_is_done_although_its_connection_ends() {
    let (dir, app) = guarded(None);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(fermate_server::serve(listener, app));
    // It depends on the moment, so one request is not enough.
    for i in 0..100 {
        let body = format!(r#"{{"path":"{i}.md","content":"mine"}}"#);
        let length = body.len();
        let head = format!(
            "PUT /api/file HTTP/1.1\r\nhost: localhost\r\ncontent-type: application/json\r\ncontent-length: {length}\r\n\r\n",
        );
        let mut client = TcpStream::connect(address).await.unwrap();
        client.write_all(head.as_bytes()).await.unwrap();
        sleep(Duration::from_millis(1)).await;
        client.write_all(body.as_bytes()).await.unwrap();
    }
    let are_saved = async {
        while !(0..100).all(|i| dir.path().join(format!("{i}.md")).exists()) {
            sleep(Duration::from_millis(10)).await;
        }
    };
    let saved = timeout(Duration::from_secs(20), are_saved).await;
    saved.expect("all notes are saved");
}
