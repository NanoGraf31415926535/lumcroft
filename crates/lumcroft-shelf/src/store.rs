//! The shelf document, its schema versions and the folder it lives in.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::types::{
    Book, Bookmark, ChosenCopy, Collection, Highlight, Note, Position, Rating, ReadingSession,
    SavedPage,
};
use crate::{Result, Settings, ShelfError, SCHEMA_VERSION};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Database {
    #[serde(default = "current_version")]
    pub(crate) schema_version: u32,
    #[serde(default)]
    pub(crate) books: Vec<Book>,
    #[serde(default)]
    pub(crate) collections: Vec<Collection>,
    #[serde(default)]
    pub(crate) positions: Vec<Position>,
    #[serde(default)]
    pub(crate) highlights: Vec<Highlight>,
    #[serde(default)]
    pub(crate) notes: Vec<Note>,
    #[serde(default)]
    pub(crate) bookmarks: Vec<Bookmark>,
    #[serde(default)]
    pub(crate) ratings: Vec<Rating>,
    #[serde(default)]
    pub(crate) settings: Settings,
    #[serde(default)]
    pub(crate) saved_pages: Vec<SavedPage>,
    #[serde(default)]
    pub(crate) sessions: Vec<ReadingSession>,
    #[serde(default)]
    pub(crate) chosen_copies: Vec<ChosenCopy>,
}

fn current_version() -> u32 {
    SCHEMA_VERSION
}

impl Default for Database {
    fn default() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            books: Vec::new(),
            collections: Vec::new(),
            positions: Vec::new(),
            highlights: Vec::new(),
            notes: Vec::new(),
            bookmarks: Vec::new(),
            ratings: Vec::new(),
            settings: Settings::default(),
            saved_pages: Vec::new(),
            sessions: Vec::new(),
            chosen_copies: Vec::new(),
        }
    }
}

/// Folder that holds Lumcroft state on this system. An old Pagefold folder is
/// still found when the new folder does not exist yet.
pub fn data_dir() -> Option<PathBuf> {
    let (current, legacy) = if cfg!(target_os = "macos") {
        let home = PathBuf::from(std::env::var_os("HOME")?);
        (
            home.join("Library/Application Support/Lumcroft"),
            home.join("Library/Application Support/Pagefold"),
        )
    } else if cfg!(target_os = "windows") {
        let roaming = PathBuf::from(std::env::var_os("APPDATA")?);
        (roaming.join("Lumcroft"), roaming.join("Pagefold"))
    } else if let Some(base) = std::env::var_os("XDG_DATA_HOME") {
        let base = PathBuf::from(base);
        (base.join("lumcroft"), base.join("pagefold"))
    } else {
        let home = PathBuf::from(std::env::var_os("HOME")?);
        (
            home.join(".local/share/lumcroft"),
            home.join(".local/share/pagefold"),
        )
    };
    if current.exists() || !legacy.exists() {
        Some(current)
    } else {
        Some(legacy)
    }
}

/// Bring an older file up to the current schema. The flag says it changed.
pub(crate) fn migrate(value: serde_json::Value) -> Result<(serde_json::Value, bool)> {
    let mut value = value;
    let mut changed = false;
    if !value.is_object() {
        return Err(ShelfError::Json {
            path: "shelf".to_string(),
            message: "the shelf file is not a JSON object".to_string(),
        });
    }
    loop {
        let found = value
            .get("schema_version")
            .and_then(serde_json::Value::as_u64)
            .unwrap_or(1) as u32;
        if found > SCHEMA_VERSION {
            return Err(ShelfError::TooNew { found });
        }
        if found == SCHEMA_VERSION {
            if !changed && value.get("schema_version").is_none() {
                if let Some(object) = value.as_object_mut() {
                    object.insert("schema_version".to_string(), SCHEMA_VERSION.into());
                }
                changed = true;
            }
            return Ok((value, changed));
        }
        match found {
            1 => value = version_one_to_two(value),
            2 => value = version_two_to_three(value),
            other => {
                return Err(ShelfError::Json {
                    path: "shelf".to_string(),
                    message: format!("there is no way to read a version {other} shelf"),
                });
            }
        }
        changed = true;
    }
}

/// A version 1 book had `path`. The location and the source came later.
fn version_one_to_two(mut value: serde_json::Value) -> serde_json::Value {
    if let Some(books) = value
        .get_mut("books")
        .and_then(serde_json::Value::as_array_mut)
    {
        for book in books.iter_mut() {
            let Some(object) = book.as_object_mut() else {
                continue;
            };
            if !object.contains_key("location") {
                if let Some(path) = object.remove("path") {
                    object.insert("location".to_string(), path);
                }
            }
            object
                .entry("source")
                .or_insert_with(|| serde_json::Value::String("local_file".to_string()));
        }
    }
    if let Some(object) = value.as_object_mut() {
        object
            .entry("saved_pages")
            .or_insert_with(|| serde_json::Value::Array(Vec::new()));
        object
            .entry("collections")
            .or_insert_with(|| serde_json::Value::Array(Vec::new()));
        object.insert("schema_version".to_string(), 2.into());
    }
    value
}

/// A version 3 shelf also keeps reading sessions. An older shelf simply has
/// none yet, so no record changes.
fn version_two_to_three(mut value: serde_json::Value) -> serde_json::Value {
    if let Some(object) = value.as_object_mut() {
        object
            .entry("sessions")
            .or_insert_with(|| serde_json::Value::Array(Vec::new()));
        object.insert("schema_version".to_string(), SCHEMA_VERSION.into());
    }
    value
}

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// An id that is unique on this machine, without a random number library.
pub(crate) fn new_id(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let count = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{nanos:x}-{count:x}")
}

pub(crate) fn now_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}
