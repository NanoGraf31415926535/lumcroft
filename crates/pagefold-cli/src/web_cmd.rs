//! `pagefold web`: read one page, or show what the reader does with it.
//!
//! The same extraction code runs here as in the window, so the report shows
//! exactly what the reader will keep and what it will leave out.

use std::path::Path;

use pagefold_web::Inspection;
use scraper::{Html, Selector};
use url::Url;

/// Address used for a saved file that does not name one.
const FALLBACK_BASE: &str = "https://example.com/page.html";

/// Read a page and print it.
pub fn read(target: &str, json: bool) -> Result<(), String> {
    let document = match local_file(target) {
        Some(path) => {
            let html = std::fs::read_to_string(&path)
                .map_err(|error| format!("cannot read {}: {error}", path.display()))?;
            let base = base_for(&html, target);
            pagefold_web::inspect_html(&html, &base)
                .map(|inspection| inspection.document)
                .map_err(|error| error.to_string())?
        }
        None => pagefold_web::load(target).map_err(|error| error.to_string())?,
    };
    if json {
        let model = serde_json::to_string_pretty(&document)
            .map_err(|error| format!("cannot write JSON: {error}"))?;
        println!("{model}");
    } else {
        println!("{}", document.plain_text());
    }
    if let Some(via) = &document.metadata.read_via {
        eprintln!("read through {via}");
    }
    Ok(())
}

/// Show what the reader keeps and what it leaves out.
pub fn inspect(target: &str, why: bool, base: Option<String>) -> Result<(), String> {
    let inspection = match local_file(target) {
        Some(path) => {
            let html = std::fs::read_to_string(&path)
                .map_err(|error| format!("cannot read {}: {error}", path.display()))?;
            let base = base.unwrap_or_else(|| base_for(&html, target));
            pagefold_web::inspect_html(&html, &base).map_err(|error| error.to_string())?
        }
        None => {
            let page = pagefold_web::fetch(target).map_err(|error| error.to_string())?;
            pagefold_web::inspect_html(&page.html, page.url.as_ref())
                .map_err(|error| error.to_string())?
        }
    };
    print_report(&inspection, why);
    Ok(())
}

fn print_report(inspection: &Inspection, why: bool) {
    println!(
        "title: {}",
        inspection
            .document
            .metadata
            .title
            .clone()
            .unwrap_or_default()
    );
    println!("url: {}", inspection.url);
    println!("blocks: {}", inspection.blocks);
    println!("characters: {}", inspection.characters);
    println!(
        "source: {}",
        inspection
            .read_via
            .clone()
            .unwrap_or_else(|| "local page".to_string())
    );
    println!("dropped: {}", inspection.dropped.len());
    if why {
        for drop in &inspection.dropped {
            println!(
                "  {:<13} {:<8} {:>5}  {}",
                drop.reason, drop.tag, drop.characters, drop.text
            );
        }
    }
    println!();
    println!("{}", inspection.document.plain_text());
}

/// The file at this path, when the target is a local file.
///
/// A folder that holds a saved page, as the corpus keeps them, is accepted
/// too: the page is then `page.html` in that folder.
fn local_file(target: &str) -> Option<std::path::PathBuf> {
    let path = Path::new(target);
    if path.is_file() {
        return Some(path.to_path_buf());
    }
    let page = path.join("page.html");
    if page.is_file() {
        return Some(page);
    }
    None
}

/// The address that a saved page was fetched from, when the page says so.
///
/// A saved page usually keeps its own address in `rel="canonical"` or in
/// `og:url`. Without one, a made up address keeps relative links usable and
/// never touches the network.
fn base_for(html: &str, target: &str) -> String {
    let document = Html::parse_document(html);
    let canonical = Selector::parse("link[rel~='canonical']").expect("static selector");
    if let Some(href) = document
        .select(&canonical)
        .next()
        .and_then(|link| link.value().attr("href"))
    {
        if let Ok(url) = Url::parse(href) {
            return url.to_string();
        }
    }
    let meta = Selector::parse("meta[property='og:url']").expect("static selector");
    if let Some(content) = document
        .select(&meta)
        .next()
        .and_then(|meta| meta.value().attr("content"))
    {
        if let Ok(url) = Url::parse(content) {
            return url.to_string();
        }
    }
    if let Ok(url) = Url::parse(target) {
        if matches!(url.scheme(), "http" | "https") {
            return url.to_string();
        }
    }
    FALLBACK_BASE.to_string()
}
