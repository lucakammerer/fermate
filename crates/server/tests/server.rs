use std::net::SocketAddr;
use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use fermate_core::vault::Vault;
use fermate_core::watch::{self, Watcher};
use fermate_server::Web;
use jiff::tz::TimeZone;
use tempfile::TempDir;
use tokio::net::TcpListener;
use tokio::process::Command;
use tokio::time::timeout;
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
    match_the_reference(None).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_app_below_a_website_matches_the_reference() {
    match_the_reference(Some("pw")).await;
}

/// With a password the app is below the website.
async fn match_the_reference(password: Option<&str>) {
    let repository = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let root = tempfile::tempdir().unwrap();
    let [ours, theirs, web] = ["rust", "reference", "web"].map(|name| root.path().join(name));
    for dir in [&ours, &theirs] {
        copy_dir(&repository.join("demo-vault"), dir);
        std::fs::write(dir.join("Latin.md"), b"- Gr\xf6\xdfe >> x\n").unwrap();
    }
    for dir in ["assets", "site/assets"] {
        std::fs::create_dir_all(web.join(dir)).unwrap();
    }
    for (path, content) in [
        ("web/index.html", "<html data-base=\"/\"><i src=\"/i.svg\">"),
        ("web/site/index.html", "website"),
        ("web/site/robots.txt", "robots"),
        ("web/site/assets/site-1.css", "p {}"),
        ("web/assets/app-1.js", "app()"),
        ("web/pdf.worker.mjs", "work()"),
        ("secret.txt", "secret"),
    ] {
        std::fs::write(root.path().join(path), content).unwrap();
    }

    let (vault, _watcher) = open(&ours);
    let site = password.is_some();
    let app = fermate_server::app(vault, Some(Web { dir: &web, site }), password, None, || NOW);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let app = app.into_make_service_with_connect_info::<SocketAddr>();
    tokio::spawn(async { axum::serve(listener, app).await });

    let node = Command::new("node")
        .args(["--import", "tsx", "crates/server/tests/reference.ts", &url])
        .args([&ours, &theirs, &web])
        .arg(NOW.to_string())
        .args(site.then_some("site"))
        .current_dir(repository)
        .output();
    let output = node.await.expect("node is installed");
    let errors = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "reference.ts failed: {errors}");
    let differences: Vec<serde_json::Value> = serde_json::from_slice(&output.stdout).unwrap();
    assert!(differences.is_empty(), "{differences:#?}");
}

fn guarded(password: Option<&str>) -> (TempDir, Router) {
    guarded_at(password, false, || NOW)
}

fn guarded_at(password: Option<&str>, site: bool, now: fn() -> i64) -> (TempDir, Router) {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("web/site")).unwrap();
    std::fs::write(dir.path().join("web/site/index.html"), "website").unwrap();
    let web = dir.path().join("web");
    let web = site.then_some(Web { dir: &web, site });
    let vault = Vault::open(dir.path(), TimeZone::UTC).unwrap();
    let vault = Arc::new(Mutex::new(vault));
    let app = fermate_server::app(vault, web, password, None, now);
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
async fn below_the_website_everything_needs_the_password() {
    let (dir, app) = guarded_at(Some("pw"), true, || NOW);
    std::fs::write(dir.path().join("Secret.md"), "secret").unwrap();
    let source = include_str!("../src/lib.rs").split('"');
    let routes: Vec<_> = source.filter(|text| text.starts_with("/api/")).collect();
    assert!(routes.len() > 30 && routes.contains(&"/api/raw"));
    let routes = routes.into_iter().filter(|path| *path != "/api/health");
    let routes = routes.flat_map(|path| [format!("/app{path}"), path.to_owned()]);
    let others = ["/app", "/app/", "/app/note/a.md", "/app/api/health", "/mcp"].map(String::from);
    for path in routes.chain(others) {
        for method in ["GET", "POST", "PUT", "PATCH", "DELETE"] {
            let request = Request::builder().method(method);
            let request = request.uri(format!("{path}?path=Secret.md&target=Secret&name=a"));
            let body = Body::from(r#"{"path":"Secret.md","content":"lost","markdown":"lost"}"#);
            let request = request.header("content-type", "application/json");
            let response = app.clone().oneshot(request.body(body).unwrap()).await;
            let got = response.unwrap().status();
            let expected = if path.starts_with("/app") { 401 } else { 404 };
            assert_eq!(got, expected, "{method} {path}");
        }
    }
    let secret = std::fs::read_to_string(dir.path().join("Secret.md")).unwrap();
    assert_eq!(secret, "secret");
}

#[tokio::test]
async fn an_address_that_guesses_waits_for_a_minute() {
    static CLOCK: AtomicI64 = AtomicI64::new(NOW);
    let (_dir, app) = guarded_at(Some("pw"), false, || CLOCK.load(Ordering::Relaxed));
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
    for (password, site) in [(None, false), (Some("pw"), false), (Some("pw"), true)] {
        let (dir, app) = guarded_at(password, site, || NOW);
        let base = if site { "/app" } else { "" };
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
                let got = send(&app, method, &format!("{base}{path}"), &headers).await;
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
            let got = send(&app, "POST", &format!("{base}/api/daily"), &headers).await;
            assert_eq!(got, 200, "{base} {from:?} {password:?}");
        }
    }
}

/// Otherwise the vault would be on `/`, where the website should be.
#[tokio::test]
async fn the_website_needs_its_folder_at_the_start() {
    let dir = tempfile::tempdir().unwrap();
    let server = Command::new(env!("CARGO_BIN_EXE_fermate-server"))
        .env("FERMATE_VAULT", dir.path())
        .env("FERMATE_SITE", "1")
        .env("PORT", "0")
        .env_remove("FERMATE_WEB_DIR")
        .kill_on_drop(true)
        .output();
    let output = timeout(Duration::from_secs(20), server).await;
    let output = output.expect("it serves without the website").unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&output.stderr).contains("FERMATE_WEB_DIR"));
}
