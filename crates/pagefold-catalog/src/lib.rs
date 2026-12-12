//! The free book store: Standard Ebooks first, Project Gutenberg second.
//!
//! The store shows a small list that ships with the app, adds the results of two
//! list pages when there is a network, and keeps those results in one file on
//! disk so a second visit costs nothing. Every book carries its source link and
//! its rights note, as `docs/free-books-store.md` asks.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};

/// One book in the store. The fields follow `docs/free-books-store.md`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogBook {
    /// One key across sources, such as `gutenberg:84`.
    pub id: String,
    /// `standard` or `gutenberg`.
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
}

impl CatalogBook {
    /// The name of the source as a reader sees it.
    pub fn source_name(&self) -> &'static str {
        if self.source == "standard" {
            "Standard Ebooks"
        } else {
            "Project Gutenberg"
        }
    }

    /// The rights note that sits under the book.
    pub fn rights_note(&self) -> &'static str {
        if self.source == "standard" {
            "Public domain (CC0 1.0). May still be in copyright outside the United States."
        } else {
            "Public domain in the United States. Check the law of your own country."
        }
    }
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
        });
    }
    books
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
    let client = client(120)?;
    let mut address = url.to_string();
    let mut followed = 0;
    loop {
        let response = client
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
        let bytes = response
            .bytes()
            .map(|bytes| bytes.to_vec())
            .map_err(|_| "the book file cannot be read".to_string())?;
        if !is_page(&bytes) {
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

/// Search both sources, then fall back to the file on disk and the seed list.
///
/// The answer is never an error for a missing network: the page shows the kept
/// list with a clear line instead.
pub fn search(cache_path: &Path, query: &str) -> Catalog {
    if query.trim().is_empty() {
        let books = seed();
        return Catalog {
            books,
            offline: false,
            cached: false,
            fetched_at: now(),
            notice: None,
        };
    }

    if let Some((fetched_at, books)) = read_from_cache(cache_path, query, true) {
        if !books.is_empty() {
            return Catalog {
                books: with_seed(books, query),
                offline: false,
                cached: true,
                fetched_at,
                notice: None,
            };
        }
    }

    let mut found: Vec<CatalogBook> = Vec::new();
    let mut trouble: Option<String> = None;
    for (url, parser) in [
        (
            standard_url(query),
            parse_standard_list as fn(&str) -> Vec<CatalogBook>,
        ),
        (
            gutenberg_url(query),
            parse_gutenberg_list as fn(&str) -> Vec<CatalogBook>,
        ),
    ] {
        match fetch(&url) {
            Ok(page) => found.extend(parser(&page)),
            Err(message) => {
                if trouble.is_none() {
                    trouble = Some(message);
                }
            }
        }
    }

    if found.is_empty() {
        if let Some((fetched_at, books)) = read_from_cache(cache_path, query, false) {
            if !books.is_empty() {
                return Catalog {
                    books: with_seed(books, query),
                    offline: trouble.is_some(),
                    cached: true,
                    fetched_at,
                    notice: trouble,
                };
            }
        }
        return Catalog {
            books: search_seed(query),
            offline: trouble.is_some(),
            cached: false,
            fetched_at: now(),
            notice: trouble.or_else(|| Some("the sources have no book for this word".to_string())),
        };
    }

    let books = dedupe(found);
    if let Err(message) = keep_in_cache(cache_path, query, &books) {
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

/// The gathered books, with the seed books that the sources did not list.
fn with_seed(books: Vec<CatalogBook>, query: &str) -> Vec<CatalogBook> {
    let mut all = books;
    let known: Vec<String> = all.iter().map(|book| book.id.clone()).collect();
    for book in search_seed(query) {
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
    fn the_seed_list_is_standard_first_and_whole() {
        let books = seed();
        assert!(books.len() >= 12);
        let first = books.first().expect("a first seed book");
        assert_eq!(first.source, "standard");
        assert!(books.iter().any(|book| book.source == "gutenberg"));
        for book in &books {
            assert!(book.source_url.starts_with("https://"));
            assert!(book.download_url.starts_with("https://"));
            assert!(!book.licence.is_empty());
            assert!(!book.language.is_empty());
        }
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
}
