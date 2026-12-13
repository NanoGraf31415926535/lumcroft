//! The old Pagefold state files, read one time.
//!
//! The app kept its library, its reading positions and its settings in
//! `library.json` and `settings.json`. The shelf holds that state now, so this
//! crate keeps only the reader for the old files: an update of the app imports
//! them once and never writes them again. Deleting the crate would also delete
//! the way to read a file that a reader still has on disk.

mod library;
mod settings;

pub use library::{Cover, LibraryEntry, ReadingPosition, MAX_LIBRARY_COVER_BYTES};
pub use settings::{Alignment, FontFamily, Settings, Theme, Turn, SETTINGS_VERSION};

use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;

const SETTINGS_FILE: &str = "settings.json";
const LIBRARY_FILE: &str = "library.json";

/// The folder the app used before the shelf. Only reads, never writes.
#[derive(Debug, Clone)]
pub struct Legacy {
    root: PathBuf,
}

impl Legacy {
    /// Read the old files in `root`. A missing folder gives an empty library.
    pub fn open(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// Folder that holds the old files.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The old reader settings. A missing or broken file gives the defaults.
    pub fn settings(&self) -> Settings {
        let mut settings: Settings = self.read_json(SETTINGS_FILE).unwrap_or_default();
        settings.clamp();
        settings
    }

    /// The old library, the book opened last first.
    pub fn library(&self) -> Vec<LibraryEntry> {
        let mut entries: Vec<LibraryEntry> = self.read_json(LIBRARY_FILE).unwrap_or_default();
        entries.sort_by_key(|entry| std::cmp::Reverse(entry.last_opened));
        entries
    }

    fn read_json<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        let bytes = std::fs::read(self.root.join(name)).ok()?;
        serde_json::from_slice(&bytes).ok()
    }
}
