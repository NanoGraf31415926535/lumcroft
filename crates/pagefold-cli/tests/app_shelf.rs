//! Tests that the app command layer and the terminal read one shelf.
//!
//! `pagefold-app` is what every command of the window calls. These tests run it
//! next to the real `pagefold-cli` binary, so a book, a position and a mark must
//! cross from one front end to the other.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::{SystemTime, UNIX_EPOCH};

use pagefold_app::Theme;
use pagefold_core::Source;

fn binary() -> &'static str {
    env!("CARGO_BIN_EXE_pagefold-cli")
}

/// A folder and a shelf path that only this test uses.
fn scratch(name: &str) -> (PathBuf, PathBuf) {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let folder = std::env::temp_dir().join(format!("pagefold-app-{name}-{nanos}"));
    std::fs::create_dir_all(&folder).expect("create the folder");
    let shelf = folder.join("shelf.json");
    (folder, shelf)
}

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../pagefold-core/tests/fixtures")
        .join(name)
}

fn run(shelf: &Path, args: &[&str]) -> Output {
    Command::new(binary())
        .arg("--shelf")
        .arg(shelf)
        .args(args)
        .output()
        .expect("the binary runs")
}

fn ok(output: &Output) -> serde_json::Value {
    assert!(
        output.status.success(),
        "the command failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).expect("stdout is one JSON value")
}

#[test]
fn a_book_from_the_app_is_in_the_cli_and_a_cli_position_comes_back() {
    let (folder, path) = scratch("roundtrip");
    let shelf = pagefold_app::shelf_at(&path).expect("open the shelf");
    let file = fixture("sample.fb2");
    let document = pagefold_core::parse_path(&file).expect("parse the fixture");
    let entry = pagefold_app::open_file(&shelf, &file, &document).expect("add the book");
    assert_eq!(entry.title, "Sample FB2");
    assert_eq!(entry.path, file.to_string_lossy());
    assert_eq!(entry.position.chapter, 0);

    // The terminal shows the book that the app added.
    let books = ok(&run(&path, &["shelf", "list", "--json"]));
    let books = books.as_array().expect("an array");
    assert_eq!(books.len(), 1, "one book");
    assert_eq!(books[0]["title"], "Sample FB2");
    assert_eq!(books[0]["format"], "fb2");
    assert_eq!(books[0]["location"], entry.path.as_str());
    let id = books[0]["id"].as_str().expect("an id").to_string();

    // The terminal sets the position.
    let output = run(
        &path,
        &[
            "shelf",
            "position",
            &id,
            "--chapter",
            "3",
            "--block",
            "9",
            "--percent",
            "55",
            "--json",
        ],
    );
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );

    // The app reads the position back, both alone and in the library.
    let place = pagefold_app::position(&shelf, &entry.path).expect("read the position");
    assert_eq!(place.chapter, 3);
    assert_eq!(place.page, 9);
    assert!(
        (place.percent - 0.55).abs() < 0.001,
        "the share was {}",
        place.percent
    );
    let library = pagefold_app::library(&shelf).expect("read the library");
    assert_eq!(library[0].position.chapter, 3);
    assert_eq!(library[0].position.page, 9);

    // A highlight from the app shows in the terminal too.
    let highlight = pagefold_app::add_highlight(&shelf, &entry.path, 1, 2, "a phrase", "yellow")
        .expect("add a highlight");
    assert!(!highlight.id.is_empty());
    let found = ok(&run(
        &path,
        &["shelf", "highlight", &id, "--list", "--json"],
    ));
    assert_eq!(found.as_array().expect("an array").len(), 1);

    let output = run(&path, &["shelf", "show", &id, "--json"]);
    let detail = ok(&output);
    assert_eq!(detail["highlights"].as_array().expect("an array").len(), 1);

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn the_old_store_and_the_old_page_cache_import_one_time() {
    let (folder, path) = scratch("import");
    std::fs::write(
        folder.join("library.json"),
        r#"[{"path":"/books/one.epub","title":"Old Book","author":"Ada","position":{"chapter":2,"page":5,"percent":0.4},"added_at":10,"last_opened":20}]"#,
    )
    .expect("write the old library");
    std::fs::write(
        folder.join("settings.json"),
        r#"{"theme":"sepia","font_size":22.0}"#,
    )
    .expect("write the old settings");

    // A page that the old app kept as a copy of the whole document.
    let mut document = pagefold_core::parse_path(&fixture("sample.md")).expect("parse the fixture");
    document.metadata.source = Some(Source::Url {
        url: "https://example.com/story".to_string(),
    });
    let cache = folder.join("web-cache");
    std::fs::create_dir_all(&cache).expect("make the cache folder");
    std::fs::write(
        cache.join("page.json"),
        serde_json::to_vec(&document).expect("json"),
    )
    .expect("write the old page");

    let shelf = pagefold_app::shelf_at(&path).expect("open the shelf");
    let (books, pages) = pagefold_app::prepare(&shelf, &folder).expect("import");
    assert_eq!((books, pages), (1, 1), "one book and one page");

    let library = pagefold_app::library(&shelf).expect("read the library");
    let old = library
        .iter()
        .find(|entry| entry.path == "/books/one.epub")
        .expect("the old book");
    assert_eq!(old.title, "Old Book");
    assert_eq!(old.author.as_deref(), Some("Ada"));
    assert_eq!(old.position.chapter, 2);
    assert_eq!(old.position.page, 5);

    let settings = pagefold_app::settings(&shelf).expect("read the settings");
    assert_eq!(settings.theme, Theme::Sepia);
    assert_eq!(settings.font_size, 22.0);

    let page = pagefold_app::saved_page(&shelf, "https://example.com/story")
        .expect("read the page")
        .expect("the page came in");
    assert!(!page.chapters.is_empty(), "the page kept its blocks");

    // The terminal shows both, and the books are no longer written by the app.
    let listed = ok(&run(&path, &["shelf", "list", "--json"]));
    let titles: Vec<&str> = listed
        .as_array()
        .expect("an array")
        .iter()
        .filter_map(|book| book["title"].as_str())
        .collect();
    assert!(titles.contains(&"Old Book"), "titles were {titles:?}");

    // A second run brings nothing again.
    let again = pagefold_app::prepare(&shelf, &folder).expect("second import");
    assert_eq!(again, (0, 0));
    assert_eq!(
        pagefold_app::library(&shelf).expect("library").len(),
        library.len(),
        "no book came in twice"
    );

    let _ = std::fs::remove_dir_all(&folder);
}
