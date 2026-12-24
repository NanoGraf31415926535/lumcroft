//! One shelf for every Lumcroft front end.
//!
//! The library, collections, reading positions, highlights, notes, bookmarks,
//! settings and saved pages live in the account's shelf, in a Neon Postgres
//! database. An account and a reachable database are the only way in: without
//! either one the shelf refuses to open and says so. A file is opened only when
//! a path is given on purpose, as a test or `--shelf` does.
//!
//! The shelf carries a schema version. An older one is migrated when it is
//! opened, and a shelf from a newer Lumcroft is refused instead of damaged.

mod backend;
mod library;
mod local;
mod marks;
mod mode;
mod postgres;
mod ratings;
mod reading;
mod remote;
mod store;
mod types;

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use backend::Backend;
use local::LocalBackend;
pub use mode::{
    database_url, local_book_count, owner_id, read_local_document, sync_to_database, StorageMode,
    StorageStatus, SyncReport,
};
pub use store::data_dir;
use store::Database;
pub use types::{
    Book, BookSource, Bookmark, ChosenCopy, Collection, Highlight, Note, Position, Rating,
    ReadingSession, ReadingTotals, SavedPage, Settings, StoreSource,
};

/// Version of the file format that this crate writes.
pub const SCHEMA_VERSION: u32 = 3;

/// Name of the shelf file inside its folder.
pub const SHELF_FILE: &str = "shelf.json";

/// A lock older than this was left behind by a crash, so it is ignored.
const STALE_LOCK: Duration = Duration::from_secs(30);

/// How long a write waits for another process before it gives up.
const LOCK_WAIT: Duration = Duration::from_secs(5);

/// How long one wait step is.
const LOCK_STEP: Duration = Duration::from_millis(5);

/// Everything that can go wrong while using the shelf.
#[derive(Debug, thiserror::Error)]
pub enum ShelfError {
    #[error("cannot use {path}: {source}")]
    Io {
        path: String,
        #[source]
        source: io::Error,
    },

    #[error("cannot read {path}: {message}")]
    Json { path: String, message: String },

    #[error("the shelf is busy, so nothing was changed; try again")]
    Busy,

    #[error("this shelf comes from a newer Lumcroft (version {found}), so it was not changed")]
    TooNew { found: u32 },

    #[error("there is no book with the id {id}")]
    UnknownBook { id: String },

    #[error("there is no {kind} with the id {id}")]
    Unknown { kind: &'static str, id: String },

    #[error("the Lumcroft data folder is not known on this system")]
    NoDataDir,

    #[error("the database stopped the shelf: {message}")]
    Database { message: String },

    #[error("DATABASE_URL is not set, so there is no database to copy into")]
    NoDatabaseUrl,

    #[error("sign in to use Lumcroft; the shelf belongs to your account")]
    NotSignedIn,

    #[error(
        "this Lumcroft has no database address, so the shelf cannot be reached; set DATABASE_URL"
    )]
    NoDatabase,
}

/// Result type used by the shelf.
pub type Result<T> = std::result::Result<T, ShelfError>;

/// The shelf, wherever it lives: the local file or the database.
#[derive(Clone)]
pub struct Shelf {
    path: PathBuf,
    backend: Arc<dyn Backend>,
}

impl std::fmt::Debug for Shelf {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Shelf")
            .field("status", &self.storage())
            .finish()
    }
}

impl Shelf {
    /// Open the shelf file at `path`, and create it when it is missing.
    ///
    /// This is the local file and nothing else, which the tests and the
    /// `--shelf` flag use.
    pub fn open(path: impl Into<PathBuf>) -> Result<Self> {
        let path = path.into();
        let backend: Arc<dyn Backend> = Arc::new(LocalBackend::open(path.clone())?);
        Ok(Self { path, backend })
    }

    /// Open the shelf of the signed in account.
    ///
    /// A database is the only place the shelf lives. Without a signed in
    /// account this is `NotSignedIn`; without a database address it is
    /// `NoDatabase`; when the address does not answer it is `Database`.
    pub fn open_default() -> Result<Self> {
        let folder = data_dir().ok_or(ShelfError::NoDataDir)?;
        Self::auto(folder.join(SHELF_FILE))
    }

    /// Open the shelf of the signed in account in its database.
    ///
    /// The path is where an older shelf file would have been. It is used for
    /// the import and for the status line, never as a place to write.
    pub fn auto(path: impl Into<PathBuf>) -> Result<Self> {
        let path = path.into();
        let owner = mode::owner_id().ok_or(ShelfError::NotSignedIn)?;
        let url = mode::database_url().ok_or(ShelfError::NoDatabase)?;
        let backend = mode::open_database(&url, &owner)
            .map_err(|message| ShelfError::Database { message })?;
        Ok(Self { path, backend })
    }

    /// Open the shelf of the signed in account through the Lumcroft service.
    ///
    /// The desktop window sends the session token it already holds to the
    /// Worker `/v1/shelf` route, so the shelf is the same Neon shelf that the
    /// browser reads after signing in with the same email and password.
    pub fn remote(api: &str, token: &str, path: impl Into<PathBuf>) -> Result<Self> {
        let path = path.into();
        let backend: Arc<dyn Backend> = Arc::new(remote::RemoteBackend::connect(api, token)?);
        Ok(Self { path, backend })
    }

    /// Folder that holds the shelf on this machine.
    pub fn data_dir() -> Option<PathBuf> {
        data_dir()
    }

    /// Path of the local shelf file.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Where this shelf keeps its data, in words.
    pub fn storage(&self) -> StorageStatus {
        self.backend.status()
    }

    /// True when the shelf lives in the database.
    pub fn is_database(&self) -> bool {
        self.storage().mode == StorageMode::Database
    }

    /// Copy the local shelf file into the database, once and one way.
    pub fn sync_to_database(&self) -> Result<SyncReport> {
        mode::sync_to_database(&self.path)
    }

    /// Version that is kept right now.
    pub fn schema_version(&self) -> Result<u32> {
        Ok(self.read()?.schema_version)
    }

    // Reading and writing, wherever the shelf lives.

    fn read(&self) -> Result<Database> {
        self.backend.load()
    }

    /// Read, change and save the shelf under one lock.
    fn write<T>(&self, change: impl FnOnce(&mut Database) -> Result<T>) -> Result<T> {
        let _guard = self.backend.begin()?;
        let mut database = self.backend.load()?;
        let answer = change(&mut database)?;
        self.backend.save(&database)?;
        Ok(answer)
    }
}
