//! Subtitles and lyrics: SRT, WebVTT and LRC, shown as timed text.
//!
//! Every cue becomes one paragraph. The time stamp stays in the text as a small
//! label, written in square brackets and marked with [`Style::Code`] so the
//! reader can show it in a smaller, fixed width face.

use std::path::Path;

use crate::detect::decode_text;
use crate::error::{Error, Result};
use crate::model::{Block, Chapter, Document, Metadata, Span, Style, StyledText};

/// Cues above this count are dropped, so a broken file cannot fill memory.
const MAX_CUES: usize = 20_000;

/// Text above this size is cut before parsing.
const MAX_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Srt,
    Vtt,
    Lrc,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Srt => "SRT",
            Kind::Vtt => "VTT",
            Kind::Lrc => "LRC",
        }
    }
}

/// Parse a subtitle or lyric file into the document model.
pub fn parse(bytes: &[u8], path_hint: Option<&Path>) -> Result<Document> {
    if bytes.is_empty() {
        return Err(Error::InvalidDocument {
            message: "the subtitle file is empty".to_string(),
        });
    }
    let text = cut(decode(bytes));
    let kind = kind_of(path_hint, &text);
    let (blocks, metadata) = match kind {
        Kind::Lrc => lrc(&text),
        Kind::Srt | Kind::Vtt => timed(&text),
    };
    if blocks.is_empty() {
        return Err(Error::Parse {
            format: kind.name().to_string(),
            message: "no time stamp and no text were found".to_string(),
        });
    }
    let mut document = Document::new(metadata);
    document.chapters.push(Chapter {
        title: None,
        blocks,
    });
    Ok(document)
}

fn decode(bytes: &[u8]) -> String {
    decode_text(bytes).unwrap_or_else(|| String::from_utf8_lossy(bytes).into_owned())
}

/// Cut text at a size limit without splitting a character.
fn cut(mut text: String) -> String {
    if text.len() <= MAX_BYTES {
        return text;
    }
    let mut end = MAX_BYTES;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    text
}

fn kind_of(path_hint: Option<&Path>, text: &str) -> Kind {
    if let Some(extension) = path_hint
        .and_then(|path| path.extension())
        .and_then(|extension| extension.to_str())
    {
        match extension.to_ascii_lowercase().as_str() {
            "vtt" => return Kind::Vtt,
            "lrc" => return Kind::Lrc,
            "srt" => return Kind::Srt,
            _ => {}
        }
    }
    let trimmed = text.trim_start_matches('\u{feff}').trim_start();
    if trimmed.starts_with("WEBVTT") {
        return Kind::Vtt;
    }
    for line in text.lines().take(50) {
        if take_lrc_stamp(line.trim_start_matches('\u{feff}')).is_some() {
            return Kind::Lrc;
        }
    }
    Kind::Srt
}

/// Build one paragraph for a cue: the time label, then the text.
fn cue(stamp: &str, body: &str) -> Option<Block> {
    let body = body.trim();
    if body.is_empty() {
        return None;
    }
    let label = format!("[{}]", stamp.trim());
    let joined = body
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if joined.is_empty() {
        return None;
    }
    let mut text = label.clone();
    text.push(' ');
    text.push_str(&joined);
    let mut styled = StyledText::new(text);
    styled.spans.push(Span {
        start: 0,
        end: label.len(),
        style: Style::Code,
    });
    Some(Block::Paragraph { content: styled })
}

/// SRT and WebVTT: blocks of lines, one time line with an arrow, then the text.
fn timed(text: &str) -> (Vec<Block>, Metadata) {
    let mut blocks: Vec<Block> = Vec::new();
    let mut lines: Vec<&str> = Vec::new();

    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        if line.trim().is_empty() {
            flush(&mut lines, &mut blocks);
        } else {
            lines.push(line);
        }
        if blocks.len() >= MAX_CUES {
            break;
        }
    }
    flush(&mut lines, &mut blocks);
    blocks.truncate(MAX_CUES);
    (blocks, Metadata::default())
}

/// Turn one block of subtitle lines into a cue, when it has a time line.
fn flush(lines: &mut Vec<&str>, blocks: &mut Vec<Block>) {
    if lines.is_empty() {
        return;
    }
    let first = lines.first().map(|line| line.trim()).unwrap_or("");
    let is_note = first.starts_with("NOTE")
        || first.starts_with("STYLE")
        || first.starts_with("REGION")
        || first.starts_with("WEBVTT");
    if !is_note {
        if let Some(index) = lines.iter().position(|line| line.contains("-->")) {
            let time = lines.get(index).copied().unwrap_or("");
            if let Some((stamp, _)) = time.split_once("-->") {
                let body = lines
                    .iter()
                    .skip(index + 1)
                    .copied()
                    .collect::<Vec<_>>()
                    .join("\n");
                if let Some(block) = cue(stamp, &body) {
                    blocks.push(block);
                }
            }
        }
    }
    lines.clear();
}

/// Read one `[mm:ss.xx]` stamp from the front of a line.
fn take_lrc_stamp(input: &str) -> Option<(&str, &str)> {
    let inner = input.strip_prefix('[')?;
    let close = inner.find(']')?;
    let inside = inner.get(..close)?;
    if !is_lrc_time(inside) {
        return None;
    }
    let end = 1 + close + 1;
    Some((input.get(..end)?, input.get(end..)?))
}

fn is_lrc_time(inside: &str) -> bool {
    let Some((minutes, rest)) = inside.split_once(':') else {
        return false;
    };
    if minutes.is_empty() || !minutes.bytes().all(|byte| byte.is_ascii_digit()) {
        return false;
    }
    if rest.len() < 2 {
        return false;
    }
    let (seconds, tail) = rest.split_at(2);
    if !seconds.bytes().all(|byte| byte.is_ascii_digit()) {
        return false;
    }
    if tail.is_empty() {
        return true;
    }
    let Some(fraction) = tail.strip_prefix(['.', ':']) else {
        return false;
    };
    !fraction.is_empty() && fraction.bytes().all(|byte| byte.is_ascii_digit())
}

/// LRC: `[mm:ss.xx] text`, with `[ti:]`, `[ar:]` and `[al:]` header lines.
fn lrc(text: &str) -> (Vec<Block>, Metadata) {
    let mut metadata = Metadata::default();
    let mut blocks: Vec<Block> = Vec::new();

    for line in text.lines() {
        let mut rest = line.trim_start_matches('\u{feff}').trim_start();
        if rest.is_empty() {
            continue;
        }
        let mut stamps: Vec<String> = Vec::new();
        while let Some((stamp, tail)) = take_lrc_stamp(rest) {
            stamps.push(stamp.to_string());
            rest = tail.trim_start();
        }
        if stamps.is_empty() {
            if let Some(tag) = read_tag(line) {
                match tag.0 {
                    "ti" => metadata.title = Some(tag.1),
                    "ar" => metadata.author = Some(tag.1),
                    _ => {}
                }
            }
            continue;
        }
        for stamp in stamps {
            let label = stamp.trim_matches(['[', ']']);
            if let Some(block) = cue(label, rest) {
                blocks.push(block);
            }
            if blocks.len() >= MAX_CUES {
                break;
            }
        }
        if blocks.len() >= MAX_CUES {
            break;
        }
    }
    (blocks, metadata)
}

/// Read an `[ti:...]` style tag. Returns the tag name and its value.
fn read_tag(line: &str) -> Option<(&str, String)> {
    let inner = line.trim().strip_prefix('[')?.strip_suffix(']')?;
    let (name, value) = inner.split_once(':')?;
    let value = value.trim();
    if value.is_empty() {
        return None;
    }
    match name {
        "ti" | "ar" | "al" | "by" => Some((name, value.to_string())),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SRT: &str = include_str!("../../tests/fixtures/sample.srt");
    const VTT: &str = include_str!("../../tests/fixtures/sample.vtt");
    const LRC: &str = include_str!("../../tests/fixtures/sample.lrc");

    fn paragraphs(document: &Document) -> Vec<&StyledText> {
        document
            .chapters
            .iter()
            .flat_map(|chapter| chapter.blocks.iter())
            .filter_map(|block| match block {
                Block::Paragraph { content } => Some(content),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn srt_keeps_the_time_stamp_as_a_label() {
        let document = parse(SRT.as_bytes(), Some(Path::new("sample.srt"))).unwrap();
        assert_eq!(document.chapters.len(), 1);
        let cues = paragraphs(&document);
        assert_eq!(cues.len(), 3);
        assert_eq!(cues[0].text, "[00:00:01,000] The first line");
        let label = &cues[0].spans[0];
        assert_eq!(label.start, 0);
        assert_eq!(&cues[0].text[label.start..label.end], "[00:00:01,000]");
        assert_eq!(label.style, Style::Code);
        assert!(cues[2].text.ends_with("Two lines in one cue"));
    }

    #[test]
    fn vtt_skips_notes_and_keeps_the_cue_text() {
        let document = parse(VTT.as_bytes(), Some(Path::new("sample.vtt"))).unwrap();
        let cues = paragraphs(&document);
        assert_eq!(cues.len(), 2, "cues were: {cues:?}");
        assert_eq!(cues[0].text, "[00:00:01.000] Hello from WebVTT");
        assert!(!document.plain_text().contains("this is a note"));
    }

    #[test]
    fn vtt_is_found_without_a_path() {
        let document = parse(VTT.as_bytes(), None).unwrap();
        assert_eq!(paragraphs(&document).len(), 2);
    }

    #[test]
    fn lrc_reads_metadata_and_several_stamps() {
        let document = parse(LRC.as_bytes(), Some(Path::new("sample.lrc"))).unwrap();
        assert_eq!(document.metadata.title.as_deref(), Some("Sample song"));
        assert_eq!(document.metadata.author.as_deref(), Some("Ada Example"));
        let cues = paragraphs(&document);
        assert_eq!(cues.len(), 4, "cues were: {cues:?}");
        assert_eq!(cues[0].text, "[00:01.50] First line");
        assert_eq!(cues[1].text, "[00:02.00] Second line");
        assert_eq!(cues[1].spans[0].style, Style::Code);
    }

    #[test]
    fn a_file_without_time_stamps_is_an_error() {
        let error = parse(b"just words\n", Some(Path::new("empty.srt"))).unwrap_err();
        assert!(matches!(error, Error::Parse { .. }));
    }

    #[test]
    fn broken_time_lines_are_skipped() {
        let text = "1\nnot a time\nhello\n\n2\n00:00:05,000 --> 00:00:06,000\nkept";
        let document = parse(text.as_bytes(), Some(Path::new("broken.srt"))).unwrap();
        let cues = paragraphs(&document);
        assert_eq!(cues.len(), 1);
        assert!(cues[0].text.ends_with("kept"));
    }

    #[test]
    fn an_empty_file_is_rejected() {
        assert!(parse(b"", Some(Path::new("empty.vtt"))).is_err());
    }
}
