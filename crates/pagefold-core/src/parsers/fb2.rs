//! FB2 parser: FictionBook XML with sections, notes and base64 pictures.

use std::collections::HashMap;
use std::path::Path;

use base64::Engine as _;
use roxmltree::Node;

use crate::error::{Error, Result};
use crate::model::{
    Block, Chapter, Document, ImageAsset, Metadata, Style, StyledText, StyledTextBuilder,
};

/// Parse a FictionBook XML file.
pub fn parse(bytes: &[u8], _path: Option<&Path>) -> Result<Document> {
    let text = crate::detect::decode_text(bytes)
        .unwrap_or_else(|| String::from_utf8_lossy(bytes).into_owned());
    parse_str(&text)
}

/// Parse FictionBook XML text.
pub fn parse_str(text: &str) -> Result<Document> {
    let xml = crate::parsers::limits::parse_xml(text, "FB2")?;
    let root = xml.root_element();
    if !root.has_tag_name("FictionBook") {
        return Err(Error::InvalidDocument {
            message: "the file has no FictionBook root element".to_string(),
        });
    }

    let binaries = collect_binaries(root);
    let metadata = read_metadata(root, &binaries);
    let mut builder = Builder {
        chapters: Vec::new(),
        blocks: Vec::new(),
        title: None,
        binaries,
    };
    let mut notes: Vec<Block> = Vec::new();

    for body in element_children(root).filter(|node| node.has_tag_name("body")) {
        let name = body.attribute("name").unwrap_or_default();
        match name {
            "notes" => notes.extend(read_notes(body)),
            "comments" => {}
            _ => {
                for child in element_children(body) {
                    if child.has_tag_name("section") {
                        builder.section(child);
                    } else {
                        builder.block(child);
                    }
                }
            }
        }
    }
    builder.flush();

    if !notes.is_empty() {
        builder.chapters.push(Chapter {
            title: Some("Notes".to_string()),
            blocks: notes,
        });
    }

    let mut document = Document::new(metadata);
    document.chapters = builder.chapters;
    Ok(document)
}

type Binaries = HashMap<String, (Vec<u8>, Option<String>)>;

fn collect_binaries(root: Node) -> Binaries {
    let mut binaries: Binaries = HashMap::new();
    for node in root
        .descendants()
        .filter(|node| node.has_tag_name("binary"))
    {
        let Some(id) = node.attribute("id") else {
            continue;
        };
        let Some(content) = node.text() else {
            continue;
        };
        let cleaned: String = content
            .chars()
            .filter(|character| !character.is_whitespace())
            .collect();
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(cleaned) else {
            continue;
        };
        let media_type = node
            .attribute("content-type")
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        binaries.insert(id.to_string(), (bytes, media_type));
    }
    binaries
}

fn read_metadata(root: Node, binaries: &Binaries) -> Metadata {
    let mut metadata = Metadata::default();
    let Some(info) = root
        .descendants()
        .find(|node| node.has_tag_name("title-info"))
    else {
        return metadata;
    };

    if let Some(title) = element_children(info).find(|node| node.has_tag_name("book-title")) {
        metadata.title = collapsed_text(title);
    }
    if let Some(author) = element_children(info).find(|node| node.has_tag_name("author")) {
        let mut parts: Vec<String> = Vec::new();
        for field in ["first-name", "middle-name", "last-name", "nickname"] {
            if let Some(value) = element_children(author)
                .find(|node| node.has_tag_name(field))
                .and_then(collapsed_text)
            {
                parts.push(value);
            }
        }
        if parts.is_empty() {
            if let Some(value) = collapsed_text(author) {
                parts.push(value);
            }
        }
        if !parts.is_empty() {
            metadata.author = Some(parts.join(" "));
        }
    }
    if let Some(language) = element_children(info)
        .find(|node| node.has_tag_name("lang"))
        .and_then(collapsed_text)
    {
        metadata.language = Some(language);
    }
    if let Some(cover) = root
        .descendants()
        .find(|node| node.has_tag_name("coverpage"))
        .and_then(|node| element_children(node).find(|node| node.has_tag_name("image")))
        .and_then(href_attribute)
        .and_then(|href| image_for(binaries, &href))
    {
        metadata.cover = Some(cover);
    }
    metadata
}

fn read_notes(body: Node) -> Vec<Block> {
    let mut notes: Vec<Block> = Vec::new();
    for section in element_children(body).filter(|node| node.has_tag_name("section")) {
        let label = section_title(section)
            .or_else(|| section.attribute("id").map(str::to_string))
            .unwrap_or_else(|| "note".to_string());
        let mut text: Vec<String> = Vec::new();
        collect_plain(section, &mut text);
        if text.is_empty() {
            continue;
        }
        notes.push(Block::Footnote {
            label,
            content: StyledText::new(text.join(" ")),
        });
    }
    notes
}

fn collect_plain(node: Node, out: &mut Vec<String>) {
    for child in element_children(node) {
        if child.has_tag_name("title") {
            continue;
        }
        if child.has_tag_name("p") || child.has_tag_name("v") {
            if let Some(value) = collapsed_text(child) {
                out.push(value);
            }
            continue;
        }
        collect_plain(child, out);
    }
}

struct Builder {
    chapters: Vec<Chapter>,
    blocks: Vec<Block>,
    title: Option<String>,
    binaries: Binaries,
}

impl Builder {
    fn flush(&mut self) {
        if self.blocks.is_empty() && self.title.is_none() {
            return;
        }
        self.chapters.push(Chapter {
            title: self.title.take(),
            blocks: std::mem::take(&mut self.blocks),
        });
    }

    fn section(&mut self, section: Node) {
        let title = section_title(section);
        if title.is_some() {
            self.flush();
            self.title = title;
        }
        for child in element_children(section) {
            if child.has_tag_name("section") {
                self.section(child);
            } else {
                self.block(child);
            }
        }
    }

    fn block(&mut self, node: Node) {
        match node.tag_name().name() {
            "title" => {}
            "p" => {
                if let Some(content) = inline_text(node) {
                    self.blocks.push(Block::Paragraph { content });
                }
            }
            "subtitle" => {
                if let Some(content) = inline_text(node) {
                    self.blocks.push(Block::Heading { level: 2, content });
                }
            }
            "epigraph" | "cite" | "annotation" => {
                for paragraph in element_children(node).filter(|child| child.has_tag_name("p")) {
                    if let Some(content) = inline_text(paragraph) {
                        self.blocks.push(Block::Quote { content });
                    }
                }
            }
            "poem" => {
                for stanza in element_children(node) {
                    if !stanza.has_tag_name("stanza") {
                        continue;
                    }
                    let mut lines: Vec<String> = Vec::new();
                    for verse in element_children(stanza).filter(|child| child.has_tag_name("v")) {
                        if let Some(text) = collapsed_text(verse) {
                            lines.push(text);
                        }
                    }
                    if !lines.is_empty() {
                        self.blocks.push(Block::Paragraph {
                            content: StyledText::new(lines.join("\n")),
                        });
                    }
                }
            }
            "stanza" => {
                let mut lines: Vec<String> = Vec::new();
                for verse in element_children(node).filter(|child| child.has_tag_name("v")) {
                    if let Some(text) = collapsed_text(verse) {
                        lines.push(text);
                    }
                }
                if !lines.is_empty() {
                    self.blocks.push(Block::Paragraph {
                        content: StyledText::new(lines.join("\n")),
                    });
                }
            }
            "empty-line" => self.blocks.push(Block::Divider),
            "image" => {
                if let Some(image) =
                    href_attribute(node).and_then(|href| image_for(&self.binaries, &href))
                {
                    self.blocks.push(Block::Image(image));
                }
            }
            "table" => self.table(node),
            "text-author" => {}
            _ => {
                for child in element_children(node) {
                    if child.has_tag_name("section") {
                        self.section(child);
                    } else {
                        self.block(child);
                    }
                }
            }
        }
    }

    fn table(&mut self, node: Node) {
        let mut header: Vec<StyledText> = Vec::new();
        let mut rows: Vec<Vec<StyledText>> = Vec::new();
        for row in element_children(node).filter(|child| child.has_tag_name("tr")) {
            let mut cells: Vec<StyledText> = Vec::new();
            for cell in element_children(row) {
                if !(cell.has_tag_name("td") || cell.has_tag_name("th")) {
                    continue;
                }
                cells.push(inline_text(cell).unwrap_or_default());
            }
            if cells.is_empty() {
                continue;
            }
            if header.is_empty() && rows.is_empty() {
                header = cells;
            } else {
                rows.push(cells);
            }
        }
        if !header.is_empty() || !rows.is_empty() {
            self.blocks.push(Block::Table { header, rows });
        }
    }
}

fn image_for(binaries: &Binaries, href: &str) -> Option<ImageAsset> {
    let id = href.trim_start_matches('#');
    let (bytes, media_type) = binaries.get(id)?;
    Some(ImageAsset::from_bytes(
        bytes,
        href.to_string(),
        Some(id.to_string()),
        media_type.clone(),
    ))
}

fn href_attribute(node: Node<'_, '_>) -> Option<String> {
    node.attributes()
        .find(|attribute| attribute.name() == "href")
        .map(|attribute| attribute.value().to_string())
        .filter(|value| !value.trim().is_empty())
}

fn section_title(node: Node) -> Option<String> {
    let title = element_children(node).find(|child| child.has_tag_name("title"))?;
    let text = collapsed_text(title)?;
    Some(text)
}

fn collapsed_text(node: Node) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    for text in node
        .descendants()
        .filter(|child| child.is_text())
        .filter_map(|child| child.text())
    {
        let piece = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if !piece.is_empty() {
            parts.push(piece);
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" "))
    }
}

fn inline_text(node: Node) -> Option<StyledText> {
    let mut builder = StyledTextBuilder::new();
    let mut styles: Vec<Style> = Vec::new();
    inline_into(node, &mut builder, &mut styles);
    let content = builder.finish();
    if content.is_empty() {
        None
    } else {
        Some(content)
    }
}

fn inline_into(node: Node, builder: &mut StyledTextBuilder, styles: &mut Vec<Style>) {
    for child in node.children() {
        if let Some(text) = child.text() {
            if child.is_text() {
                builder.push_collapsed(text, styles);
            }
        }
        if !child.is_element() {
            continue;
        }
        let name = child.tag_name().name();
        match name {
            "strong" => with_style(builder, styles, Style::Bold, child),
            "emphasis" => with_style(builder, styles, Style::Italic, child),
            "code" => with_style(builder, styles, Style::Code, child),
            "a" => match href_attribute(child) {
                Some(href) => with_style(builder, styles, Style::Link { href }, child),
                None => inline_into(child, builder, styles),
            },
            "image" | "empty-line" => {}
            _ => inline_into(child, builder, styles),
        }
    }
}

fn with_style(
    node_builder: &mut StyledTextBuilder,
    styles: &mut Vec<Style>,
    style: Style,
    node: Node,
) {
    styles.push(style);
    inline_into(node, node_builder, styles);
    styles.pop();
}

fn element_children<'a, 'input>(node: Node<'a, 'input>) -> impl Iterator<Item = Node<'a, 'input>> {
    node.children().filter(|child| child.is_element())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> &'static str {
        include_str!("../../tests/fixtures/sample.fb2")
    }

    #[test]
    fn reads_title_author_and_chapters() {
        let document = parse_str(fixture()).unwrap();
        assert_eq!(document.metadata.title.as_deref(), Some("Sample FB2"));
        assert_eq!(document.metadata.author.as_deref(), Some("Ada Example"));
        assert_eq!(document.metadata.language.as_deref(), Some("en"));
        assert_eq!(
            document
                .chapters
                .iter()
                .filter_map(|chapter| chapter.title.clone())
                .collect::<Vec<_>>(),
            vec!["Chapter one", "Chapter two", "Notes"]
        );
    }

    #[test]
    fn keeps_styles_and_headings() {
        let document = parse_str(fixture()).unwrap();
        let blocks: Vec<&Block> = document
            .chapters
            .iter()
            .flat_map(|chapter| chapter.blocks.iter())
            .collect();
        assert!(blocks
            .iter()
            .any(|block| matches!(block, Block::Heading { level: 2, .. })));
        let paragraph = blocks
            .iter()
            .find_map(|block| match block {
                Block::Paragraph { content } => Some(content),
                _ => None,
            })
            .unwrap();
        assert!(paragraph
            .spans
            .iter()
            .any(|span| matches!(span.style, Style::Bold)));
        assert!(paragraph
            .spans
            .iter()
            .any(|span| matches!(span.style, Style::Italic)));
    }

    #[test]
    fn decodes_pictures_and_cover() {
        let document = parse_str(fixture()).unwrap();
        let cover = document.metadata.cover.as_ref().unwrap();
        assert_eq!(cover.media_type.as_deref(), Some("image/png"));
        assert!(cover.data_base64.is_some());

        let image = document
            .chapters
            .iter()
            .flat_map(|chapter| chapter.blocks.iter())
            .find_map(|block| match block {
                Block::Image(image) => Some(image),
                _ => None,
            })
            .unwrap();
        assert!(image.data_base64.is_some());
    }

    #[test]
    fn notes_go_to_the_end() {
        let document = parse_str(fixture()).unwrap();
        let last = document.chapters.last().unwrap();
        assert_eq!(last.title.as_deref(), Some("Notes"));
        assert!(matches!(last.blocks[0], Block::Footnote { .. }));
        assert!(document.plain_text().contains("a note about the word"));
    }

    #[test]
    fn broken_xml_is_an_error() {
        let error = parse_str("<FictionBook><body>").unwrap_err();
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
        let error = super::parse_str(&xml).unwrap_err();
        assert!(error.to_string().contains("invalid XML"), "{error}");
    }
}
