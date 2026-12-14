//! JSON and YAML: shown as indented text, not as one long line.
//!
//! A JSON value is parsed and written back with two space indentation. YAML is
//! already indented, so it is only cleaned up: tabs become spaces, trailing
//! spaces go, and runs of blank lines become one.

use std::path::Path;

use crate::detect::decode_text;
use crate::error::{Error, Result};
use crate::model::{Block, Chapter, Document, Metadata};

/// Input above this size is cut, so a huge export cannot fill memory.
pub(crate) const MAX_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Json,
    Yaml,
}

/// Parse a JSON or YAML file into one code block of readable text.
pub fn parse(bytes: &[u8], path_hint: Option<&Path>) -> Result<Document> {
    if bytes.is_empty() {
        return Err(Error::InvalidDocument {
            message: "the file is empty".to_string(),
        });
    }
    let text = cut(decode(bytes));
    match kind_of(path_hint, &text) {
        Kind::Json => json(&text),
        Kind::Yaml => yaml(&text),
    }
}

fn decode(bytes: &[u8]) -> String {
    decode_text(bytes).unwrap_or_else(|| String::from_utf8_lossy(bytes).into_owned())
}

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
            "yaml" | "yml" => return Kind::Yaml,
            "json" => return Kind::Json,
            _ => {}
        }
    }
    let trimmed = text.trim_start_matches('\u{feff}').trim_start();
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        return Kind::Json;
    }
    Kind::Yaml
}

fn json(text: &str) -> Result<Document> {
    let value: serde_json::Value = serde_json::from_str(text).map_err(|error| Error::Parse {
        format: "JSON".to_string(),
        message: error.to_string(),
    })?;
    let pretty = serde_json::to_string_pretty(&value).map_err(|error| Error::Parse {
        format: "JSON".to_string(),
        message: error.to_string(),
    })?;
    Ok(document(pretty, "json"))
}

fn yaml(text: &str) -> Result<Document> {
    let mut lines: Vec<String> = Vec::new();
    let mut blank = 0usize;
    for line in text.replace("\r\n", "\n").replace('\r', "\n").lines() {
        let expanded = line.replace('\t', "  ").trim_end().to_string();
        if expanded.is_empty() {
            blank += 1;
            continue;
        }
        if blank > 0 && !lines.is_empty() {
            lines.push(String::new());
        }
        blank = 0;
        lines.push(expanded);
    }
    if lines.is_empty() {
        return Err(Error::Parse {
            format: "YAML".to_string(),
            message: "the file has no text in it".to_string(),
        });
    }
    Ok(document(lines.join("\n"), "yaml"))
}

fn document(text: String, language: &str) -> Document {
    let mut document = Document::new(Metadata::default());
    document.chapters.push(Chapter {
        title: None,
        blocks: vec![Block::Code {
            language: Some(language.to_string()),
            text,
        }],
    });
    document
}

#[cfg(test)]
mod tests {
    use super::*;

    const JSON: &str = include_str!("../../tests/fixtures/sample.json");
    const YAML: &str = include_str!("../../tests/fixtures/sample.yaml");

    fn code(document: &Document) -> (&Option<String>, &str) {
        match document
            .chapters
            .first()
            .and_then(|chapter| chapter.blocks.first())
        {
            Some(Block::Code { language, text }) => (language, text.as_str()),
            other => panic!("unexpected block: {other:?}"),
        }
    }

    #[test]
    fn json_gains_indentation() {
        let document = parse(JSON.as_bytes(), Some(Path::new("sample.json"))).unwrap();
        let (language, text) = code(&document);
        assert_eq!(language.as_deref(), Some("json"));
        assert!(text.contains("\n  \"title\": \"Sample data\""));
        assert!(text.contains("\n  \"items\": ["));
        assert!(text.lines().count() > 5);
    }

    #[test]
    fn json_is_found_without_a_path() {
        let document = parse(JSON.as_bytes(), None).unwrap();
        assert_eq!(code(&document).0.as_deref(), Some("json"));
    }

    #[test]
    fn broken_json_is_an_error_with_a_hint() {
        let error = parse(b"{\"a\": }", Some(Path::new("broken.json"))).unwrap_err();
        match error {
            Error::Parse { format, message } => {
                assert_eq!(format, "JSON");
                assert!(!message.is_empty());
            }
            other => panic!("unexpected error: {other}"),
        }
    }

    #[test]
    fn yaml_keeps_its_indentation_and_loses_tabs() {
        let document = parse(YAML.as_bytes(), Some(Path::new("sample.yaml"))).unwrap();
        let (language, text) = code(&document);
        assert_eq!(language.as_deref(), Some("yaml"));
        assert!(!text.contains('\t'));
        assert!(text.contains("\n  name: Pagefold"));
        assert!(text.contains("\n  one: 1"));
        assert_eq!(text.matches("\n\n").count(), 1, "text was: {text}");
    }

    #[test]
    fn empty_input_is_rejected() {
        assert!(parse(b"", Some(Path::new("empty.json"))).is_err());
    }

    #[test]
    fn json_survives_a_value_that_is_not_an_object() {
        let document = parse(b"[1, 2, 3]", Some(Path::new("list.json"))).unwrap();
        assert_eq!(code(&document).1, "[\n  1,\n  2,\n  3\n]");
    }
}
