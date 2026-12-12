//! One document model for every format that Pagefold reads.

use serde::{Deserialize, Serialize};

/// Version of the document model. Increase it when a change needs a migration.
///
/// Version 2 adds `Metadata::fetched_at`. The field is optional, so documents
/// written with version 1 still load.
pub const SCHEMA_VERSION: u32 = 2;

/// Images above this size are kept as a source path only.
pub const MAX_EMBEDDED_IMAGE_BYTES: usize = 4 * 1024 * 1024;

/// A parsed book, article or image.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Document {
    pub schema_version: u32,
    pub metadata: Metadata,
    pub chapters: Vec<Chapter>,
}

impl Document {
    /// Create an empty document with the current schema version.
    pub fn new(metadata: Metadata) -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            metadata,
            chapters: Vec::new(),
        }
    }

    /// Render the whole document as plain text with one blank line between blocks.
    pub fn plain_text(&self) -> String {
        let mut parts: Vec<String> = Vec::new();
        for chapter in &self.chapters {
            let mut lines: Vec<String> = Vec::new();
            if let Some(title) = &chapter.title {
                let already_shown = chapter
                    .blocks
                    .iter()
                    .any(|block| matches!(block, Block::Heading { content, .. } if &content.text == title));
                if !already_shown {
                    lines.push(title.clone());
                }
            }
            for block in &chapter.blocks {
                let text = block.plain_text();
                if !text.trim().is_empty() {
                    lines.push(text);
                }
            }
            if !lines.is_empty() {
                parts.push(lines.join("\n\n"));
            }
        }
        parts.join("\n\n")
    }
}

/// Book level information.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Metadata {
    pub title: Option<String>,
    pub author: Option<String>,
    pub language: Option<String>,
    pub source: Option<Source>,
    pub cover: Option<ImageAsset>,
    /// Unix time in seconds when the page was downloaded. Only web books set it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fetched_at: Option<u64>,
}

/// Where the document came from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Source {
    Path { path: String },
    Url { url: String },
}

/// A part of the book, for example a chapter or a PDF page.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Chapter {
    pub title: Option<String>,
    pub blocks: Vec<Block>,
}

/// One block of content.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Block {
    Heading {
        level: u8,
        content: StyledText,
    },
    Paragraph {
        content: StyledText,
    },
    List {
        ordered: bool,
        items: Vec<StyledText>,
    },
    Quote {
        content: StyledText,
    },
    Code {
        language: Option<String>,
        text: String,
    },
    Image(ImageAsset),
    Table {
        header: Vec<StyledText>,
        rows: Vec<Vec<StyledText>>,
    },
    Footnote {
        label: String,
        content: StyledText,
    },
    Divider,
}

impl Block {
    /// Plain text of this block, without styling.
    pub fn plain_text(&self) -> String {
        match self {
            Block::Heading { content, .. }
            | Block::Paragraph { content }
            | Block::Quote { content } => content.text.clone(),
            Block::List { ordered, items } => items
                .iter()
                .enumerate()
                .map(|(index, item)| {
                    if *ordered {
                        format!("{}. {}", index + 1, item.text)
                    } else {
                        format!("- {}", item.text)
                    }
                })
                .collect::<Vec<_>>()
                .join("\n"),
            Block::Code { text, .. } => text.trim_end().to_string(),
            Block::Image(image) => {
                let label = match image.alt.as_deref() {
                    Some(alt) if !alt.is_empty() => alt,
                    _ => image.src.as_str(),
                };
                format!("[image: {label}]")
            }
            Block::Table { header, rows } => {
                let mut lines: Vec<String> = Vec::new();
                if !header.is_empty() {
                    lines.push(join_cells(header));
                }
                for row in rows {
                    lines.push(join_cells(row));
                }
                lines.join("\n")
            }
            Block::Footnote { label, content } => format!("[{label}] {}", content.text),
            Block::Divider => "---".to_string(),
        }
    }
}

fn join_cells(cells: &[StyledText]) -> String {
    cells
        .iter()
        .map(|cell| cell.text.as_str())
        .collect::<Vec<_>>()
        .join(" | ")
}

/// An image, either embedded as base64 or kept as a source path.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImageAsset {
    pub src: String,
    pub alt: Option<String>,
    pub media_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl ImageAsset {
    /// Build an image asset and embed the bytes when they fit the size cap.
    pub fn from_bytes(
        bytes: &[u8],
        src: impl Into<String>,
        alt: Option<String>,
        media_type: Option<String>,
    ) -> Self {
        use base64::Engine as _;

        let src = src.into();
        if bytes.len() <= MAX_EMBEDDED_IMAGE_BYTES {
            Self {
                src,
                alt,
                media_type,
                data_base64: Some(base64::engine::general_purpose::STANDARD.encode(bytes)),
                note: None,
            }
        } else {
            Self {
                src,
                alt,
                media_type,
                data_base64: None,
                note: Some(format!(
                    "image is larger than {} MB, only the source path is kept",
                    MAX_EMBEDDED_IMAGE_BYTES / (1024 * 1024)
                )),
            }
        }
    }
}

/// Text with optional inline styling.
///
/// `text` is always the full plain text. Each span points into `text` with byte
/// offsets. Spans never overlap the same style, but bold and italic can overlap
/// each other.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct StyledText {
    pub text: String,
    pub spans: Vec<Span>,
}

impl StyledText {
    pub fn new(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            spans: Vec::new(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.text.trim().is_empty()
    }

    pub fn len(&self) -> usize {
        self.text.len()
    }
}

/// One inline style over a byte range of a [`StyledText`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Span {
    pub start: usize,
    pub end: usize,
    pub style: Style,
}

/// Inline styling.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Style {
    Bold,
    Italic,
    Code,
    Link { href: String },
}

/// Builder that keeps span offsets correct while text is appended.
#[derive(Debug, Default)]
pub struct StyledTextBuilder {
    text: String,
    spans: Vec<Span>,
}

impl StyledTextBuilder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.text.len()
    }

    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }

    /// Append text with no styling and no whitespace changes.
    pub fn push_raw(&mut self, value: &str) {
        self.text.push_str(value);
    }

    /// Append text that keeps its whitespace, with the given styles.
    pub fn push_raw_styled(&mut self, value: &str, styles: &[Style]) {
        if value.is_empty() {
            return;
        }
        let start = self.text.len();
        self.text.push_str(value);
        let end = self.text.len();
        for style in styles {
            self.spans.push(Span {
                start,
                end,
                style: style.clone(),
            });
        }
    }

    /// Append text with runs of whitespace collapsed to one space.
    pub fn push_collapsed(&mut self, value: &str, styles: &[Style]) {
        let mut piece = String::new();
        let mut pending_space = value.starts_with(char::is_whitespace);
        for character in value.chars() {
            if character.is_whitespace() {
                pending_space = true;
                continue;
            }
            if pending_space {
                let at_start = piece.is_empty() && self.text.is_empty();
                let already_spaced = piece.is_empty() && self.text.ends_with(' ');
                if !at_start && !already_spaced {
                    piece.push(' ');
                }
                pending_space = false;
            }
            piece.push(character);
        }
        self.push_raw_styled(&piece, styles);
    }

    /// Append finished text and keep its span offsets correct.
    pub fn append(&mut self, other: StyledText) {
        if other.text.is_empty() {
            return;
        }
        if !self.text.is_empty() && !self.text.ends_with(' ') {
            self.text.push(' ');
        }
        let offset = self.text.len();
        self.text.push_str(&other.text);
        for span in other.spans {
            self.spans.push(Span {
                start: span.start + offset,
                end: span.end + offset,
                style: span.style,
            });
        }
    }

    /// Record a span over text that is already in the builder.
    pub fn add_span(&mut self, start: usize, end: usize, style: Style) {
        if start < end {
            self.spans.push(Span { start, end, style });
        }
    }

    /// Finish the text and trim whitespace at both ends, keeping spans correct.
    pub fn finish(mut self) -> StyledText {
        let start_trim = self.text.len() - self.text.trim_start().len();
        let end_trim = self.text.trim_end().len();
        if start_trim == 0 && end_trim == self.text.len() {
            return StyledText {
                text: self.text,
                spans: self.spans,
            };
        }
        self.text = self.text[start_trim..end_trim].to_string();
        self.spans = self
            .spans
            .into_iter()
            .filter_map(|span| {
                let start = span.start.max(start_trim);
                let end = span.end.min(end_trim);
                if start >= end {
                    return None;
                }
                Some(Span {
                    start: start - start_trim,
                    end: end - start_trim,
                    style: span.style,
                })
            })
            .collect();
        StyledText {
            text: self.text,
            spans: self.spans,
        }
    }
}
