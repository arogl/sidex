//! OAuth sign-in for remote MCP servers, step 1: finding out where to sign in.
//!
//! A server that wants OAuth answers a request with `401` and a `WWW-Authenticate: Bearer` challenge. Following the
//! MCP authorization spec, the client then
//!
//! 1. reads the challenge ([`parse_challenge`]), which may name the server's *protected resource metadata*
//!    (RFC 9728);
//! 2. fetches that metadata to learn which authorization server issues tokens for it;
//! 3. fetches the authorization server's metadata (RFC 8414, or `OpenID` Connect discovery) to learn its
//!    authorization, token and registration endpoints.
//!
//! [`discover`] does all three and returns what a sign-in needs. Registering a client, the browser sign-in and the
//! token exchange build on it in later steps.

use reqwest::{Client, Url};
use serde::Deserialize;
use serde_json::Value;
use tokio::time::{timeout, Duration};

const FETCH_TIMEOUT: Duration = Duration::from_secs(15);
/// A metadata document is a few hundred bytes; anything bigger is not one.
const MAX_METADATA_BYTES: usize = 256 * 1024;

/// What a `WWW-Authenticate: Bearer` challenge tells the client.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Challenge {
    /// Where the server's protected resource metadata is.
    pub resource_metadata: Option<String>,
    /// The scopes the server asks for.
    pub scope: Option<String>,
    /// For example `invalid_token` when a token was sent and refused.
    pub error: Option<String>,
}

/// Reads the first `Bearer` challenge out of the values of the `WWW-Authenticate` header(s). Other schemes (Basic,
/// Digest) are skipped. Parameters may be quoted strings (with `\"` escapes) or plain tokens.
pub fn parse_challenge<'a>(values: impl IntoIterator<Item = &'a str>) -> Option<Challenge> {
    for value in values {
        let Some(rest) = strip_scheme(value, "bearer") else {
            continue;
        };
        let mut challenge = Challenge::default();
        for (key, val) in parse_params(rest) {
            match key.as_str() {
                "resource_metadata" => challenge.resource_metadata = Some(val),
                "scope" => challenge.scope = Some(val),
                "error" => challenge.error = Some(val),
                _ => {}
            }
        }
        return Some(challenge);
    }
    None
}

/// The text after `scheme` when `value` starts with that scheme, ignoring case.
fn strip_scheme<'a>(value: &'a str, scheme: &str) -> Option<&'a str> {
    let value = value.trim_start();
    let head = value.get(..scheme.len())?;
    if !head.eq_ignore_ascii_case(scheme) {
        return None;
    }
    let rest = &value[scheme.len()..];
    (rest.is_empty() || rest.starts_with(char::is_whitespace)).then_some(rest.trim_start())
}

/// `key=value, key="quoted value"` pairs, keys lowercased.
fn parse_params(text: &str) -> Vec<(String, String)> {
    let mut params = Vec::new();
    let mut chars = text.chars().peekable();
    loop {
        while matches!(chars.peek(), Some(c) if c.is_whitespace() || *c == ',') {
            chars.next();
        }
        let mut key = String::new();
        while let Some(&c) = chars.peek() {
            if c == '=' || c == ',' || c.is_whitespace() {
                break;
            }
            key.push(c);
            chars.next();
        }
        if key.is_empty() {
            break;
        }
        if chars.peek() != Some(&'=') {
            continue; // a bare word, not a parameter
        }
        chars.next();
        let mut value = String::new();
        if chars.peek() == Some(&'"') {
            chars.next();
            while let Some(c) = chars.next() {
                match c {
                    '\\' => {
                        if let Some(escaped) = chars.next() {
                            value.push(escaped);
                        }
                    }
                    '"' => break,
                    other => value.push(other),
                }
            }
        } else {
            while let Some(&c) = chars.peek() {
                if c == ',' || c.is_whitespace() {
                    break;
                }
                value.push(c);
                chars.next();
            }
        }
        params.push((key.to_ascii_lowercase(), value));
    }
    params
}

/// Where the authorization server for a protected resource is, as its metadata says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthServer {
    pub issuer: String,
    pub authorization_endpoint: Url,
    pub token_endpoint: Url,
    /// Where a client can register itself (RFC 7591); servers without it need a client id set up by hand.
    pub registration_endpoint: Option<Url>,
    pub scopes_supported: Vec<String>,
}

/// What a sign-in needs to know about a server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Discovery {
    pub auth_server: AuthServer,
    /// The scope the server's challenge asked for, else all the scopes its metadata lists.
    pub scope: Option<String>,
}

#[derive(Deserialize)]
struct ResourceMetadata {
    #[serde(default)]
    authorization_servers: Vec<String>,
    #[serde(default)]
    scopes_supported: Vec<String>,
}

#[derive(Deserialize)]
struct ServerMetadata {
    issuer: Option<String>,
    authorization_endpoint: Option<String>,
    token_endpoint: Option<String>,
    registration_endpoint: Option<String>,
    #[serde(default)]
    scopes_supported: Vec<String>,
    code_challenge_methods_supported: Option<Vec<String>>,
}

/// A URL the client may fetch or send the user to: `https`, or `http` for a server on this computer.
pub fn is_allowed_url(url: &Url) -> bool {
    match url.scheme() {
        "https" => true,
        "http" => matches!(
            url.host_str(),
            Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
        ),
        _ => false,
    }
}

fn allowed(what: &str, raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|_| format!("The {what} '{raw}' is not a valid URL"))?;
    if is_allowed_url(&url) {
        Ok(url)
    } else {
        Err(format!("The {what} must use https (got '{raw}')"))
    }
}

/// `{origin}{well_known}{path}`: how RFC 9728 and RFC 8414 put the well-known part in front of the path.
fn well_known(base: &Url, name: &str) -> Url {
    let path = base.path().trim_end_matches('/');
    let mut url = base.clone();
    url.set_query(None);
    url.set_fragment(None);
    url.set_path(&format!("/.well-known/{name}{path}"));
    url
}

/// Where a server's protected resource metadata may be, most specific first.
pub fn resource_metadata_urls(server: &Url, challenge: &Challenge) -> Vec<String> {
    let mut urls = Vec::new();
    if let Some(named) = &challenge.resource_metadata {
        urls.push(named.clone());
    }
    urls.push(well_known(server, "oauth-protected-resource").to_string());
    let mut root = server.clone();
    root.set_path("/");
    urls.push(well_known(&root, "oauth-protected-resource").to_string());
    urls.dedup();
    urls
}

/// Where an authorization server's metadata may be, in the order the MCP spec gives.
pub fn server_metadata_urls(issuer: &Url) -> Vec<String> {
    let path = issuer.path().trim_end_matches('/').to_string();
    let mut urls = Vec::new();
    for name in ["oauth-authorization-server", "openid-configuration"] {
        urls.push(well_known(issuer, name).to_string());
    }
    if !path.is_empty() {
        let mut url = issuer.clone();
        url.set_query(None);
        url.set_fragment(None);
        url.set_path(&format!("{path}/.well-known/openid-configuration"));
        urls.push(url.to_string());
    }
    urls.dedup();
    urls
}

/// Checks and reads an authorization server's metadata document.
fn read_server_metadata(document: &str) -> Result<AuthServer, String> {
    let metadata: ServerMetadata = serde_json::from_str(document)
        .map_err(|_| "The authorization server's metadata is not valid JSON".to_string())?;
    let authorization = metadata
        .authorization_endpoint
        .ok_or("The authorization server's metadata has no authorization_endpoint")?;
    let token = metadata
        .token_endpoint
        .ok_or("The authorization server's metadata has no token_endpoint")?;
    if let Some(methods) = &metadata.code_challenge_methods_supported {
        if !methods.iter().any(|m| m == "S256") {
            return Err(
                "The authorization server does not support PKCE with S256, which sign-in needs"
                    .to_string(),
            );
        }
    }
    Ok(AuthServer {
        issuer: metadata.issuer.unwrap_or_default(),
        authorization_endpoint: allowed("authorization endpoint", &authorization)?,
        token_endpoint: allowed("token endpoint", &token)?,
        registration_endpoint: metadata
            .registration_endpoint
            .map(|r| allowed("registration endpoint", &r))
            .transpose()?,
        scopes_supported: metadata.scopes_supported,
    })
}

/// Fetches a JSON document, refusing a response that is an error or too large to be a metadata document.
async fn fetch(client: &Client, url: &str) -> Result<String, String> {
    let url = allowed("metadata address", url)?;
    let response = timeout(
        FETCH_TIMEOUT,
        client.get(url).header("accept", "application/json").send(),
    )
    .await
    .map_err(|_| "Timed out fetching OAuth metadata".to_string())?
    .map_err(|e| format!("Could not fetch OAuth metadata: {}", e.without_url()))?;
    if !response.status().is_success() {
        return Err(format!(
            "OAuth metadata answered HTTP {}",
            response.status()
        ));
    }
    let body = timeout(FETCH_TIMEOUT, response.bytes())
        .await
        .map_err(|_| "Timed out reading OAuth metadata".to_string())?
        .map_err(|e| format!("Could not read OAuth metadata: {}", e.without_url()))?;
    if body.len() > MAX_METADATA_BYTES {
        return Err("OAuth metadata is too large".to_string());
    }
    String::from_utf8(body.to_vec()).map_err(|_| "OAuth metadata is not text".to_string())
}

/// The first of `urls` that holds a usable document, or why none did.
async fn first_document<T>(
    client: &Client,
    urls: &[String],
    read: impl Fn(&str) -> Result<T, String>,
) -> Result<T, String> {
    let mut last = "no address to try".to_string();
    for url in urls {
        match fetch(client, url).await.and_then(|doc| read(&doc)) {
            Ok(found) => return Ok(found),
            Err(e) => last = e,
        }
    }
    Err(last)
}

fn read_resource_metadata(document: &str) -> Result<ResourceMetadata, String> {
    serde_json::from_str::<Value>(document)
        .ok()
        .and_then(|v| serde_json::from_value(v).ok())
        .ok_or_else(|| "The server's protected resource metadata is not valid".to_string())
}

/// Finds where to sign in to `server` after it answered with `challenge`.
///
/// The server's protected resource metadata names its authorization server. A server that has none (the earlier
/// form of the spec) is its own authorization server.
pub async fn discover(
    client: &Client,
    server: &Url,
    challenge: &Challenge,
) -> Result<Discovery, String> {
    let resource = first_document(
        client,
        &resource_metadata_urls(server, challenge),
        read_resource_metadata,
    )
    .await
    .ok();
    let issuer = if let Some(named) = resource
        .as_ref()
        .and_then(|r| r.authorization_servers.first())
    {
        allowed("authorization server", named)?
    } else {
        let mut origin = server.clone();
        origin.set_path("/");
        origin.set_query(None);
        origin
    };
    let auth_server = first_document(client, &server_metadata_urls(&issuer), read_server_metadata)
        .await
        .map_err(|e| format!("Could not find where to sign in: {e}"))?;
    let scope = challenge.scope.clone().or_else(|| {
        let scopes = resource
            .as_ref()
            .map(|r| r.scopes_supported.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| auth_server.scopes_supported.clone());
        (!scopes.is_empty()).then(|| scopes.join(" "))
    });
    Ok(Discovery { auth_server, scope })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn challenge_of(header: &str) -> Option<Challenge> {
        parse_challenge([header])
    }

    #[test]
    fn reads_the_parameters_of_a_bearer_challenge() {
        let c = challenge_of(
            r#"Bearer realm="mcp", resource_metadata="https://a.test/.well-known/oauth-protected-resource", scope="read write", error=invalid_token"#,
        )
        .unwrap();
        assert_eq!(
            c.resource_metadata.as_deref(),
            Some("https://a.test/.well-known/oauth-protected-resource")
        );
        assert_eq!(c.scope.as_deref(), Some("read write"));
        assert_eq!(c.error.as_deref(), Some("invalid_token"));
    }

    #[test]
    fn the_scheme_is_matched_ignoring_case_and_other_schemes_are_skipped() {
        assert!(challenge_of("BEARER").is_some());
        assert_eq!(challenge_of("bearer").unwrap(), Challenge::default());
        assert!(challenge_of(r#"Basic realm="x""#).is_none());
        assert!(challenge_of("Bearerish a=b").is_none());
        let both = parse_challenge([r#"Basic realm="x""#, r#"Bearer scope="s""#]).unwrap();
        assert_eq!(both.scope.as_deref(), Some("s"));
        assert!(parse_challenge(std::iter::empty::<&str>()).is_none());
    }

    #[test]
    fn quoted_values_keep_commas_and_escapes() {
        let c = challenge_of(r#"Bearer scope="a,b \"c\"", error="x""#).unwrap();
        assert_eq!(c.scope.as_deref(), Some(r#"a,b "c""#));
        assert_eq!(c.error.as_deref(), Some("x"));
    }

    #[test]
    fn only_https_or_a_server_on_this_computer_is_allowed() {
        for ok in [
            "https://a.test/x",
            "http://localhost:8080/x",
            "http://127.0.0.1/x",
        ] {
            assert!(is_allowed_url(&Url::parse(ok).unwrap()), "{ok}");
        }
        for bad in ["http://a.test/x", "ftp://a.test/x", "file:///etc/passwd"] {
            assert!(!is_allowed_url(&Url::parse(bad).unwrap()), "{bad}");
        }
    }

    #[test]
    fn metadata_addresses_put_the_well_known_part_before_the_path() {
        let server = Url::parse("https://api.test/v1/mcp?x=1").unwrap();
        let urls = resource_metadata_urls(
            &server,
            &Challenge {
                resource_metadata: Some("https://api.test/named".into()),
                ..Challenge::default()
            },
        );
        assert_eq!(
            urls,
            [
                "https://api.test/named",
                "https://api.test/.well-known/oauth-protected-resource/v1/mcp",
                "https://api.test/.well-known/oauth-protected-resource",
            ]
        );
        let issuer = Url::parse("https://auth.test/tenant").unwrap();
        assert_eq!(
            server_metadata_urls(&issuer),
            [
                "https://auth.test/.well-known/oauth-authorization-server/tenant",
                "https://auth.test/.well-known/openid-configuration/tenant",
                "https://auth.test/tenant/.well-known/openid-configuration",
            ]
        );
        let bare = Url::parse("https://auth.test").unwrap();
        assert_eq!(
            server_metadata_urls(&bare),
            [
                "https://auth.test/.well-known/oauth-authorization-server",
                "https://auth.test/.well-known/openid-configuration",
            ]
        );
    }

    #[test]
    fn server_metadata_needs_both_endpoints_and_pkce() {
        let good = r#"{"issuer":"https://a.test","authorization_endpoint":"https://a.test/auth","token_endpoint":"https://a.test/token","registration_endpoint":"https://a.test/register","scopes_supported":["x"]}"#;
        let server = read_server_metadata(good).unwrap();
        assert_eq!(server.token_endpoint.as_str(), "https://a.test/token");
        assert!(server.registration_endpoint.is_some());
        assert!(read_server_metadata("nope").is_err());
        assert!(read_server_metadata(r#"{"token_endpoint":"https://a.test/t"}"#).is_err());
        assert!(read_server_metadata(r#"{"authorization_endpoint":"https://a.test/a"}"#).is_err());
        let plain = r#"{"authorization_endpoint":"https://a.test/a","token_endpoint":"https://a.test/t","code_challenge_methods_supported":["plain"]}"#;
        assert!(read_server_metadata(plain).unwrap_err().contains("S256"));
        let insecure =
            r#"{"authorization_endpoint":"http://a.test/a","token_endpoint":"https://a.test/t"}"#;
        assert!(read_server_metadata(insecure)
            .unwrap_err()
            .contains("https"));
    }

    /// A server on this computer that answers each GET with the document for its path (200) or a 404 and records
    /// the paths it was asked for. `documents` is given the server's own address, so a document can name it.
    async fn metadata_server(
        documents: impl FnOnce(&str) -> HashMap<String, String>,
    ) -> (String, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let documents = std::sync::Arc::new(documents(&base));
        let asked = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = asked.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    return;
                };
                let documents = documents.clone();
                let log = log.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let request = String::from_utf8_lossy(&buf[..n]).to_string();
                    let path = request.split_whitespace().nth(1).unwrap_or("/").to_string();
                    log.lock().unwrap().push(path.clone());
                    let (status, body) = match documents.get(&path) {
                        Some(doc) => ("200 OK", doc.clone()),
                        None => ("404 Not Found", String::new()),
                    };
                    let reply = format!(
                        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = sock.write_all(reply.as_bytes()).await;
                });
            }
        });
        (base, asked)
    }

    fn auth_document(base: &str) -> String {
        format!(
            r#"{{"issuer":"{base}","authorization_endpoint":"{base}/authorize","token_endpoint":"{base}/token","registration_endpoint":"{base}/register","scopes_supported":["mcp"]}}"#
        )
    }

    fn one_document(path: &str, document: String) -> HashMap<String, String> {
        HashMap::from([(path.to_string(), document)])
    }

    #[tokio::test]
    async fn follows_the_resource_metadata_to_the_authorization_server() {
        let (auth, auth_asked) = metadata_server(|base| {
            one_document(
                "/.well-known/oauth-authorization-server",
                auth_document(base),
            )
        })
        .await;
        let (resource, _) = metadata_server(|_| {
            one_document(
                "/.well-known/oauth-protected-resource/mcp",
                format!(r#"{{"authorization_servers":["{auth}"],"scopes_supported":["files"]}}"#),
            )
        })
        .await;
        let server = Url::parse(&format!("{resource}/mcp")).unwrap();

        let found = discover(&Client::new(), &server, &Challenge::default())
            .await
            .unwrap();
        assert_eq!(
            found.auth_server.token_endpoint.as_str(),
            format!("{auth}/token")
        );
        assert_eq!(
            found
                .auth_server
                .registration_endpoint
                .as_ref()
                .map(Url::as_str),
            Some(format!("{auth}/register").as_str())
        );
        assert_eq!(
            found.scope.as_deref(),
            Some("files"),
            "the resource's scopes come first"
        );
        assert_eq!(
            auth_asked.lock().unwrap().as_slice(),
            ["/.well-known/oauth-authorization-server"]
        );
    }

    #[tokio::test]
    async fn a_server_without_resource_metadata_is_its_own_authorization_server() {
        let (base, _) = metadata_server(|base| {
            one_document(
                "/.well-known/oauth-authorization-server",
                auth_document(base),
            )
        })
        .await;
        let server = Url::parse(&format!("{base}/mcp")).unwrap();
        let client = Client::new();

        let found = discover(&client, &server, &Challenge::default())
            .await
            .unwrap();
        assert_eq!(
            found.auth_server.authorization_endpoint.as_str(),
            format!("{base}/authorize")
        );
        assert_eq!(
            found.scope.as_deref(),
            Some("mcp"),
            "falls back to the scopes the server lists"
        );

        let asked_for = Challenge {
            scope: Some("files:read".into()),
            ..Challenge::default()
        };
        let found = discover(&client, &server, &asked_for).await.unwrap();
        assert_eq!(
            found.scope.as_deref(),
            Some("files:read"),
            "the challenge's scope wins"
        );
    }

    #[tokio::test]
    async fn the_address_in_the_challenge_is_tried_first() {
        let (auth, _) = metadata_server(|base| {
            one_document("/.well-known/openid-configuration", auth_document(base))
        })
        .await;
        let (resource, asked) = metadata_server(|_| {
            one_document(
                "/custom/metadata",
                format!(r#"{{"authorization_servers":["{auth}"]}}"#),
            )
        })
        .await;
        let server = Url::parse(&format!("{resource}/mcp")).unwrap();
        let challenge = Challenge {
            resource_metadata: Some(format!("{resource}/custom/metadata")),
            ..Challenge::default()
        };
        let found = discover(&Client::new(), &server, &challenge).await.unwrap();
        assert_eq!(
            found.auth_server.token_endpoint.as_str(),
            format!("{auth}/token")
        );
        assert_eq!(asked.lock().unwrap().as_slice(), ["/custom/metadata"]);
    }

    #[tokio::test]
    async fn says_so_when_there_is_nowhere_to_sign_in() {
        let (base, asked) = metadata_server(|_| HashMap::new()).await;
        let server = Url::parse(&format!("{base}/mcp")).unwrap();
        let error = discover(&Client::new(), &server, &Challenge::default())
            .await
            .unwrap_err();
        assert!(
            error.starts_with("Could not find where to sign in"),
            "{error}"
        );
        assert!(!asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn refuses_an_authorization_server_that_is_not_https() {
        let (resource, _) = metadata_server(|_| {
            one_document(
                "/.well-known/oauth-protected-resource/mcp",
                r#"{"authorization_servers":["http://auth.example.com"]}"#.to_string(),
            )
        })
        .await;
        let server = Url::parse(&format!("{resource}/mcp")).unwrap();
        let error = discover(&Client::new(), &server, &Challenge::default())
            .await
            .unwrap_err();
        assert!(error.contains("https"), "{error}");
    }
}
