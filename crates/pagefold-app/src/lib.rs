//! The bridge between the desktop app and the shared shelf.
//!
//! The window still talks in the words it always used: a book is a `path`, a
//! position has a `page`, and settings keep every field of the type panel. This
//! crate maps those words onto the shelf, which the terminal reads too. The
//! app keeps no file of its own.
//!
//! Two things move into the shelf folder on the first run: the cover images of
//! the library, kept as files next to the shelf so the shelf stays small, and
//! the saved web pages, kept as blocks instead of a JSON copy of the whole
//! document. The old `pagefold-store` files and the old `web-cache` folder are
//! read once each, and a key in the shelf settings says when that is done.

mod details;
mod folders;
pub mod manual;

use std::path::{Path, PathBuf};

use base64::Engine;
pub use details::{file_notes, notes_from_opf, FileNotes};
pub use folders::{
    add_watched_folder, browse_folder, folder_places, folder_state, folders_unsupported_state,
    refresh_folders, remove_watched_folder, FolderBrowse, FolderPlace, FolderScanResult,
    FolderSkip, FolderState, WatchedFolderView, FOLDER_MAX_DEPTH, FOLDER_UNSUPPORTED_MESSAGE,
};
use pagefold_core::{Block, Chapter, Document, Metadata, Source};
pub use pagefold_shelf::{
    Book, BookSource, Bookmark, Collection, Highlight, Note, Position, Rating, ReadingSession,
    SavedPage, Shelf, ShelfError, StoreSource,
};
pub use pagefold_store::{
    Alignment, Cover, FontFamily, LibraryEntry, ReadingPosition, Settings, Theme, Turn,
};
use serde::Serialize;

/// Environment variable that points at another shelf file, for a test.
pub const SHELF_ENV: &str = "PAGEFOLD_SHELF";

/// Folder the old app kept its fetched pages in.
const CACHE_DIR: &str = "web-cache";

/// Shelf settings key that holds the whole type panel as JSON.
const APP_SETTINGS_KEY: &str = "app_settings";

/// Shelf settings key that says the old store file was imported.
const STORE_IMPORT_KEY: &str = "imported_store";

/// Shelf settings key that says the old page folder was imported.
const PAGE_IMPORT_KEY: &str = "imported_web_cache";

/// Shelf settings key that says the missing authors were read from the files.
const AUTHOR_FILL_KEY: &str = "filled_authors";

/// One pixel of page margin is this much of the shelf margin.
const MARGIN_SCALE: f32 = 40.0;

/// The shelf the app uses: the one in the data folder, or one from the
/// environment when a test or a script points somewhere else.
pub fn open_shelf() -> Result<Shelf, String> {
    match std::env::var_os(SHELF_ENV) {
        Some(path) if !path.is_empty() => shelf_at(PathBuf::from(path)),
        _ => Shelf::open_default().map_err(message),
    }
}

/// Open the shelf at one path.
pub fn shelf_at(path: impl Into<std::path::PathBuf>) -> Result<Shelf, String> {
    Shelf::open(path).map_err(message)
}

/// Run the two one time imports, then answer how many books and pages came in.
///
/// A shelf that was already imported is left alone, and so is a folder that
/// never held an old store or an old page cache.
pub fn prepare(shelf: &Shelf, folder: &Path) -> Result<(usize, usize), String> {
    let books = import_store(shelf, folder)?;
    let pages = import_web_cache(shelf, folder)?;
    fill_authors(shelf)?;
    Ok((books, pages))
}

/// Books in the library, the book opened last first.
pub fn library(shelf: &Shelf) -> Result<Vec<LibraryEntry>, String> {
    let books = shelf.books().map_err(message)?;
    let marks = folders::folder_marks(shelf);
    let ratings: std::collections::BTreeMap<String, f32> = shelf
        .ratings()
        .map_err(message)?
        .into_iter()
        .map(|rating| (rating.book, rating.stars))
        .collect();
    let positions: std::collections::BTreeMap<String, Position> = shelf
        .positions()
        .map_err(message)?
        .into_iter()
        .map(|position| (position.book.clone(), position))
        .collect();
    let mut entries = Vec::with_capacity(books.len());
    for book in &books {
        let position = positions
            .get(&book.id)
            .map(|place| ReadingPosition::new(place.chapter, place.block, place.percent / 100.0))
            .unwrap_or_default();
        entries.push(entry_with(
            shelf,
            book,
            &marks,
            ratings.get(&book.id).copied(),
            position,
        ));
    }
    entries.sort_by_key(|entry: &LibraryEntry| std::cmp::Reverse(entry.last_opened));
    Ok(entries)
}

/// One reading session in the words of the window: the place it belongs to,
/// the name of the book, and the stretch of reading.
#[derive(Debug, Clone, Serialize)]
pub struct ReadingSessionView {
    pub id: String,
    pub path: String,
    pub title: String,
    pub start: u64,
    pub end: u64,
    pub pages: u32,
    pub words: u32,
}

/// Every reading session on the shelf, oldest first.
///
/// A session whose book is gone is left out. The shelf removes a book and its
/// sessions together, so that only happens after an older write.
pub fn reading_sessions(shelf: &Shelf) -> Result<Vec<ReadingSessionView>, String> {
    let books = shelf.books().map_err(message)?;
    let mut sessions = shelf.sessions(None).map_err(message)?;
    sessions.sort_by_key(|session| (session.start, session.end));
    let mut found = Vec::with_capacity(sessions.len());
    for session in sessions {
        let Some(book) = books.iter().find(|book| book.id == session.book) else {
            continue;
        };
        found.push(ReadingSessionView {
            id: session.id,
            path: book.location.clone(),
            title: book.title.clone(),
            start: session.start,
            end: session.end,
            pages: session.pages,
            words: session.words,
        });
    }
    Ok(found)
}

/// Keep one stretch of reading, for the book at `location`.
pub fn save_reading_session(
    shelf: &Shelf,
    location: &str,
    start: u64,
    end: u64,
    pages: u32,
    words: u32,
) -> Result<ReadingSessionView, String> {
    let book = book_at(shelf, location)?;
    let mut session = ReadingSession::new(book.id.clone(), start, end);
    session.pages = pages;
    session.words = words;
    let session = shelf.add_session(session).map_err(message)?;
    Ok(ReadingSessionView {
        id: session.id,
        path: book.location,
        title: book.title,
        start: session.start,
        end: session.end,
        pages: session.pages,
        words: session.words,
    })
}

/// Add a file that was just opened, or refresh the book that is already there.
pub fn open_file(shelf: &Shelf, path: &Path, document: &Document) -> Result<LibraryEntry, String> {
    let location = path.to_string_lossy().to_string();
    let title = title_of(document, Some(path), &location);
    let author = author_of(document);
    let book = record(shelf, &location, title, format_of(&location), author)?;
    let book = keep_cover(shelf, &book, document)?;
    Ok(entry_of(shelf, &book))
}

/// Add a file that came from the store, with the place and licence it came
/// with, so the details screen can say where the book is from.
pub fn open_file_from_store(
    shelf: &Shelf,
    path: &Path,
    document: &Document,
    from_store: StoreSource,
) -> Result<LibraryEntry, String> {
    open_file(shelf, path, document)?;
    let location = path.to_string_lossy().to_string();
    let mut book = book_at(shelf, &location)?;
    book.source = BookSource::Store;
    book.from_store = Some(from_store);
    shelf.update_book(&book).map_err(message)?;
    Ok(entry_of(shelf, &book))
}

/// What the details screen shows about one book, in one answer.
///
/// The screen is opened before the book, so this reads the file and the shelf
/// once. A file that cannot be read still gives the shelf facts, and the rows
/// that need the file stay hidden.
#[derive(Debug, Clone, Serialize)]
pub struct BookDetails {
    pub path: String,
    pub title: String,
    pub author: Option<String>,
    pub cover: Option<Cover>,
    pub language: Option<String>,
    pub description: Option<String>,
    pub format: String,
    /// Names of the chapters in reading order. A chapter with no name is
    /// numbered, so the list is never full of holes.
    pub chapters: Vec<String>,
    /// Words in the whole book, from its blocks.
    pub words: usize,
    /// Words in each chapter, in reading order.
    pub chapter_words: Vec<usize>,
    /// The chapter the reader stopped in, when the book was opened.
    pub chapter: Option<String>,
    pub position: ReadingPosition,
    pub added_at: u64,
    pub last_read: Option<u64>,
    pub stars: f32,
    pub note: String,
    pub source_name: Option<String>,
    pub source_url: Option<String>,
    pub licence: Option<String>,
    pub licence_url: Option<String>,
}

/// The facts of one book for the details screen.
pub fn book_details(shelf: &Shelf, location: &str) -> Result<BookDetails, String> {
    let book = book_at(shelf, location)?;
    let notes = if is_web(location) {
        FileNotes::default()
    } else {
        file_notes(Path::new(location))
    };
    let document = if is_web(location) {
        book_document(shelf, location)?
    } else {
        pagefold_core::parse_path(Path::new(location)).ok()
    };
    let position = position_of(shelf, &book);
    let chapters: Vec<String> = document
        .as_ref()
        .map(|document| {
            document
                .chapters
                .iter()
                .enumerate()
                .map(|(index, chapter)| chapter_name(chapter, index))
                .collect()
        })
        .unwrap_or_default();
    let chapter = chapters.get(position.chapter).cloned();
    let chapter_words: Vec<usize> = document
        .as_ref()
        .map(|document| {
            document
                .chapters
                .iter()
                .map(|chapter| chapter_blocks_words(&chapter.blocks))
                .collect()
        })
        .unwrap_or_default();
    let words = chapter_words.iter().sum();
    let metadata = document.as_ref().map(|document| &document.metadata);
    let language = metadata
        .and_then(|metadata| metadata.language.clone())
        .map(|language| language.trim().to_string())
        .filter(|language| !language.is_empty());
    let rating = shelf.rating(&book.id).map_err(message)?;
    let (source_name, source_url, licence, licence_url) = match &book.from_store {
        Some(from) => (
            Some(from.name.clone()).filter(|name| !name.trim().is_empty()),
            Some(from.url.clone()).filter(|url| !url.trim().is_empty()),
            Some(from.licence.clone()).filter(|licence| !licence.trim().is_empty()),
            Some(from.licence_url.clone()).filter(|url| !url.trim().is_empty()),
        ),
        None if is_web(location) => (
            Some("Saved page".to_string()),
            Some(location.to_string()),
            None,
            None,
        ),
        None => (
            Some("Local file".to_string()),
            None,
            notes
                .rights
                .clone()
                .filter(|rights| !rights.trim().is_empty()),
            None,
        ),
    };
    Ok(BookDetails {
        path: book.location.clone(),
        title: book.title.clone(),
        author: book.author.clone(),
        cover: cover_of(shelf, &book),
        language,
        description: notes.description.filter(|line| !line.trim().is_empty()),
        format: book.format.clone(),
        chapters,
        words,
        chapter_words,
        chapter,
        position,
        added_at: book.added_at,
        last_read: book.last_read,
        stars: rating.as_ref().map(|rating| rating.stars).unwrap_or(0.0),
        note: rating.map(|rating| rating.note).unwrap_or_default(),
        source_name,
        source_url,
        licence,
        licence_url,
    })
}

/// Words in a list of blocks, for the reading pace of the details screen.
///
/// A word is a run between spaces. A picture, a rule and a bare label add no
/// words, so a book of pictures does not look long.
pub fn chapter_blocks_words(blocks: &[Block]) -> usize {
    blocks
        .iter()
        .map(|block| match block {
            Block::Heading { content, .. }
            | Block::Paragraph { content }
            | Block::Quote { content } => words_in(&content.text),
            Block::List { items, .. } => items.iter().map(|item| words_in(&item.text)).sum(),
            Block::Code { text, .. } => words_in(text),
            Block::Table { header, rows } => {
                header
                    .iter()
                    .map(|cell| words_in(&cell.text))
                    .sum::<usize>()
                    + rows
                        .iter()
                        .flatten()
                        .map(|cell| words_in(&cell.text))
                        .sum::<usize>()
            }
            Block::Footnote { content, .. } => words_in(&content.text),
            Block::Image(_) | Block::Divider => 0,
        })
        .sum()
}

fn words_in(text: &str) -> usize {
    text.split_whitespace().count()
}

/// The name of one chapter, from its title or its place in the book.
fn chapter_name(chapter: &Chapter, index: usize) -> String {
    chapter
        .title
        .clone()
        .map(|title| title.trim().to_string())
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| format!("Chapter {}", index + 1))
}

/// The rating of one book, by the place the app knows it by.
pub fn rating(shelf: &Shelf, location: &str) -> Result<Option<Rating>, String> {
    let book = book_at(shelf, location)?;
    shelf.rating(&book.id).map_err(message)
}

/// Give a book half a star to five stars and an optional private note.
///
/// A rating with no stars and no note takes the rating away, so a reader can
/// clear what they wrote.
pub fn set_rating(
    shelf: &Shelf,
    location: &str,
    stars: f32,
    note: &str,
) -> Result<Option<Rating>, String> {
    let book = book_at(shelf, location)?;
    if !(0.0..=5.0).contains(&stars) {
        return Err("a rating goes from zero to five stars".to_string());
    }
    let note = note.trim();
    let snapped = (stars * 2.0).round() / 2.0;
    if snapped <= 0.0 && note.is_empty() {
        shelf.remove_rating(&book.id).map_err(message)?;
        return Ok(None);
    }
    let mut rating = Rating::new(book.id, snapped);
    rating.note = note.to_string();
    Ok(Some(shelf.set_rating(rating).map_err(message)?))
}

/// Save a fetched page and add its book to the library.
pub fn open_page(shelf: &Shelf, url: &str, document: &Document) -> Result<LibraryEntry, String> {
    open_page_with_next(shelf, url, document, None)
}

/// Save a fetched page with the address of its next part, and add its book.
///
/// The next address stays on the shelf, so the reader can go on to the next
/// chapter days later, without fetching the page again.
pub fn open_page_with_next(
    shelf: &Shelf,
    url: &str,
    document: &Document,
    next: Option<&str>,
) -> Result<LibraryEntry, String> {
    open_web_page(shelf, url, document, next).map(|opened| opened.entry)
}

/// One web book that was just opened, with every saved chapter in order.
pub struct OpenedPage {
    /// The shelf entry of the whole book, not of the single chapter.
    pub entry: LibraryEntry,
    /// The whole book: every saved chapter, in chapter order.
    pub document: Document,
    /// The chapter of `document` that holds the page that was just saved.
    pub chapter: usize,
    /// The address after the last chapter, when the book shows one.
    pub next: Option<String>,
    /// One line for the reader when the chapter could not join a book.
    pub notice: Option<String>,
}

/// Save a fetched chapter into its web book and answer the whole book.
///
/// A web book keeps one shelf entry. The chapters of one book go into that
/// entry in chapter order, so the next chapter joins the book it belongs to
/// instead of starting a second one.
pub fn open_web_page(
    shelf: &Shelf,
    url: &str,
    document: &Document,
    next: Option<&str>,
) -> Result<OpenedPage, String> {
    save_page(shelf, url, document, next)?;
    let title = title_of(document, None, url);
    let Some(book) = join_book(shelf, url, &title, document)? else {
        // No site to match on: read the page, but keep the library as it is.
        return Ok(OpenedPage {
            entry: LibraryEntry::new(url, title),
            document: document.clone(),
            chapter: 0,
            next: next.map(str::to_string),
            notice: Some(
                "This chapter has no site to join, so it is not in your library.".to_string(),
            ),
        });
    };
    let pages = book_pages(shelf, &book)?;
    let mut chapter = 0;
    let mut whole = document_of_pages(&book, &pages);
    if whole.chapters.is_empty() {
        whole.chapters = document.chapters.clone();
    } else {
        let mut at = 0;
        for page in &pages {
            if page.url == url {
                chapter = at;
                break;
            }
            at += chapters_of_page(page).len();
        }
    }
    let next = pages.last().and_then(|page| page.next.clone());
    Ok(OpenedPage {
        entry: entry_of(shelf, &book),
        document: whole,
        chapter,
        next,
        notice: None,
    })
}

/// The saved chapters of one web book, in chapter order.
pub fn book_pages(shelf: &Shelf, book: &Book) -> Result<Vec<SavedPage>, String> {
    let saved = shelf.saved_pages().map_err(message)?;
    Ok(pages_of(&saved, book))
}

/// A whole web book as a document with every chapter in order.
pub fn book_document(shelf: &Shelf, location: &str) -> Result<Option<Document>, String> {
    let Some(book) = find_book(shelf, location)? else {
        return Ok(None);
    };
    let pages = book_pages(shelf, &book)?;
    if pages.is_empty() {
        return Ok(None);
    }
    Ok(Some(document_of_pages(&book, &pages)))
}

/// The address after the last chapter of a web book.
pub fn book_next(shelf: &Shelf, location: &str) -> Result<Option<String>, String> {
    let Some(book) = find_book(shelf, location)? else {
        return Ok(None);
    };
    Ok(book_pages(shelf, &book)?
        .last()
        .and_then(|page| page.next.clone()))
}

/// Keep the book of a saved page in step, without writing its text again.
pub fn open_saved_book(shelf: &Shelf, url: &str) -> Result<LibraryEntry, String> {
    let Some(page) = shelf
        .saved_pages()
        .map_err(message)?
        .into_iter()
        .find(|page| page.url == url)
    else {
        return Err("this page is not saved yet, open its address again".to_string());
    };
    let book = match find_book(shelf, url)? {
        Some(mut known) => {
            known.source = BookSource::SavedPage;
            shelf.update_book(&known).map_err(message)?;
            known
        }
        None => {
            let fresh = Book::new(page.title.clone(), "web".to_string(), url);
            shelf.add_book(fresh).map_err(message)?
        }
    };
    Ok(entry_of(shelf, &book))
}

/// A saved page as a document again, or nothing when it was never saved.
pub fn saved_page(shelf: &Shelf, url: &str) -> Result<Option<Document>, String> {
    let pages = shelf.saved_pages().map_err(message)?;
    let Some(page) = pages.into_iter().find(|page| page.url == url) else {
        return Ok(None);
    };
    Ok(Some(document_of(page)))
}

/// The next part of a saved page, or nothing when the page had no way on.
pub fn saved_page_next(shelf: &Shelf, url: &str) -> Result<Option<String>, String> {
    let pages = shelf.saved_pages().map_err(message)?;
    Ok(pages
        .into_iter()
        .find(|page| page.url == url)
        .and_then(|page| page.next))
}

/// The book a fetched chapter belongs to, or a new book for it.
///
/// A chapter joins a book in three ways, in this order: the address is the
/// place of a book, a saved chapter of a book points at it, or the address
/// names the same book of the same site. Nothing joins when the address names
/// no site, so a broken address can never make an entry.
fn join_book(
    shelf: &Shelf,
    url: &str,
    title: &str,
    document: &Document,
) -> Result<Option<Book>, String> {
    let books = shelf.books().map_err(message)?;
    let known = if let Some(book) = books.iter().find(|book| book.location == url) {
        Some(book.clone())
    } else {
        let saved = shelf.saved_pages().map_err(message)?;
        let from_chain = books.iter().find(|book| {
            book.source == BookSource::SavedPage
                && pages_of(&saved, book)
                    .iter()
                    .any(|page| page.next.as_deref() == Some(url))
        });
        let key = series_key(url);
        let from_site = books.iter().find(|book| {
            book.source == BookSource::SavedPage
                && !book.location.trim().is_empty()
                && series_key(&book.location) == key
        });
        from_chain.or(from_site).cloned()
    };
    match known {
        Some(mut book) => {
            if book.title.trim().is_empty() {
                book.title = title.to_string();
            }
            if let Some(author) = author_of(document) {
                book.author = Some(author);
            }
            book.source = BookSource::SavedPage;
            book.format = "web".to_string();
            shelf.update_book(&book).map_err(message)?;
            let book = keep_cover(shelf, &book, document)?;
            Ok(Some(book))
        }
        None => {
            if series_key(url).is_none() {
                return Ok(None);
            }
            let mut fresh = Book::new(title, "web".to_string(), url);
            fresh.added_at = now();
            fresh.author = author_of(document);
            fresh.source = BookSource::SavedPage;
            let book = shelf.add_book(fresh).map_err(message)?;
            let book = keep_cover(shelf, &book, document)?;
            Ok(Some(book))
        }
    }
}

/// The chapters of one book, in chapter order.
///
/// The chain of next addresses gives the order. A chapter of the same book that
/// came in without a link in the chain joins the rest, and a book whose
/// chapters are numbered is put in number order.
fn pages_of(saved: &[SavedPage], book: &Book) -> Vec<SavedPage> {
    let mut chain: Vec<SavedPage> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    let mut url = Some(book.location.clone());
    while let Some(current) = url {
        if current.trim().is_empty() || seen.iter().any(|known| known == &current) {
            break;
        }
        seen.push(current.clone());
        let Some(page) = saved.iter().find(|page| page.url == current) else {
            break;
        };
        url = page.next.clone();
        chain.push(page.clone());
    }

    let key = series_key(&book.location);
    let mut extra: Vec<SavedPage> = saved
        .iter()
        .filter(|page| !seen.iter().any(|known| known == &page.url))
        .filter(|page| key.is_some() && series_key(&page.url) == key)
        .cloned()
        .collect();
    extra.sort_by_key(|page| page.saved_at);
    chain.extend(extra);

    if chain.iter().all(|page| chapter_number(&page.url).is_some()) {
        chain.sort_by_key(|page| chapter_number(&page.url).unwrap_or(0));
    }
    chain
}

/// A whole book as one document, with a chapter at every page and heading.
fn document_of_pages(book: &Book, pages: &[SavedPage]) -> Document {
    let first = pages.first();
    let metadata = Metadata {
        title: Some(book.title.clone()).filter(|title| !title.trim().is_empty()),
        author: book
            .author
            .clone()
            .or_else(|| first.and_then(|page| page.author.clone())),
        site: first.and_then(|page| page.site.clone()),
        published: first.and_then(|page| page.published.clone()),
        language: first.and_then(|page| page.language.clone()),
        source: Some(Source::Url {
            url: book.location.clone(),
        }),
        ..Metadata::default()
    };
    let mut document = Document::new(metadata);
    for page in pages {
        document.chapters.extend(chapters_of_page(page));
    }
    document
}

/// The site of an address, without the path.
fn host_of(url: &str) -> Option<String> {
    let rest = url.split_once("://")?.1;
    let host = rest.split(['/', '?', '#']).next()?.trim();
    if host.is_empty() {
        return None;
    }
    Some(host.to_ascii_lowercase())
}

/// What makes two chapters parts of the same book of one site.
///
/// A chapter address ends in a number, such as `chapter-2080`, so the number is
/// dropped. An address without a number at the end is a book of its own, and a
/// chapter of one site never joins a book of another site.
fn series_key(url: &str) -> Option<String> {
    let host = host_of(url)?;
    let rest = url.split_once("://")?.1;
    let after_host = &rest[rest.find(['/', '?', '#']).unwrap_or(rest.len())..];
    let path = after_host.split(['?', '#']).next().unwrap_or("");
    let path = path.trim_end_matches('/');
    let (parent, last) = match path.rsplit_once('/') {
        Some((parent, last)) => (parent, last),
        None => ("", path),
    };
    // A chapter address can be only a number, such as `/novel/story/2081`.
    // The number is the chapter, so the key is the folder above it. Without a
    // folder the address is a book of its own, never a chapter of the site.
    if last.chars().all(|letter: char| letter.is_ascii_digit()) {
        if parent.is_empty() {
            return Some(format!("{host}{path}"));
        }
        return Some(format!("{host}{parent}"));
    }
    let stem = last.trim_end_matches(|letter: char| letter.is_ascii_digit());
    let stem = stem.trim_end_matches(['-', '_', '.']);
    if stem.is_empty() || stem.len() == last.len() {
        return Some(format!("{host}{path}"));
    }
    Some(format!("{host}{parent}/{stem}"))
}

/// The number at the end of a chapter address, when it has one.
fn chapter_number(url: &str) -> Option<u64> {
    let last = url.trim_end_matches('/').rsplit('/').next()?;
    let digits: String = last
        .chars()
        .rev()
        .take_while(|letter| letter.is_ascii_digit())
        .collect();
    if digits.is_empty() {
        return None;
    }
    digits.chars().rev().collect::<String>().parse().ok()
}

/// Where the reader stopped in a book, from the place the app knows it by.
pub fn position(shelf: &Shelf, location: &str) -> Result<ReadingPosition, String> {
    let books = shelf.books().map_err(message)?;
    let Some(book) = books.into_iter().find(|book| book.location == location) else {
        return Ok(ReadingPosition::default());
    };
    Ok(position_of(shelf, &book))
}

/// Save where the reader stopped and answer the new library.
pub fn save_position(
    shelf: &Shelf,
    location: &str,
    position: ReadingPosition,
) -> Result<Vec<LibraryEntry>, String> {
    let book = book_at(shelf, location)?;
    let mut place = Position::new(book.id.clone(), position.chapter, position.page);
    place.percent = position.percent.clamp(0.0, 1.0) * 100.0;
    shelf.set_position(place).map_err(message)?;
    library(shelf)
}

/// Reader settings, with defaults on the first run.
pub fn settings(shelf: &Shelf) -> Result<Settings, String> {
    let stored = shelf.settings().map_err(message)?;
    if let Some(text) = stored.extra.get(APP_SETTINGS_KEY) {
        if let Ok(mut found) = serde_json::from_str::<Settings>(text) {
            found.clamp();
            return Ok(found);
        }
    }
    let mut found = Settings {
        theme: theme_of(&stored.theme),
        font_family: font_of(&stored.font),
        font_size: stored.size,
        line_height: stored.line_height,
        page_margin: (stored.margin * MARGIN_SCALE).round().max(8.0) as u32,
        // The old shelf wrote "single" as its default. A chosen layout lives
        // in APP_SETTINGS_KEY above, so this path starts with two pages.
        spread: true,
        ..Settings::default()
    };
    found.clamp();
    Ok(found)
}

/// Save reader settings and answer the values that were kept.
pub fn save_settings(shelf: &Shelf, settings: Settings) -> Result<Settings, String> {
    let mut wanted = settings;
    wanted.clamp();
    let existing = shelf.settings().map_err(message)?;
    let mut stored = want_on_shelf(&wanted)?;
    // The theme name on the shelf is the name of the app theme, and one name
    // paints the whole app. A change of type must not put the old reading mode
    // there, because that would change the look of the app.
    stored.theme = existing.theme.clone();
    // Keep the other keys in the shelf settings: the watched folders and the
    // one-time import marks live there too.
    for (key, value) in existing.extra {
        if key != APP_SETTINGS_KEY {
            stored.extra.insert(key, value);
        }
    }
    shelf.set_settings(stored).map_err(message)?;
    Ok(wanted)
}

/// Remove one book and its marks, then answer the new library.
pub fn remove_book(shelf: &Shelf, location: &str) -> Result<Vec<LibraryEntry>, String> {
    let book = book_at(shelf, location)?;
    shelf.remove_book(&book.id).map_err(message)?;
    library(shelf)
}

/// Remove every book and every mark.
pub fn clear_library(shelf: &Shelf) -> Result<Vec<LibraryEntry>, String> {
    let books = shelf.books().map_err(message)?;
    let highlights = shelf.highlights(None).map_err(message)?;
    let notes = shelf.notes(None).map_err(message)?;
    for highlight in highlights {
        shelf.remove_highlight(&highlight.id).map_err(message)?;
    }
    for note in notes {
        shelf.remove_note(&note.id).map_err(message)?;
    }
    for book in books {
        shelf.remove_book(&book.id).map_err(message)?;
    }
    library(shelf)
}

/// Highlights of one book, by the place the app knows it by.
pub fn highlights(shelf: &Shelf, location: &str) -> Result<Vec<Highlight>, String> {
    let book = book_at(shelf, location)?;
    shelf.highlights(Some(&book.id)).map_err(message)
}

/// Add a highlight and answer it.
pub fn add_highlight(
    shelf: &Shelf,
    location: &str,
    chapter: usize,
    block: usize,
    text: &str,
    colour: &str,
) -> Result<Highlight, String> {
    save_highlight(shelf, location, "", chapter, block, 0, 0, text, colour)
}

/// Add a highlight or replace the one with the same id.
///
/// The range is the place in the chapter, so the mark is found again after a
/// font size or a theme changes. An older highlight keeps its first date.
#[allow(clippy::too_many_arguments)]
pub fn save_highlight(
    shelf: &Shelf,
    location: &str,
    id: &str,
    chapter: usize,
    block: usize,
    start: usize,
    end: usize,
    text: &str,
    colour: &str,
) -> Result<Highlight, String> {
    let book = book_at(shelf, location)?;
    let clean = text.trim();
    if clean.is_empty() {
        return Err("the highlight is empty".to_string());
    }
    let mut highlight = Highlight::new(book.id.clone(), chapter, block, clean);
    highlight.id = id.trim().to_string();
    highlight.start = start;
    highlight.end = end.max(start);
    highlight.colour = if colour.trim().is_empty() {
        "yellow".to_string()
    } else {
        colour.trim().to_string()
    };
    if !highlight.id.is_empty() {
        if let Some(known) = shelf
            .highlights(Some(&book.id))
            .map_err(message)?
            .into_iter()
            .find(|known| known.id == highlight.id)
        {
            highlight.created_at = known.created_at;
        }
    }
    shelf.add_highlight(highlight).map_err(message)
}

/// Change the colour of one highlight.
pub fn update_highlight(
    shelf: &Shelf,
    location: &str,
    id: &str,
    colour: &str,
) -> Result<Highlight, String> {
    let book = book_at(shelf, location)?;
    let mut highlight = shelf
        .highlights(Some(&book.id))
        .map_err(message)?
        .into_iter()
        .find(|highlight| highlight.id == id)
        .ok_or_else(|| format!("there is no highlight with the id {id}"))?;
    highlight.colour = colour.trim().to_string();
    shelf.add_highlight(highlight).map_err(message)
}

/// Remove one highlight of a book.
pub fn remove_highlight(shelf: &Shelf, location: &str, id: &str) -> Result<bool, String> {
    let book = book_at(shelf, location)?;
    let owned = shelf
        .highlights(Some(&book.id))
        .map_err(message)?
        .into_iter()
        .any(|highlight| highlight.id == id);
    if !owned {
        return Ok(false);
    }
    shelf.remove_highlight(id).map_err(message)
}

/// Notes of one book, by the place the app knows it by.
pub fn notes(shelf: &Shelf, location: &str) -> Result<Vec<Note>, String> {
    let book = book_at(shelf, location)?;
    shelf.notes(Some(&book.id)).map_err(message)
}

/// Add a note and answer it.
pub fn add_note(
    shelf: &Shelf,
    location: &str,
    chapter: usize,
    block: usize,
    text: &str,
) -> Result<Note, String> {
    save_note(shelf, location, "", chapter, block, 0, 0, text, None)
}

/// Add a note or replace the one with the same id.
#[allow(clippy::too_many_arguments)]
pub fn save_note(
    shelf: &Shelf,
    location: &str,
    id: &str,
    chapter: usize,
    block: usize,
    start: usize,
    end: usize,
    text: &str,
    highlight: Option<&str>,
) -> Result<Note, String> {
    let book = book_at(shelf, location)?;
    let clean = text.trim();
    if clean.is_empty() {
        return Err("the note is empty".to_string());
    }
    let mut note = Note::new(book.id.clone(), chapter, block, clean);
    note.id = id.trim().to_string();
    note.start = start;
    note.end = end.max(start);
    note.highlight = highlight
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    if !note.id.is_empty() {
        if let Some(known) = shelf
            .notes(Some(&book.id))
            .map_err(message)?
            .into_iter()
            .find(|known| known.id == note.id)
        {
            note.created_at = known.created_at;
        }
    }
    shelf.add_note(note).map_err(message)
}

/// Remove one note of a book.
pub fn remove_note(shelf: &Shelf, location: &str, id: &str) -> Result<bool, String> {
    let book = book_at(shelf, location)?;
    let owned = shelf
        .notes(Some(&book.id))
        .map_err(message)?
        .into_iter()
        .any(|note| note.id == id);
    if !owned {
        return Ok(false);
    }
    shelf.remove_note(id).map_err(message)
}

/// Bookmarks of one book, by the place the app knows it by.
///
/// The desktop reader keeps its page in `block`, because it counts pages, not
/// blocks. The terminal reads the same mark as a place in the text.
pub fn bookmarks(shelf: &Shelf, location: &str) -> Result<Vec<Bookmark>, String> {
    let book = book_at(shelf, location)?;
    shelf.bookmarks(Some(&book.id)).map_err(message)
}

/// Add a bookmark on one page and answer it.
pub fn add_bookmark(
    shelf: &Shelf,
    location: &str,
    chapter: usize,
    block: usize,
    label: &str,
) -> Result<Bookmark, String> {
    let book = book_at(shelf, location)?;
    let known = shelf.bookmarks(Some(&book.id)).map_err(message)?;
    if let Some(mark) = known
        .into_iter()
        .find(|mark| mark.chapter == chapter && mark.block == block)
    {
        return Ok(mark);
    }
    let mut mark = Bookmark::new(book.id, chapter, block);
    mark.label = label.trim().chars().take(120).collect();
    shelf.add_bookmark(mark).map_err(message)
}

/// Remove one bookmark and say whether the shelf had it.
pub fn remove_bookmark(shelf: &Shelf, id: &str) -> Result<bool, String> {
    shelf.remove_bookmark(id).map_err(message)
}

/// Collections in their chosen order.
pub fn collections(shelf: &Shelf) -> Result<Vec<Collection>, String> {
    shelf.collections().map_err(message)
}

/// Read the old `pagefold-store` files once and answer how many books came in.
///
/// A book that is already on the shelf keeps its marks, and a place that the
/// shelf already knows wins over the old one. The import runs one time only, so
/// a book that the reader removes later does not come back.
pub fn import_store(shelf: &Shelf, folder: &Path) -> Result<usize, String> {
    let stored = shelf.settings().map_err(message)?;
    if stored.extra.contains_key(STORE_IMPORT_KEY) {
        return Ok(0);
    }
    let legacy = pagefold_store::Legacy::open(folder);
    let mut count = 0;
    for old in legacy.library() {
        let location = old.path.clone();
        if location.trim().is_empty() {
            continue;
        }
        let mut book = match find_book(shelf, &location)? {
            Some(known) => known,
            None => {
                let mut book = Book::new(old.title.clone(), format_of(&location), &location);
                book.source = if is_web(&location) {
                    BookSource::SavedPage
                } else {
                    BookSource::LocalFile
                };
                book.added_at = old.added_at;
                let book = shelf.add_book(book).map_err(message)?;
                count += 1;
                book
            }
        };
        book.author = book.author.or_else(|| old.author.clone());
        book.last_read = book.last_read.or(Some(old.last_opened));
        if let Some(image) = &old.cover {
            keep_cover_image(shelf, &book, image)?;
        }
        shelf.update_book(&book).map_err(message)?;
        let known = shelf.position(&book.id).map_err(message)?;
        if known.is_none() && (old.position.chapter > 0 || old.position.page > 0) {
            let mut place = Position::new(book.id.clone(), old.position.chapter, old.position.page);
            place.percent = old.position.percent.clamp(0.0, 1.0) * 100.0;
            shelf.set_position(place).map_err(message)?;
        }
    }

    let mut merged = stored;
    let old_settings = legacy.settings();
    let from_old = want_on_shelf(&old_settings)?;
    let old_had_settings = folder.join("settings.json").is_file();
    if old_had_settings && !merged.extra.contains_key(APP_SETTINGS_KEY) {
        merged.theme = from_old.theme;
        merged.font = from_old.font;
        merged.size = from_old.size;
        merged.line_height = from_old.line_height;
        merged.margin = from_old.margin;
        merged.layout = from_old.layout;
        merged.extra = from_old.extra;
    }
    merged
        .extra
        .insert(STORE_IMPORT_KEY.to_string(), "1".to_string());
    shelf.set_settings(merged).map_err(message)?;
    Ok(count)
}

/// Read the old `web-cache` folder once and answer how many pages came in.
pub fn import_web_cache(shelf: &Shelf, folder: &Path) -> Result<usize, String> {
    let stored = shelf.settings().map_err(message)?;
    if stored.extra.contains_key(PAGE_IMPORT_KEY) {
        return Ok(0);
    }
    let mut count = 0;
    let cache = folder.join(CACHE_DIR);
    if let Ok(entries) = std::fs::read_dir(&cache) {
        let mut paths: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().and_then(|value| value.to_str()) == Some("json"))
            .collect();
        paths.sort();
        for path in paths {
            let Ok(bytes) = std::fs::read(&path) else {
                continue;
            };
            let Ok(document) = serde_json::from_slice::<Document>(&bytes) else {
                continue;
            };
            let Some(url) = url_of(&document) else {
                continue;
            };
            save_page(shelf, &url, &document, None)?;
            count += 1;
        }
    }
    let mut merged = stored;
    merged
        .extra
        .insert(PAGE_IMPORT_KEY.to_string(), "1".to_string());
    shelf.set_settings(merged).map_err(message)?;
    Ok(count)
}

/// Read the author of every book that has none from the book file itself.
///
/// Books that came in before the author was kept show "Unknown author" even
/// when the file names one. This runs one time; a book without a file, or a
/// web book, is left as it is.
fn fill_authors(shelf: &Shelf) -> Result<(), String> {
    let stored = shelf.settings().map_err(message)?;
    if stored.extra.contains_key(AUTHOR_FILL_KEY) {
        return Ok(());
    }
    for book in shelf.books().map_err(message)? {
        if book.author.is_some() || is_web(&book.location) {
            continue;
        }
        let path = Path::new(&book.location);
        if !path.is_file() {
            continue;
        }
        let Ok(document) = pagefold_core::parse_path(path) else {
            continue;
        };
        let Some(author) = author_of(&document) else {
            continue;
        };
        let mut saved = book;
        saved.author = Some(author);
        shelf.update_book(&saved).map_err(message)?;
    }
    let mut merged = stored;
    merged
        .extra
        .insert(AUTHOR_FILL_KEY.to_string(), "1".to_string());
    shelf.set_settings(merged).map_err(message)?;
    Ok(())
}

/// Keep a fetched page in the shelf. A page with the same address is replaced.
fn save_page(
    shelf: &Shelf,
    url: &str,
    document: &Document,
    next: Option<&str>,
) -> Result<SavedPage, String> {
    let title = title_of(document, None, url);
    let mut page = SavedPage::new(url, title);
    page.next = next.map(str::to_string);
    page.author = document.metadata.author.clone();
    page.site = document.metadata.site.clone();
    page.published = document.metadata.published.clone();
    page.language = document.metadata.language.clone();
    let known = shelf.saved_pages().map_err(message)?;
    if let Some(found) = known.into_iter().find(|page| page.url == url) {
        page.id = found.id;
    }
    page.blocks = document
        .chapters
        .iter()
        .flat_map(|chapter| chapter.blocks.clone())
        .collect();
    page.chapters = document.chapters.clone();
    shelf.add_saved_page(page).map_err(message)
}

/// The chapters of a saved page, keeping the titles that were read.
///
/// A page saved before the titles were kept has only its blocks, so its
/// chapters are split at the headings the way they always were.
fn chapters_of_page(page: &SavedPage) -> Vec<Chapter> {
    if page.chapters.is_empty() {
        let mut chapters = chapters_of(page.blocks.clone());
        if chapters.len() == 1 && chapters[0].title.is_none() {
            chapters[0].title = Some(page.title.clone()).filter(|title| !title.trim().is_empty());
        }
        chapters
    } else {
        page.chapters.clone()
    }
}

/// A saved page as one document, with a chapter at every heading.
fn document_of(page: SavedPage) -> Document {
    let metadata = Metadata {
        title: Some(page.title.clone()).filter(|title| !title.trim().is_empty()),
        author: page.author.clone(),
        site: page.site.clone(),
        published: page.published.clone(),
        language: page.language.clone(),
        source: Some(Source::Url {
            url: page.url.clone(),
        }),
        ..Metadata::default()
    };
    let mut document = Document::new(metadata);
    document.chapters = chapters_of_page(&page);
    document
}

fn chapters_of(blocks: Vec<Block>) -> Vec<Chapter> {
    let mut chapters: Vec<Chapter> = Vec::new();
    for block in blocks {
        let start = match &block {
            Block::Heading { level, content } if *level <= 3 => {
                Some(content.text.trim().to_string())
            }
            _ => None,
        };
        match start {
            Some(title) => chapters.push(Chapter {
                title: Some(title),
                blocks: vec![block],
            }),
            None => match chapters.last_mut() {
                Some(chapter) => chapter.blocks.push(block),
                None => chapters.push(Chapter {
                    title: None,
                    blocks: vec![block],
                }),
            },
        }
    }
    chapters
}

/// Add a book or refresh the one at the same place, and mark it read now.
fn record(
    shelf: &Shelf,
    location: &str,
    title: String,
    format: String,
    author: Option<String>,
) -> Result<Book, String> {
    let mut book = match find_book(shelf, location)? {
        Some(known) => known,
        None => {
            let mut fresh = Book::new(title.as_str(), format, location);
            fresh.added_at = now();
            shelf.add_book(fresh).map_err(message)?
        }
    };
    book.title = title;
    if author.is_some() {
        book.author = author;
    }
    if book.added_at == 0 {
        book.added_at = now();
    }
    shelf.update_book(&book).map_err(message)?;
    let mut place = shelf.position(&book.id).map_err(message)?;
    if place.is_none() {
        place = Some(Position::new(book.id.clone(), 0, 0));
    }
    if let Some(mut place) = place {
        place.updated_at = 0;
        shelf.set_position(place).map_err(message)?;
    }
    let fresh = shelf.book(&book.id).map_err(message)?;
    fresh.ok_or_else(|| "the book went away while it was opened".to_string())
}

/// Write the cover of a document next to the shelf, when it has one.
fn keep_cover(shelf: &Shelf, book: &Book, document: &Document) -> Result<Book, String> {
    let Some(image) = &document.metadata.cover else {
        return Ok(book.clone());
    };
    let (Some(media_type), Some(data)) = (&image.media_type, &image.data_base64) else {
        return Ok(book.clone());
    };
    let cover = match Cover::new(media_type.clone(), data.clone()) {
        Some(cover) => cover,
        None => return Ok(book.clone()),
    };
    keep_cover_image(shelf, book, &cover)
}

/// Keep one cover in the book's metadata as a small data URL.
///
/// The account shelf is shared with the browser, which cannot read a picture
/// from a path on the Mac. A data URL gives both apps the real cover.
fn keep_cover_image(shelf: &Shelf, book: &Book, cover: &Cover) -> Result<Book, String> {
    let Some(reference) = cover_data_url(cover) else {
        return Ok(book.clone());
    };
    let mut saved = book.clone();
    saved.cover_path = Some(reference);
    shelf.update_book(&saved).map_err(message)?;
    Ok(saved)
}

/// A cover as a data URL, or nothing when the image is empty, too large or
/// not an image.
pub(crate) fn cover_data_url(cover: &Cover) -> Option<String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&cover.data_base64)
        .ok()?;
    if bytes.is_empty() || bytes.len() > pagefold_store::MAX_LIBRARY_COVER_BYTES {
        return None;
    }
    let media = cover.media_type.trim().to_ascii_lowercase();
    if !media.starts_with("image/") {
        return None;
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{media};base64,{encoded}"))
}

/// The folder of the shelf that holds its covers. It is always absolute so a
/// write can never land in the current folder, which the dev watchers watch.
fn shelf_folder(shelf: &Shelf) -> PathBuf {
    shelf
        .path()
        .parent()
        .map(Path::to_path_buf)
        .or_else(pagefold_shelf::data_dir)
        .unwrap_or_else(|| std::env::temp_dir().join("pagefold"))
}

/// The cover of a book as a small image the start screen can draw.
///
/// New shelves keep a data URL in `cover_path`. An older shelf that kept a
/// file path next to the shelf still reads that file.
fn cover_of(shelf: &Shelf, book: &Book) -> Option<Cover> {
    let value = book.cover_path.as_ref()?;
    if let Some(rest) = value.strip_prefix("data:") {
        let (media_type, data) = rest.split_once(";base64,")?;
        if !media_type.starts_with("image/") || data.is_empty() {
            return None;
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .ok()?;
        if bytes.is_empty() || bytes.len() > pagefold_store::MAX_LIBRARY_COVER_BYTES {
            return None;
        }
        return Some(Cover {
            media_type: media_type.to_string(),
            data_base64: data.to_string(),
        });
    }
    let path = Path::new(value);
    let path = if path.is_absolute() {
        path.to_path_buf()
    } else {
        shelf_folder(shelf).join(path)
    };
    let bytes = std::fs::read(&path).ok()?;
    if bytes.is_empty() || bytes.len() > pagefold_store::MAX_LIBRARY_COVER_BYTES {
        return None;
    }
    let media_type = match path.extension().and_then(|value| value.to_str()) {
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        _ => "image/jpeg",
    };
    Some(Cover {
        media_type: media_type.to_string(),
        data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

/// One library entry, the way the start screen expects it.
fn entry_of(shelf: &Shelf, book: &Book) -> LibraryEntry {
    let marks = folders::folder_marks(shelf);
    let rating = shelf
        .rating(&book.id)
        .ok()
        .flatten()
        .map(|rating| rating.stars);
    entry_with(shelf, book, &marks, rating, position_of(shelf, book))
}

/// One library entry with the folder marks and rating already read for the
/// shelf. A whole library reads both once, not once per book.
fn entry_with(
    shelf: &Shelf,
    book: &Book,
    marks: &folders::FolderMarks,
    rating: Option<f32>,
    position: ReadingPosition,
) -> LibraryEntry {
    let mut entry = LibraryEntry::new(book.location.clone(), book.title.clone());
    entry.id = book.id.clone();
    entry.author = book.author.clone();
    entry.cover = cover_of(shelf, book);
    entry.position = position;
    entry.added_at = book.added_at;
    entry.last_opened = book.last_read.unwrap_or(0);
    entry.rating = rating.filter(|stars| *stars > 0.0);
    entry.collections = book.collections.clone();
    let folder = marks.mark(&book.location);
    entry.from_folder = folder.0;
    entry.missing = folder.1;
    entry
}

/// The place of one book, from the shelf scale to the app scale.
fn position_of(shelf: &Shelf, book: &Book) -> ReadingPosition {
    match shelf.position(&book.id) {
        Ok(Some(place)) => ReadingPosition::new(place.chapter, place.block, place.percent / 100.0),
        _ => ReadingPosition::default(),
    }
}

/// The book at one place, when the shelf has one.
fn find_book(shelf: &Shelf, location: &str) -> Result<Option<Book>, String> {
    let books = shelf.books().map_err(message)?;
    Ok(books.into_iter().find(|book| book.location == location))
}

/// The book at one place, or a short message when there is none.
fn book_at(shelf: &Shelf, location: &str) -> Result<Book, String> {
    find_book(shelf, location)?
        .ok_or_else(|| format!("there is no book at {location}; add it first"))
}

/// The app settings, written in the words of the shelf.
fn want_on_shelf(settings: &Settings) -> Result<pagefold_shelf::Settings, String> {
    let text = serde_json::to_string(settings)
        .map_err(|error| format!("cannot keep the settings: {error}"))?;
    let mut extra = std::collections::BTreeMap::new();
    extra.insert(APP_SETTINGS_KEY.to_string(), text);
    let stored = pagefold_shelf::Settings {
        theme: theme_name(settings.theme).to_string(),
        font: font_name(settings.font_family).to_string(),
        size: settings.font_size,
        line_height: settings.line_height,
        margin: (settings.page_margin as f32 / MARGIN_SCALE).clamp(0.0, 4.0),
        layout: if settings.spread { "spread" } else { "single" }.to_string(),
        extra,
    };
    Ok(stored)
}

fn theme_name(theme: Theme) -> &'static str {
    match theme {
        Theme::Light => "light",
        Theme::Sepia => "sepia",
        Theme::Dark => "dark",
        Theme::Black => "black",
    }
}

fn theme_of(name: &str) -> Theme {
    match name {
        "sepia" => Theme::Sepia,
        "dark" => Theme::Dark,
        "black" => Theme::Black,
        _ => Theme::Light,
    }
}

fn font_name(font: FontFamily) -> &'static str {
    match font {
        FontFamily::Serif => "serif",
        FontFamily::Sans => "sans",
        FontFamily::Mono => "mono",
    }
}

fn font_of(name: &str) -> FontFamily {
    match name {
        "sans" => FontFamily::Sans,
        "mono" => FontFamily::Mono,
        _ => FontFamily::Serif,
    }
}

fn title_of(document: &Document, file: Option<&Path>, fallback: &str) -> String {
    document
        .metadata
        .title
        .clone()
        .filter(|title| !title.trim().is_empty())
        .or_else(|| {
            file.and_then(|file| file.file_stem())
                .and_then(|stem| stem.to_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| fallback.to_string())
}

fn author_of(document: &Document) -> Option<String> {
    document
        .metadata
        .author
        .clone()
        .map(|author| author.trim().to_string())
        .filter(|author| !author.is_empty())
}

fn format_of(location: &str) -> String {
    if is_web(location) {
        return "web".to_string();
    }
    Path::new(location)
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .unwrap_or_else(|| "text".to_string())
}

fn url_of(document: &Document) -> Option<String> {
    match &document.metadata.source {
        Some(Source::Url { url }) if is_web(url) => Some(url.clone()),
        _ => None,
    }
}

/// True for an address that the app opens with the web reader.
pub fn is_web(location: &str) -> bool {
    location.starts_with("http://") || location.starts_with("https://")
}

fn message(error: ShelfError) -> String {
    error.to_string()
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}
