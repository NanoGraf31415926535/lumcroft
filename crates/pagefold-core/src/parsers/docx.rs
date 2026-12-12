//! DOCX parser: headings, paragraphs, lists, quotes, tables, links and pictures.

use std::collections::HashMap;
use std::io::{Cursor, Read, Seek};

use crate::error::{Error, Result};
use crate::model::{
    Block, Chapter, Document, ImageAsset, Metadata, Style, StyledText, StyledTextBuilder,
};
use crate::parsers::limits;

/// Parse a DOCX file.
pub fn parse(bytes: &[u8]) -> Result<Document> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|error| Error::Parse {
        format: "DOCX".to_string(),
        message: format!("cannot open the container: {error}"),
    })?;

    let mut budget = limits::ZipBudget::new();

    let document_xml = budget.read_text(&mut archive, "word/document.xml", "DOCX")?;
    let relationships_xml = budget
        .read_text(&mut archive, "word/_rels/document.xml.rels", "DOCX")
        .unwrap_or_default();
    let relationships = read_relationships(&relationships_xml);
    let image_targets = read_image_targets(&relationships_xml);
    let metadata = budget
        .read_text(&mut archive, "docProps/core.xml", "DOCX")
        .map(|xml| read_metadata(&xml))
        .unwrap_or_default();
    let numbering = budget
        .read_text(&mut archive, "word/numbering.xml", "DOCX")
        .map(|xml| read_numbering(&xml))
        .unwrap_or_default();

    let xml = limits::parse_xml(&document_xml, "DOCX")?;
    let body = xml
        .root_element()
        .children()
        .find(|node| node.tag_name().name() == "body")
        .ok_or_else(|| Error::Parse {
            format: "DOCX".to_string(),
            message: "document.xml has no body".to_string(),
        })?;

    let media = load_media(&mut archive, &image_targets, &xml, &mut budget);
    let media = &media;

    let mut chapters: Vec<Chapter> = Vec::new();
    let mut blocks: Vec<Block> = Vec::new();
    let mut chapter_title: Option<String> = None;
    let mut list_items: Vec<StyledText> = Vec::new();
    let mut list_ordered = false;

    for node in body.children().filter(|node| node.is_element()) {
        match node.tag_name().name() {
            "p" => {
                let paragraph = read_paragraph(node, &relationships, &numbering, media);
                let images = paragraph.images;
                if let Some(level) = paragraph.heading {
                    flush_list(&mut blocks, &mut list_items, list_ordered);
                    flush_chapter(&mut chapters, &mut blocks, &mut chapter_title);
                    chapter_title = Some(paragraph.content.text.clone());
                    blocks.push(Block::Heading {
                        level,
                        content: paragraph.content,
                    });
                } else if paragraph.in_list {
                    list_ordered = paragraph.ordered;
                    if !paragraph.content.is_empty() {
                        list_items.push(paragraph.content);
                    }
                } else {
                    flush_list(&mut blocks, &mut list_items, list_ordered);
                    if !paragraph.content.is_empty() {
                        blocks.push(Block::Paragraph {
                            content: paragraph.content,
                        });
                    }
                }
                if !images.is_empty() {
                    flush_list(&mut blocks, &mut list_items, list_ordered);
                    blocks.extend(images.into_iter().map(Block::Image));
                }
            }
            "tbl" => {
                flush_list(&mut blocks, &mut list_items, list_ordered);
                if let Some(table) = read_table(node, &relationships) {
                    blocks.push(table);
                }
            }
            _ => {}
        }
    }
    flush_list(&mut blocks, &mut list_items, list_ordered);
    flush_chapter(&mut chapters, &mut blocks, &mut chapter_title);

    if chapters.is_empty() {
        return Err(Error::Parse {
            format: "DOCX".to_string(),
            message: "the document has no text".to_string(),
        });
    }

    if chapters.len() == 1 && chapters[0].title.is_none() {
        let blocks = std::mem::take(&mut chapters[0].blocks);
        chapters = crate::split::split_blocks(blocks, crate::split::DEFAULT_CHAPTER_WORDS);
    }

    let mut document = Document::new(metadata);
    document.chapters = chapters;
    Ok(document)
}

struct ParagraphInfo {
    content: StyledText,
    heading: Option<u8>,
    in_list: bool,
    ordered: bool,
    images: Vec<ImageAsset>,
}

fn read_paragraph(
    node: roxmltree::Node<'_, '_>,
    relationships: &HashMap<String, String>,
    numbering: &HashMap<String, bool>,
    media: &HashMap<String, ImageAsset>,
) -> ParagraphInfo {
    let properties = node
        .children()
        .find(|child| child.is_element() && child.tag_name().name() == "pPr");
    let style = properties
        .and_then(|properties| {
            properties
                .children()
                .find(|child| child.tag_name().name() == "pStyle")
        })
        .and_then(|style| attribute(style, "val"));

    let mut builder = StyledTextBuilder::new();
    collect_runs(node, &mut builder, &[], relationships);
    let content = builder.finish();

    let numbering_id = properties
        .and_then(|properties| {
            properties
                .children()
                .find(|child| child.tag_name().name() == "numPr")
        })
        .and_then(|num_pr| {
            num_pr
                .children()
                .find(|child| child.tag_name().name() == "numId")
        })
        .and_then(|num_id| attribute(num_id, "val"));

    let ordered = numbering_id
        .and_then(|id| numbering.get(id))
        .copied()
        .unwrap_or(false);

    ParagraphInfo {
        content,
        heading: style.and_then(heading_level),
        in_list: numbering_id.is_some(),
        ordered,
        images: paragraph_images(node, media),
    }
}

/// Pictures that sit in one paragraph, in the order they appear.
fn paragraph_images(
    node: roxmltree::Node<'_, '_>,
    media: &HashMap<String, ImageAsset>,
) -> Vec<ImageAsset> {
    let mut images: Vec<ImageAsset> = Vec::new();
    for child in node.descendants().filter(|child| child.is_element()) {
        let id = match child.tag_name().name() {
            "blip" => attribute(child, "embed"),
            "imagedata" => attribute(child, "id"),
            _ => None,
        };
        let Some(id) = id else {
            continue;
        };
        let Some(image) = media.get(id) else {
            continue;
        };
        if images.iter().any(|seen| seen.src == image.src) {
            continue;
        }
        let mut image = image.clone();
        image.alt = child
            .ancestors()
            .filter(|ancestor| ancestor.is_element())
            .find_map(|ancestor| {
                ancestor
                    .descendants()
                    .find(|node| node.is_element() && node.tag_name().name() == "docPr")
                    .and_then(|node| attribute(node, "descr").or_else(|| attribute(node, "name")))
                    .map(str::to_string)
            })
            .or(image.alt);
        images.push(image);
    }
    images
}

fn heading_level(style: &str) -> Option<u8> {
    let lower = style.to_ascii_lowercase();
    if lower == "title" {
        return Some(1);
    }
    let digits: String = lower
        .chars()
        .skip_while(|character| !character.is_ascii_digit())
        .take_while(|character| character.is_ascii_digit())
        .collect();
    if !lower.starts_with("heading") || digits.is_empty() {
        return None;
    }
    digits.parse::<u8>().ok().map(|level| level.clamp(1, 6))
}

fn collect_runs(
    node: roxmltree::Node<'_, '_>,
    builder: &mut StyledTextBuilder,
    styles: &[Style],
    relationships: &HashMap<String, String>,
) {
    for child in node.children().filter(|child| child.is_element()) {
        match child.tag_name().name() {
            "r" => {
                let mut run_styles = styles.to_vec();
                if let Some(properties) = child
                    .children()
                    .find(|node| node.tag_name().name() == "rPr")
                {
                    if has_run_property(properties, "b") {
                        run_styles.push(Style::Bold);
                    }
                    if has_run_property(properties, "i") {
                        run_styles.push(Style::Italic);
                    }
                }
                for run_child in child.children().filter(|node| node.is_element()) {
                    match run_child.tag_name().name() {
                        "t" => builder.push_raw_styled(run_child.text().unwrap_or(""), &run_styles),
                        "tab" => builder.push_raw(" "),
                        "br" | "cr" => builder.push_raw("\n"),
                        _ => {}
                    }
                }
            }
            "hyperlink" => {
                let href = attribute(child, "id")
                    .and_then(|id| relationships.get(id))
                    .cloned();
                match href {
                    Some(href) => {
                        let mut link_styles = styles.to_vec();
                        link_styles.push(Style::Link { href });
                        collect_runs(child, builder, &link_styles, relationships);
                    }
                    None => collect_runs(child, builder, styles, relationships),
                }
            }
            _ => collect_runs(child, builder, styles, relationships),
        }
    }
}

fn has_run_property(properties: roxmltree::Node<'_, '_>, name: &str) -> bool {
    properties
        .children()
        .find(|node| node.is_element() && node.tag_name().name() == name)
        .is_some_and(|node| match attribute(node, "val") {
            Some(value) => !matches!(value, "0" | "false" | "off"),
            None => true,
        })
}

fn read_table(
    node: roxmltree::Node<'_, '_>,
    relationships: &HashMap<String, String>,
) -> Option<Block> {
    let mut rows: Vec<Vec<StyledText>> = Vec::new();
    for row in node
        .children()
        .filter(|child| child.is_element() && child.tag_name().name() == "tr")
    {
        let mut cells: Vec<StyledText> = Vec::new();
        for cell in row
            .children()
            .filter(|child| child.is_element() && child.tag_name().name() == "tc")
        {
            let mut builder = StyledTextBuilder::new();
            for paragraph in cell
                .children()
                .filter(|child| child.is_element() && child.tag_name().name() == "p")
            {
                collect_runs(paragraph, &mut builder, &[], relationships);
            }
            cells.push(builder.finish());
        }
        if !cells.is_empty() {
            rows.push(cells);
        }
    }
    if rows.is_empty() {
        return None;
    }
    let header = if rows.len() > 1 {
        rows.remove(0)
    } else {
        Vec::new()
    };
    Some(Block::Table { header, rows })
}

fn flush_list(blocks: &mut Vec<Block>, items: &mut Vec<StyledText>, ordered: bool) {
    if items.is_empty() {
        return;
    }
    blocks.push(Block::List {
        ordered,
        items: std::mem::take(items),
    });
}

fn flush_chapter(chapters: &mut Vec<Chapter>, blocks: &mut Vec<Block>, title: &mut Option<String>) {
    if blocks.is_empty() && title.is_none() {
        return;
    }
    chapters.push(Chapter {
        title: title.take(),
        blocks: std::mem::take(blocks),
    });
}

/// Relationship ids that point at a picture inside the file, and its path.
fn read_image_targets(xml: &str) -> HashMap<String, String> {
    let mut targets = HashMap::new();
    if let Some(document) = tree(xml) {
        for node in document
            .descendants()
            .filter(|node| node.tag_name().name() == "Relationship")
        {
            let (Some(id), Some(target)) = (node.attribute("Id"), node.attribute("Target")) else {
                continue;
            };
            let kind = node.attribute("Type").unwrap_or("");
            let external = matches!(node.attribute("TargetMode"), Some(mode) if mode.eq_ignore_ascii_case("External"));
            if external || !kind.ends_with("/image") {
                continue;
            }
            targets.insert(id.to_string(), inside_word(target));
        }
    }
    targets
}

/// A target from `word/_rels/document.xml.rels`, as a path inside the zip.
fn inside_word(target: &str) -> String {
    let mut parts: Vec<&str> = if target.starts_with('/') {
        Vec::new()
    } else {
        vec!["word"]
    };
    for part in target.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

/// Read the pictures that the document body uses, and nothing else.
fn load_media<R: Read + Seek>(
    archive: &mut zip::ZipArchive<R>,
    targets: &HashMap<String, String>,
    document: &roxmltree::Document<'_>,
    budget: &mut limits::ZipBudget,
) -> HashMap<String, ImageAsset> {
    let mut media: HashMap<String, ImageAsset> = HashMap::new();
    let mut seen: Vec<String> = Vec::new();
    for node in document.descendants().filter(|node| node.is_element()) {
        let id = match node.tag_name().name() {
            "blip" => attribute(node, "embed"),
            "imagedata" => attribute(node, "id"),
            _ => None,
        };
        let Some(id) = id else {
            continue;
        };
        if seen.iter().any(|seen| seen == id) {
            continue;
        }
        seen.push(id.to_string());
        let Some(path) = targets.get(id) else {
            continue;
        };
        let Ok(bytes) = budget.read(archive, path, "DOCX") else {
            continue;
        };
        let media_type = crate::detect::image_media_type(
            Some(bytes.as_slice()),
            Some(std::path::Path::new(path)),
        );
        media.insert(
            id.to_string(),
            crate::parsers::image_asset(&bytes, path.clone(), None, media_type),
        );
    }
    media
}

fn read_relationships(xml: &str) -> HashMap<String, String> {
    let mut relationships = HashMap::new();
    if let Some(document) = tree(xml) {
        for node in document
            .descendants()
            .filter(|node| node.tag_name().name() == "Relationship")
        {
            if let (Some(id), Some(target)) = (node.attribute("Id"), node.attribute("Target")) {
                relationships.insert(id.to_string(), target.to_string());
            }
        }
    }
    relationships
}

fn read_metadata(xml: &str) -> Metadata {
    let mut metadata = Metadata::default();
    if let Some(document) = tree(xml) {
        for node in document.descendants().filter(|node| node.is_element()) {
            let text = node_text(node);
            match node.tag_name().name() {
                "title" if metadata.title.is_none() => metadata.title = text,
                "creator" if metadata.author.is_none() => metadata.author = text,
                "language" if metadata.language.is_none() => metadata.language = text,
                _ => {}
            }
        }
    }
    metadata
}

fn read_numbering(xml: &str) -> HashMap<String, bool> {
    let mut formats: HashMap<String, String> = HashMap::new();
    let mut numbers: HashMap<String, String> = HashMap::new();
    if let Some(document) = tree(xml) {
        for node in document.descendants().filter(|node| node.is_element()) {
            match node.tag_name().name() {
                "abstractNum" => {
                    let Some(id) = attribute(node, "abstractNumId") else {
                        continue;
                    };
                    let Some(level) = node
                        .children()
                        .find(|child| child.tag_name().name() == "lvl")
                    else {
                        continue;
                    };
                    let Some(format) = level
                        .children()
                        .find(|child| child.tag_name().name() == "numFmt")
                        .and_then(|node| attribute(node, "val"))
                    else {
                        continue;
                    };
                    formats.insert(id.to_string(), format.to_string());
                }
                "num" => {
                    let Some(id) = attribute(node, "numId") else {
                        continue;
                    };
                    let Some(abstract_id) = node
                        .children()
                        .find(|child| child.tag_name().name() == "abstractNumId")
                        .and_then(|node| attribute(node, "val"))
                    else {
                        continue;
                    };
                    numbers.insert(id.to_string(), abstract_id.to_string());
                }
                _ => {}
            }
        }
    }
    let mut ordered = HashMap::new();
    for (id, abstract_id) in numbers {
        let is_ordered = formats
            .get(&abstract_id)
            .map(|format| format != "bullet" && format != "none")
            .unwrap_or(false);
        ordered.insert(id, is_ordered);
    }
    ordered
}

/// Parse XML of a helper part with the shared rules: no DTD, a depth cap and a
/// node cap.
fn tree(text: &str) -> Option<roxmltree::Document<'_>> {
    limits::parse_xml(text, "DOCX").ok()
}

fn attribute<'a>(node: roxmltree::Node<'a, '_>, name: &str) -> Option<&'a str> {
    if let Some(value) = node.attribute(name) {
        return Some(value);
    }
    let local_name = name.rsplit(':').next().unwrap_or(name);
    node.attributes()
        .find(|attribute| attribute.name() == local_name)
        .map(|attribute| attribute.value())
}

fn node_text(node: roxmltree::Node<'_, '_>) -> Option<String> {
    let text = node
        .children()
        .find(|child| child.is_text())?
        .text()?
        .trim();
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const PNG: &[u8] = &[
        0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H', b'D',
        b'R', 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00,
    ];

    fn build_docx(relationships: &str) -> Vec<u8> {
        build_docx_with(
            include_str!("../../tests/fixtures/docx-document-images.xml"),
            relationships,
        )
    }

    /// Build a DOCX whose body is `document`, so a test can try a hostile one.
    fn build_docx_with(document: &str, relationships: &str) -> Vec<u8> {
        let mut buffer = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut buffer);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            let mut add = |name: &str, data: &[u8]| {
                writer.start_file(name, options).unwrap();
                writer.write_all(data).unwrap();
            };
            add("word/document.xml", document.as_bytes());
            add("word/_rels/document.xml.rels", relationships.as_bytes());
            add("word/media/image1.png", PNG);
            writer.finish().unwrap();
        }
        buffer.into_inner()
    }

    #[test]
    fn inline_picture_becomes_an_image_block() {
        let relationships = include_str!("../../tests/fixtures/docx-document-images.xml.rels");
        let document = parse(&build_docx(relationships)).unwrap();
        let blocks: Vec<&Block> = document
            .chapters
            .iter()
            .flat_map(|chapter| chapter.blocks.iter())
            .collect();

        assert_eq!(blocks.len(), 3, "one picture and two paragraphs");
        assert_eq!(blocks[0].plain_text(), "Picture below:");
        let image = match blocks[1] {
            Block::Image(image) => image,
            other => panic!("expected a picture, got {other:?}"),
        };
        assert_eq!(image.alt.as_deref(), Some("A small square"));
        assert_eq!(image.media_type.as_deref(), Some("image/png"));
        assert!(image.data_base64.is_some());
        assert_eq!(blocks[2].plain_text(), "Text after the picture.");
    }

    #[test]
    fn a_missing_picture_file_does_not_break_the_text() {
        let relationships = "<?xml version=\"1.0\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\n<Relationship Id=\"rId5\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"media/not-here.png\"/>\n</Relationships>\n";
        let document = parse(&build_docx(relationships)).unwrap();
        let text = document.plain_text();
        assert!(text.contains("Picture below:"));
        assert!(text.contains("Text after the picture."));
        assert!(!text.contains("image:"));
    }

    #[test]
    fn a_deeply_nested_document_is_refused() {
        let mut document = String::from("<w:document xmlns:w=\"urn:schemas\"><w:body>");
        for _ in 0..400 {
            document.push_str("<w:p>");
        }
        let bytes = build_docx_with(&document, "");
        let error = parse(&bytes).expect_err("a deep file must be refused");
        assert!(error.to_string().contains("nests deeper"), "{error}");
    }

    #[test]
    fn a_node_bomb_in_a_helper_part_is_refused() {
        // The relationship file is the bomb. The body must still read, and the
        // helper must give nothing back instead of walking a million nodes.
        let mut relationships = String::from("<Relationships>");
        for _ in 0..1_200_000 {
            relationships.push_str("<a/>");
        }
        assert!(read_relationships(&relationships).is_empty());
        assert!(read_image_targets(&relationships).is_empty());
        assert!(read_numbering(&relationships).is_empty());
        let bytes = build_docx_with(
            include_str!("../../tests/fixtures/docx-document-images.xml"),
            &relationships,
        );
        let document = parse(&bytes).expect("the body still reads");
        assert!(document.plain_text().contains("Picture below:"));
    }
}
