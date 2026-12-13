//! The optional reader service, for pages that JavaScript builds.
//!
//! A page that gives almost no text after the local pass is sent to
//! `r.jina.ai`, a service that opens the page in a real browser and answers
//! with the text. The path is off unless it is switched on, and a failure of
//! the service never fails the read: the local result stays.

use std::time::Duration;

use pagefold_core::{Block, Chapter, Document, Metadata, Source, Span, Style, StyledText};
use url::Url;

use crate::error::{Result, WebError};
use crate::fetch::USER_AGENT;
use crate::net;

/// The reader service, with the page address after the last slash.
pub const BASE: &str = "https://r.jina.ai/";

/// The switch that turns the reader service on and off.
pub const READER_SERVICE_ENV: &str = "PAGEFOLD_READER_SERVICE";

/// A page with less text than this is sent to the reader service.
pub const MIN_LOCAL_CHARS: usize = 1500;

/// How long the service may take.
const TIMEOUT: Duration = Duration::from_secs(12);

/// Largest answer that is read.
const MAX_BYTES: usize = 4 * 1024 * 1024;

/// True when the environment switch is on. It is on when unset.
pub(crate) fn enabled_from_env() -> bool {
    enabled_value(std::env::var(READER_SERVICE_ENV).ok().as_deref())
}

fn enabled_value(value: Option<&str>) -> bool {
    match value {
        None => true,
        Some(value) => !matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "0" | "off" | "false" | "no" | "disable" | "disabled"
        ),
    }
}

/// Read one public page through the service.
///
/// Local and private addresses never go there, and a page that is already on
/// the public internet is the only kind that does.
pub(crate) fn read(url: &Url) -> Result<String> {
    net::check_target(url)?;
    let request = format!("{BASE}{url}");
    let client = reqwest::blocking::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(TIMEOUT)
        .build()
        .map_err(|error| WebError::NotReadable {
            message: error.to_string(),
        })?;
    let mut response = client
        .get(&request)
        .header("accept", "text/plain")
        .send()
        .map_err(|error| WebError::connection(url, &error))?;
    if !response.status().is_success() {
        return Err(WebError::Status {
            url: request,
            status: response.status().as_u16(),
        });
    }
    let mut bytes = Vec::new();
    use std::io::Read;
    (&mut response)
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| WebError::NotReadable {
            message: error.to_string(),
        })?;
    if bytes.len() > MAX_BYTES {
        return Err(WebError::TooLarge);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Turn the answer of the service into a document.
pub(crate) fn document(text: &str, url: &Url, fallback_title: Option<String>) -> Document {
    let mut title = None;
    let mut body_started = false;
    let mut lines: Vec<&str> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if !body_started {
            if let Some(value) = trimmed.strip_prefix("Title:") {
                let value = value.trim();
                if !value.is_empty() {
                    title = Some(value.to_string());
                }
                continue;
            }
            if trimmed.starts_with("URL Source:")
                || trimmed.starts_with("Published Time:")
                || trimmed.starts_with("Description:")
            {
                continue;
            }
            if trimmed == "Markdown Content:" {
                body_started = true;
                continue;
            }
        }
        if !trimmed.is_empty() {
            body_started = true;
        }
        lines.push(line);
    }

    let mut blocks: Vec<Block> = Vec::new();
    let mut paragraph: Vec<String> = Vec::new();
    let mut quote: Vec<String> = Vec::new();
    let mut list: Vec<StyledText> = Vec::new();
    let mut ordered = false;

    for line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            flush_paragraph(&mut paragraph, &mut blocks, url);
            flush_quote(&mut quote, &mut blocks, url);
            flush_list(&mut list, ordered, &mut blocks);
            continue;
        }
        if let Some((level, heading)) = heading(trimmed) {
            flush_paragraph(&mut paragraph, &mut blocks, url);
            flush_quote(&mut quote, &mut blocks, url);
            flush_list(&mut list, ordered, &mut blocks);
            blocks.push(Block::Heading {
                level,
                content: inline(heading, url),
            });
            continue;
        }
        if let Some(image) = image(trimmed, url) {
            flush_paragraph(&mut paragraph, &mut blocks, url);
            flush_quote(&mut quote, &mut blocks, url);
            flush_list(&mut list, ordered, &mut blocks);
            blocks.push(image);
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("> ") {
            flush_paragraph(&mut paragraph, &mut blocks, url);
            quote.push(rest.to_string());
            continue;
        }
        if let Some((is_ordered, rest)) = list_item(trimmed) {
            flush_paragraph(&mut paragraph, &mut blocks, url);
            flush_quote(&mut quote, &mut blocks, url);
            if !list.is_empty() && ordered != is_ordered {
                flush_list(&mut list, ordered, &mut blocks);
            }
            ordered = is_ordered;
            list.push(inline(rest, url));
            continue;
        }
        flush_quote(&mut quote, &mut blocks, url);
        flush_list(&mut list, ordered, &mut blocks);
        paragraph.push(trimmed.to_string());
    }
    flush_paragraph(&mut paragraph, &mut blocks, url);
    flush_quote(&mut quote, &mut blocks, url);
    flush_list(&mut list, ordered, &mut blocks);

    let title = title.or(fallback_title).or_else(|| {
        blocks.iter().find_map(|block| match block {
            Block::Heading { content, .. } => Some(content.text.clone()),
            _ => None,
        })
    });

    let mut document = Document::new(Metadata {
        title,
        language: None,
        source: Some(Source::Url {
            url: url.to_string(),
        }),
        read_via: Some("reader service".to_string()),
        ..Metadata::default()
    });
    document.chapters = vec![Chapter {
        title: None,
        blocks,
    }];
    document
}

fn flush_paragraph(paragraph: &mut Vec<String>, blocks: &mut Vec<Block>, url: &Url) {
    if paragraph.is_empty() {
        return;
    }
    let text = paragraph.join(" ");
    paragraph.clear();
    if text.trim().is_empty() {
        return;
    }
    blocks.push(Block::Paragraph {
        content: inline(&text, url),
    });
}

fn flush_quote(quote: &mut Vec<String>, blocks: &mut Vec<Block>, url: &Url) {
    if quote.is_empty() {
        return;
    }
    let text = quote.join(" ");
    quote.clear();
    blocks.push(Block::Quote {
        content: inline(&text, url),
    });
}

fn flush_list(list: &mut Vec<StyledText>, ordered: bool, blocks: &mut Vec<Block>) {
    if list.is_empty() {
        return;
    }
    let items = std::mem::take(list);
    blocks.push(Block::List { ordered, items });
}

fn heading(line: &str) -> Option<(u8, &str)> {
    let hashes = line
        .chars()
        .take_while(|character| *character == '#')
        .count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = line[hashes..].trim();
    if rest.is_empty() {
        return None;
    }
    Some((hashes as u8, rest))
}

fn list_item(line: &str) -> Option<(bool, &str)> {
    if let Some(rest) = line.strip_prefix("- ").or_else(|| line.strip_prefix("* ")) {
        return Some((false, rest.trim()));
    }
    let digits = line
        .chars()
        .take_while(|character| character.is_ascii_digit())
        .count();
    if digits > 0 && line[digits..].starts_with(". ") {
        return Some((true, line[digits + 2..].trim()));
    }
    None
}

fn image(line: &str, base: &Url) -> Option<Block> {
    let rest = line.strip_prefix("![")?;
    let close = rest.find("](")?;
    let end = rest[close + 2..].find(')')? + close + 2;
    let alt = rest[..close].trim().to_string();
    let source = rest[close + 2..end].trim();
    let url = base.join(source).ok()?;
    Some(Block::Image(pagefold_core::ImageAsset {
        src: url.to_string(),
        alt: if alt.is_empty() { None } else { Some(alt) },
        media_type: None,
        data_base64: None,
        note: None,
    }))
}

/// Turn one line of markdown into styled text, with absolute links.
fn inline(text: &str, base: &Url) -> StyledText {
    let mut out = String::new();
    let mut spans: Vec<Span> = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        if let Some(start) = rest.find('[') {
            let link = rest[start..].find("](").and_then(|mid| {
                let mid = start + mid;
                rest[mid + 2..].find(')').map(|end| (mid, mid + 2 + end))
            });
            if let Some((mid, end)) = link {
                out.push_str(&strip_emphasis(&rest[..start]));
                let label = &rest[start + 1..mid];
                let url = rest[mid + 2..end].trim();
                let offset = out.len();
                out.push_str(&strip_emphasis(label));
                if let Ok(link) = base.join(url) {
                    if out.len() > offset {
                        spans.push(Span {
                            start: offset,
                            end: out.len(),
                            style: Style::Link {
                                href: link.to_string(),
                            },
                        });
                    }
                }
                rest = &rest[end + 1..];
                continue;
            }
        }
        out.push_str(&strip_emphasis(rest));
        break;
    }
    let leading = out.len() - out.trim_start().len();
    let end = out.trim_end().len();
    let text = out[leading..end.max(leading)].to_string();
    let spans = spans
        .into_iter()
        .filter_map(|span| {
            let start = span.start.max(leading);
            let stop = span.end.min(end);
            if start >= stop {
                return None;
            }
            Some(Span {
                start: start - leading,
                end: stop - leading,
                style: span.style,
            })
        })
        .collect();
    StyledText { text, spans }
}

/// Remove the markdown marks that the reader does not show.
fn strip_emphasis(text: &str) -> String {
    text.replace("**", "").replace("__", "").replace('`', "")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url() -> Url {
        Url::parse("https://example.com/a").unwrap()
    }

    #[test]
    fn the_switch_is_off_only_when_the_value_says_so() {
        assert!(!enabled_value(Some("off")));
        assert!(!enabled_value(Some("0")));
        assert!(!enabled_value(Some("false")));
        assert!(enabled_value(Some("1")));
        assert!(enabled_value(Some("on")));
        assert!(enabled_value(None));
    }

    #[test]
    fn an_answer_becomes_paragraphs_lists_and_links() {
        let answer = "Title: A quiet morning\nURL Source: https://example.com/a\n\nMarkdown Content:\nThe kettle was warm, and the rain fell.\n\n## A second thought\n\n- Tea\n- Toast\n\nRead [the notes](/notes) later.\n";
        let document = document(answer, &url(), None);
        assert_eq!(document.metadata.title.as_deref(), Some("A quiet morning"));
        assert_eq!(
            document.metadata.read_via.as_deref(),
            Some("reader service")
        );
        let text = document.plain_text();
        assert!(text.contains("The kettle was warm, and the rain fell."));
        assert!(text.contains("Tea"));
        let blocks = &document.chapters[0].blocks;
        assert!(blocks
            .iter()
            .any(|block| matches!(block, Block::List { .. })));
        let link = blocks.iter().find_map(|block| match block {
            Block::Paragraph { content } => content
                .spans
                .iter()
                .find(|span| matches!(span.style, Style::Link { .. }))
                .map(|span| span.style.clone()),
            _ => None,
        });
        assert_eq!(
            link,
            Some(Style::Link {
                href: "https://example.com/notes".to_string()
            })
        );
    }

    #[test]
    fn nothing_is_read_for_a_local_address() {
        let local = Url::parse("http://127.0.0.1:8080/page").unwrap();
        assert!(read(&local).is_err());
    }
}
