//! The account of the person using Lumcroft on this computer.
//!
//! Sign in happens inside the window, with the same own email and password
//! sign in that the web uses. The Rust side calls the deployed Worker, receives
//! the session token from `Set-Cookie`, keeps it in the platform secure store,
//! and sends it as an `Authorization: Bearer` header on later account calls.
//!
//! The shelf itself never opens without an account: `AppState::shelf` answers
//! with one plain sentence instead.

use std::path::PathBuf;

use lumcroft_account::{
    api_url, forget_account, store_account, stored_account, AuthClient, SecretStore, SIGN_IN,
};
use serde::Serialize;
use tauri::Manager;

use crate::AppState;

/// The keychain entry: one service, one account name. The old service name is
/// kept so an account saved by the earlier Pagefold build is still found.
const KEYCHAIN_SERVICE: &str = "dev.pagefold.app";
const KEYCHAIN_USER: &str = "account";

/// The account that is signed in on this computer.
pub use lumcroft_account::Account;

/// What a page reads to draw the account screen.
#[derive(Clone, Serialize)]
pub struct AccountView {
    pub signed_in: bool,
    pub email: String,
    pub user_id: String,
    /// True when the live `/v1/auth/me` answer says this account is an admin.
    pub is_admin: bool,
    /// Where the shelf lives, in the same three words the Storage card uses.
    pub storage: StorageView,
    /// The same place in one sentence.
    pub sentence: String,
    /// True when the service deletes the account itself.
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
    /// The Lumcroft service, without a trailing slash.
    api: String,
    /// The session token kept by the account.
    token: String,
}

/// Read and write the account in the OS keychain.
mod keychain {
    use super::*;

    struct Keychain;

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    fn entry() -> Result<keyring::Entry, String> {
        keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER)
            .map_err(|error| format!("the keychain said {error}"))
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    impl SecretStore for Keychain {
        fn read(&self) -> Option<String> {
            entry().ok()?.get_password().ok()
        }

        fn write(&self, text: &str) -> Result<(), String> {
            entry()?
                .set_password(text)
                .map_err(|error| format!("the keychain said {error}"))
        }

        fn clear(&self) {
            if let Ok(entry) = entry() {
                let _ = entry.delete_credential();
            }
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    impl SecretStore for Keychain {
        fn read(&self) -> Option<String> {
            None
        }

        fn write(&self, _text: &str) -> Result<(), String> {
            Err("this device has no secure store for a sign in".to_string())
        }

        fn clear(&self) {}
    }

    /// The account kept from the last run, when it has a session token.
    pub fn read() -> Option<Account> {
        stored_account(&Keychain)
    }

    /// Keep the account and its session token in the keychain.
    pub fn write(account: &Account) -> Result<(), String> {
        store_account(&Keychain, account).map_err(|error| {
            format!("Lumcroft could not save your sign in on this computer: {error}")
        })
    }

    /// Forget the account in the keychain.
    pub fn clear() {
        forget_account(&Keychain);
    }
}

/// The account that was kept from the last run, if there is one.
pub fn remembered() -> Option<Account> {
    keychain::read()
}

/// The account as the page reads it.
pub fn view(state: &AppState) -> AccountView {
    let account = state.account();
    let signed_in = account.is_some();
    let storage = match &account {
        Some(_) => StorageView {
            mode: "database".to_string(),
            place: "Neon Postgres in your account".to_string(),
            reason: None,
        },
        None => StorageView {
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
        is_admin: false,
        storage,
        sentence,
        can_delete_user: std::env::var("PAGEFOLD_CAN_DELETE_USER")
            .map(|value| value.trim() == "1")
            .unwrap_or(false),
    }
}

/// One daily row of reading stats, as the Stats screen sees it.
#[derive(Clone, Serialize)]
pub struct ReadingStatsDay {
    pub date: String,
    pub seconds: i64,
    pub pages: i64,
    pub books_finished: i64,
}

fn stats_day_of(value: &serde_json::Value) -> ReadingStatsDay {
    ReadingStatsDay {
        date: value
            .get("date")
            .and_then(|held| held.as_str())
            .unwrap_or("")
            .to_string(),
        seconds: value
            .get("seconds")
            .and_then(|held| held.as_i64())
            .unwrap_or(0),
        pages: value
            .get("pages")
            .and_then(|held| held.as_i64())
            .unwrap_or(0),
        books_finished: value
            .get("books_finished")
            .and_then(|held| held.as_i64())
            .unwrap_or(0),
    }
}

/// Every daily row of reading stats in the account.
#[tauri::command]
pub async fn reading_stats(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<ReadingStatsDay>, String> {
    let tokens = tokens(state.inner())?;
    let reply = send(
        "GET",
        &format!("{}/v1/stats", tokens.api),
        Some(&tokens.token),
        None,
    )
    .await?;
    if reply.status != 200 {
        return Err(sentence_of(
            &reply,
            "Your reading stats could not be loaded.",
        ));
    }
    let days = reply
        .body
        .get("days")
        .and_then(|held| held.as_array())
        .map(|rows| rows.iter().map(stats_day_of).collect())
        .unwrap_or_default();
    Ok(days)
}

/// Add one batch of whole seconds, pages and finished books to a daily row.
#[tauri::command]
pub async fn save_reading_stats(
    state: tauri::State<'_, AppState>,
    date: String,
    seconds: i64,
    pages: i64,
    books_finished: i64,
) -> Result<ReadingStatsDay, String> {
    let tokens = tokens(state.inner())?;
    let body = serde_json::json!({
        "date": date,
        "seconds": seconds,
        "pages": pages,
        "books_finished": books_finished,
    });
    let reply = send(
        "POST",
        &format!("{}/v1/stats", tokens.api),
        Some(&tokens.token),
        Some(&body),
    )
    .await?;
    if reply.status != 200 {
        return Err(sentence_of(
            &reply,
            "Your reading stats could not be saved.",
        ));
    }
    Ok(stats_day_of(
        reply.body.get("day").unwrap_or(&serde_json::Value::Null),
    ))
}

/// One in-app notification of the signed in account.
#[derive(Clone, Serialize)]
pub struct NotificationItem {
    pub id: String,
    pub kind: String,
    pub tone: String,
    pub title: String,
    pub body: String,
    pub link: Option<String>,
    pub read: bool,
    pub read_at: Option<String>,
    pub created_at: String,
}

/// The notifications list and its unread count.
#[derive(Clone, Serialize)]
pub struct NotificationList {
    pub unread: i64,
    pub notifications: Vec<NotificationItem>,
}

/// The answer of marking one notification or all of them read.
#[derive(Clone, Serialize)]
pub struct NotificationResult {
    pub updated: i64,
    pub unread: i64,
}

fn notification_of(value: &serde_json::Value) -> Option<NotificationItem> {
    let id = match value.get("id") {
        Some(serde_json::Value::String(text)) => text.clone(),
        Some(serde_json::Value::Number(number)) => number.to_string(),
        _ => String::new(),
    };
    if id.is_empty() {
        return None;
    }
    Some(NotificationItem {
        id,
        kind: value
            .get("kind")
            .and_then(|held| held.as_str())
            .unwrap_or("update")
            .to_string(),
        tone: value
            .get("tone")
            .and_then(|held| held.as_str())
            .unwrap_or("positive")
            .to_string(),
        title: value
            .get("title")
            .and_then(|held| held.as_str())
            .unwrap_or("Update")
            .to_string(),
        body: value
            .get("body")
            .and_then(|held| held.as_str())
            .unwrap_or("")
            .to_string(),
        link: value
            .get("link")
            .and_then(|held| held.as_str())
            .map(|text| text.to_string()),
        read: value
            .get("read")
            .and_then(|held| held.as_bool())
            .unwrap_or(false),
        read_at: value
            .get("read_at")
            .and_then(|held| held.as_str())
            .map(|text| text.to_string()),
        created_at: value
            .get("created_at")
            .and_then(|held| held.as_str())
            .unwrap_or("")
            .to_string(),
    })
}

fn notification_result_of(body: &serde_json::Value) -> NotificationResult {
    NotificationResult {
        updated: body
            .get("updated")
            .and_then(|held| held.as_i64())
            .unwrap_or(0),
        unread: body
            .get("unread")
            .and_then(|held| held.as_i64())
            .unwrap_or(0),
    }
}

/// Every notification of the signed in account, newest first.
#[tauri::command]
pub async fn notifications_list(
    state: tauri::State<'_, AppState>,
) -> Result<NotificationList, String> {
    let tokens = tokens(state.inner())?;
    let reply = send(
        "GET",
        &format!("{}/v1/notifications", tokens.api),
        Some(&tokens.token),
        None,
    )
    .await?;
    if reply.status != 200 {
        return Err(sentence_of(
            &reply,
            "Your notifications could not be loaded.",
        ));
    }
    let notifications = reply
        .body
        .get("notifications")
        .and_then(|held| held.as_array())
        .map(|rows| rows.iter().filter_map(notification_of).collect())
        .unwrap_or_default();
    let unread = reply
        .body
        .get("unread")
        .and_then(|held| held.as_i64())
        .unwrap_or(0);
    Ok(NotificationList {
        unread,
        notifications,
    })
}

/// Mark one notification of the signed in account as read.
#[tauri::command]
pub async fn notification_read(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<NotificationResult, String> {
    if id.is_empty() || id.len() > 18 || !id.chars().all(|character| character.is_ascii_digit()) {
        return Err("That notification was not found.".to_string());
    }
    let tokens = tokens(state.inner())?;
    let reply = send(
        "POST",
        &format!("{}/v1/notifications/{}/read", tokens.api, id),
        Some(&tokens.token),
        None,
    )
    .await?;
    if reply.status != 200 {
        return Err(sentence_of(
            &reply,
            "That notification could not be marked as read.",
        ));
    }
    Ok(notification_result_of(&reply.body))
}

/// Mark every notification of the signed in account as read.
#[tauri::command]
pub async fn notifications_read_all(
    state: tauri::State<'_, AppState>,
) -> Result<NotificationResult, String> {
    let tokens = tokens(state.inner())?;
    let reply = send(
        "POST",
        &format!("{}/v1/notifications/read-all", tokens.api),
        Some(&tokens.token),
        None,
    )
    .await?;
    if reply.status != 200 {
        return Err(sentence_of(
            &reply,
            "Your notifications could not be marked as read.",
        ));
    }
    Ok(notification_result_of(&reply.body))
}

/// The account and the shelf the window can use right now.
///
/// The admin flag is read live from `/v1/auth/me`, never from an old answer
/// or the keychain. A missed check hides the way in; the Admin page still
/// checks the role itself.
#[tauri::command]
pub async fn account(state: tauri::State<'_, AppState>) -> Result<AccountView, String> {
    let live = tokens(state.inner()).ok();
    let is_admin = match live {
        Some(tokens) => tauri::async_runtime::spawn_blocking(move || {
            let client = AuthClient::new(&tokens.api).ok()?;
            let me = client.me(&tokens.token).ok()??;
            Some(me.is_admin)
        })
        .await
        .ok()
        .flatten()
        .unwrap_or(false),
        None => false,
    };
    let mut answer = view(state.inner());
    answer.is_admin = answer.signed_in && is_admin;
    Ok(answer)
}

/// Sign in inside the window with email and password.
///
/// The Tauri side makes the call to the deployed Worker, because the webview
/// has another origin and cannot read the service itself. The session token is
/// kept in the platform secure store, so closing and reopening keeps it.
#[tauri::command]
pub async fn account_sign_in(
    state: tauri::State<'_, AppState>,
    email: String,
    password: String,
) -> Result<AccountView, String> {
    let address = email.trim().to_string();
    if address.is_empty() {
        return Err("Enter your email address.".to_string());
    }
    if password.is_empty() {
        return Err("Enter your password.".to_string());
    }
    let signed_in = tauri::async_runtime::spawn_blocking(move || {
        let client = AuthClient::from_env()?;
        client.sign_in(&address, &password)
    })
    .await
    .map_err(|error| error.to_string())??;

    if let Err(message) = keychain::write(&signed_in) {
        // The session was made on the server. End it again, because the next
        // start could not find it here.
        if let Ok(token) = signed_in.token() {
            let token = token.to_string();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                if let Ok(client) = AuthClient::from_env() {
                    let _ = client.sign_out(&token);
                }
            })
            .await;
        }
        return Err(message);
    }
    state.set_account(signed_in);
    state.forget_shelf();
    Ok(view(state.inner()))
}

/// Make an account from inside the window and answer the sentence to show.
#[tauri::command]
pub async fn account_register(email: String, password: String) -> Result<String, String> {
    let address = email.trim().to_string();
    if address.is_empty() {
        return Err("Enter your email address.".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let client = AuthClient::from_env()?;
        client.register(&address, &password)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// End the session on the service and forget the account on this computer.
#[tauri::command]
pub async fn account_sign_out(state: tauri::State<'_, AppState>) -> Result<AccountView, String> {
    if let Some(account) = state.inner().account() {
        if let Ok(token) = account.token() {
            let token = token.to_string();
            tauri::async_runtime::spawn_blocking(move || {
                let client = AuthClient::from_env()?;
                client.sign_out(&token)
            })
            .await
            .map_err(|error| error.to_string())??;
        }
    }
    forget(state.inner());
    Ok(view(state.inner()))
}

/// Erase the shelf of this account, and the account itself when the service
/// can do that.
#[tauri::command]
pub async fn account_delete(
    state: tauri::State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    let tokens = tokens(state.inner())?;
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

    // The service erases the account itself; the answer says what it did.
    let mut user_deleted: Option<bool> = None;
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
            if let Some(deleted) = answer.body.get("user_deleted").and_then(|v| v.as_bool()) {
                user_deleted = Some(deleted);
            }
            if let Some(text) = answer.body.get("message").and_then(|v| v.as_str()) {
                message = text.to_string();
            }
        }
        Err(_) => {
            message.push_str(" The account could not be reached; try again.");
        }
    }

    if shelf_erased {
        forget(state.inner());
    }
    Ok(serde_json::json!({
        "shelf_erased": shelf_erased,
        "user_deleted": user_deleted,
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
    let tokens = match tokens(state.inner()) {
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
    let tokens = tokens(state.inner())?;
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
    let folder = lumcroft_shelf::data_dir()?;
    let path = folder.join(lumcroft_shelf::SHELF_FILE);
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
        .map_err(|error| format!("{} is not a Lumcroft shelf ({error})", path.display()))?;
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
fn forget(state: &AppState) {
    keychain::clear();
    state.forget_account();
    state.forget_shelf();
}

/// The token and service address for one account call.
fn tokens(state: &AppState) -> Result<Tokens, String> {
    let account = state.account().ok_or_else(|| SIGN_IN.to_string())?;
    let token = account.token()?.to_string();
    Ok(Tokens {
        api: api_url(),
        token,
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

/// One answer of the Lumcroft service.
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
        .map_err(|error| format!("cannot reach the Lumcroft service ({error})"))?;
    let mut request = match method {
        "GET" => client.get(url),
        "POST" => client.post(url),
        "PUT" => client.put(url),
        "DELETE" => client.delete(url),
        other => return Err(format!("Lumcroft does not send {other} requests")),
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
        .map_err(|_| lumcroft_account::NOT_REACHED.to_string())?;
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
