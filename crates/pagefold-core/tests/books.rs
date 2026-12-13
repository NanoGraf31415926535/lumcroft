//! Real books, read from the EPUB files that the desktop reader tests use.
//!
//! Every file is a Project Gutenberg EPUB with no images, in the United States
//! public domain. The sources are named in
//! `apps/desktop/tests/fixtures/books/sources.md`.

use std::path::PathBuf;

use pagefold_core::{parse_path, Block, Chapter, Document};

fn book(name: &str) -> Document {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/tests/fixtures/books")
        .join(name);
    parse_path(&path).unwrap_or_else(|error| panic!("cannot read {}: {error}", path.display()))
}

fn chapter<'a>(document: &'a Document, title: &str) -> &'a Chapter {
    document
        .chapters
        .iter()
        .find(|chapter| chapter.title.as_deref() == Some(title))
        .unwrap_or_else(|| panic!("no chapter named {title}"))
}

fn text(block: &Block) -> String {
    block.plain_text()
}

#[test]
fn alice_opens_with_its_chapters() {
    let document = book("alice.epub");
    assert_eq!(document.chapters.len(), 18);
    assert_eq!(
        document.metadata.title.as_deref(),
        Some("Alice's Adventures in Wonderland")
    );
    let pool = chapter(&document, "CHAPTER II. The Pool of Tears");
    assert_eq!(text(&pool.blocks[0]), "CHAPTER II. The Pool of Tears");
    assert!(text(&pool.blocks[1]).starts_with("“Curiouser and curiouser!”"));
    assert!(pool.blocks.len() > 20);
}

#[test]
fn the_time_machine_opens_with_its_chapters() {
    let document = book("the-time-machine.epub");
    assert_eq!(document.chapters.len(), 22);
    let start = chapter(&document, "I. Introduction");
    assert_eq!(text(&start.blocks[0]), "I. Introduction");
    assert!(text(&start.blocks[1]).starts_with("The Time Traveller"));
}

#[test]
fn pride_and_prejudice_opens_with_its_chapters() {
    let document = book("pride-and-prejudice.epub");
    assert_eq!(document.chapters.len(), 79);
    let first = chapter(&document, "Chapter I.");
    assert_eq!(text(&first.blocks[0]), "Chapter I.");
    assert!(text(&first.blocks[1]).starts_with("IT is a truth universally acknowledged"));
}
