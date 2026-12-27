//! Tests for terminal sign in, the account shelf and theme sync.
//!
//! Each test runs the real binary against a small local stand in for the
//! Lumcroft service. The stand in keeps one shelf document in memory and
//! answers the same routes as the Worker.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

fn binary() -> &'static str {
    env!("CARGO_BIN_EXE_lumcroft-cli")
}

fn scratch(name: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let folder = std::env::temp_dir().join(format!("lumcroft-cli-account-{name}-{nanos}"));
    std::fs::create_dir_all(&folder).expect("create the folder");
    folder
}

struct Service {
    url: String,
    puts: Arc<Mutex<Vec<Value>>>,
    calls: Arc<Mutex<Vec<String>>>,
}

fn serve(doc: Value) -> Service {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind the stand in");
    let url = format!("http://{}", listener.local_addr().expect("an address"));
    let doc = Arc::new(Mutex::new(doc));
    let puts = Arc::new(Mutex::new(Vec::new()));
    let calls = Arc::new(Mutex::new(Vec::new()));
    let shared = (doc.clone(), puts.clone(), calls.clone());
    let base = url.clone();
    std::thread::spawn(move || {
        let (doc, puts, calls) = shared;
        let url = base;
        let starts = AtomicUsize::new(0);
        for stream in listener.incoming() {
            // The counter is shared by every request of this stand in.
            let Ok(mut stream) = stream else { continue };
            let Ok(copy) = stream.try_clone() else {
                continue;
            };
            let mut reader = BufReader::new(copy);
            let mut line = String::new();
            if reader.read_line(&mut line).is_err() {
                continue;
            }
            let mut length = 0usize;
            let mut token = false;
            loop {
                let mut header = String::new();
                if reader.read_line(&mut header).is_err() || header.trim().is_empty() {
                    break;
                }
                let lower = header.to_ascii_lowercase();
                if let Some(value) = lower.strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap_or(0);
                }
                if lower.starts_with("authorization: bearer session-token") {
                    token = true;
                }
            }
            let mut body = vec![0u8; length];
            let _ = reader.read_exact(&mut body);
            let text = String::from_utf8_lossy(&body).to_string();
            let parts: Vec<&str> = line.split_whitespace().collect();
            let method = parts.first().copied().unwrap_or("");
            let path = parts.get(1).copied().unwrap_or("");
            calls.lock().unwrap().push(format!("{method} {path}"));
            let (status, answer) = match (method, path) {
                ("POST", "/v1/auth/device/start") => {
                    let first = starts.fetch_add(1, Ordering::SeqCst) == 0;
                    (
                        200,
                        json!({
                            "device_code": if first { "bad-code" } else { "device-secret" },
                            "user_code": "ABCD-EFGH",
                            "verification_uri": format!("{url}/device.html"),
                            "verification_uri_complete": format!("{url}/device.html?code=ABCD-EFGH"),
                            "expires_in": 600,
                            "interval": 0
                        }),
                    )
                }
                ("POST", "/v1/auth/device/token") => {
                    let asked: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                    if asked["device_code"] == "bad-code" {
                        (400, json!({"error": "That code is wrong or has expired."}))
                    } else {
                        (
                            200,
                            json!({
                                "pending": false,
                                "token": "session-token",
                                "user": {"id": "user-1", "email": "artem@example.com"}
                            }),
                        )
                    }
                }
                ("GET", "/v1/auth/me") if token => (
                    200,
                    json!({"user": {"id": "user-1", "email": "artem@example.com", "is_admin": false}}),
                ),
                ("GET", "/v1/auth/me") => (401, json!({"error": "Sign in first."})),
                ("POST", "/v1/auth/logout") if token => (200, json!({"ok": true})),
                ("GET", "/v1/shelf") if token => (200, doc.lock().unwrap().clone()),
                ("PUT", "/v1/shelf") if token => {
                    let value: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                    puts.lock().unwrap().push(value.clone());
                    *doc.lock().unwrap() = value;
                    (200, json!({"ok": true}))
                }
                _ => (401, json!({"error": "Sign in first."})),
            };
            let answer = answer.to_string();
            let head = format!(
                "HTTP/1.1 {status} {}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                if status == 200 { "OK" } else { "Bad Request" },
                answer.len()
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(answer.as_bytes());
        }
    });
    Service { url, puts, calls }
}

fn run(home: &Path, api: &str, args: &[&str]) -> Output {
    Command::new(binary())
        .args(args)
        .env("HOME", home)
        .env("XDG_CONFIG_HOME", home.join("config"))
        .env("PAGEFOLD_API_URL", api)
        .env("LUMCROFT_CLI_ACCOUNT_FILE", home.join("cli-account.json"))
        .env_remove("DATABASE_URL")
        .env_remove("PAGEFOLD_USER_ID")
        .output()
        .expect("the binary runs")
}

fn ok(output: &Output) -> Value {
    assert!(
        output.status.success(),
        "the command failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).expect("stdout is one JSON value")
}

fn field<'a>(value: &'a Value, name: &str) -> &'a str {
    value[name].as_str().expect("a string field")
}

/// A real shelf document, made by the binary, with the website theme in the
/// place the website keeps it and a different old theme in `theme`.
fn account_shelf(home: &Path) -> Value {
    let file = home.join("seed-shelf.json");
    let output = Command::new(binary())
        .args([
            "--shelf",
            file.to_str().expect("a path"),
            "shelf",
            "settings",
            "--set",
            "theme=paper",
        ])
        .env("HOME", home)
        .env("LUMCROFT_CLI_ACCOUNT_FILE", home.join("missing.json"))
        .env_remove("DATABASE_URL")
        .env_remove("PAGEFOLD_USER_ID")
        .output()
        .expect("the binary runs");
    assert!(output.status.success());
    let mut shelf: Value =
        serde_json::from_str(&std::fs::read_to_string(&file).expect("the seed shelf"))
            .expect("a shelf document");
    shelf["settings"]["theme"] = json!("night");
    shelf["settings"]["extra"]["pagefold_web_theme"] = json!("paper");
    shelf["settings"]["extra"]["theme_updated_at"] = json!("100");
    shelf
}

#[test]
fn login_stores_the_session_uses_the_account_shelf_and_syncs_the_theme() {
    let home = scratch("login");
    let service = serve(account_shelf(&home));

    // Signed out: the account commands say how to sign in.
    let whoami = run(&home, &service.url, &["whoami"]);
    assert!(!whoami.status.success());
    assert!(
        String::from_utf8_lossy(&whoami.stderr).contains("lumcroft login"),
        "signed out whoami points to login: {}",
        String::from_utf8_lossy(&whoami.stderr)
    );
    let list = run(&home, &service.url, &["shelf", "list"]);
    assert!(!list.status.success());
    assert!(String::from_utf8_lossy(&list.stderr).contains("lumcroft login"));

    // A wrong or expired code stops the sign in and stores nothing.
    let bad = run(&home, &service.url, &["login", "--no-browser"]);
    assert!(!bad.status.success(), "the wrong code is refused");
    assert!(
        String::from_utf8_lossy(&bad.stderr).contains("wrong or has expired"),
        "the error is plain: {}",
        String::from_utf8_lossy(&bad.stderr)
    );
    assert!(
        !home.join("cli-account.json").exists(),
        "nothing is stored after a bad code"
    );

    let login = run(&home, &service.url, &["login", "--no-browser"]);
    assert!(
        login.status.success(),
        "login failed: {}",
        String::from_utf8_lossy(&login.stderr)
    );
    let shown = String::from_utf8_lossy(&login.stdout).to_string();
    assert!(
        shown.contains("ABCD-EFGH"),
        "the short code is shown: {shown}"
    );
    assert!(shown.contains("/device.html"), "the link is shown: {shown}");
    assert!(
        shown.contains("artem@example.com"),
        "the account is shown: {shown}"
    );
    assert!(
        !shown.contains("session-token"),
        "the session token is never printed"
    );
    assert!(
        !shown.contains("device-secret"),
        "the device code is never printed"
    );
    assert!(
        shown.contains("Account theme: paper"),
        "the account theme is shown: {shown}"
    );

    let stored = std::fs::read_to_string(home.join("cli-account.json")).expect("the session file");
    assert!(stored.contains("session-token"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(home.join("cli-account.json"))
            .expect("the session file")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600, "the session file is private");
    }

    // The account theme from the website wins over the old setting.
    let status = run(&home, &service.url, &["shelf", "status"]);
    assert!(
        status.status.success(),
        "status failed: {}",
        String::from_utf8_lossy(&status.stderr)
    );
    let status_text = String::from_utf8_lossy(&status.stdout).to_string();
    assert!(status_text.contains("theme: paper"), "{status_text}");
    assert!(
        status_text.contains("account: artem@example.com"),
        "{status_text}"
    );

    // A theme change in the terminal is saved back to the account.
    let changed = ok(&run(
        &home,
        &service.url,
        &["shelf", "settings", "--set", "theme=leather", "--json"],
    ));
    assert_eq!(field(&changed, "theme"), "leather");
    assert_eq!(
        field(&changed["extra"], "pagefold_web_theme"),
        "leather",
        "the website sees the chosen theme"
    );
    assert!(!field(&changed["extra"], "theme_updated_at").is_empty());
    let saved = service
        .puts
        .lock()
        .unwrap()
        .last()
        .cloned()
        .expect("a shelf save");
    assert_eq!(
        field(&saved["settings"]["extra"], "pagefold_web_theme"),
        "leather"
    );
    assert_eq!(field(&saved["settings"], "theme"), "leather");

    // The next command follows the saved account theme.
    let after = run(&home, &service.url, &["shelf", "status"]);
    assert!(String::from_utf8_lossy(&after.stdout).contains("theme: leather"));

    // Every theme name from the shared file can be chosen and kept.
    for name in ["paper", "night", "sepia", "nord"] {
        let output = ok(&run(
            &home,
            &service.url,
            &[
                "shelf",
                "settings",
                "--set",
                &format!("theme={name}"),
                "--json",
            ],
        ));
        assert_eq!(field(&output, "theme"), name);
        assert_eq!(field(&output["extra"], "pagefold_web_theme"), name);
    }
    // An unknown theme is refused before anything is saved.
    let puts_before = service.puts.lock().unwrap().len();
    let unknown = run(
        &home,
        &service.url,
        &["shelf", "settings", "--set", "theme=no-such-theme"],
    );
    assert!(!unknown.status.success());
    assert!(String::from_utf8_lossy(&unknown.stderr).contains("there is no theme called"));
    assert_eq!(service.puts.lock().unwrap().len(), puts_before);

    // The signed in commands act on the account shelf.
    let whoami = run(&home, &service.url, &["whoami"]);
    assert!(whoami.status.success());
    let who = String::from_utf8_lossy(&whoami.stdout);
    assert!(who.contains("artem@example.com"));
    assert!(who.contains("user-1"));
    let sync = run(&home, &service.url, &["shelf", "sync"]);
    assert!(sync.status.success());
    let sync_text = String::from_utf8_lossy(&sync.stdout);
    assert!(sync_text.contains("account theme: nord"), "{sync_text}");

    // Log out removes the local session and ends it on the service.
    let logout = run(&home, &service.url, &["logout"]);
    assert!(
        logout.status.success(),
        "logout failed: {}",
        String::from_utf8_lossy(&logout.stderr)
    );
    assert!(
        !home.join("cli-account.json").exists(),
        "the local session is removed"
    );
    assert!(service
        .calls
        .lock()
        .unwrap()
        .iter()
        .any(|call| call == "POST /v1/auth/logout"));
    let again = run(&home, &service.url, &["whoami"]);
    assert!(!again.status.success());
}

#[test]
fn a_local_shelf_file_still_works_signed_out() {
    let home = scratch("offline");
    let shelf = home.join("shelf.json");
    let output = Command::new(binary())
        .args([
            "--shelf",
            shelf.to_str().expect("a path"),
            "shelf",
            "settings",
            "--set",
            "theme=paper",
            "--json",
        ])
        .env("HOME", &home)
        .env("LUMCROFT_CLI_ACCOUNT_FILE", home.join("missing.json"))
        .env_remove("DATABASE_URL")
        .env_remove("PAGEFOLD_USER_ID")
        .output()
        .expect("the binary runs");
    let value = ok(&output);
    assert_eq!(field(&value, "theme"), "paper");
    assert_eq!(field(&value["extra"], "pagefold_web_theme"), "paper");
}
