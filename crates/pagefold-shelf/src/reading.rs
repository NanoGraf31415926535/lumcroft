//! Reading sessions: saved with the book, summed for the Reading page.

use crate::store::new_id;
use crate::{ReadingSession, ReadingTotals, Result, Shelf, ShelfError};

impl Shelf {
    /// Every session, oldest first, or the sessions of one book.
    pub fn sessions(&self, book: Option<&str>) -> Result<Vec<ReadingSession>> {
        let mut sessions = self.read()?.sessions;
        if let Some(book) = book {
            sessions.retain(|session| session.book == book);
        }
        sessions.sort_by_key(|session| (session.start, session.end));
        Ok(sessions)
    }

    /// Save one session. The book must be on the shelf.
    ///
    /// A session that ends before it starts is shortened to nothing, so a
    /// clock that moves backward cannot make a negative stretch of reading.
    pub fn add_session(&self, mut session: ReadingSession) -> Result<ReadingSession> {
        if session.end < session.start {
            session.end = session.start;
        }
        self.write(|database| {
            if !database.books.iter().any(|book| book.id == session.book) {
                return Err(ShelfError::UnknownBook {
                    id: session.book.clone(),
                });
            }
            if session.id.is_empty() {
                session.id = new_id("session");
            }
            database.sessions.push(session.clone());
            Ok(session)
        })
    }

    /// The whole reading record, added up.
    pub fn reading_totals(&self) -> Result<ReadingTotals> {
        let sessions = self.read()?.sessions;
        let mut totals = ReadingTotals {
            sessions: sessions.len(),
            ..ReadingTotals::default()
        };
        for session in &sessions {
            totals.seconds = totals.seconds.saturating_add(session.seconds());
            totals.pages = totals.pages.saturating_add(u64::from(session.pages));
            totals.words = totals.words.saturating_add(u64::from(session.words));
        }
        Ok(totals)
    }
}
