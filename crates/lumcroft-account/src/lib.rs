//! The Lumcroft account sign in and the session kept on this computer.
//!
//! The sign in is the same own email and password sign in that the web uses:
//! the Worker checks the password and starts a session. The window keeps the
//! session token in the platform secure store and sends it to the Worker as an
//! Authorization Bearer header. No cookie jar and no browser are involved.

use std::time::Duration;

use serde::{Deserialize, Serialize};

/// The address of the deployed Lumcroft service.
///
/// `PAGEFOLD_API_URL` can point a test or a local build at another service.
/// Without it the desktop window talks to the same deployed Worker as the site.
pub const DEFAULT_API_URL: &str = "https://pagefold-fetch.artemsakhnyuk33.workers.dev";

/// The sentence a page shows when the door is shut.
pub const SIGN_IN: &str = "Sign in to use Lumcroft. Your books are in your account.";

/// The sentence when the service cannot be reached from this computer.
pub const NOT_REACHED: &str = "Lumcroft cannot be reached. Check your connection and try again.";

/// The name of the session cookie the Worker sets on sign in.
pub const SESSION_COOKIE: &str = "pagefold_session";

/// The keychain entry that the desktop app uses: one service, one account name.
/// The old service name is kept so an account saved by the earlier Pagefold
/// build is still found.
pub const KEYCHAIN_SERVICE: &str = "dev.pagefold.app";
pub const KEYCHAIN_USER: &str = "account";

/// The account that is signed in on this computer.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Account {
    /// The user id. It owns every row of the shelf.
    pub user_id: String,
    /// The email of the account, when it is known.
    #[serde(default)]
    pub email: String,
    /// The session token from the Worker. It lives only in the secure store.
    #[serde(default)]
    pub session_token: Option<String>,
}

impl Account {
    /// The session token, or one plain sentence when it is missing.
    pub fn token(&self) -> Result<&str, String> {
        self.session_token
            .as_deref()
            .map(str::trim)
            .filter(|token| !token.is_empty())
            .ok_or_else(|| "Sign in again, so Lumcroft can renew your session.".to_string())
    }

    /// True when this account carries a usable session token.
    pub fn has_session(&self) -> bool {
        self.token().is_ok()
    }
}

/// The one value kept in the platform secure store.
///
/// The window stores account JSON through the system keychain. A test passes
/// its own store so the whole sign in, reopen and sign out path can run without
/// a keychain service.
pub trait SecretStore {
    fn read(&self) -> Option<String>;
    fn write(&self, text: &str) -> Result<(), String>;
    fn clear(&self);
}

/// Read the account that the desktop app keeps in the system keychain.
///
/// The terminal reads the same entry, so both front ends act for the same
/// account and reach the same shelf through the Lumcroft service.
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
pub fn keychain_account() -> Option<Account> {
    let entry = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER).ok()?;
    let text = entry.get_password().ok()?;
    let account: Account = serde_json::from_str(&text).ok()?;
    if account.has_session() {
        Some(account)
    } else {
        None
    }
}

/// Phones and other systems have no shared keychain entry for the desktop app.
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub fn keychain_account() -> Option<Account> {
    None
}

/// Read the account kept from the last run, when it has a session token.
pub fn stored_account(store: &dyn SecretStore) -> Option<Account> {
    let text = store.read()?;
    let account: Account = serde_json::from_str(&text).ok()?;
    if account.has_session() {
        Some(account)
    } else {
        None
    }
}

/// Keep the account in the platform secure store.
pub fn store_account(store: &dyn SecretStore, account: &Account) -> Result<(), String> {
    let text = serde_json::to_string(account)
        .map_err(|_| "Lumcroft could not save your sign in. Try again.".to_string())?;
    store.write(&text)
}

/// Forget the account in the platform secure store.
pub fn forget_account(store: &dyn SecretStore) {
    store.clear();
}

/// The address the window uses for the account service.
pub fn api_url() -> String {
    let configured = std::env::var("PAGEFOLD_API_URL")
        .unwrap_or_default()
        .trim()
        .trim_end_matches('/')
        .to_string();
    if configured.is_empty() {
        DEFAULT_API_URL.to_string()
    } else {
        configured
    }
}

/// Who the service says is signed in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionUser {
    pub user_id: String,
    pub email: String,
    /// The live `pagefold_users.is_admin` role from `/v1/auth/me`.
    pub is_admin: bool,
}

/// One answer of the Lumcroft service.
struct Reply {
    status: u16,
    body: serde_json::Value,
    cookies: Vec<String>,
}

impl Reply {
    /// The plain sentence in the answer, or the sentence the caller gave.
    fn sentence(&self, fallback: &str) -> String {
        self.body
            .get("error")
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                if fallback.is_empty() {
                    format!(
                        "The sign in answered {}. Try again in a moment.",
                        self.status
                    )
                } else {
                    fallback.to_string()
                }
            })
    }
}

/// The account API client for the window.
pub struct AuthClient {
    api: String,
    http: reqwest::blocking::Client,
}

impl AuthClient {
    /// Make a client for one service address.
    pub fn new(api: &str) -> Result<Self, String> {
        let api = api.trim().trim_end_matches('/').to_string();
        if api.is_empty() {
            return Err(
                "Lumcroft is not set up on this computer: PAGEFOLD_API_URL is not set.".to_string(),
            );
        }
        let http = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(45))
            .build()
            .map_err(|_| NOT_REACHED.to_string())?;
        Ok(Self { api, http })
    }

    /// Make a client for the deployed service, or the address in the environment.
    pub fn from_env() -> Result<Self, String> {
        Self::new(&api_url())
    }

    /// The address this client talks to.
    pub fn api(&self) -> &str {
        &self.api
    }

    fn send(
        &self,
        method: &str,
        path: &str,
        token: Option<&str>,
        body: Option<&serde_json::Value>,
    ) -> Result<Reply, String> {
        let url = format!("{}{}", self.api, path);
        let mut request = match method {
            "GET" => self.http.get(url),
            "POST" => self.http.post(url),
            "PUT" => self.http.put(url),
            "DELETE" => self.http.delete(url),
            other => return Err(format!("Lumcroft does not send {other} requests")),
        };
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        if let Some(body) = body {
            let text = serde_json::to_string(body)
                .map_err(|_| "The account request could not be sent.".to_string())?;
            request = request
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(text);
        }
        let response = request.send().map_err(|_| NOT_REACHED.to_string())?;
        let status = response.status().as_u16();
        let cookies = response
            .headers()
            .get_all(reqwest::header::SET_COOKIE)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .map(str::to_string)
            .collect();
        let text = response.text().map_err(|_| NOT_REACHED.to_string())?;
        let body = serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
        Ok(Reply {
            status,
            body,
            cookies,
        })
    }

    /// Sign in with email and password and return the new session.
    pub fn sign_in(&self, email: &str, password: &str) -> Result<Account, String> {
        let reply = self.send(
            "POST",
            "/v1/auth/login",
            None,
            Some(&serde_json::json!({
                "email": email.trim(),
                "password": password,
            })),
        )?;
        if reply.status != 200 {
            return Err(reply.sentence("The sign in did not work. Try again."));
        }
        let token = reply
            .cookies
            .iter()
            .find_map(|header| cookie_value(header, SESSION_COOKIE))
            .ok_or_else(|| "The sign in did not send a session. Try again.".to_string())?;
        let user = reply.body.get("user");
        let mut user_id = text_of(user.and_then(|value| value.get("id")));
        let mut email_value = text_of(user.and_then(|value| value.get("email")));
        if user_id.is_empty() {
            let checked = self
                .me(&token)?
                .ok_or_else(|| "The sign in did not name a user. Try again.".to_string())?;
            user_id = checked.user_id;
            if email_value.is_empty() {
                email_value = checked.email;
            }
        }
        if user_id.is_empty() {
            return Err("The sign in did not name a user. Try again.".to_string());
        }
        if email_value.is_empty() {
            email_value = email.trim().to_string();
        }
        Ok(Account {
            user_id,
            email: email_value,
            session_token: Some(token),
        })
    }

    /// Make an account and return the sentence to show.
    pub fn register(&self, email: &str, password: &str) -> Result<String, String> {
        let reply = self.send(
            "POST",
            "/v1/auth/register",
            None,
            Some(&serde_json::json!({
                "email": email.trim(),
                "password": password,
                "age_13": true,
            })),
        )?;
        if reply.status != 200 {
            return Err(reply.sentence("The account could not be made. Try again."));
        }
        Ok(reply
            .body
            .get("message")
            .and_then(|value| value.as_str())
            .filter(|text| !text.trim().is_empty())
            .unwrap_or("If that email is new, the account is ready. Sign in with your password.")
            .to_string())
    }

    /// End the session on the service. The local copy is forgotten by the caller.
    pub fn sign_out(&self, token: &str) -> Result<(), String> {
        let reply = self.send("POST", "/v1/auth/logout", Some(token), None)?;
        if reply.status != 200 {
            return Err(reply.sentence("The sign out did not work. Try again."));
        }
        Ok(())
    }

    /// Ask the service who the session belongs to. `None` means it has ended.
    pub fn me(&self, token: &str) -> Result<Option<SessionUser>, String> {
        let reply = self.send("GET", "/v1/auth/me", Some(token), None)?;
        match reply.status {
            200 => {
                let user = reply.body.get("user");
                let user_id = text_of(user.and_then(|value| value.get("id")));
                if user_id.is_empty() {
                    return Err("The sign in did not name a user. Try again.".to_string());
                }
                Ok(Some(SessionUser {
                    user_id,
                    email: text_of(user.and_then(|value| value.get("email"))),
                    is_admin: user
                        .and_then(|value| value.get("is_admin"))
                        .and_then(|value| value.as_bool())
                        .unwrap_or(false),
                }))
            }
            401 => Ok(None),
            _ => Err(reply.sentence("The sign in could not be checked. Try again.")),
        }
    }
}

/// The value of one cookie in a `Set-Cookie` header.
fn cookie_value(header: &str, name: &str) -> Option<String> {
    let first = header.split(';').next()?.trim();
    let (key, value) = first.split_once('=')?;
    if key.trim() != name {
        return None;
    }
    let value = value.trim();
    if value.is_empty() {
        None
    } else {
        Some(value.to_string())
    }
}

fn text_of(value: Option<&serde_json::Value>) -> String {
    value
        .and_then(|held| held.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cookie_header_names_the_session_token() {
        assert_eq!(
            cookie_value(
                "pagefold_session=abc_123; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=1",
                SESSION_COOKIE
            ),
            Some("abc_123".to_string())
        );
        assert_eq!(cookie_value("other=1; lunch=2", SESSION_COOKIE), None);
    }

    #[test]
    fn an_account_without_a_token_is_not_a_session() {
        let empty = Account {
            user_id: "u1".to_string(),
            email: "a@b.c".to_string(),
            session_token: None,
        };
        assert!(!empty.has_session());
        assert_eq!(
            empty.token().expect_err("no token"),
            "Sign in again, so Lumcroft can renew your session."
        );
    }
}
