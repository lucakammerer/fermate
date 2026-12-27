//! Card suggestions from the Claude API.

use std::env;
use std::thread;
use std::time::Duration;

use gyrus_core::edit::new_block_id;
use gyrus_core::markdown::{trim, trim_start};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json, value::RawValue};
use ureq::http::{HeaderMap, StatusCode};
use ureq::{Agent, Error};

use crate::Result;

const MODEL: &str = "claude-sonnet-5-5";

const SYSTEM: &str = "You write spaced repetition flashcards from study notes.
Card types: basic (question and answer), reverse (vocabulary or terms that should be tested both ways), concept (a term and its definition), cloze (a single sentence with the key words wrapped in {{double braces}}; leave back empty) and multiline (a question whose answer is a short list; put one item per line in back).
Write in the language of the notes. Keep answers short and atomic, one fact per card, and test understanding rather than wording. Keep LaTeX math in $...$. Skip anything already phrased as a card (lines containing >>, <<, <>, :: or {{).";

/// As text, because the model writes the properties in this order and `json!` sorts them by name.
const OUTPUT: &str = r#"{
  "effort": "medium",
  "format": {
    "type": "json_schema",
    "schema": {
      "type": "object",
      "properties": {
        "cards": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "type": { "type": "string", "enum": ["basic", "reverse", "concept", "cloze", "multiline"] },
              "front": { "type": "string" },
              "back": { "type": "string" }
            },
            "required": ["type", "front", "back"],
            "additionalProperties": false
          }
        }
      },
      "required": ["cards"],
      "additionalProperties": false
    }
  }
}"#;

#[derive(Serialize)]
struct Request<'a> {
    model: &'a str,
    max_tokens: u32,
    system: &'a str,
    output_config: &'a RawValue,
    messages: Value,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Basic,
    Reverse,
    Concept,
    Cloze,
    Multiline,
}

#[derive(Deserialize)]
pub struct Card {
    #[serde(rename = "type")]
    kind: Kind,
    front: String,
    back: String,
}

#[derive(Deserialize)]
struct Cards {
    cards: Vec<Card>,
}

pub struct Client {
    agent: Agent,
    url: String,
    /// The header and its value.
    auth: Vec<(&'static str, String)>,
}

impl Client {
    pub fn from_env() -> Result<Self> {
        let read = |name| {
            let value = env::var(name).unwrap_or_default().trim().to_owned();
            Some(value).filter(|value| !value.is_empty())
        };
        let key = read("ANTHROPIC_API_KEY").map(|key| ("x-api-key", key));
        let token = read("ANTHROPIC_AUTH_TOKEN");
        let token = token.map(|token| ("authorization", format!("Bearer {token}")));
        let auth: Vec<_> = key.into_iter().chain(token).collect();
        if auth.is_empty() {
            return Err("Set ANTHROPIC_API_KEY to generate cards".into());
        }
        let base = read("ANTHROPIC_BASE_URL");
        let base = base.unwrap_or_else(|| "https://api.anthropic.com".to_owned());
        let config = Agent::config_builder()
            .timeout_global(Some(Duration::from_mins(10)))
            .http_status_as_error(false);
        Ok(Self {
            agent: config.build().new_agent(),
            url: format!("{}/v1/messages", base.trim_end_matches('/')),
            auth,
        })
    }

    /// Tries again when the API is busy or out of reach, as the TypeScript SDK does.
    fn post(&self, body: &str) -> Result<Value> {
        const RETRIES: i32 = 2;
        let mut retry = 0;
        loop {
            let answer = self.send(body);
            let wait = match &answer {
                Ok((status, headers, _)) => {
                    should_retry(*status, headers).then(|| retry_after(headers))
                }
                Err(_) => Some(None),
            };
            if let Some(wait) = wait.filter(|_| retry < RETRIES) {
                let backoff = Duration::from_millis(500) * 2_u32.pow(retry as u32);
                thread::sleep(wait.unwrap_or(backoff));
                retry += 1;
                continue;
            }
            return match answer {
                Ok((status, _, text)) if status.is_success() => Ok(serde_json::from_str(&text)?),
                Ok((status, _, text)) if text.is_empty() => {
                    Err(format!("{} status code (no body)", status.as_u16()).into())
                }
                Ok((status, _, text)) => Err(format!("{} {text}", status.as_u16()).into()),
                Err(Error::Timeout(_)) => Err("Request timed out.".into()),
                Err(_) => Err("Connection error.".into()),
            };
        }
    }

    fn send(&self, body: &str) -> std::result::Result<(StatusCode, HeaderMap, String), Error> {
        let mut request = self.agent.post(&self.url);
        for (name, value) in &self.auth {
            request = request.header(*name, value);
        }
        let request = request.header("anthropic-version", "2023-06-01");
        let mut answer = request.content_type("application/json").send(body)?;
        let text = answer.body_mut().read_to_string()?;
        Ok((answer.status(), answer.headers().clone(), text))
    }
}

/// The API can say it, otherwise the status tells.
fn should_retry(status: StatusCode, headers: &HeaderMap) -> bool {
    match headers.get("x-should-retry").map(|value| value.as_bytes()) {
        Some(b"true") => !status.is_success(),
        Some(b"false") => false,
        _ => matches!(status.as_u16(), 408 | 409 | 429) || status.is_server_error(),
    }
}

fn retry_after(headers: &HeaderMap) -> Option<Duration> {
    let seconds: f64 = headers.get("retry-after")?.to_str().ok()?.parse().ok()?;
    Duration::try_from_secs_f64(seconds)
        .ok()
        .filter(|wait| !wait.is_zero())
}

/// At most `max` new cards for these notes.
pub fn generate(client: &Client, notes: &str, max: &str) -> Result<Vec<Card>> {
    let max: f64 = max.trim().parse().unwrap_or(f64::NAN);
    let prompt = format!("Write at most {max} flashcards for these notes:\n\n{notes}");
    let answer = client.post(&serde_json::to_string(&Request {
        model: MODEL,
        max_tokens: 16000,
        system: SYSTEM,
        output_config: serde_json::from_str(OUTPUT)?,
        messages: json!([{ "role": "user", "content": prompt }]),
    })?)?;
    let blocks = answer["content"].as_array().into_iter().flatten();
    let text = blocks
        .filter(|block| block["type"] == "text")
        .find_map(|b| b["text"].as_str());
    let cards = text.map(serde_json::from_str::<Cards>).transpose();
    let cards = cards.map_err(|error| format!("Failed to parse structured output: {error}"))?;
    if answer["stop_reason"] == "refusal" {
        return Err("The model declined to generate cards for this note.".into());
    }
    Ok(cards.map(|cards| cards.cards).unwrap_or_default())
}

/// The card as a list item with a new id.
pub fn card_markdown(card: &Card) -> String {
    let id = new_block_id();
    let front = one_line(&card.front);
    let delimiter = match card.kind {
        Kind::Basic => ">>",
        Kind::Reverse => "<>",
        Kind::Concept => "::",
        Kind::Cloze => return format!("- {front} ^{id}"),
        Kind::Multiline => {
            let items = card.back.split('\n').map(without_bullet);
            let items = items.filter(|item| !item.is_empty());
            let items: String = items.map(|item| format!("\n  - {item}")).collect();
            return format!("- {front} >>> ^{id}{items}");
        }
    };
    format!("- {front} {delimiter} {} ^{id}", one_line(&card.back))
}

fn one_line(text: &str) -> String {
    let lines = text.split('\n').map(trim).filter(|line| !line.is_empty());
    lines.collect::<Vec<_>>().join(" ")
}

fn without_bullet(line: &str) -> &str {
    let item = trim_start(line).strip_prefix(['-', '*']);
    let item = item.filter(|item| trim_start(item).len() < item.len());
    trim(item.unwrap_or(line))
}
