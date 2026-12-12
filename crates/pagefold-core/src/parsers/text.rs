//! Plain text parser.

use std::path::Path;

use crate::error::Result;
use crate::model::{Block, Document, Metadata, StyledText};
use crate::split::{split_blocks, DEFAULT_CHAPTER_WORDS};

/// Parse a plain text file. Encoding is UTF-8 when valid, else windows-1252.
pub fn parse(bytes: &[u8], _path: Option<&Path>) -> Result<Document> {
    let text = decode(bytes);
    let blocks = paragraphs_from_text(&text);
    let mut document = Document::new(Metadata::default());
    document.chapters = split_blocks(blocks, DEFAULT_CHAPTER_WORDS);
    Ok(document)
}

/// Show bytes as they are, in a monospace block, with no parsing at all.
///
/// This is the way out for every text file Pagefold has no parser for: code,
/// configuration, SQL, LaTeX, notes, and logs.
pub fn parse_fallback(bytes: &[u8]) -> Result<Document> {
    let text = crate::detect::decode_text(bytes)
        .unwrap_or_else(|| String::from_utf8_lossy(bytes).into_owned());
    let cleaned = text
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .trim_end_matches(['\n', '\u{feff}'])
        .to_string();
    Ok(super::code_document(cleaned, None))
}

/// Decode bytes as UTF-8, falling back to windows-1252 for legacy files.
pub(crate) fn decode(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(text) => text.trim_start_matches('\u{feff}').to_string(),
        Err(_) => {
            let (text, _, _) = encoding_rs::WINDOWS_1252.decode(bytes);
            text.into_owned()
        }
    }
}

/// Turn text into paragraph blocks. Blank lines separate paragraphs.
pub(crate) fn paragraphs_from_text(text: &str) -> Vec<Block> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut blocks: Vec<Block> = Vec::new();
    for chunk in normalized.split("\n\n") {
        let lines: Vec<&str> = chunk
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .collect();
        if lines.is_empty() {
            continue;
        }
        let joined = lines.join(" ");
        if joined.trim().is_empty() {
            continue;
        }
        blocks.push(Block::Paragraph {
            content: StyledText::new(joined),
        });
    }
    blocks
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_paragraphs_apart() {
        let blocks = paragraphs_from_text("one\ntwo\n\nthree");
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].plain_text(), "one two");
    }

    #[test]
    fn decodes_windows_1252() {
        let text = decode(&[0x63, 0x61, 0x66, 0xE9]);
        assert_eq!(text, "caf\u{e9}");
    }
}
