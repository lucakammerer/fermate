//! The server without the `fermate` command, for `FERMATE_VAULT`, `PORT` and `FERMATE_WEB_DIR`.

use std::env;
use std::path::PathBuf;

use fermate_core::{setting, watch};
use fermate_server::ai::Ai;
use jiff::{Timestamp, tz::TimeZone};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let var = |name| setting(name).and_then(|value| value.into_string().ok());
    // macOS tells the watcher about changes with the real path.
    let root = PathBuf::from(var("VAULT").unwrap_or(".".into())).canonicalize()?;
    let port = env::var("PORT")
        .ok()
        .map_or(Ok(4748), |port| port.parse())?;
    let web = var("WEB_DIR").map(PathBuf::from);
    let password = var("PASSWORD");

    let (vault, _watcher) = watch::open(&root, TimeZone::system(), |_| {})?;
    let now = || Timestamp::now().as_millisecond();
    let app = fermate_server::app(
        vault,
        web.as_deref(),
        password.as_deref(),
        var("TOKEN").as_deref(),
        Ai::from_env()?,
        now,
    );
    let listener = TcpListener::bind(("127.0.0.1", port)).await?;
    println!(
        "{} on http://{} (vault {})",
        fermate_core::app_name(),
        listener.local_addr()?,
        root.display()
    );
    fermate_server::serve(listener, app).await;
    Ok(())
}
