//! Who may use the server, and what other websites may do with its answers.

use std::collections::{HashMap, HashSet};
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
/// Of a whole IPv6 network.
const MAX_WRONG_TOGETHER: u32 = 100;
const WAIT_MS: i64 = 60_000;

#[derive(Clone)]
pub struct Guard {
    password: Option<String>,
    /// For agents, on `/mcp` in place of the password.
    token: Option<String>,
    logins: Arc<Mutex<Logins>>,
    now: fn() -> i64,
}

/// An IPv6 network has many addresses, so it has a limit too. It does not count for who has already
/// logged in from the same address, as others could lock them out. All behind a proxy have none
/// together, as anyone could then lock out everyone.
#[derive(Default)]
pub struct Logins {
    /// How many wrong ones came from an address, and until when they count.
    wrong: HashMap<String, (u32, i64)>,
    known: HashSet<String>,
}

impl Guard {
    pub fn new(password: Option<&str>, token: Option<&str>, now: fn() -> i64) -> Self {
        Self {
            password: password.map(str::to_owned),
            token: token.map(str::to_owned),
            logins: Arc::default(),
            now,
        }
    }

    pub async fn check(self, request: Request, next: Next) -> Response {
        let token = self.token.as_deref();
        let token = token.filter(|_| request.uri().path() == "/mcp");
        if let Some(expected) = token.or(self.password.as_deref())
            && let Some(refusal) = self.refusal(&request, expected, token.is_some())
        {
            return refusal;
        }
        // Without a password the server only listens on this computer. A website could still
        // reach it through a name of its own that leads here.
        if self.password.is_none() {
            let host = request.headers().get(header::HOST);
            if !host.is_some_and(|host| host.to_str().is_ok_and(is_localhost)) {
                return (StatusCode::FORBIDDEN, "Forbidden host").into_response();
            }
        }
        next.run(request).await
    }

    /// None if the request has the password, or the token.
    fn refusal(&self, request: &Request, expected: &str, is_token: bool) -> Option<Response> {
        let (now, (proxy, visitor)) = ((self.now)(), origin(request));
        let mut logins = lock(&self.logins);
        logins.wrong.retain(|_, (_, until)| *until > now);
        let own = format!("{proxy} {}", network(&visitor, 4));
        let mut limits = vec![(own.clone(), MAX_WRONG)];
        if !logins.known.contains(&own) {
            let network = format!("{proxy} {}/48", network(&visitor, 3));
            limits.push((network, MAX_WRONG_TOGETHER));
        }
        let stops = limits.iter().filter_map(|(from, most)| {
            let (count, until) = logins.wrong.get(from)?;
            (count >= most).then_some(*until)
        });
        if let Some(until) = stops.max() {
            let wait = [(
                header::RETRY_AFTER,
                ((until - now + 999) / 1000).to_string(),
            )];
            let error = "Too many wrong logins";
            return Some((StatusCode::TOO_MANY_REQUESTS, wait, error).into_response());
        }
        let given = request.headers().get(header::AUTHORIZATION);
        let is_right = |given: &HeaderValue| {
            if is_token {
                has_token(given, expected)
            } else {
                has_password(given, expected)
            }
        };
        if !given.is_some_and(is_right) {
            if given.is_some() {
                for (from, _) in limits {
                    logins.wrong.entry(from).or_insert((0, now + WAIT_MS)).0 += 1;
                }
            }
            let scheme = if is_token { "Bearer" } else { "Basic" };
            let realm = format!("{scheme} realm=\"{}\"", fermate_core::app_name());
            let realm = [(header::WWW_AUTHENTICATE, realm)];
            return Some((StatusCode::UNAUTHORIZED, realm, "Unauthorized").into_response());
        }
        logins.known.insert(own);
        None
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

fn has_token(login: &HeaderValue, token: &str) -> bool {
    let login = login.as_bytes().split_at_checked(7);
    let login = login.filter(|(scheme, _)| scheme.eq_ignore_ascii_case(b"Bearer "));
    let given = login.map(|(_, given)| given.trim_ascii_start());
    given.is_some_and(|given| given.ct_eq(token.as_bytes()).into())
}

/// The proxy, or nothing without one, and where a request comes from. A proxy writes what it sees
/// at the end of the header; what comes before that can be made up. What comes straight from the
/// internet has no proxy, so there the whole header is made up.
fn origin(request: &Request) -> (String, String) {
    let forwarded = request
        .headers()
        .get_all("x-forwarded-for")
        .iter()
        .next_back();
    let forwarded = forwarded.and_then(|list| list.to_str().ok()?.rsplit(',').next());
    let socket = request.extensions().get::<ConnectInfo<SocketAddr>>();
    let socket = socket.map(|ConnectInfo(from)| from.ip());
    let proxy = socket.map_or_else(String::new, |ip| ip.to_string());
    match forwarded {
        Some(address) if socket.is_none_or(is_near) => (proxy, address.trim().to_owned()),
        _ => (String::new(), proxy),
    }
}

/// So many groups of an IPv6 address, as who has one has the 2^64 others next to it too.
fn network(address: &str, groups: usize) -> String {
    match address.parse().map(|ip: IpAddr| ip.to_canonical()) {
        Ok(IpAddr::V6(ip)) => {
            let groups = ip.segments().into_iter().take(groups);
            groups.map(|group| format!("{group:x}:")).collect()
        }
        Ok(ip) => ip.to_string(),
        Err(_) => address.to_owned(),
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
