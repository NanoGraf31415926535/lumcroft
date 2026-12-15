//! Where the reader stopped, the marks, the settings and the saved pages.

use crate::store::{new_id, now_seconds};
use crate::{Bookmark, Highlight, Note, Position, Result, SavedPage, Settings, Shelf, ShelfError};

impl Shelf {
    // Position.

    /// Every saved reading place on the shelf, in one read.
    pub fn positions(&self) -> Result<Vec<Position>> {
        Ok(self.read()?.positions)
    }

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
}
