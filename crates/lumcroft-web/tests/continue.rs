//! A chapter book says where it goes on, so the reader can fetch the next part
//! without a pasted link.

use std::cell::RefCell;

use lumcroft_web::{load_flow_with, FetchedPage, PageSource, WebError};
use url::Url;

/// Serves a chapter of a story, with the link that the page shows at its end.
struct Chapters {
    last: u32,
    fetched: RefCell<Vec<String>>,
}

impl Chapters {
    fn new(last: u32) -> Self {
        Self {
            last,
            fetched: RefCell::new(Vec::new()),
        }
    }

    fn html(&self, number: u32) -> String {
        let words = "word ".repeat(80);
        let link = if number < self.last {
            format!(
                r#"<a class="chapter-nav" href="/novel/shadow-slave/chapter-{}">Next Chapter &raquo;</a>"#,
                number + 1
            )
        } else {
            String::new()
        };
        format!(
            r#"<html lang="en"><head><title>Chapter {number}</title></head>
            <body><main><article><h1>Chapter {number}</h1><p>{words}</p></article>{link}</main></body></html>"#
        )
    }
}

impl PageSource for Chapters {
    fn page(&self, url: &Url) -> Result<FetchedPage, WebError> {
        self.fetched.borrow_mut().push(url.to_string());
        let number = url
            .path()
            .rsplit('-')
            .next()
            .and_then(|value| value.parse::<u32>().ok())
            .unwrap_or(1);
        Ok(FetchedPage {
            url: url.clone(),
            html: self.html(number),
            content_type: Some("text/html; charset=utf-8".to_string()),
        })
    }

    fn image(&self, url: &Url) -> Result<Vec<u8>, WebError> {
        Err(WebError::Connection {
            host: url.host_str().unwrap_or("").to_string(),
            message: "no image in this test".to_string(),
        })
    }
}

#[test]
fn the_book_says_where_it_goes_on() {
    let source = Chapters::new(8);
    let flow = load_flow_with(
        "https://novel.example/novel/shadow-slave/chapter-1",
        &source,
    )
    .unwrap();

    assert_eq!(flow.document.chapters.len(), 1, "one fetch is one chapter");
    assert_eq!(source.fetched.borrow().len(), 1);
    assert_eq!(
        flow.next.as_deref(),
        Some("https://novel.example/novel/shadow-slave/chapter-2"),
        "the next chapter is offered, not downloaded"
    );
}

/// A chapter page with a list of later chapters at the top. The list is what a
/// reader must not follow: the link at the end of the text is the next one.
struct TopList;

impl PageSource for TopList {
    fn page(&self, url: &Url) -> Result<FetchedPage, WebError> {
        let words = "word ".repeat(80);
        let html = format!(
            r#"<html lang="en"><head><title>Chapter 2080</title></head><body>
            <nav class="latest">
              <a rel="next" href="/novel/shadow-slave/chapter-2085">Next</a>
            </nav>
            <main><article><h1>Chapter 2080</h1><p>{words}</p>
              <p><a rel="next" class="nextchap" href="/novel/shadow-slave/chapter-2081">Next Chapter &raquo;</a></p>
            </article></main></body></html>"#
        );
        Ok(FetchedPage {
            url: url.clone(),
            html,
            content_type: Some("text/html; charset=utf-8".to_string()),
        })
    }

    fn image(&self, url: &Url) -> Result<Vec<u8>, WebError> {
        Err(WebError::Connection {
            host: url.host_str().unwrap_or("").to_string(),
            message: "no image in this test".to_string(),
        })
    }
}

#[test]
fn a_next_chapter_link_does_not_jump_five_chapters_ahead() {
    // The old join loop followed the next chapter five times, so the reader
    // offered chapter 2085 from chapter 2080.
    let source = Chapters::new(3000);
    let flow = load_flow_with(
        "https://novel.example/novel/shadow-slave/chapter-2080",
        &source,
    )
    .unwrap();

    assert_eq!(flow.document.chapters.len(), 1);
    assert_eq!(
        flow.next.as_deref(),
        Some("https://novel.example/novel/shadow-slave/chapter-2081")
    );
}

#[test]
fn a_top_list_does_not_win_over_the_chapter_that_follows() {
    let flow = load_flow_with(
        "https://novel.example/novel/shadow-slave/chapter-2080",
        &TopList,
    )
    .unwrap();

    assert_eq!(
        flow.next.as_deref(),
        Some("https://novel.example/novel/shadow-slave/chapter-2081"),
        "the chapter one number on wins, not the later one in the top list"
    );
}

#[test]
fn the_last_part_offers_nothing() {
    let source = Chapters::new(8);
    let flow = load_flow_with(
        "https://novel.example/novel/shadow-slave/chapter-8",
        &source,
    )
    .unwrap();

    assert_eq!(flow.document.chapters.len(), 1);
    assert_eq!(flow.next, None);
}

/// A page whose head says `rel="next"` points at a later chapter. That link is
/// not another part of this chapter, so it must not be joined into it.
struct HeadNext;

impl PageSource for HeadNext {
    fn page(&self, url: &Url) -> Result<FetchedPage, WebError> {
        let words = "word ".repeat(80);
        let html = format!(
            r#"<html lang="en"><head><title>Chapter 2085</title>
            <link rel="next" href="/novel/shadow-slave/chapter-2090"></head>
            <body><main><article><h1>Chapter 2085</h1><p>{words}</p></article></main></body></html>"#
        );
        Ok(FetchedPage {
            url: url.clone(),
            html,
            content_type: Some("text/html; charset=utf-8".to_string()),
        })
    }

    fn image(&self, url: &Url) -> Result<Vec<u8>, WebError> {
        Err(WebError::Connection {
            host: url.host_str().unwrap_or("").to_string(),
            message: "no image in this test".to_string(),
        })
    }
}

#[test]
fn a_next_link_to_another_chapter_is_not_joined_into_this_one() {
    let flow = load_flow_with(
        "https://novel.example/novel/shadow-slave/chapter-2085",
        &HeadNext,
    )
    .expect("read the chapter");

    assert_eq!(
        flow.document.chapters.len(),
        1,
        "five chapters must not become one chapter"
    );
}
