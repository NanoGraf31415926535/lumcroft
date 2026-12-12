//! Markdown parser built on CommonMark events.

use std::path::Path;

use pulldown_cmark::{CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};

use crate::error::Result;
use crate::model::{Block, Chapter, Document, Metadata, Style, StyledText, StyledTextBuilder};
use crate::parsers::embed_image_from_href;

/// Parse Markdown bytes.
pub fn parse(bytes: &[u8], path: Option<&Path>) -> Result<Document> {
    let source = String::from_utf8_lossy(bytes);
    Ok(parse_str(&source, path))
}

/// Parse Markdown text. A remote or local image keeps its source when it cannot be read.
pub fn parse_str(source: &str, path: Option<&Path>) -> Document {
    let mut options = Options::empty();
    options.insert(Options::ENABLE_TABLES);
    options.insert(Options::ENABLE_FOOTNOTES);

    let base = path.and_then(Path::parent).map(Path::to_path_buf);
    let mut state = State::new();
    for event in Parser::new_ext(source, options) {
        state.handle(event, base.as_deref());
    }
    state.finish()
}

#[derive(Default)]
struct ListState {
    ordered: bool,
    items: Vec<StyledText>,
    item: StyledTextBuilder,
}

#[derive(Default)]
struct CodeState {
    language: Option<String>,
    text: String,
}

#[derive(Default)]
struct TableState {
    header: Vec<StyledText>,
    rows: Vec<Vec<StyledText>>,
    row: Vec<StyledText>,
    in_header: bool,
}

struct ImageState {
    src: String,
    alt: String,
}

struct FootnoteState {
    label: String,
    content: StyledTextBuilder,
}

struct State {
    chapters: Vec<Chapter>,
    blocks: Vec<Block>,
    chapter_title: Option<String>,
    text: StyledTextBuilder,
    styles: Vec<Style>,
    quote_depth: usize,
    lists: Vec<ListState>,
    code: Option<CodeState>,
    table: Option<TableState>,
    image: Option<ImageState>,
    footnote: Option<FootnoteState>,
}

impl State {
    fn new() -> Self {
        Self {
            chapters: Vec::new(),
            blocks: Vec::new(),
            chapter_title: None,
            text: StyledTextBuilder::new(),
            styles: Vec::new(),
            quote_depth: 0,
            lists: Vec::new(),
            code: None,
            table: None,
            image: None,
            footnote: None,
        }
    }

    fn handle(&mut self, event: Event<'_>, base: Option<&Path>) {
        match event {
            Event::Start(tag) => self.start(tag),
            Event::End(tag) => self.end(tag, base),
            Event::Text(text) => {
                if let Some(image) = &mut self.image {
                    image.alt.push_str(&text);
                    return;
                }
                if let Some(code) = &mut self.code {
                    code.text.push_str(&text);
                    return;
                }
                self.push_inline(&text, None);
            }
            Event::Code(text) => {
                if let Some(image) = &mut self.image {
                    image.alt.push_str(&text);
                    return;
                }
                self.push_inline(&text, Some(Style::Code));
            }
            Event::SoftBreak | Event::HardBreak => {
                if self.code.is_none() && self.image.is_none() {
                    self.text.push_raw(" ");
                }
            }
            Event::Rule => {
                self.flush_text();
                self.push_block(Block::Divider);
            }
            Event::FootnoteReference(label) => {
                self.push_inline(&format!("[{label}]"), Some(Style::Code));
            }
            _ => {}
        }
    }

    fn start(&mut self, tag: Tag<'_>) {
        match tag {
            Tag::Paragraph => {}
            Tag::Heading { .. } => self.flush_text(),
            Tag::BlockQuote(..) => {
                self.flush_text();
                self.quote_depth += 1;
            }
            Tag::CodeBlock(kind) => {
                self.flush_text();
                let language = match kind {
                    CodeBlockKind::Fenced(info) => info
                        .split_whitespace()
                        .next()
                        .map(|value| value.to_string())
                        .filter(|value| !value.is_empty()),
                    CodeBlockKind::Indented => None,
                };
                self.code = Some(CodeState {
                    language,
                    text: String::new(),
                });
            }
            Tag::List(ordered) => {
                self.flush_text();
                self.lists.push(ListState {
                    ordered: ordered.is_some(),
                    items: Vec::new(),
                    item: StyledTextBuilder::new(),
                });
            }
            Tag::Item => {}
            Tag::Emphasis => self.styles.push(Style::Italic),
            Tag::Strong => self.styles.push(Style::Bold),
            Tag::Link { dest_url, .. } => self.styles.push(Style::Link {
                href: dest_url.to_string(),
            }),
            Tag::Image { dest_url, .. } => {
                self.flush_text();
                self.image = Some(ImageState {
                    src: dest_url.to_string(),
                    alt: String::new(),
                });
            }
            Tag::Table(_) => {
                self.flush_text();
                self.table = Some(TableState::default());
            }
            Tag::TableHead => {
                if let Some(table) = &mut self.table {
                    table.in_header = true;
                }
            }
            Tag::TableRow => {
                if let Some(table) = &mut self.table {
                    table.row.clear();
                }
            }
            Tag::TableCell => {}
            Tag::FootnoteDefinition(label) => {
                self.flush_text();
                self.footnote = Some(FootnoteState {
                    label: label.to_string(),
                    content: StyledTextBuilder::new(),
                });
            }
            _ => {}
        }
    }

    fn end(&mut self, tag: TagEnd, base: Option<&Path>) {
        match tag {
            TagEnd::Paragraph => self.flush_text(),
            TagEnd::Heading(level) => {
                let content = std::mem::take(&mut self.text).finish();
                if content.is_empty() {
                    return;
                }
                self.flush_chapter();
                self.chapter_title = Some(content.text.clone());
                self.blocks.push(Block::Heading {
                    level: heading_level(level),
                    content,
                });
            }
            TagEnd::BlockQuote(..) => {
                self.flush_text();
                self.quote_depth = self.quote_depth.saturating_sub(1);
            }
            TagEnd::CodeBlock => {
                if let Some(code) = self.code.take() {
                    self.blocks.push(Block::Code {
                        language: code.language,
                        text: code.text.trim_end().to_string(),
                    });
                }
            }
            TagEnd::Item => {
                self.flush_text();
                if let Some(list) = self.lists.last_mut() {
                    if !list.item.is_empty() {
                        let content = std::mem::take(&mut list.item).finish();
                        if !content.is_empty() {
                            list.items.push(content);
                        }
                    }
                }
            }
            TagEnd::List(_) => {
                self.flush_text();
                if let Some(list) = self.lists.pop() {
                    if !list.items.is_empty() {
                        let block = Block::List {
                            ordered: list.ordered,
                            items: list.items,
                        };
                        self.push_block(block);
                    }
                }
            }
            TagEnd::Emphasis | TagEnd::Strong | TagEnd::Link => {
                self.styles.pop();
            }
            TagEnd::Image => {
                if let Some(image) = self.image.take() {
                    let alt = Some(image.alt).filter(|alt| !alt.trim().is_empty());
                    let asset = embed_image_from_href(base, &image.src, alt);
                    self.push_block(Block::Image(asset));
                }
            }
            TagEnd::Table => {
                if let Some(table) = self.table.take() {
                    if !table.header.is_empty() || !table.rows.is_empty() {
                        let block = Block::Table {
                            header: table.header,
                            rows: table.rows,
                        };
                        self.push_block(block);
                    }
                }
            }
            TagEnd::TableHead => {
                if let Some(table) = &mut self.table {
                    table.in_header = false;
                }
            }
            TagEnd::TableRow => {
                if let Some(table) = &mut self.table {
                    let row = std::mem::take(&mut table.row);
                    if table.in_header {
                        table.header = row;
                    } else {
                        table.rows.push(row);
                    }
                }
            }
            TagEnd::TableCell => {
                if let Some(table) = &mut self.table {
                    let content = std::mem::take(&mut self.text).finish();
                    table.row.push(content);
                }
            }
            TagEnd::FootnoteDefinition => {
                self.flush_text();
                if let Some(footnote) = self.footnote.take() {
                    let content = footnote.content.finish();
                    self.push_block(Block::Footnote {
                        label: footnote.label,
                        content,
                    });
                }
            }
            _ => {}
        }
    }

    fn push_inline(&mut self, value: &str, extra: Option<Style>) {
        if value.is_empty() {
            return;
        }
        let start = self.text.len();
        self.text.push_raw(value);
        let end = self.text.len();
        for style in &self.styles {
            self.text.add_span(start, end, style.clone());
        }
        if let Some(style) = extra {
            self.text.add_span(start, end, style);
        }
    }

    fn flush_text(&mut self) {
        if self.code.is_some() || self.table.is_some() {
            return;
        }
        let content = std::mem::take(&mut self.text).finish();
        if content.is_empty() {
            return;
        }
        if let Some(footnote) = &mut self.footnote {
            footnote.content.append(content);
            return;
        }
        if let Some(list) = self.lists.last_mut() {
            list.item.append(content);
            return;
        }
        self.push_block(Block::Paragraph { content });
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

    fn finish(mut self) -> Document {
        self.flush_text();
        self.flush_chapter();

        let metadata = Metadata {
            title: self
                .chapters
                .first()
                .and_then(|chapter| chapter.title.clone()),
            ..Metadata::default()
        };
        let mut document = Document::new(metadata);
        document.chapters = self.chapters;
        document
    }
}

fn heading_level(level: HeadingLevel) -> u8 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}
