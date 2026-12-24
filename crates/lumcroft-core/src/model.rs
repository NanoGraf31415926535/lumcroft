//! One document model for every format that Lumcroft reads.

use serde::{Deserialize, Serialize};

/// Version of the document model. Increase it when a change needs a migration.
///
/// Version 2 adds `Metadata::fetched_at`. The field is optional, so documents
/// written with version 1 still load.
pub const SCHEMA_VERSION: u32 = 2;

/// Images above this size are kept as a source path only.
pub const MAX_EMBEDDED_IMAGE_BYTES: usize = 4 * 1024 * 1024;

/// Largest image side that Lumcroft embeds, in pixels.
pub const MAX_IMAGE_SIDE: u32 = 12_000;

/// Largest image that Lumcroft embeds, in pixels in total.
pub const MAX_IMAGE_PIXELS: u64 = 40_000_000;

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
    /// How the text was read, when a reader service did it. The reader shows
    /// this line, so a user knows the page did not come from the site itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_via: Option<String>,
    /// The name of the site that holds a web page, such as "BBC".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
    /// The date the page says it was published, as the page gives it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub published: Option<String>,
    /// Number of pages in the source PDF, when the source has pages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_count: Option<u32>,
    /// True when a PDF has no text layer and must be read as original pages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pdf_scanned: Option<bool>,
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
    /// Build an image asset and embed the bytes when they fit the caps.
    ///
    /// A picture whose header says more than 12 000 pixels a side, or more than
    /// 40 megapixels in total, is not embedded. A raster picture whose header
    /// cannot be read is not embedded either, because its size is unknown.
    pub fn from_bytes(
        bytes: &[u8],
        src: impl Into<String>,
        alt: Option<String>,
        media_type: Option<String>,
    ) -> Self {
        use base64::Engine as _;

        let src = src.into();
        if bytes.len() > MAX_EMBEDDED_IMAGE_BYTES {
            return Self::held_back(
                src,
                alt,
                media_type,
                format!(
                    "image is larger than {} MB, only the source path is kept",
                    MAX_EMBEDDED_IMAGE_BYTES / (1024 * 1024)
                ),
            );
        }
        match image_size(bytes) {
            Some((width, height)) => {
                if width > MAX_IMAGE_SIDE
                    || height > MAX_IMAGE_SIDE
                    || u64::from(width) * u64::from(height) > MAX_IMAGE_PIXELS
                {
                    return Self::held_back(
                        src,
                        alt,
                        media_type,
                        format!(
                            "image is {width} by {height} pixels, larger than the {MAX_IMAGE_SIDE} pixel limit"
                        ),
                    );
                }
            }
            None => {
                if media_type.as_deref().is_some_and(is_raster_type) {
                    return Self::held_back(
                        src,
                        alt,
                        media_type,
                        "image size could not be read, so the picture is not shown".to_string(),
                    );
                }
            }
        }
        Self {
            src,
            alt,
            media_type,
            data_base64: Some(base64::engine::general_purpose::STANDARD.encode(bytes)),
            note: None,
        }
    }

    /// The asset for a picture that is not embedded, with the words for the reader.
    fn held_back(
        src: String,
        alt: Option<String>,
        media_type: Option<String>,
        note: String,
    ) -> Self {
        Self {
            src,
            alt,
            media_type,
            data_base64: None,
            note: Some(note),
        }
    }
}

fn is_raster_type(media_type: &str) -> bool {
    matches!(
        media_type,
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp"
    )
}

/// Read the pixel size from an image header. No pixels are decoded.
pub fn image_size(bytes: &[u8]) -> Option<(u32, u32)> {
    png_size(bytes)
        .or_else(|| gif_size(bytes))
        .or_else(|| jpeg_size(bytes))
        .or_else(|| webp_size(bytes))
        .or_else(|| bmp_size(bytes))
}

fn be32(bytes: &[u8]) -> Option<u32> {
    let slice: [u8; 4] = bytes.get(..4)?.try_into().ok()?;
    Some(u32::from_be_bytes(slice))
}

fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if !bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) || bytes.len() < 24 {
        return None;
    }
    if &bytes[12..16] != b"IHDR" {
        return None;
    }
    Some((be32(&bytes[16..])?, be32(&bytes[20..])?))
}

fn gif_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if !(bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) || bytes.len() < 10 {
        return None;
    }
    let width = u16::from_le_bytes([bytes[6], bytes[7]]);
    let height = u16::from_le_bytes([bytes[8], bytes[9]]);
    Some((u32::from(width), u32::from(height)))
}

fn jpeg_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if !bytes.starts_with(&[0xFF, 0xD8]) {
        return None;
    }
    let mut index = 2usize;
    while index + 9 < bytes.len() {
        if bytes[index] != 0xFF {
            index += 1;
            continue;
        }
        let marker = bytes[index + 1];
        if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            index += 2;
            continue;
        }
        let length = usize::from(u16::from_be_bytes([bytes[index + 2], bytes[index + 3]]));
        let is_sof = (0xC0..=0xCF).contains(&marker) && !matches!(marker, 0xC4 | 0xC8 | 0xCC);
        if is_sof {
            let height = u16::from_be_bytes([bytes[index + 5], bytes[index + 6]]);
            let width = u16::from_be_bytes([bytes[index + 7], bytes[index + 8]]);
            return Some((u32::from(width), u32::from(height)));
        }
        if length < 2 {
            return None;
        }
        index += 2 + length;
    }
    None
}

fn webp_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 30 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return None;
    }
    let chunk = &bytes[12..16];
    let data = &bytes[20..];
    match chunk {
        b"VP8X" => {
            let width = 1 + u32::from_le_bytes([data[4], data[5], data[6], 0]);
            let height = 1 + u32::from_le_bytes([data[7], data[8], data[9], 0]);
            Some((width, height))
        }
        b"VP8 " => {
            if data.len() < 10 || data[3..6] != [0x9D, 0x01, 0x2A] {
                return None;
            }
            let width = u16::from_le_bytes([data[6], data[7]]) & 0x3FFF;
            let height = u16::from_le_bytes([data[8], data[9]]) & 0x3FFF;
            Some((u32::from(width), u32::from(height)))
        }
        b"VP8L" => {
            if data.len() < 5 || data[0] != 0x2F {
                return None;
            }
            let bits = u32::from_le_bytes([data[1], data[2], data[3], data[4]]);
            let width = (bits & 0x3FFF) + 1;
            let height = ((bits >> 14) & 0x3FFF) + 1;
            Some((width, height))
        }
        _ => None,
    }
}

fn bmp_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if !bytes.starts_with(b"BM") || bytes.len() < 26 {
        return None;
    }
    let width = i32::from_le_bytes(bytes[18..22].try_into().ok()?);
    let height = i32::from_le_bytes(bytes[22..26].try_into().ok()?);
    Some((width.unsigned_abs(), height.unsigned_abs()))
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

#[cfg(test)]
mod tests {
    use super::*;

    fn png_with_size(width: u32, height: u32) -> Vec<u8> {
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        png.extend_from_slice(&[0, 0, 0, 13]);
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&width.to_be_bytes());
        png.extend_from_slice(&height.to_be_bytes());
        png.extend_from_slice(&[8, 2, 0, 0, 0]);
        png
    }

    #[test]
    fn reads_png_size() {
        assert_eq!(image_size(&png_with_size(16, 8)), Some((16, 8)));
    }

    #[test]
    fn reads_gif_size() {
        let mut gif = b"GIF89a".to_vec();
        gif.extend_from_slice(&[0x20, 0x00, 0x10, 0x00, 0, 0]);
        assert_eq!(image_size(&gif), Some((32, 16)));
    }

    #[test]
    fn a_huge_picture_is_not_embedded() {
        let asset = ImageAsset::from_bytes(
            &png_with_size(30_000, 30_000),
            "big.png",
            None,
            Some("image/png".to_string()),
        );
        assert!(asset.data_base64.is_none());
        assert!(asset.note.unwrap().contains("pixels"));
    }

    #[test]
    fn a_broken_raster_header_is_not_embedded() {
        let asset = ImageAsset::from_bytes(
            &[0x89, b'P', b'N', b'G'],
            "broken.png",
            None,
            Some("image/png".to_string()),
        );
        assert!(asset.data_base64.is_none());
        assert!(asset.note.unwrap().contains("could not be read"));
    }

    #[test]
    fn a_small_picture_is_embedded() {
        let asset =
            ImageAsset::from_bytes(&[1, 2, 3], "a.svg", None, Some("image/svg+xml".to_string()));
        assert!(asset.data_base64.is_some());
    }
}
