//! Drawing the reading screen. Every number here comes from the reader state,
//! so `frame_text` can show the same screen without a terminal.

use ratatui::layout::Rect;
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Clear, Paragraph};
use ratatui::Frame;

use super::text::{palette, Palette};
use super::Reader;

/// Width of the left column, when it fits.
const SIDE_WIDTH: u16 = 24;

/// Draw one frame of the reading screen.
pub fn draw(frame: &mut Frame, reader: &Reader) {
    let area = frame.area();
    if area.width == 0 || area.height == 0 {
        return;
    }
    let palette = palette(&reader.settings.theme);
    frame.render_widget(
        ratatui::widgets::Block::default().style(Style::default().bg(palette.bg).fg(palette.fg)),
        area,
    );

    let hint_rows: u16 = if reader.hints { 1 } else { 0 };
    let status_rows: u16 = 1;
    let body_height = area.height.saturating_sub(hint_rows + status_rows).max(1);
    let side = reader.width >= 80 && reader.sidebar.is_some();
    let side_width = if side {
        SIDE_WIDTH.min(area.width / 2)
    } else {
        0
    };

    let body = Rect {
        x: side_width,
        y: 0,
        width: area.width.saturating_sub(side_width),
        height: body_height,
    };
    draw_text(frame, reader, body, &palette);

    if side {
        let panel = Rect {
            x: 0,
            y: 0,
            width: side_width,
            height: body_height,
        };
        draw_sidebar(frame, reader, panel, &palette);
    }

    let status = Rect {
        x: 0,
        y: area.height.saturating_sub(hint_rows + status_rows),
        width: area.width,
        height: 1,
    };
    let status_text = reader.prompt_text().unwrap_or_else(|| reader.status());
    frame.render_widget(
        Paragraph::new(Line::from(vec![
            Span::styled(
                "\u{25b8} ",
                Style::default()
                    .fg(palette.accent)
                    .bg(palette.bg)
                    .add_modifier(Modifier::BOLD),
            ),
            Span::styled(
                format!("{status_text} "),
                Style::default()
                    .fg(palette.dim)
                    .bg(palette.bg)
                    .add_modifier(Modifier::BOLD),
            ),
        ])),
        status,
    );

    if reader.hints {
        let hint = Rect {
            x: 0,
            y: area.height.saturating_sub(1),
            width: area.width,
            height: 1,
        };
        frame.render_widget(
            Paragraph::new(Line::from(reader.hint()))
                .style(Style::default().fg(palette.dim).bg(palette.bg)),
            hint,
        );
    }

    if reader.picker.is_some() {
        draw_picker(frame, reader, area, &palette);
    }
}

fn draw_text(frame: &mut Frame, reader: &Reader, area: Rect, palette: &Palette) {
    let rows = reader
        .rows
        .iter()
        .skip(reader.top)
        .take(area.height as usize);
    let mut lines: Vec<Line> = Vec::new();
    for (offset, row) in rows.enumerate() {
        let index = reader.top + offset;
        let mut style = row.style;
        if reader.anchor.is_some_and(|anchor| anchor == index) {
            style = style
                .bg(palette.accent)
                .fg(palette.bg)
                .add_modifier(Modifier::BOLD);
        }
        lines.push(Line::from(row.text.clone()).style(style));
    }
    frame.render_widget(Paragraph::new(lines), area);
}

fn draw_sidebar(frame: &mut Frame, reader: &Reader, area: Rect, palette: &Palette) {
    let Some(side) = reader.sidebar else {
        return;
    };
    frame.render_widget(
        ratatui::widgets::Block::default().style(Style::default().bg(palette.bg)),
        area,
    );
    let mut lines: Vec<Line> = Vec::new();
    lines.push(
        Line::from(format!(" {}", side.name())).style(
            Style::default()
                .fg(palette.accent)
                .add_modifier(Modifier::BOLD),
        ),
    );
    lines.push(Line::from(""));
    for (text, chosen) in reader.side_rows() {
        let style = if chosen {
            Style::default()
                .fg(palette.accent)
                .add_modifier(Modifier::BOLD)
        } else {
            Style::default().fg(palette.dim)
        };
        let mark = if chosen { ">" } else { " " };
        let room = (area.width as usize).saturating_sub(3);
        lines.push(Line::from(format!("{mark} {}", shorten(&text, room))).style(style));
    }
    frame.render_widget(Paragraph::new(lines), area);
}

fn draw_picker(frame: &mut Frame, reader: &Reader, area: Rect, palette: &Palette) {
    let rows = reader.picker_rows();
    let width = 24.min(area.width);
    let height = (rows.len() as u16 + 2).min(area.height);
    let rect = Rect {
        x: (area.width.saturating_sub(width)) / 2,
        y: (area.height.saturating_sub(height)) / 2,
        width,
        height,
    };
    frame.render_widget(Clear, rect);
    let mut lines: Vec<Line> = Vec::new();
    for (name, chosen) in rows {
        let style = if chosen {
            Style::default()
                .fg(palette.bg)
                .bg(palette.accent)
                .add_modifier(Modifier::BOLD)
        } else {
            Style::default().fg(palette.fg).bg(palette.bg)
        };
        lines.push(Line::from(format!(" {name} ")).style(style));
    }
    frame.render_widget(
        Paragraph::new(lines).style(Style::default().bg(palette.bg).fg(palette.fg)),
        rect,
    );
}

/// The whole screen as text, for a test or for a pipe.
pub fn frame_text(reader: &Reader, width: u16, height: u16) -> String {
    let backend = ratatui::backend::TestBackend::new(width, height);
    let Ok(mut terminal) = ratatui::Terminal::new(backend) else {
        return String::new();
    };
    if terminal.draw(|frame| draw(frame, reader)).is_err() {
        return String::new();
    }
    let buffer = terminal.backend().buffer();
    let mut out = String::new();
    for y in 0..buffer.area.height {
        let mut line = String::new();
        for x in 0..buffer.area.width {
            line.push_str(buffer[(x, y)].symbol());
        }
        out.push_str(line.trim_end());
        out.push('\n');
    }
    out
}

/// The book as plain text, for a screen that is not a terminal.
pub fn plain(reader: &Reader) -> String {
    let mut out = String::new();
    for row in &reader.rows {
        out.push_str(row.text.trim_end());
        out.push('\n');
    }
    out
}

fn shorten(text: &str, room: usize) -> String {
    if text.chars().count() <= room {
        return text.to_string();
    }
    let cut: String = text.chars().take(room.saturating_sub(1)).collect();
    format!("{cut}.")
}
