//! A saved web page keeps the address of its next part, so the reader can go on
//! to the next chapter when the page is opened again from the shelf.

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use pagefold_app::{open_page, open_page_with_next, saved_page, saved_page_next, shelf_at};
use pagefold_core::{Block, Chapter, Document, Metadata, Source, StyledText};

fn scratch(name: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let folder = std::env::temp_dir().join(format!("pagefold-page-{name}-{nanos}"));
    std::fs::create_dir_all(&folder).expect("create the folder");
    folder.join("shelf.json")
}

fn chapter_page(url: &str) -> Document {
    let metadata = Metadata {
        title: Some("Chapter 2080".to_string()),
        source: Some(Source::Url {
            url: url.to_string(),
        }),
        ..Metadata::default()
    };
    let mut document = Document::new(metadata);
    document.chapters = vec![Chapter {
        title: Some("Chapter 2080".to_string()),
        blocks: vec![Block::Paragraph {
            content: StyledText::new("The hall was quiet, and the lantern light fell."),
        }],
    }];
    document
}

#[test]
fn a_saved_page_keeps_its_next_address() {
    let shelf = shelf_at(scratch("kept")).expect("open the shelf");
    let url = "https://novel.example/novel/shadow-slave/chapter-2080";
    let next = "https://novel.example/novel/shadow-slave/chapter-2085";

    open_page_with_next(&shelf, url, &chapter_page(url), Some(next)).expect("save the page");

    assert_eq!(
        saved_page_next(&shelf, url).expect("read the next address"),
        Some(next.to_string())
    );
    assert!(
        saved_page(&shelf, url).expect("read the page").is_some(),
        "the text of the page is still there"
    );
}

#[test]
fn a_page_without_a_next_address_says_nothing() {
    let shelf = shelf_at(scratch("plain")).expect("open the shelf");
    let url = "https://example.com/quiet";

    open_page(&shelf, url, &chapter_page(url)).expect("save the page");

    assert_eq!(
        saved_page_next(&shelf, url).expect("read the next address"),
        None
    );
    assert_eq!(
        saved_page_next(&shelf, "https://example.com/never-saved")
            .expect("read a page that is not there"),
        None
    );
}
