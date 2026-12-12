//! Web pages as Pagefold documents.
//!
//! `fetch` downloads a page, `to_document` turns one page into the document
//! model, and `load` does both and fills the images. The document is the same
//! model the file parsers return, so the reader and the store need no change.

mod error;
mod extract;
mod fetch;
mod images;
/// Address rules for every request that leaves the app.
pub mod net;
mod text;

pub use error::{Result, WebError};
pub use fetch::{FetchedPage, HttpSource, PageSource, MAX_IMAGE_BYTES, MAX_PAGE_BYTES, USER_AGENT};

use pagefold_core::{Chapter, Document, Metadata, Source};
use scraper::{Html, Selector};
use url::Url;

use extract::Article;

/// Most pages that are joined into one book.
pub const MAX_PAGES: usize = 5;

/// A fetched web book, and the address of the part after it.
///
/// A long story is never downloaded in one go. The book holds the first
/// [`MAX_PAGES`] parts, and `next` is the address that the last part pointed to,
/// so the reader can go on with one more fetch and no pasted link.
pub struct Flow {
    pub document: Document,
    /// The next part that the last page pointed to. Not downloaded yet.
    pub next: Option<String>,
}

/// Download one page.
pub fn fetch(url: &str) -> Result<FetchedPage> {
    let source = HttpSource::new()?;
    source.page(&parse_url(url)?)
}

/// Turn one page of HTML into a document. No network is used.
pub fn to_document(html: &str, base_url: &str) -> Result<Document> {
    let base = parse_url(base_url)?;
    let parsed = Html::parse_document(html);
    let article = extract::extract(&parsed, &base);
    if !article.has_content() {
        return Err(WebError::NotReadable {
            message: "no article text was found".to_string(),
        });
    }
    Ok(build(&article, &base, &[]))
}

/// Download a page, keep the article and join the next parts of the article.
pub fn load(url: &str) -> Result<Document> {
    let source = HttpSource::new()?;
    load_with(url, &source)
}

/// Like `load`, with a source that can be replaced in tests.
pub fn load_with<S: PageSource + ?Sized>(url: &str, source: &S) -> Result<Document> {
    load_flow_with(url, source).map(|flow| flow.document)
}

/// Download a page, join the next parts, and say where the book goes on.
pub fn load_flow(url: &str) -> Result<Flow> {
    let source = HttpSource::new()?;
    load_flow_with(url, &source)
}

/// Like `load_flow`, with a source that can be replaced in tests.
pub fn load_flow_with<S: PageSource + ?Sized>(url: &str, source: &S) -> Result<Flow> {
    let start = parse_url(url)?;
    let mut visited: Vec<Url> = Vec::new();
    let mut pages: Vec<(Url, Article)> = Vec::new();
    let mut queued: Option<Url> = Some(start.clone());
    let mut next: Option<Url> = None;

    while let Some(page_url) = queued.take() {
        if pages.len() >= MAX_PAGES || visited.iter().any(|seen| seen == &page_url) {
            break;
        }
        visited.push(page_url.clone());

        let page = match source.page(&page_url) {
            Ok(page) => page,
            Err(error) => {
                if pages.is_empty() {
                    return Err(error);
                }
                break;
            }
        };

        let parsed = Html::parse_document(&page.html);
        let article = extract::extract(&parsed, &page.url);
        if !article.has_content() {
            if pages.is_empty() {
                return Err(WebError::NotReadable {
                    message: "no article text was found".to_string(),
                });
            }
            break;
        }

        next = article
            .next
            .clone()
            .or_else(|| next_chapter_link(&page.html, &page.url));
        queued = next.clone();
        pages.push((page.url.clone(), article));
    }

    let Some((base, first)) = pages.first() else {
        return Err(WebError::NotReadable {
            message: "no article text was found".to_string(),
        });
    };
    let rest: Vec<&Article> = pages.iter().skip(1).map(|(_, article)| article).collect();
    let mut document = build(first, base, &rest);
    document.metadata.fetched_at = Some(now_seconds());
    images::attach(&mut document, source);
    Ok(Flow {
        document,
        next: next.map(|url| url.to_string()),
    })
}

/// The link to the next chapter, when it is written as "Next Chapter »" and
/// the page has no `rel="next"` for the extraction to follow.
///
/// It only accepts a link that sits in the same folder as the page, so a
/// chapter never leads to the front page or to another story.
fn next_chapter_link(html: &str, base: &Url) -> Option<Url> {
    let document = Html::parse_document(html);
    let anchors = Selector::parse("a[href]").expect("static selector is valid");
    let folder = base.path().rsplit_once('/').map(|(folder, _)| folder)?;
    for anchor in document.select(&anchors) {
        let words = text::flat_text(&anchor);
        let label = words
            .trim()
            .trim_matches(|character: char| !character.is_alphanumeric())
            .to_ascii_lowercase();
        if !label.starts_with("next chapter") {
            continue;
        }
        let Some(href) = anchor.value().attr("href") else {
            continue;
        };
        let Ok(url) = base.join(href.trim()) else {
            continue;
        };
        if url == *base || url.host_str() != base.host_str() {
            continue;
        }
        if url.path().rsplit_once('/').map(|(folder, _)| folder) == Some(folder) {
            return Some(url);
        }
    }
    None
}

fn build(first: &Article, base: &Url, rest: &[&Article]) -> Document {
    let mut metadata = Metadata {
        title: first.title.clone().or_else(|| Some(host_of(base))),
        author: first.site_name.clone().or_else(|| Some(host_of(base))),
        language: first.language.clone(),
        source: Some(Source::Url {
            url: base.to_string(),
        }),
        ..Metadata::default()
    };
    if metadata.title.as_deref() == Some("") {
        metadata.title = Some(host_of(base));
    }

    let mut document = Document::new(metadata);
    document.chapters = first.chapters.clone();
    for article in rest {
        for chapter in &article.chapters {
            merge_chapter(&mut document.chapters, chapter.clone());
        }
    }
    document
}

/// Join the next part when it continues the same chapter.
fn merge_chapter(chapters: &mut Vec<Chapter>, chapter: Chapter) {
    if let Some(last) = chapters.last_mut() {
        if last.title.is_some() && last.title == chapter.title {
            last.blocks.extend(chapter.blocks);
            return;
        }
    }
    chapters.push(chapter);
}

fn host_of(base: &Url) -> String {
    base.host_str()
        .unwrap_or("the web")
        .trim_start_matches("www.")
        .to_string()
}

fn parse_url(value: &str) -> Result<Url> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(WebError::InvalidUrl {
            url: trimmed.to_string(),
        });
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let url = Url::parse(&with_scheme).map_err(|_| WebError::InvalidUrl {
        url: trimmed.to_string(),
    })?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(WebError::UnsupportedScheme);
    }
    if url.host_str().is_none() {
        return Err(WebError::InvalidUrl {
            url: trimmed.to_string(),
        });
    }
    Ok(url)
}

fn now_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}
