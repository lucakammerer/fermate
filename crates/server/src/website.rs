//! The website next to the app. It is the only part of the server that is open to everyone.

use std::path::Path;
use std::{fs, io};

use axum::Router;
use axum::body::Bytes;
use axum::http::header;
use axum::middleware::from_fn;
use axum::routing::get;

/// One address for each file, so there is no way to any other file.
pub fn pages(dir: &Path) -> io::Result<Router> {
    let mut pages = Router::new();
    let mut folders = vec![dir.to_owned()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(folder)? {
            let path = entry?.path();
            if path.is_dir() {
                folders.push(path);
                continue;
            }
            let name = path.strip_prefix(dir).unwrap_or(&path).to_string_lossy();
            let url = match &*name {
                "index.html" => "/".to_owned(),
                name => format!("/{name}"),
            };
            let headers = [
                (header::CONTENT_TYPE, crate::content_type(&path)),
                (
                    header::CONTENT_SECURITY_POLICY,
                    "default-src 'self'".to_owned(),
                ),
            ];
            let content = Bytes::from(fs::read(&path)?);
            pages = pages.route(&url, get(async move || (headers, content)));
        }
    }
    Ok(pages.route_layer(from_fn(crate::cache)))
}
