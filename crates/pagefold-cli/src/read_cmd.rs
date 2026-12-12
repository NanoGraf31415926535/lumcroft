//! The reading screen on a real terminal: the alternate screen, the keys, the
//! clock and the shelf picker. All of the thinking lives in `reader`.

use std::io::{IsTerminal, Write};
use std::panic;
use std::sync::Once;

use crossterm::cursor::{Hide, Show};
use crossterm::event::{self, Event, KeyEventKind};
use crossterm::execute;
use crossterm::terminal::{
    disable_raw_mode, enable_raw_mode, EnterAlternateScreen, LeaveAlternateScreen,
};
use pagefold_cli::reader::{self, ui, Reader};
use pagefold_shelf::Shelf;
use ratatui::backend::CrosstermBackend;
use ratatui::layout::Rect;
use ratatui::style::{Modifier, Style};
use ratatui::text::Line;
use ratatui::widgets::Paragraph;
use ratatui::Terminal;

/// Open the reading screen. A file is added to the shelf first, a book id is
/// opened as it is, and no argument opens the shelf as a list.
pub fn run(shelf: Shelf, target: Option<String>) -> Result<(), String> {
    if !std::io::stdout().is_terminal() {
        let reader = open(&shelf, target)?;
        print!("{}", ui::plain(&reader));
        return Ok(());
    }
    let mut screen = Screen::start()?;
    let answer = match target {
        Some(target) => Some(open(&shelf, Some(target))?),
        None => pick(&mut screen, &shelf)?,
    };
    if let Some(mut reader) = answer {
        read(&mut screen, &mut reader)?;
    }
    screen.finish()
}

/// Open a book from what the command line gave: nothing, a path or an id.
fn open(shelf: &Shelf, target: Option<String>) -> Result<Reader, String> {
    let Some(target) = target else {
        return Err(
            "name a file or a book id; run `pagefold shelf list` to see the ids".to_string(),
        );
    };
    let books = shelf.books().map_err(|error| error.to_string())?;
    if let Some(book) = books.iter().find(|book| book.id == target) {
        return Reader::with_book(shelf.clone(), book.clone());
    }
    if let Some(book) = books.iter().find(|book| book.location == target) {
        return Reader::with_book(shelf.clone(), book.clone());
    }
    let path = std::path::Path::new(&target);
    if path.is_file() {
        let document = pagefold_core::parse_path(path).map_err(|error| error.to_string())?;
        let entry = pagefold_app::open_file(shelf, path, &document)?;
        let book = shelf
            .books()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|book| book.location == entry.path)
            .ok_or_else(|| "the book did not stay on the shelf".to_string())?;
        return Reader::with_book(shelf.clone(), book);
    }
    Err(format!("there is no book with the id {target}"))
}

/// The screen and the ways back from it.
struct Screen {
    terminal: Terminal<CrosstermBackend<std::io::Stdout>>,
}

impl Screen {
    fn start() -> Result<Self, String> {
        install_hook();
        enable_raw_mode().map_err(|error| error.to_string())?;
        let mut out = std::io::stdout();
        execute!(out, EnterAlternateScreen, Hide).map_err(|error| error.to_string())?;
        let terminal =
            Terminal::new(CrosstermBackend::new(out)).map_err(|error| error.to_string())?;
        Ok(Self { terminal })
    }

    fn finish(mut self) -> Result<(), String> {
        let _ = self.terminal.show_cursor();
        restore();
        Ok(())
    }
}

impl Drop for Screen {
    fn drop(&mut self) {
        restore();
    }
}

/// Put the terminal back as it was. Safe to call more than once.
fn restore() {
    let _ = disable_raw_mode();
    let mut out = std::io::stdout();
    let _ = execute!(out, LeaveAlternateScreen, Show);
    let _ = out.flush();
}

/// A panic must not leave the reader in a broken terminal.
fn install_hook() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let previous = panic::take_hook();
        panic::set_hook(Box::new(move |info| {
            restore();
            previous(info);
        }));
    });
}

/// Read keys until the reader says it is done.
fn read(screen: &mut Screen, reader: &mut Reader) -> Result<(), String> {
    let mut size = (reader.width, reader.height);
    loop {
        let area = screen.terminal.size().map_err(|error| error.to_string())?;
        if (area.width, area.height) != size {
            size = (area.width, area.height);
            reader.relayout(area.width, area.height);
        }
        screen
            .terminal
            .draw(|frame| ui::draw(frame, reader))
            .map_err(|error| error.to_string())?;
        match event::read().map_err(|error| error.to_string())? {
            Event::Key(key) if key.kind != KeyEventKind::Release => {
                if let Some(key) = reader::key_of(key.code, key.modifiers) {
                    if reader.handle(key) {
                        break;
                    }
                }
            }
            Event::FocusLost => reader.save(),
            Event::Resize(width, height) => {
                size = (width, height);
                reader.relayout(width, height);
            }
            _ => {}
        }
    }
    reader.save();
    Ok(())
}

/// The shelf as a list, before a book is open.
fn pick(screen: &mut Screen, shelf: &Shelf) -> Result<Option<Reader>, String> {
    let books = shelf.books().map_err(|error| error.to_string())?;
    if books.is_empty() {
        return Err("the shelf is empty; add a book with `pagefold shelf add`".to_string());
    }
    let mut index = 0usize;
    let mut message = String::new();
    loop {
        screen
            .terminal
            .draw(|frame| draw_picker(frame, &books, index, &message))
            .map_err(|error| error.to_string())?;
        let Event::Key(key) = event::read().map_err(|error| error.to_string())? else {
            continue;
        };
        if key.kind == KeyEventKind::Release {
            continue;
        }
        match reader::key_of(key.code, key.modifiers) {
            Some(reader::Key::Char('q'))
            | Some(reader::Key::Esc)
            | Some(reader::Key::Ctrl('c')) => {
                return Ok(None);
            }
            Some(reader::Key::Char('j')) | Some(reader::Key::Down) => {
                index = (index + 1) % books.len();
            }
            Some(reader::Key::Char('k')) | Some(reader::Key::Up) => {
                index = (index + books.len() - 1) % books.len();
            }
            Some(reader::Key::Enter) | Some(reader::Key::Char(' ')) => {
                match Reader::with_book(shelf.clone(), books[index].clone()) {
                    Ok(open) => return Ok(Some(open)),
                    Err(error) => message = error,
                }
            }
            _ => {}
        }
    }
}

fn draw_picker(
    frame: &mut ratatui::Frame,
    books: &[pagefold_shelf::Book],
    index: usize,
    message: &str,
) {
    let area = frame.area();
    let mut lines: Vec<Line> = Vec::new();
    lines.push(Line::from(" Pagefold ").style(Style::default().add_modifier(Modifier::BOLD)));
    lines.push(Line::from(""));
    for (position, book) in books.iter().enumerate() {
        let chosen = position == index;
        let mark = if chosen { ">" } else { " " };
        let line = format!("{mark} {}  {}", book.title, book.format);
        lines.push(Line::from(line).style(if chosen {
            Style::default().add_modifier(Modifier::REVERSED)
        } else {
            Style::default()
        }));
    }
    if !message.is_empty() {
        lines.push(Line::from(""));
        lines.push(Line::from(format!(" {message}")));
    }
    lines.push(Line::from(""));
    lines.push(Line::from(" j k choose   Enter open   q quit"));
    let height = (lines.len() as u16).min(area.height);
    frame.render_widget(Paragraph::new(lines), Rect { height, ..area });
}
