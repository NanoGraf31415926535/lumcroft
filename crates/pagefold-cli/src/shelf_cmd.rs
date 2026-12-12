//! The `shelf` and `collection` subcommands.
//!
//! This file reads arguments and prints the answer. The rules live in the
//! shelf crate, so the command line stays thin.

use std::io::IsTerminal;
use std::path::Path;

use clap::{Subcommand, ValueEnum};
use pagefold_shelf::{
    Book, BookSource, Bookmark, Collection, Highlight, Note, Position, Settings, Shelf,
};
use serde::Serialize;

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
        ShelfCommand::Settings { set, json } => settings(shelf, &set, json),
        ShelfCommand::Collections { json } => collections(shelf, json),
    }
}

/// Run one `collection` command.
pub fn run_collection(command: CollectionCommand, shelf: &Shelf) -> Result<(), String> {
    match command {
        CollectionCommand::Add { name, json } => collection_add(shelf, &name, json),
        CollectionCommand::Remove { name, json } => collection_remove(shelf, &name, json),
    }
}

fn list(shelf: &Shelf, collection: Option<&str>, sort: SortKey, json: bool) -> Result<(), String> {
    let wanted = match collection {
        Some(value) => Some(collection_id(shelf, value)?),
        None => None,
    };
    let mut books = shelf.books().map_err(io)?;
    if let Some(wanted) = &wanted {
        books.retain(|book| book.collections.contains(wanted));
    }
    match sort {
        SortKey::Title => books.sort_by_key(|book| book.title.to_lowercase()),
        SortKey::Added => books.sort_by_key(|book| std::cmp::Reverse(book.added_at)),
        SortKey::LastRead => {
            books.sort_by_key(|book| std::cmp::Reverse(book.last_read.unwrap_or(book.added_at)))
        }
    }

    let mut rows: Vec<BookRow> = Vec::new();
    for book in books {
        let position = shelf.position(&book.id).map_err(io)?;
        rows.push(BookRow::new(book, position));
    }
    if json {
        return print_json(&rows);
    }
    let table: Vec<Vec<String>> = rows
        .iter()
        .map(|row| {
            vec![
                row.id.clone(),
                row.title.clone(),
                row.author.clone().unwrap_or_default(),
                row.format.clone(),
                format!("{:.0}%", row.percent),
            ]
        })
        .collect();
    print_table(&["ID", "TITLE", "AUTHOR", "FORMAT", "READ"], &table);
    Ok(())
}

fn add(shelf: &Shelf, target: &str, collection: Option<&str>, json: bool) -> Result<(), String> {
    let mut book = book_from_target(target)?;
    if let Some(value) = collection {
        let id = collection_id(shelf, value)?;
        book.collections.push(id);
    }
    let book = shelf.add_book(book).map_err(io)?;
    if json {
        return print_json(&book);
    }
    println!("added {} {}", book.id, book.title);
    Ok(())
}

fn search(shelf: &Shelf, query: &str, json: bool) -> Result<(), String> {
    let books = shelf.search_all(query).map_err(io)?;
    let mut rows: Vec<BookRow> = Vec::new();
    for book in books {
        let position = shelf.position(&book.id).map_err(io)?;
        rows.push(BookRow::new(book, position));
    }
    if json {
        return print_json(&rows);
    }
    let table: Vec<Vec<String>> = rows
        .iter()
        .map(|row| {
            vec![
                row.id.clone(),
                row.title.clone(),
                row.author.clone().unwrap_or_default(),
                row.format.clone(),
            ]
        })
        .collect();
    print_table(&["ID", "TITLE", "AUTHOR", "FORMAT"], &table);
    Ok(())
}

fn show(shelf: &Shelf, id: &str, json: bool) -> Result<(), String> {
    let book = shelf.book(id).map_err(io)?.ok_or_else(|| no_book(id))?;
    let position = shelf.position(&book.id).map_err(io)?;
    let detail = BookDetail {
        percent: position
            .as_ref()
            .map(|position| position.percent)
            .unwrap_or(0.0),
        book: book.clone(),
        position,
        highlights: shelf.highlights(Some(&book.id)).map_err(io)?,
        notes: shelf.notes(Some(&book.id)).map_err(io)?,
        bookmarks: shelf.bookmarks(Some(&book.id)).map_err(io)?,
    };
    if json {
        return print_json(&detail);
    }
    println!("id        {}", detail.book.id);
    println!("title     {}", detail.book.title);
    if let Some(author) = &detail.book.author {
        println!("author    {author}");
    }
    println!("format    {}", detail.book.format);
    println!("location  {}", detail.book.location);
    match &detail.position {
        Some(position) => println!(
            "position  chapter {}, block {}, {:.0}%",
            position.chapter, position.block, position.percent
        ),
        None => println!("position  not set"),
    }
    println!(
        "marks     {} highlights, {} notes, {} bookmarks",
        detail.highlights.len(),
        detail.notes.len(),
        detail.bookmarks.len()
    );
    Ok(())
}

fn remove(shelf: &Shelf, id: &str, yes: bool, json: bool) -> Result<(), String> {
    if shelf.book(id).map_err(io)?.is_none() {
        return Err(no_book(id));
    }
    confirm(yes)?;
    let removed = shelf.remove_book(id).map_err(io)?;
    if json {
        return print_json(&Removed {
            id: id.to_string(),
            removed,
        });
    }
    println!("removed {id}");
    Ok(())
}

fn position(
    shelf: &Shelf,
    id: &str,
    chapter: Option<usize>,
    block: Option<usize>,
    percent: Option<f32>,
    json: bool,
) -> Result<(), String> {
    let book = shelf.book(id).map_err(io)?.ok_or_else(|| no_book(id))?;
    if chapter.is_none() && block.is_none() && percent.is_none() {
        let stored = shelf.position(&book.id).map_err(io)?;
        if json {
            return print_json(&stored);
        }
        match stored {
            Some(position) => println!(
                "chapter {}, block {}, {:.0}%",
                position.chapter, position.block, position.percent
            ),
            None => println!("the position is not set"),
        }
        return Ok(());
    }

    let current = shelf.position(&book.id).map_err(io)?;
    let mut next = current.unwrap_or_else(|| Position::new(book.id.clone(), 0, 0));
    next.book = book.id.clone();
    if let Some(chapter) = chapter {
        next.chapter = chapter;
    }
    if let Some(block) = block {
        next.block = block;
    }
    if let Some(percent) = percent {
        next.percent = percent;
    }
    let saved = shelf.set_position(next).map_err(io)?;
    if json {
        return print_json(&saved);
    }
    println!(
        "chapter {}, block {}, {:.0}%",
        saved.chapter, saved.block, saved.percent
    );
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn highlight(
    shelf: &Shelf,
    id: &str,
    chapter: Option<usize>,
    block: Option<usize>,
    text: Option<String>,
    colour: &str,
    list: bool,
    remove: Option<String>,
    json: bool,
) -> Result<(), String> {
    let book = shelf.book(id).map_err(io)?.ok_or_else(|| no_book(id))?;
    if let Some(highlight_id) = remove {
        let removed = shelf.remove_highlight(&highlight_id).map_err(io)?;
        if !removed {
            return Err(format!("there is no highlight with the id {highlight_id}"));
        }
        if json {
            return print_json(&Removed {
                id: highlight_id,
                removed,
            });
        }
        println!("removed {highlight_id}");
        return Ok(());
    }
    if list {
        let highlights = shelf.highlights(Some(&book.id)).map_err(io)?;
        if json {
            return print_json(&highlights);
        }
        let table: Vec<Vec<String>> = highlights
            .iter()
            .map(|highlight| {
                vec![
                    highlight.id.clone(),
                    highlight.chapter.to_string(),
                    highlight.block.to_string(),
                    highlight.colour.clone(),
                    highlight.text.clone(),
                ]
            })
            .collect();
        print_table(&["ID", "CHAPTER", "BLOCK", "COLOUR", "TEXT"], &table);
        return Ok(());
    }

    let (Some(chapter), Some(block), Some(text)) = (chapter, block, text) else {
        return Err("give --chapter, --block and --text, or use --list".to_string());
    };
    let mut highlight = Highlight::new(book.id.clone(), chapter, block, text);
    highlight.colour = colour.to_string();
    let highlight = shelf.add_highlight(highlight).map_err(io)?;
    if json {
        return print_json(&highlight);
    }
    println!(
        "highlight {} at chapter {}, block {}",
        highlight.id, highlight.chapter, highlight.block
    );
    Ok(())
}

fn note(
    shelf: &Shelf,
    id: &str,
    chapter: Option<usize>,
    block: Option<usize>,
    text: Option<String>,
    list: bool,
    json: bool,
) -> Result<(), String> {
    let book = shelf.book(id).map_err(io)?.ok_or_else(|| no_book(id))?;
    if list {
        let notes = shelf.notes(Some(&book.id)).map_err(io)?;
        if json {
            return print_json(&notes);
        }
        let table: Vec<Vec<String>> = notes
            .iter()
            .map(|note| {
                vec![
                    note.id.clone(),
                    note.chapter.to_string(),
                    note.block.to_string(),
                    note.text.clone(),
                ]
            })
            .collect();
        print_table(&["ID", "CHAPTER", "BLOCK", "TEXT"], &table);
        return Ok(());
    }

    let (Some(chapter), Some(block), Some(text)) = (chapter, block, text) else {
        return Err("give --chapter, --block and --text, or use --list".to_string());
    };
    let note = shelf
        .add_note(Note::new(book.id.clone(), chapter, block, text))
        .map_err(io)?;
    if json {
        return print_json(&note);
    }
    println!(
        "note {} at chapter {}, block {}",
        note.id, note.chapter, note.block
    );
    Ok(())
}

fn settings(shelf: &Shelf, set: &[String], json: bool) -> Result<(), String> {
    let mut current = shelf.settings().map_err(io)?;
    if !set.is_empty() {
        for pair in set {
            let (key, value) = pair
                .split_once('=')
                .ok_or_else(|| format!("write {pair} as key=value"))?;
            apply_setting(&mut current, key, value)?;
        }
        current = shelf.set_settings(current).map_err(io)?;
    }
    if json {
        return print_json(&current);
    }
    println!("theme       {}", current.theme);
    println!("font        {}", current.font);
    println!("size        {}", current.size);
    println!("line height {}", current.line_height);
    println!("margin      {}", current.margin);
    println!("layout      {}", current.layout);
    for (key, value) in &current.extra {
        println!("{key:<11} {value}");
    }
    Ok(())
}

/// A typed setting keeps its type. Anything else goes to `extra`, so a new key
/// needs no new shelf version.
fn apply_setting(settings: &mut Settings, key: &str, value: &str) -> Result<(), String> {
    match key {
        "theme" => settings.theme = value.to_string(),
        "font" => settings.font = value.to_string(),
        "size" => settings.size = number(key, value)?,
        "line-height" | "line_height" => settings.line_height = number(key, value)?,
        "margin" => settings.margin = number(key, value)?,
        "layout" => settings.layout = value.to_string(),
        other => {
            settings.extra.insert(other.to_string(), value.to_string());
        }
    }
    Ok(())
}

fn number(key: &str, value: &str) -> Result<f32, String> {
    value
        .parse::<f32>()
        .map_err(|_| format!("{key} needs a number, not {value}"))
}

fn collections(shelf: &Shelf, json: bool) -> Result<(), String> {
    let collections = shelf.collections().map_err(io)?;
    if json {
        return print_json(&collections);
    }
    let table: Vec<Vec<String>> = collections
        .iter()
        .map(|collection| {
            vec![
                collection.id.clone(),
                collection.name.clone(),
                collection.order.to_string(),
            ]
        })
        .collect();
    print_table(&["ID", "NAME", "ORDER"], &table);
    Ok(())
}

fn collection_add(shelf: &Shelf, name: &str, json: bool) -> Result<(), String> {
    let collection = shelf.add_collection(Collection::new(name)).map_err(io)?;
    if json {
        return print_json(&collection);
    }
    println!("added {} {}", collection.id, collection.name);
    Ok(())
}

fn collection_remove(shelf: &Shelf, name: &str, json: bool) -> Result<(), String> {
    let id = collection_id(shelf, name)?;
    let removed = shelf.remove_collection(&id).map_err(io)?;
    if json {
        return print_json(&Removed { id, removed });
    }
    println!("removed {name}");
    Ok(())
}

/// A collection id from a name or an id that the user typed.
fn collection_id(shelf: &Shelf, value: &str) -> Result<String, String> {
    let collections = shelf.collections().map_err(io)?;
    collections
        .iter()
        .find(|collection| collection.id == value)
        .or_else(|| {
            collections
                .iter()
                .find(|collection| collection.name.eq_ignore_ascii_case(value))
        })
        .map(|collection| collection.id.clone())
        .ok_or_else(|| format!("there is no collection called {value}"))
}

/// The book that a path or an address describes.
fn book_from_target(target: &str) -> Result<Book, String> {
    if target.starts_with("http://") || target.starts_with("https://") {
        let document = pagefold_web::load(target).map_err(|error| error.to_string())?;
        let mut book = Book::new(title_of(&document, target), "web", target);
        book.source = BookSource::SavedPage;
        book.author = document.metadata.author.clone();
        return Ok(book);
    }
    let path = Path::new(target);
    let document = pagefold_core::parse_path(path).map_err(|error| error.to_string())?;
    let format = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("txt")
        .to_ascii_lowercase();
    let mut book = Book::new(title_of(&document, target), format, target);
    book.author = document.metadata.author.clone();
    Ok(book)
}

fn title_of(document: &pagefold_core::Document, target: &str) -> String {
    if let Some(title) = document
        .metadata
        .title
        .as_deref()
        .map(str::trim)
        .filter(|title| !title.is_empty())
    {
        return title.to_string();
    }
    Path::new(target)
        .file_stem()
        .and_then(|value| value.to_str())
        .map(str::to_string)
        .unwrap_or_else(|| target.to_string())
}

/// A book was asked for by an id that is not on the shelf.
fn no_book(id: &str) -> String {
    format!("there is no book with the id {id}; run `shelf list` to see the ids")
}

/// A removal asks for `--yes` when a person is at the keyboard.
fn confirm(yes: bool) -> Result<(), String> {
    if yes || !std::io::stdin().is_terminal() {
        return Ok(());
    }
    Err("add --yes to remove it".to_string())
}

fn io(error: pagefold_shelf::ShelfError) -> String {
    error.to_string()
}

fn print_json<T: Serialize>(value: &T) -> Result<(), String> {
    let json = serde_json::to_string_pretty(value)
        .map_err(|error| format!("cannot write JSON: {error}"))?;
    println!("{json}");
    Ok(())
}

/// Print rows under a header, in plain ASCII.
fn print_table(headers: &[&str], rows: &[Vec<String>]) {
    let mut widths: Vec<usize> = headers.iter().map(|header| header.len()).collect();
    for row in rows {
        for (index, cell) in row.iter().enumerate() {
            if let Some(width) = widths.get_mut(index) {
                *width = (*width).max(cell.len());
            }
        }
    }
    print_row(
        &headers
            .iter()
            .enumerate()
            .map(|(index, header)| (header.to_string(), widths[index]))
            .collect::<Vec<_>>(),
    );
    for row in rows {
        let cells: Vec<(String, usize)> = row
            .iter()
            .enumerate()
            .map(|(index, cell)| (cell.clone(), widths.get(index).copied().unwrap_or(0)))
            .collect();
        print_row(&cells);
    }
}

fn print_row(cells: &[(String, usize)]) {
    let line = cells
        .iter()
        .map(|(cell, width)| format!("{cell:<width$}"))
        .collect::<Vec<_>>()
        .join("  ");
    println!("{}", line.trim_end());
}
