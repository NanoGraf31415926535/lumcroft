//! The browser's reader mode on real saved pages.
//!
//! Five pages of the corpus stand for the kinds of site a reader opens: a
//! news article, a blog post, a Wikipedia page, a documentation page and a
//! plain service page with no article element. The test never uses the
//! network; the page HTML is the copy the site served.

use std::fs;
use std::path::PathBuf;

use lumcroft_web::inspect_html;

fn normalize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut space = true;
    for character in text.chars() {
        if character.is_alphanumeric() {
            for lower in character.to_lowercase() {
                out.push(lower);
            }
            space = false;
        } else if !space {
            out.push(' ');
            space = true;
        }
    }
    out.trim().to_string()
}

fn load(folder: &str) -> (String, serde_json::Value) {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/corpus")
        .join(folder);
    let html = fs::read_to_string(root.join("page.html"))
        .unwrap_or_else(|error| panic!("{folder}: cannot read page.html: {error}"));
    let expect: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(root.join("expect.json"))
            .unwrap_or_else(|error| panic!("{folder}: cannot read expect.json: {error}")),
    )
    .unwrap_or_else(|error| panic!("{folder}: expect.json is broken: {error}"));
    (html, expect)
}

fn check(folder: &str, site: &str, author: Option<&str>, published: Option<&str>) {
    let (html, expect) = load(folder);
    let url = expect["url"].as_str().expect("url");
    let inspection = inspect_html(&html, url)
        .unwrap_or_else(|error| panic!("{folder}: the page is not readable: {error}"));
    let metadata = &inspection.document.metadata;
    let title = normalize(metadata.title.as_deref().unwrap_or(""));
    assert!(
        title.contains(&normalize(expect["title"].as_str().unwrap_or(""))),
        "{folder}: title {:?}",
        metadata.title
    );
    assert_eq!(
        metadata.site.as_deref(),
        Some(site),
        "{folder}: site {:?}",
        metadata.site
    );
    if let Some(wanted) = author {
        assert_eq!(
            metadata.author.as_deref(),
            Some(wanted),
            "{folder}: author {:?}",
            metadata.author
        );
    }
    if let Some(wanted) = published {
        let got = metadata.published.as_deref().unwrap_or("");
        assert!(
            got.starts_with(wanted),
            "{folder}: published {got:?} does not start with {wanted:?}"
        );
    }
    let text = normalize(&inspection.document.plain_text());
    for phrase in expect["must_contain"].as_array().into_iter().flatten() {
        let phrase = phrase.as_str().unwrap_or("");
        assert!(
            text.contains(&normalize(phrase)),
            "{folder}: the article is missing {phrase:?}"
        );
    }
    for phrase in expect["must_not_contain"].as_array().into_iter().flatten() {
        let phrase = phrase.as_str().unwrap_or("");
        assert!(
            !text.contains(&normalize(phrase)),
            "{folder}: menu or furniture was kept: {phrase:?}"
        );
    }
}

#[test]
fn five_real_sites_give_clean_reader_text_and_metadata() {
    // A news article.
    check(
        "01-news-bbc",
        "bbc.com",
        Some("Jaroslav Lukiv"),
        Some("2026-12-12"),
    );
    // A personal blog post.
    check(
        "06-blog-jvns",
        "Julia Evans",
        Some("Julia Evans"),
        Some("2024-02-16"),
    );
    // A Wikipedia page.
    check("10-wiki-boilerplate", "en.wikipedia.org", None, None);
    // A documentation page.
    check("11-docs-python", "Python documentation", None, None);
    // A plain page with no article element.
    check("14-gov-vehicle-tax", "GOV.UK", None, Some("2011-11-09"));
}

#[test]
fn a_page_with_no_main_text_is_not_read_as_an_article() {
    let html = "<!doctype html><html><head><title>Sign in</title></head>\
                <body><nav><a href=\"/\">Home</a></nav><form><button>Sign in</button></form></body></html>";
    let error = inspect_html(html, "https://example.com/sign-in").unwrap_err();
    assert!(error.to_string().contains("no article text"), "{error}");
}
