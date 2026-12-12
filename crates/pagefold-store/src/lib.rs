//! Local state for the Pagefold reader: settings, library and reading position.
//!
//! Everything is stored as JSON files under one folder, so a new reader can
//! start from the same state without a database.

mod library;
mod settings;

pub use library::{Cover, LibraryEntry, ReadingPosition, MAX_LIBRARY_COVER_BYTES};
pub use settings::{Alignment, FontFamily, Settings, Theme, SETTINGS_VERSION};

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::Serialize;

/// Everything that can go wrong while reading or writing local state.
#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("cannot write {path}: {source}")]
    Io {
        path: String,
        #[source]
        source: io::Error,
    },

    #[error("cannot use {path}: {message}")]
    Json { path: String, message: String },
}

/// Result type used by the store.
pub type Result<T> = std::result::Result<T, StoreError>;

const SETTINGS_FILE: &str = "settings.json";
const LIBRARY_FILE: &str = "library.json";

/// Reads and writes the small files the reader keeps between runs.
#[derive(Debug, Clone)]
pub struct Store {
    root: PathBuf,
}

impl Store {
    /// Open a store in `root`, and create the folder when it is missing.
    pub fn open(root: impl Into<PathBuf>) -> Result<Self> {
        let root = root.into();
        fs::create_dir_all(&root).map_err(|source| StoreError::Io {
            path: root.display().to_string(),
            source,
        })?;
        Ok(Self { root })
    }

    /// Folder that holds the store files.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Reader settings. Missing or broken files fall back to the defaults.
    pub fn settings(&self) -> Settings {
        let settings: Settings = self
            .read_json(&self.path(SETTINGS_FILE))
            .unwrap_or_default();
        settings.clamped()
    }

    /// Save reader settings.
    pub fn save_settings(&self, settings: &Settings) -> Result<()> {
        self.write_json(&self.path(SETTINGS_FILE), &settings.clone().clamped())
    }

    /// Books on the start screen, most recently opened first.
    pub fn library(&self) -> Vec<LibraryEntry> {
        let mut entries: Vec<LibraryEntry> =
            self.read_json(&self.path(LIBRARY_FILE)).unwrap_or_default();
        entries.sort_by_key(|entry| std::cmp::Reverse(entry.last_opened));
        entries
    }

    /// Add a book or refresh the entry of a book that is already known.
    ///
    /// The first `added_at` value is kept, so the start screen does not move an
    /// old book to the top when it is opened again.
    pub fn record_open(&self, entry: LibraryEntry) -> Result<Vec<LibraryEntry>> {
        let mut entries = self.library();
        // Strictly increasing, so two books opened in the same second keep a
        // stable order on the start screen.
        let newest = entries
            .iter()
            .map(|known| known.last_opened)
            .max()
            .unwrap_or(0);
        let now = now_seconds().max(newest + 1);
        let mut entry = entry;
        entry.last_opened = now;
        if entry.added_at == 0 {
            entry.added_at = now;
        }
        match entries.iter_mut().find(|known| known.path == entry.path) {
            Some(known) => {
                entry.added_at = known.added_at;
                entry.position = known.position;
                if entry.cover.is_none() {
                    entry.cover = known.cover.clone();
                }
                *known = entry;
            }
            None => entries.push(entry),
        }
        self.write_library(&entries)?;
        Ok(self.library())
    }

    /// Remove one book from the library.
    pub fn remove_book(&self, path: &str) -> Result<Vec<LibraryEntry>> {
        let mut entries = self.library();
        entries.retain(|entry| entry.path != path);
        self.write_library(&entries)?;
        Ok(self.library())
    }

    /// Remove every book from the library.
    pub fn clear_library(&self) -> Result<()> {
        self.write_library(&[])
    }

    /// Where the reader stopped in a book. Unknown books start at the first page.
    pub fn position(&self, path: &str) -> ReadingPosition {
        self.library()
            .into_iter()
            .find(|entry| entry.path == path)
            .map(|entry| entry.position)
            .unwrap_or_default()
    }

    /// Save the reading position of a known book and return the new library.
    pub fn save_position(
        &self,
        path: &str,
        position: ReadingPosition,
    ) -> Result<Vec<LibraryEntry>> {
        let mut entries = self.library();
        if let Some(entry) = entries.iter_mut().find(|entry| entry.path == path) {
            entry.position =
                ReadingPosition::new(position.chapter, position.page, position.percent);
        }
        self.write_library(&entries)?;
        Ok(self.library())
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }

    fn write_library(&self, entries: &[LibraryEntry]) -> Result<()> {
        self.write_json(&self.path(LIBRARY_FILE), &entries)
    }

    fn read_json<T: DeserializeOwned>(&self, path: &Path) -> Option<T> {
        let bytes = fs::read(path).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    /// Write the file in one step, so a crash cannot leave half a file behind.
    fn write_json<T: Serialize>(&self, path: &Path, value: &T) -> Result<()> {
        let json = serde_json::to_vec_pretty(value).map_err(|error| StoreError::Json {
            path: path.display().to_string(),
            message: error.to_string(),
        })?;
        let temporary = path.with_extension("json.tmp");
        fs::write(&temporary, json).map_err(|source| StoreError::Io {
            path: temporary.display().to_string(),
            source,
        })?;
        fs::rename(&temporary, path).map_err(|source| StoreError::Io {
            path: path.display().to_string(),
            source,
        })
    }
}

impl Settings {
    fn clamped(mut self) -> Settings {
        self.clamp();
        self
    }
}

fn now_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}
