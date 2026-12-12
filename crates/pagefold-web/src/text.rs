//! Building styled text from HTML nodes.

use pagefold_core::{Span, Style, StyledText};

/// Collects text and style spans with byte offsets that stay correct.
#[derive(Debug, Default)]
pub(crate) struct Collector {
    text: String,
    spans: Vec<Span>,
    pending_space: bool,
}

impl Collector {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// Append text. Runs of whitespace become one space, also across calls.
    pub(crate) fn push(&mut self, value: &str, styles: &[Style]) {
        for character in value.chars() {
            if character.is_whitespace() {
                self.pending_space = true;
                continue;
            }
            if self.pending_space && !self.text.is_empty() {
                self.text.push(' ');
            }
            self.pending_space = false;
            let start = self.text.len();
            self.text.push(character);
            let end = self.text.len();
            for style in styles {
                self.spans.push(Span {
                    start,
                    end,
                    style: style.clone(),
                });
            }
        }
    }

    /// Trim the ends and keep the spans pointing at the right bytes.
    pub(crate) fn finish(mut self) -> StyledText {
        let start_trim = self.text.len() - self.text.trim_start().len();
        let end_trim = self.text.trim_end().len();
        if start_trim == 0 && end_trim == self.text.len() {
            return StyledText {
                text: self.text,
                spans: self.spans,
            };
        }
        self.text = self.text[start_trim..end_trim].to_string();
        let spans = self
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
            spans,
        }
    }
}

/// All text of an element, with runs of whitespace collapsed.
pub(crate) fn flat_text(element: &scraper::ElementRef<'_>) -> String {
    element
        .text()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}
