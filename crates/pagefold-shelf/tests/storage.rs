//! The database shelf, when a test database is named.
//!
//! These tests need `TEST_DATABASE_URL`, a Postgres address that may be
//! written to. Without it they pass at once, so CI needs no database.

use std::sync::Mutex;

use pagefold_shelf::{Book, Shelf};

/// The two tests change `DATABASE_URL`, so they take turns.
static ENV: Mutex<()> = Mutex::new(());

fn env_guard() -> std::sync::MutexGuard<'static, ()> {
    ENV.lock().unwrap_or_else(|error| error.into_inner())
}

/// The address of a test database, when one is named.
fn test_url() -> Option<String> {
    let url = std::env::var("TEST_DATABASE_URL").ok()?;
    let url = url.trim().to_string();
    if url.is_empty() {
        None
    } else {
        Some(url)
    }
}

#[test]
fn a_database_keeps_the_same_shelf_as_the_file() {
    let _guard = env_guard();
    let Some(url) = test_url() else {
        eprintln!("no TEST_DATABASE_URL, so the database test is skipped");
        return;
    };
    std::env::set_var("DATABASE_URL", &url);
    let folder = std::env::temp_dir().join("pagefold-db-test");
    let shelf = Shelf::auto(folder.join("shelf.json")).expect("open the database shelf");
    assert!(
        shelf.is_database(),
        "the shelf should be in the database: {}",
        shelf.storage().sentence()
    );
    assert!(shelf.storage().reason.is_none());

    let book = shelf
        .add_book(Book::new("Database test", "txt", "/db-test.txt"))
        .expect("add a book");
    let read = shelf.book(&book.id).expect("read the book");
    assert_eq!(
        read.map(|book| book.title),
        Some("Database test".to_string())
    );

    shelf
        .set_settings(pagefold_shelf::Settings {
            size: 21.0,
            ..pagefold_shelf::Settings::default()
        })
        .expect("keep the settings");
    assert_eq!(shelf.settings().expect("read the settings").size, 21.0);

    shelf.remove_book(&book.id).expect("remove the book");
    assert!(shelf.book(&book.id).expect("read again").is_none());
}

#[test]
fn a_database_that_does_not_answer_keeps_the_file() {
    let _guard = env_guard();
    std::env::set_var(
        "DATABASE_URL",
        "postgres://pagefold:wrong@127.0.0.1:1/pagefold?sslmode=disable",
    );
    let folder = std::env::temp_dir().join("pagefold-db-fallback");
    let shelf = Shelf::auto(folder.join("shelf.json")).expect("open the local shelf");
    assert!(!shelf.is_database());
    let reason = shelf.storage().reason.expect("a reason");
    assert!(!reason.is_empty());
    let book = shelf
        .add_book(Book::new("Fallback test", "txt", "/fallback.txt"))
        .expect("add a book");
    assert!(shelf.book(&book.id).expect("read the book").is_some());
    let _ = std::fs::remove_dir_all(&folder);
}
