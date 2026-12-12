//! A chapter book says where it goes on, so the reader can fetch the next part
//! without a pasted link.

use std::cell::RefCell;

use pagefold_web::{load_flow_with, FetchedPage, PageSource, WebError};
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

    assert_eq!(
        flow.document.chapters.len(),
        5,
        "the first five parts are joined"
    );
    assert_eq!(source.fetched.borrow().len(), 5);
    assert_eq!(
        flow.next.as_deref(),
        Some("https://novel.example/novel/shadow-slave/chapter-6"),
        "the next part is offered, not downloaded"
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
