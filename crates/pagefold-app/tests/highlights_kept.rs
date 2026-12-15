//! Highlights and notes live on the shelf with their chapter text range, so
//! they come back after the book is closed, a colour changes or a note is
//! added. A second shelf over the same file reads the same range.

use pagefold_app::{
    highlights, notes, remove_highlight, remove_note, save_highlight, save_note, shelf_at, Book,
    Shelf,
};

fn shelf(name: &str) -> Shelf {
    let folder = std::env::temp_dir().join(format!("pagefold-highlights-{name}"));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    shelf_at(folder.join("shelf.json")).unwrap()
}

#[test]
fn a_highlight_keeps_its_text_range_after_a_close_and_a_colour_change() {
    let shelf = shelf("kept");
    shelf
        .add_book(Book::new("A Book", "epub", "/books/a.epub"))
        .unwrap();

    let saved = save_highlight(
        &shelf,
        "/books/a.epub",
        "",
        2,
        5,
        10,
        24,
        "  The marked words  ",
        "green",
    )
    .unwrap();
    assert!(!saved.id.is_empty());
    assert_eq!(saved.chapter, 2);
    assert_eq!(saved.block, 5);
    assert_eq!(saved.start, 10);
    assert_eq!(saved.end, 24);
    assert_eq!(saved.text, "The marked words");
    assert_eq!(saved.colour, "green");

    let reopened = shelf_at(shelf.path().to_path_buf()).unwrap();
    let kept = highlights(&reopened, "/books/a.epub").unwrap();
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].start, 10);
    assert_eq!(kept[0].end, 24);
    assert_eq!(kept[0].text, "The marked words");

    let changed = save_highlight(
        &reopened,
        "/books/a.epub",
        &saved.id,
        2,
        5,
        10,
        24,
        "The marked words",
        "blue",
    )
    .unwrap();
    assert_eq!(changed.id, saved.id);
    assert_eq!(changed.colour, "blue");
    assert_eq!(changed.start, 10);
    assert_eq!(changed.end, 24);
    assert_eq!(highlights(&reopened, "/books/a.epub").unwrap().len(), 1);
}

#[test]
fn a_note_keeps_its_highlight_and_range_and_goes_away() {
    let shelf = shelf("notes");
    shelf
        .add_book(Book::new("A Book", "epub", "/books/a.epub"))
        .unwrap();
    let highlight = save_highlight(
        &shelf,
        "/books/a.epub",
        "",
        1,
        2,
        4,
        17,
        "A marked line.",
        "yellow",
    )
    .unwrap();
    assert_eq!(highlight.start, 4);
    assert_eq!(highlight.end, 17);

    let note = save_note(
        &shelf,
        "/books/a.epub",
        "",
        1,
        2,
        4,
        17,
        "  A quiet thought.  ",
        Some(&highlight.id),
    )
    .unwrap();
    assert_eq!(note.text, "A quiet thought.");
    assert_eq!(note.start, 4);
    assert_eq!(note.end, 17);
    assert_eq!(note.highlight.as_deref(), Some(highlight.id.as_str()));

    let reopened = shelf_at(shelf.path().to_path_buf()).unwrap();
    let kept = notes(&reopened, "/books/a.epub").unwrap();
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].start, 4);
    assert_eq!(kept[0].end, 17);

    let edited = save_note(
        &reopened,
        "/books/a.epub",
        &note.id,
        1,
        2,
        4,
        17,
        "A second thought.",
        Some(&highlight.id),
    )
    .unwrap();
    assert_eq!(edited.id, note.id);
    assert_eq!(
        notes(&shelf, "/books/a.epub").unwrap()[0].text,
        "A second thought."
    );

    assert!(remove_note(&reopened, "/books/a.epub", &note.id).unwrap());
    assert!(notes(&shelf, "/books/a.epub").unwrap().is_empty());
    assert!(!remove_note(&shelf, "/books/a.epub", "no-such-note").unwrap());
    assert!(remove_highlight(&shelf, "/books/a.epub", &highlight.id).unwrap());
    assert!(highlights(&shelf, "/books/a.epub").unwrap().is_empty());
}

#[test]
fn highlights_of_two_books_stay_apart() {
    let shelf = shelf("two");
    for path in ["/books/a.epub", "/books/b.epub"] {
        shelf.add_book(Book::new(path, "epub", path)).unwrap();
        save_highlight(&shelf, path, "", 0, 0, 0, 3, "One", "yellow").unwrap();
    }
    assert_eq!(highlights(&shelf, "/books/a.epub").unwrap().len(), 1);
    assert_eq!(highlights(&shelf, "/books/b.epub").unwrap().len(), 1);
    assert_eq!(shelf.highlights(None).unwrap().len(), 2);
}
