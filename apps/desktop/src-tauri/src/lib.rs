//! Lumcroft desktop and phone: the commands that read files and pages, keep
//! state, and the window that draws a book.
//!
//! The state lives in the shelf that the terminal uses too, so a position or a
//! highlight made in one front end shows in the other. Every command below is a
//! thin shell over `lumcroft-app`: the words of the window in, shelf work, the
//! words of the window out.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::process::Child;
#[cfg(target_os = "macos")]
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

mod account;

use lumcroft_account::Account;
use lumcroft_app::{
    Collection, FolderBrowse, FolderScanResult, FolderState, Highlight, LibraryEntry, Note,
    ReadingPosition, Settings, Shelf,
};
use lumcroft_core::Document;
use serde::Serialize;
#[cfg(target_os = "macos")]
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{Emitter, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_opener::OpenerExt;

/// Files the reader can open, the same list the frontend uses.
///
/// This holds every ending that `lumcroft-cli formats` prints, except `doc`,
/// `xls`, `ppt` and `cbr`, which Lumcroft refuses and explains instead. The
/// test in `crates/lumcroft-cli/tests/app_lists.rs` keeps both lists in step.
const OPENABLE: &[&str] = &[
    "txt", "text", "log", "out", "err", "md", "markdown", "mdown", "mkd", "html", "htm", "xhtml",
    "epub", "docx", "pdf", "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "svg",
    "avif", "mobi", "prc", "azw3", "azw", "fb2", "rtf", "odt", "ott", "ods", "ots", "cbz", "csv",
    "tsv", "xlsx", "xlsm", "json", "yaml", "yml", "pptx", "srt", "vtt", "lrc",
];

/// State that lives as long as the window.
struct AppState {
    /// The shelf, once an account is signed in and something asked for it.
    shelf: Mutex<Option<Shelf>>,
    /// The account on this computer. No shelf opens without one.
    account: Mutex<Option<Account>>,
    /// The one system voice that is speaking, and the number that tells an old
    /// sentence to stop when a new one starts.
    speech: Arc<Mutex<SpeechJob>>,
}

impl AppState {
    /// The account that is signed in on this computer.
    fn account(&self) -> Option<Account> {
        self.account.lock().ok().and_then(|held| held.clone())
    }

    fn set_account(&self, account: Account) {
        if let Ok(mut held) = self.account.lock() {
            *held = Some(account);
        }
    }

    fn forget_account(&self) {
        if let Ok(mut held) = self.account.lock() {
            *held = None;
        }
    }

    fn set_shelf(&self, shelf: Shelf) {
        if let Ok(mut held) = self.shelf.lock() {
            *held = Some(shelf);
        }
    }

    fn forget_shelf(&self) {
        if let Ok(mut held) = self.shelf.lock() {
            *held = None;
        }
    }

    /// The shelf of the signed in account, opened on the first call.
    ///
    /// With no account there is no shelf at all: the answer is one sentence and
    /// no file is opened, so the local shelf can never come back by accident.
    fn shelf(&self) -> Result<Shelf, String> {
        if let Ok(held) = self.shelf.lock() {
            if let Some(shelf) = held.clone() {
                return Ok(shelf);
            }
        }
        let account = self
            .account()
            .ok_or_else(|| lumcroft_account::SIGN_IN.to_string())?;
        let token = account.token()?;
        let folder = lumcroft_shelf::data_dir().ok_or_else(|| {
            "Lumcroft cannot find the folder for your shelf on this computer.".to_string()
        })?;
        // The shelf is the Neon account shelf, reached through the service
        // with the session token that is already in the keychain. The browser
        // reads the same rows after signing in with the same email and password.
        let shelf = Shelf::remote(
            &lumcroft_account::api_url(),
            token,
            folder.join(lumcroft_shelf::SHELF_FILE),
        )
        .map_err(|error| error.to_string())?;
        self.set_shelf(shelf.clone());
        Ok(shelf)
    }
}

#[derive(Default)]
struct SpeechJob {
    id: u64,
    child: Option<Child>,
}

/// One voice that the system gives the reader.
#[derive(Serialize)]
struct SystemVoice {
    name: String,
    lang: String,
}

/// One parsed book, ready to be drawn.
#[derive(Serialize)]
struct OpenedBook {
    path: String,
    document: Document,
    position: ReadingPosition,
    /// For a web book: the address of the next part, so the reader can go on
    /// without pasting the link of the next chapter.
    next: Option<String>,
    /// One line for the reader when the page could not join a book.
    notice: Option<String>,
}

/// The answer of one page saved from the browser screen.
#[derive(Serialize)]
struct SavedWebPage {
    entry: LibraryEntry,
    updated: bool,
}

/// The look of the shelf, the reader's name, and where the shelf lives.
#[derive(Serialize)]
struct Appearance {
    theme: String,
    name: String,
    shelf_path: String,
    /// Which place the shelf uses: the local file or the database.
    storage: lumcroft_shelf::StorageStatus,
    /// The same place in one sentence for the Storage card.
    storage_sentence: String,
}

/// A file that sits in the app folder on a phone.
#[derive(Serialize)]
struct PhoneFile {
    path: String,
    name: String,
    modified: u64,
}

/// Start the window and the commands behind it.
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init());
    // The updater and the restart command are desktop only. The menu item and
    // the launch check both open the app's own update notice.
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .on_menu_event(|app, event| {
            if event.id().as_ref() == "lumcroft-check-updates" {
                let _ = app.emit("lumcroft:check-updates", ());
            }
        });
    // Without this hook Tauri's default on macOS and iOS is to reload the
    // webview at once when the system ends its web process
    // (tauri-runtime-wry/src/lib.rs, the web content process termination
    // handler). The window then closes and opens by itself with no word to
    // the reader. Take the hook over: log the reason and show the app's own
    // failed state with Try again instead.
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let builder = builder.on_web_content_process_terminate(on_web_content_process_lost);
    builder
        .setup(|app| {
            // macOS draws its own bar for the app. Keep only the items that a
            // keyboard needs: Hide and Quit for the app, Copy, Paste and
            // Select All for a text field. The app has no long list of its own
            // items in the system bar.
            #[cfg(target_os = "macos")]
            {
                let check_updates =
                    MenuItemBuilder::with_id("lumcroft-check-updates", "Check for Updates…")
                        .build(app)?;
                let app_menu = SubmenuBuilder::new(app, "Lumcroft")
                    .item(&check_updates)
                    .separator()
                    .hide()
                    .separator()
                    .quit()
                    .build()?;
                let edit_menu = SubmenuBuilder::new(app, "Edit")
                    .copy()
                    .paste()
                    .select_all()
                    .build()?;
                let menu = MenuBuilder::new(app)
                    .items(&[&app_menu, &edit_menu])
                    .build()?;
                app.set_menu(menu)?;
            }

            // On every platform this is the app data folder of the app, which
            // iOS, Android, macOS, Windows and Linux each report themselves.
            // It is also where the files of the old store still lie.
            let folder = app.path().app_data_dir()?;
            // The account from the last run. The shelf opens for it only when a
            // page asks for something, and never before.
            let state = AppState {
                shelf: Mutex::new(None),
                account: Mutex::new(account::remembered()),
                speech: Arc::new(Mutex::new(SpeechJob::default())),
            };
            if state.account().is_some() {
                if let Ok(shelf) = state.shelf() {
                    // A failed import leaves its mark unset, so the next start
                    // tries again. It must not stop the window.
                    let _ = lumcroft_app::prepare(&shelf, &folder);
                }
            }
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_book,
            read_pdf,
            open_web,
            refresh_web,
            fetch_web_page,
            save_web_page,
            read_clipboard,
            app_platform,
            system_voices,
            speak_text,
            stop_speech,
            phone_files,
            recent_books,
            remove_book,
            clear_library,
            load_settings,
            save_settings,
            save_position,
            reading_sessions,
            save_reading_session,
            account::reading_stats,
            account::save_reading_stats,
            account::notifications_list,
            account::notification_read,
            account::notifications_read_all,
            highlights,
            save_highlight,
            update_highlight,
            remove_highlight,
            add_highlight,
            notes,
            save_note,
            remove_note,
            add_note,
            write_clipboard,
            bookmarks,
            add_bookmark,
            remove_bookmark,
            book_details,
            book_rating,
            set_book_rating,
            collections,
            add_to_collection,
            folder_state,
            browse_folder,
            add_folder,
            remove_folder,
            refresh_folders,
            store_search,
            store_add,
            appearance,
            set_appearance,
            open_external,
            account::account,
            account::account_sign_in,
            account::account_register,
            account::account_sign_out,
            account::account_delete,
            account::account_import,
            account::account_import_check,
            account::account_import_dismiss
        ])
        .run(tauri::generate_context!())
        .expect("cannot start the Lumcroft window");
}

/// The failed state address: the app's own page with a mark that the frontend
/// reads. Navigating here replaces the lost page; it does not reload it.
#[cfg_attr(not(any(target_os = "macos", target_os = "ios")), allow(dead_code))]
fn failed_state_url<R: tauri::Runtime>(webview: &tauri::Webview<R>) -> Option<tauri::Url> {
    let mut url = webview.url().ok()?;
    url.set_path("/");
    url.set_query(Some("webview-lost=1"));
    url.set_fragment(None);
    Some(url)
}

/// One short line for the log file, with the time in Unix seconds.
fn webview_lost_line(label: &str, reason: &str, at: u64) -> String {
    format!("{at} webview lost ({label}): {reason}\n")
}

/// Write the reason to `<platform log folder>/webview.log`.
///
/// On macOS this is `~/Library/Logs/dev.lumcroft.app/webview.log`. The write is
/// best effort: a missing log folder must never stop the failed state.
#[cfg_attr(not(any(target_os = "macos", target_os = "ios")), allow(dead_code))]
fn log_webview_lost<R: tauri::Runtime>(app: &tauri::AppHandle<R>, label: &str, reason: &str) {
    let Ok(folder) = app.path().app_log_dir() else {
        return;
    };
    if std::fs::create_dir_all(&folder).is_err() {
        return;
    }
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    let line = webview_lost_line(label, reason, at);
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(folder.join("webview.log"))
    {
        let _ = file.write_all(line.as_bytes());
    }
}

/// The system ended the web process of the window.
///
/// The default Tauri hook reloads the page silently. This one logs the short
/// reason and opens the in-app failed state, where the reader can press Try
/// again. No native dialog is shown.
#[cfg(any(target_os = "macos", target_os = "ios"))]
fn on_web_content_process_lost<R: tauri::Runtime>(webview: &tauri::Webview<R>) {
    let label = webview.label().to_string();
    let app = webview.app_handle();
    log_webview_lost(app, &label, "the system ended the window web process");
    match failed_state_url(webview) {
        Some(url) => {
            if let Err(error) = webview.navigate(url) {
                log_webview_lost(
                    app,
                    &label,
                    &format!("the failed state could not open: {error}"),
                );
            }
        }
        None => log_webview_lost(
            app,
            &label,
            "the page address could not be read, so the failed state did not open",
        ),
    }
}

/// The system the app runs on, so the frontend can use the phone layout.
#[tauri::command]
fn app_platform() -> &'static str {
    if cfg!(target_os = "ios") {
        "ios"
    } else if cfg!(target_os = "android") {
        "android"
    } else {
        std::env::consts::OS
    }
}

/// The voices that the macOS `say` command gives. Other systems answer with
/// an empty list, because the web engine is the only voice there.
#[tauri::command]
fn system_voices() -> Vec<SystemVoice> {
    #[cfg(target_os = "macos")]
    {
        let output = Command::new("say").arg("-v").arg("?").output();
        match output {
            Ok(output) => {
                let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
                text.push('\n');
                text.push_str(&String::from_utf8_lossy(&output.stderr));
                parse_say_voices(&text)
            }
            Err(_) => Vec::new(),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        Vec::new()
    }
}

/// Read the list that `say -v ?` prints.
///
/// A line is a name, a locale such as `en_US`, and a comment. A name may hold
/// a space, so the locale is found first and the name is the text before it.
#[cfg(target_os = "macos")]
fn parse_say_voices(output: &str) -> Vec<SystemVoice> {
    let mut voices = Vec::new();
    for line in output.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        let Some(lang) = tokens.iter().copied().find(|token| {
            token.len() == 5
                && token.as_bytes()[2] == b'_'
                && token
                    .chars()
                    .all(|letter| letter.is_ascii_alphanumeric() || letter == '_')
        }) else {
            continue;
        };
        let Some(at) = line.find(lang) else {
            continue;
        };
        let name = line[..at].trim();
        if name.is_empty() || name.eq_ignore_ascii_case("voice") {
            continue;
        }
        voices.push(SystemVoice {
            name: name.to_string(),
            lang: lang.to_string(),
        });
    }
    voices
}

/// Speak one sentence with the macOS voice. The command waits for the voice,
/// so the reader knows when the sentence ends.
#[tauri::command]
async fn speak_text(
    state: tauri::State<'_, AppState>,
    text: String,
    voice: Option<String>,
    rate: f64,
) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (state, text, voice, rate);
        Err("Speech is not available on this system.".to_string())
    }
    #[cfg(target_os = "macos")]
    {
        let speech = state.speech.clone();
        let id = {
            let mut job = speech
                .lock()
                .map_err(|_| "speech state is locked".to_string())?;
            job.id = job.id.wrapping_add(1);
            if let Some(mut old) = job.child.take() {
                let _ = old.kill();
                let _ = old.wait();
            }
            job.id
        };
        tauri::async_runtime::spawn_blocking(move || speak_blocking(speech, id, text, voice, rate))
            .await
            .map_err(|error| error.to_string())?
    }
}

#[cfg(target_os = "macos")]
fn speak_blocking(
    speech: Arc<Mutex<SpeechJob>>,
    id: u64,
    text: String,
    voice: Option<String>,
    rate: f64,
) -> Result<(), String> {
    let words = (180.0 * rate.clamp(0.5, 3.0)).round().clamp(80.0, 500.0);
    let mut command = Command::new("say");
    command.arg("-r").arg(words.to_string());
    if let Some(name) = voice
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        command.arg("-v").arg(name);
    }
    command.arg("--").arg(text);
    command.stdout(Stdio::null()).stderr(Stdio::null());
    let child = command
        .spawn()
        .map_err(|error| format!("cannot start the system voice: {error}"))?;
    {
        let mut job = speech
            .lock()
            .map_err(|_| "speech state is locked".to_string())?;
        if job.id != id {
            return Err("speech stopped".to_string());
        }
        job.child = Some(child);
    }
    loop {
        let status = {
            let mut job = speech
                .lock()
                .map_err(|_| "speech state is locked".to_string())?;
            if job.id != id {
                return Err("speech stopped".to_string());
            }
            match job.child.as_mut() {
                Some(child) => child.try_wait().map_err(|error| error.to_string())?,
                None => return Err("speech stopped".to_string()),
            }
        };
        if let Some(status) = status {
            let mut job = speech
                .lock()
                .map_err(|_| "speech state is locked".to_string())?;
            if job.id == id {
                job.child = None;
            }
            return if status.success() {
                Ok(())
            } else {
                Err("speech stopped".to_string())
            };
        }
        std::thread::sleep(Duration::from_millis(40));
    }
}

/// Stop the sentence that is speaking, if there is one.
#[tauri::command]
fn stop_speech(state: tauri::State<'_, AppState>) -> Result<(), String> {
    let mut job = state
        .speech
        .lock()
        .map_err(|_| "speech state is locked".to_string())?;
    job.id = job.id.wrapping_add(1);
    if let Some(mut child) = job.child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    Ok(())
}

/// Parse a file or open a saved web page, then return the book.
///
/// Parsing a large PDF or EPUB takes time, so it runs on a blocking thread and
/// never freezes the window.
#[tauri::command]
async fn open_book(state: tauri::State<'_, AppState>, path: String) -> Result<OpenedBook, String> {
    if lumcroft_app::is_web(&path) {
        // The saved page holds its own text; the book holds every chapter of
        // the story, so the reader sees one book and not one book a chapter.
        let page = lumcroft_app::saved_page(&state.shelf()?, &path)?.ok_or_else(|| {
            "this page is not saved yet, open its address again to fetch it".to_string()
        })?;
        if has_no_text(&page) {
            return Err(
                "this page has no text to read; open its address again to fetch it".to_string(),
            );
        }
        // Read the way on before the page is saved again, or the saved copy
        // would lose it.
        let next = lumcroft_app::saved_page_next(&state.shelf()?, &path)?;
        let entry =
            lumcroft_app::open_page_with_next(&state.shelf()?, &path, &page, next.as_deref())?;
        let document = lumcroft_app::book_document(&state.shelf()?, &path)?.unwrap_or(page);
        let next = lumcroft_app::book_next(&state.shelf()?, &path)?;
        return Ok(OpenedBook {
            path: entry.path,
            document,
            position: entry.position,
            next,
            notice: None,
        });
    }

    let file = PathBuf::from(&path);
    let parsed = file.clone();
    let document = tauri::async_runtime::spawn_blocking(move || lumcroft_core::parse_path(&parsed))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    if has_no_text(&document) {
        return Err("this book has no text to show".to_string());
    }

    let entry = lumcroft_app::open_file(&state.shelf()?, &file, &document)?;
    Ok(OpenedBook {
        path,
        document,
        position: entry.position,
        next: None,
        notice: None,
    })
}

/// Read the bytes of a PDF for the original-page view.
///
/// The bytes go back as a raw IPC response, not as a JSON list, so a 40 MB
/// PDF is not turned into a huge string. Reading runs on a blocking thread.
#[tauri::command]
async fn read_pdf(path: String) -> Result<tauri::ipc::Response, String> {
    let file = PathBuf::from(path);
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        const LIMIT: u64 = 64 * 1024 * 1024;
        let metadata =
            std::fs::metadata(&file).map_err(|_| "The PDF file could not be read.".to_string())?;
        if metadata.len() > LIMIT {
            return Err("This PDF is larger than 64 MB, so it was not opened.".to_string());
        }
        std::fs::read(&file).map_err(|_| "The PDF file could not be read.".to_string())
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// True when a document has no words to read.
fn has_no_text(document: &Document) -> bool {
    document
        .chapters
        .iter()
        .all(|chapter| chapter.blocks.is_empty())
}

/// Fetch a web page, keep a copy and return the book.
#[tauri::command]
async fn open_web(state: tauri::State<'_, AppState>, url: String) -> Result<OpenedBook, String> {
    let target = url.trim().to_string();
    if target.is_empty() {
        return Err("the address is empty".to_string());
    }
    // The type panel keeps the reader service switch, and the shelf keeps the
    // type panel. A shelf that cannot be read leaves the switch at its default.
    let reader_service = lumcroft_app::settings(&state.shelf()?)
        .map(|settings| settings.reader_service)
        .unwrap_or(true);
    let options = lumcroft_web::Options::new(reader_service);
    let address = target.clone();
    let flow = tauri::async_runtime::spawn_blocking(move || {
        lumcroft_web::load_flow_with_choices(&address, options)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())?;
    if has_no_text(&flow.document) {
        // A page that holds no words, such as a sign in page, must not replace
        // the copy on the shelf.
        return Err("the page has no text to read; the saved copy is unchanged".to_string());
    }

    let opened = lumcroft_app::open_web_page(
        &state.shelf()?,
        &target,
        &flow.document,
        flow.next.as_deref(),
    )?;
    // One line tells the reader when a reader service fetched the page, so a
    // page that the site builds with JavaScript is never passed as the site's
    // own text.
    let notice = opened.notice.or_else(|| {
        flow.document
            .metadata
            .read_via
            .as_ref()
            .map(|via| format!("read through {via}"))
    });
    // The chapter that was fetched is the one to show, even when it joined a
    // book that the reader has already read.
    Ok(OpenedBook {
        path: opened.entry.path.clone(),
        document: opened.document,
        position: ReadingPosition::new(opened.chapter, 0, 0.0),
        next: opened.next,
        notice,
    })
}

/// Fetch a web page again and replace the saved copy.
#[tauri::command]
async fn refresh_web(state: tauri::State<'_, AppState>, url: String) -> Result<OpenedBook, String> {
    open_web(state, url).await
}

/// Fetch a page through the existing fetch Worker for the browser screen.
///
/// The window cannot call the Worker directly, because the Worker only lets
/// the website origin read its answer. This command calls the same Worker
/// from Rust and returns its JSON unchanged.
#[tauri::command]
async fn fetch_web_page(url: String) -> Result<serde_json::Value, String> {
    let target = url.trim().to_string();
    if target.is_empty() {
        return Err("the address is empty".to_string());
    }
    let endpoint = reqwest::Url::parse_with_params(
        &format!("{}/", lumcroft_account::DEFAULT_API_URL),
        &[("url", target.as_str())],
    )
    .map_err(|error| error.to_string())?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(endpoint)
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|error| format!("The fetch service could not be reached. Check your connection and try again. ({error})"))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|error| format!("The fetch service stopped answering. ({error})"))?;
    if !status.is_success() {
        let words = body.trim();
        return Err(if words.is_empty() {
            format!("The fetch service answered {}.", status.as_u16())
        } else {
            words.to_string()
        });
    }
    serde_json::from_str(&body)
        .map_err(|_| "The fetch service sent an answer that could not be read.".to_string())
}

/// Save one fetched page to the shelf without opening the reader.
///
/// The same address replaces its saved copy and keeps its book and place.
#[tauri::command]
fn save_web_page(
    state: tauri::State<'_, AppState>,
    url: String,
    document: Document,
) -> Result<SavedWebPage, String> {
    let target = url.trim().to_string();
    if target.is_empty() {
        return Err("the address is empty".to_string());
    }
    if has_no_text(&document) {
        return Err("the page has no text to save".to_string());
    }
    let updated = state
        .shelf()?
        .saved_pages()
        .map_err(|error| error.to_string())?
        .iter()
        .any(|page| page.url == target);
    let opened = lumcroft_app::open_web_page(&state.shelf()?, &target, &document, None)?;
    Ok(SavedWebPage {
        entry: opened.entry,
        updated,
    })
}

/// Text that is on the clipboard. iOS has no clipboard plugin permission, so a
/// failure is reported and the field stays empty.
#[tauri::command]
fn read_clipboard(app: tauri::AppHandle) -> Result<String, String> {
    app.clipboard()
        .read_text()
        .map_err(|error| error.to_string())
}

/// Files that are already in the app folder on a phone.
///
/// `Documents` is the folder the Files app shows for Lumcroft, and `Inbox` is
/// where iOS puts a file that is sent with "Open in Lumcroft". No file dialog is
/// needed for either of them.
#[tauri::command]
fn phone_files(app: tauri::AppHandle) -> Result<Vec<PhoneFile>, String> {
    let Ok(documents) = app.path().document_dir() else {
        return Ok(Vec::new());
    };
    let mut roots = vec![documents.join("Inbox"), documents];
    let mut files: Vec<PhoneFile> = Vec::new();
    for root in roots.drain(..) {
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(extension) = path.extension().and_then(|value| value.to_str()) else {
                continue;
            };
            if !OPENABLE.contains(&extension.to_ascii_lowercase().as_str()) {
                continue;
            }
            let name = path
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("Untitled")
                .to_string();
            let modified = entry
                .metadata()
                .ok()
                .and_then(|meta| meta.modified().ok())
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_secs())
                .unwrap_or(0);
            files.push(PhoneFile {
                path: path.to_string_lossy().to_string(),
                name,
                modified,
            });
        }
    }
    files.sort_by(|left, right| right.modified.cmp(&left.modified));
    files.truncate(50);
    Ok(files)
}

/// Books on the start screen, most recently opened first.
#[tauri::command]
fn recent_books(state: tauri::State<'_, AppState>) -> Result<Vec<LibraryEntry>, String> {
    lumcroft_app::library(&state.shelf()?)
}

/// Remove one book from the start screen.
#[tauri::command]
fn remove_book(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<Vec<LibraryEntry>, String> {
    lumcroft_app::remove_book(&state.shelf()?, &path)
}

/// Remove every book from the start screen.
#[tauri::command]
fn clear_library(state: tauri::State<'_, AppState>) -> Result<Vec<LibraryEntry>, String> {
    lumcroft_app::clear_library(&state.shelf()?)
}

/// Reader settings, with defaults on the first run.
#[tauri::command]
fn load_settings(state: tauri::State<'_, AppState>) -> Result<Settings, String> {
    lumcroft_app::settings(&state.shelf()?)
}

/// Save reader settings and return the values that were kept.
#[tauri::command]
fn save_settings(
    state: tauri::State<'_, AppState>,
    settings: Settings,
) -> Result<Settings, String> {
    lumcroft_app::save_settings(&state.shelf()?, settings)
}

/// Save the reading position of a book and return the new library.
#[tauri::command]
fn save_position(
    state: tauri::State<'_, AppState>,
    path: String,
    position: ReadingPosition,
) -> Result<Vec<LibraryEntry>, String> {
    lumcroft_app::save_position(&state.shelf()?, &path, position)
}

/// Every reading session, for the Reading page.
#[tauri::command]
fn reading_sessions(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<lumcroft_app::ReadingSessionView>, String> {
    lumcroft_app::reading_sessions(&state.shelf()?)
}

/// Keep one stretch of reading and return it.
#[tauri::command]
fn save_reading_session(
    state: tauri::State<'_, AppState>,
    path: String,
    start: u64,
    end: u64,
    pages: u32,
    words: u32,
) -> Result<lumcroft_app::ReadingSessionView, String> {
    lumcroft_app::save_reading_session(&state.shelf()?, &path, start, end, pages, words)
}

/// Highlights of one book.
#[tauri::command]
fn highlights(state: tauri::State<'_, AppState>, path: String) -> Result<Vec<Highlight>, String> {
    lumcroft_app::highlights(&state.shelf()?, &path)
}

/// Add a highlight or replace the one with the same id.
#[tauri::command]
fn save_highlight(
    state: tauri::State<'_, AppState>,
    path: String,
    id: String,
    chapter: usize,
    block: usize,
    start: usize,
    end: usize,
    text: String,
    colour: String,
) -> Result<Highlight, String> {
    lumcroft_app::save_highlight(
        &state.shelf()?,
        &path,
        &id,
        chapter,
        block,
        start,
        end,
        &text,
        &colour,
    )
}

/// Change the colour of one highlight.
#[tauri::command]
fn update_highlight(
    state: tauri::State<'_, AppState>,
    path: String,
    id: String,
    colour: String,
) -> Result<Highlight, String> {
    lumcroft_app::update_highlight(&state.shelf()?, &path, &id, &colour)
}

/// Remove one highlight.
#[tauri::command]
fn remove_highlight(
    state: tauri::State<'_, AppState>,
    path: String,
    id: String,
) -> Result<bool, String> {
    lumcroft_app::remove_highlight(&state.shelf()?, &path, &id)
}

/// Add a highlight to one book and return it.
#[tauri::command]
fn add_highlight(
    state: tauri::State<'_, AppState>,
    path: String,
    chapter: usize,
    block: usize,
    text: String,
    colour: String,
) -> Result<Highlight, String> {
    lumcroft_app::add_highlight(&state.shelf()?, &path, chapter, block, &text, &colour)
}

/// Notes of one book.
#[tauri::command]
fn notes(state: tauri::State<'_, AppState>, path: String) -> Result<Vec<Note>, String> {
    lumcroft_app::notes(&state.shelf()?, &path)
}

/// Add a note or replace the one with the same id.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn save_note(
    state: tauri::State<'_, AppState>,
    path: String,
    id: String,
    chapter: usize,
    block: usize,
    start: usize,
    end: usize,
    text: String,
    highlight: Option<String>,
) -> Result<Note, String> {
    lumcroft_app::save_note(
        &state.shelf()?,
        &path,
        &id,
        chapter,
        block,
        start,
        end,
        &text,
        highlight.as_deref(),
    )
}

/// Remove one note.
#[tauri::command]
fn remove_note(
    state: tauri::State<'_, AppState>,
    path: String,
    id: String,
) -> Result<bool, String> {
    lumcroft_app::remove_note(&state.shelf()?, &path, &id)
}

/// Add a note to one book and return it.
#[tauri::command]
fn add_note(
    state: tauri::State<'_, AppState>,
    path: String,
    chapter: usize,
    block: usize,
    text: String,
) -> Result<Note, String> {
    lumcroft_app::add_note(&state.shelf()?, &path, chapter, block, &text)
}

/// Put text on the system clipboard. The same clipboard the window reads.
#[tauri::command]
fn write_clipboard(app: tauri::AppHandle, text: String) -> Result<bool, String> {
    app.clipboard()
        .write_text(text)
        .map(|_| true)
        .map_err(|error| error.to_string())
}

/// Bookmarks of one book.
#[tauri::command]
fn bookmarks(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<Vec<lumcroft_app::Bookmark>, String> {
    lumcroft_app::bookmarks(&state.shelf()?, &path)
}

/// Add a bookmark to one page and return it.
#[tauri::command]
fn add_bookmark(
    state: tauri::State<'_, AppState>,
    path: String,
    chapter: usize,
    block: usize,
    label: String,
) -> Result<lumcroft_app::Bookmark, String> {
    lumcroft_app::add_bookmark(&state.shelf()?, &path, chapter, block, &label)
}

/// Remove one bookmark.
#[tauri::command]
fn remove_bookmark(state: tauri::State<'_, AppState>, id: String) -> Result<bool, String> {
    lumcroft_app::remove_bookmark(&state.shelf()?, &id)
}

/// Collections of the shelf, in their chosen order.
#[tauri::command]
fn collections(state: tauri::State<'_, AppState>) -> Result<Vec<Collection>, String> {
    lumcroft_app::collections(&state.shelf()?)
}

/// Put one book in one collection of the shelf.
#[tauri::command]
fn add_to_collection(
    state: tauri::State<'_, AppState>,
    path: String,
    collection: String,
) -> Result<(), String> {
    let books = state.shelf()?.books().map_err(|error| error.to_string())?;
    let book = books
        .into_iter()
        .find(|book| book.location == path)
        .ok_or_else(|| format!("there is no book at {path}"))?;
    let collections = state
        .shelf()?
        .collections()
        .map_err(|error| error.to_string())?;
    let group = collections
        .into_iter()
        .find(|group| group.name == collection || group.id == collection)
        .ok_or_else(|| format!("there is no collection named {collection}"))?;
    state
        .shelf()?
        .add_to_collection(&book.id, &group.id)
        .map_err(|error| error.to_string())
}

/// True on a desktop, where a folder on this computer can be watched.
fn folders_supported() -> bool {
    !cfg!(any(target_os = "ios", target_os = "android"))
}

/// The folder page: watched folders, places to start from, and whether this
/// device can watch a folder at all.
#[tauri::command]
async fn folder_state(state: tauri::State<'_, AppState>) -> Result<FolderState, String> {
    if !folders_supported() {
        return Ok(lumcroft_app::folders_unsupported_state());
    }
    let shelf = state.shelf()?;
    tauri::async_runtime::spawn_blocking(move || lumcroft_app::folder_state(&shelf))
        .await
        .map_err(|error| error.to_string())?
}

/// List the subfolders of one folder for the app's own browse list.
#[tauri::command]
async fn browse_folder(path: Option<String>) -> Result<FolderBrowse, String> {
    if !folders_supported() {
        return Err(lumcroft_app::FOLDER_UNSUPPORTED_MESSAGE.to_string());
    }
    tauri::async_runtime::spawn_blocking(move || lumcroft_app::browse_folder(path.as_deref()))
        .await
        .map_err(|error| error.to_string())?
}

/// Remember one folder and scan it, away from the window thread.
#[tauri::command]
async fn add_folder(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<FolderScanResult, String> {
    if !folders_supported() {
        return Err(lumcroft_app::FOLDER_UNSUPPORTED_MESSAGE.to_string());
    }
    let shelf = state.shelf()?;
    tauri::async_runtime::spawn_blocking(move || lumcroft_app::add_watched_folder(&shelf, &path))
        .await
        .map_err(|error| error.to_string())?
}

/// Take one folder off the watch list and its books off the shelf.
#[tauri::command]
async fn remove_folder(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<FolderScanResult, String> {
    if !folders_supported() {
        return Err(lumcroft_app::FOLDER_UNSUPPORTED_MESSAGE.to_string());
    }
    let shelf = state.shelf()?;
    tauri::async_runtime::spawn_blocking(move || lumcroft_app::remove_watched_folder(&shelf, &path))
        .await
        .map_err(|error| error.to_string())?
}

/// Scan every watched folder now, away from the window thread.
#[tauri::command]
async fn refresh_folders(state: tauri::State<'_, AppState>) -> Result<FolderScanResult, String> {
    if !folders_supported() {
        return Err(lumcroft_app::FOLDER_UNSUPPORTED_MESSAGE.to_string());
    }
    let shelf = state.shelf()?;
    tauri::async_runtime::spawn_blocking(move || lumcroft_app::refresh_folders(&shelf))
        .await
        .map_err(|error| error.to_string())?
}

/// The folder that holds the store cache and the books it adds.
///
/// It always resolves to an absolute platform folder outside the repository.
/// A relative fallback would drop data into the folder the dev watchers watch.
fn store_folder(shelf: &Shelf) -> PathBuf {
    shelf
        .path()
        .parent()
        .map(|folder| folder.to_path_buf())
        .or_else(lumcroft_shelf::data_dir)
        .unwrap_or_else(|| std::env::temp_dir().join("lumcroft"))
}

/// The public domain books for one word and one subject, from the bundled index
/// and the live sources, or from the kept list.
#[tauri::command]
async fn store_search(
    state: tauri::State<'_, AppState>,
    query: String,
    subject: Option<String>,
) -> Result<lumcroft_catalog::Catalog, String> {
    let path = store_folder(&state.shelf()?).join("store-cache.json");
    let catalog = tauri::async_runtime::spawn_blocking(move || {
        lumcroft_catalog::search(&path, &query, subject.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?;
    Ok(catalog)
}

/// Download one book from the store, keep the file and add it to the shelf.
///
/// The file is kept under a temporary name until it reads as a book, so a bad
/// download leaves no broken file behind. Every failure names the reason and
/// says that the shelf did not change.
#[tauri::command]
async fn store_add(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    book: lumcroft_catalog::CatalogBook,
) -> Result<LibraryEntry, String> {
    let folder = store_folder(&state.shelf()?).join("store");
    std::fs::create_dir_all(&folder)
        .map_err(|error| format!("cannot make the store folder: {error}"))?;
    let name = book.id.replace(':', "-").replace('/', "-");
    let path = folder.join(format!("{name}.epub"));
    let part = folder.join(format!("{name}.part"));
    let address = book.download_url.clone();
    let from_store = lumcroft_app::StoreSource {
        name: source_name(&book.source).to_string(),
        url: book.source_url.clone(),
        licence: book.licence.clone(),
        licence_url: book.licence_url.clone(),
    };
    // The card draws a bar from these steps, so a slow source shows work.
    let id = book.id.clone();
    let progress = window.clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        lumcroft_catalog::download_with(&address, move |received, total| {
            let _ = progress.emit(
                "store-progress",
                serde_json::json!({ "id": id, "received": received, "total": total }),
            );
        })
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| format!("the download failed, so the shelf is unchanged ({error})"))?;
    std::fs::write(&part, &bytes)
        .map_err(|error| format!("cannot keep the book {}: {error}", part.display()))?;
    let opened = part.clone();
    let parsed =
        tauri::async_runtime::spawn_blocking(move || lumcroft_core::parse_path(&opened)).await;
    let document = match parsed {
        Ok(Ok(document)) => document,
        Ok(Err(error)) => {
            let _ = std::fs::remove_file(&part);
            return Err(format!(
                "the book file cannot be read, so the shelf is unchanged ({error})"
            ));
        }
        Err(error) => {
            let _ = std::fs::remove_file(&part);
            return Err(format!(
                "the book file cannot be read, so the shelf is unchanged ({error})"
            ));
        }
    };
    std::fs::rename(&part, &path)
        .map_err(|error| format!("cannot keep the book {}: {error}", path.display()))?;
    lumcroft_app::open_file_from_store(&state.shelf()?, &path, &document, from_store)
}

/// The name of a store source, as the store page shows it.
fn source_name(source: &str) -> &'static str {
    match source {
        "standard" => "Standard Ebooks",
        "gutenberg" => "Project Gutenberg",
        "archive" => "Internet Archive",
        "ebooksgratuits" => "Ebooks libres et gratuits",
        _ => "Public domain books",
    }
}

/// Everything the details screen shows about one book.
#[tauri::command]
async fn book_details(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<lumcroft_app::BookDetails, String> {
    let shelf = state.shelf()?.clone();
    tauri::async_runtime::spawn_blocking(move || lumcroft_app::book_details(&shelf, &path))
        .await
        .map_err(|error| error.to_string())?
}

/// The stars and the private note of one book, when it has them.
#[tauri::command]
fn book_rating(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<Option<lumcroft_app::Rating>, String> {
    lumcroft_app::rating(&state.shelf()?, &path)
}

/// Keep a rating and a note for one book. A clear answer is `None`.
#[tauri::command]
fn set_book_rating(
    state: tauri::State<'_, AppState>,
    path: String,
    stars: f32,
    note: String,
) -> Result<Option<lumcroft_app::Rating>, String> {
    lumcroft_app::set_rating(&state.shelf()?, &path, stars, &note)
}

/// The theme name, the reader's name and the shelf path.
#[tauri::command]
fn appearance(state: tauri::State<'_, AppState>) -> Result<Appearance, String> {
    let stored = state
        .shelf()?
        .settings()
        .map_err(|error| error.to_string())?;
    let storage = state.shelf()?.storage();
    Ok(Appearance {
        theme: stored.theme,
        name: stored.extra.get("reader_name").cloned().unwrap_or_default(),
        shelf_path: state.shelf()?.path().display().to_string(),
        storage_sentence: storage.sentence(),
        storage,
    })
}

/// Keep a theme name and the reader's name on the shelf.
#[tauri::command]
fn set_appearance(
    state: tauri::State<'_, AppState>,
    theme: String,
    name: String,
) -> Result<Appearance, String> {
    let mut stored = state
        .shelf()?
        .settings()
        .map_err(|error| error.to_string())?;
    stored.theme = theme.clone();
    stored
        .extra
        .insert("reader_name".to_string(), name.trim().to_string());
    stored
        .extra
        .insert("pagefold_web_theme".to_string(), theme);
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    stored
        .extra
        .insert("theme_updated_at".to_string(), seconds.to_string());
    state
        .shelf()?
        .set_settings(stored)
        .map_err(|error| error.to_string())?;
    appearance(state)
}

/// Open a web link in the system browser.
#[tauri::command]
fn open_external(app: tauri::AppHandle, url: String) -> Result<(), String> {
    if !lumcroft_app::is_web(&url) {
        return Err("only http and https links open in the browser".to_string());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())
}
