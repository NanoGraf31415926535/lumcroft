//! A rating and a private note live on the shelf, so they are there after the
//! book is closed. The details screen reads the real facts of each book.
//!
//! The three real books are the ones the window is tested with. The test says
//! what each of their files gives, so a change of the file shows up here.

use std::path::{Path, PathBuf};

use lumcroft_app::{
    book_details, library, open_file, rating, remove_book, set_rating, shelf_at, Book, Shelf,
};

fn book(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/tests/fixtures/books")
        .join(name)
        .canonicalize()
        .expect("the fixture book is there")
}

fn shelf(name: &str) -> Shelf {
    let folder = std::env::temp_dir().join(format!("pagefold-ratings-{name}"));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    shelf_at(folder.join("shelf.json")).unwrap()
}

fn add(shelf: &Shelf, name: &str) -> String {
    let path = book(name);
    let document = lumcroft_core::parse_path(&path).unwrap();
    open_file(shelf, &path, &document).unwrap().path
}

#[test]
fn stars_and_a_note_survive_a_new_shelf() {
    let shelf = shelf("kept");
    let path = add(&shelf, "alice.epub");

    let given = set_rating(&shelf, &path, 4.5, "  A calm book for a rainy day.  ").unwrap();
    let given = given.expect("a rating is kept");
    assert_eq!(given.stars, 4.5);
    assert_eq!(given.note, "A calm book for a rainy day.");

    // The card asks the library for the stars, not for the whole rating.
    assert_eq!(library(&shelf).unwrap()[0].rating, Some(4.5));

    // A new shelf over the same file is the app opened again.
    let reopened = shelf_at(shelf.path().to_path_buf()).unwrap();
    let kept = rating(&reopened, &path)
        .unwrap()
        .expect("the rating is there");
    assert_eq!(kept.stars, 4.5);
    assert_eq!(kept.note, "A calm book for a rainy day.");
    assert_eq!(library(&reopened).unwrap()[0].rating, Some(4.5));

    // A second rating replaces the first, and the steps are half stars.
    let changed = set_rating(&reopened, &path, 4.2, "A second thought.").unwrap();
    assert_eq!(changed.as_ref().map(|rating| rating.stars), Some(4.0));
    assert_eq!(
        rating(&shelf, &path).unwrap().map(|rating| rating.stars),
        Some(4.0)
    );

    // An empty rating and no note takes the mark away.
    assert!(set_rating(&shelf, &path, 0.0, "  ").unwrap().is_none());
    assert!(rating(&shelf, &path).unwrap().is_none());
    assert_eq!(library(&shelf).unwrap()[0].rating, None);
}

#[test]
fn a_rating_stays_with_its_own_book_and_goes_with_it() {
    let shelf = shelf("books");
    let alice = add(&shelf, "alice.epub");
    let machine = add(&shelf, "the-time-machine.epub");
    set_rating(&shelf, &alice, 3.0, "").unwrap();
    set_rating(&shelf, &machine, 5.0, "The end of the world, quietly.").unwrap();

    assert_eq!(rating(&shelf, &alice).unwrap().map(|r| r.stars), Some(3.0));
    assert_eq!(
        rating(&shelf, &machine).unwrap().map(|r| r.stars),
        Some(5.0)
    );

    remove_book(&shelf, &alice).unwrap();
    assert!(
        rating(&shelf, &alice).is_err(),
        "the book is gone, so its rating has no place"
    );
    assert_eq!(
        rating(&shelf, &machine).unwrap().map(|r| r.stars),
        Some(5.0)
    );
}

#[test]
fn a_rating_needs_a_book_on_the_shelf() {
    let shelf = shelf("missing");
    let error = set_rating(&shelf, "/books/not-there.epub", 4.0, "").unwrap_err();
    assert!(error.contains("no book"), "{error}");
}

#[test]
fn the_three_books_give_their_own_facts() {
    std::fs::remove_dir_all(std::env::temp_dir().join("pagefold-ratings-details")).ok();
    let shelf = shelf("details");
    for (name, title, author, chapters) in [
        (
            "alice.epub",
            "Alice's Adventures in Wonderland",
            "Lewis Carroll",
            18,
        ),
        (
            "the-time-machine.epub",
            "The Time Machine",
            "H. G. Wells",
            22,
        ),
        (
            "pride-and-prejudice.epub",
            "Pride and Prejudice",
            "Jane Austen",
            79,
        ),
    ] {
        let path = add(&shelf, name);
        let facts = book_details(&shelf, &path).unwrap();
        assert_eq!(facts.title, title, "{name} title");
        assert_eq!(facts.author.as_deref(), Some(author), "{name} author");
        assert_eq!(facts.language.as_deref(), Some("en"), "{name} language");
        assert_eq!(facts.chapters.len(), chapters, "{name} chapters");
        assert_eq!(facts.format, "epub", "{name} format");
        assert_eq!(
            facts.description, None,
            "{name} has no description in its file"
        );
        assert_eq!(
            facts.licence.as_deref(),
            Some("Public domain in the USA."),
            "{name} rights"
        );
        assert_eq!(facts.source_name.as_deref(), Some("Local file"));
        assert_eq!(facts.stars, 0.0);
        assert_eq!(facts.position.percent, 0.0);
    }
}

#[test]
fn a_store_book_keeps_its_place_and_licence() {
    let shelf = shelf("store");
    shelf
        .add_book(Book::new("From the store", "epub", "/store/a.epub"))
        .unwrap();
    let mut book = shelf.books().unwrap()[0].clone();
    book.from_store = Some(lumcroft_app::StoreSource {
        name: "Project Gutenberg".to_string(),
        url: "https://www.gutenberg.org/ebooks/11".to_string(),
        licence: "Public domain in the US".to_string(),
        licence_url: "https://www.gutenberg.org/policy/license.html".to_string(),
    });
    shelf.update_book(&book).unwrap();

    let facts = book_details(&shelf, "/store/a.epub").unwrap();
    assert_eq!(facts.source_name.as_deref(), Some("Project Gutenberg"));
    assert_eq!(facts.licence.as_deref(), Some("Public domain in the US"));
    assert_eq!(
        facts.source_url.as_deref(),
        Some("https://www.gutenberg.org/ebooks/11")
    );
    assert!(facts.chapters.is_empty(), "the file is not there");
}
