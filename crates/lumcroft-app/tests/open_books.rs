//! A book on the shelf opens with its first page of text.
//!
//! The window parses the file or reads the saved page, then asks the shelf for
//! the book. These tests walk that same road, so a book that reaches the reader
//! without words fails here first.

use std::path::{Path, PathBuf};

use lumcroft_app::{
    library, open_file, open_page_with_next, saved_page, saved_page_next, shelf_at, Shelf,
};

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../lumcroft-core/tests/fixtures")
        .join(name)
}

fn shelf(name: &str) -> Shelf {
    let folder = std::env::temp_dir().join(format!("pagefold-open-{name}"));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    shelf_at(folder.join("shelf.json")).unwrap()
}

#[test]
fn every_kind_of_book_opens_with_its_first_page_of_text() {
    for name in ["sample.txt", "sample.md", "sample.epub", "sample.pdf"] {
        let shelf = shelf(&name.replace('.', "-"));
        let path = fixture(name);
        let document = lumcroft_core::parse_path(&path).unwrap();
        let entry = open_file(&shelf, &path, &document).unwrap();

        let first = document
            .chapters
            .first()
            .unwrap_or_else(|| panic!("{name} has no chapter"));
        assert!(
            !first.blocks.is_empty(),
            "{name} has no text in its first chapter"
        );
        assert_eq!(entry.position.chapter, 0, "{name} must start at chapter 1");
        assert_eq!(entry.position.page, 0, "{name} must start at page 1");
        assert_eq!(entry.position.percent, 0.0, "{name} must start at 0%");
    }
}

#[test]
fn a_book_keeps_the_author_its_file_names() {
    let shelf = shelf("author-file");
    let path = fixture("sample.epub");
    let document = lumcroft_core::parse_path(&path).unwrap();
    let entry = open_file(&shelf, &path, &document).unwrap();

    assert_eq!(entry.author.as_deref(), Some("Ada Example"));
    assert_eq!(
        library(&shelf).unwrap()[0].author.as_deref(),
        Some("Ada Example")
    );
}

#[test]
fn a_web_book_keeps_the_author_its_page_names() {
    let shelf = shelf("author-web");
    let url = "https://example.com/book/chapter-1";
    let document = lumcroft_core::parse_path(&fixture("sample.html")).unwrap();
    let entry = open_page_with_next(&shelf, url, &document, None).unwrap();

    assert_eq!(entry.author.as_deref(), Some("Ada Example"));
    assert_eq!(
        library(&shelf).unwrap()[0].author.as_deref(),
        Some("Ada Example")
    );
}

#[test]
fn a_saved_page_opens_again_with_its_text_and_its_next_address() {
    let shelf = shelf("web");
    let url = "https://novelphoenix.com/novel/shadow-slave/chapter-2080";
    let next = "https://novelphoenix.com/novel/shadow-slave/chapter-2081";
    let document = lumcroft_core::parse_path(&fixture("sample.md")).unwrap();

    open_page_with_next(&shelf, url, &document, Some(next)).unwrap();

    // The window reads the address before it saves the page again, so a second
    // open does not lose the way on.
    let kept = saved_page_next(&shelf, url).unwrap();
    assert_eq!(kept.as_deref(), Some(next));

    let again = saved_page(&shelf, url)
        .unwrap()
        .expect("the saved page must come back");
    assert!(
        again
            .chapters
            .iter()
            .any(|chapter| !chapter.blocks.is_empty()),
        "the saved page must come back with text"
    );

    open_page_with_next(&shelf, url, &again, kept.as_deref()).unwrap();
    assert_eq!(
        saved_page_next(&shelf, url).unwrap().as_deref(),
        Some(next),
        "the next address must still be there after a second open"
    );
}

#[test]
fn a_page_saved_before_the_next_address_still_has_its_text() {
    // A page from a shelf that was written before the next address existed.
    let raw = r#"{
        "id": "page-1",
        "url": "https://example.com/chapter-1",
        "title": "Chapter 1",
        "blocks": [{"type": "paragraph", "content": {"text": "One line.", "spans": []}}],
        "saved_at": 1
    }"#;

    let page: lumcroft_app::SavedPage = serde_json::from_str(raw).unwrap();

    assert!(page.next.is_none());
    assert_eq!(page.blocks.len(), 1);
}
