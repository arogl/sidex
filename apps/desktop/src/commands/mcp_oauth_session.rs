//! OAuth sign-in for remote MCP servers, step 3: keeping the sign-in and using it.
//!
//! A [`Session`] is what a sign-in leaves behind: the tokens, plus what a refresh needs (the client id, the token
//! endpoint and the server the tokens are for). It is kept in secret storage under one key per server, so it
//! survives a restart, and in memory while the app runs.
//!
//! A session only ever goes to the server it was made for: if the address in `mcp.json` changes, the saved
//! session no longer applies.

use super::mcp_oauth_flow::{redacted, refresh_tokens, Registration, SignedIn};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use sidex_auth::SecretStorage;
use std::time::{SystemTime, UNIX_EPOCH};

/// A token with less than this left is renewed before it is used.
const RENEW_BEFORE_EXPIRY_SECS: u64 = 60;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    /// The server these tokens are for, as it is addressed in `mcp.json` (without a fragment).
    pub resource: String,
    pub client_id: String,
    pub client_secret: Option<String>,
    pub token_endpoint: String,
    pub access_token: String,
    pub refresh_token: Option<String>,
    /// When the access token stops working (seconds since 1970), if the server said.
    pub expires_at: Option<u64>,
    pub scope: Option<String>,
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("resource", &self.resource)
            .field("client_id", &self.client_id)
            .field(
                "client_secret",
                &format_args!("{}", redacted(self.client_secret.as_ref())),
            )
            .field("access_token", &"<redacted>")
            .field(
                "refresh_token",
                &format_args!("{}", redacted(self.refresh_token.as_ref())),
            )
            .field("expires_at", &self.expires_at)
            .finish_non_exhaustive()
    }
}

pub fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Where a server's session is kept in secret storage.
pub fn secret_key(server: &str) -> String {
    format!("sidex.mcp.oauth|{server}")
}

impl Session {
    pub fn new(signed_in: SignedIn, token_endpoint: &Url, now: u64) -> Self {
        let SignedIn {
            tokens,
            registration,
            resource,
        } = signed_in;
        Self {
            resource: resource.to_string(),
            client_id: registration.client_id,
            client_secret: registration.client_secret,
            token_endpoint: token_endpoint.to_string(),
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            expires_at: tokens.expires_in.map(|s| now + s),
            scope: tokens.scope,
        }
    }

    /// Whether this session is for the server at `resource`.
    pub fn is_for(&self, resource: &Url) -> bool {
        self.resource == resource.as_str()
    }

    /// Whether the access token has run out or is about to.
    pub fn needs_renewal(&self, now: u64) -> bool {
        self.expires_at
            .is_some_and(|at| now + RENEW_BEFORE_EXPIRY_SECS >= at)
    }

    pub fn can_renew(&self) -> bool {
        self.refresh_token.is_some()
    }

    /// The session after trading the refresh token for new tokens.
    pub async fn renewed(&self, client: &Client, now: u64) -> Result<Self, String> {
        let refresh = self
            .refresh_token
            .as_deref()
            .ok_or("The sign-in has expired and cannot be renewed; sign in again")?;
        let endpoint = Url::parse(&self.token_endpoint)
            .map_err(|_| "The saved sign-in has no valid token address".to_string())?;
        let resource = Url::parse(&self.resource)
            .map_err(|_| "The saved sign-in has no valid server address".to_string())?;
        let registration = Registration {
            client_id: self.client_id.clone(),
            client_secret: self.client_secret.clone(),
        };
        let tokens = refresh_tokens(client, &endpoint, &registration, refresh, &resource).await?;
        Ok(Self {
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            expires_at: tokens.expires_in.map(|s| now + s),
            scope: tokens.scope.or_else(|| self.scope.clone()),
            ..self.clone()
        })
    }
}

/// Reads a saved session. One that cannot be read is treated as none, so the user is asked to sign in again.
pub fn load(store: &SecretStorage, server: &str) -> Option<Session> {
    let text = store.get(&secret_key(server)).ok().flatten()?;
    serde_json::from_str(&text).ok()
}

pub fn save(store: &SecretStorage, server: &str, session: &Session) -> Result<(), String> {
    let text = serde_json::to_string(session).map_err(|e| e.to_string())?;
    store
        .set(&secret_key(server), &text)
        .map_err(|e| format!("Could not save the sign-in: {e}"))
}

pub fn forget(store: &SecretStorage, server: &str) -> Result<(), String> {
    store
        .delete(&secret_key(server))
        .map_err(|e| format!("Could not remove the saved sign-in: {e}"))
}

/// Adds `Authorization: Bearer …` to `headers` unless the user already set an `Authorization` header: what is
/// written in `mcp.json` wins.
pub fn with_bearer(
    headers: &std::collections::HashMap<String, String>,
    access_token: &str,
) -> std::collections::HashMap<String, String> {
    let mut headers = headers.clone();
    if !headers
        .keys()
        .any(|k| k.eq_ignore_ascii_case("authorization"))
    {
        headers.insert(
            "Authorization".to_string(),
            format!("Bearer {access_token}"),
        );
    }
    headers
}

#[cfg(test)]
mod tests {
    use super::super::mcp_oauth_flow::testing::{form, serve};
    use super::super::mcp_oauth_flow::TokenSet;
    use super::*;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    fn session(expires_at: Option<u64>, refresh: bool, endpoint: &str) -> Session {
        Session {
            resource: "https://api.test/mcp".into(),
            client_id: "client-1".into(),
            client_secret: None,
            token_endpoint: endpoint.into(),
            access_token: "old".into(),
            refresh_token: refresh.then(|| "refresh-1".to_string()),
            expires_at,
            scope: Some("read".into()),
        }
    }

    fn temp_store(tag: &str) -> (SecretStorage, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("sidex-oauth-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = SecretStorage::open(dir.join("state.vscdb")).unwrap();
        (store, dir)
    }

    #[test]
    fn secrets_do_not_show_in_debug_output() {
        let mut s = session(None, true, "x");
        s.access_token = "super-secret-token".into();
        s.client_secret = Some("super-secret-client".into());
        let text = format!("{s:?}");
        assert!(
            !text.contains("super-secret") && !text.contains("refresh-1"),
            "{text}"
        );
    }

    #[test]
    fn a_session_is_made_from_a_sign_in() {
        let signed = SignedIn {
            tokens: TokenSet {
                access_token: "a".into(),
                refresh_token: Some("r".into()),
                expires_in: Some(3600),
                scope: Some("s".into()),
            },
            registration: Registration {
                client_id: "c".into(),
                client_secret: Some("shh".into()),
            },
            resource: Url::parse("https://api.test/mcp").unwrap(),
        };
        let made = Session::new(
            signed,
            &Url::parse("https://auth.test/token").unwrap(),
            1000,
        );
        assert_eq!(made.expires_at, Some(4600));
        assert_eq!(made.token_endpoint, "https://auth.test/token");
        assert_eq!(made.client_secret.as_deref(), Some("shh"));
        assert!(made.is_for(&Url::parse("https://api.test/mcp").unwrap()));
        assert!(!made.is_for(&Url::parse("https://evil.test/mcp").unwrap()));
    }

    #[test]
    fn a_token_is_renewed_shortly_before_it_runs_out() {
        let s = session(Some(1000), true, "https://auth.test/token");
        assert!(!s.needs_renewal(900));
        assert!(s.needs_renewal(940));
        assert!(s.needs_renewal(1000));
        assert!(s.needs_renewal(5000));
        assert!(!session(None, true, "x").needs_renewal(u64::MAX / 2));
        assert!(s.can_renew());
        assert!(!session(Some(1), false, "x").can_renew());
    }

    #[test]
    fn the_session_is_saved_read_back_and_forgotten() {
        let (store, dir) = temp_store("roundtrip");
        let s = session(Some(5), true, "https://auth.test/token");
        assert_eq!(load(&store, "svc"), None);
        save(&store, "svc", &s).unwrap();
        assert_eq!(load(&store, "svc"), Some(s));
        assert_eq!(load(&store, "other"), None, "one key per server");
        forget(&store, "svc").unwrap();
        assert_eq!(load(&store, "svc"), None);
        store.set(&secret_key("bad"), "not json").unwrap();
        assert_eq!(
            load(&store, "bad"),
            None,
            "an unreadable session counts as none"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_header_written_in_mcp_json_beats_the_token() {
        let none = HashMap::new();
        assert_eq!(with_bearer(&none, "t")["Authorization"], "Bearer t");
        let own = HashMap::from([("authorization".to_string(), "Bearer mine".to_string())]);
        let kept = with_bearer(&own, "t");
        assert_eq!(kept.len(), 1);
        assert_eq!(kept["authorization"], "Bearer mine");
        let other = HashMap::from([("X-Key".to_string(), "k".to_string())]);
        assert_eq!(with_bearer(&other, "t").len(), 2);
    }

    #[tokio::test]
    async fn renewing_trades_the_refresh_token_and_keeps_it_when_none_comes_back() {
        let seen: Arc<Mutex<Vec<HashMap<String, String>>>> = Arc::new(Mutex::new(Vec::new()));
        let log = Arc::clone(&seen);
        let base = serve(move |method, path, body| {
            assert_eq!((method, path), ("POST", "/token"));
            log.lock().unwrap().push(form(body));
            (
                200,
                r#"{"access_token":"new","token_type":"Bearer","expires_in":120}"#.to_string(),
            )
        })
        .await;
        let s = session(Some(10), true, &format!("{base}/token"));
        let renewed = s.renewed(&Client::new(), 1000).await.unwrap();
        assert_eq!(renewed.access_token, "new");
        assert_eq!(renewed.refresh_token.as_deref(), Some("refresh-1"));
        assert_eq!(renewed.expires_at, Some(1120));
        assert_eq!(renewed.scope.as_deref(), Some("read"));
        assert_eq!(renewed.client_id, "client-1");
        let sent = seen.lock().unwrap();
        assert_eq!(sent[0]["grant_type"], "refresh_token");
        assert_eq!(sent[0]["refresh_token"], "refresh-1");
        assert_eq!(sent[0]["client_id"], "client-1");
        assert_eq!(sent[0]["resource"], "https://api.test/mcp");
    }

    #[tokio::test]
    async fn a_new_refresh_token_replaces_the_old_one() {
        let base = serve(|_, _, _| {
            (
                200,
                r#"{"access_token":"n","refresh_token":"refresh-2"}"#.to_string(),
            )
        })
        .await;
        let renewed = session(Some(10), true, &format!("{base}/token"))
            .renewed(&Client::new(), 0)
            .await
            .unwrap();
        assert_eq!(renewed.refresh_token.as_deref(), Some("refresh-2"));
        assert_eq!(renewed.expires_at, None);
    }

    #[tokio::test]
    async fn a_session_that_cannot_be_renewed_or_is_refused_says_so() {
        let none = session(Some(1), false, "https://auth.test/token");
        assert!(none
            .renewed(&Client::new(), 5)
            .await
            .unwrap_err()
            .contains("sign in again"));
        let base = serve(|_, _, _| {
            (
                400,
                r#"{"error":"invalid_grant","error_description":"revoked"}"#.to_string(),
            )
        })
        .await;
        let error = session(Some(1), true, &format!("{base}/token"))
            .renewed(&Client::new(), 5)
            .await
            .unwrap_err();
        assert!(error.contains("invalid_grant: revoked"), "{error}");
    }
}
