//! The server without the `gyrus` command, for `GYRUS_VAULT`, `PORT`, `GYRUS_WEB_DIR` and
//! `GYRUS_SITE`.

use std::env;
use std::net::SocketAddr;
use std::path::PathBuf;

use gyrus_core::watch;
use gyrus_server::{Web, ai::Ai};
use jiff::{Timestamp, tz::TimeZone};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let var = |name| env::var(name).ok().filter(|value| !value.is_empty());
    // macOS tells the watcher about changes with the real path.
    let root = PathBuf::from(var("GYRUS_VAULT").unwrap_or(".".into())).canonicalize()?;
    let port = var("PORT").map_or(Ok(4748), |port| port.parse())?;
    let web = var("GYRUS_WEB_DIR").map(PathBuf::from);
    let site = var("GYRUS_SITE").is_some();
    if site && web.is_none() {
        return Err("Set GYRUS_WEB_DIR to the folder with the website".into());
    }
    let web = web.as_deref().map(|dir| Web { dir, site });
    let password = var("GYRUS_PASSWORD");

    let (vault, _watcher) = watch::open(&root, TimeZone::system(), |_| {})?;
    let now = || Timestamp::now().as_millisecond();
    let app = gyrus_server::app(vault, web, password.as_deref(), Ai::from_env()?, now);
    let listener = TcpListener::bind(("127.0.0.1", port)).await?;
    println!(
        "{} on http://{} (vault {})",
        gyrus_core::app_name(),
        listener.local_addr()?,
        root.display()
    );
    let app = app.into_make_service_with_connect_info::<SocketAddr>();
    axum::serve(listener, app).await?;
    Ok(())
}
