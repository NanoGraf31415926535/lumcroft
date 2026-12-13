use std::cell::RefCell;

use pagefold_core::{Block, Document};
use pagefold_web::{
    load_flow_with_options, load_with, to_document, FetchedPage, Options, PageSource, WebError,
};
use url::Url;

const BLOG: &str = include_str!("fixtures/blog.html");
const NOISY: &str = include_str!("fixtures/noisy.html");
const RELATIVE: &str = include_str!("fixtures/relative.html");
const PART1: &str = include_str!("fixtures/part1.html");
const PART2: &str = include_str!("fixtures/part2.html");

/// A 1x1 PNG.
const PNG: &[u8] = &[
    0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xDE, 0x00, 0x00, 0x00, 0x16, 0x49, 0x44, 0x41, 0x54, 0x78, 0xDA, 0x63, 0x58, 0x60, 0xA3, 0x41,
    0x12, 0x62, 0x18, 0xD5, 0x30, 0xAA, 0x61, 0xF8, 0x6A, 0x00, 0x00, 0xB2, 0x62, 0x04, 0x10, 0xA3,
    0xBB, 0x09, 0xF1, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
];

struct FixtureSource {
    pages: Vec<(&'static str, &'static str)>,
    fetched: RefCell<Vec<String>>,
}

impl FixtureSource {
    fn new(pages: Vec<(&'static str, &'static str)>) -> Self {
        Self {
            pages,
            fetched: RefCell::new(Vec::new()),
        }
    }
}

impl PageSource for FixtureSource {
    fn page(&self, url: &Url) -> Result<FetchedPage, WebError> {
        self.fetched.borrow_mut().push(url.to_string());
        for (page_url, html) in &self.pages {
            if url.as_str() == *page_url {
                return Ok(FetchedPage {
                    url: url.clone(),
                    html: (*html).to_string(),
                    content_type: Some("text/html; charset=utf-8".to_string()),
                });
            }
        }
        Err(WebError::Status {
            url: url.to_string(),
            status: 404,
        })
    }

    fn image(&self, url: &Url) -> Result<Vec<u8>, WebError> {
        if url.path() == "/posts/img/photo.png" {
            return Ok(PNG.to_vec());
        }
        Err(WebError::Connection {
            host: "cdn.example.com".to_string(),
            message: "no connection to the site".to_string(),
        })
    }
}

fn plain(document: &Document) -> String {
    document.plain_text()
}

fn image_blocks(document: &Document) -> Vec<&pagefold_core::ImageAsset> {
    document
        .chapters
        .iter()
        .flat_map(|chapter| chapter.blocks.iter())
        .filter_map(|block| match block {
            Block::Image(image) => Some(image),
            _ => None,
        })
        .collect()
}

#[test]
fn a_blog_post_keeps_text_and_starts_chapters_at_headings() {
    let document = to_document(BLOG, "https://fieldnotes.example/2026/quiet").unwrap();

    assert_eq!(document.metadata.title.as_deref(), Some("A quiet morning"));
    assert_eq!(document.metadata.author.as_deref(), Some("Field Notes"));
    assert_eq!(document.metadata.language.as_deref(), Some("en"));
    assert_eq!(
        document.metadata.source,
        Some(pagefold_core::Source::Url {
            url: "https://fieldnotes.example/2026/quiet".to_string()
        })
    );
    assert_eq!(
        document
            .chapters
            .iter()
            .map(|chapter| chapter.title.as_deref().unwrap_or(""))
            .collect::<Vec<_>>(),
        vec!["A quiet morning", "A second thought"]
    );

    let text = plain(&document);
    assert!(text.contains("The kettle was already warm"));
    assert!(text.contains("I walked to the end of the lane"));
    assert!(text.contains("Tea, then toast"));
    assert!(text.contains("A calm morning is a small gift."));
}

#[test]
fn navigation_ads_comments_and_cookie_banners_are_dropped() {
    let document = to_document(NOISY, "https://city.example/walk").unwrap();
    let text = plain(&document);

    assert!(text.contains("I left the office at six"));
    assert!(text.contains("I bought a loaf and carried it home"));

    for dropped in [
        "Advertisement",
        "Accept all cookies",
        "Share on social",
        "Comments: twelve people",
        "Subscribe to our newsletter",
        "Popular posts you may have missed",
        "Copyright City Diary",
        "Archive",
    ] {
        assert!(!text.contains(dropped), "kept page furniture: {dropped}");
    }
}

#[test]
fn relative_links_and_images_become_absolute() {
    let document = to_document(RELATIVE, "https://example.com/posts/quiet.html").unwrap();
    assert_eq!(document.metadata.language.as_deref(), Some("en"));

    let mut hrefs: Vec<String> = Vec::new();
    for chapter in &document.chapters {
        for block in &chapter.blocks {
            let Block::Paragraph { content } = block else {
                continue;
            };
            for span in &content.spans {
                if let pagefold_core::Style::Link { href } = &span.style {
                    hrefs.push(href.clone());
                }
            }
        }
    }
    assert!(hrefs.contains(&"https://example.com/about".to_string()));
    assert!(hrefs.contains(&"https://example.com/maps/river.html".to_string()));
    assert!(hrefs.contains(&"https://example.com/".to_string()));

    let images = image_blocks(&document);
    assert_eq!(images.len(), 2);
    assert_eq!(
        images[0].src,
        "https://example.com/posts/img/photo.png".to_string()
    );
    assert_eq!(images[0].media_type.as_deref(), Some("image/png"));
    assert_eq!(
        images[1].src,
        "https://cdn.example.com/wide.jpg".to_string()
    );
    assert_eq!(images[1].media_type.as_deref(), Some("image/jpeg"));
}

#[test]
fn a_next_page_link_joins_the_parts() {
    let source = FixtureSource::new(vec![
        ("https://story.example/story/1", PART1),
        ("https://story.example/story/2", PART2),
    ]);
    let document = load_with("https://story.example/story/1", &source).unwrap();

    let text = plain(&document);
    assert!(text.contains("starts in a small town"));
    assert!(text.contains("when the harbour wall was repaired"));
    assert_eq!(source.fetched.borrow().len(), 2);
    assert!(document.metadata.fetched_at.is_some());
    assert_eq!(document.metadata.author.as_deref(), Some("Long Read"));
    assert!(document
        .chapters
        .iter()
        .any(|chapter| chapter.title.as_deref() == Some("The second part")));
}

#[test]
fn a_failed_image_keeps_a_placeholder() {
    let source = FixtureSource::new(vec![("https://example.com/posts/quiet.html", RELATIVE)]);
    let document = load_with("https://example.com/posts/quiet.html", &source).unwrap();
    let images = image_blocks(&document);

    assert!(
        images[0].data_base64.is_some(),
        "the local image is embedded"
    );
    assert!(images[1].data_base64.is_none(), "the remote image fails");
    assert!(images[1]
        .note
        .as_deref()
        .unwrap_or("")
        .contains("could not be downloaded"));
    assert_eq!(images[1].alt.as_deref(), Some("A wider view"));
    assert!(document.metadata.cover.is_some());
}

#[test]
fn a_data_url_image_is_embedded() {
    let html = r#"
        <html lang="en"><head><title>Small page</title></head><body><article>
        <h1>Small page</h1>
        <p>This page has one small picture and enough words to be read as an article by the reader.</p>
        <img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC" alt="dot">
        </article></body></html>
    "#;
    let document = to_document(html, "https://example.com/dot").unwrap();
    let images = image_blocks(&document);
    assert_eq!(images.len(), 1);
    assert_eq!(images[0].src, "embedded image");
    assert_eq!(images[0].media_type.as_deref(), Some("image/png"));
}

#[test]
fn a_word_count_stub_is_not_part_of_the_title() {
    let html = r#"
        <html lang="en"><head><title>Chapter 2080</title></head><body><article>
        <h1><a class="booktitle" href="/novel/shadow-slave">Shadow Slave</a>
        <span class="chapter-title">Chapter 2080 - 2080: Fragments of War (17)</span>
        <p class="words">[ ... words ]</p></h1>
        <p>This chapter has enough words to be read as an article by the reader, and the
        title above holds a word count that a script on the site would fill in.</p>
        </article></body></html>
    "#;
    let document = to_document(
        html,
        "https://novelphoenix.com/novel/shadow-slave/chapter-2080",
    )
    .unwrap();
    let title = document.chapters[0].title.clone().unwrap_or_default();

    assert!(
        !title.to_ascii_lowercase().contains("words"),
        "the empty stub is left out: {title}"
    );
    assert!(
        title.contains("Fragments of War (17)"),
        "the real title stays: {title}"
    );
}

#[test]
fn a_real_word_count_stays_in_the_title() {
    let html = r#"
        <html lang="en"><head><title>Chapter 2080</title></head><body><article>
        <h1>Chapter 2080 <span class="words">[ 1,166 words ]</span></h1>
        <p>This chapter has enough words to be read as an article by the reader,
        and the count in the title is a real number from the page.</p>
        </article></body></html>
    "#;
    let document = to_document(
        html,
        "https://novelphoenix.com/novel/shadow-slave/chapter-2080",
    )
    .unwrap();
    let title = document.chapters[0].title.clone().unwrap_or_default();

    assert!(title.contains("1,166 words"), "a real count stays: {title}");
}

#[test]
fn a_page_without_text_is_not_readable() {
    let error = to_document(
        "<html><body><nav>Menu</nav></body></html>",
        "https://example.com",
    )
    .unwrap_err();
    assert!(matches!(error, WebError::NotReadable { .. }));
    assert!(error.to_string().contains("not readable"));
}

#[test]
fn the_reader_service_is_never_called_for_a_test_source() {
    // The switch is on, the page is short, and the address is public. The
    // source is not the network, so no request leaves the machine and the
    // local text stays.
    let source = FixtureSource::new(vec![("https://example.com/posts/quiet.html", RELATIVE)]);
    let flow = load_flow_with_options(
        "https://example.com/posts/quiet.html",
        &source,
        Options::new(true),
    )
    .unwrap();
    assert!(flow.document.plain_text().contains("I keep coming back"));
    assert!(flow.document.metadata.read_via.is_none());
    assert_eq!(source.fetched.borrow().len(), 1, "one local fetch, no more");
}

#[test]
fn a_bad_address_is_rejected() {
    let error = load_with("ftp://example.com/file", &FixtureSource::new(Vec::new())).unwrap_err();
    assert!(matches!(error, WebError::UnsupportedScheme));
}

#[test]
fn a_missing_scheme_is_filled_in() {
    let source = FixtureSource::new(vec![("https://fieldnotes.example/2026/quiet", BLOG)]);
    let document = load_with("fieldnotes.example/2026/quiet", &source).unwrap();
    assert_eq!(document.metadata.title.as_deref(), Some("A quiet morning"));
}

/// Needs the internet, so CI skips it.
#[test]
#[ignore]
fn fetches_a_real_page() {
    let document = pagefold_web::load("https://example.com/").unwrap();
    assert!(!document.chapters.is_empty());
}
