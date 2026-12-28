//! The paper of the reading screen: rows of text, their styles and the page
//! width. Nothing here talks to a terminal, so a test can read the result.

use lumcroft_core::{Block, Document};
use lumcroft_shelf::Settings;
use ratatui::style::{Modifier, Style};

/// One line of the book as it will sit on the screen.
#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub text: String,
    pub chapter: usize,
    pub block: usize,
    pub style: Style,
}

// The colours of a theme live in `themes.rs`, which reads the same file as the
// desktop window. The reading screen and the window use one list.
pub use super::themes::{palette, Palette};

/// Widest line of text at this size and font. A bigger size holds fewer words.
pub fn max_line(settings: &Settings) -> usize {
    let size = if settings.size > 0.0 {
        settings.size
    } else {
        18.0
    };
    let ratio = match settings.font.as_str() {
        "sans" => 0.97,
        "mono" => 0.92,
        _ => 1.0,
    };
    let width = (1180.0 / size * ratio).round() as i64;
    width.clamp(32, 96) as usize
}

/// Left margin, in columns, for this screen width.
pub fn margin(width: u16) -> usize {
    if width < 40 {
        1
    } else if width < 80 {
        2
    } else {
        3
    }
}

/// The rows of a whole book, in order, ready to scroll.
pub fn build_rows(document: &Document, settings: &Settings, width: u16) -> Vec<Row> {
    let palette = palette(&settings.theme);
    // The saved margin scales the screen-width margin. A default of 1.0 keeps
    // the same layout as before; 0 removes the margin and 4 widens it.
    let scale = settings.margin.clamp(0.0, 4.0);
    let margin = ((margin(width) as f32) * scale).round() as usize;
    let room = (width as usize).saturating_sub(margin * 2).max(20);
    let line = max_line(settings).min(room);
    let pad = margin + (room.saturating_sub(line)) / 2;
    let indent = " ".repeat(pad);

    let mut rows: Vec<Row> = Vec::new();
    for (chapter_index, chapter) in document.chapters.iter().enumerate() {
        let mut shown_title = false;
        for (block_index, block) in chapter.blocks.iter().enumerate() {
            match block {
                Block::Heading { content, .. } => {
                    blank(&mut rows, chapter_index, block_index);
                    for (index, part) in wrap(content.text.trim(), line).into_iter().enumerate() {
                        rows.push(Row {
                            text: format!("{indent}{}", part),
                            chapter: chapter_index,
                            block: block_index,
                            style: Style::default()
                                .fg(palette.accent)
                                .add_modifier(Modifier::BOLD),
                        });
                        if index == 0 {
                            shown_title = true;
                        }
                    }
                    blank(&mut rows, chapter_index, block_index);
                }
                Block::Image(image) => {
                    let label = image
                        .alt
                        .as_deref()
                        .filter(|alt| !alt.trim().is_empty())
                        .or_else(|| image.src.rsplit('/').next().filter(|name| !name.is_empty()))
                        .unwrap_or("a picture");
                    let text = format!("[ image: {} ]", label.trim());
                    rows.push(Row {
                        text: format!("{indent}{}", shorten(&text, line)),
                        chapter: chapter_index,
                        block: block_index,
                        style: Style::default().fg(palette.dim),
                    });
                    blank(&mut rows, chapter_index, block_index);
                }
                other => {
                    let style = match other {
                        Block::Quote { .. } => Style::default()
                            .fg(palette.fg)
                            .add_modifier(Modifier::ITALIC),
                        Block::Code { .. } => Style::default().fg(palette.dim),
                        Block::Divider => Style::default().fg(palette.dim),
                        Block::Footnote { .. } => Style::default().fg(palette.dim),
                        _ => Style::default().fg(palette.fg),
                    };
                    let body = other.plain_text();
                    let body = body.trim_end();
                    if body.trim().is_empty() {
                        continue;
                    }
                    for line_text in body.lines() {
                        let prefix = match other {
                            Block::Quote { .. } => "  ",
                            Block::Code { .. } => "  ",
                            Block::Footnote { .. } => "  ",
                            _ => "",
                        };
                        for (index, part) in wrap(&format!("{prefix}{line_text}"), line)
                            .into_iter()
                            .enumerate()
                        {
                            if index == 0 && prefix.is_empty() {
                                shown_title = true;
                            }
                            rows.push(Row {
                                text: format!("{indent}{part}"),
                                chapter: chapter_index,
                                block: block_index,
                                style,
                            });
                        }
                    }
                    blank(&mut rows, chapter_index, block_index);
                }
            }
        }
        if !shown_title && chapter.blocks.is_empty() {
            if let Some(title) = chapter.title.as_deref() {
                rows.push(Row {
                    text: format!("{indent}{title}"),
                    chapter: chapter_index,
                    block: 0,
                    style: Style::default()
                        .fg(palette.accent)
                        .add_modifier(Modifier::BOLD),
                });
            }
        }
    }
    while rows.last().is_some_and(|row| row.text.trim().is_empty()) {
        rows.pop();
    }
    rows
}

fn blank(rows: &mut Vec<Row>, chapter: usize, block: usize) {
    if rows.last().is_some_and(|row| row.text.trim().is_empty()) {
        return;
    }
    rows.push(Row {
        text: String::new(),
        chapter,
        block,
        style: Style::default(),
    });
}

/// Break text into lines of at most `line` columns, on word edges.
pub fn wrap(text: &str, line: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for paragraph in text.split('\n') {
        let mut current = String::new();
        for word in paragraph.split_whitespace() {
            if current.is_empty() {
                current.push_str(word);
            } else if current.chars().count() + 1 + word.chars().count() <= line {
                current.push(' ');
                current.push_str(word);
            } else {
                out.push(std::mem::take(&mut current));
                current.push_str(word);
            }
            while current.chars().count() > line {
                let cut: String = current.chars().take(line).collect();
                out.push(cut);
                current = current.chars().skip(line).collect();
            }
        }
        out.push(current);
    }
    out
}

fn shorten(text: &str, line: usize) -> String {
    if text.chars().count() <= line {
        return text.to_string();
    }
    let cut: String = text.chars().take(line.saturating_sub(1)).collect();
    format!("{cut}.")
}
