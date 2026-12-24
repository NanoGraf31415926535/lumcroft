//! The desktop window sign in, checked against a local stand-in of the real routes.
//!
//! The stand-in follows the Worker's own sign in contract: email and password,
//! a session token in Set-Cookie, Authorization Bearer on later calls, and the
//! same plain sentences for a wrong password and for too many tries.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use lumcroft_account::{forget_account, store_account, stored_account, AuthClient, SecretStore};
use serde_json::{json, Value};

const BAD_SIGN_IN: &str = "That email and password do not match. Try again.";
const TOO_MANY: &str = "Too many tries. Wait a few minutes and try again.";
const GENERIC_CREATE: &str =
    "If that email is new, the account is ready. Sign in with your password.";

#[derive(Default)]
struct ServerState {
    users: HashMap<String, (String, String, bool)>,
    sessions: HashMap<String, (String, String, bool)>,
    attempts: HashMap<String, u32>,
    next_session: u32,
}

struct StandIn {
    base: String,
    state: Arc<Mutex<ServerState>>,
    stop: Arc<AtomicBool>,
}

impl StandIn {
    fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind a local server");
        let address = listener.local_addr().expect("the local address");
        let state = Arc::new(Mutex::new(ServerState::default()));
        let stop = Arc::new(AtomicBool::new(false));
        listener
            .set_nonblocking(true)
            .expect("a nonblocking listener");
        let loop_state = state.clone();
        let loop_stop = stop.clone();
        std::thread::spawn(move || {
            while !loop_stop.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let held = loop_state.clone();
                        std::thread::spawn(move || {
                            let _ = handle(stream, held);
                        });
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            base: format!("http://{address}"),
            state,
            stop,
        }
    }

    fn sessions(&self) -> usize {
        self.state.lock().expect("the server state").sessions.len()
    }

    /// Add a user directly, so the wrong password test does not need a register call.
    fn add_user(&self, email: &str, password: &str) {
        self.add_user_with_role(email, password, false);
    }

    fn add_admin(&self, email: &str, password: &str) {
        self.add_user_with_role(email, password, true);
    }

    fn add_user_with_role(&self, email: &str, password: &str, is_admin: bool) {
        let mut state = self.state.lock().expect("the server state");
        state.users.insert(
            email.to_string(),
            (password.to_string(), "u_reader".to_string(), is_admin),
        );
    }
}

impl Drop for StandIn {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn handle(mut stream: TcpStream, state: Arc<Mutex<ServerState>>) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut data = Vec::new();
    let mut buffer = [0_u8; 4096];
    let mut expected = None;
    loop {
        let read = stream.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        data.extend_from_slice(&buffer[..read]);
        if expected.is_none() {
            if let Some(end) = find(&data, b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&data[..end]).to_string();
                let length = head
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        if name.trim().eq_ignore_ascii_case("content-length") {
                            value.trim().parse::<usize>().ok()
                        } else {
                            None
                        }
                    })
                    .unwrap_or(0);
                expected = Some(end + 4 + length);
            }
        }
        if let Some(want) = expected {
            if data.len() >= want {
                break;
            }
        }
    }
    let head_end = find(&data, b"\r\n\r\n").unwrap_or(data.len());
    let head = String::from_utf8_lossy(&data[..head_end]).to_string();
    let body = if head_end + 4 <= data.len() {
        &data[head_end + 4..]
    } else {
        &[]
    };
    let mut lines = head.lines();
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");
    let headers: HashMap<String, String> = lines
        .filter_map(|line| {
            let (name, value) = line.split_once(':')?;
            Some((name.trim().to_lowercase(), value.trim().to_string()))
        })
        .collect();
    let authorization = headers.get("authorization").cloned().unwrap_or_default();
    let bearer = authorization
        .strip_prefix("Bearer ")
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let json_body: Value = serde_json::from_slice(body).unwrap_or(Value::Null);

    let mut response_cookie = None;
    let (status, answer) = match (method, path) {
        ("POST", "/v1/auth/register") => {
            let email = json_body["email"]
                .as_str()
                .unwrap_or("")
                .trim()
                .to_lowercase();
            let password = json_body["password"].as_str().unwrap_or("");
            let mut held = state.lock().expect("the server state");
            if password.len() < 10 {
                (
                    400,
                    json!({ "error": "That password is too short. Use at least 10 characters." }),
                )
            } else {
                held.users
                    .entry(email)
                    .or_insert_with(|| (password.to_string(), "u_reader".to_string(), false));
                (200, json!({ "ok": true, "message": GENERIC_CREATE }))
            }
        }
        ("POST", "/v1/auth/login") => {
            let email = json_body["email"]
                .as_str()
                .unwrap_or("")
                .trim()
                .to_lowercase();
            let password = json_body["password"].as_str().unwrap_or("");
            let mut held = state.lock().expect("the server state");
            let tries = held.attempts.entry(email.clone()).or_insert(0);
            *tries += 1;
            if *tries > 10 {
                (429, json!({ "error": TOO_MANY }))
            } else {
                let known = held.users.get(&email).cloned();
                match known {
                    Some((wanted, user_id, is_admin)) if wanted == password => {
                        held.next_session += 1;
                        let token = format!("session-{}", held.next_session);
                        held.sessions
                            .insert(token.clone(), (user_id.clone(), email.clone(), is_admin));
                        response_cookie = Some(format!(
                            "pagefold_session={token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000"
                        ));
                        (
                            200,
                            json!({
                                "ok": true,
                                "user": { "id": user_id, "email": email, "is_admin": is_admin },
                                "message": "You are signed in."
                            }),
                        )
                    }
                    _ => (401, json!({ "error": BAD_SIGN_IN })),
                }
            }
        }
        ("GET", "/v1/auth/me") | ("GET", "/v1/shelf") | ("POST", "/v1/auth/logout") => {
            let mut held = state.lock().expect("the server state");
            let session = bearer.and_then(|token| {
                held.sessions
                    .get(token)
                    .cloned()
                    .map(|user| (token.to_string(), user))
            });
            match session {
                Some((token, (user_id, email, is_admin))) => {
                    if path == "/v1/auth/logout" {
                        held.sessions.remove(&token);
                        (200, json!({ "ok": true, "message": "You are signed out." }))
                    } else if path == "/v1/auth/me" {
                        (
                            200,
                            json!({
                                "signed_in": true,
                                "user": { "id": user_id, "email": email, "is_admin": is_admin }
                            }),
                        )
                    } else {
                        (
                            200,
                            json!({
                                "schema_version": 3,
                                "books": [],
                                "collections": [],
                                "positions": [],
                                "highlights": [],
                                "notes": [],
                                "bookmarks": [],
                                "ratings": [],
                                "sessions": [],
                                "saved_pages": [],
                                "settings": {}
                            }),
                        )
                    }
                }
                None => (401, json!({ "error": "Sign in to use your shelf." })),
            }
        }
        _ => (
            404,
            json!({ "error": "There is no such Lumcroft service address." }),
        ),
    };

    let text = serde_json::to_string(&answer).unwrap_or_else(|_| "{}".to_string());
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        429 => "Too Many Requests",
        _ => "Error",
    };
    write!(
        stream,
        "HTTP/1.1 {status} {reason}\r\ncontent-type: application/json; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n",
        text.len()
    )?;
    if let Some(cookie) = response_cookie {
        write!(stream, "set-cookie: {cookie}\r\n")?;
    }
    write!(stream, "\r\n{text}")?;
    stream.flush()
}

/// A store for one test, like the keychain of the computer across two runs.
struct FileStore {
    path: PathBuf,
}

impl FileStore {
    fn new(name: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let folder = std::env::temp_dir().join(format!("lumcroft-account-{name}-{nanos}"));
        std::fs::create_dir_all(&folder).expect("the test folder");
        Self {
            path: folder.join("account.json"),
        }
    }
}

impl SecretStore for FileStore {
    fn read(&self) -> Option<String> {
        std::fs::read_to_string(&self.path).ok()
    }

    fn write(&self, text: &str) -> Result<(), String> {
        std::fs::write(&self.path, text).map_err(|error| error.to_string())
    }

    fn clear(&self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

#[test]
fn sign_in_returns_a_session_that_survives_closing_and_reopening() {
    let server = StandIn::start();
    let client = AuthClient::new(&server.base).expect("a client");
    let sentence = client
        .register("Reader@Example.com", "correct horse battery")
        .expect("the account is made");
    assert_eq!(sentence, GENERIC_CREATE);

    let account = client
        .sign_in("reader@example.com", "correct horse battery")
        .expect("the sign in works");
    assert_eq!(account.user_id, "u_reader");
    assert_eq!(account.email, "reader@example.com");
    let token = account.token().expect("a session token").to_string();
    assert!(token.starts_with("session-"));
    assert_eq!(server.sessions(), 1);

    let store = FileStore::new("reopen");
    store_account(&store, &account).expect("store the account");
    // Close the app: a new client and a new reading of the same secure store.
    let reopened_client = AuthClient::new(&server.base).expect("a second client");
    let reopened = stored_account(&FileStore {
        path: store.path.clone(),
    })
    .expect("the session stays");
    assert_eq!(reopened, account);
    let me = reopened_client
        .me(&token)
        .expect("the service answers")
        .expect("the session is still signed in");
    assert_eq!(me.user_id, "u_reader");
    assert_eq!(me.email, "reader@example.com");
    assert!(!me.is_admin, "a normal account is not an admin");
    // The same session reaches the shelf of the account with the Bearer header.
    let shelf = reqwest::blocking::Client::new()
        .get(format!("{}/v1/shelf", server.base))
        .bearer_auth(&token)
        .send()
        .expect("the shelf answers");
    assert_eq!(shelf.status().as_u16(), 200);
    let text = shelf.text().expect("the shelf answer");
    let document: Value = serde_json::from_str(&text).expect("the shelf is JSON");
    assert_eq!(document["schema_version"], 3);
}

#[test]
fn sign_out_ends_the_session_on_the_server_and_reopening_stays_signed_out() {
    let server = StandIn::start();
    server.add_user("reader@example.com", "correct horse battery");
    let client = AuthClient::new(&server.base).expect("a client");
    let account = client
        .sign_in("reader@example.com", "correct horse battery")
        .expect("the sign in works");
    let token = account.token().expect("a session token").to_string();
    let store = FileStore::new("signout");
    store_account(&store, &account).expect("store the account");
    assert_eq!(server.sessions(), 1);

    client
        .sign_out(&token)
        .expect("sign out reaches the service");
    assert_eq!(
        server.sessions(),
        0,
        "the session row is gone on the server"
    );
    assert_eq!(
        client.me(&token).expect("the service answers"),
        None,
        "the old token no longer signs in"
    );
    forget_account(&store);
    assert!(
        stored_account(&store).is_none(),
        "the next start is signed out"
    );
}

#[test]
fn me_reads_the_live_admin_role_from_auth_me() {
    let server = StandIn::start();
    server.add_admin("artemsakhnyuk33@gmail.com", "admin long password 42");
    let client = AuthClient::new(&server.base).expect("a client");
    let account = client
        .sign_in("artemsakhnyuk33@gmail.com", "admin long password 42")
        .expect("the admin sign in works");
    let token = account.token().expect("a session token");
    let admin = client
        .me(token)
        .expect("the service answers")
        .expect("the session is signed in");
    assert!(
        admin.is_admin,
        "the live /v1/auth/me answer carries is_admin"
    );

    let normal_server = StandIn::start();
    normal_server.add_user("reader@example.com", "correct horse battery");
    let normal_client = AuthClient::new(&normal_server.base).expect("a client");
    let normal = normal_client
        .sign_in("reader@example.com", "correct horse battery")
        .expect("the normal sign in works");
    let token = normal.token().expect("a session token");
    let reader = normal_client
        .me(token)
        .expect("the service answers")
        .expect("the session is signed in");
    assert!(!reader.is_admin, "a normal account stays without the role");
}

#[test]
fn a_wrong_password_returns_the_same_plain_sentence_as_the_web() {
    let server = StandIn::start();
    server.add_user("reader@example.com", "correct horse battery");
    let client = AuthClient::new(&server.base).expect("a client");
    let error = client
        .sign_in("reader@example.com", "wrong password here")
        .expect_err("the wrong password is refused");
    assert_eq!(error, BAD_SIGN_IN);
    assert_eq!(server.sessions(), 0);
}

#[test]
fn too_many_tries_returns_the_same_plain_sentence_as_the_web() {
    let server = StandIn::start();
    server.add_user("limit@example.com", "correct horse battery");
    let client = AuthClient::new(&server.base).expect("a client");
    let mut last = String::new();
    for _ in 0..11 {
        last = client
            .sign_in("limit@example.com", "wrong password here")
            .expect_err("a wrong password is refused");
    }
    assert_eq!(last, TOO_MANY);
}
