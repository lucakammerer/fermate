//! Who may use the server, and what other websites may do with its answers.

use axum::extract::Request;
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use base64::{Engine, engine::general_purpose::STANDARD};
use subtle::ConstantTimeEq;

#[derive(Clone)]
pub enum Guard {
    /// Asks for this `Authorization`.
    Password(HeaderValue),
    /// Without a password the server only listens on this computer. A website could still reach it
    /// through a name of its own that leads here.
    Localhost,
}

impl Guard {
    pub fn new(password: Option<&str>) -> Self {
        match password {
            Some(password) => {
                let login = STANDARD.encode(format!("gyrus:{password}"));
                let login = HeaderValue::try_from(format!("Basic {login}"));
                Self::Password(login.expect("base64 is ASCII"))
            }
            None => Self::Localhost,
        }
    }

    pub async fn check(self, request: Request, next: Next) -> Response {
        let headers = request.headers();
        match self {
            Self::Password(login) => {
                let given = headers.get(header::AUTHORIZATION);
                if !given.is_some_and(|given| given.as_bytes().ct_eq(login.as_bytes()).into()) {
                    let realm = format!("Basic realm=\"{}\"", gyrus_core::app_name());
                    let realm = [(header::WWW_AUTHENTICATE, realm)];
                    return (StatusCode::UNAUTHORIZED, realm, "Unauthorized").into_response();
                }
            }
            Self::Localhost => {
                let host = headers.get(header::HOST);
                if !host.is_some_and(|host| host.to_str().is_ok_and(is_localhost)) {
                    return (StatusCode::FORBIDDEN, "Forbidden host").into_response();
                }
            }
        }
        next.run(request).await
    }
}

fn is_localhost(host: &str) -> bool {
    let name = match host.rsplit_once(':') {
        Some((name, port)) if port.bytes().all(|c| c.is_ascii_digit()) => name,
        _ => host,
    };
    ["localhost", "127.0.0.1", "[::1]"].contains(&name)
}

pub async fn protect(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    for (name, value) in [
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::X_FRAME_OPTIONS, "SAMEORIGIN"),
        (header::REFERRER_POLICY, "no-referrer"),
        (
            header::HeaderName::from_static("cross-origin-opener-policy"),
            "same-origin",
        ),
        (
            header::HeaderName::from_static("cross-origin-resource-policy"),
            "same-origin",
        ),
    ] {
        response
            .headers_mut()
            .insert(name, HeaderValue::from_static(value));
    }
    response
}
