//! Books from a real folder with real book files, read where they lie.
//!
//! The folder is built in a temp folder for each test. The EPUB and PDF are
//! the real fixture books the app opens; the HTML books are complete,
//! parseable books with their own title, author and chapter text.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use lumcroft_app::{
    add_watched_folder, browse_folder, library, refresh_folders, remove_watched_folder,
    save_position, shelf_at, FolderScanResult, ReadingPosition, FOLDER_MAX_DEPTH,
};

fn workspace(name: &str) -> PathBuf {
    let folder =
        std::env::temp_dir().join(format!("pagefold-folder-{}-{}", name, std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    folder
}

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../lumcroft-core/tests/fixtures")
        .join(name)
}

fn html(title: &str, author: &str, chapter: &str, body: &str) -> String {
    format!(
        "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n\
         <title>{title}</title>\n<meta name=\"author\" content=\"{author}\">\n</head>\n\
         <body>\n<h1>{chapter}</h1>\n<p>{body}</p>\n<h2>Afterword</h2>\n\
         <p>A second chapter after the first.</p>\n</body>\n</html>\n"
    )
}

fn find<'a>(result: &'a FolderScanResult, path: &Path) -> Option<&'a lumcroft_app::LibraryEntry> {
    let text = path.to_string_lossy();
    result.books.iter().find(|entry| entry.path == text)
}

#[test]
fn folder_scan_adds_updates_marks_and_keeps_places() {
    let root = workspace("behaviour");
    let shelf = shelf_at(root.join("shelf.json")).unwrap();
    let books = root.join("Books");
    let nested = books.join("sub");
    std::fs::create_dir_all(&nested).unwrap();

    // Two real books from real files: an EPUB with metadata and a cover, and
    // an HTML book in a subfolder with title and author in the file.
    let epub_path = books.join("sample.epub");
    std::fs::copy(fixture("sample.epub"), &epub_path).unwrap();
    let original_epub = std::fs::read(&epub_path).unwrap();
    let html_path = nested.join("notes.html");
    let html_first = html(
        "Field Notes",
        "Mira Sol",
        "First chapter",
        "Notes from the first season.",
    );
    std::fs::write(&html_path, &html_first).unwrap();

    // First scan: both come in with the facts from their own files.
    let first = add_watched_folder(&shelf, &books.to_string_lossy()).unwrap();
    assert_eq!((first.added, first.updated, first.missing), (2, 0, 0));
    assert!(first.skipped.is_empty(), "skipped: {:?}", first.skipped);
    let epub = find(&first, &epub_path).expect("the EPUB is on the shelf");
    assert_eq!(epub.title, "Sample EPUB");
    assert_eq!(epub.author.as_deref(), Some("Ada Example"));
    assert!(epub.cover.is_some(), "the cover comes from the EPUB file");
    assert!(epub.from_folder && !epub.missing);
    assert!(!epub.id.is_empty(), "each book has a real shelf id");
    let notes = find(&first, &html_path).expect("the subfolder HTML is on the shelf");
    assert_eq!(notes.title, "Field Notes");
    assert_eq!(notes.author.as_deref(), Some("Mira Sol"));
    assert!(notes.from_folder && !notes.missing);
    assert_eq!(first.watched.len(), 1);
    assert_eq!(first.watched[0].book_count, 2);
    assert_eq!(first.watched[0].missing_count, 0);
    assert_eq!(first.watched[0].file_types, vec!["EPUB", "HTML"]);
    assert_eq!(
        first.watched[0].path,
        books.canonicalize().unwrap().to_string_lossy()
    );

    // Changing reader settings keeps the watched folder and its files.
    let reader_settings = lumcroft_app::settings(&shelf).unwrap();
    lumcroft_app::save_settings(&shelf, reader_settings).unwrap();

    // The folder and its books are remembered by a fresh shelf over the file.
    let reopened = shelf_at(root.join("shelf.json")).unwrap();
    let state = lumcroft_app::folder_state(&reopened).unwrap();
    assert_eq!(state.watched.len(), 1);
    assert_eq!(state.watched[0].book_count, 2);

    // Save a reading place in the HTML book before the file changes.
    let notes_id = notes.id.clone();
    save_position(
        &shelf,
        &html_path.to_string_lossy(),
        ReadingPosition::new(1, 2, 0.42),
    )
    .unwrap();

    // Second scan, nothing changed: no new book, no update, and no parse.
    let original_time = std::fs::metadata(&html_path).unwrap().modified().unwrap();
    let changed_same_size = html_first.replace("Field Notes", "Broken File");
    assert_eq!(changed_same_size.len(), html_first.len());
    std::fs::write(&html_path, &changed_same_size).unwrap();
    File::options()
        .write(true)
        .open(&html_path)
        .unwrap()
        .set_modified(original_time)
        .unwrap();
    let second = refresh_folders(&shelf).unwrap();
    assert_eq!((second.added, second.updated, second.missing), (0, 0, 0));
    assert!(second.skipped.is_empty());
    assert_eq!(
        find(&second, &html_path).unwrap().title,
        "Field Notes",
        "an unchanged size and modified time must not be parsed again"
    );
    assert_eq!(
        std::fs::read(&epub_path).unwrap(),
        original_epub,
        "the original EPUB is never changed"
    );

    // A new file in the folder is added.
    let new_path = books.join("new.html");
    std::fs::write(
        &new_path,
        html(
            "A New Book",
            "Grace Writer",
            "One more",
            "A fresh file in the folder.",
        ),
    )
    .unwrap();
    let third = refresh_folders(&shelf).unwrap();
    assert_eq!((third.added, third.updated, third.missing), (1, 0, 0));
    let fresh = find(&third, &new_path).expect("the new file is on the shelf");
    assert_eq!(fresh.title, "A New Book");
    assert_eq!(fresh.author.as_deref(), Some("Grace Writer"));

    // A changed file is parsed again: its title and author follow the file,
    // while the same book id and the saved place stay.
    std::fs::write(
        &html_path,
        html(
            "Field Notes, Revised",
            "Grace Writer",
            "First chapter",
            "Notes from the first season, with a correction and one more line.",
        ),
    )
    .unwrap();
    let fourth = refresh_folders(&shelf).unwrap();
    assert_eq!((fourth.added, fourth.updated, fourth.missing), (0, 1, 0));
    let revised = find(&fourth, &html_path).expect("the changed book stays");
    assert_eq!(revised.id, notes_id);
    assert_eq!(revised.title, "Field Notes, Revised");
    assert_eq!(revised.author.as_deref(), Some("Grace Writer"));
    assert_eq!(revised.position.chapter, 1);
    assert_eq!(revised.position.page, 2);
    assert!((revised.position.percent - 0.42).abs() < 0.001);
    assert!(revised.from_folder && !revised.missing);

    // A deleted file is marked missing. The book, its place and its marks
    // stay on the shelf.
    std::fs::remove_file(&html_path).unwrap();
    let fifth = refresh_folders(&shelf).unwrap();
    assert_eq!((fifth.added, fifth.updated, fifth.missing), (0, 0, 1));
    let gone = find(&fifth, &html_path).expect("the missing book stays on the shelf");
    assert_eq!(gone.id, notes_id);
    assert!(gone.missing && gone.from_folder);
    assert_eq!(gone.position.chapter, 1);
    assert_eq!(gone.position.page, 2);
    assert!((gone.position.percent - 0.42).abs() < 0.001);
    assert_eq!(gone.title, "Field Notes, Revised");
    assert_eq!(fifth.watched[0].missing_count, 1);

    // A file that is still being written (a truncated EPUB) is skipped with
    // a plain reason and leaves no half book. When the full file arrives, the
    // next refresh picks it up.
    let partial_path = books.join("partial.epub");
    let whole_epub = std::fs::read(fixture("sample.epub")).unwrap();
    std::fs::write(&partial_path, &whole_epub[..whole_epub.len() / 2]).unwrap();
    let sixth = refresh_folders(&shelf).unwrap();
    assert_eq!((sixth.added, sixth.updated, sixth.missing), (0, 0, 1));
    let skip = sixth
        .skipped
        .iter()
        .find(|item| item.name == "partial.epub")
        .expect("the half-written file is reported");
    assert!(
        !skip.reason.trim().is_empty() && !skip.reason.to_lowercase().contains("zip"),
        "a plain reason: {}",
        skip.reason
    );
    assert!(
        find(&sixth, &partial_path).is_none(),
        "no half book is made"
    );
    std::fs::write(&partial_path, &whole_epub).unwrap();
    let seventh = refresh_folders(&shelf).unwrap();
    assert_eq!((seventh.added, seventh.updated, seventh.missing), (1, 0, 1));
    let picked = find(&seventh, &partial_path).expect("the full file is added");
    assert_eq!(picked.title, "Sample EPUB");
    assert_eq!(picked.author.as_deref(), Some("Ada Example"));

    // A broken file is skipped with a plain reason and the rest still works.
    let broken_path = books.join("broken.pdf");
    std::fs::write(&broken_path, b"%PDF-1.4\nthis is not a real pdf\n").unwrap();
    let eighth = refresh_folders(&shelf).unwrap();
    assert_eq!((eighth.added, eighth.updated, eighth.missing), (0, 0, 1));
    let broken = eighth
        .skipped
        .iter()
        .find(|item| item.name == "broken.pdf")
        .expect("the broken file is reported");
    assert!(
        broken.reason.contains("damaged or incomplete") && broken.reason.ends_with('.'),
        "a plain reason: {}",
        broken.reason
    );
    assert!(find(&eighth, &broken_path).is_none());
    assert_eq!(eighth.watched[0].book_count, 3);

    // Removing the folder stops the watch and leaves the original files.
    let removed = remove_watched_folder(&shelf, &books.to_string_lossy()).unwrap();
    assert!(removed.watched.is_empty());
    assert!(find(&removed, &epub_path).is_none());
    assert!(epub_path.is_file() && new_path.is_file() && partial_path.is_file());
}

#[test]
fn folder_scan_reads_subfolders_up_to_the_stated_depth() {
    let root = workspace("depth");
    let shelf = shelf_at(root.join("shelf.json")).unwrap();
    let books = root.join("Books");
    let mut deep = books.clone();
    for level in 1..=FOLDER_MAX_DEPTH {
        deep.push(format!("level{level}"));
    }
    std::fs::create_dir_all(&deep).unwrap();
    let inside = deep.join("inside.txt");
    std::fs::write(&inside, "A book inside four folders.\n\nMore words here.\n").unwrap();
    let mut too_deep = deep.join("one-more");
    too_deep.push("outside.txt");
    std::fs::create_dir_all(too_deep.parent().unwrap()).unwrap();
    std::fs::write(&too_deep, "A book one folder too far down.\n").unwrap();
    std::fs::write(books.join("ignored.xyz"), "not a book format\n").unwrap();

    let result = add_watched_folder(&shelf, &books.to_string_lossy()).unwrap();
    assert_eq!(result.added, 1);
    assert_eq!(result.watched[0].book_count, 1);
    assert!(find(&result, &inside).is_some());
    assert!(find(&result, &too_deep).is_none());

    let browse = browse_folder(Some(&books.to_string_lossy())).unwrap();
    assert_eq!(browse.folders.len(), 1);
    assert_eq!(browse.folders[0].name, "level1");
    assert_eq!(
        browse.parent,
        Some(root.canonicalize().unwrap().to_string_lossy().to_string())
    );
}

#[test]
fn five_hundred_books_scan_without_blocking_the_caller() {
    let root = workspace("five-hundred");
    let shelf = shelf_at(root.join("shelf.json")).unwrap();
    let books = root.join("Books");
    std::fs::create_dir_all(&books).unwrap();
    for number in 0..500 {
        let title = format!("Book {number:03}");
        let text = format!(
            "{title}\n\nA short chapter of real text for book number {number}.\n\
             It has a few sentences so the parser has work to do.\n"
        );
        std::fs::write(books.join(format!("Book {number:03}.txt")), text).unwrap();
    }

    let (sender, receiver) = mpsc::channel();
    let scan_shelf = shelf.clone();
    let path_text = books.to_string_lossy().to_string();
    let started = Instant::now();
    std::thread::spawn(move || {
        let result = add_watched_folder(&scan_shelf, &path_text);
        let _ = sender.send(result);
    });

    // The window thread stays free: it keeps ticking while the scan runs.
    let mut ticks = 0u64;
    let mut longest_gap = Duration::ZERO;
    let mut last = Instant::now();
    let result = loop {
        match receiver.try_recv() {
            Ok(result) => break result,
            Err(mpsc::TryRecvError::Empty) => {
                ticks += 1;
                let now = Instant::now();
                longest_gap = longest_gap.max(now.duration_since(last));
                last = now;
                std::thread::sleep(Duration::from_millis(1));
            }
            Err(mpsc::TryRecvError::Disconnected) => panic!("the scan thread stopped"),
        }
    };
    let elapsed = started.elapsed();
    eprintln!(
        "500 book folder scan: {} ms, {} main-thread ticks, longest gap {:?}",
        elapsed.as_millis(),
        ticks,
        longest_gap
    );
    let result = result.unwrap();
    assert_eq!(result.added, 500);
    assert_eq!(result.updated, 0);
    assert_eq!(result.missing, 0);
    assert!(result.skipped.is_empty());
    assert_eq!(result.books.len(), 500);
    assert!(ticks > 0, "the caller kept running while the scan worked");
    assert!(
        result
            .books
            .iter()
            .all(|entry| entry.from_folder && entry.title.starts_with("Book ")),
        "every book came in with its own title"
    );

    let started_again = Instant::now();
    let again = refresh_folders(&shelf).unwrap();
    let unchanged_elapsed = started_again.elapsed();
    eprintln!(
        "500 book unchanged refresh: {} ms",
        unchanged_elapsed.as_millis()
    );
    assert_eq!((again.added, again.updated, again.missing), (0, 0, 0));
    assert_eq!(library(&shelf).unwrap().len(), 500);
}
