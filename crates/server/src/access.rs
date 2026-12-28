//! Who may use the server, and what other websites may do with its answers.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};

use axum::extract::{ConnectInfo, Request};
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use base64::{Engine, engine::general_purpose::STANDARD};
use fermate_core::watch::lock;
use subtle::ConstantTimeEq;

/// After so many wrong logins an address has to wait for the rest of the minute.
const MAX_WRONG: u32 = 10;
const WAIT_MS: i64 = 60_000;

#[derive(Clone)]
pub enum Guard {
    Password {
        password: String,
        /// How many wrong logins came from an address, and until when they count.
        wrong: Arc<Mutex<HashMap<String, (u32, i64)>>>,
        now: fn() -> i64,
    },
    /// Without a password the server only listens on this computer. A website could still reach it
    /// through a name of its own that leads here.
    Localhost,
}

impl Guard {
    pub fn new(password: Option<&str>, now: fn() -> i64) -> Self {
        match password {
            Some(password) => Self::Password {
                password: password.to_owned(),
                wrong: Arc::default(),
                now,
            },
            None => Self::Localhost,
        }
    }

    pub async fn check(self, request: Request, next: Next) -> Response {
        let headers = request.headers();
        match self {
            Self::Password {
                password,
                wrong,
                now,
            } => {
                let (now, address) = (now(), address(&request));
                let mut wrong = lock(&wrong);
                wrong.retain(|_, (_, until)| *until > now);
                if let Some((MAX_WRONG.., until)) = wrong.get(&address) {
                    let wait = [(
                        header::RETRY_AFTER,
                        ((until - now + 999) / 1000).to_string(),
                    )];
                    let error = "Too many wrong logins";
                    return (StatusCode::TOO_MANY_REQUESTS, wait, error).into_response();
                }
                let given = headers.get(header::AUTHORIZATION);
                if !given.is_some_and(|given| has_password(given, &password)) {
                    if given.is_some() {
                        wrong.entry(address).or_insert((0, now + WAIT_MS)).0 += 1;
                    }
                    let realm = format!("Basic realm=\"{}\"", fermate_core::app_name());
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

/// Any name will do.
fn has_password(login: &HeaderValue, password: &str) -> bool {
    let login = login.as_bytes().strip_prefix(b"Basic ");
    let login = login.and_then(|login| STANDARD.decode(login).ok());
    let given = login.as_deref().and_then(|login| {
        let end = login.iter().position(|byte| *byte == b':')?;
        Some(&login[end + 1..])
    });
    given.is_some_and(|given| given.ct_eq(password.as_bytes()).into())
}

/// Where a request comes from. A proxy writes what it sees at the end of the header; what comes
/// before that can be made up. What comes straight from the internet has no proxy, so there the
/// whole header is made up.
fn address(request: &Request) -> String {
    let forwarded = request
        .headers()
        .get_all("x-forwarded-for")
        .iter()
        .next_back();
    let forwarded = forwarded.and_then(|list| list.to_str().ok()?.rsplit(',').next());
    let socket = request.extensions().get::<ConnectInfo<SocketAddr>>();
    match (forwarded, socket) {
        (Some(address), socket) if socket.is_none_or(|ConnectInfo(from)| is_near(from.ip())) => {
            address.trim().to_owned()
        }
        (_, Some(ConnectInfo(socket))) => socket.ip().to_string(),
        (_, None) => String::new(),
    }
}

/// On this computer or in the same network.
fn is_near(address: IpAddr) -> bool {
    match address.to_canonical() {
        IpAddr::V4(ip) => {
            let is_shared = ip.octets()[0] == 100 && ip.octets()[1] & 0xc0 == 64;
            ip.is_loopback() || ip.is_private() || ip.is_link_local() || is_shared
        }
        IpAddr::V6(ip) => ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local(),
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
