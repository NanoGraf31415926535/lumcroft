//! Reading sessions on a fresh shelf: saved, summed, kept across a reopen, and
//! gone with the book.

use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use pagefold_shelf::{Book, ReadingSession, Shelf};

fn scratch(name: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let folder = std::env::temp_dir().join(format!("pagefold-sessions-{name}-{nanos}"));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("create the folder");
    folder.join("shelf.json")
}

#[test]
fn sessions_are_saved_and_summed_on_a_fresh_shelf() {
    let path = scratch("sum");
    let shelf = Shelf::open(&path).expect("open the shelf");
    let book = shelf
        .add_book(Book::new("Alice", "epub", "/books/alice.epub"))
        .expect("add the book");
    let other = shelf
        .add_book(Book::new("Other", "txt", "/books/other.txt"))
        .expect("add the other book");

    let mut first = ReadingSession::new(book.id.clone(), 1_700_000_000, 1_700_000_180);
    first.pages = 4;
    first.words = 1_100;
    let first = shelf.add_session(first).expect("save the first session");
    assert!(!first.id.is_empty());

    let mut second = ReadingSession::new(book.id.clone(), 1_700_000_300, 1_700_000_360);
    second.pages = 2;
    second.words = 500;
    shelf.add_session(second).expect("save the second session");

    let mut elsewhere = ReadingSession::new(other.id.clone(), 1_700_001_000, 1_700_001_030);
    elsewhere.pages = 1;
    elsewhere.words = 200;
    shelf
        .add_session(elsewhere)
        .expect("save the other session");

    // A session that ends before it starts is shortened to nothing.
    let mut backward = ReadingSession::new(book.id.clone(), 1_700_002_000, 1_700_001_000);
    backward.pages = 1;
    let backward = shelf.add_session(backward).expect("save the odd session");
    assert_eq!(backward.end, backward.start);

    let of_book = shelf.sessions(Some(&book.id)).expect("read the sessions");
    assert_eq!(of_book.len(), 3);
    assert!(of_book
        .windows(2)
        .all(|pair| pair[0].start <= pair[1].start));

    let totals = shelf.reading_totals().expect("add up the sessions");
    assert_eq!(totals.sessions, 4);
    assert_eq!(totals.seconds, 180 + 60 + 30);
    assert_eq!(totals.pages, 4 + 2 + 1 + 1);
    assert_eq!(totals.words, 1_100 + 500 + 200);

    // The file keeps the sessions, and a second open reads the same numbers.
    let again = Shelf::open(&path).expect("open the shelf again");
    assert_eq!(again.reading_totals().expect("sum again"), totals);

    // A removed book takes its sessions with it, not the other book's.
    assert!(again.remove_book(&book.id).expect("remove the book"));
    let left = again.sessions(None).expect("read the rest");
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].book, other.id);
}

#[test]
fn a_version_two_shelf_learns_sessions_without_losing_its_books() {
    let path = scratch("upgrade");
    fs::write(
        &path,
        serde_json::json!({
            "schema_version": 2,
            "books": [{
                "id": "book-one",
                "title": "Old book",
                "format": "txt",
                "location": "/books/old.txt",
                "source": "local_file",
                "added_at": 10
            }],
            "settings": {}
        })
        .to_string(),
    )
    .expect("write the old shelf");

    let shelf = Shelf::open(&path).expect("open the old shelf");
    assert_eq!(shelf.schema_version().expect("read the version"), 3);
    assert_eq!(shelf.books().expect("read the books").len(), 1);
    assert!(shelf.sessions(None).expect("read the sessions").is_empty());

    let mut session = ReadingSession::new("book-one", 20, 80);
    session.pages = 2;
    shelf.add_session(session).expect("save a session");
    assert_eq!(shelf.reading_totals().expect("sum").seconds, 60);
}
