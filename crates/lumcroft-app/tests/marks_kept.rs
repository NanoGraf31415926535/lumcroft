//! A bookmark lives on the shelf, so it is there after the book is closed.
//!
//! The reader marks a page, and the shelf keeps a part of the book and a page
//! in that part. A second shelf on the same file reads the same mark back.

use lumcroft_app::{add_bookmark, bookmarks, remove_bookmark, shelf_at, Book, Shelf};

fn shelf(name: &str) -> Shelf {
    let folder = std::env::temp_dir().join(format!("pagefold-marks-{name}"));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    shelf_at(folder.join("shelf.json")).unwrap()
}

#[test]
fn a_bookmark_survives_a_close_and_a_new_shelf() {
    let shelf = shelf("kept");
    shelf
        .add_book(Book::new("A Book", "epub", "/books/a.epub"))
        .unwrap();

    let mark = add_bookmark(&shelf, "/books/a.epub", 3, 7, "Chapter Four").unwrap();
    assert_eq!(mark.chapter, 3);
    assert_eq!(mark.block, 7);
    assert_eq!(mark.label, "Chapter Four");
    assert!(!mark.id.is_empty(), "the shelf names the mark");

    // A second press on the same page is the same mark, not a second one.
    let again = add_bookmark(&shelf, "/books/a.epub", 3, 7, "Chapter Four").unwrap();
    assert_eq!(again.id, mark.id);
    assert_eq!(bookmarks(&shelf, "/books/a.epub").unwrap().len(), 1);

    // A new shelf over the same file is the book opened again.
    let reopened = shelf_at(shelf.path().to_path_buf()).unwrap();
    let marks = bookmarks(&reopened, "/books/a.epub").unwrap();
    assert_eq!(marks.len(), 1, "the mark is still there");
    assert_eq!(marks[0].block, 7);
    assert_eq!(marks[0].label, "Chapter Four");

    // Taking the mark away reaches the same file too.
    assert!(remove_bookmark(&reopened, &mark.id).unwrap());
    assert_eq!(bookmarks(&shelf, "/books/a.epub").unwrap().len(), 0);
    assert!(!remove_bookmark(&shelf, "no-such-mark").unwrap());
}

#[test]
fn marks_of_two_books_stay_apart() {
    let shelf = shelf("two");
    for path in ["/books/a.epub", "/books/b.epub"] {
        shelf.add_book(Book::new(path, "epub", path)).unwrap();
        add_bookmark(&shelf, path, 0, 1, "Opening").unwrap();
    }
    assert_eq!(bookmarks(&shelf, "/books/a.epub").unwrap().len(), 1);
    assert_eq!(bookmarks(&shelf, "/books/b.epub").unwrap().len(), 1);
    let all = shelf.bookmarks(None).unwrap();
    assert_eq!(all.len(), 2, "the shelf keeps both");
}
