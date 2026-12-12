//! Pagefold desktop: the commands that read files and keep state, plus the
//! window that draws a book.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use pagefold_core::Document;
use pagefold_store::{Cover, LibraryEntry, ReadingPosition, Settings, Store};
use serde::Serialize;
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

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

/// Parse a file, add it to the library and return the book with its position.
#[tauri::command]
fn open_book(state: tauri::State<'_, AppState>, path: String) -> Result<OpenedBook, String> {
    let file = PathBuf::from(&path);
    let document = pagefold_core::parse_path(&file).map_err(|error| error.to_string())?;

    let mut entry = LibraryEntry::new(path.clone(), book_title(&document, &file));
    entry.author = document
        .metadata
        .author
        .clone()
        .filter(|author| !author.trim().is_empty());
    entry.cover = document.metadata.cover.as_ref().and_then(|image| {
        match (&image.media_type, &image.data_base64) {
            (Some(media_type), Some(data)) => Cover::new(media_type.clone(), data.clone()),
            _ => None,
        }
    });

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
    if !(url.starts_with("http://") || url.starts_with("https://")) {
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
