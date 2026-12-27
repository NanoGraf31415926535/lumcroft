//! The reading screen: the state of one open book, the keys that change it and
//! the marks it keeps. No terminal lives in this file, so a test can drive it.

pub mod text;
pub mod themes;
pub mod ui;

use std::path::Path;

use lumcroft_core::{Block, Document};
use lumcroft_shelf::{Book, BookSource, Bookmark, Highlight, Note, Position, Settings, Shelf};
use ratatui::style::Style;

use text::Row;

/// One key press, apart from the terminal that sent it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    Char(char),
    Ctrl(char),
    Enter,
    Esc,
    Tab,
    Backspace,
    Up,
    Down,
    Left,
    Right,
    PageUp,
    PageDown,
    Home,
    End,
    F(u8),
}

/// What the reader is asking for, when it needs a line of text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Prompt {
    None,
    Search(String),
    Percent(String),
    Note(String),
    Url(String),
}

/// The left column that Tab cycles through.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Contents,
    Highlights,
    Notes,
    Bookmarks,
}

impl Side {
    pub fn name(self) -> &'static str {
        match self {
            Side::Contents => "Contents",
            Side::Highlights => "Highlights",
            Side::Notes => "Notes",
            Side::Bookmarks => "Bookmarks",
        }
    }

    fn next(self) -> Side {
        match self {
            Side::Contents => Side::Highlights,
            Side::Highlights => Side::Notes,
            Side::Notes => Side::Bookmarks,
            Side::Bookmarks => Side::Contents,
        }
    }
}

/// A small list that a key opens and Enter closes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Picker {
    Theme,
    Font,
}

/// One search and where it went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Search {
    pub query: String,
    pub hits: Vec<usize>,
    pub current: usize,
}

/// The colours a highlight may take, by the numbers on the keyboard.
pub const COLOURS: [&str; 4] = ["yellow", "green", "blue", "pink"];

/// One open book and everything the screen shows.
pub struct Reader {
    pub shelf: Shelf,
    pub book: Book,
    pub document: Document,
    pub settings: Settings,
    pub rows: Vec<Row>,
    pub width: u16,
    pub height: u16,
    pub top: usize,
    pub sidebar: Option<Side>,
    pub side_index: usize,
    pub hints: bool,
    pub message: String,
    pub prompt: Prompt,
    pub picker: Option<Picker>,
    pub picker_index: usize,
    pub search: Option<Search>,
    pub anchor: Option<usize>,
    pub colour: String,
    pub highlights: Vec<Highlight>,
    pub notes: Vec<Note>,
    pub bookmarks: Vec<Bookmark>,
    pub history: Vec<String>,
    pub forward: Vec<String>,
    pub quit: bool,
    offset: i64,
}

impl Reader {
    /// Open a book by id. The book must be on the shelf.
    pub fn open(shelf: Shelf, id: &str) -> Result<Self, String> {
        let book = shelf
            .book(id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| format!("there is no book with the id {id}"))?;
        Self::with_book(shelf, book)
    }

    /// Open a book that is already known.
    pub fn with_book(shelf: Shelf, book: Book) -> Result<Self, String> {
        let document = load_document(&shelf, &book)?;
        let mut settings = shelf.settings().map_err(|error| error.to_string())?;
        // The account shelf carries the theme chosen on the website or in
        // the app. The terminal reader uses that same look.
        settings.theme = themes::chosen(&settings);
        let mut reader = Self {
            shelf,
            book,
            document,
            settings: settings.clone(),
            rows: Vec::new(),
            width: 80,
            height: 24,
            top: 0,
            sidebar: None,
            side_index: 0,
            hints: true,
            message: String::new(),
            prompt: Prompt::None,
            picker: None,
            picker_index: 0,
            search: None,
            anchor: None,
            colour: "yellow".to_string(),
            highlights: Vec::new(),
            notes: Vec::new(),
            bookmarks: Vec::new(),
            history: Vec::new(),
            forward: Vec::new(),
            quit: false,
            offset: local_offset(),
        };
        reader.rows = text::build_rows(&reader.document, &reader.settings, reader.width);
        reader.reload_marks()?;
        reader.goto_saved();
        Ok(reader)
    }

    /// Read the marks of this book from the shelf again.
    pub fn reload_marks(&mut self) -> Result<(), String> {
        self.highlights = self
            .shelf
            .highlights(Some(&self.book.id))
            .map_err(|error| error.to_string())?;
        self.notes = self
            .shelf
            .notes(Some(&self.book.id))
            .map_err(|error| error.to_string())?;
        self.bookmarks = self
            .shelf
            .bookmarks(Some(&self.book.id))
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    /// Land on the place that the shelf remembers.
    pub fn goto_saved(&mut self) {
        let Ok(Some(place)) = self.shelf.position(&self.book.id) else {
            return;
        };
        if let Some(index) = self
            .rows
            .iter()
            .position(|row| row.chapter == place.chapter && row.block == place.block)
        {
            self.top = index;
        } else if let Some(index) = self
            .rows
            .iter()
            .position(|row| row.chapter == place.chapter)
        {
            self.top = index;
        }
        self.clamp_top();
    }

    /// Fit the rows to a new screen, keeping the same place at the top.
    pub fn relayout(&mut self, width: u16, height: u16) {
        let anchor = self.rows.get(self.top).map(|row| (row.chapter, row.block));
        self.width = width.max(20);
        self.height = height.max(4);
        self.rows = text::build_rows(&self.document, &self.settings, self.width);
        if let Some((chapter, block)) = anchor {
            if let Some(index) = self
                .rows
                .iter()
                .position(|row| row.chapter == chapter && row.block == block)
            {
                self.top = index;
            }
        }
        self.clamp_top();
    }

    /// Rows of the book that fit on the screen.
    pub fn page(&self) -> usize {
        (self.height as usize).saturating_sub(1).max(1)
    }

    fn clamp_top(&mut self) {
        let last = self.rows.len().saturating_sub(self.page());
        self.top = self.top.min(last);
    }

    /// How far through the book the top of the screen is, from 0 to 100.
    pub fn percent(&self) -> f32 {
        if self.rows.is_empty() {
            return 0.0;
        }
        (self.top as f32 / self.rows.len() as f32 * 100.0).clamp(0.0, 100.0)
    }

    /// Move the text by a number of lines. A positive number goes forward.
    pub fn scroll_by(&mut self, lines: isize) {
        let before = self.chapter_at_top();
        let next = self.top as isize + lines;
        self.top = next.max(0) as usize;
        self.clamp_top();
        if self.chapter_at_top() != before {
            self.save();
        }
    }

    pub fn chapter_at_top(&self) -> usize {
        self.rows.get(self.top).map(|row| row.chapter).unwrap_or(0)
    }

    /// The name of the chapter at the top of the screen.
    pub fn chapter_name(&self) -> String {
        let index = self.chapter_at_top();
        self.document
            .chapters
            .get(index)
            .and_then(|chapter| chapter.title.clone())
            .filter(|title| !title.trim().is_empty())
            .unwrap_or_else(|| format!("Chapter {}", index + 1))
    }

    /// The title of the book, as the status line shows it.
    pub fn title(&self) -> String {
        let title = self.book.title.trim();
        if title.is_empty() {
            self.book.location.clone()
        } else {
            title.to_string()
        }
    }

    /// Save the place of the reader on the shelf.
    pub fn save(&mut self) {
        let Some(row) = self.rows.get(self.top) else {
            return;
        };
        let mut place = Position::new(self.book.id.clone(), row.chapter, row.block);
        place.percent = self.percent();
        if let Err(error) = self.shelf.set_position(place) {
            self.message = error.to_string();
        }
    }

    /// Go to a place in the book, from 0 to 100 percent.
    pub fn goto_percent(&mut self, percent: f32) {
        let share = percent.clamp(0.0, 100.0) / 100.0;
        self.top = (self.rows.len() as f32 * share) as usize;
        self.clamp_top();
        self.save();
    }

    pub fn goto_end(&mut self) {
        self.top = self.rows.len().saturating_sub(1);
        self.clamp_top();
        self.save();
    }

    /// Jump to the first row of another chapter.
    pub fn goto_chapter(&mut self, chapter: usize) {
        if let Some(index) = self.rows.iter().position(|row| row.chapter == chapter) {
            self.top = index;
            self.save();
        }
    }

    fn next_chapter(&mut self) {
        let here = self.chapter_at_top();
        if let Some(index) = self.rows.iter().position(|row| row.chapter > here) {
            self.top = index;
            self.save();
        } else {
            self.message = "this is the last chapter".to_string();
        }
    }

    fn previous_chapter(&mut self) {
        let here = self.chapter_at_top();
        if let Some(index) = self
            .rows
            .iter()
            .enumerate()
            .rev()
            .find(|(_, row)| row.chapter < here)
            .map(|(index, _)| index)
        {
            self.top = index;
            self.save();
        } else {
            self.message = "this is the first chapter".to_string();
        }
    }

    /// Find a word in the book and jump to the first hit at or after the top.
    pub fn start_search(&mut self, query: &str) {
        let query = query.trim().to_lowercase();
        if query.is_empty() {
            return;
        }
        let hits: Vec<usize> = self
            .rows
            .iter()
            .enumerate()
            .filter(|(_, row)| row.text.to_lowercase().contains(&query))
            .map(|(index, _)| index)
            .collect();
        if hits.is_empty() {
            self.search = None;
            self.message = format!("nothing found for {query}");
            return;
        }
        let current = hits.iter().position(|hit| *hit >= self.top).unwrap_or(0);
        self.top = hits[current];
        self.message = String::new();
        self.search = Some(Search {
            query,
            hits,
            current,
        });
    }

    /// Jump between the hits of the last search.
    pub fn step_hit(&mut self, forward: bool) {
        let Some(search) = self.search.clone() else {
            return;
        };
        if search.hits.is_empty() {
            return;
        }
        let last = search.hits.len() - 1;
        let current = if forward {
            if search.current >= last {
                0
            } else {
                search.current + 1
            }
        } else if search.current == 0 {
            last
        } else {
            search.current - 1
        };
        self.top = search.hits[current];
        if let Some(search) = self.search.as_mut() {
            search.current = current;
        }
        self.save();
    }

    /// Highlight the block at the top of the screen.
    pub fn highlight_current(&mut self) {
        let rows = self.selection_rows();
        self.add_highlight(&rows);
    }

    fn selection_rows(&self) -> Vec<usize> {
        match self.anchor {
            Some(anchor) => {
                let (from, to) = if anchor <= self.top {
                    (anchor, self.top)
                } else {
                    (self.top, anchor)
                };
                (from..=to).collect()
            }
            None => vec![self.top],
        }
    }

    /// Mark the chosen rows and keep them on the shelf.
    pub fn add_highlight(&mut self, rows: &[usize]) {
        let Some(first) = rows.iter().filter_map(|index| self.rows.get(*index)).next() else {
            self.message = "there is no text here to mark".to_string();
            return;
        };
        let text = self.text_of(rows);
        if text.trim().is_empty() {
            self.message = "there is no text here to mark".to_string();
            return;
        }
        let mut highlight = Highlight::new(
            self.book.id.clone(),
            first.chapter,
            first.block,
            trim(&text, 400),
        );
        highlight.colour = self.colour.clone();
        match self.shelf.add_highlight(highlight) {
            Ok(_) => {
                self.message = "highlight saved".to_string();
                self.anchor = None;
                let _ = self.reload_marks();
            }
            Err(error) => self.message = error.to_string(),
        }
    }

    fn text_of(&self, rows: &[usize]) -> String {
        let mut parts: Vec<String> = Vec::new();
        for index in rows {
            if let Some(row) = self.rows.get(*index) {
                let text = row.text.trim();
                if !text.is_empty() {
                    parts.push(text.to_string());
                }
            }
        }
        parts.join(" ")
    }

    /// Put a note on the current place, or on the chosen range.
    pub fn add_note(&mut self, text: &str) {
        let rows = self.selection_rows();
        let Some(first) = rows.iter().filter_map(|index| self.rows.get(*index)).next() else {
            self.message = "there is no text here for a note".to_string();
            return;
        };
        let text = text.trim();
        if text.is_empty() {
            self.message = "the note is empty".to_string();
            return;
        }
        let note = Note::new(self.book.id.clone(), first.chapter, first.block, text);
        match self.shelf.add_note(note) {
            Ok(_) => {
                self.message = "note saved".to_string();
                self.anchor = None;
                let _ = self.reload_marks();
            }
            Err(error) => self.message = error.to_string(),
        }
    }

    /// Keep a bookmark at the top of the screen.
    pub fn add_bookmark(&mut self) {
        let Some(row) = self.rows.get(self.top) else {
            return;
        };
        let mut bookmark = Bookmark::new(self.book.id.clone(), row.chapter, row.block);
        bookmark.label = self.chapter_name();
        match self.shelf.add_bookmark(bookmark) {
            Ok(_) => {
                self.message = "bookmark saved".to_string();
                let _ = self.reload_marks();
            }
            Err(error) => self.message = error.to_string(),
        }
    }

    /// Save the settings on the shelf and lay the text out again.
    pub fn keep_settings(&mut self) {
        match self.shelf.set_settings(self.settings.clone()) {
            Ok(stored) => {
                self.settings = stored;
                let anchor = self.rows.get(self.top).map(|row| (row.chapter, row.block));
                self.rows = text::build_rows(&self.document, &self.settings, self.width);
                if let Some((chapter, block)) = anchor {
                    if let Some(index) = self
                        .rows
                        .iter()
                        .position(|row| row.chapter == chapter && row.block == block)
                    {
                        self.top = index;
                    }
                }
                self.clamp_top();
            }
            Err(error) => self.message = error.to_string(),
        }
    }

    pub fn set_theme(&mut self, theme: &str) {
        let name = themes::canonical_name(theme)
            .map(str::to_string)
            .unwrap_or_else(|| theme.to_string());
        self.settings.theme = name.clone();
        // Keep the chosen theme in the same fields the website and the app
        // read, and stamp it so the newest change wins on every device.
        self.settings
            .extra
            .insert("pagefold_web_theme".to_string(), name.clone());
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .unwrap_or(0);
        self.settings
            .extra
            .insert("theme_updated_at".to_string(), stamp.to_string());
        self.keep_settings();
        self.message = format!("theme {name}");
    }

    pub fn set_font(&mut self, font: &str) {
        self.settings.font = font.to_string();
        self.keep_settings();
        self.message = format!("font {font}");
    }

    pub fn change_size(&mut self, by: f32) {
        self.settings.size = (self.settings.size + by).clamp(12.0, 34.0);
        self.keep_settings();
        self.message = format!("size {}", self.settings.size.round() as i64);
    }

    /// Open a web page or a saved page and put the book in the shelf.
    pub fn open_url(&mut self, url: &str) -> Result<(), String> {
        let url = url.trim();
        if url.is_empty() {
            return Err("the address is empty".to_string());
        }
        if !lumcroft_app::is_web(url) {
            return Err("only http and https addresses open here".to_string());
        }
        let document = lumcroft_web::load(url).map_err(|error| error.to_string())?;
        lumcroft_app::open_page(&self.shelf, url, &document)?;
        let book = self
            .shelf
            .books()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|book| book.location == url)
            .ok_or_else(|| "the page did not stay on the shelf".to_string())?;
        self.history.push(self.book.id.clone());
        self.forward.clear();
        let mut next = Reader::with_book(self.shelf.clone(), book)?;
        next.history = std::mem::take(&mut self.history);
        next.width = self.width;
        next.height = self.height;
        next.relayout(self.width, self.height);
        *self = next;
        Ok(())
    }

    /// Go back to the book that was open before.
    pub fn go_back(&mut self) {
        let Some(id) = self.history.pop() else {
            self.message = "there is no book to go back to".to_string();
            return;
        };
        self.forward.push(self.book.id.clone());
        self.switch_to(&id);
    }

    /// Go forward again after a step back.
    pub fn go_forward(&mut self) {
        let Some(id) = self.forward.pop() else {
            self.message = "there is no book to go forward to".to_string();
            return;
        };
        self.history.push(self.book.id.clone());
        self.switch_to(&id);
    }

    fn switch_to(&mut self, id: &str) {
        let Ok(Some(book)) = self.shelf.book(id) else {
            self.message = "that book is gone".to_string();
            return;
        };
        match Reader::with_book(self.shelf.clone(), book) {
            Ok(mut next) => {
                next.width = self.width;
                next.height = self.height;
                next.relayout(self.width, self.height);
                next.history = std::mem::take(&mut self.history);
                next.forward = std::mem::take(&mut self.forward);
                *self = next;
            }
            Err(error) => self.message = error,
        }
    }

    /// Keep a fetched page as a saved page on the shelf.
    pub fn save_page(&mut self) {
        if !lumcroft_app::is_web(&self.book.location) {
            self.message = "this book is already a file on disk".to_string();
            return;
        }
        // The text of the page is kept when it is fetched, so the shelf copy is
        // the one to save. The open document holds every chapter of the book.
        match lumcroft_app::saved_page(&self.shelf, &self.book.location) {
            Ok(Some(page)) => {
                match lumcroft_app::open_page(&self.shelf, &self.book.location, &page) {
                    Ok(_) => self.message = "page saved".to_string(),
                    Err(error) => self.message = error,
                }
            }
            Ok(None) => self.message = "this page is not saved yet".to_string(),
            Err(error) => self.message = error,
        }
    }

    /// The bottom line: the book, the chapter, the share and the time.
    pub fn status(&self) -> String {
        let mut parts = vec![
            self.title(),
            self.chapter_name(),
            format!("{:.0}%", self.percent()),
        ];
        if let Some(search) = &self.search {
            parts.push(format!("{}/{}", search.current + 1, search.hits.len()));
        }
        if !self.message.is_empty() {
            parts.push(self.message.clone());
        }
        parts.push(self.clock());
        let last = parts.pop().unwrap_or_default();
        let body = parts.join("  .  ");
        let room = self.width as usize;
        if body.chars().count() + 2 + last.chars().count() <= room {
            let gap = room - body.chars().count() - last.chars().count() - 1;
            format!(" {body}{}{last}", " ".repeat(gap))
                .trim_end()
                .to_string()
        } else {
            let room = room.saturating_sub(last.chars().count() + 2);
            format!(" {} {last}", trim(&body, room))
        }
    }

    /// The line under the status line, with a few keys.
    pub fn hint(&self) -> String {
        " space page  j k line  g go  n p chap  / find  Tab side  m mark  ? keys  q quit"
            .to_string()
    }

    /// The local time as HH:MM, from the offset found at the start.
    pub fn clock(&self) -> String {
        let seconds = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or(0)
            + self.offset;
        let minutes = (seconds / 60).rem_euclid(24 * 60);
        format!("{:02}:{:02}", minutes / 60, minutes % 60)
    }

    /// Rows of the sidebar, as (text, chosen) pairs.
    pub fn side_rows(&self) -> Vec<(String, bool)> {
        match self.sidebar {
            None => Vec::new(),
            Some(Side::Contents) => self
                .document
                .chapters
                .iter()
                .enumerate()
                .map(|(index, chapter)| {
                    let name = chapter
                        .title
                        .clone()
                        .filter(|title| !title.trim().is_empty())
                        .unwrap_or_else(|| format!("Chapter {}", index + 1));
                    (name, index == self.chapter_at_top())
                })
                .collect(),
            Some(Side::Highlights) => self
                .highlights
                .iter()
                .map(|highlight| {
                    (
                        format!(
                            "{}  {}",
                            place(self, highlight.chapter, highlight.block),
                            trim(&highlight.text, 30)
                        ),
                        false,
                    )
                })
                .collect(),
            Some(Side::Notes) => self
                .notes
                .iter()
                .map(|note| {
                    (
                        format!(
                            "{}  {}",
                            place(self, note.chapter, note.block),
                            trim(&note.text, 30)
                        ),
                        false,
                    )
                })
                .collect(),
            Some(Side::Bookmarks) => self
                .bookmarks
                .iter()
                .map(|bookmark| {
                    (
                        format!(
                            "{}  {}",
                            place(self, bookmark.chapter, bookmark.block),
                            trim(&bookmark.label, 24)
                        ),
                        false,
                    )
                })
                .collect(),
        }
    }

    /// Handle one key. True means the reader is done.
    pub fn handle(&mut self, key: Key) -> bool {
        if key == Key::Ctrl('c') {
            self.save();
            self.quit = true;
            return true;
        }
        if let Some(picker) = self.picker {
            self.handle_picker(picker, key);
            return self.quit;
        }
        match &mut self.prompt {
            Prompt::Search(buffer) => {
                match key {
                    Key::Char(c) => buffer.push(c),
                    Key::Backspace => {
                        buffer.pop();
                    }
                    Key::Esc => self.prompt = Prompt::None,
                    Key::Enter => {
                        let query = buffer.clone();
                        self.prompt = Prompt::None;
                        self.start_search(&query);
                    }
                    _ => {}
                }
                return false;
            }
            Prompt::Percent(buffer) => {
                match key {
                    Key::Char(c) if c.is_ascii_digit() || c == '.' => buffer.push(c),
                    Key::Backspace => {
                        buffer.pop();
                    }
                    Key::Esc => self.prompt = Prompt::None,
                    Key::Enter => {
                        let text = buffer.clone();
                        self.prompt = Prompt::None;
                        match text.parse::<f32>() {
                            Ok(percent) => self.goto_percent(percent),
                            Err(_) => self.message = "write a number from 0 to 100".to_string(),
                        }
                    }
                    _ => {}
                }
                return false;
            }
            Prompt::Note(buffer) => {
                match key {
                    Key::Char(c) => buffer.push(c),
                    Key::Backspace => {
                        buffer.pop();
                    }
                    Key::Esc => self.prompt = Prompt::None,
                    Key::Enter => {
                        let text = buffer.clone();
                        self.prompt = Prompt::None;
                        self.add_note(&text);
                    }
                    _ => {}
                }
                return false;
            }
            Prompt::Url(buffer) => {
                match key {
                    Key::Char(c) => buffer.push(c),
                    Key::Backspace => {
                        buffer.pop();
                    }
                    Key::Esc => self.prompt = Prompt::None,
                    Key::Enter => {
                        let url = buffer.clone();
                        self.prompt = Prompt::None;
                        if let Err(error) = self.open_url(&url) {
                            self.message = error;
                        }
                    }
                    _ => {}
                }
                return false;
            }
            Prompt::None => {}
        }

        let page = self.page();
        match key {
            Key::Char(' ') | Key::Char('j') | Key::Down | Key::PageDown => {
                self.scroll_by(page as isize)
            }
            Key::Char('k') | Key::Up | Key::PageUp => self.scroll_by(-(page as isize)),
            Key::Char('h') | Key::Left => self.scroll_by(-1),
            Key::Char('l') | Key::Right => self.scroll_by(1),
            Key::Char('G') | Key::End => self.goto_end(),
            Key::Char('g') | Key::Home => self.prompt = Prompt::Percent(String::new()),
            Key::Char('n') => {
                if self.search.is_some() {
                    self.step_hit(true)
                } else {
                    self.next_chapter()
                }
            }
            Key::Char('N') => {
                if self.search.is_some() {
                    self.step_hit(false)
                } else {
                    self.sidebar = Some(Side::Notes);
                }
            }
            Key::Char('p') => self.previous_chapter(),
            Key::Char('/') => self.prompt = Prompt::Search(String::new()),
            Key::Char('m') => self.highlight_current(),
            Key::Char('M') => self.highlight_current(),
            Key::Char('v') => match self.anchor {
                Some(_) => self.highlight_current(),
                None => {
                    self.anchor = Some(self.top);
                    self.message = "selection started, v marks it".to_string();
                }
            },
            Key::Char(c @ '2'..='5') => {
                let index = c as usize - '2' as usize;
                self.colour = COLOURS[index.min(COLOURS.len() - 1)].to_string();
                self.message = format!("colour {}", self.colour);
            }
            Key::Char('H') | Key::Char('c') => {
                self.sidebar = Some(if key == Key::Char('H') {
                    Side::Highlights
                } else {
                    Side::Contents
                });
                self.side_index = 0;
            }
            Key::Char('a') => self.prompt = Prompt::Note(String::new()),
            Key::Char('b') => self.add_bookmark(),
            Key::Char('B') => {
                self.sidebar = Some(Side::Bookmarks);
                self.side_index = 0;
            }
            Key::Char('t') => {
                self.picker = Some(Picker::Theme);
                self.picker_index = 0;
            }
            Key::Char('f') => {
                self.picker = Some(Picker::Font);
                self.picker_index = 0;
            }
            Key::Char('+') | Key::Char('=') => self.change_size(1.0),
            Key::Char('-') => self.change_size(-1.0),
            Key::Char('w') => self.prompt = Prompt::Url(String::new()),
            Key::Char('s') => self.save_page(),
            Key::Char('o') => self.go_back(),
            Key::Char('i') => self.go_forward(),
            Key::Tab => {
                self.sidebar = Some(match self.sidebar {
                    Some(side) => side.next(),
                    None => Side::Contents,
                });
                self.side_index = 0;
            }
            Key::F(1) | Key::Char('?') => self.hints = !self.hints,
            Key::Esc => {
                if self.sidebar.is_some() {
                    self.sidebar = None;
                } else if self.search.is_some() {
                    self.search = None;
                } else {
                    self.save();
                    self.quit = true;
                    return true;
                }
            }
            Key::Char('q') => {
                self.save();
                self.quit = true;
                return true;
            }
            _ => {}
        }
        self.quit
    }

    fn handle_picker(&mut self, picker: Picker, key: Key) {
        let count = match picker {
            Picker::Theme => themes::theme_names().len(),
            Picker::Font => 3,
        };
        match key {
            Key::Char('j') | Key::Down => self.picker_index = (self.picker_index + 1) % count,
            Key::Char('k') | Key::Up => {
                self.picker_index = (self.picker_index + count - 1) % count;
            }
            Key::Enter | Key::Char(' ') => {
                let index = self.picker_index.min(count - 1);
                self.picker = None;
                match picker {
                    Picker::Theme => {
                        // The names come from the one theme file, so a new
                        // theme appears here with no change to this code.
                        let names = themes::theme_names();
                        let name = names[index];
                        self.set_theme(name);
                    }
                    Picker::Font => {
                        let font = ["serif", "sans", "mono"][index];
                        self.set_font(font);
                    }
                }
            }
            Key::Esc | Key::Char('q') => self.picker = None,
            _ => {}
        }
    }

    /// The names in the open picker.
    pub fn picker_rows(&self) -> Vec<(&'static str, bool)> {
        match self.picker {
            None => Vec::new(),
            Some(Picker::Theme) => {
                let names = themes::theme_names();
                let last = names.len().saturating_sub(1);
                names
                    .into_iter()
                    .enumerate()
                    .map(|(index, name)| (name, index == self.picker_index.min(last)))
                    .collect()
            }
            Some(Picker::Font) => ["serif", "sans", "mono"]
                .iter()
                .enumerate()
                .map(|(index, name)| (*name, index == self.picker_index.min(2)))
                .collect(),
        }
    }

    /// Text of the prompt line, when a prompt is open.
    pub fn prompt_text(&self) -> Option<String> {
        match &self.prompt {
            Prompt::None => None,
            Prompt::Search(text) => Some(format!("/{text}")),
            Prompt::Percent(text) => Some(format!("go to {text}%")),
            Prompt::Note(text) => Some(format!("note: {text}")),
            Prompt::Url(text) => Some(format!("open: {text}")),
        }
    }
}

fn load_document(shelf: &Shelf, book: &Book) -> Result<Document, String> {
    if book.source == BookSource::SavedPage || lumcroft_app::is_web(&book.location) {
        // A web book holds every saved chapter, in chapter order.
        if let Some(document) = lumcroft_app::book_document(shelf, &book.location)? {
            return Ok(document);
        }
        return lumcroft_app::saved_page(shelf, &book.location)?
            .ok_or_else(|| "this page is not saved yet, open its address again".to_string());
    }
    lumcroft_core::parse_path(Path::new(&book.location)).map_err(|error| error.to_string())
}

/// Where a mark sits, as chapter and block numbers for the sidebar.
fn place(reader: &Reader, chapter: usize, block: usize) -> String {
    let name = reader
        .document
        .chapters
        .get(chapter)
        .and_then(|chapter| chapter.title.clone())
        .filter(|title| !title.trim().is_empty())
        .unwrap_or_else(|| format!("{}", chapter + 1));
    format!("{}:{} {}", chapter + 1, block + 1, trim(&name, 14))
}

fn trim(text: &str, limit: usize) -> String {
    let text = text.trim().replace('\n', " ");
    if text.chars().count() <= limit {
        return text;
    }
    let cut: String = text.chars().take(limit.saturating_sub(1)).collect();
    format!("{cut}.")
}

/// The offset of this machine from UTC, in seconds, found once from `date`.
fn local_offset() -> i64 {
    let Ok(output) = std::process::Command::new("date").arg("+%z").output() else {
        return 0;
    };
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    parse_offset(&text)
}

fn parse_offset(text: &str) -> i64 {
    let (sign, digits) = match text.as_bytes().first() {
        Some(b'-') => (-1, &text[1..]),
        Some(b'+') => (1, &text[1..]),
        _ => (1, text),
    };
    if digits.len() < 4 {
        return 0;
    }
    let hours: i64 = digits[0..2].parse().unwrap_or(0);
    let minutes: i64 = digits[2..4].parse().unwrap_or(0);
    sign * (hours * 3600 + minutes * 60)
}

/// Map a key from the terminal to a reader key. Nothing here touches the screen.
pub fn key_of(
    code: crossterm::event::KeyCode,
    modifiers: crossterm::event::KeyModifiers,
) -> Option<Key> {
    use crossterm::event::{KeyCode, KeyModifiers};
    if modifiers.contains(KeyModifiers::CONTROL) {
        if let KeyCode::Char(c) = code {
            return Some(Key::Ctrl(c.to_ascii_lowercase()));
        }
    }
    Some(match code {
        KeyCode::Char(c) => Key::Char(c),
        KeyCode::Enter => Key::Enter,
        KeyCode::Esc => Key::Esc,
        KeyCode::Tab => Key::Tab,
        KeyCode::Backspace => Key::Backspace,
        KeyCode::Up => Key::Up,
        KeyCode::Down => Key::Down,
        KeyCode::Left => Key::Left,
        KeyCode::Right => Key::Right,
        KeyCode::PageUp => Key::PageUp,
        KeyCode::PageDown => Key::PageDown,
        KeyCode::Home => Key::Home,
        KeyCode::End => Key::End,
        KeyCode::F(number) => Key::F(number),
        _ => return None,
    })
}

/// Plain text of one block, for a highlight that starts on it.
pub fn block_text(document: &Document, chapter: usize, block: usize) -> String {
    document
        .chapters
        .get(chapter)
        .and_then(|chapter| chapter.blocks.get(block))
        .map(Block::plain_text)
        .unwrap_or_default()
}

/// Style of a row, so a test can see a heading is stronger than a paragraph.
pub fn row_style(row: &Row) -> Style {
    row.style
}
