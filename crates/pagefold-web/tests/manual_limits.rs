//! The manual states the web limits. This test reads the same file and checks
//! each value against the constant that the fetcher uses.

use pagefold_web::net::MAX_REDIRECTS;
use pagefold_web::{MAX_IMAGES, MAX_IMAGE_BYTES, MAX_PAGES, MAX_PAGE_BYTES};

fn manual() -> serde_json::Value {
    serde_json::from_str(include_str!("../../../apps/desktop/src/manual.json"))
        .expect("the shared manual is valid JSON")
}

fn megabytes(bytes: usize) -> String {
    format!("{} MB", bytes / (1024 * 1024))
}

#[test]
fn every_web_limit_matches_its_constant() {
    let manual = manual();
    let topic = manual["topics"]
        .as_array()
        .expect("topics")
        .iter()
        .find(|topic| topic["id"] == "book-wont-open")
        .expect("the book-wont-open topic");
    for limit in topic["limits"].as_array().expect("limits") {
        let key = limit["key"].as_str().expect("a key");
        let value = limit["value"].as_str().expect("a value");
        let want = match key {
            "max_page" => megabytes(MAX_PAGE_BYTES),
            "max_image" => megabytes(MAX_IMAGE_BYTES),
            "max_pages" => MAX_PAGES.to_string(),
            "max_images" => MAX_IMAGES.to_string(),
            "max_redirects" => MAX_REDIRECTS.to_string(),
            _ => continue,
        };
        assert_eq!(value, want, "{key} does not match its constant");
    }
}
