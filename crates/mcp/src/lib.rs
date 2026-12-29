//! The tools of Fermate for agents, over the Model Context Protocol.

mod schema;
mod stdio;
mod tools;

use fermate_core::vault::{Error, Vault};
use serde_json::{Value, json};

pub use stdio::serve_stdio;

/// The first one is offered to clients that ask for another.
pub const VERSIONS: [&str; 5] = [
    "2025-11-25",
    "2025-06-18",
    "2025-03-26",
    "2024-11-05",
    "2024-10-07",
];
const INSTRUCTIONS: &str = "This is a Markdown vault with spaced repetition. Notes are Markdown files; flashcards are list items like `- Question >> Answer`. Use search and read before editing, update_block for small edits, create_cards to add flashcards, quiz and grade_card to run a review session.";

/// The JSON-RPC answer to one message, whatever way it came. Notifications and answers have none.
/// `now` is in milliseconds since 1970.
pub fn answer(vault: &mut Vault, message: &Value, now: i64) -> Option<String> {
    attempt(vault, message, now).unwrap_or_else(|error| failure(message, &error))
}

/// Like `answer`, for a caller that runs it in `watch::change`: a tool that meets a note that
/// another program is writing fails with `Error::Unsettled`, to be run again.
pub fn attempt(vault: &mut Vault, message: &Value, now: i64) -> Result<Option<String>, Error> {
    let (Some(id), Some(method)) = (id_of(message), message["method"].as_str()) else {
        return Ok(None);
    };
    let params = &message["params"];
    let result = match method {
        "initialize" => {
            let asked = VERSIONS
                .iter()
                .find(|version| params["protocolVersion"] == **version);
            Ok(json!({
                "protocolVersion": asked.unwrap_or(&VERSIONS[0]),
                "capabilities": { "tools": { "listChanged": true } },
                "serverInfo": { "name": "fermate", "version": "0.1.0" },
                "instructions": INSTRUCTIONS,
            })
            .to_string())
        }
        "ping" => Ok("{}".to_owned()),
        "tools/list" => Ok(format!("{{\"tools\":{}}}", tools::definitions())),
        "tools/call" => call(vault, params, now)?,
        _ => Err((-32601, "Method not found".to_owned())),
    };
    Ok(Some(respond(id, result)))
}

/// The answer to a tool call that failed. It goes to the model, which can then try something else.
pub fn failure(message: &Value, error: &Error) -> Option<String> {
    let result = failed(error.to_string()).to_string();
    Some(respond(id_of(message)?, Ok(result)))
}

/// Whether this calls a tool that changes the vault.
pub fn is_write(message: &Value) -> bool {
    let name = message["params"]["name"].as_str();
    message["method"] == "tools/call" && name.is_some_and(tools::is_write)
}

fn id_of(message: &Value) -> Option<&Value> {
    message
        .get("id")
        .filter(|id| id.is_string() || id.is_number())
}

fn failed(text: String) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": true })
}

fn respond(id: &Value, result: Result<String, (i32, String)>) -> String {
    let result = match result {
        Ok(result) => format!("\"result\":{result}"),
        Err((code, message)) => {
            format!("\"error\":{}", json!({ "code": code, "message": message }))
        }
    };
    format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},{result}}}")
}

/// The result of a tool, or the error of the protocol. Only `Unsettled` is not for the client.
fn call(
    vault: &mut Vault,
    params: &Value,
    now: i64,
) -> Result<Result<String, (i32, String)>, Error> {
    let arguments = match &params["arguments"] {
        Value::Null => &json!({}),
        arguments => arguments,
    };
    let (Some(name), true) = (params["name"].as_str(), arguments.is_object()) else {
        let message = "Expected a name and an object with arguments";
        return Ok(Err((-32602, message.to_owned())));
    };
    // An error goes to the model, which can then try something else.
    let result = match tools::call(vault, name, arguments, now) {
        Ok(text) => json!({ "content": [{ "type": "text", "text": text }] }),
        Err(error) => match error.downcast::<Error>() {
            Ok(error) if matches!(*error, Error::Unsettled(..)) => return Err(*error),
            Ok(error) => failed(error.to_string()),
            Err(error) => failed(error.to_string()),
        },
    };
    Ok(Ok(result.to_string()))
}
