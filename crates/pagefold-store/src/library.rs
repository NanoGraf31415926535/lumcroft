//! Library entries and reading position.

use serde::{Deserialize, Serialize};

/// A cover image kept for the start screen. Only small images are kept.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Cover {
    pub media_type: String,
    pub data_base64: String,
}

impl Cover {
    /// Keep a cover only when it is small enough to store in the library file.
    pub fn new(media_type: impl Into<String>, data_base64: impl Into<String>) -> Option<Self> {
        let data_base64 = data_base64.into();
        let decoded_bytes = data_base64.len() / 4 * 3;
        if decoded_bytes == 0 || decoded_bytes > MAX_LIBRARY_COVER_BYTES {
            return None;
        }
        Some(Self {
            media_type: media_type.into(),
            data_base64,
        })
    }
}

/// Largest cover, after decoding, that the library file keeps.
pub const MAX_LIBRARY_COVER_BYTES: usize = 512 * 1024;

/// Where the reader stopped in one book.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ReadingPosition {
    pub chapter: usize,
    pub page: usize,
    /// Share of the book that is read, from 0.0 to 1.0.
    pub percent: f32,
}

impl ReadingPosition {
    pub fn new(chapter: usize, page: usize, percent: f32) -> Self {
        Self {
            chapter,
            page,
            percent: percent.clamp(0.0, 1.0),
        }
    }
}

/// One file on the start screen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LibraryEntry {
    /// Stable id of the book on the shelf. Empty when it is not on a shelf.
    #[serde(default)]
    pub id: String,
    pub path: String,
    pub title: String,
    pub author: Option<String>,
    #[serde(default)]
    pub cover: Option<Cover>,
    #[serde(default)]
    pub position: ReadingPosition,
    #[serde(default)]
    pub added_at: u64,
    #[serde(default)]
    pub last_opened: u64,
    /// Stars the reader gave the book, from 0.5 to 5, or nothing.
    #[serde(default)]
    pub rating: Option<f32>,
    /// Ids of the collections that hold this book.
    #[serde(default)]
    pub collections: Vec<String>,
    /// True for a book that came from a watched folder.
    #[serde(default)]
    pub from_folder: bool,
    /// True when a watched folder file is no longer there. The book and its
    /// reading position stay.
    #[serde(default)]
    pub missing: bool,
}

impl LibraryEntry {
    pub fn new(path: impl Into<String>, title: impl Into<String>) -> Self {
        Self {
            id: String::new(),
            path: path.into(),
            title: title.into(),
            author: None,
            cover: None,
            position: ReadingPosition::default(),
            added_at: 0,
            last_opened: 0,
            rating: None,
            collections: Vec::new(),
            from_folder: false,
            missing: false,
        }
    }
}
