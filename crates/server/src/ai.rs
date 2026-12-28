//! Card suggestions for a note from the Anthropic API.

use std::env;
use std::time::Duration;

use fermate_core::edit::new_block_id;
use fermate_core::new_cards::{NewCard, card_markdown};
use reqwest::header::{CONTENT_TYPE, HeaderMap, HeaderValue};
use reqwest::{Client, Error, Response, StatusCode, redirect};
use serde::Deserialize;
use serde_json::Value;

const SYSTEM: &str = "You write spaced repetition flashcards from study notes.
Card types: basic (question and answer), reverse (vocabulary or terms that should be tested both ways), concept (a term and its definition), cloze (a single sentence with the key words wrapped in {{double braces}}; leave back empty) and multiline (a question whose answer is a short list; put one item per line in back).
Write in the language of the notes. Keep answers short and atomic, one fact per card, and test understanding rather than wording. Keep LaTeX math in $...$. Skip anything already phrased as a card (lines containing >>, <<, <>, :: or {{).";

/// The schema of `Cards`. The model writes the values in this order, the front before the back, and
/// `json!` would sort them.
const FORMAT: &str = concat!(
    r#"{"type":"json_schema","schema":{"type":"object","properties":{"cards":{"type":"array","items":"#,
    r#"{"type":"object","properties":{"#,
    r#""type":{"type":"string","description":"{enum: [\"basic\",\"reverse\",\"concept\",\"cloze\",\"multiline\"]}"},"#,
    r#""front":{"type":"string"},"back":{"type":"string"}},"#,
    r#""additionalProperties":false,"required":["type","front","back"]}}},"#,
    r#""additionalProperties":false,"required":["cards"],"#,
    r#""description":"{$schema: \"https://json-schema.org/draft/2020-12/schema\"}"}}"#,
);

const RETRIES: u32 = 2;

#[derive(Deserialize)]
struct Cards {
    cards: Vec<NewCard>,
}

#[derive(Deserialize)]
struct Message {
    stop_reason: Option<String>,
    content: Vec<Block>,
}

#[derive(Deserialize)]
struct Block {
    /// Only blocks of the type `text` have one.
    text: Option<String>,
}

#[derive(Clone)]
pub struct Ai {
    client: Client,
    url: String,
    key: Option<String>,
    token: Option<String>,
}

impl Ai {
    /// None without a key. The variables are those of the Anthropic SDKs.
    pub fn from_env() -> Result<Option<Self>, Error> {
        let var = |name| {
            let value = env::var(name).ok()?.trim().to_owned();
            (!value.is_empty()).then_some(value)
        };
        let (key, token) = (var("ANTHROPIC_API_KEY"), var("ANTHROPIC_AUTH_TOKEN"));
        if key.is_none() && token.is_none() {
            return Ok(None);
        }
        let base = var("ANTHROPIC_BASE_URL").unwrap_or("https://api.anthropic.com".into());
        let client = Client::builder()
            .user_agent(concat!("fermate/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_mins(10))
            // The key would go with the request to any other server.
            .redirect(redirect::Policy::none());
        Ok(Some(Self {
            client: client.build()?,
            url: format!("{}/v1/messages", base.strip_suffix('/').unwrap_or(&base)),
            key,
            token,
        }))
    }

    /// At most `max` cards. The error is for the user and never has the key in it.
    pub async fn cards(&self, notes: &str, max: f64) -> Result<Vec<NewCard>, String> {
        let answer = self.ask(request(notes, max)).await?;
        let unreadable = |error| format!("Failed to parse structured output: {error}");
        let message: Message = serde_json::from_str(&answer).map_err(unreadable)?;
        // Checked before the text is parsed, as the model may stop in the middle of it.
        if message.stop_reason.as_deref() == Some("refusal") {
            return Err("The model declined to generate cards for this note.".into());
        }
        let Some(text) = message.content.into_iter().find_map(|block| block.text) else {
            return Ok(Vec::new());
        };
        let Cards { mut cards } = serde_json::from_str(&text).map_err(unreadable)?;
        // One without an answer or a gap would keep the others from being added.
        cards.retain(|card| card_markdown(card, &new_block_id()).is_ok());
        Ok(cards)
    }

    async fn ask(&self, body: String) -> Result<String, String> {
        let headers = self.headers()?;
        let mut retry = 0;
        let answer = loop {
            let request = self.client.post(&self.url).headers(headers.clone());
            let answer = request.body(body.clone()).send().await;
            if retry == RETRIES || !answer.as_ref().map_or(true, may_work_later) {
                break answer.map_err(unreachable)?;
            }
            let wait = answer.ok().and_then(|answer| wanted_wait(&answer));
            let wait = wait.unwrap_or(Duration::from_millis(500) * 2_u32.pow(retry));
            tokio::time::sleep(wait).await;
            retry += 1;
        };
        let status = answer.status();
        let text = answer.text().await.map_err(unreachable)?;
        match status.as_u16() {
            _ if status.is_success() => Ok(text),
            status if text.is_empty() => Err(format!("{status} status code (no body)")),
            status => Err(format!("{status} {text}")),
        }
    }

    fn headers(&self) -> Result<HeaderMap, String> {
        let secret = |value: String| {
            let mut value = HeaderValue::from_str(&value)
                .map_err(|_| "ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN is not a valid key")?;
            value.set_sensitive(true);
            Ok::<_, String>(value)
        };
        let mut headers = HeaderMap::new();
        headers.insert("anthropic-version", HeaderValue::from_static("2023-06-01"));
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        if let Some(key) = &self.key {
            headers.insert("x-api-key", secret(key.clone())?);
        }
        if let Some(token) = &self.token {
            headers.insert("authorization", secret(format!("Bearer {token}"))?);
        }
        Ok(headers)
    }
}

fn request(notes: &str, max: f64) -> String {
    let system = Value::from(SYSTEM);
    let content = format!("Write at most {max} flashcards for these notes:\n\n{notes}");
    let content = Value::from(content);
    format!(
        r#"{{"model":"claude-sonnet-5-5","max_tokens":16000,"system":{system},"output_config":{{"effort":"medium","format":{FORMAT}}},"messages":[{{"role":"user","content":{content}}}]}}"#
    )
}

fn unreachable(error: Error) -> String {
    let words = if error.is_timeout() {
        "Request timed out."
    } else {
        "Connection error."
    };
    words.into()
}

/// The rules of the Anthropic SDKs.
fn may_work_later(answer: &Response) -> bool {
    let said = answer.headers().get("x-should-retry");
    match said.map(HeaderValue::as_bytes) {
        Some(b"true") => true,
        Some(b"false") => false,
        _ => {
            let status = answer.status();
            status.is_server_error()
                || [
                    StatusCode::REQUEST_TIMEOUT,
                    StatusCode::CONFLICT,
                    StatusCode::TOO_MANY_REQUESTS,
                ]
                .contains(&status)
        }
    }
}

/// How long the API asks to wait.
fn wanted_wait(answer: &Response) -> Option<Duration> {
    let number = |name| -> Option<f64> { answer.headers().get(name)?.to_str().ok()?.parse().ok() };
    let seconds = number("retry-after-ms")
        .map(|ms| ms / 1000.0)
        .or_else(|| number("retry-after"))?;
    let wait = Duration::try_from_secs_f64(seconds).ok()?;
    (!wait.is_zero()).then_some(wait)
}
