//! The reading screen, driven by scripted keys, with no terminal in sight.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use pagefold_cli::reader::{ui, Key, Reader};
use pagefold_shelf::{Book, Shelf};
use ratatui::style::Modifier;

fn scratch(name: &str) -> (PathBuf, PathBuf) {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let folder = std::env::temp_dir().join(format!("pagefold-read-{name}-{nanos}"));
    std::fs::create_dir_all(&folder).expect("create the folder");
    let shelf = folder.join("shelf.json");
    (folder, shelf)
}

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../pagefold-core/tests/fixtures")
        .join(name)
}

/// Add a book to a new shelf and answer the shelf and the book.
fn shelf_with_book(name: &str) -> (PathBuf, Shelf, Book) {
    let (folder, path) = scratch(name);
    let shelf = Shelf::open(&path).expect("open the shelf");
    let file = fixture("sample.fb2");
    let document = pagefold_core::parse_path(&file).expect("parse the fixture");
    pagefold_app::open_file(&shelf, &file, &document).expect("add the book");
    let book = shelf
        .books()
        .expect("books")
        .into_iter()
        .next()
        .expect("a book");
    (folder, shelf, book)
}

/// A book that fills more than a screen, so a page turn has somewhere to go.
fn long_shelf(name: &str) -> (PathBuf, Shelf, Book) {
    let (folder, path) = scratch(name);
    let shelf = Shelf::open(&path).expect("open the shelf");
    let file = folder.join("long.txt");
    let mut text = String::from("The Long Book\n\nby Ada\n\n");
    for index in 0..60 {
        text.push_str(&format!(
            "Paragraph {index} of the long book talks about the sea and the wind.\n\n"
        ));
    }
    std::fs::write(&file, text).expect("write the book");
    let document = pagefold_core::parse_path(&file).expect("parse the book");
    pagefold_app::open_file(&shelf, &file, &document).expect("add the book");
    let book = shelf
        .books()
        .expect("books")
        .into_iter()
        .next()
        .expect("a book");
    (folder, shelf, book)
}

fn open(shelf: &Shelf, book: &Book) -> Reader {
    let mut reader = Reader::with_book(shelf.clone(), book.clone()).expect("open the book");
    reader.relayout(80, 24);
    reader
}

/// Send keys and answer the last frame as text.
fn feed(reader: &mut Reader, keys: &[Key]) -> String {
    for key in keys {
        if reader.handle(*key) {
            break;
        }
    }
    ui::frame_text(reader, 80, 24)
}

#[test]
fn a_book_opens_with_a_title_a_status_line_and_hints() {
    let (folder, shelf, book) = shelf_with_book("open");
    let reader = open(&shelf, &book);
    let frame = ui::frame_text(&reader, 80, 24);

    assert!(
        frame.contains("Sample FB2"),
        "the title is in the status line"
    );
    assert!(frame.contains('%'), "the share is shown");
    assert!(frame.contains("q quit"), "the keys are under the text");
    assert!(
        reader
            .rows
            .iter()
            .any(|row| row.style.add_modifier.contains(Modifier::BOLD)),
        "a heading is strong"
    );
    assert!(!ui::plain(&reader).is_empty(), "a pipe still gets the text");

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn a_page_turn_moves_the_text_and_saves_the_place() {
    let (folder, shelf, book) = long_shelf("paging");
    let mut reader = open(&shelf, &book);
    let before = reader.top;

    let frame = feed(&mut reader, &[Key::Char(' ')]);
    assert!(reader.top > before, "a page forward");
    assert!(frame.contains('%'));

    let page_top = reader.top;
    feed(&mut reader, &[Key::Char('l')]);
    assert_eq!(reader.top, page_top + 1, "l goes one line forward");
    feed(&mut reader, &[Key::Char('h')]);
    assert_eq!(reader.top, page_top, "h goes one line back");
    feed(&mut reader, &[Key::Char('k')]);
    assert!(reader.top < page_top, "k goes a page back");

    feed(&mut reader, &[Key::Char('q')]);
    assert!(reader.quit, "q quits");
    assert!(
        shelf.position(&book.id).expect("position").is_some(),
        "the place is on the shelf"
    );

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn search_finds_a_word_and_counts_the_hits() {
    let (folder, shelf, book) = long_shelf("search");
    let mut reader = open(&shelf, &book);

    let frame = feed(
        &mut reader,
        &[
            Key::Char('/'),
            Key::Char('w'),
            Key::Char('i'),
            Key::Char('n'),
            Key::Char('d'),
            Key::Enter,
        ],
    );
    let search = reader.search.clone().expect("a search");
    assert!(search.hits.len() > 1, "more than one hit");
    assert_eq!(reader.top, search.hits[0], "the first hit is on screen");
    assert!(frame.contains(&format!("1/{}", search.hits.len())));

    feed(&mut reader, &[Key::Char('n')]);
    assert_eq!(reader.top, search.hits[1], "n goes to the next hit");
    feed(&mut reader, &[Key::Char('N')]);
    assert_eq!(reader.top, search.hits[0], "N goes back");

    let frame = feed(
        &mut reader,
        &[Key::Char('g'), Key::Char('5'), Key::Char('0'), Key::Enter],
    );
    assert!(reader.percent() > 20.0, "g jumps to a share");
    assert!(frame.contains('%'));

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn a_highlight_and_a_note_reach_the_shelf() {
    let (folder, shelf, book) = shelf_with_book("marks");
    let mut reader = open(&shelf, &book);

    let frame = feed(&mut reader, &[Key::Char('3'), Key::Char('m')]);
    assert!(frame.contains("highlight saved"), "the status line says so");
    let highlights = shelf.highlights(Some(&book.id)).expect("highlights");
    assert_eq!(highlights.len(), 1);
    assert_eq!(highlights[0].colour, "green", "3 picks green");

    feed(&mut reader, &[Key::Char('H')]);
    let frame = ui::frame_text(&reader, 80, 24);
    assert!(frame.contains("Highlights"), "the sidebar lists them");
    feed(&mut reader, &[Key::Tab]);

    let frame = feed(
        &mut reader,
        &[Key::Char('a'), Key::Char('h'), Key::Char('i'), Key::Enter],
    );
    assert!(frame.contains("note saved"));
    assert_eq!(shelf.notes(Some(&book.id)).expect("notes").len(), 1);

    feed(&mut reader, &[Key::Char('b')]);
    assert_eq!(shelf.bookmarks(Some(&book.id)).expect("bookmarks").len(), 1);

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn a_theme_a_font_and_a_size_are_kept_for_the_app_too() {
    let (folder, shelf, book) = shelf_with_book("theme");
    let mut reader = open(&shelf, &book);
    assert_eq!(reader.settings.theme, "paper");

    // The second theme in the list is the night version of Paper.
    let frame = feed(&mut reader, &[Key::Char('t'), Key::Char('j'), Key::Enter]);
    assert!(frame.contains("theme night"), "the status line says so");
    assert_eq!(shelf.settings().expect("settings").theme, "night");

    feed(&mut reader, &[Key::Char('f'), Key::Char('j'), Key::Enter]);
    assert_eq!(shelf.settings().expect("settings").font, "sans");

    let before = reader.settings.size;
    feed(&mut reader, &[Key::Char('+')]);
    assert!(reader.settings.size > before, "a bigger size");
    assert_eq!(
        shelf.settings().expect("settings").size,
        reader.settings.size
    );
    let tall = reader.rows.len();
    feed(
        &mut reader,
        &[Key::Char('-'), Key::Char('-'), Key::Char('-')],
    );
    assert!(
        reader.rows.len() <= tall,
        "a smaller size fits more words on a line"
    );

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn quitting_and_reopening_lands_on_the_same_block() {
    let (folder, shelf, book) = shelf_with_book("reopen");
    let mut reader = open(&shelf, &book);
    feed(
        &mut reader,
        &[Key::Char(' '), Key::Char(' '), Key::Char(' ')],
    );
    let place = reader
        .rows
        .get(reader.top)
        .map(|row| (row.chapter, row.block));
    assert!(place.is_some());

    assert!(reader.handle(Key::Char('q')), "q quits");
    assert!(reader.quit);

    let again = open(&shelf, &book);
    assert_eq!(
        again
            .rows
            .get(again.top)
            .map(|row| (row.chapter, row.block)),
        place,
        "the same block is at the top"
    );

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn a_narrow_screen_drops_the_sidebar_and_keeps_the_text() {
    let (folder, shelf, book) = shelf_with_book("narrow");
    let mut reader = open(&shelf, &book);
    feed(&mut reader, &[Key::Tab]);
    assert!(reader.sidebar.is_some());

    reader.relayout(38, 20);
    let frame = ui::frame_text(&reader, 38, 20);
    for line in frame.lines() {
        assert!(
            line.chars().count() <= 38,
            "no line runs past the screen: {line}"
        );
    }
    assert!(frame.contains("Sample"), "the text is still there");

    reader.relayout(120, 30);
    let frame = ui::frame_text(&reader, 120, 30);
    assert!(frame.contains("Contents"), "the sidebar comes back");

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn a_key_that_goes_nowhere_does_not_stop_the_reader() {
    let (folder, shelf, book) = shelf_with_book("keys");
    let mut reader = open(&shelf, &book);
    for key in [Key::Char('z'), Key::Char('9'), Key::F(9), Key::Char('M')] {
        feed(&mut reader, &[key]);
    }
    assert!(!reader.quit, "an unknown key keeps the book open");

    let _ = std::fs::remove_dir_all(&folder);
}
