//! Tests for the shelf subcommands.
//!
//! Each test runs the real binary against a shelf file of its own, and checks
//! the exit code and the JSON that comes out.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::{SystemTime, UNIX_EPOCH};

fn binary() -> &'static str {
    env!("CARGO_BIN_EXE_pagefold-cli")
}

/// A folder and a shelf path that only this test uses.
fn scratch(name: &str) -> (PathBuf, PathBuf) {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let folder = std::env::temp_dir().join(format!("pagefold-cli-{name}-{nanos}"));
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

/// Add a fixture and return the new book id.
fn add(shelf: &Path, name: &str, extra: &[&str]) -> String {
    let path = fixture(name);
    let path = path.to_str().expect("a path");
    let mut args = vec!["shelf", "add", path, "--json"];
    args.extend_from_slice(extra);
    let output = run(shelf, &args);
    let value = ok(&output);
    value["id"].as_str().expect("an id").to_string()
}

#[test]
fn add_then_list_prints_the_book() {
    let (folder, shelf) = scratch("list");
    let id = add(&shelf, "sample.fb2", &[]);

    let output = run(&shelf, &["shelf", "list", "--json"]);
    let value = ok(&output);
    let books = value.as_array().expect("an array");
    assert_eq!(books.len(), 1);
    assert_eq!(books[0]["id"], id.as_str());
    assert_eq!(books[0]["title"], "Sample FB2");
    assert_eq!(books[0]["format"], "fb2");
    assert_eq!(books[0]["percent"], 0.0);

    // The keys keep the same order, so a diff of two runs is empty.
    let text = String::from_utf8(output.stdout).expect("text");
    let id_at = text.find("\"id\"").expect("id key");
    let title_at = text.find("\"title\"").expect("title key");
    assert!(id_at < title_at, "id comes before title");

    // The plain table has no colour codes.
    let plain = run(&shelf, &["shelf", "list"]);
    assert!(plain.status.success());
    let text = String::from_utf8(plain.stdout).expect("text");
    assert!(!text.contains('\u{1b}'), "no colour escapes");
    assert!(text.starts_with("ID"), "a header line: {text}");

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn list_sorts_and_filters_by_collection() {
    let (folder, shelf) = scratch("filter");
    let fb2 = add(&shelf, "sample.fb2", &[]);
    let _markdown = add(&shelf, "sample.md", &[]);

    let output = run(&shelf, &["collection", "add", "Reading", "--json"]);
    let collection = ok(&output);
    assert_eq!(collection["name"], "Reading");

    let output = run(
        &shelf,
        &[
            "shelf",
            "add",
            fixture("sample.epub").to_str().expect("a path"),
            "--collection",
            "Reading",
            "--json",
        ],
    );
    let _epub = ok(&output);

    let output = run(
        &shelf,
        &["shelf", "list", "--collection", "Reading", "--json"],
    );
    let books = ok(&output);
    assert_eq!(books.as_array().expect("an array").len(), 1);

    let output = run(&shelf, &["shelf", "list", "--sort", "title", "--json"]);
    let books = ok(&output);
    let titles: Vec<&str> = books
        .as_array()
        .expect("an array")
        .iter()
        .filter_map(|book| book["title"].as_str())
        .collect();
    let mut sorted = titles.clone();
    sorted.sort();
    assert_eq!(titles, sorted, "the title order is alphabetical");

    let output = run(
        &shelf,
        &[
            "shelf",
            "position",
            &fb2,
            "--chapter",
            "4",
            "--block",
            "2",
            "--json",
        ],
    );
    let position = ok(&output);
    assert_eq!(position["chapter"], 4);

    let output = run(&shelf, &["shelf", "list", "--sort", "last-read", "--json"]);
    let books = ok(&output);
    assert_eq!(
        books[0]["id"],
        fb2.as_str(),
        "the book read last comes first"
    );

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn search_finds_a_title_an_author_and_mark_text() {
    let (folder, shelf) = scratch("search");
    let id = add(&shelf, "sample.fb2", &[]);

    let output = run(&shelf, &["shelf", "search", "Ada", "--json"]);
    assert_eq!(ok(&output).as_array().expect("an array").len(), 1);

    let output = run(
        &shelf,
        &[
            "shelf",
            "highlight",
            &id,
            "--chapter",
            "0",
            "--block",
            "1",
            "--text",
            "phrase-in-a-highlight",
        ],
    );
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );

    let output = run(
        &shelf,
        &["shelf", "search", "phrase-in-a-highlight", "--json"],
    );
    let books = ok(&output);
    assert_eq!(books[0]["id"], id.as_str());

    let output = run(&shelf, &["shelf", "search", "nothing-here", "--json"]);
    assert_eq!(ok(&output).as_array().expect("an array").len(), 0);

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn show_counts_the_marks_and_a_missing_id_fails() {
    let (folder, shelf) = scratch("show");
    let id = add(&shelf, "sample.fb2", &[]);
    run(
        &shelf,
        &[
            "shelf",
            "highlight",
            &id,
            "--chapter",
            "1",
            "--block",
            "0",
            "--text",
            "a line",
        ],
    );
    run(
        &shelf,
        &[
            "shelf",
            "note",
            &id,
            "--chapter",
            "1",
            "--block",
            "0",
            "--text",
            "a thought",
        ],
    );

    let output = run(&shelf, &["shelf", "show", &id, "--json"]);
    let detail = ok(&output);
    assert_eq!(detail["book"]["id"], id.as_str());
    assert_eq!(detail["highlights"].as_array().expect("an array").len(), 1);
    assert_eq!(detail["notes"].as_array().expect("an array").len(), 1);
    assert!(detail["position"].is_null());

    let output = run(&shelf, &["shelf", "show", "no-such-book", "--json"]);
    assert!(!output.status.success(), "a missing id fails");
    let message = String::from_utf8_lossy(&output.stderr);
    assert!(
        message.contains("there is no book"),
        "message was: {message}"
    );

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn position_reads_and_sets() {
    let (folder, shelf) = scratch("position");
    let id = add(&shelf, "sample.fb2", &[]);

    let output = run(&shelf, &["shelf", "position", &id, "--json"]);
    assert!(ok(&output).is_null(), "no position yet");

    let output = run(
        &shelf,
        &[
            "shelf",
            "position",
            &id,
            "--chapter",
            "2",
            "--block",
            "7",
            "--percent",
            "41.5",
            "--json",
        ],
    );
    let saved = ok(&output);
    assert_eq!(saved["chapter"], 2);
    assert_eq!(saved["block"], 7);

    let output = run(&shelf, &["shelf", "position", &id, "--json"]);
    let stored = ok(&output);
    assert_eq!(stored["chapter"], 2);
    assert_eq!(stored["block"], 7);
    assert_eq!(stored["percent"], 41.5);

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn highlight_and_note_can_be_added_listed_and_removed() {
    let (folder, shelf) = scratch("marks");
    let id = add(&shelf, "sample.fb2", &[]);

    let output = run(
        &shelf,
        &[
            "shelf",
            "highlight",
            &id,
            "--chapter",
            "3",
            "--block",
            "1",
            "--text",
            "keep this",
            "--colour",
            "green",
            "--json",
        ],
    );
    let highlight = ok(&output);
    assert_eq!(highlight["colour"], "green");
    let highlight_id = highlight["id"].as_str().expect("an id").to_string();

    let output = run(&shelf, &["shelf", "highlight", &id, "--list", "--json"]);
    assert_eq!(ok(&output).as_array().expect("an array").len(), 1);

    let output = run(
        &shelf,
        &[
            "shelf",
            "highlight",
            &id,
            "--remove",
            &highlight_id,
            "--json",
        ],
    );
    assert_eq!(ok(&output)["removed"], true);

    let output = run(&shelf, &["shelf", "highlight", &id, "--list", "--json"]);
    assert_eq!(ok(&output).as_array().expect("an array").len(), 0);

    let output = run(
        &shelf,
        &[
            "shelf",
            "note",
            &id,
            "--chapter",
            "3",
            "--block",
            "1",
            "--text",
            "remember",
            "--json",
        ],
    );
    let note = ok(&output);
    assert_eq!(note["text"], "remember");

    let output = run(&shelf, &["shelf", "note", &id, "--list", "--json"]);
    assert_eq!(ok(&output).as_array().expect("an array").len(), 1);

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn settings_keep_typed_values_and_extra_keys() {
    let (folder, shelf) = scratch("settings");
    let output = run(&shelf, &["shelf", "settings", "--json"]);
    assert_eq!(ok(&output)["theme"], "leather");

    let output = run(
        &shelf,
        &[
            "shelf",
            "settings",
            "--set",
            "theme=dark",
            "--set",
            "size=20",
            "--set",
            "hyphenate=yes",
            "--json",
        ],
    );
    let settings = ok(&output);
    assert_eq!(settings["theme"], "dark");
    assert_eq!(settings["size"], 20.0);
    assert_eq!(settings["extra"]["hyphenate"], "yes");

    let output = run(&shelf, &["shelf", "settings", "--json"]);
    assert_eq!(ok(&output)["extra"]["hyphenate"], "yes");

    let output = run(
        &shelf,
        &["shelf", "settings", "--set", "size=big", "--json"],
    );
    assert!(
        !output.status.success(),
        "a size that is not a number fails"
    );

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn collections_can_be_listed_and_removed() {
    let (folder, shelf) = scratch("collections");
    let output = run(&shelf, &["collection", "add", "Later", "--json"]);
    let collection = ok(&output);
    let id = collection["id"].as_str().expect("an id").to_string();

    let output = run(&shelf, &["shelf", "collections", "--json"]);
    let collections = ok(&output);
    assert_eq!(collections[0]["id"], id.as_str());

    let id = add(&shelf, "sample.fb2", &["--collection", "Later"]);
    let output = run(&shelf, &["shelf", "show", &id, "--json"]);
    let detail = ok(&output);
    assert_eq!(detail["book"]["collections"][0], collection["id"]);

    let output = run(&shelf, &["collection", "remove", "Later", "--json"]);
    assert_eq!(ok(&output)["removed"], true);

    let output = run(&shelf, &["shelf", "collections", "--json"]);
    assert_eq!(ok(&output).as_array().expect("an array").len(), 0);

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn remove_deletes_the_book_and_its_marks() {
    let (folder, shelf) = scratch("remove");
    let id = add(&shelf, "sample.fb2", &[]);
    run(
        &shelf,
        &[
            "shelf",
            "note",
            &id,
            "--chapter",
            "0",
            "--block",
            "0",
            "--text",
            "gone soon",
        ],
    );

    let output = run(&shelf, &["shelf", "remove", &id, "--json"]);
    assert_eq!(ok(&output)["removed"], true);

    let output = run(&shelf, &["shelf", "list", "--json"]);
    assert_eq!(ok(&output).as_array().expect("an array").len(), 0);

    let output = run(&shelf, &["shelf", "search", "gone soon", "--json"]);
    assert_eq!(ok(&output).as_array().expect("an array").len(), 0);

    let output = run(&shelf, &["shelf", "remove", &id, "--json"]);
    assert!(!output.status.success(), "a second removal fails");

    let _ = std::fs::remove_dir_all(&folder);
}
