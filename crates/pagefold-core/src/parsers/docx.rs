//! DOCX parser: headings, paragraphs, lists, quotes, tables and links.

use std::collections::HashMap;
use std::io::{Cursor, Read, Seek};

use crate::error::{Error, Result};
use crate::model::{Block, Chapter, Document, Metadata, Style, StyledText, StyledTextBuilder};

/// Parse a DOCX file.
pub fn parse(bytes: &[u8]) -> Result<Document> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|error| Error::Parse {
        format: "DOCX".to_string(),
        message: format!("cannot open the container: {error}"),
    })?;

    let document_xml = read_text(&mut archive, "word/document.xml")?;
    let relationships = read_text(&mut archive, "word/_rels/document.xml.rels")
        .map(|xml| read_relationships(&xml))
        .unwrap_or_default();
    let metadata = read_text(&mut archive, "docProps/core.xml")
        .map(|xml| read_metadata(&xml))
        .unwrap_or_default();
    let numbering = read_text(&mut archive, "word/numbering.xml")
        .map(|xml| read_numbering(&xml))
        .unwrap_or_default();

    let xml = roxmltree::Document::parse(&document_xml).map_err(|error| Error::Parse {
        format: "DOCX".to_string(),
        message: format!("invalid document.xml: {error}"),
    })?;
    let body = xml
        .root_element()
        .children()
        .find(|node| node.tag_name().name() == "body")
        .ok_or_else(|| Error::Parse {
            format: "DOCX".to_string(),
            message: "document.xml has no body".to_string(),
        })?;

    let mut chapters: Vec<Chapter> = Vec::new();
    let mut blocks: Vec<Block> = Vec::new();
    let mut chapter_title: Option<String> = None;
    let mut list_items: Vec<StyledText> = Vec::new();
    let mut list_ordered = false;

    for node in body.children().filter(|node| node.is_element()) {
        match node.tag_name().name() {
            "p" => {
                let paragraph = read_paragraph(node, &relationships, &numbering);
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
}

fn read_paragraph(
    node: roxmltree::Node<'_, '_>,
    relationships: &HashMap<String, String>,
    numbering: &HashMap<String, bool>,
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
    }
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

fn read_relationships(xml: &str) -> HashMap<String, String> {
    let mut relationships = HashMap::new();
    if let Ok(document) = roxmltree::Document::parse(xml) {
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
    if let Ok(document) = roxmltree::Document::parse(xml) {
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
    if let Ok(document) = roxmltree::Document::parse(xml) {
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

fn read_text<R: Read + Seek>(archive: &mut zip::ZipArchive<R>, name: &str) -> Result<String> {
    let mut entry = archive.by_name(name).map_err(|error| Error::Parse {
        format: "DOCX".to_string(),
        message: format!("cannot read {name}: {error}"),
    })?;
    let mut text = String::new();
    entry
        .read_to_string(&mut text)
        .map_err(|error| Error::Parse {
            format: "DOCX".to_string(),
            message: format!("cannot read {name}: {error}"),
        })?;
    Ok(text)
}
