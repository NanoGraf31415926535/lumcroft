//! The things the shelf keeps: books, collections, positions, marks and
//! settings. Every one of them is written to the file and to the database.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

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
    /// Where a store book came from, with the licence that was shown with it.
    /// A file that was opened from this machine has nothing here.
    #[serde(default)]
    pub from_store: Option<StoreSource>,
    /// The language of the chosen copy, such as the target of a translation.
    #[serde(default)]
    pub language: Option<String>,
    /// The work this copy belongs to, shared by store editions, uploads and
    /// translated views.
    #[serde(default)]
    pub work_id: Option<String>,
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
            from_store: None,
            language: None,
            work_id: None,
        }
    }
}

/// The catalog entry a book came from, kept so the details screen can say
/// where the book is from and under which licence it is offered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoreSource {
    /// Name of the source, such as `Project Gutenberg`.
    pub name: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub licence: String,
    #[serde(default)]
    pub licence_url: String,
}

/// The copy of one work that the reader chose, so every open gives it back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChosenCopy {
    /// Normalized work id: the title and author of the same book.
    pub work: String,
    /// Id of the book on the shelf that holds the chosen copy.
    pub book: String,
    /// The language of that copy, such as the target of a translation.
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub updated_at: u64,
}

/// A star rating and a short private note for one book.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Rating {
    /// Id of the book on the shelf.
    pub book: String,
    /// Zero to five stars, in steps of half a star.
    #[serde(default)]
    pub stars: f32,
    /// A private note. Empty when there is none.
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub updated_at: u64,
}

impl Rating {
    /// A rating for one book. The stars snap to half a step.
    pub fn new(book: impl Into<String>, stars: f32) -> Self {
        Self {
            book: book.into(),
            stars: (stars.clamp(0.0, 5.0) * 2.0).round() / 2.0,
            note: String::new(),
            updated_at: 0,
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

/// One stretch of reading: a book, when it started, when it ended, and how
/// much was read. A session is made by the app and summed by the Reading page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ReadingSession {
    #[serde(default)]
    pub id: String,
    /// Id of the book on the shelf.
    pub book: String,
    /// Seconds since the Unix epoch.
    #[serde(default)]
    pub start: u64,
    /// Seconds since the Unix epoch. Never before `start`.
    #[serde(default)]
    pub end: u64,
    #[serde(default)]
    pub pages: u32,
    #[serde(default)]
    pub words: u32,
}

impl ReadingSession {
    /// A session with no id yet, for one book.
    pub fn new(book: impl Into<String>, start: u64, end: u64) -> Self {
        Self {
            id: String::new(),
            book: book.into(),
            start,
            end: end.max(start),
            pages: 0,
            words: 0,
        }
    }

    /// How long the session lasted, in seconds.
    pub fn seconds(&self) -> u64 {
        self.end.saturating_sub(self.start)
    }
}

/// Everything the Reading page needs when it adds up the sessions.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReadingTotals {
    pub sessions: usize,
    pub seconds: u64,
    pub pages: u64,
    pub words: u64,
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
    /// First and last character in the text of the chapter. Zero when an old
    /// mark kept only its words.
    #[serde(default)]
    pub start: usize,
    #[serde(default)]
    pub end: usize,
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
            start: 0,
            end: 0,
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
    /// First and last character in the text of the chapter.
    #[serde(default)]
    pub start: usize,
    #[serde(default)]
    pub end: usize,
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
            start: 0,
            end: 0,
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
    "leather".to_string()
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
    /// The chapters as they were read, titles and all. Older files kept only
    /// the blocks, so their chapters are split at the headings instead.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub chapters: Vec<pagefold_core::Chapter>,
    #[serde(default)]
    pub saved_at: u64,
    /// The address of the next part, when the page showed the way on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
    /// Metadata kept with the page so it reopens the same way offline.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub published: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
}

impl SavedPage {
    pub fn new(url: impl Into<String>, title: impl Into<String>) -> Self {
        Self {
            id: String::new(),
            url: url.into(),
            title: title.into(),
            blocks: Vec::new(),
            chapters: Vec::new(),
            saved_at: 0,
            next: None,
            author: None,
            site: None,
            published: None,
            language: None,
        }
    }
}
