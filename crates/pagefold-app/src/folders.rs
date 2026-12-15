//! Books that live in a folder on this computer.
//!
//! A synced folder (iCloud Drive, Dropbox, OneDrive, Google Drive, Books or
//! Downloads) is read where it lies. Pagefold never moves, renames or changes
//! a file. It keeps the folder list and the last size and modified time of
//! each file in the shelf settings, so a file that did not change is never
//! parsed again and the book keeps its place, highlights and collections.
//!
//! The state rides in `settings.extra` under one key. The database shelf keeps
//! that map as JSON already, so no table changes are needed for a watched
//! folder.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use pagefold_core::Error as CoreError;
use pagefold_shelf::{Book, BookSource, Settings, Shelf};
use pagefold_store::Cover;
use serde::{Deserialize, Serialize};

use crate::{library, message, now, write_cover_file, LibraryEntry};

/// How many subfolders below the chosen folder are read. The chosen folder is
/// level 0, so files up to four folders inside it are found.
pub const FOLDER_MAX_DEPTH: usize = 4;

/// One plain line for a phone or the web, where there is no folder to watch.
pub const FOLDER_UNSUPPORTED_MESSAGE: &str = "Folder books are on the Mac or in the app folder.";

/// Key in `settings.extra` that holds the folder watch.
const FOLDER_WATCH_KEY: &str = "folder_watch";

/// Files the reader can open, the same list as `openable.ts` and the window.
const OPENABLE_EXTENSIONS: &[&str] = &[
    "txt", "text", "log", "out", "err", "md", "markdown", "mdown", "mkd", "html", "htm", "xhtml",
    "epub", "docx", "pdf", "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "svg",
    "avif", "mobi", "prc", "azw3", "azw", "fb2", "rtf", "odt", "ott", "ods", "ots", "cbz", "csv",
    "tsv", "xlsx", "xlsm", "json", "yaml", "yml", "pptx", "srt", "vtt", "lrc",
];

/// Names that a cloud client or an editor uses while it is still writing a
/// file. They are left for the next refresh.
const TEMP_ENDINGS: &[&str] = &[
    ".part",
    ".crdownload",
    ".download",
    ".tmp",
    ".temp",
    ".partial",
    ".icloud",
];

/// A shortcut in the app's own folder picker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FolderPlace {
    pub name: String,
    pub path: String,
}

/// One chosen folder, as the shelf keeps it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct WatchedFolder {
    path: String,
    added_at: u64,
}

/// What the last scan knew about one file in a watched folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct FolderFileState {
    folder: String,
    size: u64,
    modified: i64,
    #[serde(default)]
    missing: bool,
}

/// The whole folder watch, kept as JSON in the shelf settings.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct FolderWatch {
    #[serde(default)]
    folders: Vec<WatchedFolder>,
    #[serde(default)]
    files: BTreeMap<String, FolderFileState>,
}

/// One watched folder with what the shelf found in it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WatchedFolderView {
    pub path: String,
    pub added_at: u64,
    pub book_count: usize,
    pub missing_count: usize,
    /// Short uppercase file types, such as `EPUB` and `PDF`, in one order.
    pub file_types: Vec<String>,
}

/// One file that was left out, with a plain reason.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FolderSkip {
    pub path: String,
    pub name: String,
    pub reason: String,
}

/// The answer after a scan: what changed, what was skipped and the new shelf.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderScanResult {
    pub added: usize,
    pub updated: usize,
    pub missing: usize,
    pub skipped: Vec<FolderSkip>,
    pub watched: Vec<WatchedFolderView>,
    pub books: Vec<LibraryEntry>,
}

/// The folder page of the app: whether folders are supported, where to look
/// first, and the folders that are already watched.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderState {
    pub supported: bool,
    pub message: String,
    pub places: Vec<FolderPlace>,
    pub watched: Vec<WatchedFolderView>,
}

/// One folder in the app's own browse list.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderBrowse {
    pub path: String,
    pub parent: Option<String>,
    pub folders: Vec<FolderPlace>,
}

/// Marks of folder books for the library, read once for the whole shelf.
pub(crate) struct FolderMarks {
    files: BTreeMap<String, bool>,
}

impl FolderMarks {
    /// True when the book came from a watched folder, and true when its file
    /// is missing.
    pub(crate) fn mark(&self, location: &str) -> (bool, bool) {
        match self.files.get(location) {
            Some(missing) => (true, *missing),
            None => (false, false),
        }
    }
}

pub(crate) fn folder_marks(shelf: &Shelf) -> FolderMarks {
    let watch = load_watch(shelf).unwrap_or_default();
    let folders: BTreeSet<&str> = watch
        .folders
        .iter()
        .map(|item| item.path.as_str())
        .collect();
    let files = watch
        .files
        .iter()
        .filter(|(_, state)| folders.contains(state.folder.as_str()))
        .map(|(path, state)| (path.clone(), state.missing))
        .collect();
    FolderMarks { files }
}

/// The page state for a phone or the web, where folders are not read.
pub fn folders_unsupported_state() -> FolderState {
    FolderState {
        supported: false,
        message: FOLDER_UNSUPPORTED_MESSAGE.to_string(),
        places: Vec::new(),
        watched: Vec::new(),
    }
}

/// The folders and places of the app.
pub fn folder_state(shelf: &Shelf) -> Result<FolderState, String> {
    let watch = load_watch(shelf)?;
    let books = shelf.books().map_err(message)?;
    let by_location: BTreeMap<String, Book> = books
        .into_iter()
        .map(|book| (book.location.clone(), book))
        .collect();
    Ok(FolderState {
        supported: true,
        message: String::new(),
        places: folder_places(),
        watched: watched_views(&watch, &by_location),
    })
}

/// Shortcuts at the top of the app's folder picker.
///
/// Every path is checked: a place that is not on this Mac is left out. The
/// common cloud folders are ordinary folders here; no sign in is involved.
pub fn folder_places() -> Vec<FolderPlace> {
    let Some(home) = home_dir() else {
        return Vec::new();
    };
    let mut places: Vec<FolderPlace> = Vec::new();
    let mut push = |name: &str, path: PathBuf| {
        if path.is_dir() {
            let text = path.to_string_lossy().to_string();
            if !places.iter().any(|place| place.path == text) {
                places.push(FolderPlace {
                    name: name.to_string(),
                    path: text,
                });
            }
        }
    };
    push("Home", home.clone());
    push("Books", home.join("Books"));
    push("Downloads", home.join("Downloads"));
    push("Documents", home.join("Documents"));
    push("Desktop", home.join("Desktop"));
    push(
        "iCloud Drive",
        home.join("Library/Mobile Documents/com~apple~CloudDocs"),
    );
    push("Dropbox", home.join("Dropbox"));
    push("OneDrive", home.join("OneDrive"));
    push("Google Drive", home.join("Google Drive"));

    // On a Mac the cloud clients also put their folders in Library/CloudStorage.
    let cloud = home.join("Library/CloudStorage");
    if let Ok(entries) = std::fs::read_dir(&cloud) {
        let mut found: Vec<(String, PathBuf)> = entries
            .flatten()
            .filter(|entry| entry.path().is_dir())
            .filter_map(|entry| {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') {
                    return None;
                }
                Some((cloud_name(&name), entry.path()))
            })
            .collect();
        found.sort_by(|left, right| {
            left.0
                .to_lowercase()
                .cmp(&right.0.to_lowercase())
                .then_with(|| left.1.cmp(&right.1))
        });
        for (name, path) in found {
            push(&name, path);
        }
    }
    places
}

fn cloud_name(folder: &str) -> String {
    let lower = folder.to_lowercase();
    if lower.starts_with("dropbox") {
        "Dropbox".to_string()
    } else if lower.starts_with("onedrive") {
        "OneDrive".to_string()
    } else if lower.starts_with("googledrive") || lower.starts_with("google drive") {
        "Google Drive".to_string()
    } else if lower.starts_with("icloud") {
        "iCloud Drive".to_string()
    } else {
        folder.to_string()
    }
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|path| path.is_dir())
}

/// List the subfolders of `path` for the app's own picker.
///
/// With no path it starts at the home folder. Hidden folders are left out.
pub fn browse_folder(path: Option<&str>) -> Result<FolderBrowse, String> {
    let raw = match path.map(str::trim).filter(|text| !text.is_empty()) {
        Some(text) => PathBuf::from(text),
        None => home_dir()
            .ok_or_else(|| "The home folder is not known on this computer.".to_string())?,
    };
    let folder = std::fs::canonicalize(&raw).map_err(|_| {
        "This folder cannot be opened. It may have moved or you may not have access.".to_string()
    })?;
    if !folder.is_dir() {
        return Err("This path is not a folder.".to_string());
    }
    let entries = std::fs::read_dir(&folder)
        .map_err(|_| "This folder cannot be read. Check that you have access to it.".to_string())?;
    let mut folders: Vec<FolderPlace> = entries
        .flatten()
        .filter_map(|entry| {
            let file_type = entry.file_type().ok()?;
            if !file_type.is_dir() {
                return None;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                return None;
            }
            Some(FolderPlace {
                name,
                path: entry.path().to_string_lossy().to_string(),
            })
        })
        .collect();
    folders.sort_by_key(|left| left.name.to_lowercase());
    let parent = folder
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .map(|parent| parent.to_string_lossy().to_string());
    Ok(FolderBrowse {
        path: folder.to_string_lossy().to_string(),
        parent,
        folders,
    })
}

fn load_watch(shelf: &Shelf) -> Result<FolderWatch, String> {
    let settings = shelf.settings().map_err(message)?;
    let Some(text) = settings.extra.get(FOLDER_WATCH_KEY) else {
        return Ok(FolderWatch::default());
    };
    Ok(serde_json::from_str(text).unwrap_or_default())
}

fn save_watch(shelf: &Shelf, watch: &FolderWatch) -> Result<(), String> {
    let mut settings: Settings = shelf.settings().map_err(message)?;
    let text = serde_json::to_string(watch)
        .map_err(|error| format!("cannot keep the folder list: {error}"))?;
    settings.extra.insert(FOLDER_WATCH_KEY.to_string(), text);
    shelf.set_settings(settings).map_err(message)?;
    Ok(())
}

fn canonical_folder(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Choose a folder first.".to_string());
    }
    let raw_path = PathBuf::from(trimmed);
    let path = if raw_path.is_absolute() {
        raw_path
    } else {
        std::env::current_dir()
            .map_err(|_| "The current folder is not known.".to_string())?
            .join(raw_path)
    };
    let canonical = std::fs::canonicalize(&path)
        .map_err(|_| "This folder cannot be found. It may have moved.".to_string())?;
    if !canonical.is_dir() {
        return Err("This path is not a folder.".to_string());
    }
    Ok(canonical)
}

/// Remember one folder and scan it now.
pub fn add_watched_folder(shelf: &Shelf, path: &str) -> Result<FolderScanResult, String> {
    let folder = canonical_folder(path)?;
    let text = folder.to_string_lossy().to_string();
    let mut watch = load_watch(shelf)?;
    if !watch.folders.iter().any(|item| item.path == text) {
        watch.folders.push(WatchedFolder {
            path: text,
            added_at: now(),
        });
    }
    // Keep the chosen folder before the scan, so it is remembered even when
    // the folder cannot be read at that moment.
    save_watch(shelf, &watch)?;
    refresh_with_watch(shelf, watch)
}

/// Stop watching one folder and take its books off the shelf. The files stay
/// where they are.
pub fn remove_watched_folder(shelf: &Shelf, path: &str) -> Result<FolderScanResult, String> {
    let raw = path.trim();
    let canonical = std::fs::canonicalize(raw)
        .map(|found| found.to_string_lossy().to_string())
        .unwrap_or_else(|_| raw.to_string());
    let mut watch = load_watch(shelf)?;
    watch
        .folders
        .retain(|item| item.path != canonical && item.path != raw);
    let remove_ids: Vec<String> = shelf
        .books()
        .map_err(message)?
        .into_iter()
        .filter(|book| {
            watch
                .files
                .get(&book.location)
                .is_some_and(|state| state.folder == canonical || state.folder == raw)
        })
        .map(|book| book.id)
        .collect();
    watch
        .files
        .retain(|_, state| state.folder != canonical && state.folder != raw);
    shelf.remove_books(&remove_ids).map_err(message)?;
    save_watch(shelf, &watch)?;
    refresh_with_watch(shelf, watch)
}

/// Scan every watched folder and add, update or mark the books.
pub fn refresh_folders(shelf: &Shelf) -> Result<FolderScanResult, String> {
    let watch = load_watch(shelf)?;
    refresh_with_watch(shelf, watch)
}

/// One supported file found on disk, with the facts of its last change.
struct FoundFile {
    path: String,
    name: String,
    size: u64,
    modified: i64,
}

fn walk_folder(
    folder: &Path,
    depth: usize,
    found: &mut Vec<FoundFile>,
    skipped: &mut Vec<FolderSkip>,
    failed_dirs: &mut Vec<PathBuf>,
) {
    let entries = match std::fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(_) => {
            failed_dirs.push(folder.to_path_buf());
            let name = folder
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("Folder")
                .to_string();
            skipped.push(FolderSkip {
                path: folder.to_string_lossy().to_string(),
                name,
                reason:
                    "The folder could not be read. Pagefold will try again on the next refresh."
                        .to_string(),
            });
            return;
        }
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            if depth < FOLDER_MAX_DEPTH {
                walk_folder(&path, depth + 1, found, skipped, failed_dirs);
            }
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let lower = name.to_lowercase();
        if TEMP_ENDINGS.iter().any(|ending| lower.ends_with(ending)) || name.ends_with('~') {
            continue;
        }
        let extension = path
            .extension()
            .and_then(|value| value.to_str())
            .map(str::to_ascii_lowercase)
            .unwrap_or_default();
        if extension.is_empty() || !OPENABLE_EXTENSIONS.contains(&extension.as_str()) {
            continue;
        }
        let metadata = match std::fs::metadata(&path) {
            Ok(metadata) => metadata,
            Err(_) => {
                skipped.push(FolderSkip {
                    path: path.to_string_lossy().to_string(),
                    name,
                    reason: "The file could not be read. Check that it is not still downloading."
                        .to_string(),
                });
                continue;
            }
        };
        if !metadata.is_file() {
            continue;
        }
        found.push(FoundFile {
            path: path.to_string_lossy().to_string(),
            name,
            size: metadata.len(),
            modified: modified_ms(&metadata),
        });
    }
}

fn modified_ms(metadata: &std::fs::Metadata) -> i64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or(0)
}

struct ParsedFile {
    title: String,
    author: Option<String>,
    format: String,
    cover: Option<Cover>,
}

fn parse_folder_file(file: &FoundFile) -> Result<ParsedFile, String> {
    if file.size == 0 {
        return Err("The file is empty or still being written.".to_string());
    }
    let path = Path::new(&file.path);
    let before = std::fs::metadata(path).map_err(|_| "The file could not be read.".to_string())?;
    if before.len() != file.size || modified_ms(&before) != file.modified {
        return Err(
            "The file is still being written. Pagefold will try again on the next refresh."
                .to_string(),
        );
    }
    let document = pagefold_core::parse_path(path).map_err(|error| plain_reason(&error))?;
    let after = std::fs::metadata(path).map_err(|_| "The file could not be read.".to_string())?;
    if after.len() != before.len() || modified_ms(&after) != modified_ms(&before) {
        return Err(
            "The file is still being written. Pagefold will try again on the next refresh."
                .to_string(),
        );
    }
    let title = document
        .metadata
        .title
        .clone()
        .map(|title| title.trim().to_string())
        .filter(|title| !title.is_empty())
        .or_else(|| {
            path.file_stem()
                .and_then(|stem| stem.to_str())
                .map(|stem| stem.trim().to_string())
                .filter(|stem| !stem.is_empty())
        })
        .unwrap_or_else(|| file.name.clone());
    let author = document
        .metadata
        .author
        .clone()
        .map(|author| author.trim().to_string())
        .filter(|author| !author.is_empty());
    let format = path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| "book".to_string());
    let cover = document.metadata.cover.as_ref().and_then(|image| {
        match (&image.media_type, &image.data_base64) {
            (Some(media_type), Some(data)) => Cover::new(media_type.clone(), data.clone()),
            _ => None,
        }
    });
    Ok(ParsedFile {
        title,
        author,
        format,
        cover,
    })
}

/// A short reason a person can read, without parser jargon.
fn plain_reason(error: &CoreError) -> String {
    let text = error.to_string();
    let lower = text.to_lowercase();
    if lower.contains("larger than") {
        return sentence(&text);
    }
    match error {
        CoreError::Io { .. } => "The file could not be read.".to_string(),
        CoreError::UnsupportedFormat { message, .. } => sentence(message),
        CoreError::UnknownFormat { .. } => "The file is not a book Pagefold can read.".to_string(),
        CoreError::Parse { .. } | CoreError::InvalidDocument { .. } => {
            if lower.contains("could not be read") {
                "The file could not be read.".to_string()
            } else if lower.contains("empty") {
                "The file is empty or still being written.".to_string()
            } else {
                "The file is damaged or incomplete, so it could not be read.".to_string()
            }
        }
    }
}

fn sentence(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "The file could not be read.".to_string();
    }
    let mut chars = trimmed.chars();
    let first = chars
        .next()
        .map(|ch| ch.to_uppercase().collect::<String>())
        .unwrap_or_default();
    let mut out = format!("{first}{}", chars.as_str());
    if !out.ends_with('.') {
        out.push('.');
    }
    out
}

struct PendingBook {
    book: Book,
    cover: Option<Cover>,
    key: String,
    state: FolderFileState,
}

fn refresh_with_watch(shelf: &Shelf, mut watch: FolderWatch) -> Result<FolderScanResult, String> {
    let books = shelf.books().map_err(message)?;
    let mut by_location: BTreeMap<String, Book> = books
        .into_iter()
        .map(|book| (book.location.clone(), book))
        .collect();
    let watched_paths: BTreeSet<String> = watch.folders.iter().map(|f| f.path.clone()).collect();

    let mut found_paths: BTreeSet<String> = BTreeSet::new();
    let mut failed_dirs: Vec<PathBuf> = Vec::new();
    let mut skipped: Vec<FolderSkip> = Vec::new();
    let mut pending: Vec<PendingBook> = Vec::new();
    let mut added = 0;
    let mut updated = 0;

    for folder in &watch.folders {
        let root = PathBuf::from(&folder.path);
        let mut found: Vec<FoundFile> = Vec::new();
        if root.is_dir() {
            walk_folder(&root, 0, &mut found, &mut skipped, &mut failed_dirs);
        } else {
            failed_dirs.push(root.clone());
            skipped.push(FolderSkip {
                path: folder.path.clone(),
                name: root
                    .file_name()
                    .and_then(|value| value.to_str())
                    .unwrap_or("Folder")
                    .to_string(),
                reason: "The folder could not be found. Check that it is still on this computer."
                    .to_string(),
            });
        }

        for file in found {
            if found_paths.contains(&file.path) {
                continue;
            }
            found_paths.insert(file.path.clone());
            let existing_book = by_location.get(&file.path).cloned();
            let existing_state = watch.files.get(&file.path).cloned();
            let in_this_folder = existing_state
                .as_ref()
                .is_some_and(|state| state.folder == folder.path);
            if existing_book.is_some()
                && in_this_folder
                && existing_state
                    .as_ref()
                    .is_some_and(|state| state.size == file.size && state.modified == file.modified)
            {
                // Same size and modified time: never parse it again. A file
                // that was missing and is back unchanged only loses its mark.
                if existing_state.as_ref().is_some_and(|state| state.missing) {
                    if let Some(state) = watch.files.get_mut(&file.path) {
                        state.missing = false;
                    }
                    updated += 1;
                }
                continue;
            }
            let parsed = match parse_folder_file(&file) {
                Ok(parsed) => parsed,
                Err(reason) => {
                    skipped.push(FolderSkip {
                        path: file.path.clone(),
                        name: file.name.clone(),
                        reason,
                    });
                    continue;
                }
            };
            let known = existing_book.is_some();
            let mut book = match existing_book {
                Some(book) => book,
                None => {
                    let mut fresh =
                        Book::new(parsed.title.clone(), parsed.format.clone(), &file.path);
                    fresh.added_at = now();
                    fresh.source = BookSource::LocalFile;
                    fresh
                }
            };
            book.title = parsed.title;
            book.author = parsed.author;
            book.format = parsed.format;
            book.source = BookSource::LocalFile;
            if parsed.cover.is_none() {
                book.cover_path = None;
            }
            pending.push(PendingBook {
                book,
                cover: parsed.cover,
                key: file.path.clone(),
                state: FolderFileState {
                    folder: folder.path.clone(),
                    size: file.size,
                    modified: file.modified,
                    missing: false,
                },
            });
            if known {
                updated += 1;
            } else {
                added += 1;
            }
        }
    }

    let mut to_save: Vec<Book> = pending.iter().map(|item| item.book.clone()).collect();
    if !to_save.is_empty() {
        shelf.save_books(&mut to_save).map_err(message)?;
    }
    for (item, saved) in pending.iter_mut().zip(to_save.iter()) {
        item.book = saved.clone();
        by_location.insert(saved.location.clone(), saved.clone());
        watch.files.insert(item.key.clone(), item.state.clone());
    }
    let mut covered: Vec<Book> = Vec::new();
    for item in &pending {
        if let Some(cover) = &item.cover {
            if let Some(path) = write_cover_file(shelf, &item.book, cover)? {
                let mut book = item.book.clone();
                book.cover_path = Some(path);
                covered.push(book);
            }
        }
    }
    if !covered.is_empty() {
        let mut saved = covered;
        shelf.save_books(&mut saved).map_err(message)?;
        for book in saved {
            by_location.insert(book.location.clone(), book);
        }
    }

    // A file that was in a watched folder and is not there now is marked
    // missing. The book, its place and its marks stay.
    for (path, state) in watch.files.iter_mut() {
        if !watched_paths.contains(&state.folder) || found_paths.contains(path) {
            continue;
        }
        if failed_dirs
            .iter()
            .any(|dir| Path::new(path).starts_with(dir))
        {
            continue;
        }
        if by_location.contains_key(path) {
            state.missing = true;
        }
    }
    watch.files.retain(|path, state| {
        watched_paths.contains(&state.folder)
            && (found_paths.contains(path) || by_location.contains_key(path))
    });
    let missing = watch
        .files
        .iter()
        .filter(|(path, state)| {
            watched_paths.contains(&state.folder)
                && state.missing
                && by_location.contains_key(*path)
        })
        .count();

    save_watch(shelf, &watch)?;
    let watched = watched_views(&watch, &by_location);
    Ok(FolderScanResult {
        added,
        updated,
        missing,
        skipped,
        watched,
        books: library(shelf)?,
    })
}

fn watched_views(watch: &FolderWatch, books: &BTreeMap<String, Book>) -> Vec<WatchedFolderView> {
    watch
        .folders
        .iter()
        .map(|folder| {
            let mut count = 0;
            let mut missing_count = 0;
            let mut types: BTreeSet<String> = BTreeSet::new();
            for (path, state) in &watch.files {
                if state.folder != folder.path {
                    continue;
                }
                let Some(book) = books.get(path) else {
                    continue;
                };
                if state.missing {
                    missing_count += 1;
                    continue;
                }
                count += 1;
                let kind = if book.format.trim().is_empty() {
                    Path::new(path)
                        .extension()
                        .and_then(|value| value.to_str())
                        .map(str::to_ascii_uppercase)
                        .unwrap_or_default()
                } else {
                    book.format.to_ascii_uppercase()
                };
                if !kind.is_empty() {
                    types.insert(kind);
                }
            }
            WatchedFolderView {
                path: folder.path.clone(),
                added_at: folder.added_at,
                book_count: count,
                missing_count,
                file_types: types.into_iter().collect(),
            }
        })
        .collect()
}
