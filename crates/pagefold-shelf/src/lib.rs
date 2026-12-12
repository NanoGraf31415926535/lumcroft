//! One shelf for every Pagefold front end.
//!
//! The library, collections, reading positions, highlights, notes, bookmarks,
//! settings and saved pages live in one JSON file. A write goes through a
//! temporary file and a rename, and a lock file keeps two processes apart, so
//! the desktop app and the command line tool can both use the same shelf.
//!
//! The file carries a schema version. An older file is migrated when it is
//! opened, and a file from a newer Pagefold is refused instead of damaged.

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Version of the file format that this crate writes.
pub const SCHEMA_VERSION: u32 = 2;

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

    #[error("this shelf comes from a newer Pagefold (version {found}), so it was not changed")]
    TooNew { found: u32 },

    #[error("there is no book with the id {id}")]
    UnknownBook { id: String },

    #[error("there is no {kind} with the id {id}")]
    Unknown { kind: &'static str, id: String },

    #[error("the Pagefold data folder is not known on this system")]
    NoDataDir,
}

/// Result type used by the shelf.
pub type Result<T> = std::result::Result<T, ShelfError>;

/// Where a book came from.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BookSource {
    /// A file on this machine.
    #[default]
    LocalFile,
    /// A book from a shop or a cloud library.
    Store,
    /// A web page that was saved to the shelf.
    SavedPage,
}

/// One book in the library.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Book {
    /// Stable id. An empty id is filled in when the book is added.
    #[serde(default)]
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub author: Option<String>,
    /// Short name of the kind of file, such as `epub` or `web`.
    #[serde(default)]
    pub format: String,
    /// Path on disk, or the address of a saved page.
    #[serde(default)]
    pub location: String,
    #[serde(default)]
    pub source: BookSource,
    /// Seconds since the Unix epoch.
    #[serde(default)]
    pub added_at: u64,
    /// Seconds since the Unix epoch, or nothing when the book was never read.
    #[serde(default)]
    pub last_read: Option<u64>,
    #[serde(default)]
    pub cover_path: Option<String>,
    #[serde(default)]
    pub collections: Vec<String>,
}

impl Book {
    /// A local file that is not in any collection yet.
    pub fn new(
        title: impl Into<String>,
        format: impl Into<String>,
        location: impl Into<String>,
    ) -> Self {
        Self {
            id: String::new(),
            title: title.into(),
            author: None,
            format: format.into(),
            location: location.into(),
            source: BookSource::LocalFile,
            added_at: 0,
            last_read: None,
            cover_path: None,
            collections: Vec::new(),
        }
    }
}

/// A named group of books, in a chosen order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Collection {
    #[serde(default)]
    pub id: String,
    pub name: String,
    /// Place of the name in the list. A smaller number comes first.
    #[serde(default)]
    pub order: u32,
}

impl Collection {
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            id: String::new(),
            name: name.into(),
            order: 0,
        }
    }
}

/// Where the reader stopped, as a place in the book and not in a font size.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Position {
    pub book: String,
    pub chapter: usize,
    pub block: usize,
    /// How far the reader got, from 0 to 100.
    #[serde(default)]
    pub percent: f32,
    /// Seconds since the Unix epoch.
    #[serde(default)]
    pub updated_at: u64,
}

impl Position {
    pub fn new(book: impl Into<String>, chapter: usize, block: usize) -> Self {
        Self {
            book: book.into(),
            chapter,
            block,
            percent: 0.0,
            updated_at: 0,
        }
    }
}

/// A marked piece of text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Highlight {
    #[serde(default)]
    pub id: String,
    pub book: String,
    #[serde(default)]
    pub chapter: usize,
    #[serde(default)]
    pub block: usize,
    pub text: String,
    /// Name of the colour, such as `yellow`. The front end picks the shade.
    #[serde(default = "default_colour")]
    pub colour: String,
    #[serde(default)]
    pub created_at: u64,
}

fn default_colour() -> String {
    "yellow".to_string()
}

impl Highlight {
    pub fn new(
        book: impl Into<String>,
        chapter: usize,
        block: usize,
        text: impl Into<String>,
    ) -> Self {
        Self {
            id: String::new(),
            book: book.into(),
            chapter,
            block,
            text: text.into(),
            colour: default_colour(),
            created_at: 0,
        }
    }
}

/// A thought that the reader wrote next to a block.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Note {
    #[serde(default)]
    pub id: String,
    pub book: String,
    #[serde(default)]
    pub chapter: usize,
    #[serde(default)]
    pub block: usize,
    pub text: String,
    /// The highlight this note belongs to, when it has one.
    #[serde(default)]
    pub highlight: Option<String>,
    #[serde(default)]
    pub created_at: u64,
}

impl Note {
    pub fn new(
        book: impl Into<String>,
        chapter: usize,
        block: usize,
        text: impl Into<String>,
    ) -> Self {
        Self {
            id: String::new(),
            book: book.into(),
            chapter,
            block,
            text: text.into(),
            highlight: None,
            created_at: 0,
        }
    }
}

/// A place in a book that the reader wants to find again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bookmark {
    #[serde(default)]
    pub id: String,
    pub book: String,
    #[serde(default)]
    pub chapter: usize,
    #[serde(default)]
    pub block: usize,
    #[serde(default)]
    pub label: String,
}

impl Bookmark {
    pub fn new(book: impl Into<String>, chapter: usize, block: usize) -> Self {
        Self {
            id: String::new(),
            book: book.into(),
            chapter,
            block,
            label: String::new(),
        }
    }
}

/// Look and feel. `extra` holds new keys, so a new setting needs no migration.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Settings {
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_font")]
    pub font: String,
    #[serde(default = "default_size")]
    pub size: f32,
    #[serde(default = "default_line_height")]
    pub line_height: f32,
    #[serde(default = "default_margin")]
    pub margin: f32,
    #[serde(default = "default_layout")]
    pub layout: String,
    #[serde(default)]
    pub extra: BTreeMap<String, String>,
}

fn default_theme() -> String {
    "paper".to_string()
}

fn default_font() -> String {
    "serif".to_string()
}

fn default_size() -> f32 {
    18.0
}

fn default_line_height() -> f32 {
    1.5
}

fn default_margin() -> f32 {
    1.0
}

fn default_layout() -> String {
    "single".to_string()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            font: default_font(),
            size: default_size(),
            line_height: default_line_height(),
            margin: default_margin(),
            layout: default_layout(),
            extra: BTreeMap::new(),
        }
    }
}

impl Settings {
    /// Keep the numbers in a range that a screen can show.
    pub fn clamped(mut self) -> Self {
        self.size = self.size.clamp(8.0, 72.0);
        self.line_height = self.line_height.clamp(1.0, 3.0);
        self.margin = self.margin.clamp(0.0, 4.0);
        self
    }
}

/// A web page that was kept for reading again.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedPage {
    #[serde(default)]
    pub id: String,
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub blocks: Vec<pagefold_core::Block>,
    #[serde(default)]
    pub saved_at: u64,
}

impl SavedPage {
    pub fn new(url: impl Into<String>, title: impl Into<String>) -> Self {
        Self {
            id: String::new(),
            url: url.into(),
            title: title.into(),
            blocks: Vec::new(),
            saved_at: 0,
        }
    }
}

/// The whole shelf, as it sits on disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Database {
    #[serde(default = "current_version")]
    schema_version: u32,
    #[serde(default)]
    books: Vec<Book>,
    #[serde(default)]
    collections: Vec<Collection>,
    #[serde(default)]
    positions: Vec<Position>,
    #[serde(default)]
    highlights: Vec<Highlight>,
    #[serde(default)]
    notes: Vec<Note>,
    #[serde(default)]
    bookmarks: Vec<Bookmark>,
    #[serde(default)]
    settings: Settings,
    #[serde(default)]
    saved_pages: Vec<SavedPage>,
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
            settings: Settings::default(),
            saved_pages: Vec::new(),
        }
    }
}

/// The shelf file and its surroundings.
#[derive(Debug, Clone)]
pub struct Shelf {
    path: PathBuf,
}

impl Shelf {
    /// Open the shelf at `path`, and create it when it is missing.
    pub fn open(path: impl Into<PathBuf>) -> Result<Self> {
        let path = path.into();
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder).map_err(|source| ShelfError::Io {
                path: folder.display().to_string(),
                source,
            })?;
        }
        let shelf = Self { path };
        let _lock = shelf.lock()?;
        let (database, changed) = shelf.load(&_lock)?;
        if changed {
            shelf.save(&database)?;
        }
        Ok(shelf)
    }

    /// Open the shelf in the Pagefold data folder.
    pub fn open_default() -> Result<Self> {
        let folder = data_dir().ok_or(ShelfError::NoDataDir)?;
        Self::open(folder.join(SHELF_FILE))
    }

    /// Folder that holds the shelf on this machine.
    pub fn data_dir() -> Option<PathBuf> {
        data_dir()
    }

    /// Path of the shelf file.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Version that is on disk right now.
    pub fn schema_version(&self) -> Result<u32> {
        Ok(self.read()?.schema_version)
    }

    // Books.

    pub fn books(&self) -> Result<Vec<Book>> {
        Ok(self.read()?.books)
    }

    pub fn book(&self, id: &str) -> Result<Option<Book>> {
        Ok(self.read()?.books.into_iter().find(|book| book.id == id))
    }

    /// Add a book, or replace the book that already has this id.
    pub fn add_book(&self, mut book: Book) -> Result<Book> {
        self.write(|database| {
            if book.id.is_empty() {
                book.id = new_id("book");
            }
            if book.added_at == 0 {
                book.added_at = now_seconds();
            }
            match database.books.iter_mut().find(|known| known.id == book.id) {
                Some(known) => *known = book.clone(),
                None => database.books.push(book.clone()),
            }
            Ok(book)
        })
    }

    /// Change a book that is already on the shelf.
    pub fn update_book(&self, book: &Book) -> Result<()> {
        self.write(|database| {
            let known = database
                .books
                .iter_mut()
                .find(|known| known.id == book.id)
                .ok_or_else(|| ShelfError::UnknownBook {
                    id: book.id.clone(),
                })?;
            *known = book.clone();
            Ok(())
        })
    }

    /// Remove a book and everything that points at it.
    pub fn remove_book(&self, id: &str) -> Result<bool> {
        self.write(|database| {
            let before = database.books.len();
            database.books.retain(|book| book.id != id);
            if database.books.len() == before {
                return Ok(false);
            }
            database.positions.retain(|position| position.book != id);
            database.highlights.retain(|highlight| highlight.book != id);
            database.notes.retain(|note| note.book != id);
            database.bookmarks.retain(|bookmark| bookmark.book != id);
            Ok(true)
        })
    }

    /// Books whose title or author holds `query`, newest first.
    pub fn search(&self, query: &str) -> Result<Vec<Book>> {
        let needle = query.trim().to_lowercase();
        let mut books = self.read()?.books;
        if !needle.is_empty() {
            books.retain(|book| {
                book.title.to_lowercase().contains(&needle)
                    || book
                        .author
                        .as_deref()
                        .is_some_and(|author| author.to_lowercase().contains(&needle))
                    || book.location.to_lowercase().contains(&needle)
            });
        }
        books.sort_by_key(|book| std::cmp::Reverse(book.last_read.unwrap_or(book.added_at)));
        Ok(books)
    }

    /// Books whose title, author, highlight text or note text holds `query`.
    ///
    /// A book is listed once, even when several of its marks match. An empty
    /// query finds nothing.
    pub fn search_all(&self, query: &str) -> Result<Vec<Book>> {
        let needle = query.trim().to_lowercase();
        if needle.is_empty() {
            return Ok(Vec::new());
        }
        let database = self.read()?;
        let mut found: Vec<String> = Vec::new();
        let remember = |found: &mut Vec<String>, id: &str| {
            if !found.iter().any(|known| known == id) {
                found.push(id.to_string());
            }
        };
        for book in &database.books {
            let in_title = book.title.to_lowercase().contains(&needle);
            let in_author = book
                .author
                .as_deref()
                .is_some_and(|author| author.to_lowercase().contains(&needle));
            if in_title || in_author {
                remember(&mut found, &book.id);
            }
        }
        for highlight in &database.highlights {
            if highlight.text.to_lowercase().contains(&needle) {
                remember(&mut found, &highlight.book);
            }
        }
        for note in &database.notes {
            if note.text.to_lowercase().contains(&needle) {
                remember(&mut found, &note.book);
            }
        }
        let mut books: Vec<Book> = database
            .books
            .into_iter()
            .filter(|book| found.iter().any(|id| id == &book.id))
            .collect();
        books.sort_by_key(|book| std::cmp::Reverse(book.last_read.unwrap_or(book.added_at)));
        Ok(books)
    }

    // Collections.

    pub fn collections(&self) -> Result<Vec<Collection>> {
        let mut collections = self.read()?.collections;
        collections.sort_by_key(|collection| collection.order);
        Ok(collections)
    }

    /// Add a collection, or replace the collection that already has this id.
    pub fn add_collection(&self, mut collection: Collection) -> Result<Collection> {
        self.write(|database| {
            if collection.id.is_empty() {
                collection.id = new_id("collection");
            }
            match database
                .collections
                .iter_mut()
                .find(|known| known.id == collection.id)
            {
                Some(known) => *known = collection.clone(),
                None => database.collections.push(collection.clone()),
            }
            Ok(collection)
        })
    }

    pub fn update_collection(&self, collection: &Collection) -> Result<()> {
        self.write(|database| {
            let known = database
                .collections
                .iter_mut()
                .find(|known| known.id == collection.id)
                .ok_or_else(|| ShelfError::Unknown {
                    kind: "collection",
                    id: collection.id.clone(),
                })?;
            *known = collection.clone();
            Ok(())
        })
    }

    /// Remove a collection. The books stay, and lose the id.
    pub fn remove_collection(&self, id: &str) -> Result<bool> {
        self.write(|database| {
            let before = database.collections.len();
            database
                .collections
                .retain(|collection| collection.id != id);
            for book in &mut database.books {
                book.collections.retain(|known| known != id);
            }
            Ok(database.collections.len() != before)
        })
    }

    /// Put a book in a collection. A second call does nothing.
    pub fn add_to_collection(&self, book: &str, collection: &str) -> Result<()> {
        self.write(|database| {
            if !database
                .collections
                .iter()
                .any(|known| known.id == collection)
            {
                return Err(ShelfError::Unknown {
                    kind: "collection",
                    id: collection.to_string(),
                });
            }
            let known = database
                .books
                .iter_mut()
                .find(|known| known.id == book)
                .ok_or_else(|| ShelfError::UnknownBook {
                    id: book.to_string(),
                })?;
            if !known.collections.iter().any(|id| id == collection) {
                known.collections.push(collection.to_string());
            }
            Ok(())
        })
    }

    /// Take a book out of a collection.
    pub fn remove_from_collection(&self, book: &str, collection: &str) -> Result<()> {
        self.write(|database| {
            let known = database
                .books
                .iter_mut()
                .find(|known| known.id == book)
                .ok_or_else(|| ShelfError::UnknownBook {
                    id: book.to_string(),
                })?;
            known.collections.retain(|id| id != collection);
            Ok(())
        })
    }

    // Position.

    pub fn position(&self, book: &str) -> Result<Option<Position>> {
        Ok(self
            .read()?
            .positions
            .into_iter()
            .find(|position| position.book == book))
    }

    /// Save where the reader stopped. The book must be on the shelf.
    pub fn set_position(&self, mut position: Position) -> Result<Position> {
        self.write(|database| {
            if !database.books.iter().any(|book| book.id == position.book) {
                return Err(ShelfError::UnknownBook {
                    id: position.book.clone(),
                });
            }
            position.percent = position.percent.clamp(0.0, 100.0);
            position.updated_at = now_seconds();
            match database
                .positions
                .iter_mut()
                .find(|known| known.book == position.book)
            {
                Some(known) => *known = position.clone(),
                None => database.positions.push(position.clone()),
            }
            if let Some(book) = database
                .books
                .iter_mut()
                .find(|book| book.id == position.book)
            {
                book.last_read = Some(position.updated_at);
            }
            Ok(position)
        })
    }

    // Highlights.

    /// Highlights of one book, or of the whole shelf when `book` is `None`.
    pub fn highlights(&self, book: Option<&str>) -> Result<Vec<Highlight>> {
        let mut highlights = self.read()?.highlights;
        if let Some(book) = book {
            highlights.retain(|highlight| highlight.book == book);
        }
        highlights.sort_by_key(|highlight| (highlight.chapter, highlight.block));
        Ok(highlights)
    }

    pub fn add_highlight(&self, mut highlight: Highlight) -> Result<Highlight> {
        self.write(|database| {
            if highlight.id.is_empty() {
                highlight.id = new_id("highlight");
            }
            if highlight.created_at == 0 {
                highlight.created_at = now_seconds();
            }
            match database
                .highlights
                .iter_mut()
                .find(|known| known.id == highlight.id)
            {
                Some(known) => *known = highlight.clone(),
                None => database.highlights.push(highlight.clone()),
            }
            Ok(highlight)
        })
    }

    pub fn remove_highlight(&self, id: &str) -> Result<bool> {
        self.write(|database| {
            let before = database.highlights.len();
            database.highlights.retain(|highlight| highlight.id != id);
            Ok(database.highlights.len() != before)
        })
    }

    // Notes.

    pub fn notes(&self, book: Option<&str>) -> Result<Vec<Note>> {
        let mut notes = self.read()?.notes;
        if let Some(book) = book {
            notes.retain(|note| note.book == book);
        }
        notes.sort_by_key(|note| (note.chapter, note.block));
        Ok(notes)
    }

    pub fn add_note(&self, mut note: Note) -> Result<Note> {
        self.write(|database| {
            if note.id.is_empty() {
                note.id = new_id("note");
            }
            if note.created_at == 0 {
                note.created_at = now_seconds();
            }
            match database.notes.iter_mut().find(|known| known.id == note.id) {
                Some(known) => *known = note.clone(),
                None => database.notes.push(note.clone()),
            }
            Ok(note)
        })
    }

    pub fn remove_note(&self, id: &str) -> Result<bool> {
        self.write(|database| {
            let before = database.notes.len();
            database.notes.retain(|note| note.id != id);
            Ok(database.notes.len() != before)
        })
    }

    // Bookmarks.

    pub fn bookmarks(&self, book: Option<&str>) -> Result<Vec<Bookmark>> {
        let mut bookmarks = self.read()?.bookmarks;
        if let Some(book) = book {
            bookmarks.retain(|bookmark| bookmark.book == book);
        }
        bookmarks.sort_by_key(|bookmark| (bookmark.chapter, bookmark.block));
        Ok(bookmarks)
    }

    pub fn add_bookmark(&self, mut bookmark: Bookmark) -> Result<Bookmark> {
        self.write(|database| {
            if bookmark.id.is_empty() {
                bookmark.id = new_id("bookmark");
            }
            match database
                .bookmarks
                .iter_mut()
                .find(|known| known.id == bookmark.id)
            {
                Some(known) => *known = bookmark.clone(),
                None => database.bookmarks.push(bookmark.clone()),
            }
            Ok(bookmark)
        })
    }

    pub fn remove_bookmark(&self, id: &str) -> Result<bool> {
        self.write(|database| {
            let before = database.bookmarks.len();
            database.bookmarks.retain(|bookmark| bookmark.id != id);
            Ok(database.bookmarks.len() != before)
        })
    }

    // Settings.

    pub fn settings(&self) -> Result<Settings> {
        Ok(self.read()?.settings)
    }

    pub fn set_settings(&self, settings: Settings) -> Result<Settings> {
        let settings = settings.clamped();
        self.write(|database| {
            database.settings = settings.clone();
            Ok(settings)
        })
    }

    // Saved pages.

    pub fn saved_pages(&self) -> Result<Vec<SavedPage>> {
        let mut pages = self.read()?.saved_pages;
        pages.sort_by_key(|page| std::cmp::Reverse(page.saved_at));
        Ok(pages)
    }

    pub fn add_saved_page(&self, mut page: SavedPage) -> Result<SavedPage> {
        self.write(|database| {
            if page.id.is_empty() {
                page.id = new_id("page");
            }
            if page.saved_at == 0 {
                page.saved_at = now_seconds();
            }
            match database
                .saved_pages
                .iter_mut()
                .find(|known| known.id == page.id)
            {
                Some(known) => *known = page.clone(),
                None => database.saved_pages.push(page.clone()),
            }
            Ok(page)
        })
    }

    pub fn remove_saved_page(&self, id: &str) -> Result<bool> {
        self.write(|database| {
            let before = database.saved_pages.len();
            database.saved_pages.retain(|page| page.id != id);
            Ok(database.saved_pages.len() != before)
        })
    }

    // The file itself.

    fn read(&self) -> Result<Database> {
        Ok(self.load_without_change()?.0)
    }

    fn load_without_change(&self) -> Result<(Database, bool)> {
        let text = match fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok((Database::default(), true));
            }
            Err(source) => {
                return Err(ShelfError::Io {
                    path: self.path.display().to_string(),
                    source,
                });
            }
        };
        let value: serde_json::Value =
            serde_json::from_slice(&text).map_err(|error| ShelfError::Json {
                path: self.path.display().to_string(),
                message: error.to_string(),
            })?;
        let (value, changed) = migrate(value)?;
        let database: Database =
            serde_json::from_value(value).map_err(|error| ShelfError::Json {
                path: self.path.display().to_string(),
                message: error.to_string(),
            })?;
        Ok((database, changed))
    }

    /// Read the shelf while the lock is held. The flag says the file changed.
    fn load(&self, _lock: &Lock) -> Result<(Database, bool)> {
        self.load_without_change()
    }

    /// Read, change and save the shelf under one lock.
    fn write<T>(&self, change: impl FnOnce(&mut Database) -> Result<T>) -> Result<T> {
        let _lock = self.lock()?;
        let (mut database, _) = self.load(&_lock)?;
        let answer = change(&mut database)?;
        self.save(&database)?;
        Ok(answer)
    }

    fn save(&self, database: &Database) -> Result<()> {
        let json = serde_json::to_vec_pretty(database).map_err(|error| ShelfError::Json {
            path: self.path.display().to_string(),
            message: error.to_string(),
        })?;
        let temporary = self.path.with_extension("json.tmp");
        {
            let mut file = fs::File::create(&temporary).map_err(|source| ShelfError::Io {
                path: temporary.display().to_string(),
                source,
            })?;
            file.write_all(&json)
                .and_then(|()| file.write_all(b"\n"))
                .and_then(|()| file.sync_all())
                .map_err(|source| ShelfError::Io {
                    path: temporary.display().to_string(),
                    source,
                })?;
        }
        fs::rename(&temporary, &self.path).map_err(|source| ShelfError::Io {
            path: self.path.display().to_string(),
            source,
        })
    }

    fn lock(&self) -> Result<Lock> {
        let path = self.path.with_extension("lock");
        let start = SystemTime::now();
        loop {
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(mut file) => {
                    let _ = writeln!(file, "{}", std::process::id());
                    return Ok(Lock { path });
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    if is_stale(&path) {
                        let _ = fs::remove_file(&path);
                        continue;
                    }
                    let waited = start.elapsed().unwrap_or_default();
                    if waited >= LOCK_WAIT {
                        return Err(ShelfError::Busy);
                    }
                    std::thread::sleep(LOCK_STEP);
                }
                Err(source) => {
                    return Err(ShelfError::Io {
                        path: path.display().to_string(),
                        source,
                    });
                }
            }
        }
    }
}

/// The lock file, removed when it goes out of scope.
struct Lock {
    path: PathBuf,
}

impl Drop for Lock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn is_stale(path: &Path) -> bool {
    let Ok(metadata) = fs::metadata(path) else {
        return false;
    };
    let Ok(modified) = metadata.modified() else {
        return false;
    };
    modified
        .elapsed()
        .map(|age| age > STALE_LOCK)
        .unwrap_or(false)
}

/// Folder that holds Pagefold state on this system.
pub fn data_dir() -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        let home = std::env::var_os("HOME")?;
        return Some(PathBuf::from(home).join("Library/Application Support/Pagefold"));
    }
    if cfg!(target_os = "windows") {
        let roaming = std::env::var_os("APPDATA")?;
        return Some(PathBuf::from(roaming).join("Pagefold"));
    }
    if let Some(base) = std::env::var_os("XDG_DATA_HOME") {
        return Some(PathBuf::from(base).join("pagefold"));
    }
    let home = std::env::var_os("HOME")?;
    Some(PathBuf::from(home).join(".local/share/pagefold"))
}

/// Bring an older file up to the current schema. The flag says it changed.
fn migrate(value: serde_json::Value) -> Result<(serde_json::Value, bool)> {
    let mut value = value;
    let mut changed = false;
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
        object.insert("schema_version".to_string(), SCHEMA_VERSION.into());
    }
    value
}

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// An id that is unique on this machine, without a random number library.
fn new_id(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let count = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{nanos:x}-{count:x}")
}

fn now_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}
