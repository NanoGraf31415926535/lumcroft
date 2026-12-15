//! Article extraction: find the content, throw away the furniture.
//!
//! [`score`] picks the blocks that hold the article, [`clean`] marks the
//! furniture inside them, and the builder below turns what is left into the
//! Pagefold blocks. Every removed block is kept in the report, so the terminal
//! can say why a block did not reach the page.

use std::collections::HashSet;

use ego_tree::NodeId;
use pagefold_core::{Block, Chapter, ImageAsset, Style, StyledText};
use scraper::{ElementRef, Html, Node, Selector};
use url::Url;

use crate::clean::{self, Dropped};
use crate::furniture;
use crate::score;
use crate::text::{flat_text, Collector};

/// Anchor text that clearly asks for the next part.
const NEXT_TEXTS: &[&str] = &[
    "next",
    "next page",
    "next part",
    "next chapter",
    "continue",
    "continue reading",
];

/// Inline tags that belong to the paragraph around them.
const INLINE_TAGS: &[&str] = &[
    "a", "span", "strong", "b", "em", "i", "code", "kbd", "samp", "small", "sub", "sup", "mark",
    "u", "abbr", "time", "br", "bdi", "bdo", "cite", "q", "s",
];

/// What one page holds after extraction.
pub(crate) struct Article {
    pub(crate) title: Option<String>,
    pub(crate) site_name: Option<String>,
    pub(crate) author: Option<String>,
    pub(crate) published: Option<String>,
    pub(crate) language: Option<String>,
    pub(crate) chapters: Vec<Chapter>,
    pub(crate) next: Option<Url>,
}

impl Article {
    /// True when the page gave enough words to read as a book.
    ///
    /// A page that holds only navigation, or only a cookie wall, is not
    /// readable, and the reader says so instead of showing a menu.
    pub(crate) fn has_content(&self) -> bool {
        if self.content_chars() >= 200 {
            return true;
        }
        // A short page is readable when it holds a real paragraph. A page of
        // navigation alone holds no paragraph, so it is never readable.
        self.chapters.iter().any(|chapter| {
            chapter.blocks.iter().any(|block| match block {
                Block::Paragraph { content } | Block::Quote { content } => {
                    content.text.chars().count() >= 50
                }
                _ => false,
            })
        })
    }

    /// The number of characters in the kept text.
    pub(crate) fn content_chars(&self) -> usize {
        self.chapters
            .iter()
            .flat_map(|chapter| chapter.blocks.iter())
            .map(block_chars)
            .sum()
    }
}

fn block_chars(block: &Block) -> usize {
    match block {
        Block::Heading { content, .. }
        | Block::Paragraph { content }
        | Block::Quote { content } => content.text.chars().count(),
        Block::Footnote { content, .. } => content.text.chars().count(),
        Block::List { items, .. } => items.iter().map(|item| item.text.chars().count()).sum(),
        Block::Table { header, rows } => {
            header
                .iter()
                .map(|cell| cell.text.chars().count())
                .sum::<usize>()
                + rows
                    .iter()
                    .flat_map(|row| row.iter())
                    .map(|cell| cell.text.chars().count())
                    .sum::<usize>()
        }
        Block::Code { text, .. } => text.chars().count(),
        _ => 0,
    }
}

/// One page, with the blocks that were left out.
pub(crate) struct Extracted {
    pub(crate) article: Article,
    pub(crate) dropped: Vec<Dropped>,
}

fn selector(query: &str) -> Selector {
    Selector::parse(query).expect("static selector is valid")
}

/// Read one page into an article.
pub(crate) fn extract(document: &Html, base: &Url) -> Article {
    extract_with_report(document, base).article
}

/// Read one page into an article, and keep the reasons for what was removed.
pub(crate) fn extract_with_report(document: &Html, base: &Url) -> Extracted {
    let title = page_title(document);
    let site_name = site_name(document);
    let author = page_author(document);
    let published = page_published(document);
    let language = document
        .select(&selector("html"))
        .next()
        .and_then(|html| html.value().attr("lang"))
        .map(|value| value.split('-').next().unwrap_or(value).to_string())
        .filter(|value| !value.trim().is_empty());

    let mut dropped: Vec<Dropped> = Vec::new();
    let mut chapters: Vec<Chapter> = Vec::new();
    if let Some(pick) = score::pick(document) {
        let (keep, clean_dropped) = clean::clean(&pick.roots, pick.keep_named);
        dropped.extend(clean_dropped);
        let mut builder = Builder::new(base, title.clone(), &keep);
        for root in &pick.roots {
            builder.block(root);
        }
        chapters = builder.finish();
    }

    Extracted {
        article: Article {
            title,
            site_name,
            author,
            published,
            language,
            chapters,
            next: next_page(document, base),
        },
        dropped,
    }
}

fn page_title(document: &Html) -> Option<String> {
    meta_content(document, "property", "og:title")
        .or_else(|| meta_content(document, "name", "twitter:title"))
        .or_else(|| {
            document
                .select(&selector("title"))
                .next()
                .map(|title| flat_text(&title))
                .filter(|text| !text.is_empty())
        })
        .or_else(|| {
            document
                .select(&selector("h1"))
                .next()
                .map(|heading| flat_text(&heading))
                .filter(|text| !text.is_empty())
        })
}

/// The text of a heading, without a word count that a script would fill in.
///
/// A chapter page often writes `[ ... words ]` into its title, inside a
/// bracket, for a script to replace with the real number. A saved page keeps
/// the stub, so the title must drop it. A bracket that holds a real number is
/// part of the page and stays.
fn heading_text(element: &ElementRef<'_>) -> String {
    let text = flat_text(element);
    let trimmed = text.trim_end();
    let Some(open) = trimmed.rfind('[') else {
        return text;
    };
    if !trimmed.ends_with(']') {
        return text;
    }
    let inner = trimmed[open + 1..trimmed.len() - 1].trim();
    let lower = inner.to_ascii_lowercase();
    if !lower.contains("word") || lower.chars().any(|character| character.is_ascii_digit()) {
        return text;
    }
    trimmed[..open].trim_end().to_string()
}

fn site_name(document: &Html) -> Option<String> {
    meta_content(document, "property", "og:site_name")
        .or_else(|| meta_content(document, "name", "application-name"))
        .filter(|value| !value.trim().is_empty())
}

/// The author the page names, from the usual metadata tags.
fn page_author(document: &Html) -> Option<String> {
    for (key, wanted) in [
        ("name", "author"),
        ("property", "article:author"),
        ("property", "og:article:author"),
        ("property", "cXenseParse:author"),
        ("name", "cXenseParse:author"),
        ("name", "citation_author"),
        ("name", "parsely-author"),
        ("name", "twitter:creator"),
    ] {
        if let Some(value) = meta_content(document, key, wanted) {
            let cleaned = value.trim().trim_start_matches('@').trim().to_string();
            if !cleaned.is_empty() && !cleaned.starts_with("http") {
                return Some(cleaned);
            }
        }
    }
    None
}

/// The date the page names, from the usual metadata tags or a time tag.
fn page_published(document: &Html) -> Option<String> {
    for (key, wanted) in [
        ("property", "article:published_time"),
        ("property", "og:article:published_time"),
        ("name", "article:published_time"),
        ("name", "datePublished"),
        ("property", "datePublished"),
        ("name", "pubdate"),
        ("name", "publish-date"),
        ("name", "date"),
        ("name", "DC.date"),
        ("name", "dcterms.created"),
        ("name", "govuk:first-published-at"),
    ] {
        if let Some(value) = meta_content(document, key, wanted) {
            let cleaned = value.trim().to_string();
            if !cleaned.is_empty() {
                return Some(cleaned);
            }
        }
    }
    for time in document.select(&selector("time[datetime]")) {
        if let Some(value) = time.value().attr("datetime") {
            let cleaned = value.trim();
            if !cleaned.is_empty() {
                return Some(cleaned.to_string());
            }
        }
    }
    None
}

fn meta_content(document: &Html, key: &str, wanted: &str) -> Option<String> {
    for meta in document.select(&selector("meta")) {
        let value = meta.value();
        if value.attr(key) == Some(wanted) {
            return value
                .attr("content")
                .map(|content| content.trim().to_string())
                .filter(|content| !content.is_empty());
        }
    }
    None
}

/// Collects blocks and starts a chapter at each h1 to h3.
struct Builder<'a> {
    base: &'a Url,
    fallback_title: Option<String>,
    keep: &'a HashSet<NodeId>,
    chapters: Vec<Chapter>,
}

impl<'a> Builder<'a> {
    fn new(base: &'a Url, fallback_title: Option<String>, keep: &'a HashSet<NodeId>) -> Self {
        Self {
            base,
            fallback_title,
            keep,
            chapters: Vec::new(),
        }
    }

    fn finish(self) -> Vec<Chapter> {
        let mut chapters: Vec<Chapter> = self
            .chapters
            .into_iter()
            .filter(|chapter| !chapter.blocks.is_empty())
            .collect();
        if let Some(first) = chapters.first_mut() {
            if first.title.is_none() {
                first.title = self.fallback_title.clone();
            }
        }
        chapters
    }

    fn push(&mut self, block: Block) {
        if self.chapters.is_empty() {
            self.chapters.push(Chapter {
                title: None,
                blocks: Vec::new(),
            });
        }
        if let Some(chapter) = self.chapters.last_mut() {
            chapter.blocks.push(block);
        }
    }

    fn start_chapter(&mut self, title: String) {
        self.chapters.push(Chapter {
            title: Some(title),
            blocks: Vec::new(),
        });
    }

    fn walk(&mut self, parent: &ElementRef<'_>) {
        for child in parent.children() {
            let Some(element) = ElementRef::wrap(child) else {
                continue;
            };
            if self.keep.contains(&element.id()) {
                continue;
            }
            self.block(&element);
        }
    }

    fn block(&mut self, element: &ElementRef<'_>) {
        match element.value().name() {
            "h1" | "h2" | "h3" => {
                let text = heading_text(element);
                if !text.is_empty() {
                    self.start_chapter(text);
                }
            }
            "h4" | "h5" | "h6" => {
                let text = heading_text(element);
                if !text.is_empty() {
                    let level = element.value().name()[1..].parse::<u8>().unwrap_or(4);
                    self.push(Block::Heading {
                        level,
                        content: StyledText::new(text),
                    });
                }
            }
            "p" => {
                let content = self.styled(element, &[]);
                if !content.is_empty() {
                    self.push(Block::Paragraph { content });
                }
            }
            "ul" | "ol" => {
                let ordered = element.value().name() == "ol";
                let items: Vec<StyledText> = element
                    .children()
                    .filter_map(ElementRef::wrap)
                    .filter(|item| item.value().name() == "li")
                    .filter(|item| !self.keep.contains(&item.id()))
                    .map(|item| self.styled(&item, &[]))
                    .filter(|item| !item.is_empty())
                    .collect();
                if !items.is_empty() {
                    self.push(Block::List { ordered, items });
                }
            }
            "blockquote" => {
                let content = self.styled(element, &[]);
                if !content.is_empty() {
                    self.push(Block::Quote { content });
                }
            }
            "pre" => {
                let text = element
                    .text()
                    .collect::<String>()
                    .trim_end_matches('\n')
                    .to_string();
                if !text.trim().is_empty() {
                    self.push(Block::Code {
                        language: code_language(element),
                        text,
                    });
                }
            }
            "img" => {
                if let Some(block) = image_block(element, self.base, None) {
                    self.push(block);
                }
            }
            "figure" => self.figure(element),
            "table" => {
                // A table that holds other tables, or blocks of text, is
                // layout, not a table of data. Walk into it instead, so a
                // comment tree does not become one wall of cells.
                if has_nested_block(element) {
                    self.inline_text(element);
                    self.walk(element);
                } else if let Some(block) = table_block(element) {
                    self.push(block);
                }
            }
            "hr" => self.push(Block::Divider),
            _ => {
                self.inline_text(element);
                self.walk(element);
            }
        }
    }

    /// Text that sits straight inside a container, next to other blocks.
    ///
    /// Some pages build their text from nested divs and use no paragraph tags
    /// at all. Without this, those pages would come out empty.
    fn inline_text(&mut self, element: &ElementRef<'_>) {
        let mut collector = Collector::new();
        let mut found = false;
        for child in element.children() {
            match child.value() {
                Node::Text(text) if !text.text.trim().is_empty() => {
                    collector.push(&text.text, &[]);
                    found = true;
                }
                Node::Element(_) => {
                    let Some(child) = ElementRef::wrap(child) else {
                        continue;
                    };
                    if self.keep.contains(&child.id()) {
                        continue;
                    }
                    if !INLINE_TAGS.contains(&child.value().name()) {
                        continue;
                    }
                    found = true;
                    let mut styles: Vec<Style> = Vec::new();
                    if child.value().name() == "a" {
                        if let Some(href) = child.value().attr("href") {
                            if let Some(url) = resolve(self.base, href) {
                                styles.push(Style::Link {
                                    href: url.to_string(),
                                });
                            }
                        }
                    }
                    collect(&child, self.base, &styles, &mut collector, self.keep);
                }
                _ => {}
            }
        }
        if !found {
            return;
        }
        let content = collector.finish();
        if content.text.chars().count() >= 40 {
            self.push(Block::Paragraph { content });
        }
    }

    fn figure(&mut self, element: &ElementRef<'_>) {
        let caption = element
            .select(&selector("figcaption"))
            .next()
            .map(|caption| flat_text(&caption))
            .filter(|text| !text.is_empty())
            .filter(|text| !furniture::is_credit(text));
        let image = element
            .select(&selector("img"))
            .next()
            .and_then(|image| image_block(&image, self.base, caption.clone()));
        match image {
            Some(block) => self.push(block),
            None => {
                if let Some(caption) = caption {
                    self.push(Block::Paragraph {
                        content: StyledText::new(caption),
                    });
                }
            }
        }
    }

    /// Text of an element with bold, italic, code and links.
    fn styled(&self, element: &ElementRef<'_>, styles: &[Style]) -> StyledText {
        let mut collector = Collector::new();
        collect(element, self.base, styles, &mut collector, self.keep);
        collector.finish()
    }
}

fn collect(
    element: &ElementRef<'_>,
    base: &Url,
    styles: &[Style],
    collector: &mut Collector,
    keep: &HashSet<NodeId>,
) {
    for child in element.children() {
        match child.value() {
            Node::Text(text) => collector.push(&text.text, styles),
            Node::Element(_) => {
                let Some(child) = ElementRef::wrap(child) else {
                    continue;
                };
                if keep.contains(&child.id()) {
                    continue;
                }
                let mut next = styles.to_vec();
                match child.value().name() {
                    "strong" | "b" => next.push(Style::Bold),
                    "em" | "i" => next.push(Style::Italic),
                    "code" | "kbd" | "samp" => next.push(Style::Code),
                    "br" => {
                        collector.push(" ", styles);
                        continue;
                    }
                    "a" => {
                        if let Some(href) = child.value().attr("href") {
                            if let Some(url) = resolve(base, href) {
                                next.push(Style::Link {
                                    href: url.to_string(),
                                });
                            }
                        }
                    }
                    _ => {}
                }
                collect(&child, base, &next, collector, keep);
            }
            _ => {}
        }
    }
}

fn code_language(element: &ElementRef<'_>) -> Option<String> {
    let classes = format!(
        "{} {}",
        element.value().classes().collect::<Vec<_>>().join(" "),
        element
            .select(&selector("code"))
            .next()
            .map(|code| code.value().classes().collect::<Vec<_>>().join(" "))
            .unwrap_or_default()
    );
    classes
        .split_whitespace()
        .find_map(|class| class.strip_prefix("language-").map(str::to_string))
        .or_else(|| {
            classes
                .split_whitespace()
                .find(|class| matches!(*class, "rust" | "python" | "javascript" | "json"))
                .map(str::to_string)
        })
}

fn image_block(element: &ElementRef<'_>, base: &Url, caption: Option<String>) -> Option<Block> {
    let source = element
        .value()
        .attr("src")
        .or_else(|| element.value().attr("data-src"))
        .map(str::trim)
        .filter(|value| !value.is_empty())?;
    let alt = element
        .value()
        .attr("alt")
        .map(|alt| alt.trim().to_string())
        .filter(|alt| !alt.is_empty())
        .or(caption);

    if source.starts_with("data:") {
        return Some(Block::Image(ImageAsset {
            src: "embedded image".to_string(),
            alt,
            media_type: data_media_type(source),
            data_base64: None,
            note: None,
        }));
    }
    let url = resolve(base, source)?;
    Some(Block::Image(ImageAsset {
        src: url.to_string(),
        alt,
        media_type: media_type_from_url(&url),
        data_base64: None,
        note: None,
    }))
}

/// True when a table holds a table or a block of text inside its cells.
fn has_nested_block(element: &ElementRef<'_>) -> bool {
    element
        .select(&selector(
            "table, p, div, section, article, blockquote, ul, ol, h1, h2, h3",
        ))
        .next()
        .is_some()
}

fn table_block(element: &ElementRef<'_>) -> Option<Block> {
    let mut header: Vec<StyledText> = Vec::new();
    let mut rows: Vec<Vec<StyledText>> = Vec::new();
    for row in element.select(&selector("tr")) {
        let cells: Vec<ElementRef<'_>> = row
            .children()
            .filter_map(ElementRef::wrap)
            .filter(|cell| matches!(cell.value().name(), "td" | "th"))
            .collect();
        if cells.is_empty() {
            continue;
        }
        let all_th = cells.iter().all(|cell| cell.value().name() == "th");
        let texts: Vec<StyledText> = cells
            .iter()
            .map(|cell| {
                let text = flat_text(cell);
                StyledText::new(text)
            })
            .collect();
        if all_th && header.is_empty() {
            header = texts;
        } else {
            rows.push(texts);
        }
    }
    if header.is_empty() && rows.is_empty() {
        return None;
    }
    Some(Block::Table { header, rows })
}

fn resolve(base: &Url, href: &str) -> Option<Url> {
    let href = href.trim();
    if href.is_empty() || href.starts_with('#') {
        return None;
    }
    let lower = href.to_ascii_lowercase();
    if lower.starts_with("javascript:") || lower.starts_with("mailto:") {
        return None;
    }
    base.join(href).ok()
}

fn data_media_type(source: &str) -> Option<String> {
    let rest = source.strip_prefix("data:")?;
    let media = rest.split(';').next()?;
    if media.is_empty() {
        None
    } else {
        Some(media.to_string())
    }
}

fn media_type_from_url(url: &Url) -> Option<String> {
    let extension = url.path().rsplit_once('.')?.1.to_ascii_lowercase();
    let media = match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        _ => return None,
    };
    Some(media.to_string())
}

/// The next part of the same article, when the page says so clearly.
fn next_page(document: &Html, base: &Url) -> Option<Url> {
    for link in document.select(&selector("link[href], a[href]")) {
        let rel = link.value().attr("rel").unwrap_or("").to_ascii_lowercase();
        if !rel.split_whitespace().any(|value| value == "next") {
            continue;
        }
        let href = link.value().attr("href")?;
        if let Some(url) = resolve(base, href) {
            if same_article(base, &url) {
                return Some(url);
            }
        }
    }

    for anchor in document.select(&selector("a[href]")) {
        let text = flat_text(&anchor).to_ascii_lowercase();
        if !NEXT_TEXTS.contains(&text.trim()) {
            continue;
        }
        let href = anchor.value().attr("href")?;
        if let Some(url) = resolve(base, href) {
            if same_article(base, &url) {
                return Some(url);
            }
        }
    }
    None
}

/// Conservative check that `next` is a later part of the same article.
fn same_article(current: &Url, next: &Url) -> bool {
    if current.host_str() != next.host_str() || current == next {
        return false;
    }
    let current_path = current.path();
    let next_path = next.path();
    if next_path.starts_with(current_path) && next_path.len() > current_path.len() {
        return true;
    }
    // A chapter often links the next chapter with `rel="next"` or the words
    // "next chapter". That link goes on to another chapter, not to another
    // part of this one, so it must never be joined into the same chapter.
    if names_another_chapter(current, next) {
        return false;
    }
    let current_dir = current_path.rsplit_once('/').map(|(dir, _)| dir);
    let next_dir = next_path.rsplit_once('/').map(|(dir, _)| dir);
    if current_path != "/" && current_dir == next_dir && current_path != next_path {
        return true;
    }
    current_path == next_path
}

/// True when both addresses name a chapter, and not the same one.
fn names_another_chapter(current: &Url, next: &Url) -> bool {
    let current = last_segment(current);
    let next = last_segment(next);
    if !current.contains("chapter") || !next.contains("chapter") {
        return false;
    }
    let current = trailing_number(&current);
    let next = trailing_number(&next);
    current.is_some() && next.is_some() && current != next
}

fn last_segment(url: &Url) -> String {
    url.path_segments()
        .and_then(|mut segments| segments.rfind(|part| !part.is_empty()))
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn trailing_number(segment: &str) -> Option<u64> {
    let digits: String = segment
        .chars()
        .rev()
        .take_while(|letter| letter.is_ascii_digit())
        .collect::<Vec<char>>()
        .into_iter()
        .rev()
        .collect();
    digits.parse().ok()
}
