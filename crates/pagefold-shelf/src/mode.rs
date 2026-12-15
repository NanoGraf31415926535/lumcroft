//! Which place the shelf uses, in words a person can read.

use std::fs;
use std::path::Path;
use std::sync::Arc;

use serde::Serialize;

use crate::backend::Backend;
use crate::local::LocalBackend;
use crate::postgres::PostgresBackend;
use crate::{Database, Result, ShelfError};

/// Which place the shelf uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StorageMode {
    /// The `shelf.json` file in the Pagefold data folder.
    LocalFile,
    /// A Neon Postgres database.
    Database,
}

/// What the shelf uses right now, in words a person can read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct StorageStatus {
    pub mode: StorageMode,
    /// Where the data lives. A database passes its host, never its password.
    pub place: String,
    /// Why the local file is used instead of the database, when that happened.
    pub reason: Option<String>,
}

impl StorageStatus {
    /// The status for a shelf that reads and writes the file at `path`.
    pub(crate) fn local(path: &Path) -> Self {
        Self {
            mode: StorageMode::LocalFile,
            place: path.display().to_string(),
            reason: None,
        }
    }

    /// The status for a shelf that reads and writes a database.
    pub(crate) fn database(url: &str) -> Self {
        Self {
            mode: StorageMode::Database,
            place: format!("Neon Postgres at {}", host_of(url)),
            reason: None,
        }
    }

    /// The status for a shelf that reaches the account through the service.
    pub(crate) fn remote(api: &str) -> Self {
        Self {
            mode: StorageMode::Database,
            place: format!("Neon Postgres in your account via {}", host_of(api)),
            reason: None,
        }
    }

    /// One sentence for the window and for `pagefold shelf status`.
    ///
    /// A file is used only when a path was given on purpose, so it says that
    /// and never gives a reason why a database was left alone.
    pub fn sentence(&self) -> String {
        match self.mode {
            StorageMode::Database => "Neon database, connected".to_string(),
            StorageMode::LocalFile => format!("Shelf file at {}", self.place),
        }
    }

    /// One line for a command or a log.
    pub fn line(&self) -> String {
        match self.mode {
            StorageMode::Database => format!("database: {}", self.place),
            StorageMode::LocalFile => format!("local file: {}", self.place),
        }
    }
}

/// The host of a database address, without the user name and the password.
fn host_of(url: &str) -> String {
    let after_scheme = url.split("://").nth(1).unwrap_or(url);
    let after_at = after_scheme.rsplit('@').next().unwrap_or(after_scheme);
    let host = after_at
        .split(['/', '?'])
        .next()
        .unwrap_or(after_at)
        .to_string();
    if host.is_empty() {
        "the server in DATABASE_URL".to_string()
    } else {
        host
    }
}

/// The user id of the account that is signed in on this computer.
///
/// This is the owner of every shelf row. The desktop app will take it from the
/// browser session when the sign in screens land; until then it is read from
/// `PAGEFOLD_USER_ID`, then from the same name in `.env`. Without it there is no
/// owner, so the database is not used.
pub fn owner_id() -> Option<String> {
    if let Ok(owner) = std::env::var("PAGEFOLD_USER_ID") {
        let owner = owner.trim().to_string();
        if !owner.is_empty() {
            return Some(owner);
        }
    }
    let mut folder = std::env::current_dir().ok()?;
    for _ in 0..6 {
        if let Ok(text) = fs::read_to_string(folder.join(".env")) {
            if let Some(owner) = setting_in(&text, "PAGEFOLD_USER_ID") {
                return Some(owner);
            }
        }
        folder = folder.parent()?.to_path_buf();
    }
    None
}

/// The database address: `DATABASE_URL`, then the same name in `.env`.
pub fn database_url() -> Option<String> {
    if let Ok(url) = std::env::var("DATABASE_URL") {
        let url = url.trim().to_string();
        if !url.is_empty() {
            return Some(url);
        }
    }
    let mut folder = std::env::current_dir().ok()?;
    for _ in 0..6 {
        if let Ok(text) = fs::read_to_string(folder.join(".env")) {
            if let Some(url) = url_in(&text) {
                return Some(url);
            }
        }
        folder = folder.parent()?.to_path_buf();
    }
    None
}

/// The `DATABASE_URL` line of a `.env` file, when it has a value.
pub fn url_in(text: &str) -> Option<String> {
    setting_in(text, "DATABASE_URL")
}

/// One `NAME=value` line of a `.env` file, when it has a value.
fn setting_in(text: &str, name: &str) -> Option<String> {
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('#') {
            continue;
        }
        let Some(rest) = line.strip_prefix(name) else {
            continue;
        };
        let Some(rest) = rest.strip_prefix('=') else {
            continue;
        };
        let value = rest
            .trim()
            .trim_matches('"')
            .trim_matches('\'')
            .trim()
            .to_string();
        if !value.is_empty() {
            return Some(value);
        }
    }
    None
}

/// The database the signed in account's shelf lives in, when it answers.
pub(crate) fn open_database(
    url: &str,
    owner: &str,
) -> std::result::Result<Arc<dyn Backend>, String> {
    PostgresBackend::connect(url, owner)
}

/// The books in the shelf file at `path`, or 0 when there is no file.
///
/// This reads the file and changes nothing, so the first sign in can show the
/// count before the books are copied into the account.
pub fn local_book_count(path: &Path) -> Result<usize> {
    let Some(text) = read_local_document(path)? else {
        return Ok(0);
    };
    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| ShelfError::Json {
            path: path.display().to_string(),
            message: error.to_string(),
        })?;
    Ok(value
        .get("books")
        .and_then(serde_json::Value::as_array)
        .map(Vec::len)
        .unwrap_or(0))
}

/// The shelf file at `path` as the JSON the database accepts, when it exists.
///
/// An old file is brought up to the current schema in memory. The file on disk
/// is not changed: it stays as the backup of what was there before.
pub fn read_local_document(path: &Path) -> Result<Option<String>> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(source) => {
            return Err(ShelfError::Io {
                path: path.display().to_string(),
                source,
            })
        }
    };
    if text.trim().is_empty() {
        return Ok(None);
    }
    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|error| ShelfError::Json {
            path: path.display().to_string(),
            message: error.to_string(),
        })?;
    let (value, _) = crate::store::migrate(value)?;
    let text = serde_json::to_string(&value).map_err(|error| ShelfError::Json {
        path: path.display().to_string(),
        message: error.to_string(),
    })?;
    Ok(Some(text))
}

/// What a copy from the local file into the database added.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct SyncReport {
    pub books: usize,
    pub collections: usize,
    pub highlights: usize,
    pub notes: usize,
    pub bookmarks: usize,
    pub saved_pages: usize,
    pub positions: usize,
    pub settings: bool,
}

impl SyncReport {
    /// One line for the command line.
    pub fn line(&self) -> String {
        format!(
            "copied {} books, {} collections, {} highlights, {} notes, {} bookmarks, {} saved pages, {} positions and {} settings",
            self.books,
            self.collections,
            self.highlights,
            self.notes,
            self.bookmarks,
            self.saved_pages,
            self.positions,
            if self.settings { "the" } else { "no" }
        )
    }
}

/// Copy the local shelf into the database once. The copy goes one way only:
/// the database keeps what it already has, and the local file is not changed.
pub fn sync_to_database(path: &Path) -> Result<SyncReport> {
    let owner = owner_id().ok_or(ShelfError::NotSignedIn)?;
    let url = database_url().ok_or(ShelfError::NoDatabaseUrl)?;
    let backend = PostgresBackend::connect(&url, &owner)
        .map_err(|message| ShelfError::Database { message })?;
    let local = LocalBackend::open(path.to_path_buf())?;
    let _guard = backend.begin()?;
    let mut database = backend.load()?;
    let report = merge(&mut database, local.load()?);
    backend.save(&database)?;
    Ok(report)
}

/// Add what the database does not have yet. The database wins.
fn merge(database: &mut Database, local: Database) -> SyncReport {
    let mut report = SyncReport::default();
    for book in local.books {
        if database.books.iter().all(|known| known.id != book.id) {
            database.books.push(book);
            report.books += 1;
        }
    }
    for collection in local.collections {
        if database
            .collections
            .iter()
            .all(|known| known.id != collection.id)
        {
            database.collections.push(collection);
            report.collections += 1;
        }
    }
    for position in local.positions {
        if database
            .positions
            .iter()
            .all(|known| known.book != position.book)
        {
            database.positions.push(position);
            report.positions += 1;
        }
    }
    for highlight in local.highlights {
        if database
            .highlights
            .iter()
            .all(|known| known.id != highlight.id)
        {
            database.highlights.push(highlight);
            report.highlights += 1;
        }
    }
    for note in local.notes {
        if database.notes.iter().all(|known| known.id != note.id) {
            database.notes.push(note);
            report.notes += 1;
        }
    }
    for bookmark in local.bookmarks {
        if database
            .bookmarks
            .iter()
            .all(|known| known.id != bookmark.id)
        {
            database.bookmarks.push(bookmark);
            report.bookmarks += 1;
        }
    }
    for page in local.saved_pages {
        if database.saved_pages.iter().all(|known| known.id != page.id) {
            database.saved_pages.push(page);
            report.saved_pages += 1;
        }
    }
    if database.settings == crate::Settings::default() && local.settings != database.settings {
        database.settings = local.settings;
        report.settings = true;
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shelf_file_is_named_as_the_place_it_was_pointed_at() {
        let status = StorageStatus::local(Path::new("/tmp/pagefold-test/shelf.json"));
        assert_eq!(status.mode, StorageMode::LocalFile);
        assert!(status.reason.is_none());
        assert_eq!(
            status.sentence(),
            "Shelf file at /tmp/pagefold-test/shelf.json"
        );
        assert!(!status.sentence().contains("because"));
    }

    #[test]
    fn a_shelf_file_that_does_not_exist_has_no_books() {
        let folder = std::env::temp_dir().join(format!("pagefold-missing-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        let path = folder.join("shelf.json");
        assert_eq!(local_book_count(&path).expect("a count"), 0);
        assert!(read_local_document(&path).expect("no document").is_none());
        assert!(!path.exists(), "reading must not make the file");
    }

    #[test]
    fn an_old_shelf_file_is_read_for_the_account() {
        let folder = std::env::temp_dir().join(format!("pagefold-old-{}", std::process::id()));
        std::fs::create_dir_all(&folder).expect("a folder");
        let path = folder.join("shelf.json");
        // A version 2 file: two books, no sessions.
        std::fs::write(
            &path,
            r#"{"schema_version":2,"books":[
                {"id":"book-a","title":"A","format":"txt","location":"/a.txt"},
                {"id":"book-b","title":"B","format":"txt","location":"/b.txt"}
            ]}"#,
        )
        .expect("an old shelf file");
        assert_eq!(local_book_count(&path).expect("a count"), 2);
        let text = read_local_document(&path)
            .expect("the old shelf")
            .expect("some JSON");
        let value: serde_json::Value = serde_json::from_str(&text).expect("JSON");
        assert_eq!(value["schema_version"], crate::SCHEMA_VERSION);
        assert_eq!(value["books"].as_array().map(Vec::len), Some(2));
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn a_database_url_is_read_from_the_dot_env_file() {
        assert_eq!(
            url_in("A=1\nDATABASE_URL=postgres://db/pagefold\nB=2\n"),
            Some("postgres://db/pagefold".to_string())
        );
        assert_eq!(
            url_in("DATABASE_URL=\"postgres://db/x\"\n"),
            Some("postgres://db/x".to_string())
        );
        assert_eq!(url_in("# DATABASE_URL=postgres://db/x\n"), None);
        assert_eq!(url_in("DATABASE_URL=\n"), None);
    }

    #[test]
    fn an_owner_id_is_read_from_a_dot_env_file() {
        assert_eq!(
            super::setting_in("PAGEFOLD_USER_ID=user_2abc\n", "PAGEFOLD_USER_ID"),
            Some("user_2abc".to_string())
        );
        assert_eq!(
            super::setting_in("PAGEFOLD_USER_ID=\"user_2abc\"\n", "PAGEFOLD_USER_ID"),
            Some("user_2abc".to_string())
        );
        assert_eq!(
            super::setting_in("PAGEFOLD_USER_ID=\n", "PAGEFOLD_USER_ID"),
            None
        );
        assert_eq!(
            super::setting_in("# PAGEFOLD_USER_ID=user_2abc\n", "PAGEFOLD_USER_ID"),
            None
        );
        assert_eq!(
            super::setting_in("DATABASE_URL=postgres://db/x\n", "PAGEFOLD_USER_ID"),
            None
        );
    }

    #[test]
    fn the_host_of_an_address_has_no_password() {
        assert_eq!(
            host_of("postgres://alice:hunter2@db.example.neon.tech/pagefold?sslmode=require"),
            "db.example.neon.tech"
        );
        let status = StorageStatus::database("postgres://alice:hunter2@db.example.neon.tech/x");
        assert!(!status.place.contains("hunter2"));
        assert_eq!(status.sentence(), "Neon database, connected");
    }

    #[test]
    fn a_copy_adds_only_what_the_database_lacks() {
        let mut one = crate::Book::new("One", "txt", "/one.txt");
        one.id = "book-one".to_string();
        let mut two = crate::Book::new("Two", "txt", "/two.txt");
        two.id = "book-two".to_string();
        let mut database = Database::default();
        database.books.push(one.clone());
        let mut local = Database::default();
        local.books.push(one);
        local.books.push(two);
        local.collections.push(crate::Collection::new("Travel"));
        let report = merge(&mut database, local);
        assert_eq!(report.books, 1);
        assert_eq!(report.collections, 1);
        assert_eq!(database.books.len(), 2);
    }
}
