//! HTML parser: headings h1 to h3 start chapters.

use std::path::Path;
use std::path::PathBuf;

use ego_tree::NodeRef;
use scraper::{Html, Node, Selector};

use crate::error::Result;
use crate::model::{Block, Chapter, Document, Metadata, Style, StyledText, StyledTextBuilder};
use crate::parsers::embed_image_from_href;

/// Parse an HTML file.
pub fn parse(bytes: &[u8], path: Option<&Path>) -> Result<Document> {
    let source = String::from_utf8_lossy(bytes);
    Ok(parse_str(&source, path))
}

/// Parse HTML text.
pub fn parse_str(source: &str, path: Option<&Path>) -> Document {
    let document = Html::parse_document(source);
    let metadata = read_metadata(&document);
    let base = path.and_then(Path::parent).map(Path::to_path_buf);
    let chapters = chapters_from_html(&document, None, base.as_deref());
    let mut parsed = Document::new(metadata);
    parsed.chapters = chapters;
    parsed
}

/// The title of an HTML document, such as the title of one EPUB chapter file.
pub(crate) fn document_title(document: &Html) -> Option<String> {
    text_of(document, "title")
}

/// Turn the body of an HTML document into chapters. Used by the EPUB parser too.
pub fn chapters_from_html(
    document: &Html,
    title_hint: Option<&str>,
    base: Option<&Path>,
) -> Vec<Chapter> {
    let mut context = Context {
        chapters: Vec::new(),
        blocks: Vec::new(),
        chapter_title: None,
        quote_depth: 0,
        base: base.map(Path::to_path_buf),
    };
    for child in document.tree.root().children() {
        context.walk(child);
    }
    context.flush_chapter();

    let hint = title_hint.map(str::to_string);
    if let Some(first) = context.chapters.first_mut() {
        if first.title.is_none() {
            first.title = hint.clone();
        }
    }
    if context.chapters.is_empty() {
        if let Some(hint) = hint {
            context.chapters.push(Chapter {
                title: Some(hint),
                blocks: Vec::new(),
            });
        }
    }
    context.chapters
}

struct Context {
    chapters: Vec<Chapter>,
    blocks: Vec<Block>,
    chapter_title: Option<String>,
    quote_depth: usize,
    base: Option<PathBuf>,
}

impl Context {
    fn walk(&mut self, node: NodeRef<'_, Node>) {
        match node.value() {
            Node::Text(text) => {
                let content =
                    StyledText::new(text.split_whitespace().collect::<Vec<_>>().join(" "));
                if !content.is_empty() {
                    self.push_block(Block::Paragraph { content });
                }
            }
            Node::Element(element) => match element.name() {
                "head" | "script" | "style" | "noscript" | "template" | "title" | "meta"
                | "link" | "svg" | "math" => {}
                "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                    let level = match element.name() {
                        "h1" => 1,
                        "h2" => 2,
                        "h3" => 3,
                        "h4" => 4,
                        "h5" => 5,
                        _ => 6,
                    };
                    let content = inline_text(node);
                    if content.is_empty() {
                        return;
                    }
                    if level <= 3 {
                        self.flush_chapter();
                        self.chapter_title = Some(content.text.clone());
                    }
                    self.blocks.push(Block::Heading { level, content });
                }
                "p" | "figcaption" | "address" | "dd" | "dt" => {
                    let content = inline_text(node);
                    if !content.is_empty() {
                        self.push_block(Block::Paragraph { content });
                    }
                }
                "ul" | "ol" => self.read_list(node, element.name() == "ol"),
                "blockquote" => {
                    self.quote_depth += 1;
                    self.walk_children(node);
                    self.quote_depth = self.quote_depth.saturating_sub(1);
                }
                "pre" => self.read_code(node),
                "table" => self.read_table(node),
                "img" => self.read_image(node),
                "hr" => self.blocks.push(Block::Divider),
                "br" | "wbr" => {}
                _ => self.walk_children(node),
            },
            _ => {}
        }
    }

    fn walk_children(&mut self, node: NodeRef<'_, Node>) {
        for child in node.children() {
            self.walk(child);
        }
    }

    fn read_list(&mut self, node: NodeRef<'_, Node>, ordered: bool) {
        let mut items: Vec<StyledText> = Vec::new();
        for child in node.children() {
            if let Node::Element(element) = child.value() {
                if element.name() == "li" {
                    let content = inline_text(child);
                    if !content.is_empty() {
                        items.push(content);
                    }
                }
            }
        }
        if !items.is_empty() {
            self.push_block(Block::List { ordered, items });
        }
    }

    fn read_code(&mut self, node: NodeRef<'_, Node>) {
        let text = collect_text(node);
        let trimmed = text.trim_matches('\n').trim_end().to_string();
        if trimmed.is_empty() {
            return;
        }
        self.push_block(Block::Code {
            language: code_language(node),
            text: trimmed,
        });
    }

    fn read_table(&mut self, node: NodeRef<'_, Node>) {
        let mut header: Vec<StyledText> = Vec::new();
        let mut rows: Vec<Vec<StyledText>> = Vec::new();
        collect_table_rows(node, false, &mut header, &mut rows);
        if header.is_empty() && rows.is_empty() {
            return;
        }
        self.push_block(Block::Table { header, rows });
    }

    fn read_image(&mut self, node: NodeRef<'_, Node>) {
        let Node::Element(element) = node.value() else {
            return;
        };
        let src = element.attr("src").unwrap_or("").trim();
        if src.is_empty() {
            return;
        }
        let alt = element
            .attr("alt")
            .map(|alt| alt.trim().to_string())
            .filter(|alt| !alt.is_empty());
        let asset = embed_image_from_href(self.base.as_deref(), src, alt);
        self.push_block(Block::Image(asset));
    }

    fn push_block(&mut self, block: Block) {
        if self.quote_depth > 0 {
            if let Block::Paragraph { content } = block {
                self.blocks.push(Block::Quote { content });
                return;
            }
        }
        self.blocks.push(block);
    }

    fn flush_chapter(&mut self) {
        let blocks = std::mem::take(&mut self.blocks);
        let title = self.chapter_title.take();
        if blocks.is_empty() && title.is_none() {
            return;
        }
        self.chapters.push(Chapter { title, blocks });
    }
}

fn inline_text(node: NodeRef<'_, Node>) -> StyledText {
    let mut builder = StyledTextBuilder::new();
    collect_inline(node, &mut builder, &[]);
    builder.finish()
}

fn collect_inline(node: NodeRef<'_, Node>, builder: &mut StyledTextBuilder, styles: &[Style]) {
    for child in node.children() {
        match child.value() {
            Node::Text(text) => builder.push_collapsed(text, styles),
            Node::Element(element) => match element.name() {
                "script" | "style" | "noscript" | "template" => {}
                "b" | "strong" => collect_inline(child, builder, &with_style(styles, Style::Bold)),
                "i" | "em" => collect_inline(child, builder, &with_style(styles, Style::Italic)),
                "code" | "tt" | "kbd" | "samp" => {
                    collect_inline(child, builder, &with_style(styles, Style::Code));
                }
                "a" => {
                    let href = element
                        .attr("href")
                        .map(|href| href.trim().to_string())
                        .filter(|href| !href.is_empty());
                    match href {
                        Some(href) => collect_inline(
                            child,
                            builder,
                            &with_style(styles, Style::Link { href }),
                        ),
                        None => collect_inline(child, builder, styles),
                    }
                }
                "br" => builder.push_raw(" "),
                "img" => {}
                _ => collect_inline(child, builder, styles),
            },
            _ => {}
        }
    }
}

fn with_style(styles: &[Style], style: Style) -> Vec<Style> {
    let mut next = styles.to_vec();
    next.push(style);
    next
}

fn collect_text(node: NodeRef<'_, Node>) -> String {
    let mut text = String::new();
    for child in node.children() {
        match child.value() {
            Node::Text(value) => text.push_str(value),
            Node::Element(element) => {
                if element.name() == "br" {
                    text.push('\n');
                } else {
                    text.push_str(&collect_text(child));
                }
            }
            _ => {}
        }
    }
    text
}

fn code_language(node: NodeRef<'_, Node>) -> Option<String> {
    for child in node.children() {
        if let Node::Element(element) = child.value() {
            if element.name() == "code" {
                if let Some(class) = element.attr("class") {
                    for part in class.split_whitespace() {
                        if let Some(language) = part.strip_prefix("language-") {
                            return Some(language.to_string());
                        }
                    }
                }
            }
            if let Some(language) = code_language(child) {
                return Some(language);
            }
        }
    }
    None
}

fn collect_table_rows(
    node: NodeRef<'_, Node>,
    in_head: bool,
    header: &mut Vec<StyledText>,
    rows: &mut Vec<Vec<StyledText>>,
) {
    for child in node.children() {
        if let Node::Element(element) = child.value() {
            match element.name() {
                "thead" => collect_table_rows(child, true, header, rows),
                "tbody" | "tfoot" => collect_table_rows(child, false, header, rows),
                "tr" => {
                    let mut cells: Vec<StyledText> = Vec::new();
                    let mut has_header_cell = false;
                    for cell in child.children() {
                        if let Node::Element(cell_element) = cell.value() {
                            if cell_element.name() == "td" || cell_element.name() == "th" {
                                if cell_element.name() == "th" {
                                    has_header_cell = true;
                                }
                                cells.push(inline_text(cell));
                            }
                        }
                    }
                    if cells.is_empty() {
                        continue;
                    }
                    if (in_head || has_header_cell) && header.is_empty() {
                        *header = cells;
                    } else {
                        rows.push(cells);
                    }
                }
                _ => {}
            }
        }
    }
}

fn read_metadata(document: &Html) -> Metadata {
    let mut metadata = Metadata {
        language: first_attribute(document, "html", "lang"),
        ..Metadata::default()
    };
    metadata.title = meta_content(document, "og:title").or_else(|| text_of(document, "title"));
    metadata.author = meta_content(document, "author");
    if metadata.title.is_none() {
        metadata.title = text_of(document, "h1");
    }
    metadata
}

fn text_of(document: &Html, query: &str) -> Option<String> {
    let selector = Selector::parse(query).ok()?;
    let element = document.select(&selector).next()?;
    let text: String = element.text().collect::<Vec<_>>().concat();
    let trimmed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn first_attribute(document: &Html, query: &str, attribute: &str) -> Option<String> {
    let selector = Selector::parse(query).ok()?;
    document
        .select(&selector)
        .next()
        .and_then(|element| element.value().attr(attribute))
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn meta_content(document: &Html, name: &str) -> Option<String> {
    let selector = Selector::parse("meta").ok()?;
    for element in document.select(&selector) {
        let value = element.value();
        let matches_name = value
            .attr("name")
            .is_some_and(|value| value.eq_ignore_ascii_case(name));
        let matches_property = value
            .attr("property")
            .is_some_and(|value| value.eq_ignore_ascii_case(name));
        if !matches_name && !matches_property {
            continue;
        }
        if let Some(content) = value.attr("content") {
            let trimmed = content.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}
