//! PPTX parser: one chapter per slide, with its text, pictures and notes.

use std::collections::HashMap;
use std::io::{Cursor, Read, Seek};

use crate::error::{Error, Result};
use crate::model::{Block, Chapter, Document, ImageAsset, Metadata, StyledText};

const FORMAT: &str = "PPTX";

/// Parse a PowerPoint presentation.
pub fn parse(bytes: &[u8], _path_hint: Option<&std::path::Path>) -> Result<Document> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|error| Error::Parse {
        format: FORMAT.to_string(),
        message: format!("cannot open the container: {error}"),
    })?;

    let presentation =
        read_text(&mut archive, "ppt/presentation.xml")?.ok_or_else(|| Error::Parse {
            format: FORMAT.to_string(),
            message: "the file has no ppt/presentation.xml".to_string(),
        })?;
    let presentation_rels = read_text(&mut archive, "ppt/_rels/presentation.xml.rels")?
        .map(|xml| read_relationships(&xml))
        .unwrap_or_default();
    let metadata = read_text(&mut archive, "docProps/core.xml")?
        .map(|xml| read_metadata(&xml))
        .unwrap_or_default();

    let slide_order = slide_targets(&presentation, &presentation_rels);
    if slide_order.is_empty() {
        return Err(Error::Parse {
            format: FORMAT.to_string(),
            message: "the presentation has no slides".to_string(),
        });
    }

    let mut chapters: Vec<Chapter> = Vec::new();
    for (index, target) in slide_order.iter().enumerate() {
        let slide_path = format!("ppt/{target}");
        let Some(slide_xml) = read_text(&mut archive, &slide_path)? else {
            continue;
        };
        let rels_path = format!("ppt/slides/_rels/{}.rels", base_name(target));
        let slide_rels = read_text(&mut archive, &rels_path)?
            .map(|xml| read_relationships(&xml))
            .unwrap_or_default();
        let mut blocks = read_slide(&slide_xml, &slide_rels, &mut archive)?;
        if blocks.is_empty() {
            continue;
        }

        if let Some(notes_target) = slide_rels
            .values()
            .find(|relationship| relationship.target.ends_with(".xml") && relationship.is_notes)
            .map(|relationship| relationship.target.clone())
        {
            for block in read_notes(&notes_target, &mut archive)? {
                blocks.push(block);
            }
        }

        let title = slide_title(&slide_xml).unwrap_or_else(|| format!("Slide {}", index + 1));
        chapters.push(Chapter {
            title: Some(title.clone()),
            blocks: vec![Block::Heading {
                level: 1,
                content: StyledText::new(title),
            }],
        });
        if let Some(chapter) = chapters.last_mut() {
            chapter.blocks.extend(blocks);
        }
    }

    if chapters.is_empty() {
        return Err(Error::Parse {
            format: FORMAT.to_string(),
            message: "the slides have no text or pictures".to_string(),
        });
    }

    let mut document = Document::new(metadata);
    document.chapters = chapters;
    Ok(document)
}

/// Read the text, bullets and pictures of one slide.
fn read_slide<R: Read + Seek>(
    xml_text: &str,
    relationships: &HashMap<String, Relationship>,
    archive: &mut zip::ZipArchive<R>,
) -> Result<Vec<Block>> {
    let xml = crate::parsers::limits::parse_xml(xml_text, FORMAT)?;

    let mut blocks: Vec<Block> = Vec::new();
    let mut bullets: Vec<StyledText> = Vec::new();
    let mut images: Vec<ImageAsset> = Vec::new();

    for shape in xml.descendants().filter(|node| node.is_element()) {
        match shape.tag_name().name() {
            "sp" => {
                let placeholder = placeholder_type(shape);
                if matches!(placeholder.as_deref(), Some("title") | Some("ctrTitle")) {
                    continue;
                }
                if placeholder.as_deref() == Some("sldNum") {
                    continue;
                }
                let lines = shape_lines(shape);
                // A placeholder without a type is still a body placeholder, so
                // its lines are bullets.
                if is_placeholder(shape) {
                    for (_, text) in lines {
                        if !text.trim().is_empty() {
                            bullets.push(StyledText::new(text));
                        }
                    }
                } else {
                    for (_, text) in lines {
                        if !text.trim().is_empty() {
                            blocks.push(Block::Paragraph {
                                content: StyledText::new(text),
                            });
                        }
                    }
                }
            }
            "pic" => {
                if let Some(image) = picture_asset(shape, relationships, archive) {
                    images.push(image);
                }
            }
            _ => {}
        }
    }

    let mut slide_blocks: Vec<Block> = Vec::new();
    if !bullets.is_empty() {
        slide_blocks.push(Block::List {
            ordered: false,
            items: bullets,
        });
    }
    slide_blocks.extend(blocks);
    slide_blocks.extend(images.into_iter().map(Block::Image));
    Ok(slide_blocks)
}

/// Collect the text lines of a shape, with `a:br` kept as a line break.
fn shape_lines(shape: roxmltree::Node<'_, '_>) -> Vec<(u8, String)> {
    let mut lines: Vec<(u8, String)> = Vec::new();
    for paragraph in shape
        .descendants()
        .filter(|node| node.is_element() && node.tag_name().name() == "p")
    {
        let level = paragraph
            .children()
            .find(|child| child.is_element() && child.tag_name().name() == "pPr")
            .and_then(|properties| attribute(properties, "lvl"))
            .and_then(|level| level.parse::<u8>().ok())
            .unwrap_or(0);
        let mut text = String::new();
        for child in paragraph.children().filter(|node| node.is_element()) {
            match child.tag_name().name() {
                "r" | "fld" => {
                    for run_child in child.children().filter(|node| node.is_element()) {
                        if run_child.tag_name().name() == "t" {
                            text.push_str(run_child.text().unwrap_or(""));
                        }
                    }
                }
                "br" => text.push('\n'),
                _ => {}
            }
        }
        if !text.trim().is_empty() {
            lines.push((level, text));
        }
    }
    lines
}

/// The text of the title placeholder, when the slide has one.
fn slide_title(xml_text: &str) -> Option<String> {
    let xml = tree(xml_text)?;
    for shape in xml
        .descendants()
        .filter(|node| node.is_element() && node.tag_name().name() == "sp")
    {
        if matches!(
            placeholder_type(shape).as_deref(),
            Some("title") | Some("ctrTitle")
        ) {
            let lines = shape_lines(shape);
            let title = lines
                .iter()
                .map(|(_, text)| text.trim())
                .filter(|text| !text.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
            if !title.is_empty() {
                return Some(title);
            }
        }
    }
    None
}

/// The note text of a slide, as paragraphs under a small heading.
fn read_notes<R: Read + Seek>(
    target: &str,
    archive: &mut zip::ZipArchive<R>,
) -> Result<Vec<Block>> {
    let path = ppt_path(target);
    let Some(xml_text) = read_text(archive, &path)? else {
        return Ok(Vec::new());
    };
    let Some(xml) = tree(&xml_text) else {
        return Ok(Vec::new());
    };
    let mut notes: Vec<Block> = Vec::new();
    for shape in xml
        .descendants()
        .filter(|node| node.is_element() && node.tag_name().name() == "sp")
    {
        if placeholder_type(shape).as_deref() == Some("sldNum") {
            continue;
        }
        for (_, text) in shape_lines(shape) {
            if !text.trim().is_empty() {
                notes.push(Block::Paragraph {
                    content: StyledText::new(text),
                });
            }
        }
    }
    if notes.is_empty() {
        return Ok(Vec::new());
    }
    let mut blocks = vec![Block::Heading {
        level: 3,
        content: StyledText::new("Notes"),
    }];
    blocks.append(&mut notes);
    Ok(blocks)
}

fn picture_asset<R: Read + Seek>(
    picture: roxmltree::Node<'_, '_>,
    relationships: &HashMap<String, Relationship>,
    archive: &mut zip::ZipArchive<R>,
) -> Option<ImageAsset> {
    let blip = picture
        .descendants()
        .find(|node| node.is_element() && node.tag_name().name() == "blip")?;
    let id = attribute(blip, "embed").or_else(|| attribute(blip, "link"))?;
    let relationship = relationships.get(id)?;
    let alt = picture
        .descendants()
        .find(|node| node.is_element() && node.tag_name().name() == "cNvPr")
        .and_then(|node| attribute(node, "descr").or_else(|| attribute(node, "name")))
        .map(str::to_string);
    let path = ppt_path(&relationship.target);
    let bytes = read_bytes(archive, &path)?;
    let media_type =
        crate::detect::image_media_type(Some(bytes.as_slice()), Some(std::path::Path::new(&path)));
    Some(crate::parsers::image_asset(&bytes, path, alt, media_type))
}

/// Slide targets in presentation order, or the files as they sit in the zip.
fn slide_targets(presentation: &str, relationships: &HashMap<String, Relationship>) -> Vec<String> {
    let mut targets: Vec<String> = Vec::new();
    if let Some(xml) = tree(presentation) {
        for slide in xml
            .descendants()
            .filter(|node| node.is_element() && node.tag_name().name() == "sldId")
        {
            // `p:sldId` has both `id` and `r:id`; the second one names the slide.
            let Some(relationship_id) = slide
                .attributes()
                .find(|attribute| attribute.name() == "id" && attribute.namespace().is_some())
            else {
                continue;
            };
            if let Some(relationship) = relationships.get(relationship_id.value()) {
                targets.push(relationship.target.clone());
            }
        }
    }
    targets
}

struct Relationship {
    target: String,
    is_notes: bool,
}

fn read_relationships(xml: &str) -> HashMap<String, Relationship> {
    let mut relationships = HashMap::new();
    if let Some(document) = tree(xml) {
        for node in document
            .descendants()
            .filter(|node| node.tag_name().name() == "Relationship")
        {
            let (Some(id), Some(target)) = (node.attribute("Id"), node.attribute("Target")) else {
                continue;
            };
            let kind = node.attribute("Type").unwrap_or("");
            relationships.insert(
                id.to_string(),
                Relationship {
                    target: target.to_string(),
                    is_notes: kind.ends_with("/notesSlide"),
                },
            );
        }
    }
    relationships
}

fn read_metadata(xml: &str) -> Metadata {
    let mut metadata = Metadata::default();
    if let Some(document) = tree(xml) {
        for node in document.descendants().filter(|node| node.is_element()) {
            let text = node
                .children()
                .find(|child| child.is_text())
                .and_then(|child| child.text())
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
    }
    metadata
}

/// Turn `../media/x.png` or `slides/slide1.xml` into a path inside the zip.
fn normalise_path(target: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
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

/// A path under `ppt/`, from a target that is relative to the `ppt` folder.
fn ppt_path(target: &str) -> String {
    format!("ppt/{}", normalise_path(target))
}

fn base_name(target: &str) -> String {
    target.rsplit('/').next().unwrap_or(target).to_string()
}

fn is_placeholder(shape: roxmltree::Node<'_, '_>) -> bool {
    shape
        .descendants()
        .any(|node| node.is_element() && node.tag_name().name() == "ph")
}

fn placeholder_type(shape: roxmltree::Node<'_, '_>) -> Option<String> {
    shape
        .descendants()
        .find(|node| node.is_element() && node.tag_name().name() == "ph")
        .and_then(|node| attribute(node, "type"))
        .map(str::to_string)
}

fn attribute<'a>(node: roxmltree::Node<'a, '_>, name: &str) -> Option<&'a str> {
    if let Some(value) = node.attribute(name) {
        return Some(value);
    }
    node.attributes()
        .find(|attribute| attribute.name() == name)
        .map(|attribute| attribute.value())
}

fn read_text<R: Read + Seek>(
    archive: &mut zip::ZipArchive<R>,
    name: &str,
) -> Result<Option<String>> {
    let Ok(mut entry) = archive.by_name(name) else {
        return Ok(None);
    };
    let mut text = String::new();
    entry
        .read_to_string(&mut text)
        .map_err(|error| Error::Parse {
            format: FORMAT.to_string(),
            message: format!("cannot read {name}: {error}"),
        })?;
    Ok(Some(text))
}

fn read_bytes<R: Read + Seek>(archive: &mut zip::ZipArchive<R>, name: &str) -> Option<Vec<u8>> {
    let mut entry = archive.by_name(name).ok()?;
    let mut bytes = Vec::new();
    entry.read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

/// Parse XML with no DTD and the shared node limit.
fn tree(text: &str) -> Option<roxmltree::Document<'_>> {
    crate::parsers::limits::parse_xml(text, "PPTX").ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const PNG: &[u8] = &[
        0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, b'I', b'H', b'D',
        b'R', 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00,
    ];

    fn fixture(name: &str) -> &'static str {
        match name {
            "presentation.xml" => include_str!("../../tests/fixtures/pptx-presentation.xml"),
            "presentation.xml.rels" => {
                include_str!("../../tests/fixtures/pptx-presentation.xml.rels")
            }
            "slide1.xml" => include_str!("../../tests/fixtures/pptx-slide1.xml"),
            "slide1.xml.rels" => include_str!("../../tests/fixtures/pptx-slide1.xml.rels"),
            "notes1.xml" => include_str!("../../tests/fixtures/pptx-notes1.xml"),
            other => panic!("unknown fixture {other}"),
        }
    }

    fn build_pptx() -> Vec<u8> {
        let mut buffer = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut buffer);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            let mut add = |name: &str, data: &[u8]| {
                writer.start_file(name, options).unwrap();
                writer.write_all(data).unwrap();
            };
            add(
                "ppt/presentation.xml",
                fixture("presentation.xml").as_bytes(),
            );
            add(
                "ppt/_rels/presentation.xml.rels",
                fixture("presentation.xml.rels").as_bytes(),
            );
            add("ppt/slides/slide1.xml", fixture("slide1.xml").as_bytes());
            add(
                "ppt/slides/_rels/slide1.xml.rels",
                fixture("slide1.xml.rels").as_bytes(),
            );
            add(
                "ppt/notesSlides/notesSlide1.xml",
                fixture("notes1.xml").as_bytes(),
            );
            add("ppt/media/image1.png", PNG);
            writer.finish().unwrap();
        }
        buffer.into_inner()
    }

    #[test]
    fn slide_becomes_a_chapter_with_title_and_bullets() {
        let document = parse(&build_pptx(), None).unwrap();
        assert_eq!(document.chapters.len(), 1);
        let chapter = &document.chapters[0];
        assert_eq!(chapter.title.as_deref(), Some("A short deck"));
        assert!(matches!(
            &chapter.blocks[0],
            Block::Heading { level: 1, .. }
        ));

        let list = chapter
            .blocks
            .iter()
            .find_map(|block| match block {
                Block::List { items, .. } => Some(items),
                _ => None,
            })
            .expect("the slide has bullets");
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].text, "First point");
        assert_eq!(list[1].text, "Nested point");
        assert_eq!(list[2].text, "Second\nline");
    }

    #[test]
    fn picture_is_embedded_and_notes_come_last() {
        let document = parse(&build_pptx(), None).unwrap();
        let chapter = &document.chapters[0];

        let image = chapter
            .blocks
            .iter()
            .find_map(|block| match block {
                Block::Image(image) => Some(image),
                _ => None,
            })
            .expect("the slide has a picture");
        assert_eq!(image.alt.as_deref(), Some("A diagram"));
        assert_eq!(image.media_type.as_deref(), Some("image/png"));
        assert!(image.data_base64.is_some());

        let last_heading = chapter.blocks.iter().rposition(|block| {
            matches!(block, Block::Heading { level: 3, content } if content.text == "Notes")
        });
        assert!(last_heading.is_some(), "the notes heading is missing");
        let notes_index = last_heading.unwrap();
        assert_eq!(
            chapter.blocks[notes_index + 1].plain_text(),
            "Remember the diagram."
        );
        assert!(notes_index > chapter.blocks.len() - 3);
    }

    #[test]
    fn a_file_that_is_not_a_presentation_gives_an_error() {
        let error = parse(b"not a zip", None).unwrap_err();
        assert!(matches!(error, Error::Parse { .. }));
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
        assert!(super::tree(&xml).is_none(), "the node bomb was read");
    }
}
