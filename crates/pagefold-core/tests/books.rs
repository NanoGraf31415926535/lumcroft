//! Real books, read from the EPUB files that the desktop reader tests use.
//!
//! Every file is a Project Gutenberg EPUB with no images, in the United States
//! public domain. The sources are named in
//! `apps/desktop/tests/fixtures/books/sources.md`.

use std::path::PathBuf;

use pagefold_core::{parse_bytes, parse_path, Block, Chapter, Document};

fn book(name: &str) -> Document {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../apps/desktop/tests/fixtures/books")
        .join(name);
    parse_path(&path).unwrap_or_else(|error| panic!("cannot read {}: {error}", path.display()))
}

fn chapter<'a>(document: &'a Document, title: &str) -> &'a Chapter {
    document
        .chapters
        .iter()
        .find(|chapter| chapter.title.as_deref() == Some(title))
        .unwrap_or_else(|| panic!("no chapter named {title}"))
}

fn text(block: &Block) -> String {
    block.plain_text()
}

#[test]
fn alice_opens_with_its_chapters() {
    let document = book("alice.epub");
    assert_eq!(document.chapters.len(), 18);
    assert_eq!(
        document.metadata.title.as_deref(),
        Some("Alice's Adventures in Wonderland")
    );
    let pool = chapter(&document, "CHAPTER II. The Pool of Tears");
    assert_eq!(text(&pool.blocks[0]), "CHAPTER II. The Pool of Tears");
    assert!(text(&pool.blocks[1]).starts_with("“Curiouser and curiouser!”"));
    assert!(pool.blocks.len() > 20);
}

#[test]
fn the_time_machine_opens_with_its_chapters() {
    let document = book("the-time-machine.epub");
    assert_eq!(document.chapters.len(), 22);
    let start = chapter(&document, "I. Introduction");
    assert_eq!(text(&start.blocks[0]), "I. Introduction");
    assert!(text(&start.blocks[1]).starts_with("The Time Traveller"));
}

/// Build an EPUB in memory with many short chapters. The first file holds
/// chapters 1 to 2080 as headings, the next four are empty wrappers with only
/// an XHTML title, and the last file holds chapters 2085 and 2086.
fn long_short_chapter_epub() -> Vec<u8> {
    use std::io::{Cursor, Write};

    let mut short = String::from(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\
         <html xmlns=\"http://www.w3.org/1999/xhtml\"><head><title>Long book</title></head><body>",
    );
    for number in 1..=2080 {
        short.push_str(&format!(
            "<h2>{number}</h2><p>{number} is a short chapter of this long book.</p>"
        ));
    }
    short.push_str("</body></html>");

    let mut spine = String::new();
    let mut manifest = String::new();
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    files.push(("OEBPS/chapters.xhtml".to_string(), short.into_bytes()));
    spine.push_str("<itemref idref=\"chapters\"/>");
    manifest.push_str(
        "<item id=\"chapters\" href=\"chapters.xhtml\" media-type=\"application/xhtml+xml\"/>",
    );
    for number in 2081..=2084 {
        let name = format!("ch{number}.xhtml");
        let body = format!(
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>\
             <html xmlns=\"http://www.w3.org/1999/xhtml\"><head><title>{number}</title></head><body><div class=\"wrapper\"><div class=\"blank\"></div></div></body></html>"
        );
        files.push((format!("OEBPS/{name}"), body.into_bytes()));
        spine.push_str(&format!("<itemref idref=\"ch{number}\"/>"));
        manifest.push_str(&format!(
            "<item id=\"ch{number}\" href=\"{name}\" media-type=\"application/xhtml+xml\"/>"
        ));
    }
    let tail = "<?xml version=\"1.0\" encoding=\"utf-8\"?>\
         <html xmlns=\"http://www.w3.org/1999/xhtml\"><head><title>End</title></head><body>\
         <h2>2085</h2><p>2085 is a short chapter of this long book.</p>\
         <h2>2086</h2><p>2086 is a short chapter of this long book.</p></body></html>";
    files.push(("OEBPS/tail.xhtml".to_string(), tail.as_bytes().to_vec()));
    spine.push_str("<itemref idref=\"tail\"/>");
    manifest
        .push_str("<item id=\"tail\" href=\"tail.xhtml\" media-type=\"application/xhtml+xml\"/>");

    let container = "<?xml version=\"1.0\"?>\
        <container version=\"1.0\" xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\">
        <rootfiles><rootfile full-path=\"OEBPS/content.opf\" media-type=\"application/oebps-package+xml\"/></rootfiles></container>";
    let opf = format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\
         <package xmlns=\"http://www.idpf.org/2007/opf\" version=\"3.0\" unique-identifier=\"id\">
         <metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:title>Long book of short chapters</dc:title><dc:creator>Test</dc:creator><dc:language>en</dc:language><dc:identifier id=\"id\">test-long</dc:identifier></metadata>
         <manifest>{manifest}</manifest><spine>{spine}</spine></package>"
    );

    let mut buffer = Cursor::new(Vec::new());
    {
        let mut writer = zip::ZipWriter::new(&mut buffer);
        let stored = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        writer.start_file("mimetype", stored).unwrap();
        writer.write_all(b"application/epub+zip").unwrap();
        writer.start_file("META-INF/container.xml", stored).unwrap();
        writer.write_all(container.as_bytes()).unwrap();
        writer.start_file("OEBPS/content.opf", stored).unwrap();
        writer.write_all(opf.as_bytes()).unwrap();
        for (name, data) in files {
            writer.start_file(name, stored).unwrap();
            writer.write_all(&data).unwrap();
        }
        writer.finish().unwrap();
    }
    buffer.into_inner()
}

#[test]
fn the_empty_wrapper_epub_keeps_2081_to_2084() {
    let document = book("empty-wrapper.epub");
    let titles: Vec<Option<&str>> = document
        .chapters
        .iter()
        .map(|chapter| chapter.title.as_deref())
        .collect();
    assert_eq!(
        titles,
        vec![
            Some("2080"),
            Some("2081"),
            Some("2082"),
            Some("2083"),
            Some("2084"),
            Some("2085"),
        ]
    );
    assert!(document.chapters[1].blocks.is_empty());
    assert!(document.chapters[2].blocks.is_empty());
}

#[test]
fn a_long_book_of_short_chapters_keeps_every_chapter() {
    let bytes = long_short_chapter_epub();
    let document =
        parse_bytes(&bytes, Some(std::path::Path::new("long.epub"))).expect("the long book opens");
    assert_eq!(document.chapters.len(), 2086);
    for number in 2079..=2085 {
        assert_eq!(
            document.chapters[number - 1].title.as_deref(),
            Some(number.to_string().as_str()),
            "chapter {number} is in the list"
        );
    }
    for number in 2081..=2084 {
        assert!(
            document.chapters[number - 1].blocks.is_empty(),
            "chapter {number} is an empty wrapper"
        );
    }
}

#[test]
fn pride_and_prejudice_opens_with_its_chapters() {
    let document = book("pride-and-prejudice.epub");
    assert_eq!(document.chapters.len(), 79);
    let first = chapter(&document, "Chapter I.");
    assert_eq!(text(&first.blocks[0]), "Chapter I.");
    assert!(text(&first.blocks[1]).starts_with("IT is a truth universally acknowledged"));
}
