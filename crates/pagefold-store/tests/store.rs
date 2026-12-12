use std::path::PathBuf;

use pagefold_store::{
    Alignment, Cover, FontFamily, LibraryEntry, ReadingPosition, Settings, Store, Theme,
};

static COUNTER: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

fn root(name: &str) -> PathBuf {
    let unique = COUNTER.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .subsec_nanos();
    let path = std::env::temp_dir().join(format!(
        "pagefold-store-{name}-{}-{nanos}-{unique}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&path);
    path
}

fn temp_store(name: &str) -> (PathBuf, Store) {
    let path = root(name);
    let store = Store::open(&path).unwrap();
    (path, store)
}

fn entry(path: &str, title: &str) -> LibraryEntry {
    LibraryEntry::new(path, title)
}

#[test]
fn settings_start_at_the_defaults() {
    let (path, store) = temp_store("defaults");
    let settings = store.settings();
    assert_eq!(settings, Settings::default());
    assert_eq!(settings.font_family, FontFamily::Serif);
    assert_eq!(settings.theme, Theme::Light);
    assert_eq!(settings.alignment, Alignment::Justified);
    assert!(!settings.page_turn_sound);
    assert!(!settings.spread);
    let _ = std::fs::remove_dir_all(path);
}

#[test]
fn settings_round_trip() {
    let (path, store) = temp_store("settings");

    let mut settings = Settings {
        font_family: FontFamily::Mono,
        font_size: 22.0,
        line_height: 1.9,
        text_width: 520,
        page_margin: 72,
        alignment: Alignment::Left,
        hyphenation: false,
        paragraph_indent: false,
        theme: Theme::Black,
        spread: true,
        animation_ms: 500,
        reduced_motion: true,
        page_turn_sound: true,
        ..Settings::default()
    };
    settings.version = pagefold_store::SETTINGS_VERSION;
    store.save_settings(&settings).unwrap();

    let reopened = Store::open(&path).unwrap();
    assert_eq!(reopened.settings(), settings);
    let _ = std::fs::remove_dir_all(path);
}

#[test]
fn settings_are_clamped_to_a_usable_range() {
    let (path, store) = temp_store("clamped");
    let settings = Settings {
        font_size: 400.0,
        line_height: 0.2,
        animation_ms: 99_000,
        text_width: 5,
        ..Settings::default()
    };
    store.save_settings(&settings).unwrap();

    let saved = store.settings();
    assert!(saved.font_size <= 34.0);
    assert!(saved.line_height >= 1.2);
    assert!(saved.animation_ms <= 1200);
    assert_eq!(saved.text_width, 320);
    let _ = std::fs::remove_dir_all(path);
}

#[test]
fn broken_settings_file_falls_back_to_the_defaults() {
    let (path, store) = temp_store("broken");
    std::fs::write(path.join("settings.json"), b"not json").unwrap();
    assert_eq!(store.settings(), Settings::default());
    let _ = std::fs::remove_dir_all(path);
}

#[test]
fn reading_position_round_trip() {
    let (path, store) = temp_store("position");
    let book = entry("/books/sample.epub", "Sample");

    assert_eq!(
        store.position(book.path.as_str()),
        ReadingPosition::default()
    );

    store.record_open(book.clone()).unwrap();
    store
        .save_position(book.path.as_str(), ReadingPosition::new(3, 7, 0.42))
        .unwrap();

    let reopened = Store::open(&path).unwrap();
    let saved = reopened.position(book.path.as_str());
    assert_eq!(saved.chapter, 3);
    assert_eq!(saved.page, 7);
    assert!((saved.percent - 0.42).abs() < f32::EPSILON);
    let _ = std::fs::remove_dir_all(path);
}

#[test]
fn library_lists_books_newest_first() {
    let (path, store) = temp_store("library");

    let mut first = entry("/books/one.epub", "One");
    first.author = Some("Ada".to_string());
    first.added_at = 10;
    store.record_open(first).unwrap();

    let mut second = entry("/books/two.pdf", "Two");
    second.added_at = 5;
    store.record_open(second).unwrap();

    let books = store.library();
    assert_eq!(books.len(), 2);
    assert_eq!(books[0].title, "Two");
    assert_eq!(books[1].title, "One");
    assert_eq!(books[1].author.as_deref(), Some("Ada"));
    let _ = std::fs::remove_dir_all(path);
}

#[test]
fn opening_a_known_book_keeps_its_first_added_time_and_position() {
    let (path, store) = temp_store("reopen");

    let mut first = entry("/books/one.epub", "One");
    first.added_at = 100;
    store.record_open(first).unwrap();
    store
        .save_position("/books/one.epub", ReadingPosition::new(2, 4, 0.5))
        .unwrap();

    let mut again = entry("/books/one.epub", "One, renamed");
    again.added_at = 999;
    store.record_open(again).unwrap();

    let books = store.library();
    assert_eq!(books.len(), 1);
    assert_eq!(books[0].title, "One, renamed");
    assert_eq!(books[0].position.chapter, 2);
    assert_eq!(books[0].position.page, 4);
    let _ = std::fs::remove_dir_all(path);
}

#[test]
fn remove_and_clear_empty_the_library() {
    let (path, store) = temp_store("remove");
    store.record_open(entry("/books/one.epub", "One")).unwrap();
    store.record_open(entry("/books/two.epub", "Two")).unwrap();

    let left = store.remove_book("/books/one.epub").unwrap();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].title, "Two");

    store.clear_library().unwrap();
    assert!(store.library().is_empty());
    let _ = std::fs::remove_dir_all(path);
}

#[test]
fn library_survives_a_restart() {
    let (path, store) = temp_store("restart");
    let mut book = entry("/books/one.epub", "One");
    book.cover = Cover::new("image/png", "iVBORw0KGgo=");
    store.record_open(book).unwrap();

    let reopened = Store::open(&path).unwrap();
    let books = reopened.library();
    assert_eq!(books.len(), 1);
    assert_eq!(books[0].cover.as_ref().unwrap().media_type, "image/png");
    let _ = std::fs::remove_dir_all(path);
}

#[test]
fn large_covers_are_not_stored() {
    let big = "A".repeat(pagefold_store::MAX_LIBRARY_COVER_BYTES / 3 * 4 + 8);
    assert!(Cover::new("image/png", big).is_none());
    assert!(Cover::new("image/png", "").is_none());
}
