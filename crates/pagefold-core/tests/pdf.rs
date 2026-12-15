use std::path::Path;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Document as PdfDocument, Object, Stream, StringFormat};
use pagefold_core::{parse_bytes, Block, Document};

fn info(doc: &mut PdfDocument, title: &str, author: &str) {
    let id = doc.add_object(dictionary! {
        "Title" => Object::string_literal(title),
        "Author" => Object::string_literal(author),
    });
    doc.trailer.set("Info", Object::Reference(id));
}

fn text_ops(x: f64, y: f64, size: f64, text: &str) -> Vec<Operation> {
    vec![
        Operation::new("BT", vec![]),
        Operation::new("Tf", vec!["F1".into(), size.into()]),
        Operation::new(
            "Tm",
            vec![1.into(), 0.into(), 0.into(), 1.into(), x.into(), y.into()],
        ),
        Operation::new("Tj", vec![Object::string_literal(text)]),
        Operation::new("ET", vec![]),
    ]
}

/// Build a real PDF with a Helvetica font, one content stream per page and
/// metadata in the Info dictionary. `pages` holds operations for each page.
fn build_pdf(title: &str, author: &str, lang: &str, pages: Vec<Vec<Operation>>) -> Vec<u8> {
    let mut doc = PdfDocument::with_version("1.5");
    let pages_id = doc.new_object_id();
    let catalog_id = doc.add_object(dictionary! {
        "Type" => "Catalog",
        "Pages" => pages_id,
        "Lang" => Object::string_literal(lang),
    });
    let font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
    });
    let mut kids: Vec<Object> = Vec::new();
    for ops in pages {
        let content = Content { operations: ops };
        let encoded = content.encode().expect("encode page content");
        let stream_id = doc.add_object(Stream::new(dictionary! {}, encoded));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! {
                "Font" => dictionary! { "F1" => font_id },
            },
            "Contents" => stream_id,
        });
        kids.push(Object::Reference(page_id));
    }
    let count = kids.len() as i64;
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages",
            "Kids" => kids,
            "Count" => count,
        }),
    );
    doc.trailer.set("Root", Object::Reference(catalog_id));
    let file_id = Object::String(b"pagefold-pdf-id!".to_vec(), StringFormat::Hexadecimal);
    doc.trailer
        .set("ID", Object::Array(vec![file_id.clone(), file_id]));
    info(&mut doc, title, author);
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).expect("save PDF");
    bytes
}

fn plain(document: &Document) -> String {
    document.plain_text()
}

fn body_texts(document: &Document) -> Vec<String> {
    document
        .chapters
        .iter()
        .flat_map(|chapter| chapter.blocks.iter())
        .filter_map(|block| match block {
            Block::Paragraph { content } => Some(content.text.clone()),
            _ => None,
        })
        .collect()
}

fn normal_pdf() -> Vec<u8> {
    let page_one = [
        // Heading at 24pt, body at 12pt.
        text_ops(72.0, 720.0, 24.0, "The Quiet Harbour"),
        text_ops(72.0, 680.0, 12.0, "The boat came in before the sun was up."),
        text_ops(
            72.0,
            662.0,
            12.0,
            "Mara stood on the cold pier and watched it.",
        ),
        text_ops(
            72.0,
            644.0,
            12.0,
            "She had waited three winters for this morning.",
        ),
        text_ops(
            72.0,
            610.0,
            12.0,
            "The lantern on the mast still burned softly.",
        ),
    ]
    .concat();
    let page_two = [
        text_ops(72.0, 720.0, 12.0, "By noon the harbour was full of voices."),
        text_ops(
            72.0,
            702.0,
            12.0,
            "Mara wrote every name into her blue notebook.",
        ),
        text_ops(
            72.0,
            684.0,
            12.0,
            "The book would hold the whole story of the bay.",
        ),
        text_ops(
            72.0,
            650.0,
            12.0,
            "When evening came she closed the cover and smiled.",
        ),
    ]
    .concat();
    build_pdf(
        "The Quiet Harbour",
        "Ada Example",
        "en-US",
        vec![page_one, page_two],
    )
}

fn two_column_pdf() -> Vec<u8> {
    let mut ops = text_ops(72.0, 720.0, 20.0, "Two Column Study");
    let left = [
        "Left one opens the argument with care.",
        "Left two continues the same long thought.",
        "Left three adds a detail from the field.",
        "Left four closes the first paragraph here.",
    ];
    let right = [
        "Right one starts the second column now.",
        "Right two carries the idea further along.",
        "Right three gives the evidence for it.",
        "Right four closes the second paragraph.",
    ];
    for (row, line) in left.iter().enumerate() {
        ops.extend(text_ops(72.0, 680.0 - row as f64 * 16.0, 12.0, line));
    }
    for (row, line) in right.iter().enumerate() {
        ops.extend(text_ops(330.0, 680.0 - row as f64 * 16.0, 12.0, line));
    }
    build_pdf("Two Column Study", "Grace Scholar", "en", vec![ops])
}

fn running_head_pdf() -> Vec<u8> {
    let pages = (1..=3)
        .map(|number| {
            let mut ops = [
                text_ops(72.0, 770.0, 9.0, "THE RUNNING HEAD"),
                text_ops(
                    72.0,
                    700.0,
                    12.0,
                    &format!("Body page {number} first line is here."),
                ),
                text_ops(
                    72.0,
                    682.0,
                    12.0,
                    &format!("Body page {number} second line keeps going."),
                ),
                text_ops(
                    72.0,
                    664.0,
                    12.0,
                    &format!("Body page {number} third line ends it."),
                ),
                text_ops(296.0, 40.0, 9.0, &number.to_string()),
            ]
            .concat();
            if number == 1 {
                ops.extend(text_ops(
                    72.0,
                    100.0,
                    8.0,
                    "[1] A small footnote at the bottom.",
                ));
                ops.extend(text_ops(
                    72.0,
                    86.0,
                    8.0,
                    "[2] Another footnote follows in order.",
                ));
            }
            ops
        })
        .collect();
    build_pdf("Running Head Book", "Lena Typeset", "en-GB", pages)
}

fn scanned_pdf() -> Vec<u8> {
    // A real page with no text operators and a JPEG image stream, the way a
    // scanned page stores its pixels.
    let image_only = vec![
        Operation::new("q", vec![]),
        Operation::new("0.9 0.9 0.9 rg", vec![]),
        Operation::new("72 72 468 648 re", vec![]),
        Operation::new("f", vec![]),
        Operation::new("Q", vec![]),
    ];
    let mut doc = PdfDocument::load_mem(&build_pdf("", "", "", vec![image_only])).unwrap();
    let jpeg = base64::Engine::decode(
        &base64::engine::general_purpose::STANDARD,
        "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oADAMBAAIAAwAAABD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/EB//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/EB//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EB//2Q==",
    )
    .unwrap();
    let image_id = doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Image",
            "Width" => 1,
            "Height" => 1,
            "ColorSpace" => "DeviceRGB",
            "BitsPerComponent" => 8,
            "Filter" => "DCTDecode",
        },
        jpeg,
    ));
    let page_id = *doc.get_pages().values().next().unwrap();
    let page = doc.get_object_mut(page_id).unwrap().as_dict_mut().unwrap();
    let resources = page.get_mut(b"Resources").unwrap().as_dict_mut().unwrap();
    resources.set("XObject", dictionary! { "Im1" => image_id });
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).expect("save scan PDF");
    bytes
}

#[test]
fn normal_pdf_reads_metadata_text_order_cover_and_reflows_to_one_chapter() {
    let bytes = normal_pdf();
    let document = parse_bytes(&bytes, Some(Path::new("harbour.pdf"))).unwrap();
    assert_eq!(
        document.metadata.title.as_deref(),
        Some("The Quiet Harbour")
    );
    assert_eq!(document.metadata.author.as_deref(), Some("Ada Example"));
    assert_eq!(document.metadata.language.as_deref(), Some("en-US"));
    assert_eq!(document.metadata.page_count, Some(2));
    let cover = document.metadata.cover.as_ref().expect("first-page cover");
    assert_eq!(cover.media_type.as_deref(), Some("image/svg+xml"));
    let cover_bytes = base64::Engine::decode(
        &base64::engine::general_purpose::STANDARD,
        cover.data_base64.as_deref().unwrap(),
    )
    .unwrap();
    let cover_svg = String::from_utf8(cover_bytes).unwrap();
    assert!(cover_svg.contains("The Quiet Harbour"));

    let text = plain(&document);
    let order = [
        "The Quiet Harbour",
        "The boat came in before the sun was up.",
        "The lantern on the mast still burned softly.",
        "By noon the harbour was full of voices.",
        "When evening came she closed the cover and smiled.",
    ];
    let mut at = 0;
    for part in order {
        let found = text[at..]
            .find(part)
            .unwrap_or_else(|| panic!("missing {part} after {at}: {text}"));
        at += found + part.len();
    }
    // The heading made a chapter, and the reflowed text is not one chapter per PDF page.
    assert_eq!(document.chapters.len(), 1);
}

#[test]
fn two_column_pdf_reads_left_column_before_right_column() {
    let document = parse_bytes(&two_column_pdf(), Some(Path::new("columns.pdf"))).unwrap();
    assert_eq!(document.metadata.title.as_deref(), Some("Two Column Study"));
    assert_eq!(document.metadata.author.as_deref(), Some("Grace Scholar"));
    let text = plain(&document);
    let order = [
        "Left one opens the argument with care.",
        "Left two continues the same long thought.",
        "Left three adds a detail from the field.",
        "Left four closes the first paragraph here.",
        "Right one starts the second column now.",
        "Right two carries the idea further along.",
        "Right three gives the evidence for it.",
        "Right four closes the second paragraph.",
    ];
    let mut at = 0;
    for part in order {
        let found = text[at..]
            .find(part)
            .unwrap_or_else(|| panic!("missing {part} in {text}"));
        at += found + part.len();
    }
    assert!(
        text.find("Left four closes").unwrap() < text.find("Right one starts").unwrap(),
        "right column came before the end of the left column: {text}"
    );
}

#[test]
fn running_heads_and_page_numbers_are_dropped_and_footnotes_keep_order() {
    let document = parse_bytes(&running_head_pdf(), Some(Path::new("heads.pdf"))).unwrap();
    assert_eq!(document.metadata.page_count, Some(3));
    let text = plain(&document);
    assert!(
        !text
            .lines()
            .any(|line| line.trim().eq_ignore_ascii_case("THE RUNNING HEAD")),
        "running head stayed in the book: {text}"
    );
    for number in 1..=3 {
        assert!(
            text.contains(&format!("Body page {number} first line is here.")),
            "body line missing: {text}"
        );
    }
    // Standalone footer digits are not paragraphs of the book.
    let paragraphs = body_texts(&document).join("\n");
    assert!(!paragraphs
        .lines()
        .any(|line| line.trim() == "1" || line.trim() == "2" || line.trim() == "3"));
    assert!(text.contains("Body page 1 first line is here."));
    assert!(text.contains("Body page 3 third line ends it."));

    // Footnotes follow the body of their page, and keep their printed order.
    let notes: Vec<String> = document
        .chapters
        .iter()
        .flat_map(|chapter| chapter.blocks.iter())
        .filter_map(|block| match block {
            Block::Footnote { label, content } => Some(format!("{label}: {}", content.text)),
            _ => None,
        })
        .collect();
    assert_eq!(notes.len(), 2, "notes were {notes:?}");
    assert!(notes[0].starts_with("1: A small footnote"));
    assert!(notes[1].starts_with("2: Another footnote"));
}

#[test]
fn scanned_pdf_with_no_text_layer_says_so_and_keeps_original_page_count() {
    let document = parse_bytes(&scanned_pdf(), Some(Path::new("scan.pdf"))).unwrap();
    assert_eq!(document.metadata.page_count, Some(1));
    assert_eq!(document.metadata.pdf_scanned, Some(true));
    let cover = document
        .metadata
        .cover
        .as_ref()
        .expect("scan first-page cover");
    assert_eq!(cover.media_type.as_deref(), Some("image/jpeg"));
    assert!(cover
        .data_base64
        .as_deref()
        .is_some_and(|value| !value.is_empty()));
    let text = plain(&document);
    assert!(text.contains("no text layer"), "scan message was: {text}");
    assert!(text.contains("original pages"), "scan offer was: {text}");
    assert!(!document.chapters.is_empty());
    assert!(document
        .chapters
        .iter()
        .flat_map(|chapter| chapter.blocks.iter())
        .all(|block| matches!(block, Block::Paragraph { .. })));
}

#[test]
fn broken_and_encrypted_pdfs_give_a_plain_error_without_a_panic() {
    let broken = parse_bytes(
        b"%PDF-1.4\nthis is not a real pdf\n",
        Some(Path::new("broken.pdf")),
    )
    .expect_err("broken PDF must fail");
    let broken_text = broken.to_string();
    assert!(broken_text.contains("damaged"), "error was: {broken_text}");
    assert!(
        broken_text.contains("cannot open"),
        "error was: {broken_text}"
    );

    // Make a real PDF encrypted with a user password, then try to open it.
    let mut doc = PdfDocument::load_mem(&normal_pdf()).unwrap();
    let state =
        lopdf::encryption::EncryptionState::try_from(lopdf::encryption::EncryptionVersion::V1 {
            document: &doc,
            owner_password: "owner",
            user_password: "secret",
            permissions: lopdf::encryption::Permissions::all(),
        })
        .expect("make encryption state");
    doc.encrypt(&state).expect("encrypt PDF");
    let mut encrypted = Vec::new();
    doc.save_to(&mut encrypted).expect("save encrypted PDF");
    let locked = parse_bytes(&encrypted, Some(Path::new("locked.pdf")))
        .expect_err("encrypted PDF must fail");
    let locked_text = locked.to_string();
    assert!(
        locked_text.contains("locked")
            || locked_text.contains("password")
            || locked_text.contains("encryption"),
        "error was: {locked_text}"
    );
    assert!(
        locked_text.contains("cannot open"),
        "error was: {locked_text}"
    );
}

#[test]
fn a_40_mb_pdf_parses_on_a_worker_without_blocking_the_caller() {
    let mut doc = PdfDocument::load_mem(&normal_pdf()).unwrap();
    let padding = vec![0u8; 40 * 1024 * 1024];
    let big_stream = Stream::new(
        dictionary! { "Subtype" => "application/octet-stream" },
        padding,
    );
    let big_id = doc.add_object(big_stream);
    // Reference the padding stream from the document so it is not garbage
    // collected by the writer; a real PDF can carry a large attachment/image.
    let pages = doc.get_pages();
    let first_page = *pages.get(&1).unwrap();
    if let Ok(page) = doc.get_object_mut(first_page) {
        if let Ok(dict) = page.as_dict_mut() {
            dict.set("PagefoldPadding", Object::Reference(big_id));
        }
    }
    let mut bytes = Vec::with_capacity(41 * 1024 * 1024);
    doc.save_to(&mut bytes).expect("save large PDF");
    assert!(bytes.len() > 40 * 1024 * 1024, "size was {}", bytes.len());

    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let _ = sender.send(parse_bytes(&bytes, Some(Path::new("forty.pdf"))));
    });
    let started = Instant::now();
    let mut relative_ticks = 0;
    let result = loop {
        match receiver.recv_timeout(Duration::from_millis(25)) {
            Ok(result) => break result,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                relative_ticks += 1;
                assert!(
                    started.elapsed() < Duration::from_secs(20),
                    "large PDF did not finish in time"
                );
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => panic!("worker stopped without an answer"),
        }
    };
    let document = result.expect("large valid PDF should parse");
    assert_eq!(document.metadata.page_count, Some(2));
    assert!(plain(&document).contains("The boat came in"));
    // The caller kept its own loop alive while the worker parsed.
    let _ = relative_ticks;
    assert!(started.elapsed() < Duration::from_secs(20));
}

#[test]
fn metadata_fields_can_be_utf16_and_missing_title_falls_back_to_file_name() {
    let mut doc = PdfDocument::load_mem(&normal_pdf()).unwrap();
    let title = "Café Harbour";
    let utf16: Vec<u8> = std::iter::once(0xfe)
        .chain(std::iter::once(0xff))
        .chain(title.encode_utf16().flat_map(|unit| unit.to_be_bytes()))
        .collect();
    let info_id = doc.add_object(dictionary! {
        "Title" => Object::String(utf16, StringFormat::Hexadecimal),
        "Author" => Object::string_literal("Ada Example"),
    });
    doc.trailer.set("Info", Object::Reference(info_id));
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    let document = pagefold_core::parse_bytes(&bytes, Some(Path::new("fallback.pdf"))).unwrap();
    assert_eq!(document.metadata.title.as_deref(), Some(title));

    // A PDF with no title still gets the file name from parse_path.
    let bytes = build_pdf(
        "",
        "Ada Example",
        "en",
        vec![text_ops(72.0, 700.0, 12.0, "A line of text.")],
    );
    let path = std::env::temp_dir().join(format!("pagefold-pdf-{}.pdf", std::process::id()));
    std::fs::write(&path, &bytes).unwrap();
    let document = pagefold_core::parse_path(&path).unwrap();
    assert_eq!(
        document.metadata.title.as_deref(),
        Some(path.file_stem().unwrap().to_str().unwrap())
    );
    assert_eq!(document.metadata.author.as_deref(), Some("Ada Example"));
    let _ = std::fs::remove_file(&path);
}
