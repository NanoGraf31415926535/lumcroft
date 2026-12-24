//! Star ratings and the short private note that goes with them.

use crate::store::now_seconds;
use crate::{Rating, Result, Shelf, ShelfError};

impl Shelf {
    /// Every rating on the shelf.
    pub fn ratings(&self) -> Result<Vec<Rating>> {
        let mut ratings = self.read()?.ratings;
        ratings.sort_by(|left, right| {
            right
                .stars
                .partial_cmp(&left.stars)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        Ok(ratings)
    }

    /// The rating of one book, when it has one.
    pub fn rating(&self, book: &str) -> Result<Option<Rating>> {
        Ok(self
            .read()?
            .ratings
            .into_iter()
            .find(|rating| rating.book == book))
    }

    /// Keep a rating for one book. A second call replaces the first.
    ///
    /// The stars snap to half a step between zero and five, and the note is
    /// cut to a short line so the shelf stays small.
    pub fn set_rating(&self, mut rating: Rating) -> Result<Rating> {
        self.write(|database| {
            if !database.books.iter().any(|book| book.id == rating.book) {
                return Err(ShelfError::UnknownBook {
                    id: rating.book.clone(),
                });
            }
            rating.stars = (rating.stars.clamp(0.0, 5.0) * 2.0).round() / 2.0;
            rating.note = rating.note.trim().chars().take(500).collect();
            rating.updated_at = now_seconds();
            match database
                .ratings
                .iter_mut()
                .find(|known| known.book == rating.book)
            {
                Some(known) => *known = rating.clone(),
                None => database.ratings.push(rating.clone()),
            }
            Ok(rating)
        })
    }

    /// Take the rating and the note of one book away.
    pub fn remove_rating(&self, book: &str) -> Result<bool> {
        self.write(|database| {
            let before = database.ratings.len();
            database.ratings.retain(|rating| rating.book != book);
            Ok(database.ratings.len() != before)
        })
    }
}
