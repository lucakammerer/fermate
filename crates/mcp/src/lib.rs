//! The tools of Fermate for agents, over the Model Context Protocol.

mod schema;
mod stdio;
mod tools;

use fermate_core::vault::Vault;
use serde_json::{Value, json};

pub use stdio::serve_stdio;

/// The first one is offered to clients that ask for another.
const VERSIONS: [&str; 5] = [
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
    let id = message
        .get("id")
        .filter(|id| id.is_string() || id.is_number())?;
    let params = &message["params"];
    let result = match message["method"].as_str()? {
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
        "tools/call" => call(vault, params, now),
        _ => Err((-32601, "Method not found".to_owned())),
    };
    Some(respond(id, result))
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

fn call(vault: &mut Vault, params: &Value, now: i64) -> Result<String, (i32, String)> {
    let arguments = match &params["arguments"] {
        Value::Null => &json!({}),
        arguments => arguments,
    };
    let (Some(name), true) = (params["name"].as_str(), arguments.is_object()) else {
        let message = "Expected a name and an object with arguments";
        return Err((-32602, message.to_owned()));
    };
    // An error goes to the model, which can then try something else.
    let result = match tools::call(vault, name, arguments, now) {
        Ok(text) => json!({ "content": [{ "type": "text", "text": text }] }),
        Err(error) => {
            let text = error.to_string();
            json!({ "content": [{ "type": "text", "text": text }], "isError": true })
        }
    };
    Ok(result.to_string())
}
