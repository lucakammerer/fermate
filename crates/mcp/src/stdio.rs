use std::io::{self, BufRead, Write};

use fermate_core::vault::Vault;
use jiff::Timestamp;
use serde::Deserialize;
use serde_json::Value;

use crate::{answer, respond};

#[derive(Deserialize)]
struct Request {
    id: Value,
}

/// Answers the messages on stdin, one JSON on each line, until the client closes it.
pub fn serve_stdio(mut vault: Vault) -> io::Result<()> {
    let mut stdout = io::stdout().lock();
    for line in io::stdin().lock().split(b'\n') {
        let line = line?;
        let message: Value = match serde_json::from_slice(&line) {
            Ok(message) => message,
            Err(error) => {
                eprintln!("Not a message: {error}");
                // JavaScript cuts emojis in half and sends the half as `\ud83d`, which is no text
                // here. The client waits for an answer, and the rest can still be read.
                if let Ok(Request { id }) = serde_json::from_slice(&line) {
                    let error = Err((-32700, format!("Parse error: {error}")));
                    writeln!(stdout, "{}", respond(&id, error))?;
                    stdout.flush()?;
                }
                continue;
            }
        };
        if message["method"] == "tools/call" {
            // Nothing watches the files, so the changes of other programs are read here. A file that
            // cannot be read does not hide the reviews.
            for read in [vault.sync(), vault.load_reviews().map(|_| ())] {
                if let Err(error) = read {
                    eprintln!("{error}");
                }
            }
        }
        let now = Timestamp::now().as_millisecond();
        if let Some(answer) = answer(&mut vault, &message, now) {
            writeln!(stdout, "{answer}")?;
            stdout.flush()?;
        }
    }
    Ok(())
}
