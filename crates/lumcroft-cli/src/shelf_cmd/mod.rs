//! The `shelf` and `collection` subcommands.
//!
//! This file reads arguments and prints the answer. The rules live in the
//! shelf crate, so the command line stays thin.

mod commands;
mod status;
mod sync;

use clap::{Subcommand, ValueEnum};
use lumcroft_shelf::{Book, BookSource, Bookmark, Highlight, Note, Position, Shelf};
use serde::Serialize;

use commands::*;

/// How a list of books is ordered.
#[derive(Debug, Clone, Copy, ValueEnum)]
pub enum SortKey {
    /// Newest first, by the time the book joined the shelf.
    Added,
    /// A to Z by title.
    Title,
    /// The book that was read last comes first.
    LastRead,
}

#[derive(Subcommand)]
pub enum ShelfCommand {
    /// List the books on the shelf
    List {
        /// Only books in this collection, by name or id
        #[arg(long)]
        collection: Option<String>,
        /// Order of the list
        #[arg(long, value_enum, default_value = "last-read")]
        sort: SortKey,
        /// Print one JSON array
        #[arg(long)]
        json: bool,
    },
    /// Add a file or a web page to the shelf
    Add {
        /// Path of a file, or an http address
        target: String,
        /// Put the book in this collection, by name or id
        #[arg(long)]
        collection: Option<String>,
        /// Print the new book as JSON
        #[arg(long)]
        json: bool,
    },
    /// Search titles, authors, highlights and notes
    Search {
        /// Words to look for
        #[arg(required = true)]
        words: Vec<String>,
        /// Print one JSON array
        #[arg(long)]
        json: bool,
    },
    /// Show where the shelf keeps its data, and why
    Status,
    /// Copy the local shelf into the database, one way
    Sync {
        /// Copy the local shelf into the database
        #[arg(long)]
        to_database: bool,
    },
    /// Show one book with its position and its marks
    Show {
        /// Book id
        id: String,
        /// Print one JSON object
        #[arg(long)]
        json: bool,
    },
    /// Remove one book and everything that points at it
    Remove {
        /// Book id
        id: String,
        /// Remove without asking
        #[arg(long)]
        yes: bool,
        /// Print one JSON object
        #[arg(long)]
        json: bool,
    },
    /// Read or set where the reader stopped
    Position {
        /// Book id
        id: String,
        /// Chapter number, from 0
        #[arg(long)]
        chapter: Option<usize>,
        /// Block number in the chapter, from 0
        #[arg(long)]
        block: Option<usize>,
        /// How far the reader got, from 0 to 100
        #[arg(long)]
        percent: Option<f32>,
        /// Print one JSON object
        #[arg(long)]
        json: bool,
    },
    /// Add, list or remove a highlight
    Highlight {
        /// Book id
        id: String,
        /// Chapter number, from 0
        #[arg(long)]
        chapter: Option<usize>,
        /// Block number in the chapter, from 0
        #[arg(long)]
        block: Option<usize>,
        /// The marked text
        #[arg(long)]
        text: Option<String>,
        /// Colour name, such as yellow or green
        #[arg(long, default_value = "yellow")]
        colour: String,
        /// List the highlights of the book
        #[arg(long)]
        list: bool,
        /// Remove the highlight with this id
        #[arg(long, value_name = "HIGHLIGHT")]
        remove: Option<String>,
        /// Print one JSON value
        #[arg(long)]
        json: bool,
    },
    /// Add or list a note
    Note {
        /// Book id
        id: String,
        /// Chapter number, from 0
        #[arg(long)]
        chapter: Option<usize>,
        /// Block number in the chapter, from 0
        #[arg(long)]
        block: Option<usize>,
        /// The note
        #[arg(long)]
        text: Option<String>,
        /// List the notes of the book
        #[arg(long)]
        list: bool,
        /// Print one JSON value
        #[arg(long)]
        json: bool,
    },
    /// Add, list or remove a bookmark
    Bookmark {
        /// Book id
        id: String,
        /// Chapter number, from 0
        #[arg(long)]
        chapter: Option<usize>,
        /// Block number in the chapter, from 0
        #[arg(long)]
        block: Option<usize>,
        /// A short label for the bookmark
        #[arg(long)]
        label: Option<String>,
        /// List the bookmarks of the book
        #[arg(long)]
        list: bool,
        /// Remove the bookmark with this id
        #[arg(long, value_name = "BOOKMARK")]
        remove: Option<String>,
        /// Print one JSON value
        #[arg(long)]
        json: bool,
    },
    /// Read or set the star rating and private note of a book
    Rating {
        /// Book id
        id: String,
        /// Stars from 0 to 5, in half steps
        #[arg(long)]
        stars: Option<f32>,
        /// A short private note
        #[arg(long)]
        note: Option<String>,
        /// Remove the rating and its note
        #[arg(long)]
        clear: bool,
        /// Print one JSON value
        #[arg(long)]
        json: bool,
    },
    /// List the reading sessions and the reading totals
    Sessions {
        /// Only sessions of this book id
        #[arg(long)]
        book: Option<String>,
        /// Print the totals instead of every session
        #[arg(long)]
        totals: bool,
        /// Print one JSON value
        #[arg(long)]
        json: bool,
    },
    /// Read or change the reader settings
    Settings {
        /// Change one value, such as theme=dark. Repeat for more
        #[arg(long, value_name = "KEY=VALUE")]
        set: Vec<String>,
        /// Print one JSON object
        #[arg(long)]
        json: bool,
    },
    /// List the collections
    Collections {
        /// Print one JSON array
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
pub enum CollectionCommand {
    /// Make a new collection
    Add {
        /// Name of the collection
        name: String,
        /// Print the new collection as JSON
        #[arg(long)]
        json: bool,
    },
    /// Put a book that is already on the shelf into a collection
    AddBook {
        /// Name or id of the collection
        name: String,
        /// Book id
        id: String,
        /// Print one JSON object
        #[arg(long)]
        json: bool,
    },
    /// Take a book out of a collection. The book stays on the shelf
    RemoveBook {
        /// Name or id of the collection
        name: String,
        /// Book id
        id: String,
        /// Print one JSON object
        #[arg(long)]
        json: bool,
    },
    /// Remove a collection by name. The books stay
    Remove {
        /// Name of the collection
        name: String,
        /// Print one JSON object
        #[arg(long)]
        json: bool,
    },
}

/// A book as the commands print it: the book and how far it was read.
#[derive(Serialize)]
struct BookRow {
    id: String,
    title: String,
    author: Option<String>,
    format: String,
    location: String,
    source: BookSource,
    added_at: u64,
    last_read: Option<u64>,
    cover_path: Option<String>,
    collections: Vec<String>,
    percent: f32,
}

impl BookRow {
    fn new(book: Book, position: Option<Position>) -> Self {
        let percent = position.map(|position| position.percent).unwrap_or(0.0);
        Self {
            id: book.id,
            title: book.title,
            author: book.author,
            format: book.format,
            location: book.location,
            source: book.source,
            added_at: book.added_at,
            last_read: book.last_read,
            cover_path: book.cover_path,
            collections: book.collections,
            percent,
        }
    }
}

/// One book with everything that belongs to it.
#[derive(Serialize)]
struct BookDetail {
    book: Book,
    position: Option<Position>,
    highlights: Vec<Highlight>,
    notes: Vec<Note>,
    bookmarks: Vec<Bookmark>,
    percent: f32,
}

#[derive(Serialize)]
struct Removed {
    id: String,
    removed: bool,
}

/// Run one `shelf` command.
pub fn run(command: ShelfCommand, shelf: &Shelf) -> Result<(), String> {
    match command {
        ShelfCommand::Status => status::run(shelf),
        ShelfCommand::Sync { to_database } => sync::run(shelf, to_database),
        ShelfCommand::List {
            collection,
            sort,
            json,
        } => list(shelf, collection.as_deref(), sort, json),
        ShelfCommand::Add {
            target,
            collection,
            json,
        } => add(shelf, &target, collection.as_deref(), json),
        ShelfCommand::Search { words, json } => search(shelf, &words.join(" "), json),
        ShelfCommand::Show { id, json } => show(shelf, &id, json),
        ShelfCommand::Remove { id, yes, json } => remove(shelf, &id, yes, json),
        ShelfCommand::Position {
            id,
            chapter,
            block,
            percent,
            json,
        } => position(shelf, &id, chapter, block, percent, json),
        ShelfCommand::Highlight {
            id,
            chapter,
            block,
            text,
            colour,
            list,
            remove,
            json,
        } => highlight(
            shelf, &id, chapter, block, text, &colour, list, remove, json,
        ),
        ShelfCommand::Note {
            id,
            chapter,
            block,
            text,
            list,
            json,
        } => note(shelf, &id, chapter, block, text, list, json),
        ShelfCommand::Bookmark {
            id,
            chapter,
            block,
            label,
            list,
            remove,
            json,
        } => bookmark(shelf, &id, chapter, block, label, list, remove, json),
        ShelfCommand::Rating {
            id,
            stars,
            note,
            clear,
            json,
        } => rating(shelf, &id, stars, note, clear, json),
        ShelfCommand::Sessions { book, totals, json } => {
            sessions(shelf, book.as_deref(), totals, json)
        }
        ShelfCommand::Settings { set, json } => settings(shelf, &set, json),
        ShelfCommand::Collections { json } => collections(shelf, json),
    }
}

/// Run one `collection` command.
pub fn run_collection(command: CollectionCommand, shelf: &Shelf) -> Result<(), String> {
    match command {
        CollectionCommand::Add { name, json } => collection_add(shelf, &name, json),
        CollectionCommand::AddBook { name, id, json } => {
            collection_member(shelf, &name, &id, true, json)
        }
        CollectionCommand::RemoveBook { name, id, json } => {
            collection_member(shelf, &name, &id, false, json)
        }
        CollectionCommand::Remove { name, json } => collection_remove(shelf, &name, json),
    }
}
