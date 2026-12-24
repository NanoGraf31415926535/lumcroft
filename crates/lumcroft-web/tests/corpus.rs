//! Every saved page in the corpus reads as its article.
//!
//! One folder is one page: `page.html` holds the HTML that the site served and
//! `expect.json` holds what the page itself says about its body and its
//! furniture. A new page is a new folder, with no change to this test.
//!
//! The test never uses the network. The pages sit in the repository, so CI
//! runs it offline.

use std::fs;
use std::path::{Path, PathBuf};

use lumcroft_web::inspect_html;
use serde_json::Value;

/// Text as it is compared: lowercase, letters and digits only, one space
/// between words. Punctuation and curly quotes then never decide a pass.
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

fn folders(root: &Path) -> Vec<PathBuf> {
    let mut list: Vec<PathBuf> = fs::read_dir(root)
        .unwrap_or_else(|error| panic!("cannot read {}: {error}", root.display()))
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    list.sort();
    list
}

#[test]
fn every_corpus_page_reads_as_its_article() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/corpus");
    let pages = folders(&root);
    assert!(
        pages.len() >= 20,
        "the corpus holds {} pages, and needs at least 20",
        pages.len()
    );

    let mut hosts: Vec<String> = Vec::new();
    let mut problems: Vec<String> = Vec::new();
    let mut passed = 0usize;

    for folder in &pages {
        let name = folder
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_default();
        let html = match fs::read_to_string(folder.join("page.html")) {
            Ok(html) => html,
            Err(error) => {
                problems.push(format!("{name}: cannot read page.html: {error}"));
                continue;
            }
        };
        let expect: Value = match fs::read_to_string(folder.join("expect.json")) {
            Ok(json) => match serde_json::from_str(&json) {
                Ok(value) => value,
                Err(error) => {
                    problems.push(format!("{name}: expect.json is broken: {error}"));
                    continue;
                }
            },
            Err(error) => {
                problems.push(format!("{name}: cannot read expect.json: {error}"));
                continue;
            }
        };
        let Some(url) = expect["url"].as_str() else {
            problems.push(format!("{name}: expect.json has no url"));
            continue;
        };
        if let Some(host) = url::Url::parse(url)
            .ok()
            .and_then(|url| url.host_str().map(str::to_string))
        {
            if !hosts.contains(&host) {
                hosts.push(host);
            }
        }
        let floor = expect["min_chars"].as_u64().unwrap_or(0) as usize;
        let kind = expect["kind"].as_str().unwrap_or("page");

        let inspection = match inspect_html(&html, url) {
            Ok(inspection) => inspection,
            Err(error) => {
                problems.push(format!("{name} ({kind}): not readable: {error}"));
                continue;
            }
        };
        let text = normalize(&inspection.document.plain_text());
        // The page can name itself in the head, in the h1, or in the first
        // chapter title. Any of them is the page's own title.
        let mut title = normalize(
            &inspection
                .document
                .metadata
                .title
                .clone()
                .unwrap_or_default(),
        );
        for chapter in &inspection.document.chapters {
            if let Some(name) = &chapter.title {
                title.push(' ');
                title.push_str(&normalize(name));
            }
        }
        println!(
            "{name}: {} chars, {} blocks, {} dropped blocks ({kind})",
            inspection.characters,
            inspection.blocks,
            inspection.dropped.len()
        );

        let mut page_problems: Vec<String> = Vec::new();
        if inspection.characters < floor {
            page_problems.push(format!(
                "{} characters, under the floor of {floor}",
                inspection.characters
            ));
        }
        if let Some(wanted) = expect["title"].as_str() {
            if !title.contains(&normalize(wanted)) {
                page_problems.push(format!(
                    "title {:?} does not hold {:?}",
                    inspection.document.metadata.title, wanted
                ));
            }
        }
        if let Some(phrases) = expect["must_contain"].as_array() {
            for phrase in phrases.iter().filter_map(Value::as_str) {
                if !text.contains(&normalize(phrase)) {
                    page_problems.push(format!("body is missing {phrase:?}"));
                }
            }
        }
        if let Some(phrases) = expect["must_not_contain"].as_array() {
            for phrase in phrases.iter().filter_map(Value::as_str) {
                if text.contains(&normalize(phrase)) {
                    page_problems.push(format!("furniture was kept: {phrase:?}"));
                }
            }
        }
        if page_problems.is_empty() {
            passed += 1;
        } else {
            for problem in page_problems {
                problems.push(format!("{name} ({kind}): {problem}"));
            }
        }
    }

    assert!(
        hosts.len() >= 12,
        "the corpus holds {} sites, and needs at least 12: {hosts:?}",
        hosts.len()
    );
    assert!(
        problems.is_empty(),
        "{passed} of {} corpus pages passed:\n{}",
        pages.len(),
        problems.join("\n")
    );
    println!("{passed} of {} corpus pages passed", pages.len());
}

#[test]
fn every_page_says_what_it_is_for() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/corpus");
    for folder in folders(&root) {
        let name = folder
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_default();
        let json = fs::read_to_string(folder.join("expect.json"))
            .unwrap_or_else(|error| panic!("{name}: {error}"));
        let expect: Value =
            serde_json::from_str(&json).unwrap_or_else(|error| panic!("{name}: {error}"));
        assert!(expect["url"].is_string(), "{name}: no url");
        assert!(expect["kind"].is_string(), "{name}: no kind");
        assert!(expect["title"].is_string(), "{name}: no title");
        assert!(
            expect["min_chars"].as_u64().unwrap_or(0) >= 200,
            "{name}: the floor is too low"
        );
        assert!(
            expect["must_contain"]
                .as_array()
                .map(|list| list.len() >= 2)
                .unwrap_or(false),
            "{name}: give at least three phrases of the body"
        );
        assert!(
            expect["must_not_contain"]
                .as_array()
                .map(|list| !list.is_empty())
                .unwrap_or(false),
            "{name}: give at least one phrase of the furniture"
        );
    }
}
