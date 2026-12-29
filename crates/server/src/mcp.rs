//! The tools for agents over HTTP, answered like by the MCP SDK in the TypeScript server. Each
//! request stands alone: there are no sessions, and nothing is ever sent on a stream.

use std::convert::Infallible;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderName, Method, StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use fermate_core::watch::{self, lock};
use futures_util::stream;
use serde_json::{Value, json};

use crate::{Api, Shared, finished};

const MAX_MESSAGE: usize = 4 << 20;
const MAX_BATCH: usize = 100;

pub async fn handle(State(api): Api, method: Method, headers: HeaderMap, body: Bytes) -> Response {
    match method {
        Method::POST => post(api, &headers, &body).await,
        Method::GET if !accepts(&headers, "text/event-stream") => refused(
            StatusCode::NOT_ACCEPTABLE,
            -32000,
            "Not Acceptable: Client must accept text/event-stream",
        ),
        Method::GET => unknown_version(&headers).unwrap_or_else(quiet_stream),
        Method::DELETE => {
            unknown_version(&headers).unwrap_or_else(|| StatusCode::OK.into_response())
        }
        _ => {
            let status = StatusCode::METHOD_NOT_ALLOWED;
            let refused = refused(status, -32000, "Method not allowed.");
            ([(header::ALLOW, "GET, POST, DELETE")], refused).into_response()
        }
    }
}

async fn post(api: Shared, headers: &HeaderMap, body: &[u8]) -> Response {
    if !accepts(headers, "application/json") || !accepts(headers, "text/event-stream") {
        let error =
            "Not Acceptable: Client must accept both application/json and text/event-stream";
        return refused(StatusCode::NOT_ACCEPTABLE, -32000, error);
    }
    if !is_json(headers) {
        let error = "Unsupported Media Type: Content-Type must be application/json";
        return refused(StatusCode::UNSUPPORTED_MEDIA_TYPE, -32000, error);
    }
    if body.len() > MAX_MESSAGE {
        let error = format!("Payload Too Large: Request body must not exceed {MAX_MESSAGE} bytes");
        return refused(StatusCode::PAYLOAD_TOO_LARGE, -32000, &error);
    }
    let Ok(message) = serde_json::from_str::<Value>(&String::from_utf8_lossy(body)) else {
        let error = "Parse error: Invalid JSON";
        return refused(StatusCode::BAD_REQUEST, -32700, error);
    };
    let messages = match message {
        Value::Array(messages) => messages,
        message => vec![message],
    };
    if messages.len() > MAX_BATCH {
        let error = format!("Invalid Request: Batch must not exceed {MAX_BATCH} messages");
        return refused(StatusCode::BAD_REQUEST, -32600, &error);
    }
    if !messages.iter().all(is_message) {
        let error = "Parse error: Invalid JSON-RPC message";
        return refused(StatusCode::BAD_REQUEST, -32700, error);
    }
    let is_start = |message: &Value| message["method"] == "initialize" && !message["id"].is_null();
    if messages.iter().any(is_start) {
        if messages.len() > 1 {
            let error = "Invalid Request: Only one initialization request is allowed";
            return refused(StatusCode::BAD_REQUEST, -32600, error);
        }
    } else if let Some(refused) = unknown_version(headers) {
        return refused;
    }
    let answers = finished(move || {
        let answers = messages.iter().filter_map(|message| answer(&api, message));
        Ok(answers.collect::<Vec<_>>())
    });
    let answers = match answers.await {
        Ok(answers) => answers,
        Err(failure) => return failure,
    };
    match answers.as_slice() {
        [] => StatusCode::ACCEPTED.into_response(),
        // Also the only one of a batch.
        [answer] => json_text(answer.clone()),
        answers => json_text(format!("[{}]", answers.join(","))),
    }
}

/// A tool that writes waits for other programs like the app, without the vault.
fn answer(api: &Shared, message: &Value) -> Option<String> {
    let now = (api.now)();
    if !fermate_mcp::is_write(message) {
        return fermate_mcp::answer(&mut lock(&api.vault), message, now);
    }
    let _turn = lock(&api.writes);
    let answer = watch::change(&api.vault, |vault| {
        fermate_mcp::attempt(vault, message, now)
    });
    answer.unwrap_or_else(|error| fermate_mcp::failure(message, &error))
}

/// What `JSONRPCMessageSchema` of the SDK takes: a request, a notification or an answer.
fn is_message(message: &Value) -> bool {
    let Some(fields) = message.as_object() else {
        return false;
    };
    let only = |names: &[&str]| fields.keys().all(|name| names.contains(&name.as_str()));
    let is_id = |id: &Value| id.is_string() || id.is_i64() || id.is_u64();
    let id = fields.get("id");
    let is_known = if let Some(method) = fields.get("method") {
        let params = fields.get("params");
        method.is_string()
            && id.is_none_or(is_id)
            && params.is_none_or(Value::is_object)
            && only(&["jsonrpc", "id", "method", "params"])
    } else if let Some(result) = fields.get("result") {
        id.is_some_and(is_id) && result.is_object() && only(&["jsonrpc", "id", "result"])
    } else {
        let error = &message["error"];
        error["code"].is_i64()
            && error["message"].is_string()
            && id.is_none_or(is_id)
            && only(&["jsonrpc", "id", "error"])
    };
    is_known && message["jsonrpc"] == "2.0"
}

fn accepts(headers: &HeaderMap, kind: &str) -> bool {
    let mut values = headers.get_all(header::ACCEPT).iter();
    values.any(|value| value.to_str().is_ok_and(|value| value.contains(kind)))
}

fn is_json(headers: &HeaderMap) -> bool {
    let value = headers.get(header::CONTENT_TYPE);
    let value = value.and_then(|value| value.to_str().ok()?.split(';').next());
    value.is_some_and(|kind| kind.trim().eq_ignore_ascii_case("application/json"))
}

fn unknown_version(headers: &HeaderMap) -> Option<Response> {
    let version = headers.get("mcp-protocol-version")?;
    if fermate_mcp::VERSIONS.iter().any(|known| version == *known) {
        return None;
    }
    let error = format!(
        "Bad Request: Unsupported protocol version: {} (supported versions: {})",
        String::from_utf8_lossy(version.as_bytes()),
        fermate_mcp::VERSIONS.join(", "),
    );
    Some(refused(StatusCode::BAD_REQUEST, -32000, &error))
}

fn refused(status: StatusCode, code: i32, message: &str) -> Response {
    let error = json!({ "code": code, "message": message });
    let answer = json!({ "jsonrpc": "2.0", "error": error, "id": null });
    (status, axum::Json(answer)).into_response()
}

fn json_text(text: String) -> Response {
    ([(header::CONTENT_TYPE, "application/json")], text).into_response()
}

/// For clients that wait for messages of the server, of which there are none.
fn quiet_stream() -> Response {
    let keep_alive = KeepAlive::new()
        .interval(Duration::from_secs(15))
        .text("keepalive");
    let events = Sse::new(stream::pending::<Result<Event, Infallible>>());
    let headers = [
        (header::CACHE_CONTROL, "no-cache, no-transform"),
        (HeaderName::from_static("x-accel-buffering"), "no"),
    ];
    (headers, events.keep_alive(keep_alive)).into_response()
}
