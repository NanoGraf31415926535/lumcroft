//! Article extraction: find the content, throw away the furniture.

use pagefold_core::{Block, Chapter, ImageAsset, StyledText};
use scraper::{ElementRef, Html, Node, Selector};
use url::Url;

use crate::text::{flat_text, Collector};

/// Elements that never hold article text.
const BORING_TAGS: &[&str] = &[
    "script", "style", "noscript", "iframe", "object", "embed", "form", "nav", "header", "footer",
    "aside", "button", "input", "select", "textarea", "svg", "canvas", "video", "audio",
    "template", "dialog", "link", "meta",
];

/// Class and id hints for parts of a page that are not the article.
const BORING_HINTS: &[&str] = &[
    "advert",
    "ad-",
    "-ad-",
    "ads-",
    "-ads",
    "banner",
    "promo",
    "sponsor",
    "share",
    "social",
    "cookie",
    "consent",
    "comment",
    "disqus",
    "sidebar",
    "newsletter",
    "subscribe",
    "related",
    "recommend",
    "breadcrumb",
    "menu",
    "nav",
    "toolbar",
    "popup",
    "modal",
    "paywall",
    "taboola",
    "outbrain",
];

/// Anchor text that clearly asks for the next part.
const NEXT_TEXTS: &[&str] = &[
    "next",
    "next page",
    "next part",
    "next chapter",
    "continue",
    "continue reading",
];

/// What one page holds after extraction.
pub(crate) struct Article {
    pub(crate) title: Option<String>,
    pub(crate) site_name: Option<String>,
    pub(crate) language: Option<String>,
    pub(crate) chapters: Vec<Chapter>,
    pub(crate) next: Option<Url>,
}

impl Article {
    pub(crate) fn has_content(&self) -> bool {
        self.chapters
            .iter()
            .any(|chapter| !chapter.blocks.is_empty())
    }
}

fn selector(query: &str) -> Selector {
    Selector::parse(query).expect("static selector is valid")
}

/// Read one page into an article.
pub(crate) fn extract(document: &Html, base: &Url) -> Article {
    let title = page_title(document);
    let site_name = site_name(document);
    let language = document
        .select(&selector("html"))
        .next()
        .and_then(|html| html.value().attr("lang"))
        .map(|value| value.split('-').next().unwrap_or(value).to_string())
        .filter(|value| !value.trim().is_empty());

    let container = best_container(document);
    let mut builder = Builder::new(base, title.clone());
    if let Some(container) = &container {
        builder.walk(container);
    }
    let chapters = builder.finish();

    Article {
        title,
        site_name,
        language,
        chapters,
        next: next_page(document, base),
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

/// True for elements that are page furniture, not article content.
fn is_boring(element: &ElementRef<'_>) -> bool {
    if BORING_TAGS.contains(&element.value().name()) {
        return true;
    }
    if let Some(role) = element.value().attr("role") {
        if matches!(
            role,
            "navigation" | "banner" | "contentinfo" | "complementary" | "dialog" | "search"
        ) {
            return true;
        }
    }
    let hints = format!(
        "{} {}",
        element.value().id().unwrap_or(""),
        element.value().classes().collect::<Vec<_>>().join(" ")
    )
    .to_ascii_lowercase();
    if hints.trim().is_empty() {
        return false;
    }
    BORING_HINTS.iter().any(|hint| hints.contains(hint))
}

fn has_boring_ancestor(stop: &ElementRef<'_>, element: &ElementRef<'_>) -> bool {
    let mut current = element.parent();
    while let Some(node) = current {
        if node.id() == stop.id() {
            return false;
        }
        let grandparent = node.parent();
        match ElementRef::wrap(node) {
            Some(parent) => {
                if is_boring(&parent) {
                    return true;
                }
                current = parent.parent();
            }
            None => current = grandparent,
        }
    }
    false
}

fn text_length(element: &ElementRef<'_>) -> usize {
    element
        .text()
        .flat_map(|text| text.split_whitespace())
        .map(|word| word.len() + 1)
        .sum()
}

/// Text of the paragraphs, minus the links, plus a bonus for structure.
fn score(element: &ElementRef<'_>) -> (f64, usize) {
    let mut text = 0usize;
    let mut links = 0usize;
    let mut paragraphs = 0usize;
    for paragraph in element.select(&selector("p, li")) {
        if has_boring_ancestor(element, &paragraph) {
            continue;
        }
        let length = text_length(&paragraph);
        if length == 0 {
            continue;
        }
        text += length;
        paragraphs += 1;
        for link in paragraph.select(&selector("a")) {
            links += text_length(&link);
        }
    }

    let mut value = text as f64 - links as f64 * 1.3 + paragraphs as f64 * 25.0;
    let name = element.value().name();
    if name == "article" || name == "main" {
        value += 120.0;
    }
    if element.value().attr("role") == Some("main") {
        value += 100.0;
    }
    let hints = format!(
        "{} {}",
        element.value().id().unwrap_or(""),
        element.value().classes().collect::<Vec<_>>().join(" ")
    )
    .to_ascii_lowercase();
    if ["article", "post", "content", "entry", "story", "prose"]
        .iter()
        .any(|hint| hints.contains(hint))
    {
        value += 60.0;
    }
    (value, text)
}

/// The element that most looks like the article.
fn best_container(document: &Html) -> Option<ElementRef<'_>> {
    let mut best: Option<(f64, usize, ElementRef<'_>)> = None;
    for candidate in document.select(&selector(
        "article, main, [role='main'], section, div, body",
    )) {
        if is_boring(&candidate) {
            continue;
        }
        let (value, text) = score(&candidate);
        if text < 150 {
            continue;
        }
        let replace = match &best {
            None => true,
            Some((best_value, best_text, _)) => {
                value > *best_value || (value == *best_value && text < *best_text)
            }
        };
        if replace {
            best = Some((value, text, candidate));
        }
    }
    best.map(|(_, _, element)| element).or_else(|| {
        document
            .select(&selector("body"))
            .next()
            .or_else(|| Some(document.root_element()))
    })
}

/// Collects blocks and starts a chapter at each h1 to h3.
struct Builder<'a> {
    base: &'a Url,
    fallback_title: Option<String>,
    chapters: Vec<Chapter>,
}

impl<'a> Builder<'a> {
    fn new(base: &'a Url, fallback_title: Option<String>) -> Self {
        Self {
            base,
            fallback_title,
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
            if is_boring(&element) {
                continue;
            }
            match element.value().name() {
                "h1" | "h2" | "h3" => {
                    let text = heading_text(&element);
                    if !text.is_empty() {
                        self.start_chapter(text);
                    }
                }
                "h4" | "h5" | "h6" => {
                    let text = heading_text(&element);
                    if !text.is_empty() {
                        let level = element.value().name()[1..].parse::<u8>().unwrap_or(4);
                        self.push(Block::Heading {
                            level,
                            content: StyledText::new(text),
                        });
                    }
                }
                "p" => {
                    let content = self.styled(&element, &[]);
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
                        .map(|item| self.styled(&item, &[]))
                        .filter(|item| !item.is_empty())
                        .collect();
                    if !items.is_empty() {
                        self.push(Block::List { ordered, items });
                    }
                }
                "blockquote" => {
                    let content = self.styled(&element, &[]);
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
                            language: code_language(&element),
                            text,
                        });
                    }
                }
                "img" => {
                    if let Some(block) = image_block(&element, self.base, None) {
                        self.push(block);
                    }
                }
                "figure" => {
                    let caption = element
                        .select(&selector("figcaption"))
                        .next()
                        .map(|caption| flat_text(&caption))
                        .filter(|text| !text.is_empty());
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
                "table" => {
                    if let Some(block) = table_block(&element) {
                        self.push(block);
                    }
                }
                "hr" => self.push(Block::Divider),
                _ => self.walk(&element),
            }
        }
    }

    /// Text of an element with bold, italic, code and links.
    fn styled(&self, element: &ElementRef<'_>, styles: &[Style]) -> StyledText {
        let mut collector = Collector::new();
        collect(element, self.base, styles, &mut collector);
        collector.finish()
    }
}

use pagefold_core::Style;

fn collect(element: &ElementRef<'_>, base: &Url, styles: &[Style], collector: &mut Collector) {
    for child in element.children() {
        match child.value() {
            Node::Text(text) => collector.push(&text.text, styles),
            Node::Element(_) => {
                let Some(child) = ElementRef::wrap(child) else {
                    continue;
                };
                if is_boring(&child) {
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
                collect(&child, base, &next, collector);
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
