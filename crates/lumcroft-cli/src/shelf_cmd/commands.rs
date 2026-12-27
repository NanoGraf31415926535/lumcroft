//! The commands behind each `lumcroft shelf` subcommand.

use std::io::IsTerminal;
use std::path::Path;

use lumcroft_shelf::{
    Book, BookSource, Bookmark, Collection, Highlight, Note, Position, Rating, Settings, Shelf,
};
use serde::Serialize;

use crate::reader::themes;

use super::{BookDetail, BookRow, Removed, SortKey};

pub(super) fn list(
    shelf: &Shelf,
    collection: Option<&str>,
    sort: SortKey,
    json: bool,
) -> Result<(), String> {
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

pub(super) fn add(
    shelf: &Shelf,
    target: &str,
    collection: Option<&str>,
    json: bool,
) -> Result<(), String> {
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

pub(super) fn search(shelf: &Shelf, query: &str, json: bool) -> Result<(), String> {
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

pub(super) fn show(shelf: &Shelf, id: &str, json: bool) -> Result<(), String> {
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

pub(super) fn remove(shelf: &Shelf, id: &str, yes: bool, json: bool) -> Result<(), String> {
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

pub(super) fn position(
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
pub(super) fn highlight(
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

pub(super) fn note(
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

pub(super) fn settings(shelf: &Shelf, set: &[String], json: bool) -> Result<(), String> {
    let mut current = shelf.settings().map_err(io)?;
    let theme_set = set.iter().any(|pair| {
        pair.split_once('=')
            .map(|(key, _)| key == "theme")
            .unwrap_or(false)
    });
    if !set.is_empty() {
        for pair in set {
            let (key, value) = pair
                .split_once('=')
                .ok_or_else(|| format!("write {pair} as key=value"))?;
            apply_setting(&mut current, key, value)?;
        }
        current = shelf.set_settings(current).map_err(io)?;
    }
    // Show the theme the terminal reader uses, unless the theme was just set
    // to an old name such as dark and the caller wants that value back.
    let mut shown = current.clone();
    if !theme_set {
        shown.theme = themes::chosen(&shown);
    }
    if json {
        return print_json(&shown);
    }
    println!("theme       {}", shown.theme);
    println!("font        {}", shown.font);
    println!("size        {}", shown.size);
    println!("line height {}", shown.line_height);
    println!("margin      {}", shown.margin);
    println!("layout      {}", shown.layout);
    for (key, value) in &shown.extra {
        if key == "theme_updated_at" {
            continue;
        }
        println!("{key:<11} {value}");
    }
    Ok(())
}

/// A typed setting keeps its type. Anything else goes to `extra`, so a new key
/// needs no new shelf version.
pub(super) fn apply_setting(settings: &mut Settings, key: &str, value: &str) -> Result<(), String> {
    match key {
        "theme" => {
            let chosen = themes::canonical_name(value).ok_or_else(|| {
                format!(
                    "there is no theme called {value}; use one of: {}",
                    themes::theme_names().join(", ")
                )
            })?;
            settings.theme = value.to_string();
            settings
                .extra
                .insert("pagefold_web_theme".to_string(), chosen.to_string());
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|duration| duration.as_secs())
                .unwrap_or(0);
            settings
                .extra
                .insert("theme_updated_at".to_string(), stamp.to_string());
        }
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

#[allow(clippy::too_many_arguments)]
pub(super) fn bookmark(
    shelf: &Shelf,
    id: &str,
    chapter: Option<usize>,
    block: Option<usize>,
    label: Option<String>,
    list: bool,
    remove: Option<String>,
    json: bool,
) -> Result<(), String> {
    let book = shelf.book(id).map_err(io)?.ok_or_else(|| no_book(id))?;
    if let Some(bookmark_id) = remove {
        let removed = shelf.remove_bookmark(&bookmark_id).map_err(io)?;
        if !removed {
            return Err(format!("there is no bookmark with the id {bookmark_id}"));
        }
        if json {
            return print_json(&Removed {
                id: bookmark_id,
                removed,
            });
        }
        println!("removed {bookmark_id}");
        return Ok(());
    }
    if list {
        let bookmarks = shelf.bookmarks(Some(&book.id)).map_err(io)?;
        if json {
            return print_json(&bookmarks);
        }
        let table: Vec<Vec<String>> = bookmarks
            .iter()
            .map(|bookmark| {
                vec![
                    bookmark.id.clone(),
                    bookmark.chapter.to_string(),
                    bookmark.block.to_string(),
                    bookmark.label.clone(),
                ]
            })
            .collect();
        print_table(&["ID", "CHAPTER", "BLOCK", "LABEL"], &table);
        return Ok(());
    }
    let (Some(chapter), Some(block)) = (chapter, block) else {
        return Err("give --chapter and --block, or use --list".to_string());
    };
    let mut bookmark = Bookmark::new(book.id.clone(), chapter, block);
    bookmark.label = label.unwrap_or_default();
    let bookmark = shelf.add_bookmark(bookmark).map_err(io)?;
    if json {
        return print_json(&bookmark);
    }
    println!(
        "bookmark {} at chapter {}, block {}",
        bookmark.id, bookmark.chapter, bookmark.block
    );
    Ok(())
}

pub(super) fn rating(
    shelf: &Shelf,
    id: &str,
    stars: Option<f32>,
    note: Option<String>,
    clear: bool,
    json: bool,
) -> Result<(), String> {
    let book = shelf.book(id).map_err(io)?.ok_or_else(|| no_book(id))?;
    let current = shelf.rating(&book.id).map_err(io)?;
    if clear {
        let removed = shelf.remove_rating(&book.id).map_err(io)?;
        if json {
            return print_json(&serde_json::json!({"book": book.id, "removed": removed}));
        }
        println!("removed the rating of {}", book.id);
        return Ok(());
    }
    if stars.is_none() && note.is_none() {
        if json {
            return print_json(&current);
        }
        match current {
            Some(rating) => {
                println!("stars {}", rating.stars);
                if !rating.note.is_empty() {
                    println!("note  {}", rating.note);
                }
            }
            None => println!("the book has no rating"),
        }
        return Ok(());
    }
    let mut next = Rating::new(
        book.id.clone(),
        stars.unwrap_or_else(|| current.as_ref().map(|rating| rating.stars).unwrap_or(0.0)),
    );
    if !(0.0..=5.0).contains(&next.stars) {
        return Err("a rating goes from zero to five stars".to_string());
    }
    next.note = note
        .unwrap_or_else(|| current.map(|rating| rating.note).unwrap_or_default())
        .trim()
        .to_string();
    if next.stars <= 0.0 && next.note.is_empty() {
        shelf.remove_rating(&book.id).map_err(io)?;
        if json {
            return print_json(&serde_json::Value::Null);
        }
        println!("removed the rating of {}", book.id);
        return Ok(());
    }
    let saved = shelf.set_rating(next).map_err(io)?;
    if json {
        return print_json(&saved);
    }
    println!("stars {}", saved.stars);
    if !saved.note.is_empty() {
        println!("note  {}", saved.note);
    }
    Ok(())
}

pub(super) fn sessions(
    shelf: &Shelf,
    book: Option<&str>,
    totals: bool,
    json: bool,
) -> Result<(), String> {
    if totals {
        let totals = shelf.reading_totals().map_err(io)?;
        if json {
            return print_json(&totals);
        }
        println!("sessions {}", totals.sessions);
        println!("seconds  {}", totals.seconds);
        println!("pages    {}", totals.pages);
        println!("words    {}", totals.words);
        return Ok(());
    }
    if let Some(book_id) = book {
        if shelf.book(book_id).map_err(io)?.is_none() {
            return Err(no_book(book_id));
        }
    }
    let sessions = shelf.sessions(book).map_err(io)?;
    if json {
        return print_json(&sessions);
    }
    let table: Vec<Vec<String>> = sessions
        .iter()
        .map(|session| {
            vec![
                session.id.clone(),
                session.book.clone(),
                session.start.to_string(),
                session.end.to_string(),
                session.pages.to_string(),
                session.words.to_string(),
            ]
        })
        .collect();
    print_table(&["ID", "BOOK", "START", "END", "PAGES", "WORDS"], &table);
    Ok(())
}

pub(super) fn collection_member(
    shelf: &Shelf,
    name: &str,
    book_id: &str,
    add: bool,
    json: bool,
) -> Result<(), String> {
    if shelf.book(book_id).map_err(io)?.is_none() {
        return Err(no_book(book_id));
    }
    let collection_id = collection_id(shelf, name)?;
    if add {
        shelf
            .add_to_collection(book_id, &collection_id)
            .map_err(io)?;
    } else {
        shelf
            .remove_from_collection(book_id, &collection_id)
            .map_err(io)?;
    }
    if json {
        return print_json(&serde_json::json!({
            "book": book_id,
            "collection": collection_id,
            "in_collection": add,
        }));
    }
    if add {
        println!("added {book_id} to {name}");
    } else {
        println!("removed {book_id} from {name}");
    }
    Ok(())
}

pub(super) fn number(key: &str, value: &str) -> Result<f32, String> {
    value
        .parse::<f32>()
        .map_err(|_| format!("{key} needs a number, not {value}"))
}

pub(super) fn collections(shelf: &Shelf, json: bool) -> Result<(), String> {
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

pub(super) fn collection_add(shelf: &Shelf, name: &str, json: bool) -> Result<(), String> {
    let collection = shelf.add_collection(Collection::new(name)).map_err(io)?;
    if json {
        return print_json(&collection);
    }
    println!("added {} {}", collection.id, collection.name);
    Ok(())
}

pub(super) fn collection_remove(shelf: &Shelf, name: &str, json: bool) -> Result<(), String> {
    let id = collection_id(shelf, name)?;
    let removed = shelf.remove_collection(&id).map_err(io)?;
    if json {
        return print_json(&Removed { id, removed });
    }
    println!("removed {name}");
    Ok(())
}

/// A collection id from a name or an id that the user typed.
pub(super) fn collection_id(shelf: &Shelf, value: &str) -> Result<String, String> {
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
pub(super) fn book_from_target(target: &str) -> Result<Book, String> {
    if target.starts_with("http://") || target.starts_with("https://") {
        let document = lumcroft_web::load(target).map_err(|error| error.to_string())?;
        let mut book = Book::new(title_of(&document, target), "web", target);
        book.source = BookSource::SavedPage;
        book.author = document.metadata.author.clone();
        return Ok(book);
    }
    let path = Path::new(target);
    let document = lumcroft_core::parse_path(path).map_err(|error| error.to_string())?;
    let format = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("txt")
        .to_ascii_lowercase();
    let mut book = Book::new(title_of(&document, target), format, target);
    book.author = document.metadata.author.clone();
    Ok(book)
}

pub(super) fn title_of(document: &lumcroft_core::Document, target: &str) -> String {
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
pub(super) fn no_book(id: &str) -> String {
    format!("there is no book with the id {id}; run `shelf list` to see the ids")
}

/// A removal asks for `--yes` when a person is at the keyboard.
pub(super) fn confirm(yes: bool) -> Result<(), String> {
    if yes || !std::io::stdin().is_terminal() {
        return Ok(());
    }
    Err("add --yes to remove it".to_string())
}

pub(super) fn io(error: lumcroft_shelf::ShelfError) -> String {
    error.to_string()
}

pub(super) fn print_json<T: Serialize>(value: &T) -> Result<(), String> {
    let json = serde_json::to_string_pretty(value)
        .map_err(|error| format!("cannot write JSON: {error}"))?;
    println!("{json}");
    Ok(())
}

/// Print rows under a header, in plain ASCII.
pub(super) fn print_table(headers: &[&str], rows: &[Vec<String>]) {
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

pub(super) fn print_row(cells: &[(String, usize)]) {
    let line = cells
        .iter()
        .map(|(cell, width)| format!("{cell:<width$}"))
        .collect::<Vec<_>>()
        .join("  ");
    println!("{}", line.trim_end());
}
