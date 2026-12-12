use std::path::PathBuf;
use std::process::Command;

const FIXTURES: [&str; 7] = [
    "sample.txt",
    "sample.md",
    "sample.html",
    "sample.epub",
    "sample.docx",
    "sample.pdf",
    "sample.png",
];

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../pagefold-core/tests/fixtures")
        .join(name)
}

#[test]
fn dump_prints_valid_json_for_every_format() {
    for name in FIXTURES {
        let output = Command::new(env!("CARGO_BIN_EXE_pagefold-cli"))
            .args(["dump", fixture(name).to_str().unwrap()])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "dump failed for {name}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let document: pagefold_core::Document = serde_json::from_slice(&output.stdout)
            .unwrap_or_else(|error| panic!("dump gave bad JSON for {name}: {error}"));
        assert!(!document.chapters.is_empty(), "no chapters for {name}");
    }
}

#[test]
fn text_prints_plain_text_for_every_format() {
    for name in FIXTURES {
        let output = Command::new(env!("CARGO_BIN_EXE_pagefold-cli"))
            .args(["text", fixture(name).to_str().unwrap()])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "text failed for {name}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let text = String::from_utf8_lossy(&output.stdout);
        assert!(!text.trim().is_empty(), "empty text for {name}");
    }
}

#[test]
fn a_bad_file_exits_with_a_message() {
    let output = Command::new(env!("CARGO_BIN_EXE_pagefold-cli"))
        .args(["dump", fixture("missing.txt").to_str().unwrap()])
        .output()
        .unwrap();
    assert!(!output.status.success());
    let message = String::from_utf8_lossy(&output.stderr);
    assert!(message.contains("cannot read"), "message was: {message}");
}
