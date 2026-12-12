//! RTF parser: plain text runs with bold, italic and headings by style.

use std::path::Path;

use crate::error::Result;
use crate::model::{
    Block, Chapter, Document, Metadata, Span, Style, StyledText, StyledTextBuilder,
};

/// Destinations whose text is not part of the document.
const IGNORED: &[&str] = &[
    "fonttbl",
    "colortbl",
    "stylesheet",
    "info",
    "title",
    "author",
    "company",
    "header",
    "headerl",
    "headerr",
    "headerf",
    "footer",
    "footerl",
    "footerr",
    "footerf",
    "footnote",
    "field",
    "fldinst",
    "fldrslt",
    "pict",
    "object",
    "objdata",
    "themedata",
    "datastore",
    "xmlnstbl",
    "generator",
    "listtable",
    "listoverridetable",
    "revtbl",
    "filetbl",
    "rsidtbl",
    "latentstyles",
    "shppict",
    "nonshppict",
    "bkmkstart",
    "bkmkend",
    "pn",
    "pntext",
    "listtext",
];

#[derive(Clone)]
struct State {
    bold: bool,
    italic: bool,
    heading: Option<u8>,
    ignore: bool,
    codepage: u16,
}

impl Default for State {
    fn default() -> Self {
        Self {
            bold: false,
            italic: false,
            heading: None,
            ignore: false,
            codepage: 1252,
        }
    }
}

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
    state: State,
    stack: Vec<State>,
    builder: StyledTextBuilder,
    pending_space: bool,
    skip_next: bool,
    blocks: Vec<Block>,
    chapters: Vec<Chapter>,
    title: Option<String>,
}

/// Parse an RTF file.
pub fn parse(bytes: &[u8], _path: Option<&Path>) -> Result<Document> {
    let mut reader = Reader {
        bytes,
        pos: 0,
        state: State::default(),
        stack: Vec::new(),
        builder: StyledTextBuilder::new(),
        pending_space: false,
        skip_next: false,
        blocks: Vec::new(),
        chapters: Vec::new(),
        title: None,
    };
    reader.run();
    reader.flush_paragraph();
    reader.flush_chapter();

    let mut document = Document::new(Metadata::default());
    document.chapters = reader.chapters;
    if document.chapters.is_empty() {
        document.chapters.push(Chapter {
            title: None,
            blocks: Vec::new(),
        });
    }
    Ok(document)
}

impl Reader<'_> {
    fn run(&mut self) {
        while let Some(byte) = self.bytes.get(self.pos).copied() {
            match byte {
                b'{' => {
                    self.pos += 1;
                    self.stack.push(self.state.clone());
                }
                b'}' => {
                    self.pos += 1;
                    self.pending_space = false;
                    if let Some(state) = self.stack.pop() {
                        self.state = state;
                    }
                }
                b'\\' => {
                    self.pos += 1;
                    self.control();
                }
                b'\r' | b'\n' => self.pos += 1,
                0x00..=0x08 | 0x0b | 0x0c | 0x0e..=0x1f => self.pos += 1,
                _ => {
                    let start = self.pos;
                    while let Some(byte) = self.bytes.get(self.pos).copied() {
                        if matches!(byte, b'{' | b'}' | b'\\' | b'\r' | b'\n') || byte < 0x20 {
                            break;
                        }
                        if byte >= 0x80 {
                            break;
                        }
                        self.pos += 1;
                    }
                    if self.pos == start {
                        self.pos += 1;
                        self.push_char(decode_byte(byte, self.state.codepage));
                    } else {
                        let ascii =
                            String::from_utf8_lossy(&self.bytes[start..self.pos]).into_owned();
                        for character in ascii.chars() {
                            self.push_char(character);
                        }
                    }
                }
            }
        }
    }

    fn control(&mut self) {
        let Some(byte) = self.bytes.get(self.pos).copied() else {
            return;
        };
        match byte {
            b'\'' => {
                self.pos += 1;
                let high = self.bytes.get(self.pos).copied().and_then(hex_value);
                let low = self.bytes.get(self.pos + 1).copied().and_then(hex_value);
                self.pos += 2;
                if let (Some(high), Some(low)) = (high, low) {
                    let value = high * 16 + low;
                    let character = decode_byte(value, self.state.codepage);
                    self.push_char(character);
                }
            }
            b'\\' | b'{' | b'}' => {
                self.pos += 1;
                self.push_char(byte as char);
            }
            b'~' => {
                self.pos += 1;
                self.push_char('\u{a0}');
            }
            b'-' | b'_' => self.pos += 1,
            b'*' => {
                self.pos += 1;
                // A star marks the next destination as one to skip.
                self.state.ignore = true;
            }
            _ if byte.is_ascii_alphabetic() => {
                let start = self.pos;
                while self
                    .bytes
                    .get(self.pos)
                    .is_some_and(|byte| byte.is_ascii_alphabetic())
                {
                    self.pos += 1;
                }
                let word =
                    String::from_utf8_lossy(&self.bytes[start..self.pos]).to_ascii_lowercase();
                let negative = self.bytes.get(self.pos) == Some(&b'-');
                if negative {
                    self.pos += 1;
                }
                let digits = self.pos;
                while self.bytes.get(self.pos).is_some_and(u8::is_ascii_digit) {
                    self.pos += 1;
                }
                let number = if self.pos > digits {
                    String::from_utf8_lossy(&self.bytes[digits..self.pos])
                        .parse::<i32>()
                        .ok()
                        .map(|value| if negative { -value } else { value })
                } else {
                    None
                };
                if self.bytes.get(self.pos) == Some(&b' ') {
                    self.pos += 1;
                }
                self.word(&word, number);
            }
            _ => self.pos += 1,
        }
    }

    fn word(&mut self, word: &str, number: Option<i32>) {
        if self.state.ignore {
            if word == "bin" {
                if let Some(count) = number {
                    self.pos += count.max(0) as usize;
                }
            }
            return;
        }
        match word {
            "par" => self.flush_paragraph(),
            "pard" => {
                self.flush_paragraph();
                self.state.heading = None;
            }
            "sect" | "page" | "row" => self.flush_paragraph(),
            "line" => self.push_char('\n'),
            "tab" | "cell" => self.push_char('\t'),
            "b" => self.state.bold = number.unwrap_or(1) != 0,
            "i" => self.state.italic = number.unwrap_or(1) != 0,
            "u" => {
                if let Some(value) = number {
                    let code = if value < 0 { value + 65536 } else { value };
                    if let Some(character) = u32::try_from(code).ok().and_then(char::from_u32) {
                        self.push_char(character);
                    }
                    // The next character is a fallback for readers without Unicode.
                    self.skip_next = true;
                }
            }
            "ansicpg" => {
                if let Some(value) = number {
                    if value > 0 {
                        self.state.codepage = value.min(u16::MAX as i32) as u16;
                    }
                }
            }
            "s" => {
                if let Some(value) = number {
                    if (1..=3).contains(&value) {
                        self.state.heading = Some(value as u8);
                    }
                }
            }
            "outlinelevel" => {
                if let Some(value) = number {
                    if (0..=2).contains(&value) {
                        self.state.heading = Some((value + 1) as u8);
                    }
                }
            }
            "bin" => {
                if let Some(count) = number {
                    self.pos += count.max(0) as usize;
                }
            }
            other if IGNORED.contains(&other) => self.state.ignore = true,
            _ => {}
        }
    }

    fn styles(&self) -> Vec<Style> {
        let mut styles: Vec<Style> = Vec::new();
        if self.state.bold {
            styles.push(Style::Bold);
        }
        if self.state.italic {
            styles.push(Style::Italic);
        }
        styles
    }

    fn push_char(&mut self, character: char) {
        if self.state.ignore {
            return;
        }
        if self.skip_next {
            self.skip_next = false;
            if !character.is_whitespace() {
                return;
            }
        }
        if character == '\t' || character == '\n' {
            self.builder
                .push_raw_styled(&character.to_string(), &self.styles());
            self.pending_space = false;
            return;
        }
        if character.is_whitespace() {
            self.pending_space = true;
            return;
        }
        if self.pending_space {
            if !self.builder.is_empty() {
                // A space between two runs has no style of its own.
                self.builder.push_raw_styled(" ", &[]);
            }
            self.pending_space = false;
        }
        let styles = self.styles();
        self.builder
            .push_raw_styled(&character.to_string(), &styles);
    }

    fn flush_paragraph(&mut self) {
        self.pending_space = false;
        let builder = std::mem::take(&mut self.builder);
        let mut content = builder.finish();
        if content.is_empty() {
            return;
        }
        merge_spans(&mut content);
        let heading = self.state.heading;
        if let Some(level) = heading {
            if level <= 3 {
                self.flush_chapter();
                self.title = Some(content.text.clone());
            }
            self.blocks.push(Block::Heading { level, content });
        } else {
            self.blocks.push(Block::Paragraph { content });
        }
    }

    fn flush_chapter(&mut self) {
        if self.blocks.is_empty() && self.title.is_none() {
            return;
        }
        self.chapters.push(Chapter {
            title: self.title.take(),
            blocks: std::mem::take(&mut self.blocks),
        });
    }
}

/// Join spans of the same style that run into each other, so `bold` is one span.
fn merge_spans(content: &mut StyledText) {
    content.spans.sort_by_key(|span| (span.start, span.end));
    let mut merged: Vec<Span> = Vec::new();
    for span in content.spans.drain(..) {
        if let Some(last) = merged.last_mut() {
            if last.end == span.start && last.style == span.style {
                last.end = span.end;
                continue;
            }
        }
        merged.push(span);
    }
    content.spans = merged;
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Decode one 8 bit character with the code page the document asks for.
fn decode_byte(byte: u8, codepage: u16) -> char {
    let encoding = match codepage {
        1250 => encoding_rs::WINDOWS_1250,
        1251 => encoding_rs::WINDOWS_1251,
        1253 => encoding_rs::WINDOWS_1253,
        1254 => encoding_rs::WINDOWS_1254,
        1255 => encoding_rs::WINDOWS_1255,
        1256 => encoding_rs::WINDOWS_1256,
        1257 => encoding_rs::WINDOWS_1257,
        1258 => encoding_rs::WINDOWS_1258,
        _ => encoding_rs::WINDOWS_1252,
    };
    let single = [byte];
    let (text, _, _) = encoding.decode(&single);
    text.chars().next().unwrap_or('\u{fffd}')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> &'static str {
        include_str!("../../tests/fixtures/sample.rtf")
    }

    fn parse_fixture() -> Document {
        parse(fixture().as_bytes(), None).unwrap()
    }

    #[test]
    fn headings_start_chapters() {
        let document = parse_fixture();
        assert_eq!(
            document
                .chapters
                .iter()
                .filter_map(|chapter| chapter.title.clone())
                .collect::<Vec<_>>(),
            vec!["Heading one", "Heading two"]
        );
    }

    #[test]
    fn keeps_bold_and_italic() {
        let document = parse_fixture();
        let paragraph = document.chapters[0]
            .blocks
            .iter()
            .find_map(|block| match block {
                Block::Paragraph { content } => Some(content),
                _ => None,
            })
            .unwrap();
        assert!(paragraph.text.contains("bold"));
        assert!(paragraph
            .spans
            .iter()
            .any(|span| matches!(span.style, Style::Bold)));
        assert!(paragraph
            .spans
            .iter()
            .any(|span| matches!(span.style, Style::Italic)));
        // The bold run must cover the word itself and nothing before it.
        let bold = paragraph
            .spans
            .iter()
            .find(|span| matches!(span.style, Style::Bold))
            .unwrap();
        assert_eq!(&paragraph.text[bold.start..bold.end], "bold");
    }

    #[test]
    fn decodes_hex_and_unicode_escapes() {
        let document = parse_fixture();
        let text = document.plain_text();
        assert!(text.contains("caf\u{e9}"), "text was: {text}");
        assert!(text.contains("\u{2014}"), "text was: {text}");
        assert!(!text.contains('?'), "fallback character was kept: {text}");
    }

    #[test]
    fn skips_groups_meant_for_the_writer() {
        let document = parse_fixture();
        let text = document.plain_text();
        assert!(!text.contains("Times New Roman"));
        assert!(!text.contains("Riched20"));
    }

    #[test]
    fn tolerates_broken_braces() {
        let document = parse(b"{\\rtf1 \\b open group", None).unwrap();
        assert!(document.plain_text().contains("open group"));
    }

    #[test]
    fn uses_the_code_page_for_hex_escapes() {
        let document = parse(b"{\\rtf1\\ansicpg1251 \\'e0\\'e1}", None).unwrap();
        assert!(document.plain_text().contains("\u{430}\u{431}"));
    }

    #[test]
    fn empty_group_is_not_a_paragraph() {
        let document = parse(b"{\\rtf1{}\\par}", None).unwrap();
        let blocks: usize = document
            .chapters
            .iter()
            .map(|chapter| chapter.blocks.len())
            .sum();
        assert_eq!(blocks, 0);
    }
}
