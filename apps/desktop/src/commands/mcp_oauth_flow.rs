//! OAuth sign-in for remote MCP servers, step 2: signing in.
//!
//! Given where the server signs in ([`super::mcp_oauth::discover`]), this registers SideX as a client (RFC 7591),
//! sends the user to the authorization server in their browser with PKCE (RFC 7636), waits for the browser to come
//! back to a port on this computer, and trades the code it brings for tokens.
//!
//! The browser is opened by a function the caller passes in, so the whole flow can run in a test with a stand-in
//! browser.

use super::mcp_oauth::Discovery;
use base64::Engine as _;
use rand::Rng as _;
use reqwest::{Client, Url};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::time::{timeout, Duration};

/// How long the user has to finish signing in.
pub const SIGN_IN_TIMEOUT: Duration = Duration::from_mins(5);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Characters of an error from the authorization server kept in a message.
const ERROR_CHARS: usize = 300;
const CALLBACK_PATH: &str = "/callback";

fn base64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// `bytes` random bytes as URL-safe text.
pub fn random_token(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::rng().fill_bytes(&mut buf);
    base64url(&buf)
}

/// The PKCE challenge for a verifier: the SHA-256 of it, URL-safe base64 without padding (`S256`).
pub fn pkce_challenge(verifier: &str) -> String {
    base64url(&Sha256::digest(verifier.as_bytes()))
}

/// A PKCE verifier and the challenge that goes with it.
pub struct Pkce {
    pub verifier: String,
    pub challenge: String,
}

pub fn new_pkce() -> Pkce {
    // 32 random bytes are 43 characters, the shortest verifier the spec allows.
    let verifier = random_token(32);
    let challenge = pkce_challenge(&verifier);
    Pkce {
        verifier,
        challenge,
    }
}

/// Shows that a secret is there without showing it, for the `Debug` of types that hold one.
pub(crate) fn redacted(secret: Option<&String>) -> &'static str {
    if secret.is_some() {
        "Some(<redacted>)"
    } else {
        "None"
    }
}

/// The identity SideX signs in with.
#[derive(Clone, PartialEq, Eq)]
pub struct Registration {
    pub client_id: String,
    /// Only when the server issued one; SideX is a public client and works without.
    pub client_secret: Option<String>,
}

impl std::fmt::Debug for Registration {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Registration")
            .field("client_id", &self.client_id)
            .field(
                "client_secret",
                &format_args!("{}", redacted(self.client_secret.as_ref())),
            )
            .finish()
    }
}

#[derive(Deserialize)]
struct RegistrationReply {
    client_id: Option<String>,
    client_secret: Option<String>,
}

fn snippet(text: &str) -> String {
    text.trim().chars().take(ERROR_CHARS).collect()
}

/// What an authorization server's error answer says, as a message.
fn describe_refusal(what: &str, status: u16, body: &str) -> String {
    #[derive(Deserialize)]
    struct Refusal {
        error: Option<String>,
        error_description: Option<String>,
    }
    let detail = serde_json::from_str::<Refusal>(body)
        .ok()
        .and_then(|r| match (r.error, r.error_description) {
            (Some(e), Some(d)) => Some(format!("{e}: {d}")),
            (Some(e), None) => Some(e),
            _ => None,
        })
        .unwrap_or_else(|| snippet(body));
    if detail.is_empty() {
        format!("{what} answered HTTP {status}")
    } else {
        format!("{what} answered HTTP {status}: {}", snippet(&detail))
    }
}

/// Registers SideX with the server, naming the address the browser will come back to.
pub async fn register_client(
    client: &Client,
    registration_endpoint: Option<&Url>,
    redirect_uri: &str,
) -> Result<Registration, String> {
    let endpoint = registration_endpoint.ok_or(
        "This authorization server does not let clients register themselves, and SideX cannot sign in without a \
         client id yet",
    )?;
    let body = serde_json::json!({
        "client_name": "SideX",
        "redirect_uris": [redirect_uri],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    });
    let response = timeout(
        REQUEST_TIMEOUT,
        client.post(endpoint.clone()).json(&body).send(),
    )
    .await
    .map_err(|_| "Timed out registering with the authorization server".to_string())?
    .map_err(|e| {
        format!(
            "Could not register with the authorization server: {}",
            e.without_url()
        )
    })?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(describe_refusal(
            "The authorization server's registration",
            status.as_u16(),
            &text,
        ));
    }
    let reply: RegistrationReply = serde_json::from_str(&text)
        .map_err(|_| "The authorization server's registration answer is not valid".to_string())?;
    let client_id = reply
        .client_id
        .filter(|id| !id.is_empty())
        .ok_or("The authorization server's registration answer has no client_id")?;
    Ok(Registration {
        client_id,
        client_secret: reply.client_secret.filter(|s| !s.is_empty()),
    })
}

/// The address to open in the browser. `resource` is the MCP server being signed in to (RFC 8707), so the token is
/// issued for that server and no other.
pub fn authorize_url(
    endpoint: &Url,
    client_id: &str,
    redirect_uri: &str,
    challenge: &str,
    state: &str,
    scope: Option<&str>,
    resource: &Url,
) -> Url {
    let mut url = endpoint.clone();
    {
        let mut query = url.query_pairs_mut();
        query
            .append_pair("response_type", "code")
            .append_pair("client_id", client_id)
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("state", state)
            .append_pair("resource", resource.as_str());
        if let Some(scope) = scope.filter(|s| !s.is_empty()) {
            query.append_pair("scope", scope);
        }
    }
    url
}

/// The address a server is identified by in a token request: the server's address without a fragment.
pub fn resource_of(server: &Url) -> Url {
    let mut resource = server.clone();
    resource.set_fragment(None);
    resource
}

/// What one request to the callback port was.
#[derive(Debug, PartialEq, Eq)]
pub enum Callback {
    /// Not the redirect (a favicon, say): answer 404 and keep waiting.
    Other,
    /// The browser came back with a code for our sign-in.
    Code(String),
    /// The sign-in failed, or the request was not ours; the text says why.
    Failed(String),
}

/// Reads the first line of the request the browser made to the callback port.
pub fn parse_callback(request: &str, expected_state: &str) -> Callback {
    let target = request
        .lines()
        .next()
        .filter(|line| line.starts_with("GET "))
        .and_then(|line| line.split_whitespace().nth(1));
    let Some(target) = target else {
        return Callback::Other;
    };
    let Ok(url) = Url::parse(&format!("http://127.0.0.1{target}")) else {
        return Callback::Other;
    };
    if url.path() != CALLBACK_PATH {
        return Callback::Other;
    }
    let param = |name: &str| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    // A request without our state did not come from our sign-in, whatever else it carries.
    if param("state").as_deref() != Some(expected_state) {
        return Callback::Failed("The sign-in answer did not match this sign-in".to_string());
    }
    if let Some(error) = param("error") {
        let detail = param("error_description")
            .map(|d| format!("{error}: {d}"))
            .unwrap_or(error);
        return Callback::Failed(format!("The sign-in was refused: {}", snippet(&detail)));
    }
    match param("code").filter(|c| !c.is_empty()) {
        Some(code) => Callback::Code(code),
        None => Callback::Failed("The sign-in answer carried no code".to_string()),
    }
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn page(status: &str, title: &str, message: &str) -> String {
    let body = format!(
        "<!doctype html><meta charset=utf-8><title>{t}</title><body style=\"font-family:sans-serif;margin:3em\">\
         <h2>{t}</h2><p>{m}</p>",
        t = escape_html(title),
        m = escape_html(message)
    );
    format!(
        "HTTP/1.1 {status}\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\n\
         cache-control: no-store\r\nconnection: close\r\n\r\n{body}",
        body.len()
    )
}

/// Waits on `listener` for the browser to come back, and returns the code it brings. A request that is not the
/// redirect is answered with a 404 and ignored; one that fails the sign-in ends the wait.
pub async fn wait_for_callback(
    listener: &TcpListener,
    expected_state: &str,
    wait: Duration,
) -> Result<String, String> {
    let waiting = async {
        loop {
            let (mut socket, _) = listener
                .accept()
                .await
                .map_err(|e| format!("The sign-in listener failed: {e}"))?;
            let mut buffer = vec![0u8; 8192];
            let read = timeout(Duration::from_secs(5), socket.read(&mut buffer))
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or(0);
            let request = String::from_utf8_lossy(&buffer[..read]).to_string();
            let (reply, outcome) = match parse_callback(&request, expected_state) {
                Callback::Other => (page("404 Not Found", "Not found", ""), None),
                Callback::Code(code) => (
                    page(
                        "200 OK",
                        "Signed in",
                        "You can close this tab and go back to SideX.",
                    ),
                    Some(Ok(code)),
                ),
                Callback::Failed(why) => (
                    page("400 Bad Request", "Sign-in failed", &why),
                    Some(Err(why)),
                ),
            };
            let _ = socket.write_all(reply.as_bytes()).await;
            let _ = socket.shutdown().await;
            if let Some(outcome) = outcome {
                return outcome;
            }
        }
    };
    timeout(wait, waiting)
        .await
        .map_err(|_| "Timed out waiting for the sign-in to finish in the browser".to_string())?
}

/// The tokens a sign-in gives.
#[derive(Clone, PartialEq, Eq)]
pub struct TokenSet {
    pub access_token: String,
    pub refresh_token: Option<String>,
    /// Seconds the access token lasts, when the server says.
    pub expires_in: Option<u64>,
    pub scope: Option<String>,
}

impl std::fmt::Debug for TokenSet {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TokenSet")
            .field("access_token", &"<redacted>")
            .field(
                "refresh_token",
                &format_args!("{}", redacted(self.refresh_token.as_ref())),
            )
            .field("expires_in", &self.expires_in)
            .field("scope", &self.scope)
            .finish()
    }
}

#[derive(Deserialize)]
struct TokenReply {
    access_token: Option<String>,
    token_type: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    scope: Option<String>,
}

/// Reads a token endpoint's answer. Only Bearer tokens can be used.
pub fn read_token_reply(text: &str) -> Result<TokenSet, String> {
    let reply: TokenReply = serde_json::from_str(text)
        .map_err(|_| "The authorization server's token answer is not valid".to_string())?;
    let access_token = reply
        .access_token
        .filter(|t| !t.is_empty())
        .ok_or("The authorization server's token answer has no access_token")?;
    if let Some(kind) = &reply.token_type {
        if !kind.eq_ignore_ascii_case("bearer") {
            return Err(format!(
                "The server issued a '{kind}' token, which SideX cannot use"
            ));
        }
    }
    Ok(TokenSet {
        access_token,
        refresh_token: reply.refresh_token.filter(|t| !t.is_empty()),
        expires_in: reply.expires_in,
        scope: reply.scope,
    })
}

/// Posts a form to the token endpoint and reads the tokens it answers with.
async fn post_token_form(
    client: &Client,
    endpoint: &Url,
    fields: &[(&str, &str)],
) -> Result<TokenSet, String> {
    let body = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(fields)
        .finish();
    let response = timeout(
        REQUEST_TIMEOUT,
        client
            .post(endpoint.clone())
            .header("content-type", "application/x-www-form-urlencoded")
            .header("accept", "application/json")
            .body(body)
            .send(),
    )
    .await
    .map_err(|_| "Timed out asking the authorization server for tokens".to_string())?
    .map_err(|e| {
        format!(
            "Could not reach the authorization server: {}",
            e.without_url()
        )
    })?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(describe_refusal(
            "The authorization server's token endpoint",
            status.as_u16(),
            &text,
        ));
    }
    read_token_reply(&text)
}

/// Trades the code the browser brought for tokens.
pub async fn exchange_code(
    client: &Client,
    token_endpoint: &Url,
    registration: &Registration,
    code: &str,
    verifier: &str,
    redirect_uri: &str,
    resource: &Url,
) -> Result<TokenSet, String> {
    let mut fields = vec![
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", redirect_uri),
        ("client_id", registration.client_id.as_str()),
        ("code_verifier", verifier),
        ("resource", resource.as_str()),
    ];
    if let Some(secret) = &registration.client_secret {
        fields.push(("client_secret", secret));
    }
    post_token_form(client, token_endpoint, &fields).await
}

/// Trades a refresh token for new tokens. A server that does not send a new refresh token keeps the old one.
pub async fn refresh_tokens(
    client: &Client,
    token_endpoint: &Url,
    registration: &Registration,
    refresh_token: &str,
    resource: &Url,
) -> Result<TokenSet, String> {
    let mut fields = vec![
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
        ("client_id", registration.client_id.as_str()),
        ("resource", resource.as_str()),
    ];
    if let Some(secret) = &registration.client_secret {
        fields.push(("client_secret", secret));
    }
    let mut tokens = post_token_form(client, token_endpoint, &fields).await?;
    if tokens.refresh_token.is_none() {
        tokens.refresh_token = Some(refresh_token.to_string());
    }
    Ok(tokens)
}

/// What a sign-in gives, and what a later refresh needs.
#[derive(Debug)]
pub struct SignedIn {
    pub tokens: TokenSet,
    pub registration: Registration,
    pub resource: Url,
}

/// Signs in to `server`: registers, opens the browser at the authorization page through `open`, waits for the
/// browser to come back and exchanges the code. Nothing is kept; the caller gets the result.
pub async fn sign_in(
    client: &Client,
    server: &Url,
    discovery: &Discovery,
    wait: Duration,
    open: impl FnOnce(&Url) -> Result<(), String>,
) -> Result<SignedIn, String> {
    // The port is bound first because the redirect address is part of the registration.
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Could not listen for the sign-in to finish: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Could not listen for the sign-in to finish: {e}"))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}{CALLBACK_PATH}");
    let registration = register_client(
        client,
        discovery.auth_server.registration_endpoint.as_ref(),
        &redirect_uri,
    )
    .await?;
    let pkce = new_pkce();
    let state = random_token(16);
    let resource = resource_of(server);
    let url = authorize_url(
        &discovery.auth_server.authorization_endpoint,
        &registration.client_id,
        &redirect_uri,
        &pkce.challenge,
        &state,
        discovery.scope.as_deref(),
        &resource,
    );
    open(&url).map_err(|e| format!("Could not open the browser to sign in: {e}"))?;
    let code = wait_for_callback(&listener, &state, wait).await?;
    let tokens = exchange_code(
        client,
        &discovery.auth_server.token_endpoint,
        &registration,
        &code,
        &pkce.verifier,
        &redirect_uri,
        &resource,
    )
    .await?;
    Ok(SignedIn {
        tokens,
        registration,
        resource,
    })
}

#[cfg(test)]
pub(crate) mod testing {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Arc;

    pub type Handler = dyn Fn(&str, &str, &str) -> (u16, String) + Send + Sync;

    /// A server on this computer; `handler(method, path, body)` gives the status and JSON body to answer with.
    pub async fn serve(
        handler: impl Fn(&str, &str, &str) -> (u16, String) + Send + Sync + 'static,
    ) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let handler: Arc<Handler> = Arc::new(handler);
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let handler = Arc::clone(&handler);
                tokio::spawn(async move {
                    let mut data = Vec::new();
                    let mut chunk = vec![0u8; 4096];
                    let header_end = loop {
                        let n = socket.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        data.extend_from_slice(&chunk[..n]);
                        if let Some(at) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                            break at + 4;
                        }
                    };
                    let head = String::from_utf8_lossy(&data[..header_end]).to_string();
                    let length = head
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|v| v.trim().parse::<usize>().unwrap_or(0))
                        })
                        .unwrap_or(0);
                    while data.len() < header_end + length {
                        let n = socket.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        data.extend_from_slice(&chunk[..n]);
                    }
                    let body = String::from_utf8_lossy(&data[header_end..]).to_string();
                    let mut first = head.lines().next().unwrap_or("").split_whitespace();
                    let method = first.next().unwrap_or("").to_string();
                    let path = first.next().unwrap_or("").to_string();
                    let (status, reply) = handler(&method, &path, &body);
                    let out = format!(
                        "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                        reply.len()
                    );
                    let _ = socket.write_all(out.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        base
    }

    pub fn form(body: &str) -> HashMap<String, String> {
        url::form_urlencoded::parse(body.as_bytes())
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::testing::{form, serve};
    use super::*;
    use crate::commands::mcp_oauth::AuthServer;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    #[test]
    fn the_challenge_matches_the_example_in_the_pkce_spec() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn a_new_verifier_is_long_enough_url_safe_and_different_every_time() {
        let a = new_pkce();
        let b = new_pkce();
        assert_eq!(a.verifier.len(), 43);
        assert!(a
            .verifier
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        assert_eq!(a.challenge, pkce_challenge(&a.verifier));
        assert_ne!(a.verifier, b.verifier);
        assert_ne!(random_token(16), random_token(16));
    }

    #[test]
    fn the_authorization_address_carries_everything_the_server_needs() {
        let endpoint = Url::parse("https://auth.test/authorize?tenant=a").unwrap();
        let resource = Url::parse("https://api.test/mcp").unwrap();
        let url = authorize_url(
            &endpoint,
            "id 1",
            "http://127.0.0.1:5/callback",
            "chal",
            "st",
            Some("read write"),
            &resource,
        );
        let q: HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(q["tenant"], "a", "the endpoint's own query is kept");
        assert_eq!(q["response_type"], "code");
        assert_eq!(q["client_id"], "id 1");
        assert_eq!(q["redirect_uri"], "http://127.0.0.1:5/callback");
        assert_eq!(q["code_challenge"], "chal");
        assert_eq!(q["code_challenge_method"], "S256");
        assert_eq!(q["state"], "st");
        assert_eq!(q["scope"], "read write");
        assert_eq!(q["resource"], "https://api.test/mcp");
        let without = authorize_url(&endpoint, "i", "r", "c", "s", None, &resource);
        assert!(!without.query().unwrap().contains("scope"));
        assert_eq!(
            resource_of(&Url::parse("https://api.test/mcp?x=1#frag").unwrap()).as_str(),
            "https://api.test/mcp?x=1"
        );
    }

    #[test]
    fn reads_what_the_browser_brings_back() {
        let get = |target: &str| format!("GET {target} HTTP/1.1\r\nhost: x\r\n\r\n");
        assert_eq!(
            parse_callback(&get("/callback?code=abc&state=s1"), "s1"),
            Callback::Code("abc".into())
        );
        assert_eq!(
            parse_callback(&get("/callback?code=a%2Bb&state=s1"), "s1"),
            Callback::Code("a+b".into())
        );
        assert_eq!(parse_callback(&get("/favicon.ico"), "s1"), Callback::Other);
        assert_eq!(
            parse_callback("POST /callback HTTP/1.1", "s1"),
            Callback::Other
        );
        assert_eq!(parse_callback("", "s1"), Callback::Other);
        let refused = parse_callback(
            &get("/callback?error=access_denied&error_description=No%20thanks&state=s1"),
            "s1",
        );
        assert_eq!(
            refused,
            Callback::Failed("The sign-in was refused: access_denied: No thanks".into())
        );
    }

    #[test]
    fn an_answer_for_another_sign_in_is_never_accepted() {
        let get = |target: &str| format!("GET {target} HTTP/1.1\r\n\r\n");
        for target in [
            "/callback?code=abc&state=other",
            "/callback?code=abc",
            "/callback?error=x",
        ] {
            assert!(
                matches!(parse_callback(&get(target), "s1"), Callback::Failed(_)),
                "{target}"
            );
        }
        assert!(matches!(
            parse_callback(&get("/callback?state=s1"), "s1"),
            Callback::Failed(_)
        ));
    }

    #[test]
    fn reads_the_token_answer() {
        let tokens = read_token_reply(
            r#"{"access_token":"a","token_type":"Bearer","refresh_token":"r","expires_in":3600,"scope":"x y"}"#,
        )
        .unwrap();
        assert_eq!(
            tokens,
            TokenSet {
                access_token: "a".into(),
                refresh_token: Some("r".into()),
                expires_in: Some(3600),
                scope: Some("x y".into())
            }
        );
        assert!(read_token_reply(r#"{"access_token":"a"}"#).is_ok());
        assert!(read_token_reply(r#"{"access_token":"a","token_type":"bearer"}"#).is_ok());
        assert!(read_token_reply(r#"{"token_type":"Bearer"}"#).is_err());
        assert!(read_token_reply(r#"{"access_token":""}"#).is_err());
        assert!(read_token_reply("nope").is_err());
        assert!(
            read_token_reply(r#"{"access_token":"a","token_type":"mac"}"#)
                .unwrap_err()
                .contains("mac")
        );
    }

    #[test]
    fn describes_what_an_authorization_server_refused() {
        let text = describe_refusal(
            "The token endpoint",
            400,
            r#"{"error":"invalid_grant","error_description":"code expired"}"#,
        );
        assert_eq!(
            text,
            "The token endpoint answered HTTP 400: invalid_grant: code expired"
        );
        assert_eq!(describe_refusal("X", 500, ""), "X answered HTTP 500");
        assert_eq!(
            describe_refusal("X", 502, "bad gateway"),
            "X answered HTTP 502: bad gateway"
        );
    }

    #[tokio::test]
    async fn waits_past_other_requests_for_the_redirect() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let client = Client::new();
        let browser = tokio::spawn(async move {
            let base = format!("http://127.0.0.1:{port}");
            let icon = client
                .get(format!("{base}/favicon.ico"))
                .send()
                .await
                .unwrap();
            assert_eq!(icon.status().as_u16(), 404);
            let done = client
                .get(format!("{base}/callback?code=the-code&state=s"))
                .send()
                .await
                .unwrap();
            assert_eq!(done.status().as_u16(), 200);
            done.text().await.unwrap()
        });
        let code = wait_for_callback(&listener, "s", Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(code, "the-code");
        assert!(browser.await.unwrap().contains("Signed in"));
    }

    #[tokio::test]
    async fn a_failed_sign_in_ends_the_wait_and_the_page_is_escaped() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let browser = tokio::spawn(async move {
            Client::new()
                .get(format!(
                    "http://127.0.0.1:{port}/callback?error=%3Cb%3Ex&state=s"
                ))
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap()
        });
        let error = wait_for_callback(&listener, "s", Duration::from_secs(5))
            .await
            .unwrap_err();
        assert!(error.contains("<b>x"), "{error}");
        let page = browser.await.unwrap();
        assert!(
            page.contains("&lt;b&gt;x") && !page.contains("<b>x"),
            "{page}"
        );
    }

    #[tokio::test]
    async fn gives_up_when_nobody_comes_back() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let error = wait_for_callback(&listener, "s", Duration::from_millis(100))
            .await
            .unwrap_err();
        assert!(error.contains("Timed out"), "{error}");
    }

    /// An authorization server that registers clients and checks the code exchange the way a real one does:
    /// the verifier must hash to the challenge in the authorization request, and the redirect address must be the
    /// registered one.
    struct Provider {
        base: String,
        seen_challenge: Arc<Mutex<Option<String>>>,
    }

    async fn provider(registration: bool, token_status: u16) -> Provider {
        let seen_challenge: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let registered: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let (challenge, redirect) = (Arc::clone(&seen_challenge), Arc::clone(&registered));
        let base = serve(move |method, path, body| match (method, path) {
            ("POST", "/register") if registration => {
                let json: serde_json::Value = serde_json::from_str(body).unwrap();
                assert_eq!(json["token_endpoint_auth_method"], "none");
                *redirect.lock().unwrap() = json["redirect_uris"][0].as_str().map(str::to_string);
                (201, r#"{"client_id":"client-1"}"#.to_string())
            }
            ("POST", "/token") => {
                let f = form(body);
                assert_eq!(f["grant_type"], "authorization_code");
                assert_eq!(f["client_id"], "client-1");
                assert_eq!(f["code"], "the-code");
                assert!(f["resource"].ends_with("/mcp"), "{f:?}");
                assert_eq!(Some(f["redirect_uri"].clone()), *redirect.lock().unwrap());
                let expected = challenge.lock().unwrap().clone().unwrap();
                assert_eq!(pkce_challenge(&f["code_verifier"]), expected);
                if token_status == 200 {
                    (200, r#"{"access_token":"tok","token_type":"Bearer","refresh_token":"ref","expires_in":60}"#.to_string())
                } else {
                    (token_status, r#"{"error":"invalid_grant","error_description":"nope"}"#.to_string())
                }
            }
            _ => (404, String::new()),
        })
        .await;
        Provider {
            base,
            seen_challenge,
        }
    }

    fn discovery(p: &Provider, registration: bool) -> Discovery {
        let at = |path: &str| Url::parse(&format!("{}{path}", p.base)).unwrap();
        Discovery {
            auth_server: AuthServer {
                issuer: p.base.clone(),
                authorization_endpoint: at("/authorize"),
                token_endpoint: at("/token"),
                registration_endpoint: registration.then(|| at("/register")),
                scopes_supported: vec![],
            },
            scope: Some("read".into()),
        }
    }

    /// Plays the browser: reads the authorization address and sends the user "back" with a code.
    fn browser(seen: Arc<Mutex<Option<String>>>) -> impl FnOnce(&Url) -> Result<(), String> {
        move |url: &Url| {
            let q: HashMap<_, _> = url.query_pairs().into_owned().collect();
            assert_eq!(q["scope"], "read");
            *seen.lock().unwrap() = Some(q["code_challenge"].clone());
            let back = format!("{}?code=the-code&state={}", q["redirect_uri"], q["state"]);
            tokio::spawn(async move {
                let _ = Client::new().get(back).send().await;
            });
            Ok(())
        }
    }

    #[tokio::test]
    async fn signs_in_end_to_end_with_pkce() {
        let p = provider(true, 200).await;
        let server = Url::parse("https://api.test/mcp").unwrap();
        let tokens = sign_in(
            &Client::new(),
            &server,
            &discovery(&p, true),
            Duration::from_secs(10),
            browser(Arc::clone(&p.seen_challenge)),
        )
        .await
        .unwrap();
        assert_eq!(tokens.tokens.access_token, "tok");
        assert_eq!(tokens.tokens.refresh_token.as_deref(), Some("ref"));
        assert_eq!(tokens.tokens.expires_in, Some(60));
        assert_eq!(tokens.registration.client_id, "client-1");
        assert_eq!(tokens.resource.as_str(), "https://api.test/mcp");
    }

    #[tokio::test]
    async fn a_server_that_will_not_register_clients_is_reported_before_the_browser_opens() {
        let p = provider(false, 200).await;
        let server = Url::parse("https://api.test/mcp").unwrap();
        let error = sign_in(
            &Client::new(),
            &server,
            &discovery(&p, false),
            Duration::from_secs(5),
            |_| panic!("the browser must not open"),
        )
        .await
        .unwrap_err();
        assert!(error.contains("register themselves"), "{error}");
    }

    #[tokio::test]
    async fn a_refused_code_exchange_says_what_the_server_said() {
        let p = provider(true, 400).await;
        let server = Url::parse("https://api.test/mcp").unwrap();
        let error = sign_in(
            &Client::new(),
            &server,
            &discovery(&p, true),
            Duration::from_secs(10),
            browser(Arc::clone(&p.seen_challenge)),
        )
        .await
        .unwrap_err();
        assert!(error.contains("invalid_grant: nope"), "{error}");
    }

    #[tokio::test]
    async fn a_browser_that_cannot_open_is_reported() {
        let p = provider(true, 200).await;
        let server = Url::parse("https://api.test/mcp").unwrap();
        let error = sign_in(
            &Client::new(),
            &server,
            &discovery(&p, true),
            Duration::from_secs(5),
            |_| Err("no browser".to_string()),
        )
        .await
        .unwrap_err();
        assert_eq!(error, "Could not open the browser to sign in: no browser");
    }
}
