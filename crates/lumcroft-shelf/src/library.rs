//! The books and the collections of the shelf.

use crate::store::{new_id, now_seconds};
use crate::{Book, Collection, Result, Shelf, ShelfError};

impl Shelf {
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

    /// Add or replace several books in one write.
    ///
    /// A new book gets an id and the current time, the way `add_book` gives
    /// them. The scan of a folder uses this so a large folder is not one shelf
    /// write per file.
    pub fn save_books(&self, books: &mut [Book]) -> Result<()> {
        self.write(|database| {
            for book in books.iter_mut() {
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
            }
            Ok(())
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

    /// Remove several books and everything that points at them in one write.
    pub fn remove_books(&self, ids: &[String]) -> Result<usize> {
        if ids.is_empty() {
            return Ok(0);
        }
        let wanted: std::collections::BTreeSet<&str> = ids.iter().map(String::as_str).collect();
        self.write(|database| {
            let before = database.books.len();
            database
                .books
                .retain(|book| !wanted.contains(book.id.as_str()));
            let removed = before - database.books.len();
            if removed == 0 {
                return Ok(0);
            }
            database
                .positions
                .retain(|position| !wanted.contains(position.book.as_str()));
            database
                .highlights
                .retain(|highlight| !wanted.contains(highlight.book.as_str()));
            database
                .notes
                .retain(|note| !wanted.contains(note.book.as_str()));
            database
                .bookmarks
                .retain(|bookmark| !wanted.contains(bookmark.book.as_str()));
            database
                .ratings
                .retain(|rating| !wanted.contains(rating.book.as_str()));
            database
                .sessions
                .retain(|session| !wanted.contains(session.book.as_str()));
            database
                .chosen_copies
                .retain(|copy| !wanted.contains(copy.book.as_str()));
            Ok(removed)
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
            database.ratings.retain(|rating| rating.book != id);
            database.sessions.retain(|session| session.book != id);
            database.chosen_copies.retain(|copy| copy.book != id);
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
}
