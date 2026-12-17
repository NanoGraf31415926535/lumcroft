//! The public domain book store: four public domain sources and one bundled index.
//!
//! Standard Ebooks, Project Gutenberg, Internet Archive and Ebooks libres et
//! gratuits publish public domain books. The store ships an index of their books, built
//! by `tools/build-store-index.mjs` and checked there, so search, the subject
//! filter and reading the list work with no network. A word also asks the two
//! live list pages and the French OPDS feed, and keeps the answer on disk.
//!
//! Every book carries its source name, its licence and its rights note, as
//! `docs/free-books-store.md` asks.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};

/// One book source, as the code and the page name it.
#[derive(Debug, Clone, Copy)]
pub struct SourceInfo {
    /// The key in `source`, such as `standard`.
    pub key: &'static str,
    /// The name a reader sees.
    pub name: &'static str,
    /// The licence of the file.
    pub licence: &'static str,
    pub licence_url: &'static str,
    /// What the app may say about the cover image.
    pub cover_licence: &'static str,
    /// The rights note that sits under the book.
    pub rights: &'static str,
}

/// Every source the store knows. Adding a source is one entry here, the same
/// entry in the index builder, and its parser.
pub const SOURCES: [SourceInfo; 4] = [
    SourceInfo {
        key: "standard",
        name: "Standard Ebooks",
        licence: "CC0 1.0",
        licence_url: "https://creativecommons.org/publicdomain/zero/1.0/",
        cover_licence: "CC0",
        rights: "Public domain (CC0 1.0). May still be in copyright outside the United States.",
    },
    SourceInfo {
        key: "gutenberg",
        name: "Project Gutenberg",
        licence: "Public domain in the US",
        licence_url: "https://www.gutenberg.org/policy/license.html",
        cover_licence: "not confirmed",
        rights: "Public domain in the United States. Check the law of your own country.",
    },
    SourceInfo {
        key: "archive",
        name: "Internet Archive",
        licence: "Public domain, marked on the item",
        licence_url: "https://archive.org/about/terms.php",
        cover_licence: "not confirmed",
        rights: "The uploader marked this item public domain. Check the law of your own country.",
    },
    SourceInfo {
        key: "ebooksgratuits",
        name: "Ebooks libres et gratuits",
        licence: "Public domain in France",
        licence_url: "https://www.ebooksgratuits.com/ebooks.php",
        cover_licence: "not confirmed",
        rights: "Public domain in France. Check the law of your own country.",
    },
];

/// The facts about one source, or nothing for a name the app does not know.
pub fn source_info(key: &str) -> Option<&'static SourceInfo> {
    SOURCES.iter().find(|source| source.key == key)
}

/// One book in the store. The fields follow `docs/free-books-store.md`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogBook {
    /// One key across sources, such as `gutenberg:84`.
    pub id: String,
    /// `standard`, `gutenberg`, `archive` or `ebooksgratuits`.
    pub source: String,
    pub source_id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub language: String,
    pub licence: String,
    pub licence_url: String,
    pub source_url: String,
    pub download_url: String,
    pub cover_url: Option<String>,
    pub cover_licence: String,
    /// One of Fiction, Poetry, History, Philosophy, Travel, Science, Drama, or
    /// nothing when the source does not say.
    #[serde(default)]
    pub subject: Option<String>,
}

impl CatalogBook {
    /// The name of the source as a reader sees it.
    pub fn source_name(&self) -> &'static str {
        source_info(&self.source).map_or("Public domain books", |source| source.name)
    }

    /// The rights note that sits under the book.
    pub fn rights_note(&self) -> &'static str {
        source_info(&self.source).map_or(
            "Public domain or freely licensed. Check the law of your own country.",
            |source| source.rights,
        )
    }
}

/// The subjects a reader can filter by.
pub const SUBJECTS: [&str; 7] = [
    "Fiction",
    "Poetry",
    "History",
    "Philosophy",
    "Travel",
    "Science",
    "Drama",
];

/// The subject for a label from a feed, or nothing when the label says no one of
/// the seven. French labels come from Ebooks libres et gratuits.
fn subject_of(label: &str) -> Option<String> {
    let text = label.to_lowercase();
    let found = if text.contains("poes") || text.contains("poés") || text.contains("poem") {
        "Poetry"
    } else if text.contains("histoir") || text.contains("histor") {
        "History"
    } else if text.contains("philosoph") || text.contains("essai") {
        "Philosophy"
    } else if text.contains("voyage") || text.contains("travel") || text.contains("geograph") {
        "Travel"
    } else if text.contains("science") || text.contains("nature") {
        "Science"
    } else if text.contains("theatre") || text.contains("théâtre") || text.contains("drama") {
        "Drama"
    } else if text.contains("roman") || text.contains("fiction") || text.contains("nouvelle") {
        "Fiction"
    } else {
        return None;
    };
    Some(found.to_string())
}

/// What the store knows after one search.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Catalog {
    pub books: Vec<CatalogBook>,
    /// True when the sources could not be reached and only kept data is shown.
    pub offline: bool,
    /// True when the answer came from the file on disk.
    pub cached: bool,
    /// Seconds since the Unix epoch when the answer was gathered.
    pub fetched_at: u64,
    /// A short line for the page, or nothing.
    pub notice: Option<String>,
}

/// How long a gathered answer is good for: seven days.
pub const CACHE_SECONDS: u64 = 7 * 24 * 60 * 60;

/// The small list that ships with the app.
const SEED: &str = include_str!("../data/seed.json");

/// The address of the Standard Ebooks list page for a word.
fn standard_url(query: &str) -> String {
    format!(
        "https://standardebooks.org/ebooks?query={}",
        encode(query.trim())
    )
}

/// The address of the Project Gutenberg search page for a word.
fn gutenberg_url(query: &str) -> String {
    format!(
        "https://www.gutenberg.org/ebooks/search/?query={}&submit_search=Go%21",
        encode(query.trim())
    )
}

/// Percent encoding for a search word: only the characters a page needs.
fn encode(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// Read the list that ships with the app.
pub fn seed() -> Vec<CatalogBook> {
    serde_json::from_str(SEED).unwrap_or_default()
}

/// The bundled list, filtered by a word and a subject.
///
/// This is the offline store: it reads the file that ships with the app, and
/// makes no request. A word searches the title, the authors and the subject.
pub fn bundled(query: &str, subject: Option<&str>) -> Vec<CatalogBook> {
    let needle = query.trim().to_lowercase();
    let wanted = subject.map(|name| name.trim().to_lowercase());
    seed()
        .into_iter()
        .filter(|book| {
            let by_subject = wanted.as_deref().is_none_or(|name| {
                book.subject
                    .as_deref()
                    .is_some_and(|own| own.to_lowercase() == name)
            });
            if !by_subject {
                return false;
            }
            if needle.is_empty() {
                return true;
            }
            book.title.to_lowercase().contains(&needle)
                || book
                    .authors
                    .iter()
                    .any(|author| author.to_lowercase().contains(&needle))
                || book
                    .subject
                    .as_deref()
                    .is_some_and(|own| own.to_lowercase().contains(&needle))
        })
        .collect()
}

/// The seed list, filtered by a word in the title or the author.
pub fn search_seed(query: &str) -> Vec<CatalogBook> {
    filter(seed(), query)
}

/// Keep the books whose title or author holds the word. An empty word keeps all.
pub fn filter(books: Vec<CatalogBook>, query: &str) -> Vec<CatalogBook> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return books;
    }
    books
        .into_iter()
        .filter(|book| {
            book.title.to_lowercase().contains(&needle)
                || book
                    .authors
                    .iter()
                    .any(|author| author.to_lowercase().contains(&needle))
        })
        .collect()
}

/// Parse one Standard Ebooks list page.
///
/// A title link points at a book, so its address has two parts after
/// `/ebooks/`. A link with one part points at an author or a subject, and is
/// skipped.
pub fn parse_standard_list(html: &str) -> Vec<CatalogBook> {
    let document = Html::parse_document(html);
    let mut seen: BTreeMap<String, CatalogBook> = BTreeMap::new();
    let Ok(selector) = Selector::parse("a[href^=\"/ebooks/\"]") else {
        return Vec::new();
    };
    for link in document.select(&selector) {
        let Some(href) = link.value().attr("href") else {
            continue;
        };
        let parts: Vec<&str> = href.trim_start_matches("/ebooks/").split('/').collect();
        if parts.len() != 2 || parts[0].is_empty() || parts[1].is_empty() {
            continue;
        }
        let slug = parts[1];
        let title = link.text().collect::<String>().trim().to_string();
        if title.is_empty() || seen.contains_key(slug) {
            continue;
        }
        let book = CatalogBook {
            id: format!("standard:{slug}"),
            source: "standard".to_string(),
            source_id: slug.to_string(),
            title,
            authors: Vec::new(),
            language: "en".to_string(),
            licence: "CC0 1.0".to_string(),
            licence_url: "https://creativecommons.org/publicdomain/zero/1.0/".to_string(),
            source_url: format!("https://standardebooks.org/ebooks/{}/{slug}", parts[0]),
            download_url: format!(
                "https://standardebooks.org/ebooks/{href_author}/{slug}/downloads/{slug}.epub",
                href_author = parts[0]
            ),
            cover_url: Some(format!(
                "https://standardebooks.org/ebooks/{}/{slug}/downloads/cover.jpg",
                parts[0]
            )),
            cover_licence: "CC0".to_string(),
            subject: None,
        };
        seen.insert(slug.to_string(), book);
    }
    let mut books: Vec<CatalogBook> = seen.into_values().collect();
    fill_standard_authors(html, &mut books);
    books
}

/// The author of each Standard Ebooks book, from the author link that shares
/// its address. A one part link points at an author, a two part link at a book.
fn fill_standard_authors(html: &str, books: &mut [CatalogBook]) {
    let document = Html::parse_document(html);
    let Ok(selector) = Selector::parse("a[href^=\"/ebooks/\"]") else {
        return;
    };
    let mut names: BTreeMap<String, String> = BTreeMap::new();
    for link in document.select(&selector) {
        let Some(href) = link.value().attr("href") else {
            continue;
        };
        let parts: Vec<&str> = href.trim_start_matches("/ebooks/").split('/').collect();
        if parts.len() != 1 {
            continue;
        }
        let name = link.text().collect::<String>().trim().to_string();
        if name.is_empty() {
            continue;
        }
        names.insert(parts[0].to_string(), name);
    }
    for book in books.iter_mut() {
        if !book.authors.is_empty() {
            continue;
        }
        let after = book
            .source_url
            .trim_start_matches("https://standardebooks.org/ebooks/");
        let Some((author, _)) = after.split_once('/') else {
            continue;
        };
        if let Some(name) = names.get(author) {
            book.authors.push(name.clone());
        }
    }
}

/// Parse one Project Gutenberg search results page.
pub fn parse_gutenberg_list(html: &str) -> Vec<CatalogBook> {
    let document = Html::parse_document(html);
    let Ok(item) = Selector::parse("li.booklink") else {
        return Vec::new();
    };
    let Ok(link) = Selector::parse("a.link") else {
        return Vec::new();
    };
    let Ok(title_sel) = Selector::parse("span.title") else {
        return Vec::new();
    };
    let Ok(subtitle_sel) = Selector::parse("span.subtitle") else {
        return Vec::new();
    };
    let mut books = Vec::new();
    for row in document.select(&item) {
        let Some(anchor) = row.select(&link).next() else {
            continue;
        };
        let Some(href) = anchor.value().attr("href") else {
            continue;
        };
        let id = href.trim_start_matches("/ebooks/").trim_end_matches('/');
        if id.is_empty() || !id.chars().all(|character| character.is_ascii_digit()) {
            continue;
        }
        let title = row
            .select(&title_sel)
            .next()
            .map(|node| node.text().collect::<String>().trim().to_string())
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let author = row
            .select(&subtitle_sel)
            .next()
            .map(|node| node.text().collect::<String>().trim().to_string())
            .unwrap_or_default();
        books.push(CatalogBook {
            id: format!("gutenberg:{id}"),
            source: "gutenberg".to_string(),
            source_id: id.to_string(),
            title,
            authors: if author.is_empty() {
                Vec::new()
            } else {
                vec![author]
            },
            language: "en".to_string(),
            licence: "Public domain in the US".to_string(),
            licence_url: "https://www.gutenberg.org/policy/license.html".to_string(),
            source_url: format!("https://www.gutenberg.org/ebooks/{id}"),
            download_url: format!("https://www.gutenberg.org/ebooks/{id}.epub3.images"),
            cover_url: Some(format!(
                "https://www.gutenberg.org/cache/epub/{id}/pg{id}.cover.medium.jpg"
            )),
            cover_licence: "not confirmed".to_string(),
            subject: None,
        });
    }
    books
}

/// The address of the search feed of Ebooks libres et gratuits, an OPDS feed.
fn ebooksgratuits_url(query: &str) -> String {
    format!(
        "https://www.ebooksgratuits.com/opds/feed.php?mode=search&query={}",
        encode(query.trim())
    )
}

/// Parse one OPDS feed: the French catalogue and any other Atom feed.
///
/// Every entry keeps the link to its page, the EPUB link, the language and the
/// subject label. An entry without an EPUB link is skipped, because Add needs a
/// file to fetch.
pub fn parse_opds(xml: &str, source: &str) -> Vec<CatalogBook> {
    let Some(info) = source_info(source) else {
        return Vec::new();
    };
    let Ok(document) = roxmltree::Document::parse(xml) else {
        return Vec::new();
    };
    let mut books = Vec::new();
    for entry in document
        .descendants()
        .filter(|node| node.has_tag_name("entry"))
    {
        let title = entry
            .children()
            .find(|node| node.has_tag_name("title"))
            .and_then(|node| node.text())
            .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let entry_id = entry
            .children()
            .find(|node| node.has_tag_name("id"))
            .and_then(|node| node.text())
            .unwrap_or_default();
        let author = entry
            .descendants()
            .find(|node| node.has_tag_name("name"))
            .and_then(|node| node.text())
            .map(|name| name.trim().to_string())
            .unwrap_or_default();
        let language = entry
            .descendants()
            .find(|node| node.tag_name().name() == "language")
            .and_then(|node| node.text())
            .map(|text| text.trim().to_lowercase())
            .filter(|text| !text.is_empty())
            .unwrap_or_else(|| "fr".to_string());
        let label = entry
            .descendants()
            .filter(|node| node.has_tag_name("category"))
            .filter_map(|node| node.attribute("label").or_else(|| node.attribute("term")))
            .next()
            .unwrap_or("");
        let mut page = String::new();
        let mut epub = String::new();
        for link in entry.descendants().filter(|node| node.has_tag_name("link")) {
            let kind = link.attribute("type").unwrap_or("");
            let href = link.attribute("href").unwrap_or("");
            let rel = link.attribute("rel").unwrap_or("");
            if href.is_empty() {
                continue;
            }
            if kind == "application/epub+zip" && epub.is_empty() {
                epub = href.to_string();
            } else if kind == "text/html" && rel == "alternate" && page.is_empty() {
                page = href.to_string();
            }
        }
        if epub.is_empty() {
            continue;
        }
        let source_id = stable_id(entry_id)
            .or_else(|| stable_id(&epub))
            .unwrap_or_default();
        if source_id.is_empty() {
            continue;
        }
        let page_url = if page.is_empty() {
            entry_id.to_string()
        } else {
            page
        };
        books.push(CatalogBook {
            id: format!("{source}:{source_id}"),
            source: source.to_string(),
            source_id,
            title,
            authors: if author.is_empty() {
                Vec::new()
            } else {
                vec![author]
            },
            language,
            licence: info.licence.to_string(),
            licence_url: info.licence_url.to_string(),
            source_url: page_url,
            download_url: epub,
            cover_url: None,
            cover_licence: info.cover_licence.to_string(),
            subject: subject_of(label),
        });
    }
    books
}

/// A short, stable key from an address: the `book` number of a details page, or
/// the last part of a path.
fn stable_id(address: &str) -> Option<String> {
    let text = address.trim();
    if text.is_empty() {
        return None;
    }
    if let Some(rest) = text.split("book=").nth(1) {
        let number: String = rest
            .chars()
            .take_while(|letter| letter.is_ascii_digit())
            .collect();
        if !number.is_empty() {
            return Some(number);
        }
    }
    let last = text.trim_end_matches('/').rsplit('/').next()?;
    let clean: String = last
        .chars()
        .map(|letter| match letter {
            'A'..='Z' | 'a'..='z' | '0'..='9' | '-' | '_' | '.' => letter,
            _ => '-',
        })
        .collect();
    let clean = clean.trim_matches('-').to_string();
    (!clean.is_empty()).then_some(clean)
}

/// One gathered answer, kept in the file on disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct CacheFile {
    fetched_at: u64,
    books: Vec<CatalogBook>,
}

/// The whole cache: one gathered answer per search word.
#[derive(Debug, Default, Serialize, Deserialize)]
struct Cache {
    queries: BTreeMap<String, CacheFile>,
}

fn read_cache(path: &Path) -> Cache {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_cache(path: &Path, cache: &Cache) -> Result<(), String> {
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)
            .map_err(|error| format!("cannot make the cache folder: {error}"))?;
    }
    let text = serde_json::to_vec_pretty(cache)
        .map_err(|error| format!("cannot write the cache: {error}"))?;
    let temporary = path.with_extension("json.new");
    std::fs::write(&temporary, text).map_err(|error| format!("cannot write the cache: {error}"))?;
    std::fs::rename(&temporary, path).map_err(|error| format!("cannot keep the cache: {error}"))
}

/// Keep one gathered answer in the file on disk.
pub fn keep_in_cache(path: &Path, query: &str, books: &[CatalogBook]) -> Result<(), String> {
    let mut cache = read_cache(path);
    cache.queries.insert(
        key(query),
        CacheFile {
            fetched_at: now(),
            books: books.to_vec(),
        },
    );
    write_cache(path, &cache)
}

/// The answer kept on disk for one word, when it is still fresh or when any
/// answer will do.
pub fn read_from_cache(
    path: &Path,
    query: &str,
    fresh_only: bool,
) -> Option<(u64, Vec<CatalogBook>)> {
    let cache = read_cache(path);
    let found = cache.queries.get(&key(query))?;
    if fresh_only && now().saturating_sub(found.fetched_at) > CACHE_SECONDS {
        return None;
    }
    Some((found.fetched_at, found.books.clone()))
}

fn key(query: &str) -> String {
    query.trim().to_lowercase()
}

/// A network client that says who it is, with a time limit in seconds.
fn client(seconds: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(seconds))
        .user_agent("Pagefold/0.1 (+https://pagefold.app; rights@pagefold.app)")
        .build()
        .map_err(|error| format!("cannot make a network client: {error}"))
}

/// Fetch one page as text, with the app name in the agent.
fn fetch(url: &str) -> Result<String, String> {
    let client = client(12)?;
    let response = client
        .get(url)
        .send()
        .map_err(|_| "no network; the kept list is shown".to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "the source answered {}; the kept list is shown",
            response.status().as_u16()
        ));
    }
    response
        .text()
        .map_err(|_| "the source sent a page that cannot be read".to_string())
}

/// Fetch one book file, for the Add button.
///
/// Standard Ebooks answers the plain download address with a short page that
/// holds the address of the real file. A page is followed one time, so the Add
/// button gets the book and not the page.
pub fn download(url: &str) -> Result<Vec<u8>, String> {
    download_with(url, |_, _| {})
}

/// Fetch one book file and say how it is going.
///
/// The callback gets the bytes received so far and the whole size when the
/// source states it. The page draws a small bar from those numbers, so a slow
/// source still shows that work is happening.
pub fn download_with<F>(url: &str, mut progress: F) -> Result<Vec<u8>, String>
where
    F: FnMut(u64, Option<u64>),
{
    let client = client(120)?;
    let mut address = url.to_string();
    let mut followed = 0;
    loop {
        let mut response = client
            .get(&address)
            .send()
            .map_err(|_| "no network; the book was not added".to_string())?;
        if !response.status().is_success() {
            return Err(format!(
                "the source answered {}; the book was not added",
                response.status().as_u16()
            ));
        }
        let here = response.url().to_string();
        let total = response.content_length();
        let mut bytes: Vec<u8> = Vec::with_capacity(total.unwrap_or(0) as usize);
        let mut buffer = [0u8; 32 * 1024];
        progress(0, total);
        loop {
            let count = response
                .read(&mut buffer)
                .map_err(|_| "the book file cannot be read".to_string())?;
            if count == 0 {
                break;
            }
            bytes.extend_from_slice(&buffer[..count]);
            progress(bytes.len() as u64, total);
        }
        if !is_page(&bytes) {
            progress(bytes.len() as u64, Some(bytes.len() as u64));
            return Ok(bytes);
        }
        if followed == 1 {
            break;
        }
        let text = String::from_utf8_lossy(&bytes).to_string();
        let Some(found) = page_address(&text) else {
            break;
        };
        address = absolute(&here, &found);
        followed += 1;
    }
    Err("the source sent a page, not a book file; the book was not added".to_string())
}

/// True when the bytes are an HTML page instead of a book file.
fn is_page(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(2048)];
    let text = String::from_utf8_lossy(head).to_ascii_lowercase();
    text.contains("<html") || text.contains("<!doctype html") || text.contains("<meta http-equiv")
}

/// The address that a page says the book is at, from its meta refresh tag.
fn page_address(page: &str) -> Option<String> {
    let document = Html::parse_document(page);
    let selector = Selector::parse("meta[http-equiv]").ok()?;
    for tag in document.select(&selector) {
        let kind = tag.value().attr("http-equiv").unwrap_or("").trim();
        if !kind.eq_ignore_ascii_case("refresh") {
            continue;
        }
        let content = tag.value().attr("content").unwrap_or("");
        let lowered = content.to_ascii_lowercase();
        let Some(start) = lowered.find("url=") else {
            continue;
        };
        let rest = content[start + 4..]
            .trim()
            .trim_start_matches(['"', '\''])
            .trim();
        let end = rest
            .find(|letter: char| letter.is_whitespace() || letter == '"' || letter == '\'')
            .unwrap_or(rest.len());
        let found = rest[..end].trim();
        if found.starts_with("http") || found.starts_with('/') {
            return Some(found.to_string());
        }
    }
    None
}

/// Turn an address of a page into a full one, with the scheme and host of the
/// page that holds it.
fn absolute(base: &str, address: &str) -> String {
    if address.starts_with("http://") || address.starts_with("https://") {
        return address.to_string();
    }
    let Some((scheme, rest)) = base.split_once("://") else {
        return address.to_string();
    };
    let host = rest.split('/').next().unwrap_or("");
    let origin = format!("{scheme}://{host}");
    if let Some(tail) = address.strip_prefix("//") {
        return format!("{scheme}://{tail}");
    }
    if address.starts_with('/') {
        return format!("{origin}{address}");
    }
    let folder = base
        .rsplit_once('/')
        .map(|(folder, _)| folder)
        .unwrap_or(&origin);
    format!("{folder}/{address}")
}

/// Search the store.
///
/// A subject, or no word at all, is answered from the bundled index alone, so
/// the filter works with no network. A word asks the three live feeds and adds
/// their books to the index, then keeps the answer on disk. The answer is never
/// an error for a missing network: the page shows the kept list with a line.
///
/// One live source: an address and the parser that turns its page into books.
type Feed<'a> = (&'a str, fn(&str) -> Vec<CatalogBook>);

pub fn search(cache_path: &Path, query: &str, subject: Option<&str>) -> Catalog {
    let wanted = query.trim();
    if wanted.is_empty() || subject.is_some() {
        return Catalog {
            books: bundled(wanted, subject),
            offline: false,
            cached: false,
            fetched_at: now(),
            notice: None,
        };
    }

    if let Some((fetched_at, books)) = read_from_cache(cache_path, wanted, true) {
        if !books.is_empty() {
            return Catalog {
                books: with_bundled(books, wanted, subject),
                offline: false,
                cached: true,
                fetched_at,
                notice: None,
            };
        }
    }

    let standard = standard_url(wanted);
    let gutenberg = gutenberg_url(wanted);
    let ebooksgratuits = ebooksgratuits_url(wanted);
    let feeds: [Feed; 3] = [
        (&standard, parse_standard_list),
        (&gutenberg, parse_gutenberg_list),
        (&ebooksgratuits, |page| parse_opds(page, "ebooksgratuits")),
    ];
    let mut found: Vec<CatalogBook> = Vec::new();
    let mut trouble: Option<String> = None;
    for (url, parser) in feeds {
        match fetch(url) {
            Ok(page) => found.extend(parser(&page)),
            Err(message) => {
                if trouble.is_none() {
                    trouble = Some(message);
                }
            }
        }
    }

    if found.is_empty() {
        if let Some((fetched_at, books)) = read_from_cache(cache_path, wanted, false) {
            if !books.is_empty() {
                return Catalog {
                    books: with_bundled(books, wanted, subject),
                    offline: trouble.is_some(),
                    cached: true,
                    fetched_at,
                    notice: trouble,
                };
            }
        }
        let books = bundled(wanted, subject);
        let notice = trouble.or_else(|| {
            books
                .is_empty()
                .then(|| "no book for this word".to_string())
        });
        return Catalog {
            books,
            offline: notice.is_some(),
            cached: false,
            fetched_at: now(),
            notice,
        };
    }

    let books = with_bundled(dedupe(found), wanted, subject);
    if let Err(message) = keep_in_cache(cache_path, wanted, &dedupe(books.clone())) {
        return Catalog {
            books,
            offline: false,
            cached: false,
            fetched_at: now(),
            notice: Some(message),
        };
    }
    Catalog {
        books,
        offline: false,
        cached: false,
        fetched_at: now(),
        notice: None,
    }
}

/// The gathered books, with the bundled books the feeds did not list.
fn with_bundled(books: Vec<CatalogBook>, query: &str, subject: Option<&str>) -> Vec<CatalogBook> {
    let mut all = books;
    let known: Vec<String> = all.iter().map(|book| book.id.clone()).collect();
    for book in bundled(query, subject) {
        if !known.contains(&book.id) {
            all.push(book);
        }
    }
    all
}

/// Standard Ebooks first, then Project Gutenberg, one entry per book.
fn dedupe(books: Vec<CatalogBook>) -> Vec<CatalogBook> {
    let mut seen: BTreeMap<String, CatalogBook> = BTreeMap::new();
    for book in books {
        seen.entry(book.id.clone()).or_insert(book);
    }
    let mut all: Vec<CatalogBook> = seen.into_values().collect();
    all.sort_by_key(|book| {
        let rank = if book.source == "standard" { 0 } else { 1 };
        (rank, book.title.to_lowercase())
    });
    all
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GUTENBERG_PAGE: &str = r#"<html><body><ul>
        <li class="booklink">
          <a class="link" href="/ebooks/84">
            <span class="title">Frankenstein; Or, The Modern Prometheus</span>
            <span class="subtitle">Mary Wollstonecraft Shelley</span>
          </a>
        </li>
        <li class="booklink">
          <a class="link" href="/ebooks/1342">
            <span class="title">Pride and Prejudice</span>
            <span class="subtitle">Jane Austen</span>
          </a>
        </li>
        <li class="booklink"><a class="link" href="/ebooks/11"><span class="title">Alice</span></a></li>
    </ul></body></html>"#;

    const STANDARD_PAGE: &str = r#"<html><body><ul>
        <li>
          <p class="ebook-title"><a href="/ebooks/jane-austen/persuasion">Persuasion</a></p>
          <p class="ebook-author"><a href="/ebooks/jane-austen">Jane Austen</a></p>
        </li>
        <li>
          <p class="ebook-title"><a href="/ebooks/fyodor-dostoevsky/crime-and-punishment">Crime and Punishment</a></p>
          <p class="ebook-author"><a href="/ebooks/fyodor-dostoevsky">Fyodor Dostoevsky</a></p>
        </li>
        <li><a href="/ebooks/jane-austen">Jane Austen</a></li>
      </ul></body></html>"#;

    #[test]
    fn a_gutenberg_page_gives_cards_with_links_and_a_rights_note() {
        let books = parse_gutenberg_list(GUTENBERG_PAGE);
        assert_eq!(books.len(), 3);
        let first = books.first().expect("a first book");
        assert_eq!(first.id, "gutenberg:84");
        assert_eq!(first.title, "Frankenstein; Or, The Modern Prometheus");
        assert_eq!(
            first.authors,
            vec!["Mary Wollstonecraft Shelley".to_string()]
        );
        assert_eq!(first.source_url, "https://www.gutenberg.org/ebooks/84");
        assert_eq!(
            first.download_url,
            "https://www.gutenberg.org/ebooks/84.epub3.images"
        );
        assert_eq!(first.cover_licence, "not confirmed");
        assert!(first.rights_note().contains("United States"));
        let last = books.last().expect("a last book");
        assert!(last.authors.is_empty());
    }

    #[test]
    fn a_standard_page_keeps_books_and_skips_author_links() {
        let books = parse_standard_list(STANDARD_PAGE);
        assert_eq!(books.len(), 2);
        let first = books
            .iter()
            .find(|book| book.id == "standard:persuasion")
            .expect("a persuasion book");
        assert_eq!(first.title, "Persuasion");
        assert_eq!(first.authors, vec!["Jane Austen".to_string()]);
        assert_eq!(first.licence, "CC0 1.0");
        assert_eq!(first.cover_licence, "CC0");
        assert_eq!(
            first.download_url,
            "https://standardebooks.org/ebooks/jane-austen/persuasion/downloads/persuasion.epub"
        );
        assert!(first.rights_note().contains("outside the United States"));
    }

    #[test]
    fn a_broken_page_gives_no_book_and_no_panic() {
        assert!(parse_gutenberg_list("<html><body>nothing</body></html>").is_empty());
        assert!(parse_standard_list("<html><body>nothing</body></html>").is_empty());
    }

    #[test]
    fn the_cache_keeps_an_answer_and_gives_it_back() {
        let folder = std::env::temp_dir().join(format!("pagefold-catalog-{}", now()));
        let path = folder.join("store-cache.json");
        let books = parse_gutenberg_list(GUTENBERG_PAGE);
        keep_in_cache(&path, "frankenstein", &books).expect("the cache is written");

        let fresh = read_from_cache(&path, "Frankenstein", true).expect("a fresh answer");
        assert_eq!(fresh.1.len(), 3);
        assert_eq!(
            fresh.1.first().map(|book| book.id.as_str()),
            Some("gutenberg:84")
        );

        let stale = read_from_cache(&path, "frankenstein", false).expect("any answer");
        assert_eq!(stale.1, books);
        assert!(read_from_cache(&path, "nothing like this", true).is_none());
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[test]
    fn the_bundled_index_is_large_and_every_book_is_complete() {
        let books = seed();
        assert!(books.len() >= 1000, "the index is small: {}", books.len());
        // Three sources fill the index. Ebooks libres et gratuits is a live
        // source only: it throttles a burst of file requests, so its files
        // cannot be checked at build time and the index leaves it out.
        for key in ["standard", "gutenberg", "archive"] {
            assert!(
                books.iter().any(|book| book.source == key),
                "no book from {key}"
            );
        }
        for book in &books {
            assert!(source_info(&book.source).is_some(), "{} source", book.id);
        }
        let mut ids = std::collections::BTreeSet::new();
        let mut with_subject = 0;
        for book in &books {
            assert!(ids.insert(book.id.clone()), "repeated id {}", book.id);
            assert_eq!(book.id, format!("{}:{}", book.source, book.source_id));
            assert!(!book.title.trim().is_empty(), "{} has no title", book.id);
            assert!(!book.licence.is_empty(), "{} has no licence", book.id);
            assert!(
                book.licence_url.starts_with("https://"),
                "{} licence",
                book.id
            );
            assert!(
                book.source_url.starts_with("https://"),
                "{} source",
                book.id
            );
            assert!(
                book.download_url.starts_with("https://"),
                "{} file",
                book.id
            );
            assert!(
                book.cover_url
                    .as_deref()
                    .is_some_and(|url| url.starts_with("https://")),
                "{} has no cover address",
                book.id
            );
            assert!(!book.language.is_empty(), "{} has no language", book.id);
            assert!(
                book.rights_note().to_lowercase().contains("public domain"),
                "{} has no rights note",
                book.id
            );
            assert_ne!(
                book.source_name(),
                "Public domain books",
                "{} source",
                book.id
            );
            if let Some(subject) = &book.subject {
                with_subject += 1;
                assert!(
                    SUBJECTS.contains(&subject.as_str()),
                    "{} has an unknown subject {subject}",
                    book.id
                );
            }
        }
        assert!(
            with_subject * 3 >= books.len(),
            "a third of the books must carry a subject"
        );
        for subject in SUBJECTS {
            assert!(
                books
                    .iter()
                    .any(|book| book.subject.as_deref() == Some(subject)),
                "no book for {subject}"
            );
        }
    }

    #[test]
    fn every_source_is_named_once_and_says_what_it_is() {
        assert_eq!(SOURCES.len(), 4);
        for source in SOURCES {
            assert!(!source.name.is_empty());
            assert!(!source.licence.is_empty());
            assert!(source.licence_url.starts_with("https://"));
            assert!(source.rights.to_lowercase().contains("public domain"));
            assert_eq!(
                source_info(source.key).map(|found| found.name),
                Some(source.name)
            );
        }
        assert!(source_info("unknown").is_none());
    }

    #[test]
    fn the_index_answers_a_word_and_a_subject_with_no_network() {
        assert!(!bundled("austen", None).is_empty());
        assert!(bundled("zzzzz", None).is_empty());
        let poetry = bundled("", Some("Poetry"));
        assert!(!poetry.is_empty(), "the index has poetry");
        assert!(poetry
            .iter()
            .all(|book| book.subject.as_deref() == Some("Poetry")));
        let history = bundled("", Some("History"));
        assert!(!history.is_empty());
        assert!(bundled("", Some("Nonsense")).is_empty());
        assert!(
            bundled("poetry", None)
                .iter()
                .any(|book| book.subject.as_deref() == Some("Poetry")),
            "a subject word finds its books"
        );
    }

    #[test]
    fn a_search_keeps_standard_before_gutenberg() {
        let books = dedupe(vec![
            parse_gutenberg_list(GUTENBERG_PAGE)
                .pop()
                .expect("a gutenberg book"),
            parse_standard_list(STANDARD_PAGE)
                .pop()
                .expect("a standard book"),
        ]);
        assert_eq!(
            books.first().map(|book| book.source.as_str()),
            Some("standard")
        );
    }

    #[test]
    fn a_word_finds_a_seed_book_by_title_or_author() {
        assert!(!search_seed("persuasion").is_empty());
        assert!(!search_seed("austen").is_empty());
        assert!(search_seed("zzzzz").is_empty());
    }

    const EGT_FEED: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dcterms="http://purl.org/dc/terms/">
  <title>Ebooks libres et gratuits</title>
  <entry>
    <title>La Femme fidèle</title>
    <id>https://www.ebooksgratuits.com/details.php?book=3543</id>
    <author><name>Undset, Sigrid</name></author>
    <dcterms:language>fr</dcterms:language>
    <link type="text/html" href="https://www.ebooksgratuits.com/details.php?book=3543" rel="alternate"/>
    <link type="application/epub+zip" href="https://www.ebooksgratuits.com/epub/3543.epub" rel="http://opds-spec.org/acquisition"/>
    <category term="Romans" label="Romans"/>
  </entry>
  <entry>
    <title>Un livre sans fichier</title>
    <id>https://www.ebooksgratuits.com/details.php?book=9</id>
    <link type="text/html" href="https://www.ebooksgratuits.com/details.php?book=9" rel="alternate"/>
  </entry>
</feed>"#;

    #[test]
    fn an_opds_feed_gives_books_and_skips_an_entry_without_a_file() {
        let books = parse_opds(EGT_FEED, "ebooksgratuits");
        assert_eq!(books.len(), 1);
        let book = books.first().expect("a first book");
        assert_eq!(book.id, "ebooksgratuits:3543");
        assert_eq!(book.source_id, "3543");
        assert_eq!(book.title, "La Femme fidèle");
        assert_eq!(book.authors, vec!["Undset, Sigrid".to_string()]);
        assert_eq!(book.language, "fr");
        assert_eq!(book.subject.as_deref(), Some("Fiction"));
        assert_eq!(book.source_name(), "Ebooks libres et gratuits");
        assert!(book.rights_note().contains("France"));
        assert_eq!(
            book.download_url,
            "https://www.ebooksgratuits.com/epub/3543.epub"
        );
        assert_eq!(
            book.source_url,
            "https://www.ebooksgratuits.com/details.php?book=3543"
        );
    }

    #[test]
    fn an_unknown_feed_gives_nothing() {
        assert!(parse_opds(EGT_FEED, "unknown").is_empty());
        assert!(parse_opds("<feed>", "ebooksgratuits").is_empty());
    }

    #[test]
    fn the_download_says_how_many_bytes_arrived() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let body = vec![b'P', b'K', 3, 4];
        let mut full = body.clone();
        full.resize(64 * 1024, b'x');
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let total = full.len();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buffer = [0u8; 2048];
                let _ = stream.read(&mut buffer);
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/epub+zip\r\nContent-Length: {total}\r\nConnection: close\r\n\r\n"
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&full);
                let _ = stream.flush();
            }
        });

        let mut steps: Vec<(u64, Option<u64>)> = Vec::new();
        let bytes = download_with(&format!("{address}/book.epub"), |received, size| {
            steps.push((received, size));
        })
        .unwrap();

        assert_eq!(bytes.len(), total);
        assert!(steps.len() > 1, "the bar gets more than one step");
        assert_eq!(steps.first().map(|step| step.0), Some(0));
        assert_eq!(steps.last().map(|step| step.0), Some(total as u64));
        assert_eq!(steps.last().and_then(|step| step.1), Some(total as u64));
        for pair in steps.windows(2) {
            assert!(pair[1].0 >= pair[0].0, "the count only goes up");
        }
    }
}
