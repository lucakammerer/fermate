//! The API of a vault for the web app, and the app itself.

mod access;
pub mod ai;
mod mcp;

use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{ConnectInfo, DefaultBodyLimit, Query, Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::{Next, from_fn};
use axum::response::sse::{self, KeepAlive, Sse};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::{Json, Router};
use base64::{Engine, engine::general_purpose::STANDARD};
use fermate_core::fsrs::{Rating, State as Learned};
use fermate_core::markdown::basename;
use fermate_core::new_cards::{self, NewCard};
use fermate_core::notes::{self, Highlight};
use fermate_core::vault::{Base, Error, Event, FileInfo, FileKind, SaveId, Shown, Vault};
use fermate_core::watch::{self, lock};
use futures_util::{Stream, stream};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::{Service, service_fn};
use hyper_util::rt::TokioIo;
use hyper_util::service::TowerToHyperService;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio::task::spawn_blocking;
use tokio::time::sleep;
use tower_http::csrf::CsrfLayer;
use tower_http::services::ServeDir;

use crate::access::Guard;
use crate::ai::Ai;

/// A note of a whole book has 5 MB.
const MAX_REQUEST: usize = 20_000_000;
const MAX_UPLOAD: usize = 100_000_000;
/// Pages that are open at once. Each one gets every event, and one that is refused asks again
/// later.
const MAX_PAGES: usize = 200;
/// Nobody keeps an answer for so long. Then a clock was set in between.
const TOO_LATE: f64 = 365.0 * 86_400_000.0;

type Clients = Arc<Mutex<Vec<mpsc::UnboundedSender<Event>>>>;

/// Serves the vault, and the built web app in `web`. Everything but `/api/health` needs the
/// password, or on `/mcp` the token if there is one. Without a password only requests to this
/// computer by its own name are answered. Other websites can change nothing. Without `ai` there are
/// no card suggestions. `now` is the clock, in milliseconds since 1970.
pub fn app(
    vault: Arc<Mutex<Vault>>,
    web: Option<&Path>,
    password: Option<&str>,
    token: Option<&str>,
    ai: Option<Ai>,
    now: fn() -> i64,
) -> Router {
    let clients = Clients::default();
    let listeners = Arc::clone(&clients);
    lock(&vault).on_event(move |event| {
        lock(&listeners).retain(|client| client.send(event.clone()).is_ok());
    });
    let events = get(async move || match events(&clients) {
        Some(events) => {
            let events = Sse::new(events).keep_alive(KeepAlive::default());
            events.into_response()
        }
        None => failed(StatusCode::SERVICE_UNAVAILABLE, "Too many open pages"),
    });
    let shared = Shared {
        vault,
        writes: Arc::default(),
        ai,
        now,
    };
    let mut app = api().with_state(shared).route("/api/events", events);
    if let Some(web) = web {
        app = app.merge(files(web));
    }
    let guard = Guard::new(password, token, now);
    app.layer(from_fn(move |request, next| {
        guard.clone().check(request, next)
    }))
    .route("/api/health", get(async || Json(json!({ "ok": true }))))
    .layer(
        CsrfLayer::new().with_rejection_response(|_| {
            (StatusCode::FORBIDDEN, "Forbidden origin").into_response()
        }),
    )
    .layer(from_fn(access::protect))
    .layer(DefaultBodyLimit::max(MAX_REQUEST))
}

/// Unlike with `axum::serve`, a request is also done if its connection ends before the answer, as
/// for the last save of a page that closes.
pub async fn serve(listener: TcpListener, app: Router) {
    loop {
        let (connection, address) = match listener.accept().await {
            Ok(accepted) => accepted,
            // For example with too many open files.
            Err(error) => {
                eprintln!("{error}");
                sleep(Duration::from_secs(1)).await;
                continue;
            }
        };
        let app = TowerToHyperService::new(app.clone());
        let answer = service_fn(move |mut request: hyper::Request<Incoming>| {
            request.extensions_mut().insert(ConnectInfo(address));
            app.call(request)
        });
        let done = http1::Builder::new()
            .half_close(true)
            .serve_connection(TokioIo::new(connection), answer);
        tokio::spawn(done);
    }
}

/// The files of the app. Every other address is a page of it.
fn files(web: &Path) -> Router {
    let index = web.join("index.html");
    let page = get(async move || match fs::read_to_string(index) {
        Ok(page) => {
            let policy = [(header::CONTENT_SECURITY_POLICY, own_scripts(&page))];
            (policy, Html(page)).into_response()
        }
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    });
    let files = ServeDir::new(web)
        .append_index_html_on_directories(false)
        .fallback(page.clone());
    Router::new()
        .route("/index.html", page)
        .fallback_service(files)
        .layer(from_fn(cache))
}

/// Only the scripts of the app run in its page, and none that a note brings with it. pdf.js reads
/// some pictures with WebAssembly. Vault files are at the same origin, so none of them may have the
/// type of a script.
fn own_scripts(page: &str) -> String {
    let inline = page.split("<script>").skip(1);
    let inline = inline.filter_map(|rest| Some(rest.split_once("</script>")?.0));
    let hashes: String = inline
        .map(|code| format!(" 'sha256-{}'", STANDARD.encode(Sha256::digest(code))))
        .collect();
    format!(
        "script-src 'self' 'wasm-unsafe-eval'{hashes}; object-src 'none'; base-uri 'none'; form-action 'none'"
    )
}

/// The names of the files in `assets` change with their content.
async fn cache(request: Request, next: Next) -> Response {
    let is_asset = request.uri().path().starts_with("/assets/");
    let mut response = next.run(request).await;
    // In place of a file that is gone there is the page of the app.
    let is_page = response
        .headers()
        .get(header::CONTENT_TYPE)
        .is_some_and(|mime| mime.as_bytes().starts_with(b"text/html"));
    let value = if is_asset && !is_page && response.status().is_success() {
        "public, max-age=31536000, immutable"
    } else {
        "private, no-cache"
    };
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(value));
    response
}

/// None if too many pages are open.
fn events(
    clients: &Clients,
) -> Option<impl Stream<Item = Result<sse::Event, axum::Error>> + use<>> {
    let (client, events) = mpsc::unbounded_channel();
    let mut clients = lock(clients);
    clients.retain(|client| !client.is_closed());
    if clients.len() >= MAX_PAGES {
        return None;
    }
    clients.push(client);
    Some(stream::unfold(events, async |mut events| {
        let event = events.recv().await?;
        Some((sse::Event::default().json_data(event), events))
    }))
}

#[derive(Clone)]
struct Shared {
    vault: Arc<Mutex<Vault>>,
    /// Held by the request that writes or waits for another program to do so.
    writes: Arc<Mutex<()>>,
    ai: Option<Ai>,
    now: fn() -> i64,
}

impl Shared {
    /// Answers with what `ask` returns. It may take long, so it does not hold up other requests
    /// that need no vault.
    async fn json<T: Serialize>(
        self,
        ask: impl FnOnce(&mut Vault) -> Result<T, Error> + Send + 'static,
    ) -> Response {
        self.respond(|vault| Ok(Json(ask(vault)?).into_response()))
            .await
    }

    /// Like `json`, for everything that writes. Others are answered while it waits for another
    /// program.
    async fn change<T: Serialize>(
        self,
        run: impl FnMut(&mut Vault) -> Result<T, Error> + Send + 'static,
    ) -> Response {
        let answer = finished(move || {
            let _turn = lock(&self.writes);
            Ok(Json(watch::change(&self.vault, run)?).into_response())
        });
        answer.await.unwrap_or_else(|failure| failure)
    }

    async fn respond(
        self,
        ask: impl FnOnce(&mut Vault) -> Result<Response, Error> + Send + 'static,
    ) -> Response {
        self.ask(ask).await.unwrap_or_else(|failure| failure)
    }

    async fn ask<T: Send + 'static>(
        self,
        ask: impl FnOnce(&mut Vault) -> Result<T, Error> + Send + 'static,
    ) -> Result<T, Response> {
        finished(move || ask(&mut lock(&self.vault))).await
    }
}

async fn finished<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, Error> + Send + 'static,
) -> Result<T, Response> {
    let answer = spawn_blocking(move || work().map_err(failure));
    // The words of the panic are in the log.
    let panicked = failed(StatusCode::INTERNAL_SERVER_ERROR, "The server has a bug");
    answer.await.unwrap_or(Err(panicked))
}

fn failed(status: StatusCode, error: &str) -> Response {
    (status, Json(json!({ "error": error }))).into_response()
}

fn failure(error: Error) -> Response {
    let status = match &error {
        Error::Conflict {
            path,
            current,
            hash,
            arrived,
        } => {
            let conflict = json!({ "error": "conflict", "path": path, "current": current, "hash": hash, "arrived": arrived });
            return (StatusCode::CONFLICT, Json(conflict)).into_response();
        }
        Error::Graded(_) => return failed(StatusCode::CONFLICT, "graded"),
        Error::NotFound(_) => StatusCode::NOT_FOUND,
        Error::Encoding(_) => StatusCode::UNPROCESSABLE_ENTITY,
        Error::InvalidPath(_) | Error::NoCard(_) => StatusCode::BAD_REQUEST,
        Error::File(..) | Error::Index(_) | Error::Unsettled(..) | Error::Watch(_) => {
            eprintln!("{error}");
            StatusCode::INTERNAL_SERVER_ERROR
        }
    };
    failed(status, &error.to_string())
}

#[derive(Deserialize)]
struct OfPath {
    path: String,
}

#[derive(Deserialize)]
struct Among {
    course: Option<String>,
    path: Option<String>,
    limit: Option<usize>,
}

#[derive(Deserialize)]
struct Words {
    /// The web app leaves out what is empty.
    #[serde(default)]
    q: String,
    limit: Option<u32>,
}

/// Where a link in the note `from` leads.
#[derive(Deserialize)]
struct Link {
    target: String,
    from: Option<String>,
    #[serde(default)]
    markdown: String,
}

#[derive(Deserialize)]
struct OfTag {
    tag: String,
}

#[derive(Deserialize)]
struct Upload {
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Save {
    path: String,
    content: String,
    /// Null if the note should not exist yet, missing if it does not matter.
    #[serde(default, deserialize_with = "present")]
    base_hash: Option<Option<String>>,
    save: Option<SaveId>,
}

fn present<'de, D: Deserializer<'de>>(value: D) -> Result<Option<Option<String>>, D::Error> {
    Option::deserialize(value).map(Some)
}

#[derive(Deserialize)]
struct Create {
    path: String,
    #[serde(default)]
    content: String,
}

#[derive(Deserialize)]
struct Append {
    path: String,
    markdown: String,
}

#[derive(Deserialize)]
struct Move {
    from: String,
    to: String,
}

#[derive(Deserialize)]
struct Line {
    path: String,
    line: usize,
}

#[derive(Deserialize)]
struct Mention {
    path: String,
    line: usize,
    target: String,
}

#[derive(Deserialize)]
struct Grade {
    key: String,
    rating: u8,
    /// Below zero if the clock was set back while the card was shown.
    ms: Option<i64>,
    id: Option<String>,
    reps: Option<u32>,
    /// How long ago the answer was given.
    ago: Option<Value>,
}

#[derive(Deserialize)]
struct Undo {
    id: Option<String>,
}

#[derive(Deserialize)]
struct Properties {
    path: String,
    #[serde(flatten)]
    patch: Map<String, Value>,
}

#[derive(Deserialize)]
struct NewCards {
    path: String,
    cards: Vec<NewCard>,
}

type Api = State<Shared>;

fn api() -> Router<Shared> {
    Router::new()
        .route(
            "/api/files",
            get(|State(api): Api| api.json(|vault| vault.files())),
        )
        .route("/api/file", get(read).put(save).post(create).delete(trash))
        .route("/api/raw", get(raw))
        .route("/api/embed", get(embed))
        .route("/api/search", get(search))
        .route("/api/backlinks", get(backlinks))
        .route("/api/resolve", get(resolve))
        .route(
            "/api/tags",
            get(|State(api): Api| api.json(|vault| vault.tags())),
        )
        .route("/api/cards", get(cards).post(add_cards))
        .route("/api/due", get(due))
        .route("/api/append", post(append))
        .route("/api/rename", post(rename))
        .route("/api/rename-folder", post(rename_folder))
        .route(
            "/api/aliases",
            get(|State(api): Api| api.json(|vault| vault.aliases())),
        )
        .route("/api/blockref", post(blockref))
        .route("/api/preview", get(preview))
        .route("/api/tag", get(tagged))
        .route("/api/unlinked", get(unlinked))
        .route("/api/link-mention", post(link_mention))
        .route("/api/daily", post(daily))
        .route("/api/templates", get(templates))
        .route(
            "/api/upload",
            post(upload).layer(DefaultBodyLimit::max(MAX_UPLOAD)),
        )
        .route("/api/grade", post(grade))
        .route("/api/undo", post(undo))
        .route("/api/stats", get(stats))
        .route("/api/courses", get(courses).patch(update_course))
        .route("/api/plan", get(plan))
        .route("/api/highlight", post(highlight))
        .route("/api/ai", get(ai_available))
        .route("/api/ai/cards", post(suggest_cards))
        .route("/mcp", any(mcp::handle))
}

async fn read(State(api): Api, Query(of): Query<OfPath>) -> Response {
    api.json(move |vault| vault.read(&of.path)).await
}

async fn save(State(api): Api, Json(note): Json<Save>) -> Response {
    let write = move |vault: &mut Vault| {
        let base = match &note.base_hash {
            None => Base::Any,
            Some(None) => Base::New,
            Some(Some(hash)) => Base::Hash(hash),
        };
        vault.save(&note.path, &note.content, base, note.save.as_ref())
    };
    api.change(write).await
}

async fn create(State(api): Api, Json(note): Json<Create>) -> Response {
    api.change(move |vault| vault.create(&note.path, &note.content))
        .await
}

async fn trash(State(api): Api, Query(of): Query<OfPath>) -> Response {
    let trash = move |vault: &mut Vault| Ok(json!({ "path": vault.trash(&of.path)? }));
    api.change(trash).await
}

async fn raw(State(api): Api, Query(of): Query<OfPath>) -> Response {
    api.respond(move |vault| file(vault, &of.path)).await
}

async fn embed(State(api): Api, Query(link): Query<Link>) -> Response {
    let embed = move |vault: &mut Vault| match vault.resolve(&link.target, None)? {
        Some(path) => file(vault, &path),
        None => Err(Error::NotFound(link.target)),
    };
    api.respond(embed).await
}

fn file(vault: &Vault, path: &str) -> Result<Response, Error> {
    let content = vault.read_raw(path)?;
    let headers = [
        (header::CONTENT_TYPE, &*content_type(Path::new(path))),
        // Or an SVG or HTML file could run scripts that use the API.
        (header::CONTENT_SECURITY_POLICY, "sandbox"),
        (header::CACHE_CONTROL, "private, no-cache"),
    ];
    Ok((headers, content).into_response())
}

fn content_type(path: &Path) -> String {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    match mime.type_() {
        _ if mime.subtype() == mime_guess::mime::JAVASCRIPT => "application/octet-stream".into(),
        mime_guess::mime::TEXT => format!("{mime}; charset=utf-8"),
        _ => mime.to_string(),
    }
}

async fn search(State(api): Api, Query(words): Query<Words>) -> Response {
    let limit = words.limit.unwrap_or(30);
    api.json(move |vault| vault.search(&words.q, limit)).await
}

async fn backlinks(State(api): Api, Query(of): Query<OfPath>) -> Response {
    api.json(move |vault| vault.backlinks(&of.path)).await
}

async fn resolve(State(api): Api, Query(link): Query<Link>) -> Response {
    let resolve = move |vault: &mut Vault| {
        let is_markdown = link.markdown == "true";
        let lead = vault.lead(&link.target, is_markdown, link.from.as_deref())?;
        let (path, anchor) = lead.unzip();
        Ok(json!({ "path": path, "anchor": anchor.unwrap_or_default() }))
    };
    api.json(resolve).await
}

async fn cards(State(api): Api, Query(of): Query<Among>) -> Response {
    let now = (api.now)();
    let cards = move |vault: &mut Vault| {
        let is_meant = |path: &str| of.path.as_deref().is_none_or(|of| of == path);
        let cards = vault.cards()?.iter().filter(|row| is_meant(&row.card.path));
        Ok(cards.map(|row| vault.to_due(row, now)).collect::<Vec<_>>())
    };
    api.json(cards).await
}

async fn add_cards(State(api): Api, Json(new): Json<NewCards>) -> Response {
    let add = move |vault: &mut Vault| {
        new_cards::add_cards(vault, &new.path, &new.cards, "")?;
        Ok(json!({ "ok": true }))
    };
    api.change(add).await
}

async fn due(State(api): Api, Query(of): Query<Among>) -> Response {
    let now = (api.now)();
    let limit = of.limit.unwrap_or(usize::MAX);
    let due =
        move |vault: &mut Vault| vault.due(now, of.course.as_deref(), of.path.as_deref(), limit);
    api.json(due).await
}

async fn append(State(api): Api, Json(new): Json<Append>) -> Response {
    api.change(move |vault| vault.append(&new.path, &new.markdown))
        .await
}

async fn rename(State(api): Api, Json(file): Json<Move>) -> Response {
    api.change(move |vault| vault.rename(&file.from, &file.to))
        .await
}

async fn rename_folder(State(api): Api, Json(folder): Json<Move>) -> Response {
    let rename = move |vault: &mut Vault| {
        Ok(json!({ "moved": vault.rename_folder(&folder.from, &folder.to)? }))
    };
    api.change(rename).await
}

async fn blockref(State(api): Api, Json(at): Json<Line>) -> Response {
    let id =
        move |vault: &mut Vault| Ok(json!({ "id": vault.ensure_block_at(&at.path, at.line)? }));
    api.change(id).await
}

async fn preview(State(api): Api, Query(link): Query<Link>) -> Response {
    api.json(move |vault| notes::preview(vault, &link.target, link.from.as_deref()))
        .await
}

async fn tagged(State(api): Api, Query(of): Query<OfTag>) -> Response {
    api.json(move |vault| notes::tagged(vault, &of.tag)).await
}

async fn unlinked(State(api): Api, Query(of): Query<OfPath>) -> Response {
    api.json(move |vault| notes::unlinked(vault, &of.path))
        .await
}

async fn link_mention(State(api): Api, Json(at): Json<Mention>) -> Response {
    let link = move |vault: &mut Vault| {
        notes::link_mention(vault, &at.path, at.line, &at.target)?;
        Ok(json!({ "ok": true }))
    };
    api.change(link).await
}

async fn daily(State(api): Api) -> Response {
    let now = (api.now)();
    let open = move |vault: &mut Vault| Ok(json!({ "path": notes::daily_note(vault, now)? }));
    api.change(open).await
}

async fn templates(State(api): Api) -> Response {
    let templates = |vault: &mut Vault| {
        let files = vault.files()?.into_iter().filter(|file| {
            let folder = file.path.split_once('/').map(|(folder, _)| folder);
            let is_template = folder.is_some_and(|name| name.eq_ignore_ascii_case("templates"));
            is_template && file.kind == FileKind::Note
        });
        let template = |file: FileInfo| json!({ "path": file.path, "title": basename(&file.path) });
        Ok(files.map(template).collect::<Vec<_>>())
    };
    api.json(templates).await
}

async fn upload(State(api): Api, Query(of): Query<Upload>, content: Bytes) -> Response {
    let save = move |vault: &mut Vault| {
        Ok(json!({ "path": notes::save_attachment(vault, &of.name, &content)? }))
    };
    api.change(save).await
}

async fn grade(State(api): Api, Json(review): Json<Grade>) -> Response {
    let rating = Rating::ALL
        .into_iter()
        .find(|rating| *rating as u8 == review.rating);
    let Some(rating) = rating else {
        return failed(StatusCode::BAD_REQUEST, "rating must be 1-4");
    };
    let ago = match &review.ago {
        None => 0.0,
        Some(Value::Number(ago)) => ago.as_f64().unwrap_or_default(),
        Some(_) => return failed(StatusCode::BAD_REQUEST, "ago must be a number"),
    };
    let late = (0.0..TOO_LATE).contains(&ago);
    let now = (api.now)().saturating_sub(if late { ago as i64 } else { 0 });
    let ms = review.ms.and_then(|ms| u64::try_from(ms).ok());
    let grade = move |vault: &mut Vault| {
        let shown = Shown {
            id: review.id.as_deref(),
            reps: review.reps,
        };
        vault.grade_shown(&review.key, rating, now, ms, "web", shown)
    };
    api.change(grade).await
}

async fn undo(State(api): Api, review: Option<Json<Undo>>) -> Response {
    let now = (api.now)();
    let undo = move |vault: &mut Vault| {
        let key = match review.as_ref().and_then(|review| review.id.as_deref()) {
            Some(id) => vault.undo_review(id, now)?,
            None => vault.undo(now)?,
        };
        let card = key.map(|key| vault.card(&key)).transpose()?.flatten();
        Ok(json!({ "card": card.map(|row| vault.to_due(row, now)) }))
    };
    api.change(undo).await
}

async fn stats(State(api): Api, Query(of): Query<Among>) -> Response {
    let now = (api.now)();
    let stats = move |vault: &mut Vault| {
        let course = of.course.as_deref();
        let queue = vault.due(now, course, None, usize::MAX)?;
        let mut stats = json!(vault.stats(course, now)?);
        stats["queue"] = json!(queue.len());
        let new = queue.iter().filter(|card| card.state == Learned::New);
        stats["newToday"] = json!(new.count());
        for own in stats["courses"].as_array_mut().into_iter().flatten() {
            let mine = queue
                .iter()
                .filter(|card| card.row.course.as_deref() == own["id"].as_str());
            let mine = mine.count();
            own["queue"] = json!(mine);
        }
        Ok(stats)
    };
    api.json(stats).await
}

async fn courses(State(api): Api) -> Response {
    api.json(|vault| Ok(vault.courses.clone())).await
}

async fn update_course(State(api): Api, Json(course): Json<Properties>) -> Response {
    let update = move |vault: &mut Vault| {
        let patch = course.patch.iter();
        let patch: Vec<_> = patch
            .map(|(name, value)| (name.as_str(), value.clone()))
            .collect();
        vault.update_frontmatter(&course.path, &patch)
    };
    api.change(update).await
}

async fn plan(State(api): Api) -> Response {
    let now = (api.now)();
    api.json(move |vault| Ok(json!(vault.plan(now)?))).await
}

async fn highlight(State(api): Api, Json(new): Json<Highlight>) -> Response {
    api.change(move |vault| notes::add_highlight(vault, &new))
        .await
}

async fn ai_available(State(api): Api) -> Response {
    Json(json!({ "available": api.ai.is_some() })).into_response()
}

async fn suggest_cards(State(api): Api, Json(of): Json<OfPath>) -> Response {
    let Some(ai) = api.ai.clone() else {
        let error = "Set ANTHROPIC_API_KEY to enable card generation";
        return failed(StatusCode::BAD_REQUEST, error);
    };
    let note = match api.ask(move |vault| vault.read(&of.path)).await {
        Ok(note) => note,
        Err(failure) => return failure,
    };
    match ai.cards(&note.content, 12.0).await {
        Ok(cards) => Json(cards).into_response(),
        Err(error) => {
            eprintln!("{error}");
            failed(StatusCode::INTERNAL_SERVER_ERROR, &error)
        }
    }
}
