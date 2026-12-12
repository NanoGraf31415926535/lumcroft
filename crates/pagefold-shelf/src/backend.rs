//! The one trait every place behind the shelf follows.
//!
//! The local file, the Neon database and the fallback all keep the same
//! document, so the rest of the crate never learns which one it talks to.

use crate::{Database, Result};

/// A guard that keeps two processes apart while one writes.
pub(crate) trait Guard {}

/// One place that keeps the shelf: the file or the database.
pub(crate) trait Backend: Send + Sync {
    /// What this place is, in words.
    fn status(&self) -> crate::StorageStatus;
    /// The whole shelf, brought up to the current schema.
    fn load(&self) -> Result<Database>;
    /// Keep the whole shelf.
    fn save(&self, database: &Database) -> Result<()>;
    /// Hold the write lock until the guard is dropped.
    fn begin(&self) -> Result<Box<dyn Guard>>;
}
