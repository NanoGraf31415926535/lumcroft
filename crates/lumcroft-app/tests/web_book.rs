//! A saved web book keeps one shelf entry. The chapters of one story go into
//! that entry, in chapter order, and the next chapter joins the book instead of
//! making a second entry with the same name.
//!
//! The pages are the captured Shadow Slave chapters 2080 and 2081 of
//! novelphoenix.com, with the first blocks of each chapter.

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use lumcroft_app::{book_document, book_next, library, open_web_page, saved_page, shelf_at};
use lumcroft_core::{Block, Chapter, Document, Metadata, Source, StyledText};

const CHAPTER_2080: &str = "https://novelphoenix.com/novel/shadow-slave/chapter-2080";
const CHAPTER_2081: &str = "https://novelphoenix.com/novel/shadow-slave/chapter-2081";
const CHAPTER_2082: &str = "https://novelphoenix.com/novel/shadow-slave/chapter-2082";

fn scratch(name: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let folder = std::env::temp_dir().join(format!("pagefold-book-{name}-{nanos}"));
    std::fs::create_dir_all(&folder).expect("create the folder");
    folder.join("shelf.json")
}

fn page(text: &str) -> Document {
    serde_json::from_str(text).expect("read the captured page")
}

#[test]
fn the_next_chapter_joins_the_book_instead_of_making_a_second_entry() {
    let shelf = shelf_at(scratch("join")).expect("open the shelf");
    let chapter_2080 = page(include_str!("fixtures/shadow-2080.json"));
    let chapter_2081 = page(include_str!("fixtures/shadow-2081.json"));

    // Chapter 2080 is saved, and the page says where the story goes on.
    let first = open_web_page(&shelf, CHAPTER_2080, &chapter_2080, Some(CHAPTER_2081))
        .expect("save chapter 2080");
    assert_eq!(first.entry.path, CHAPTER_2080);
    assert_eq!(first.chapter, 0);
    assert_eq!(library(&shelf).expect("read the library").len(), 1);

    // Next chapter brings 2081 in. It joins the book it belongs to.
    let second = open_web_page(&shelf, CHAPTER_2081, &chapter_2081, Some(CHAPTER_2082))
        .expect("save chapter 2081");
    let entries = library(&shelf).expect("read the library");
    assert_eq!(entries.len(), 1, "one Shadow Slave on the shelf, not two");
    assert_eq!(
        entries[0].path, CHAPTER_2080,
        "the entry keeps the place of the book"
    );
    assert_eq!(second.entry.path, CHAPTER_2080);
    assert_eq!(
        second.chapter, 2,
        "the new chapter comes after the two chapters of the page before it"
    );

    // The book holds both chapters, in chapter order.
    let whole = book_document(&shelf, CHAPTER_2080)
        .expect("read the book")
        .expect("the book is there");
    let titles: Vec<String> = whole
        .chapters
        .iter()
        .map(|chapter| chapter.title.clone().unwrap_or_default())
        .collect();
    assert_eq!(titles.len(), 4, "two chapters of each page");
    assert!(titles[1].contains("2080"), "{:?}", titles);
    assert!(titles[3].contains("2081"), "{:?}", titles);

    // The way on is the way on from the last chapter, not from the first.
    assert_eq!(
        book_next(&shelf, CHAPTER_2080).expect("read the next address"),
        Some(CHAPTER_2082.to_string())
    );
}

#[test]
fn a_numeric_chapter_address_joins_the_book() {
    let shelf = shelf_at(scratch("numeric")).expect("open the shelf");
    let chapter = page(include_str!("fixtures/shadow-2080.json"));
    let first = "https://example.com/novel/story/2081";
    let second = "https://example.com/novel/story/2082/?page=2";

    // The first chapter is saved without a link to the next one, so only the
    // address can tell the app that the second chapter is the same story.
    open_web_page(&shelf, first, &chapter, None).expect("save chapter 2081");
    open_web_page(&shelf, second, &chapter, None).expect("save chapter 2082");

    let entries = library(&shelf).expect("read the library");
    assert_eq!(entries.len(), 1, "one story, not two");
    assert_eq!(entries[0].path, first, "the entry keeps the first chapter");

    let whole = book_document(&shelf, first)
        .expect("read the book")
        .expect("the book is there");
    assert_eq!(whole.chapters.len(), 4, "both chapters are in the one book");
}

#[test]
fn a_saved_chapter_keeps_the_title_that_was_read() {
    let shelf = shelf_at(scratch("titles")).expect("open the shelf");
    let chapter: Document = serde_json::from_value(serde_json::json!({
        "schema_version": 2,
        "metadata": {
            "title": "Chapter 2081 - Shadow Slave - Novel Phoenix",
            "author": null,
            "language": null,
            "source": null,
            "cover": null
        },
        "chapters": [{
            "title": "Shadow Slave - Chapter 2081 - Fragments of War (18)",
            "blocks": [{
                "type": "paragraph",
                "content": { "text": "Sunny hesitated.", "spans": [] }
            }]
        }]
    }))
    .expect("read the chapter");

    let opened = open_web_page(&shelf, CHAPTER_2081, &chapter, None).expect("save the chapter");
    assert_eq!(
        opened.document.chapters[0].title.as_deref(),
        Some("Shadow Slave - Chapter 2081 - Fragments of War (18)"),
        "the title of the page is kept when the chapter is read again"
    );

    let whole = book_document(&shelf, CHAPTER_2081)
        .expect("read the book")
        .expect("the book is there");
    assert_eq!(
        whole.chapters[0].title.as_deref(),
        Some("Shadow Slave - Chapter 2081 - Fragments of War (18)"),
        "the title stays with the saved chapter"
    );
}

#[test]
fn a_chapter_of_another_site_is_its_own_book() {
    let shelf = shelf_at(scratch("other-site")).expect("open the shelf");
    let chapter_2080 = page(include_str!("fixtures/shadow-2080.json"));

    open_web_page(&shelf, CHAPTER_2080, &chapter_2080, None).expect("save chapter 2080");
    open_web_page(
        &shelf,
        "https://another.example/novel/shadow-slave/chapter-2081",
        &chapter_2080,
        None,
    )
    .expect("save a chapter of another site");

    assert_eq!(
        library(&shelf).expect("read the library").len(),
        2,
        "a chapter of another site is not the same story"
    );
}

#[test]
fn a_saved_page_keeps_its_author_site_and_date_and_updates_in_place() {
    let shelf = shelf_at(scratch("browser-save")).expect("open the shelf");
    let url = "https://jvns.ca/blog/2024/02/16/popular-git-config-options/";
    let make = |text: &str| {
        let metadata = Metadata {
            title: Some("Popular git config options".to_string()),
            author: Some("Julia Evans".to_string()),
            site: Some("Julia Evans".to_string()),
            published: Some("2024-02-16T10:42:27".to_string()),
            language: Some("en".to_string()),
            source: Some(Source::Url {
                url: url.to_string(),
            }),
            ..Metadata::default()
        };
        let mut document = Document::new(metadata);
        document.chapters = vec![Chapter {
            title: Some("Popular git config options".to_string()),
            blocks: vec![Block::Paragraph {
                content: StyledText::new(text),
            }],
        }];
        document
    };

    open_web_page(&shelf, url, &make("First copy of the page."), None).expect("save the page");
    let opened = open_web_page(&shelf, url, &make("Updated copy of the page."), None)
        .expect("save the page again");
    assert_eq!(opened.entry.title, "Popular git config options");
    assert_eq!(opened.entry.author.as_deref(), Some("Julia Evans"));
    assert_eq!(library(&shelf).expect("read the library").len(), 1);

    let page = saved_page(&shelf, url)
        .expect("read the saved page")
        .expect("the saved page is there");
    assert_eq!(page.metadata.author.as_deref(), Some("Julia Evans"));
    assert_eq!(page.metadata.site.as_deref(), Some("Julia Evans"));
    assert_eq!(
        page.metadata.published.as_deref(),
        Some("2024-02-16T10:42:27")
    );
    assert!(page.plain_text().contains("Updated copy of the page."));

    let whole = book_document(&shelf, url)
        .expect("read the book")
        .expect("the book is there");
    assert_eq!(whole.metadata.author.as_deref(), Some("Julia Evans"));
    assert_eq!(whole.metadata.site.as_deref(), Some("Julia Evans"));
    assert_eq!(
        whole.metadata.published.as_deref(),
        Some("2024-02-16T10:42:27")
    );
    assert!(whole.plain_text().contains("Updated copy of the page."));
}

#[test]
fn a_chapter_without_a_site_is_not_added_to_the_library() {
    let shelf = shelf_at(scratch("no-site")).expect("open the shelf");
    let chapter = page(include_str!("fixtures/shadow-2080.json"));

    let opened = open_web_page(&shelf, "chapter-2080", &chapter, None)
        .expect("read the page without a site");

    assert!(
        opened.notice.is_some(),
        "the reader says why the page is not in the library"
    );
    assert_eq!(
        library(&shelf).expect("read the library").len(),
        0,
        "a page that cannot join a book adds nothing"
    );
}
