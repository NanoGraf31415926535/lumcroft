//! The account of the person using Pagefold on this computer.
//!
//! Sign in happens in the system browser, on the Clerk page, and comes back
//! with the `pagefold://auth` deep link. The app checks the token with the
//! Pagefold service, keeps the Clerk user id and the email, and forgets the
//! token at once. Nothing secret is written to a log, and no session token is
//! written to disk: the user id and the email go into the OS keychain, and the
//! Clerk session id does too, because it is the only way to renew a short
//! session token later.
//!
//! The shelf itself never opens without an account: `AppState::shelf` answers
//! with one plain sentence instead.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

use crate::AppState;

/// The keychain entry: one service, one account name.
const KEYCHAIN_SERVICE: &str = "dev.pagefold.app";
const KEYCHAIN_USER: &str = "account";

/// The sentence a page shows when the door is shut.
pub const SIGN_IN: &str = "Sign in to use Pagefold. Your books are in your account.";

/// The account that is signed in on this computer.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Account {
    /// The Clerk user id. It owns every row of the shelf.
    pub user_id: String,
    /// The email Clerk knows, when the session token or the sign in link named
    /// one. Empty when it is not known.
    #[serde(default)]
    pub email: String,
    /// The Clerk session. It renews a short session token when the service is
    /// asked to erase the shelf or to delete the account.
    #[serde(default)]
    pub session_id: Option<String>,
}

/// What a page reads to draw the account screen.
#[derive(Clone, Serialize)]
pub struct AccountView {
    pub signed_in: bool,
    pub email: String,
    pub user_id: String,
    /// Where the shelf lives, in the same three words the Storage card uses.
    pub storage: StorageView,
    /// The same place in one sentence.
    pub sentence: String,
    /// True when the service was built with a Clerk secret key, so it can
    /// delete the Clerk user itself.
    pub can_delete_user: bool,
}

/// Which place the shelf uses, for the account screen.
#[derive(Clone, Serialize)]
pub struct StorageView {
    /// `database` or `signed_out`.
    pub mode: String,
    /// The host of the database. Never the password.
    pub place: String,
    /// Why the database is not used, when it is not.
    pub reason: Option<String>,
}

/// The token one request needs, taken from the account at that moment.
struct Tokens {
    /// The Pagefold service, without a trailing slash.
    api: String,
    /// A short Clerk session token, good for this request only.
    token: String,
}

fn api_base() -> Result<String, String> {
    let base = std::env::var("PAGEFOLD_API_URL")
        .unwrap_or_default()
        .trim()
        .trim_end_matches('/')
        .to_string();
    if base.is_empty() {
        return Err(
            "Pagefold is not set up on this computer: PAGEFOLD_API_URL is not set.".to_string(),
        );
    }
    Ok(base)
}

/// Read and write the account in the OS keychain.
///
/// A phone has no keychain through this crate, and a desktop without a keyring
/// service keeps the account only while the app runs.
mod keychain {
    use super::{Account, KEYCHAIN_SERVICE, KEYCHAIN_USER};

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    fn entry() -> Result<keyring::Entry, String> {
        keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER)
            .map_err(|error| format!("cannot open the keychain ({error})"))
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    pub fn read() -> Option<Account> {
        let text = entry().ok()?.get_password().ok()?;
        serde_json::from_str(&text).ok()
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    pub fn read() -> Option<Account> {
        None
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    pub fn write(account: &Account) -> Result<(), String> {
        let text = serde_json::to_string(account).map_err(|error| error.to_string())?;
        entry()?.set_password(&text).map_err(|error| {
            format!("the account stays only while Pagefold runs: the keychain said {error}")
        })
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    pub fn write(_account: &Account) -> Result<(), String> {
        Err("the account stays only while Pagefold runs".to_string())
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    pub fn clear() {
        if let Ok(entry) = entry() {
            let _ = entry.delete_credential();
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    pub fn clear() {}
}

/// The account that was kept from the last run, if there is one.
pub fn remembered() -> Option<Account> {
    keychain::read()
}

/// The account as the page reads it.
pub fn view(state: &AppState) -> AccountView {
    let account = state.account();
    let database = pagefold_shelf::database_url();
    let signed_in = account.is_some();
    let storage = match (&account, &database) {
        (Some(_), Some(url)) => StorageView {
            mode: "database".to_string(),
            place: format!("Neon Postgres at {}", host_of(url)),
            reason: None,
        },
        (Some(_), None) => StorageView {
            mode: "signed_out".to_string(),
            place: String::new(),
            reason: Some("DATABASE_URL is not set, so the shelf has no database.".to_string()),
        },
        (None, _) => StorageView {
            mode: "signed_out".to_string(),
            place: String::new(),
            reason: Some(SIGN_IN.to_string()),
        },
    };
    let sentence = match (&storage.mode[..], &storage.reason) {
        ("database", _) => "Neon database, connected".to_string(),
        (_, Some(reason)) => format!("No shelf, because {reason}"),
        _ => "No shelf".to_string(),
    };
    AccountView {
        signed_in,
        email: account
            .as_ref()
            .map(|held| held.email.clone())
            .unwrap_or_default(),
        user_id: account
            .as_ref()
            .map(|held| held.user_id.clone())
            .unwrap_or_default(),
        storage,
        sentence,
        can_delete_user: std::env::var("PAGEFOLD_CAN_DELETE_USER")
            .map(|value| value.trim() == "1")
            .unwrap_or(false),
    }
}

/// The host of a database address, without the user name and the password.
fn host_of(url: &str) -> String {
    let after_scheme = url.split("://").nth(1).unwrap_or(url);
    let after_at = after_scheme.rsplit('@').next().unwrap_or(after_scheme);
    let host = after_at
        .split(['/', '?'])
        .next()
        .unwrap_or(after_at)
        .to_string();
    if host.is_empty() {
        "the database in DATABASE_URL".to_string()
    } else {
        host
    }
}

/// The account and the shelf the window can use right now.
#[tauri::command]
pub fn account(state: tauri::State<'_, AppState>) -> AccountView {
    view(state.inner())
}

/// Open the Clerk sign in page in the system browser.
///
/// The page comes back with `pagefold://auth`. That address carries the token,
/// and the deep link handler below finishes the sign in.
#[tauri::command]
pub fn account_sign_in(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    use tauri_plugin_opener::OpenerExt;

    let issuer = std::env::var("PAGEFOLD_CLERK_SIGN_IN_URL")
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            let issuer = std::env::var("CLERK_ISSUER")
                .unwrap_or_default()
                .trim()
                .trim_end_matches('/')
                .to_string();
            if issuer.is_empty() {
                None
            } else {
                Some(format!("{issuer}/sign-in"))
            }
        })
        .ok_or_else(|| {
            "Sign in is not set up on this computer: set CLERK_ISSUER or PAGEFOLD_CLERK_SIGN_IN_URL."
                .to_string()
        })?;
    let url = format!("{issuer}?redirect_url=pagefold://auth");
    app.opener()
        .open_url(url.clone(), None::<&str>)
        .map_err(|error| format!("cannot open the browser ({error})"))?;
    Ok(serde_json::json!({ "url": url }))
}

/// Forget the account on this computer.
#[tauri::command]
pub fn account_sign_out(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> serde_json::Value {
    forget(&app, state.inner());
    serde_json::json!({})
}

/// Erase the shelf of this account, and the account itself when the service
/// can do that.
#[tauri::command]
pub async fn account_delete(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let tokens = tokens(state.inner()).await?;
    let reply = send(
        "DELETE",
        &format!("{}/v1/shelf", tokens.api),
        Some(&tokens.token),
        None,
    )
    .await?;
    if reply.status != 200 && reply.status != 404 && reply.status != 401 && reply.status != 403 {
        return Err(sentence_of(&reply, "The shelf could not be erased."));
    }
    let shelf_erased = reply.status == 200;

    // The Clerk user itself needs the secret key of the Clerk instance, which
    // lives on the Pagefold service. When it is not set, the service says so and
    // the account is left for the Clerk dashboard.
    let mut clerk_user_deleted: Option<bool> = None;
    let mut message = if shelf_erased {
        "Your shelf is erased.".to_string()
    } else {
        "The shelf was not erased.".to_string()
    };
    match send(
        "DELETE",
        &format!("{}/v1/me", tokens.api),
        Some(&tokens.token),
        None,
    )
    .await
    {
        Ok(answer) => {
            if let Some(deleted) = answer
                .body
                .get("clerk_user_deleted")
                .and_then(|v| v.as_bool())
            {
                clerk_user_deleted = Some(deleted);
            }
            if let Some(text) = answer.body.get("message").and_then(|v| v.as_str()) {
                message = text.to_string();
            } else if clerk_user_deleted.is_none() {
                message = format!(
                    "{message} Your Pagefold account itself stays; delete it in the Clerk dashboard."
                );
            }
        }
        Err(_) => {
            message.push_str(" Your account itself stays; delete it in the Clerk dashboard.");
        }
    }

    if shelf_erased {
        forget(&app, state.inner());
    }
    Ok(serde_json::json!({
        "shelf_erased": shelf_erased,
        "clerk_user_deleted": clerk_user_deleted,
        "message": message,
    }))
}

/// Say whether an old shelf file can be uploaded, without changing anything.
#[tauri::command]
pub async fn account_import_check(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let Some(path) = old_shelf() else {
        return Ok(offer(false, 0, 0, 0, None));
    };
    if dismissed(&app) {
        return Ok(offer(false, 0, 0, 0, None));
    }
    let before = books_in_file(&path)?;
    let tokens = match tokens(state.inner()).await {
        Ok(tokens) => tokens,
        Err(error) => return Ok(offer(true, before, 0, 0, Some(error))),
    };
    let after = books_in_account(&tokens).await.unwrap_or(0);
    let message = if after > 0 {
        Some("Your account already has books, so the old file is left alone.".to_string())
    } else {
        Some(format!(
            "This computer has {before} books in an old file. Add them to your account?"
        ))
    };
    Ok(offer(true, before, after, 0, message))
}

/// Remember that the offer was answered, so it is shown once.
#[tauri::command]
pub fn account_import_dismiss(app: tauri::AppHandle) -> serde_json::Value {
    remember_dismissed(&app);
    serde_json::json!({})
}

/// Upload the old shelf file into the account, then read it back and count.
#[tauri::command]
pub async fn account_import(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let Some(path) = old_shelf() else {
        return Ok(offer(
            false,
            0,
            0,
            0,
            Some("There is no old shelf file on this computer.".to_string()),
        ));
    };
    let before = books_in_file(&path)?;
    let tokens = tokens(state.inner()).await?;
    let already = books_in_account(&tokens).await.unwrap_or(0);
    if already > 0 {
        remember_dismissed(&app);
        return Ok(offer(
            false,
            before,
            already,
            0,
            Some("Your account already has books, so the old file was left alone.".to_string()),
        ));
    }
    let text = std::fs::read_to_string(&path)
        .map_err(|error| format!("cannot read {}: {error}", path.display()))?;
    let document = document_for_upload(&text)?;
    let reply = send(
        "PUT",
        &format!("{}/v1/shelf", tokens.api),
        Some(&tokens.token),
        Some(&document),
    )
    .await?;
    if reply.status != 200 {
        return Err(sentence_of(
            &reply,
            "The books could not be added to your account.",
        ));
    }
    let after = books_in_account(&tokens).await.unwrap_or(0);
    // The shelf now holds the uploaded books, so the next command reads it
    // again instead of the copy that was opened before the upload.
    state.inner().forget_shelf();
    remember_dismissed(&app);
    Ok(offer(
        false,
        before,
        after,
        after.saturating_sub(before),
        Some(format!(
            "Added {after} books to your account. The old file is kept as a backup and is not used again."
        )),
    ))
}

fn offer(
    found: bool,
    before: usize,
    after: usize,
    imported: usize,
    message: Option<String>,
) -> serde_json::Value {
    serde_json::json!({
        "found": found,
        "before": before,
        "after": after,
        "imported": imported,
        "message": message,
    })
}

/// The path of the old local shelf, when it exists.
fn old_shelf() -> Option<PathBuf> {
    let folder = pagefold_shelf::data_dir()?;
    let path = folder.join(pagefold_shelf::SHELF_FILE);
    if path.is_file() {
        Some(path)
    } else {
        None
    }
}

/// How many books one shelf file holds.
fn books_in_file(path: &PathBuf) -> Result<usize, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|error| format!("cannot read {}: {error}", path.display()))?;
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|error| format!("{} is not a Pagefold shelf ({error})", path.display()))?;
    Ok(value
        .get("books")
        .and_then(|books| books.as_array())
        .map(|books| books.len())
        .unwrap_or(0))
}

/// An old shelf, brought to the version the service writes.
fn document_for_upload(text: &str) -> Result<serde_json::Value, String> {
    let mut value: serde_json::Value = serde_json::from_str(text)
        .map_err(|error| format!("the old shelf cannot be read ({error})"))?;
    let object = value
        .as_object_mut()
        .ok_or_else(|| "the old shelf is not a Shelf document".to_string())?;
    object.insert("schema_version".to_string(), serde_json::json!(3));
    for name in [
        "books",
        "collections",
        "positions",
        "highlights",
        "notes",
        "bookmarks",
        "ratings",
        "saved_pages",
        "sessions",
    ] {
        object
            .entry(name.to_string())
            .or_insert_with(|| serde_json::Value::Array(Vec::new()));
    }
    object
        .entry("settings".to_string())
        .or_insert_with(|| serde_json::json!({}));
    Ok(value)
}

/// The name of the file that remembers a dismissed offer.
fn config_file(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|folder| folder.join("account.json"))
}

fn dismissed(app: &tauri::AppHandle) -> bool {
    let Some(path) = config_file(app) else {
        return false;
    };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| value.get("import_dismissed").and_then(|v| v.as_bool()))
        .unwrap_or(false)
}

fn remember_dismissed(app: &tauri::AppHandle) {
    let Some(path) = config_file(app) else {
        return;
    };
    if let Some(folder) = path.parent() {
        let _ = std::fs::create_dir_all(folder);
    }
    let _ = std::fs::write(
        path,
        serde_json::json!({ "import_dismissed": true }).to_string(),
    );
}

/// Forget the account and close the shelf.
fn forget(app: &tauri::AppHandle, state: &AppState) {
    keychain::clear();
    state.forget_account();
    state.forget_shelf();
    let _ = app.emit("account-changed", view(state));
}

/// One short session token, taken from the Clerk session the account kept.
async fn tokens(state: &AppState) -> Result<Tokens, String> {
    let api = api_base()?;
    let account = state.account().ok_or_else(|| SIGN_IN.to_string())?;
    let session = account
        .session_id
        .filter(|held| !held.trim().is_empty())
        .ok_or_else(|| "Sign in again, so Pagefold can renew your session.".to_string())?;
    let reply = send(
        "POST",
        &format!("{api}/v1/desktop/token"),
        None,
        Some(&serde_json::json!({ "session_id": session })),
    )
    .await?;
    if reply.status != 200 {
        return Err(sentence_of(
            &reply,
            "The sign in could not be renewed. Sign in again.",
        ));
    }
    let token = reply
        .body
        .get("token")
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "The sign in could not be renewed. Sign in again.".to_string())?;
    Ok(Tokens {
        api,
        token: token.to_string(),
    })
}

/// How many books the signed in account holds.
async fn books_in_account(tokens: &Tokens) -> Result<usize, String> {
    let reply = send(
        "GET",
        &format!("{}/v1/shelf", tokens.api),
        Some(&tokens.token),
        None,
    )
    .await?;
    if reply.status != 200 {
        return Err(sentence_of(&reply, "The shelf could not be read."));
    }
    Ok(reply
        .body
        .get("books")
        .and_then(|books| books.as_array())
        .map(|books| books.len())
        .unwrap_or(0))
}

/// One answer of the Pagefold service.
struct Reply {
    status: u16,
    body: serde_json::Value,
}

async fn send(
    method: &str,
    url: &str,
    token: Option<&str>,
    body: Option<&serde_json::Value>,
) -> Result<Reply, String> {
    let client = reqwest::Client::builder()
        .build()
        .map_err(|error| format!("cannot reach the Pagefold service ({error})"))?;
    let mut request = match method {
        "GET" => client.get(url),
        "POST" => client.post(url),
        "PUT" => client.put(url),
        "DELETE" => client.delete(url),
        other => return Err(format!("Pagefold does not send {other} requests")),
    };
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    if let Some(body) = body {
        request = request.json(body);
    }
    let answer = request
        .send()
        .await
        .map_err(|error| format!("The Pagefold service did not answer ({error})."))?;
    let status = answer.status().as_u16();
    let text = answer.text().await.unwrap_or_default();
    let body = serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
    Ok(Reply { status, body })
}

/// The sentence of a refused request, or the one the caller gave.
fn sentence_of(reply: &Reply, fallback: &str) -> String {
    reply
        .body
        .get("error")
        .and_then(|value| value.as_str())
        .map(|text| text.to_string())
        .unwrap_or_else(|| fallback.to_string())
}

/// Finish a sign in that came back from the browser.
///
/// The token is checked with the Pagefold service, which checks the Clerk
/// signature. The user id and the email are kept; the token is dropped here.
pub async fn accept_link(app: tauri::AppHandle, url: String) {
    let link = match tauri::Url::parse(&url) {
        Ok(link) => link,
        Err(_) => {
            tell(&app, "That sign in link cannot be read. Try again.");
            return;
        }
    };
    let mut token = String::new();
    let mut session_id: Option<String> = None;
    for (name, value) in link.query_pairs() {
        match &name[..] {
            "token" | "sat" | "__session" if token.is_empty() => token = value.into_owned(),
            "session_id" | "sid" => session_id = Some(value.into_owned()),
            _ => {}
        }
    }
    if token.trim().is_empty() {
        tell(
            &app,
            "The sign in came back without a token. Sign in again from Pagefold.",
        );
        return;
    }

    let base = match api_base() {
        Ok(base) => base,
        Err(message) => {
            tell(&app, &message);
            return;
        }
    };
    let reply = match send("GET", &format!("{base}/v1/me"), Some(&token), None).await {
        Ok(reply) => reply,
        Err(message) => {
            tell(&app, &message);
            return;
        }
    };
    if reply.status != 200 {
        tell(
            &app,
            &sentence_of(&reply, "The sign in was not accepted. Try again."),
        );
        return;
    }
    let claims = claims_of(&token);
    let user_id = claims
        .as_ref()
        .map(|claims| claims.sub.clone())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            reply
                .body
                .get("user")
                .and_then(|user| user.get("id"))
                .and_then(|value| value.as_str())
                .map(|value| value.to_string())
        })
        .unwrap_or_default();
    if user_id.is_empty() {
        tell(&app, "The sign in did not name a user. Try again.");
        return;
    }
    let email = claims
        .as_ref()
        .and_then(|claims| claims.email.clone())
        .unwrap_or_default();
    let session_id = session_id
        .or_else(|| claims.as_ref().and_then(|claims| claims.sid.clone()))
        .filter(|value| !value.is_empty());

    let account = Account {
        user_id,
        email,
        session_id,
    };
    let state = app.state::<AppState>();
    if let Err(message) = keychain::write(&account) {
        tell(&app, &message);
    }
    state.set_account(account);
    state.forget_shelf();
    let _ = app.emit("account-changed", view(state.inner()));
}

/// Tell the page one plain sentence.
fn tell(app: &tauri::AppHandle, message: &str) {
    let _ = app.emit("account-message", serde_json::json!({ "message": message }));
}

/// The claims of a session token that the service has just accepted.
struct Claims {
    sub: String,
    email: Option<String>,
    sid: Option<String>,
}

fn claims_of(token: &str) -> Option<Claims> {
    let payload = token.split('.').nth(1)?;
    let bytes = base64url(payload)?;
    let value: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    Some(Claims {
        sub: value
            .get("sub")
            .and_then(|held| held.as_str())
            .unwrap_or("")
            .to_string(),
        email: value
            .get("email")
            .and_then(|held| held.as_str())
            .map(|held| held.to_string()),
        sid: value
            .get("sid")
            .and_then(|held| held.as_str())
            .map(|held| held.to_string()),
    })
}

/// The bytes of a base64url value, such as the middle part of a token.
fn base64url(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() * 3 / 4 + 3);
    let mut buffer: u32 = 0;
    let mut bits = 0;
    for byte in text.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' => break,
            _ => return None,
        };
        buffer = (buffer << 6) | value as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_claim_is_read_without_the_signature() {
        // {"sub":"user_1","sid":"sess_1","email":"a@b.c"}
        let claims =
            claims_of("x.eyJzdWIiOiJ1c2VyXzEiLCJzaWQiOiJzZXNzXzEiLCJlbWFpbCI6ImFAYi5jIn0.y")
                .expect("claims");
        assert_eq!(claims.sub, "user_1");
        assert_eq!(claims.sid.as_deref(), Some("sess_1"));
        assert_eq!(claims.email.as_deref(), Some("a@b.c"));
    }

    #[test]
    fn an_old_shelf_without_the_newer_lists_is_filled_in() {
        let value =
            document_for_upload(r#"{"books":[{"id":"b1","title":"A"}]}"#).expect("a document");
        assert_eq!(value["schema_version"], 3);
        assert_eq!(value["books"].as_array().map(|books| books.len()), Some(1));
        assert_eq!(
            value["sessions"].as_array().map(|items| items.len()),
            Some(0)
        );
    }

    #[test]
    fn the_host_of_an_address_has_no_password() {
        assert_eq!(
            host_of("postgres://user:secret@db.example.com:5432/pagefold?sslmode=require"),
            "db.example.com:5432"
        );
    }
}
