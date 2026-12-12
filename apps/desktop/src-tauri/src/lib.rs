//! Pagefold desktop: the commands that read files and pages, keep state, and
//! the window that draws a book.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use pagefold_core::Document;
use pagefold_store::{Cover, LibraryEntry, ReadingPosition, Settings, Store};
use serde::Serialize;
use tauri::Manager;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_opener::OpenerExt;

/// Folder inside the app data folder that keeps fetched pages.
const CACHE_DIR: &str = "web-cache";

/// State that lives as long as the window.
struct AppState {
    store: Mutex<Store>,
}

/// One parsed book, ready to be drawn.
#[derive(Serialize)]
struct OpenedBook {
    path: String,
    document: Document,
    position: ReadingPosition,
}

/// Start the window and the commands behind it.
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            let folder = app.path().app_data_dir()?;
            let store = Store::open(folder)?;
            app.manage(AppState {
                store: Mutex::new(store),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_book,
            open_web,
            refresh_web,
            read_clipboard,
            recent_books,
            remove_book,
            clear_library,
            load_settings,
            save_settings,
            save_position,
            open_external
        ])
        .run(tauri::generate_context!())
        .expect("cannot start the Pagefold window");
}

fn store<'a>(state: &'a tauri::State<'_, AppState>) -> Result<MutexGuard<'a, Store>, String> {
    state
        .store
        .lock()
        .map_err(|_| "the library is busy, try again".to_string())
}

fn is_web(path: &str) -> bool {
    path.starts_with("http://") || path.starts_with("https://")
}

/// Parse a file or open a saved web page, then return the book.
#[tauri::command]
fn open_book(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<OpenedBook, String> {
    if is_web(&path) {
        let document = read_cache(&app, &path)?.ok_or_else(|| {
            "this page is not saved yet, open its address again to fetch it".to_string()
        })?;
        let store = store(&state)?;
        record_web(&store, &path, &document)?;
        let position = store.position(&path);
        return Ok(OpenedBook {
            path,
            document,
            position,
        });
    }

    let file = PathBuf::from(&path);
    let document = pagefold_core::parse_path(&file).map_err(|error| error.to_string())?;

    let mut entry = LibraryEntry::new(path.clone(), book_title(&document, &file));
    entry.author = document
        .metadata
        .author
        .clone()
        .filter(|author| !author.trim().is_empty());
    entry.cover = cover_of(&document);

    let store = store(&state)?;
    store
        .record_open(entry)
        .map_err(|error| error.to_string())?;
    let position = store.position(&path);
    Ok(OpenedBook {
        path,
        document,
        position,
    })
}

/// Fetch a web page, keep a copy and return the book.
#[tauri::command]
async fn open_web(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    url: String,
) -> Result<OpenedBook, String> {
    let target = url.trim().to_string();
    if target.is_empty() {
        return Err("the address is empty".to_string());
    }
    let address = target.clone();
    let document = tauri::async_runtime::spawn_blocking(move || pagefold_web::load(&address))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;

    write_cache(&app, &target, &document)?;
    let store = store(&state)?;
    record_web(&store, &target, &document)?;
    let position = store.position(&target);
    Ok(OpenedBook {
        path: target,
        document,
        position,
    })
}

/// Fetch a web page again and replace the saved copy.
#[tauri::command]
async fn refresh_web(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    url: String,
) -> Result<OpenedBook, String> {
    open_web(app, state, url).await
}

/// Text that is on the clipboard, for the paste button.
#[tauri::command]
fn read_clipboard(app: tauri::AppHandle) -> Result<String, String> {
    app.clipboard()
        .read_text()
        .map_err(|error| error.to_string())
}

/// Books on the start screen, most recently opened first.
#[tauri::command]
fn recent_books(state: tauri::State<'_, AppState>) -> Result<Vec<LibraryEntry>, String> {
    Ok(store(&state)?.library())
}

/// Remove one book from the start screen.
#[tauri::command]
fn remove_book(
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<Vec<LibraryEntry>, String> {
    store(&state)?
        .remove_book(&path)
        .map_err(|error| error.to_string())
}

/// Remove every book from the start screen.
#[tauri::command]
fn clear_library(state: tauri::State<'_, AppState>) -> Result<Vec<LibraryEntry>, String> {
    let store = store(&state)?;
    store.clear_library().map_err(|error| error.to_string())?;
    Ok(store.library())
}

/// Reader settings, with defaults on the first run.
#[tauri::command]
fn load_settings(state: tauri::State<'_, AppState>) -> Result<Settings, String> {
    Ok(store(&state)?.settings())
}

/// Save reader settings and return the values that were kept.
#[tauri::command]
fn save_settings(
    state: tauri::State<'_, AppState>,
    settings: Settings,
) -> Result<Settings, String> {
    let store = store(&state)?;
    store
        .save_settings(&settings)
        .map_err(|error| error.to_string())?;
    Ok(store.settings())
}

/// Save the reading position of a book and return the new library.
#[tauri::command]
fn save_position(
    state: tauri::State<'_, AppState>,
    path: String,
    position: ReadingPosition,
) -> Result<Vec<LibraryEntry>, String> {
    store(&state)?
        .save_position(&path, position)
        .map_err(|error| error.to_string())
}

/// Open a web link in the system browser.
#[tauri::command]
fn open_external(app: tauri::AppHandle, url: String) -> Result<(), String> {
    if !is_web(&url) {
        return Err("only http and https links open in the browser".to_string());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())
}

/// Book title from the file, with the file name as a fallback.
fn book_title(document: &Document, file: &Path) -> String {
    document
        .metadata
        .title
        .clone()
        .filter(|title| !title.trim().is_empty())
        .or_else(|| {
            file.file_stem()
                .and_then(|stem| stem.to_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "Untitled".to_string())
}

fn cover_of(document: &Document) -> Option<Cover> {
    document.metadata.cover.as_ref().and_then(|image| {
        match (&image.media_type, &image.data_base64) {
            (Some(media_type), Some(data)) => Cover::new(media_type.clone(), data.clone()),
            _ => None,
        }
    })
}

fn record_web(store: &Store, url: &str, document: &Document) -> Result<(), String> {
    let title = document
        .metadata
        .title
        .clone()
        .filter(|title| !title.trim().is_empty())
        .unwrap_or_else(|| url.to_string());
    let mut entry = LibraryEntry::new(url.to_string(), title);
    entry.author = document
        .metadata
        .author
        .clone()
        .filter(|author| !author.trim().is_empty());
    entry.cover = cover_of(document);
    store
        .record_open(entry)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

fn cache_file(app: &tauri::AppHandle, url: &str) -> Result<PathBuf, String> {
    let folder = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join(CACHE_DIR);
    std::fs::create_dir_all(&folder).map_err(|error| error.to_string())?;
    let mut hasher = DefaultHasher::new();
    url.hash(&mut hasher);
    Ok(folder.join(format!("{:016x}.json", hasher.finish())))
}

fn read_cache(app: &tauri::AppHandle, url: &str) -> Result<Option<Document>, String> {
    let path = cache_file(app, url)?;
    let Ok(bytes) = std::fs::read(&path) else {
        return Ok(None);
    };
    Ok(serde_json::from_slice(&bytes).ok())
}

fn write_cache(app: &tauri::AppHandle, url: &str, document: &Document) -> Result<(), String> {
    let path = cache_file(app, url)?;
    let json = serde_json::to_vec(document).map_err(|error| error.to_string())?;
    std::fs::write(path, json).map_err(|error| error.to_string())
}
