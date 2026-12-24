//! Tests for the shelf: every record type, two writers at once, a half write
//! and a migration from the first schema.

use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use lumcroft_shelf::{
    Book, BookSource, Bookmark, Collection, Highlight, Note, Position, Rating, SavedPage, Settings,
    Shelf, SCHEMA_VERSION,
};

/// A folder that only this test uses.
fn scratch(name: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let folder = std::env::temp_dir().join(format!("lumcroft-shelf-{name}-{nanos}"));
    let _ = fs::remove_dir_all(&folder);
    folder
}

#[test]
fn every_record_type_can_be_added_read_and_removed(
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let folder = scratch("records");
    let shelf = Shelf::open(folder.join("shelf.json"))?;

    let book = shelf.add_book(Book::new("A book", "epub", "/books/a.epub"))?;
    assert!(!book.id.is_empty());
    assert_eq!(shelf.books()?.len(), 1);
    assert_eq!(
        shelf.book(&book.id)?.map(|known| known.title),
        Some("A book".into())
    );

    let mut changed = book.clone();
    changed.title = "A better book".to_string();
    shelf.update_book(&changed)?;
    assert_eq!(
        shelf.book(&book.id)?.map(|known| known.title),
        Some("A better book".into())
    );

    let collection = shelf.add_collection(Collection::new("Reading"))?;
    shelf.add_to_collection(&book.id, &collection.id)?;
    shelf.add_to_collection(&book.id, &collection.id)?;
    let known = shelf.book(&book.id)?.ok_or("the book is gone")?;
    assert_eq!(known.collections, vec![collection.id.clone()]);
    shelf.remove_from_collection(&book.id, &collection.id)?;
    assert!(shelf
        .book(&book.id)?
        .ok_or("the book is gone")?
        .collections
        .is_empty());

    let position = shelf.set_position(Position::new(book.id.clone(), 3, 40))?;
    assert_eq!(position.chapter, 3);
    let stored = shelf.position(&book.id)?.ok_or("no position")?;
    assert_eq!((stored.chapter, stored.block), (3, 40));
    assert!(stored.updated_at > 0);

    let highlight = shelf.add_highlight(Highlight::new(book.id.clone(), 1, 2, "a line"))?;
    assert_eq!(highlight.colour, "yellow");
    assert_eq!(shelf.highlights(Some(&book.id))?.len(), 1);
    assert_eq!(shelf.highlights(None)?.len(), 1);

    let note = shelf.add_note(Note::new(book.id.clone(), 1, 2, "a thought"))?;
    assert_eq!(shelf.notes(Some(&book.id))?.len(), 1);

    let mut bookmark = Bookmark::new(book.id.clone(), 4, 5);
    bookmark.label = "later".to_string();
    let bookmark = shelf.add_bookmark(bookmark)?;
    assert_eq!(shelf.bookmarks(Some(&book.id))?.len(), 1);

    let page = shelf.add_saved_page(SavedPage::new("https://example.com", "Example"))?;
    assert_eq!(shelf.saved_pages()?.len(), 1);
    assert!(shelf.remove_saved_page(&page.id)?);

    let settings = Settings {
        theme: "night".to_string(),
        extra: [("hyphenate".to_string(), "yes".to_string())].into(),
        ..Settings::default()
    };
    let saved = shelf.set_settings(settings)?;
    assert_eq!(saved.theme, "night");
    assert_eq!(
        shelf.settings()?.extra.get("hyphenate").map(String::as_str),
        Some("yes")
    );

    assert!(shelf.remove_highlight(&highlight.id)?);
    assert!(shelf.remove_note(&note.id)?);
    assert!(shelf.remove_bookmark(&bookmark.id)?);
    assert!(!shelf.remove_highlight(&highlight.id)?);

    assert!(shelf.remove_book(&book.id)?);
    assert!(shelf.books()?.is_empty());
    assert!(shelf.position(&book.id)?.is_none());
    assert!(shelf.remove_collection(&collection.id)?);
    assert!(shelf.collections()?.is_empty());

    let _ = fs::remove_dir_all(&folder);
    Ok(())
}

#[test]
fn two_writers_keep_the_file_whole() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let folder = scratch("writers");
    let shelf = Shelf::open(folder.join("shelf.json"))?;

    let mut handles = Vec::new();
    for writer in 0..4 {
        let shelf = shelf.clone();
        handles.push(std::thread::spawn(
            move || -> std::result::Result<(), String> {
                for index in 0..25 {
                    let book = Book::new(
                        format!("Book {writer}-{index}"),
                        "epub",
                        format!("/b/{writer}-{index}.epub"),
                    );
                    shelf.add_book(book).map_err(|error| error.to_string())?;
                }
                Ok(())
            },
        ));
    }
    for handle in handles {
        handle.join().map_err(|_| "a writer stopped")??;
    }

    assert_eq!(shelf.books()?.len(), 100);
    // The file is still one clean document, not two mixed writes.
    let text = fs::read_to_string(folder.join("shelf.json"))?;
    let value: serde_json::Value = serde_json::from_str(&text)?;
    assert_eq!(value["schema_version"], SCHEMA_VERSION);
    assert_eq!(value["books"].as_array().map(Vec::len), Some(100));
    let ids: Vec<String> = shelf.books()?.into_iter().map(|book| book.id).collect();
    let mut unique = ids.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), ids.len(), "every book has its own id");

    let _ = fs::remove_dir_all(&folder);
    Ok(())
}

#[test]
fn a_leftover_temporary_file_keeps_the_old_shelf(
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let folder = scratch("halfwrite");
    let shelf = Shelf::open(folder.join("shelf.json"))?;
    shelf.add_book(Book::new("Kept", "epub", "/b/kept.epub"))?;

    // A write that stopped before the rename leaves a temporary file behind.
    fs::write(folder.join("shelf.json.tmp"), b"{\"books\": [")?;

    assert_eq!(shelf.books()?.len(), 1);
    shelf.add_book(Book::new("Second", "epub", "/b/second.epub"))?;
    assert_eq!(shelf.books()?.len(), 2);
    let text = fs::read_to_string(folder.join("shelf.json"))?;
    serde_json::from_str::<serde_json::Value>(&text)?;

    let _ = fs::remove_dir_all(&folder);
    Ok(())
}

#[test]
fn a_version_one_shelf_keeps_its_data() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let folder = scratch("migration");
    fs::create_dir_all(&folder)?;
    let path = folder.join("shelf.json");
    let old = serde_json::json!({
        "schema_version": 1,
        "books": [
            {
                "id": "book-1",
                "title": "Old book",
                "author": "Ada Example",
                "format": "epub",
                "path": "/books/old.epub",
                "added_at": 10,
                "last_opened": 20
            }
        ],
        "settings": { "theme": "night", "size": 20.0 }
    });
    fs::write(&path, serde_json::to_vec_pretty(&old)?)?;

    let shelf = Shelf::open(&path)?;
    assert_eq!(shelf.schema_version()?, SCHEMA_VERSION);
    let books = shelf.books()?;
    assert_eq!(books.len(), 1);
    assert_eq!(books[0].title, "Old book");
    assert_eq!(books[0].author.as_deref(), Some("Ada Example"));
    assert_eq!(books[0].location, "/books/old.epub");
    assert_eq!(books[0].source, BookSource::LocalFile);
    assert_eq!(books[0].added_at, 10);
    assert_eq!(shelf.settings()?.theme, "night");
    assert!(shelf.saved_pages()?.is_empty());

    // The new file is readable and says version 2.
    let text = fs::read_to_string(&path)?;
    let value: serde_json::Value = serde_json::from_str(&text)?;
    assert_eq!(value["schema_version"], SCHEMA_VERSION);

    let _ = fs::remove_dir_all(&folder);
    Ok(())
}

#[test]
fn a_newer_shelf_is_refused_and_left_alone() -> std::result::Result<(), Box<dyn std::error::Error>>
{
    let folder = scratch("newer");
    fs::create_dir_all(&folder)?;
    let path = folder.join("shelf.json");
    let future = serde_json::json!({ "schema_version": SCHEMA_VERSION + 1, "books": [] });
    let text = serde_json::to_vec_pretty(&future)?;
    fs::write(&path, &text)?;

    let error = match Shelf::open(&path) {
        Ok(_) => return Err("a newer shelf must be refused".into()),
        Err(error) => error,
    };
    assert!(error.to_string().contains("newer Lumcroft"), "{error}");
    assert_eq!(fs::read(&path)?, text, "the file must not change");

    let _ = fs::remove_dir_all(&folder);
    Ok(())
}

#[test]
fn search_finds_a_title_or_an_author() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let folder = scratch("search");
    let shelf = Shelf::open(folder.join("shelf.json"))?;

    let mut first = Book::new("The Long Road", "epub", "/b/first.epub");
    first.author = Some("Ada Example".to_string());
    shelf.add_book(first)?;
    let mut second = Book::new("Short Notes", "pdf", "/b/second.pdf");
    second.author = Some("Bo Writer".to_string());
    shelf.add_book(second)?;

    assert_eq!(shelf.search("long")?.len(), 1);
    assert_eq!(shelf.search("ADA")?.len(), 1);
    assert_eq!(shelf.search("bo writer")?.len(), 1);
    assert_eq!(shelf.search("")?.len(), 2);
    assert_eq!(shelf.search("nothing")?.len(), 0);

    let _ = fs::remove_dir_all(&folder);
    Ok(())
}

#[test]
fn a_rating_snaps_to_half_a_star_and_goes_with_the_book(
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let folder = scratch("rating");
    let shelf = Shelf::open(folder.join("shelf.json"))?;
    let book = shelf.add_book(Book::new("Rated", "epub", "/b/rated.epub"))?;

    let rating = shelf.set_rating(Rating::new(book.id.clone(), 3.7))?;
    assert_eq!(rating.stars, 3.5);
    assert!(rating.updated_at > 0);

    let mut top = Rating::new(book.id.clone(), 9.0);
    top.note = "A calm book.".to_string();
    shelf.set_rating(top)?;
    let known = shelf.rating(&book.id)?.ok_or("no rating")?;
    assert_eq!(known.stars, 5.0);
    assert_eq!(known.note, "A calm book.");
    assert_eq!(shelf.ratings()?.len(), 1);

    let error = match shelf.set_rating(Rating::new("missing", 4.0)) {
        Ok(_) => return Err("a rating for an unknown book must fail".into()),
        Err(error) => error,
    };
    assert!(error.to_string().contains("no book"), "{error}");

    assert!(shelf.remove_book(&book.id)?);
    assert!(shelf.rating(&book.id)?.is_none(), "the rating goes too");

    let _ = fs::remove_dir_all(&folder);
    Ok(())
}

#[test]
fn a_position_needs_a_book_on_the_shelf() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let folder = scratch("position");
    let shelf = Shelf::open(folder.join("shelf.json"))?;
    let error = match shelf.set_position(Position::new("missing", 0, 0)) {
        Ok(_) => return Err("a position for an unknown book must fail".into()),
        Err(error) => error,
    };
    assert!(error.to_string().contains("no book"), "{error}");
    let _ = fs::remove_dir_all(&folder);
    Ok(())
}
