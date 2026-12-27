//! `lumcroft login`, `lumcroft logout` and `lumcroft whoami`.
//!
//! The sign in is the browser approval flow of the Lumcroft service: the
//! terminal asks for a short code, the reader approves it on the website
//! while signed in, and the terminal collects its own session token. The
//! token is kept in the system keychain when it works, otherwise in a private
//! 0600 file, and it is never printed.

use std::io::IsTerminal;
use std::time::{Duration, Instant};

use lumcroft_account::{AuthClient, DevicePoll};

/// Sign in to a Lumcroft account from the terminal.
pub fn login(no_browser: bool) -> Result<(), String> {
    let client = AuthClient::from_env()?;
    let code = client.device_start("lumcroft-cli")?;
    println!(
        "Open this link in a browser, or open {} and enter the code:",
        code.verification_uri,
    );
    println!("  {}", code.verification_uri_complete);
    println!("  code: {}", code.user_code);
    println!("Sign in there if needed, then approve this terminal.");
    if !no_browser && std::io::stdout().is_terminal() {
        open_browser(&code.verification_uri_complete);
    }
    println!("Waiting for approval...");
    let wait = Duration::from_secs(code.interval.clamp(1, 60));
    let started = Instant::now();
    loop {
        if started.elapsed() >= Duration::from_secs(code.expires_in.max(1)) {
            return Err("The sign in code expired. Run `lumcroft login` again.".to_string());
        }
        match client.device_poll(&code.device_code)? {
            DevicePoll::Pending => std::thread::sleep(wait),
            DevicePoll::SignedIn(account) => {
                let place = lumcroft_account::store_cli_account(&account)?;
                let who = if account.email.trim().is_empty() {
                    account.user_id.clone()
                } else {
                    account.email.clone()
                };
                println!("Signed in as {who}. Session kept in {place}.");
                let theme = lumcroft_shelf::Shelf::remote(
                    &lumcroft_account::api_url(),
                    account.token()?,
                    lumcroft_shelf::data_dir()
                        .map(|folder| folder.join(lumcroft_shelf::SHELF_FILE))
                        .unwrap_or_default(),
                )
                .and_then(|shelf| shelf.settings())
                .ok()
                .map(|settings| crate::reader::themes::chosen(&settings));
                if let Some(theme) = theme {
                    println!("Account theme: {theme}.");
                }
                return Ok(());
            }
        }
    }
}

/// Sign out of the account on this computer and end the session on the service.
pub fn logout() -> Result<(), String> {
    let account = lumcroft_account::saved_account()
        .ok_or_else(|| "no Lumcroft account is signed in on this computer".to_string())?;
    let token = account.token()?.to_string();
    let was_cli = lumcroft_account::stored_cli_account()
        .map(|stored| stored.session_token.as_deref() == Some(token.as_str()))
        .unwrap_or(false);
    let mut warning = None;
    match AuthClient::from_env() {
        Ok(client) => {
            if let Err(error) = client.sign_out(&token) {
                warning = Some(error);
            }
        }
        Err(error) => warning = Some(error),
    }
    lumcroft_account::forget_cli_account();
    let desktop = lumcroft_account::keychain_account()
        .map(|stored| stored.session_token.as_deref() == Some(token.as_str()))
        .unwrap_or(false);
    if !was_cli || desktop {
        lumcroft_account::forget_keychain_account();
    }
    match warning {
        Some(error) => println!("Signed out on this computer. The service said: {error}"),
        None => println!("Signed out on this computer."),
    }
    Ok(())
}

/// Show who is signed in on this computer.
pub fn whoami() -> Result<(), String> {
    let account = lumcroft_account::saved_account().ok_or_else(|| {
        "no Lumcroft account is signed in on this computer; run `lumcroft login`".to_string()
    })?;
    let token = account.token()?;
    let client = AuthClient::from_env()?;
    match client.me(token)? {
        Some(user) => {
            println!(
                "email  {}",
                if user.email.is_empty() {
                    &account.email
                } else {
                    &user.email
                }
            );
            println!("user   {}", user.user_id);
            println!("role   {}", if user.is_admin { "admin" } else { "reader" });
            Ok(())
        }
        None => Err("Your sign in has ended. Run `lumcroft login` to sign in again.".to_string()),
    }
}

/// Try to open the approval page in the desktop browser. A missing browser is
/// not an error: the link is already on the screen.
fn open_browser(url: &str) {
    #[cfg(target_os = "macos")]
    let command = ("open", vec![url]);
    #[cfg(target_os = "windows")]
    let command = ("cmd", vec!["/C", "start", "", url]);
    #[cfg(all(unix, not(target_os = "macos")))]
    let command = ("xdg-open", vec![url]);
    let (program, args) = command;
    let _ = std::process::Command::new(program)
        .args(args)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
}
