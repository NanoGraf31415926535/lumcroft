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
fn pdf_pages_become_chapters() {
    let document = parse_path(&fixture("sample.pdf")).unwrap();
    assert_eq!(chapter_titles(&document), vec!["Page 1", "Page 2"]);
    let text = document.plain_text();
    assert!(text.contains("Page one"), "text was: {text}");
    assert!(text.contains("Page two"), "text was: {text}");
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
fn mobi_is_detected_and_rejected() {
    let mut bytes = vec![0u8; 128];
    bytes[60..68].copy_from_slice(b"BOOKMOBI");
    let error = parse_bytes(&bytes, None).unwrap_err();
    assert!(
        matches!(error, Error::UnsupportedFormat { ref format, .. } if format == "MOBI"),
        "unexpected error: {error}"
    );
}

#[test]
fn azw3_extension_is_rejected() {
    let error = parse_bytes(b"not a book", Some(Path::new("book.azw3"))).unwrap_err();
    assert!(
        matches!(error, Error::UnsupportedFormat { ref format, .. } if format == "AZW3"),
        "unexpected error: {error}"
    );
}

#[test]
fn empty_input_is_rejected() {
    let error = parse_bytes(&[], Some(Path::new("empty.txt"))).unwrap_err();
    assert!(matches!(error, Error::InvalidDocument { .. }));
}

#[test]
fn random_bytes_are_rejected() {
    let error = parse_bytes(&[0u8; 32], Some(Path::new("book.bin"))).unwrap_err();
    assert!(matches!(error, Error::UnknownFormat { .. }));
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
