//! OpenDocument text parser: `content.xml` becomes chapters, paragraphs,
//! lists, tables and pictures.
//!
//! The file is a zip. Element and attribute names are matched by their local
//! name, because documents use different namespace prefixes.

use std::collections::HashSet;
use std::io::{Cursor, Read};
use std::path::Path;

use crate::detect::image_media_type;
use crate::error::{Error, Result};
use crate::model::{
    Block, Chapter, Document, ImageAsset, Metadata, Style, StyledText, StyledTextBuilder,
};

/// Rows kept from one table before the rest is dropped.
pub(crate) const MAX_TABLE_ROWS: usize = 20_000;

/// Columns kept from one row before the rest is dropped.
pub(crate) const MAX_TABLE_COLUMNS: usize = 200;

/// A repeated column or row count above this is treated as padding.
pub(crate) const MAX_REPEAT: usize = 1_000;

/// Blocks kept from one document, as a guard against runaway files.
pub(crate) const MAX_BLOCKS: usize = 200_000;

/// Parse an OpenDocument text file.
pub fn parse(bytes: &[u8], path_hint: Option<&Path>) -> Result<Document> {
    let mut archive = archive_of(bytes, "ODT")?;
    let content = read_entry(&mut archive, "content.xml")?;
    let meta = read_entry(&mut archive, "meta.xml").ok();
    let document = xml_document(&content)?;
    let root = document.root_element();

    let mut context = Context {
        archive: &mut archive,
        bold: HashSet::new(),
        italic: HashSet::new(),
        numbered: HashSet::new(),
    };
    read_text_styles(root, &mut context);
    read_numbered_lists(root, &mut context);

    let mut blocks: Vec<Block> = Vec::new();
    if let Some(body) = find_child(root, "body").and_then(|body| find_child(body, "text")) {
        collect_blocks(body, &mut context, &mut blocks);
    }
    if blocks.is_empty() {
        return Err(Error::Parse {
            format: "ODT".to_string(),
            message: "the document has no readable text".to_string(),
        });
    }

    let mut parsed = Document::new(read_metadata(meta.as_deref()));
    parsed.chapters = split_on_headings(blocks);
    parsed.metadata.title = parsed.metadata.title.take().or_else(|| {
        path_hint.and_then(|path| {
            path.file_stem()
                .map(|stem| stem.to_string_lossy().to_string())
        })
    });
    Ok(parsed)
}

/// Everything the walk needs: the archive for pictures and the style names.
pub(crate) struct Context<'a> {
    pub(crate) archive: &'a mut zip::ZipArchive<Cursor<&'a [u8]>>,
    bold: HashSet<String>,
    italic: HashSet<String>,
    numbered: HashSet<String>,
}

/// Open a zip archive or say why it did not work.
pub(crate) fn archive_of<'a>(
    bytes: &'a [u8],
    format: &str,
) -> Result<zip::ZipArchive<Cursor<&'a [u8]>>> {
    zip::ZipArchive::new(Cursor::new(bytes)).map_err(|error| Error::Parse {
        format: format.to_string(),
        message: format!("cannot open the container: {error}"),
    })
}

/// Read one entry of an OpenDocument container as text.
pub(crate) fn read_entry(
    archive: &mut zip::ZipArchive<Cursor<&[u8]>>,
    name: &str,
) -> Result<String> {
    let mut entry = archive.by_name(name).map_err(|error| Error::Parse {
        format: "OpenDocument".to_string(),
        message: format!("the file has no {name}: {error}"),
    })?;
    let mut bytes: Vec<u8> = Vec::new();
    entry
        .read_to_end(&mut bytes)
        .map_err(|error| Error::Parse {
            format: "OpenDocument".to_string(),
            message: format!("cannot read {name}: {error}"),
        })?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Parse XML text into a tree.
pub(crate) fn xml_document(xml: &str) -> Result<roxmltree::Document<'_>> {
    crate::parsers::limits::parse_xml(xml, "OpenDocument")
}

/// An attribute value by local name, whatever the prefix is.
pub(crate) fn attr<'a, 'input: 'a>(
    node: roxmltree::Node<'a, 'input>,
    name: &str,
) -> Option<&'a str> {
    node.attributes()
        .find(|attribute| {
            attribute.name() == name
                || attribute
                    .name()
                    .split(':')
                    .next_back()
                    .is_some_and(|local| local == name)
        })
        .map(|attribute| attribute.value())
}

/// The first direct child with this local name.
pub(crate) fn find_child<'a, 'input>(
    node: roxmltree::Node<'a, 'input>,
    name: &str,
) -> Option<roxmltree::Node<'a, 'input>> {
    node.children()
        .find(|child| child.is_element() && child.tag_name().name() == name)
}

fn read_metadata(meta: Option<&str>) -> Metadata {
    let mut metadata = Metadata::default();
    let Some(meta) = meta else {
        return metadata;
    };
    let Some(document) = tree(meta) else {
        return metadata;
    };
    for node in document.descendants().filter(|node| node.is_element()) {
        let text = node
            .text()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string);
        match node.tag_name().name() {
            "title" if metadata.title.is_none() => metadata.title = text,
            "creator" if metadata.author.is_none() => metadata.author = text,
            "language" if metadata.language.is_none() => metadata.language = text,
            _ => {}
        }
    }
    metadata
}

/// Read the text style definitions, so a style name tells bold from italic.
fn read_text_styles(root: roxmltree::Node, context: &mut Context) {
    for node in root
        .descendants()
        .filter(|node| node.is_element() && node.tag_name().name() == "style")
    {
        let Some(name) = attr(node, "name") else {
            continue;
        };
        let lowered = name.to_ascii_lowercase();
        if lowered.contains("bold") || lowered.contains("strong") {
            context.bold.insert(name.to_string());
        }
        if lowered.contains("italic") || lowered.contains("emphasis") {
            context.italic.insert(name.to_string());
        }
        for properties in node
            .children()
            .filter(|child| child.is_element() && child.tag_name().name() == "text-properties")
        {
            let weight = attr(properties, "font-weight").unwrap_or_default();
            if weight.eq_ignore_ascii_case("bold") || weight == "600" || weight == "700" {
                context.bold.insert(name.to_string());
            }
            let slant = attr(properties, "font-style").unwrap_or_default();
            if slant.eq_ignore_ascii_case("italic") || slant.eq_ignore_ascii_case("oblique") {
                context.italic.insert(name.to_string());
            }
        }
    }
}

fn read_numbered_lists(root: roxmltree::Node, context: &mut Context) {
    for node in root.descendants().filter(|node| node.is_element()) {
        if node.tag_name().name() != "list-style" {
            continue;
        }
        let Some(name) = attr(node, "name") else {
            continue;
        };
        let numbered = node.children().any(|child| {
            child.is_element() && child.tag_name().name() == "list-level-style-number"
        });
        if numbered || name.to_ascii_lowercase().contains("number") {
            context.numbered.insert(name.to_string());
        }
    }
}

fn split_on_headings(blocks: Vec<Block>) -> Vec<Chapter> {
    let mut chapters: Vec<Chapter> = Vec::new();
    let mut current = Chapter {
        title: None,
        blocks: Vec::new(),
    };
    for block in blocks {
        let starts_chapter = matches!(
            &block,
            Block::Heading { level, .. } if *level <= 2
        );
        if starts_chapter {
            if !current.blocks.is_empty() || current.title.is_some() {
                chapters.push(std::mem::replace(
                    &mut current,
                    Chapter {
                        title: None,
                        blocks: Vec::new(),
                    },
                ));
            }
            current.title = Some(block.plain_text());
        }
        current.blocks.push(block);
    }
    if !current.blocks.is_empty() || current.title.is_some() {
        chapters.push(current);
    }
    chapters
}

fn collect_blocks(node: roxmltree::Node, context: &mut Context, blocks: &mut Vec<Block>) {
    let mut children = node
        .children()
        .filter(|child| child.is_element())
        .peekable();
    while let Some(child) = children.next() {
        if blocks.len() >= MAX_BLOCKS {
            return;
        }
        match child.tag_name().name() {
            "h" => {
                let level = heading_level(child);
                let mut images: Vec<ImageAsset> = Vec::new();
                let content = inline_text(child, context, &[], &mut images);
                if !content.is_empty() {
                    blocks.push(Block::Heading { level, content });
                }
                blocks.extend(images.into_iter().map(Block::Image));
            }
            "p" => {
                let mut images: Vec<ImageAsset> = Vec::new();
                let content = inline_text(child, context, &[], &mut images);
                if !content.is_empty() {
                    blocks.push(Block::Paragraph { content });
                }
                blocks.extend(images.into_iter().map(Block::Image));
            }
            "list" => {
                let ordered = list_is_ordered(child, context);
                let mut items: Vec<StyledText> = Vec::new();
                for item in child
                    .children()
                    .filter(|item| item.is_element() && item.tag_name().name() == "list-item")
                {
                    let mut images: Vec<ImageAsset> = Vec::new();
                    let text = item_text(item, context, &mut images, &mut items);
                    if !text.is_empty() {
                        items.push(text);
                    }
                    blocks.extend(images.into_iter().map(Block::Image));
                }
                if !items.is_empty() {
                    blocks.push(Block::List { ordered, items });
                }
            }
            "numbered-paragraph" => {
                // Consecutive numbered paragraphs form one ordered list.
                let mut items: Vec<StyledText> = Vec::new();
                let mut images: Vec<ImageAsset> = Vec::new();
                let mut text = inline_text(child, context, &[], &mut images);
                if !text.is_empty() {
                    items.push(std::mem::take(&mut text));
                }
                while let Some(next) = children.peek() {
                    if next.tag_name().name() != "numbered-paragraph" {
                        break;
                    }
                    let Some(next) = children.next() else {
                        break;
                    };
                    let text = inline_text(next, context, &[], &mut images);
                    if !text.is_empty() {
                        items.push(text);
                    }
                }
                if !items.is_empty() {
                    blocks.push(Block::List {
                        ordered: true,
                        items,
                    });
                }
                blocks.extend(images.into_iter().map(Block::Image));
            }
            "table" => {
                if let Some(table) = table_block(child, context) {
                    blocks.push(table);
                }
            }
            "image" => {
                if let Some(image) = image_block(child, context) {
                    blocks.push(Block::Image(image));
                }
            }
            "frame" => {
                // A frame that holds one picture is that picture, named after
                // the frame.
                let picture = child
                    .children()
                    .find(|node| node.is_element() && node.tag_name().name() == "image");
                match picture.and_then(|picture| image_block(picture, context)) {
                    Some(mut image) => {
                        if image.alt.is_none() {
                            image.alt = attr(child, "name").map(str::to_string);
                        }
                        blocks.push(Block::Image(image));
                    }
                    None => collect_blocks(child, context, blocks),
                }
            }
            "section" | "text-box" => collect_blocks(child, context, blocks),
            _ => {}
        }
    }
}

/// Text of a list item: its own paragraphs, and the text of nested lists.
fn item_text(
    item: roxmltree::Node,
    context: &mut Context,
    images: &mut Vec<ImageAsset>,
    nested: &mut Vec<StyledText>,
) -> StyledText {
    let mut builder = StyledTextBuilder::new();
    for child in item.children().filter(|child| child.is_element()) {
        match child.tag_name().name() {
            "list" => {
                let ordered = list_is_ordered(child, context);
                let mut items: Vec<StyledText> = Vec::new();
                for nested_item in child
                    .children()
                    .filter(|node| node.is_element() && node.tag_name().name() == "list-item")
                {
                    let text = item_text(nested_item, context, images, &mut Vec::new());
                    if !text.is_empty() {
                        items.push(text);
                    }
                }
                if !items.is_empty() {
                    nested.push(StyledText::new(format!(
                        "{} {}",
                        if ordered { "numbered list" } else { "list" },
                        items
                            .iter()
                            .map(|item| item.text.as_str())
                            .collect::<Vec<_>>()
                            .join("; ")
                    )));
                }
            }
            _ => {
                let text = inline_text(child, context, &[], images);
                builder.append(text);
            }
        }
    }
    builder.finish()
}

fn list_is_ordered(node: roxmltree::Node, context: &Context) -> bool {
    match attr(node, "style-name") {
        Some(name) => {
            context.numbered.contains(name) || name.to_ascii_lowercase().contains("number")
        }
        None => false,
    }
}

fn heading_level(node: roxmltree::Node) -> u8 {
    if let Some(level) =
        attr(node, "outline-level").and_then(|value| value.trim().parse::<u8>().ok())
    {
        return level.clamp(1, 6);
    }
    if let Some(name) = attr(node, "style-name") {
        let lowered = name.to_ascii_lowercase();
        if let Some(digit) = lowered
            .chars()
            .rev()
            .find(|character| character.is_ascii_digit())
        {
            if let Some(level) = digit.to_digit(10) {
                return (level as u8).clamp(1, 6);
            }
        }
        if lowered.contains("title") {
            return 1;
        }
        return 2;
    }
    1
}

/// All text of an element, including nested paragraphs and lists.
fn element_text(node: roxmltree::Node, context: &mut Context) -> StyledText {
    let mut images: Vec<ImageAsset> = Vec::new();
    let mut builder = StyledTextBuilder::new();
    let mut parts: Vec<StyledText> = Vec::new();
    for child in node.children().filter(|child| child.is_element()) {
        match child.tag_name().name() {
            "list" => {
                for item in child
                    .children()
                    .filter(|item| item.is_element() && item.tag_name().name() == "list-item")
                {
                    let text = element_text(item, context);
                    if !text.is_empty() {
                        parts.push(text);
                    }
                }
            }
            _ => {
                let text = inline_text(child, context, &[], &mut images);
                if !text.is_empty() {
                    parts.push(text);
                }
            }
        }
    }
    for part in parts {
        builder.append(part);
    }
    builder.finish()
}

fn table_block(node: roxmltree::Node, context: &mut Context) -> Option<Block> {
    let mut rows: Vec<Vec<StyledText>> = Vec::new();
    for row in node
        .descendants()
        .filter(|child| child.is_element() && child.tag_name().name() == "table-row")
    {
        if rows.len() >= MAX_TABLE_ROWS {
            break;
        }
        let mut cells: Vec<StyledText> = Vec::new();
        for cell in row.children().filter(|cell| {
            cell.is_element()
                && matches!(cell.tag_name().name(), "table-cell" | "covered-table-cell")
        }) {
            if cells.len() >= MAX_TABLE_COLUMNS {
                break;
            }
            let repeated = attr(cell, "number-columns-repeated")
                .and_then(|value| value.trim().parse::<usize>().ok())
                .unwrap_or(1)
                .clamp(1, MAX_REPEAT)
                .min(MAX_TABLE_COLUMNS - cells.len());
            let text = element_text(cell, context);
            for _ in 0..repeated {
                cells.push(text.clone());
            }
        }
        while cells.last().is_some_and(|cell| cell.is_empty()) {
            cells.pop();
        }
        if cells.is_empty() {
            continue;
        }
        rows.push(cells);
    }
    if rows.is_empty() {
        return None;
    }
    let width = rows.iter().map(Vec::len).max().unwrap_or(0);
    let mut header = rows.remove(0);
    header.resize_with(width, StyledText::default);
    let mut body: Vec<Vec<StyledText>> = Vec::new();
    for mut row in rows {
        row.resize_with(width, StyledText::default);
        body.push(row);
    }
    Some(Block::Table { header, rows: body })
}

fn image_block(node: roxmltree::Node, context: &mut Context) -> Option<ImageAsset> {
    let href = attr(node, "href").or_else(|| attr(node, "src"))?;
    if href.starts_with("http://") || href.starts_with("https://") || href.starts_with("data:") {
        return Some(ImageAsset {
            src: href.to_string(),
            alt: attr(node, "name").map(str::to_string),
            media_type: None,
            data_base64: None,
            note: Some("remote pictures are not embedded".to_string()),
        });
    }
    let mut bytes: Vec<u8> = Vec::new();
    let media_type = image_media_type(None, Some(Path::new(href)));
    let note = match context.archive.by_name(href) {
        Ok(mut entry) => match entry.read_to_end(&mut bytes) {
            Ok(_) => None,
            Err(error) => Some(format!("cannot read {href}: {error}")),
        },
        Err(_) => Some(format!("the picture {href} is not in the file")),
    };
    let media_type = image_media_type(Some(&bytes), Some(Path::new(href))).or(media_type);
    Some(ImageAsset::from_bytes(
        &bytes,
        href.to_string(),
        attr(node, "name").map(str::to_string),
        media_type,
    ))
    .map(|mut image| {
        if let Some(note) = note {
            image.data_base64 = None;
            image.note = Some(note);
        }
        image
    })
}

/// Collect the inline text of an element and keep its bold, italic and links.
fn inline_text(
    node: roxmltree::Node,
    context: &mut Context,
    styles: &[Style],
    images: &mut Vec<ImageAsset>,
) -> StyledText {
    let mut builder = StyledTextBuilder::new();
    push_inline(node, context, styles, images, &mut builder);
    builder.finish()
}

fn push_inline(
    node: roxmltree::Node,
    context: &mut Context,
    styles: &[Style],
    images: &mut Vec<ImageAsset>,
    builder: &mut StyledTextBuilder,
) {
    for child in node.children() {
        if child.is_text() {
            if let Some(text) = child.text() {
                builder.push_collapsed(text, styles);
            }
            continue;
        }
        if !child.is_element() {
            continue;
        }
        match child.tag_name().name() {
            "s" => {
                let count = attr(child, "c")
                    .and_then(|value| value.trim().parse::<usize>().ok())
                    .unwrap_or(1)
                    .clamp(1, 64);
                builder.push_raw_styled(&" ".repeat(count), styles);
            }
            "tab" => builder.push_raw_styled("\t", styles),
            "line-break" => builder.push_raw_styled("\n", styles),
            "note" => {
                let label = child
                    .children()
                    .find(|node| node.is_element() && node.tag_name().name() == "note-citation")
                    .and_then(|node| node.text())
                    .map(str::trim)
                    .unwrap_or("note")
                    .to_string();
                let body = element_text(child, context);
                if !body.is_empty() {
                    builder.push_raw_styled(&format!(" [{label}] "), styles);
                    builder.push_raw_styled(&body.text, styles);
                }
            }
            "span" | "ruby" | "ruby-base" | "ruby-text" => {
                let mut inner = styles.to_vec();
                if let Some(name) = attr(child, "style-name") {
                    inner.extend(style_marks(name, context));
                }
                push_inline(child, context, &inner, images, builder);
            }
            "a" => {
                let mut inner = styles.to_vec();
                if let Some(href) = attr(child, "href") {
                    inner.push(Style::Link {
                        href: href.to_string(),
                    });
                }
                push_inline(child, context, &inner, images, builder);
            }
            "image" => {
                if let Some(image) = image_block(child, context) {
                    images.push(image);
                }
            }
            "frame" => {
                let picture = child
                    .children()
                    .find(|node| node.is_element() && node.tag_name().name() == "image");
                match picture.and_then(|picture| image_block(picture, context)) {
                    Some(mut image) => {
                        if image.alt.is_none() {
                            image.alt = attr(child, "name").map(str::to_string);
                        }
                        images.push(image);
                    }
                    None => push_inline(child, context, styles, images, builder),
                }
            }
            "text-box" => push_inline(child, context, styles, images, builder),
            "p" => builder.push_raw_styled(" ", styles),
            "bookmark" | "bookmark-start" | "bookmark-end" | "soft-page-break" => {}
            _ => push_inline(child, context, styles, images, builder),
        }
    }
}

fn style_marks(name: &str, context: &Context) -> Vec<Style> {
    let mut marks: Vec<Style> = Vec::new();
    let lowered = name.to_ascii_lowercase();
    if context.bold.contains(name) || lowered.contains("bold") {
        marks.push(Style::Bold);
    }
    if context.italic.contains(name) || lowered.contains("italic") {
        marks.push(Style::Italic);
    }
    marks
}

/// Parse XML with no DTD and the shared node limit.
fn tree(text: &str) -> Option<roxmltree::Document<'_>> {
    crate::parsers::limits::parse_xml(text, "OpenDocument").ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const CONTENT: &str = include_str!("../../tests/fixtures/odt-content.xml");
    const META: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:dc="http://purl.org/dc/elements/1.1/">
  <office:meta><dc:title>Sample ODT</dc:title><dc:creator>Ada Example</dc:creator><dc:language>en</dc:language></office:meta>
</office:document-meta>"#;

    /// A one pixel PNG, enough to prove that pictures are embedded.
    const PIXEL: &[u8] = &[
        0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H', b'D',
        b'R', 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, b'I', b'D', b'A', b'T', 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, b'I',
        b'E', b'N', b'D', 0xAE, 0x42, 0x60, 0x82,
    ];

    fn build_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, bytes) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    fn sample() -> Vec<u8> {
        build_zip(&[
            (
                "mimetype",
                b"application/vnd.oasis.opendocument.text".as_slice(),
            ),
            ("content.xml", CONTENT.as_bytes()),
            ("meta.xml", META.as_bytes()),
            ("Pictures/pixel.png", PIXEL),
        ])
    }

    #[test]
    fn headings_start_chapters() {
        let document = parse(&sample(), None).unwrap();
        let titles: Vec<String> = document
            .chapters
            .iter()
            .filter_map(|chapter| chapter.title.clone())
            .collect();
        assert_eq!(titles, vec!["Sample ODT", "Second part"]);
        assert_eq!(document.metadata.title.as_deref(), Some("Sample ODT"));
        assert_eq!(document.metadata.author.as_deref(), Some("Ada Example"));
        assert_eq!(document.metadata.language.as_deref(), Some("en"));
    }

    #[test]
    fn keeps_bold_and_italic_spans() {
        let document = parse(&sample(), None).unwrap();
        let text = document.plain_text();
        assert!(text.contains("bold words"), "text was: {text}");
        let spans: Vec<Style> = document
            .chapters
            .iter()
            .flat_map(|chapter| &chapter.blocks)
            .filter_map(|block| match block {
                Block::Paragraph { content } => Some(content.spans.clone()),
                _ => None,
            })
            .flatten()
            .map(|span| span.style)
            .collect();
        assert!(spans.contains(&Style::Bold), "spans were: {spans:?}");
        assert!(spans.contains(&Style::Italic), "spans were: {spans:?}");
    }

    #[test]
    fn reads_lists_and_tables() {
        let document = parse(&sample(), None).unwrap();
        let blocks: Vec<&Block> = document
            .chapters
            .iter()
            .flat_map(|chapter| &chapter.blocks)
            .collect();
        let list = blocks
            .iter()
            .find_map(|block| match block {
                Block::List { ordered, items } => Some((*ordered, items)),
                _ => None,
            })
            .expect("a list");
        assert!(list.0);
        assert_eq!(list.1.len(), 2);
        assert_eq!(list.1[0].text, "First point");

        let table = blocks
            .iter()
            .find_map(|block| match block {
                Block::Table { header, rows } => Some((header, rows)),
                _ => None,
            })
            .expect("a table");
        assert_eq!(table.0.len(), 2);
        assert_eq!(table.0[0].text, "Name");
        assert_eq!(table.1.len(), 1);
        assert_eq!(table.1[0][1].text, "42");
    }

    #[test]
    fn embeds_pictures() {
        let document = parse(&sample(), None).unwrap();
        let image = document
            .chapters
            .iter()
            .flat_map(|chapter| &chapter.blocks)
            .find_map(|block| match block {
                Block::Image(image) => Some(image),
                _ => None,
            })
            .expect("a picture");
        assert_eq!(image.media_type.as_deref(), Some("image/png"));
        assert!(image.data_base64.is_some());
        assert_eq!(image.alt.as_deref(), Some("Pixel"));
    }

    #[test]
    fn broken_zip_returns_an_error() {
        let error = parse(b"not a zip at all", None).unwrap_err();
        assert!(matches!(error, Error::Parse { .. }), "error was: {error}");
    }

    #[test]
    fn archive_without_content_returns_an_error() {
        let bytes = build_zip(&[("mimetype", b"application/vnd.oasis.opendocument.text")]);
        let error = parse(&bytes, None).unwrap_err();
        assert!(matches!(error, Error::Parse { .. }), "error was: {error}");
    }
}

#[cfg(test)]
mod limits_test {
    /// A file with more than a million nodes must be refused, not followed.
    /// The nodes are siblings, so the parser never nests deeply.
    #[test]
    fn a_node_bomb_is_refused() {
        let mut xml = String::from("<root>");
        for _ in 0..1_200_000 {
            xml.push_str("<a/>");
        }
        let error = super::xml_document(&xml).unwrap_err();
        assert!(error.to_string().contains("invalid XML"), "{error}");
    }
}
