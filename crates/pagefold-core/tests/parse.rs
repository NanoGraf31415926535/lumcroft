use std::path::{Path, PathBuf};

use pagefold_core::{parse_bytes, parse_path, Block, Document, Error, Style, SCHEMA_VERSION};

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn blocks(document: &Document) -> Vec<&Block> {
    document
        .chapters
        .iter()
        .flat_map(|chapter| chapter.blocks.iter())
        .collect()
}

fn chapter_titles(document: &Document) -> Vec<String> {
    document
        .chapters
        .iter()
        .filter_map(|chapter| chapter.title.clone())
        .collect()
}

fn has_style(document: &Document, wanted: &Style) -> bool {
    blocks(document).iter().any(|block| match block {
        Block::Heading { content, .. }
        | Block::Paragraph { content }
        | Block::Quote { content } => content.spans.iter().any(|span| &span.style == wanted),
        Block::List { items, .. } => items
            .iter()
            .any(|item| item.spans.iter().any(|span| &span.style == wanted)),
        _ => false,
    })
}

#[test]
fn text_fixture_parses_into_paragraphs() {
    let document = parse_path(&fixture("sample.txt")).unwrap();
    assert_eq!(document.schema_version, SCHEMA_VERSION);
    assert!(!document.chapters.is_empty());
    assert_eq!(document.metadata.title.as_deref(), Some("sample"));
    assert!(document.metadata.source.is_some());
    assert!(blocks(&document)
        .iter()
        .any(|block| matches!(block, Block::Paragraph { .. })));
    assert!(document.plain_text().contains("plain text fixture"));
}

#[test]
fn markdown_headings_become_chapters() {
    let document = parse_path(&fixture("sample.md")).unwrap();
    let titles = chapter_titles(&document);
    assert!(titles.contains(&"Page one".to_string()));
    assert!(titles.contains(&"Details".to_string()));

    let blocks = blocks(&document);
    assert!(blocks
        .iter()
        .any(|block| matches!(block, Block::Heading { level: 1, .. })));
    assert!(blocks
        .iter()
        .any(|block| matches!(block, Block::Code { .. })));
    assert!(blocks
        .iter()
        .any(|block| matches!(block, Block::Table { .. })));
    assert!(blocks
        .iter()
        .any(|block| matches!(block, Block::Quote { .. })));
    assert!(blocks.iter().any(|block| matches!(block, Block::Divider)));
    assert!(blocks.iter().any(|block| matches!(
        block,
        Block::List {
            ordered: false,
            items,
        } if items.len() == 2
    )));
    assert!(has_style(&document, &Style::Bold));
    assert!(has_style(&document, &Style::Italic));
    assert!(has_style(
        &document,
        &Style::Link {
            href: "https://example.com".to_string()
        }
    ));
}

#[test]
fn html_h1_to_h3_start_chapters() {
    let document = parse_path(&fixture("sample.html")).unwrap();
    assert_eq!(document.metadata.title.as_deref(), Some("Sample page"));
    assert_eq!(document.metadata.author.as_deref(), Some("Ada Example"));
    assert_eq!(document.metadata.language.as_deref(), Some("en"));
    assert_eq!(chapter_titles(&document), vec!["Opening", "Second part"]);

    let blocks = blocks(&document);
    assert!(blocks
        .iter()
        .any(|block| matches!(block, Block::Heading { level: 2, .. })));
    assert!(blocks.iter().any(|block| matches!(
        block,
        Block::Code {
            language: Some(language),
            ..
        } if language == "rust"
    )));
    assert!(has_style(&document, &Style::Bold));
    assert!(has_style(&document, &Style::Italic));
}

#[test]
fn epub_spine_items_become_chapters() {
    let document = parse_path(&fixture("sample.epub")).unwrap();
    assert_eq!(document.metadata.title.as_deref(), Some("Sample EPUB"));
    assert_eq!(document.metadata.author.as_deref(), Some("Ada Example"));
    assert_eq!(document.metadata.language.as_deref(), Some("en"));
    assert_eq!(
        chapter_titles(&document),
        vec!["Chapter one", "Chapter two"]
    );

    let cover = document.metadata.cover.as_ref().unwrap();
    assert_eq!(cover.media_type.as_deref(), Some("image/png"));
    assert!(cover.data_base64.is_some());

    let image = document.chapters[0]
        .blocks
        .iter()
        .find_map(|block| match block {
            Block::Image(image) => Some(image),
            _ => None,
        })
        .unwrap();
    assert_eq!(image.alt.as_deref(), Some("cover"));
    assert!(image.data_base64.is_some());
}

#[test]
fn docx_parses_headings_lists_and_tables() {
    let document = parse_path(&fixture("sample.docx")).unwrap();
    assert_eq!(document.metadata.title.as_deref(), Some("Sample DOCX"));
    assert_eq!(document.metadata.author.as_deref(), Some("Ada Example"));
    assert_eq!(document.metadata.language.as_deref(), Some("en"));
    assert_eq!(
        chapter_titles(&document),
        vec!["Sample DOCX", "Second part"]
    );

    let blocks = blocks(&document);
    assert!(blocks.iter().any(|block| matches!(
        block,
        Block::List {
            ordered: false,
            items,
        } if items.len() == 2
    )));
    let table = blocks
        .iter()
        .find_map(|block| match block {
            Block::Table { header, rows } => Some((header, rows)),
            _ => None,
        })
        .unwrap();
    assert_eq!(table.0.len(), 2);
    assert_eq!(table.1.len(), 1);
    assert!(has_style(&document, &Style::Bold));
    assert!(has_style(
        &document,
        &Style::Link {
            href: "https://example.com".to_string()
        }
    ));
}

#[test]
fn pdf_pages_reflow_into_one_book_with_page_count_and_cover() {
    let document = parse_path(&fixture("sample.pdf")).unwrap();
    assert_eq!(document.metadata.title.as_deref(), Some("sample"));
    assert_eq!(document.metadata.page_count, Some(2));
    assert!(document.metadata.cover.is_some());
    assert_eq!(document.chapters.len(), 1);
    let text = document.plain_text();
    assert!(text.contains("Page one"), "text was: {text}");
    assert!(text.contains("Page two"), "text was: {text}");
    assert!(text.find("Page one").unwrap() < text.find("Page two").unwrap());
}

#[test]
fn image_becomes_a_one_page_document() {
    let document = parse_path(&fixture("sample.png")).unwrap();
    assert_eq!(document.chapters.len(), 1);
    let image = match &document.chapters[0].blocks[0] {
        Block::Image(image) => image,
        other => panic!("unexpected block: {other:?}"),
    };
    assert_eq!(image.media_type.as_deref(), Some("image/png"));
    assert!(image.data_base64.is_some());
    assert!(document.metadata.cover.is_some());
}

#[test]
fn old_word_file_asks_for_a_newer_copy() {
    let mut bytes = vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    bytes.resize(64, 0);
    let error = parse_bytes(&bytes, Some(Path::new("old.doc"))).unwrap_err();
    assert!(
        matches!(error, Error::UnsupportedFormat { ref format, .. } if format == "old Word file"),
        "unexpected error: {error}"
    );
    assert!(error.to_string().contains("DOCX or RTF"));
}

#[test]
fn log_files_are_text() {
    let document = parse_path(&fixture("sample.log")).unwrap();
    let text = document.plain_text();
    assert!(text.contains("pagefold: start"), "text was: {text}");
    assert!(text.contains("cannot read book.epub"), "text was: {text}");
}

#[test]
fn unknown_text_file_is_shown_in_a_monospace_block() {
    let bytes = b"SELECT title\nFROM books\nWHERE year > 2000;\n";
    let document = parse_bytes(bytes, Some(Path::new("query.sql"))).unwrap();
    assert_eq!(document.chapters.len(), 1);
    let block = &document.chapters[0].blocks[0];
    assert!(
        matches!(block, Block::Code { language: None, .. }),
        "{block:?}"
    );
    assert!(document.plain_text().contains("SELECT title"));
    assert!(document.plain_text().contains("WHERE year > 2000;"));
}

#[test]
fn latin1_text_is_still_shown_as_text() {
    let bytes = [b'c', b'a', b'f', 0xE9, b'\n'];
    let document = parse_bytes(&bytes, Some(Path::new("notes.cfg"))).unwrap();
    assert!(document.plain_text().contains("caf\u{e9}"));
}

#[test]
fn empty_input_is_rejected() {
    let error = parse_bytes(&[], Some(Path::new("empty.txt"))).unwrap_err();
    assert!(matches!(error, Error::InvalidDocument { .. }));
}

#[test]
fn random_bytes_are_rejected() {
    let error = parse_bytes(&[0u8; 32], Some(Path::new("book.bin"))).unwrap_err();
    assert!(matches!(error, Error::UnsupportedFormat { .. }));
    assert!(error.to_string().contains("Pagefold cannot read this file"));
}

#[test]
fn broken_pdf_returns_an_error() {
    let result = parse_bytes(b"%PDF-1.4\nbroken", Some(Path::new("broken.pdf")));
    assert!(result.is_err());
}

#[test]
fn document_round_trips_through_json() {
    let document = parse_path(&fixture("sample.md")).unwrap();
    let json = serde_json::to_string(&document).unwrap();
    let parsed: Document = serde_json::from_str(&json).unwrap();
    assert_eq!(document, parsed);
}

#[test]
fn missing_file_gives_an_io_error() {
    let error = parse_path(&fixture("does-not-exist.txt")).unwrap_err();
    assert!(matches!(error, Error::Io { .. }));
}

#[test]
fn any_code_file_is_shown_as_text() {
    for (name, body) in [
        ("main.rs", "fn main() {\n    println!(\"hi\");\n}\n"),
        ("tool.py", "def main():\n    print('hi')\n"),
        ("Cargo.toml", "[package]\nname = \"demo\"\n"),
        ("setup.ini", "[server]\nport = 8080\n"),
        ("query.sql", "SELECT title FROM books;\n"),
        ("fix.diff", "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n"),
    ] {
        let document = parse_bytes(body.as_bytes(), Some(Path::new(name))).unwrap();
        let block = &document.chapters[0].blocks[0];
        assert!(matches!(block, Block::Code { .. }), "{name}: {block:?}");
        let first = body.lines().next().unwrap();
        assert!(document.plain_text().contains(first), "{name}");
    }
}

fn scratch_folder(name: &str) -> PathBuf {
    let folder = std::env::temp_dir().join(format!("pagefold-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    folder
}

#[test]
fn an_image_outside_the_document_folder_is_refused() {
    let outer = scratch_folder("outside");
    let inner = outer.join("book");
    std::fs::create_dir_all(&inner).unwrap();
    std::fs::write(outer.join("secret.txt"), "secret").unwrap();
    std::fs::write(
        inner.join("page.md"),
        "![a](../secret.txt)\n\n![b](/etc/passwd)\n\n![c](missing.png)\n",
    )
    .unwrap();

    let document = parse_path(&inner.join("page.md")).unwrap();
    let notes: Vec<String> = blocks(&document)
        .iter()
        .filter_map(|block| match block {
            Block::Image(asset) => Some(asset.note.clone().unwrap_or_default()),
            _ => None,
        })
        .collect();
    assert_eq!(notes.len(), 3, "notes: {notes:?}");
    for note in &notes {
        assert!(!note.is_empty(), "a refused image needs a note");
        assert!(
            note.contains("document folder") || note.contains("not found"),
            "unclear note: {note}"
        );
    }
    for block in blocks(&document) {
        if let Block::Image(asset) = block {
            assert!(asset.data_base64.is_none(), "a refused image was embedded");
        }
    }
    let _ = std::fs::remove_dir_all(&outer);
}

#[test]
fn an_image_next_to_the_document_is_embedded() {
    let folder = scratch_folder("inside");
    std::fs::copy(fixture("sample.png"), folder.join("picture.png")).unwrap();
    std::fs::write(folder.join("page.md"), "![a](picture.png)\n").unwrap();
    let document = parse_path(&folder.join("page.md")).unwrap();
    let image = blocks(&document)
        .iter()
        .find_map(|block| match block {
            Block::Image(asset) => Some(asset),
            _ => None,
        })
        .unwrap();
    assert!(image.data_base64.is_some(), "{image:?}");
    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn a_file_larger_than_the_limit_is_refused() {
    let bytes = vec![b'a'; (64 * 1024 * 1024) + 1];
    let error = parse_bytes(&bytes, Some(Path::new("big.log"))).unwrap_err();
    assert!(error.to_string().contains("larger than 64 MB"), "{error}");
}
