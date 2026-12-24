//! Reading with a real book: Alice is opened, a session is kept, and the shelf
//! adds the sessions up after a fresh open.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use lumcroft_app::{
    book_details, open_file, reading_sessions, save_reading_session, shelf_at, Shelf,
};

fn scratch(name: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let folder = std::env::temp_dir().join(format!("pagefold-reading-{name}-{nanos}"));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("create the folder");
    folder.join("shelf.json")
}

fn alice() -> (PathBuf, lumcroft_core::Document) {
    // The parsed book is the fixture, and the place is the EPUB it came from,
    // so the details screen reads the same file a reader would open.
    let folder =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../apps/desktop/tests/fixtures/books");
    let source = folder.join("alice.epub");
    let text = fs::read_to_string(folder.join("alice.json")).expect("read Alice");
    let document: lumcroft_core::Document = serde_json::from_str(&text).expect("parse Alice");
    (source, document)
}

#[test]
fn alice_sessions_survive_a_fresh_open_and_add_up() {
    let (source, document) = alice();
    let path = scratch("alice");
    let shelf: Shelf = shelf_at(&path).expect("open the shelf");
    let entry = open_file(&shelf, &source, &document).expect("put Alice on the shelf");
    assert_eq!(entry.title, "Alice's Adventures in Wonderland");

    // Alice has real chapters and real words for the details screen.
    let details = book_details(&shelf, &entry.path).expect("read the details");
    assert!(details.words > 20_000, "Alice has a full book of words");
    assert!(details.chapter_words.len() > 1);
    assert_eq!(
        details.chapter_words.iter().sum::<usize>(),
        details.words,
        "every word is in one chapter"
    );

    // Two stretches of reading, as the reader would save them.
    save_reading_session(&shelf, &entry.path, 1_700_000_000, 1_700_000_120, 3, 900)
        .expect("save the first session");
    save_reading_session(&shelf, &entry.path, 1_700_000_300, 1_700_000_390, 2, 600)
        .expect("save the second session");

    let sessions = reading_sessions(&shelf).expect("read the sessions");
    assert_eq!(sessions.len(), 2);
    assert!(sessions.iter().all(|session| session.path == entry.path));
    assert!(sessions
        .iter()
        .all(|session| session.title == "Alice's Adventures in Wonderland"));
    assert_eq!(sessions.iter().map(|session| session.pages).sum::<u32>(), 5);
    assert_eq!(
        sessions.iter().map(|session| session.words).sum::<u32>(),
        1_500
    );
    assert_eq!(
        sessions
            .iter()
            .map(|session| session.end - session.start)
            .sum::<u64>(),
        210
    );

    // A fresh open of the same shelf has the same record.
    let opened_again: Shelf = shelf_at(&path).expect("open the shelf again");
    let again = reading_sessions(&opened_again).expect("read the sessions again");
    assert_eq!(again.len(), 2);
    assert_eq!(again[0].start, 1_700_000_000);
    assert_eq!(again[1].pages, 2);
}
