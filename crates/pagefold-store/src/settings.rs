//! Reader settings, kept between runs.

use serde::{Deserialize, Serialize};

/// Version of the settings file. Increase it when a change needs a migration.
pub const SETTINGS_VERSION: u32 = 1;

/// Font family choice for the book text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FontFamily {
    Serif,
    Sans,
    Mono,
}

/// Text alignment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Alignment {
    Left,
    Justified,
}

/// Paper and ink colour.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Theme {
    Light,
    Sepia,
    Dark,
    Black,
}

/// Everything the reader remembers about how a book looks.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub version: u32,
    pub font_family: FontFamily,
    pub font_size: f32,
    pub line_height: f32,
    /// Widest line of text, in pixels.
    pub text_width: u32,
    /// Space between the text and the window edge, in pixels.
    pub page_margin: u32,
    pub alignment: Alignment,
    pub hyphenation: bool,
    /// True shows a paragraph indent, false shows space between paragraphs.
    pub paragraph_indent: bool,
    pub theme: Theme,
    /// Two page spread on wide windows.
    pub spread: bool,
    /// Length of the page turn in milliseconds. Zero turns pages with no animation.
    pub animation_ms: u32,
    pub reduced_motion: bool,
    pub page_turn_sound: bool,
    /// Read a page that JavaScript builds through a reader service. On by
    /// default, because those pages give almost no text otherwise.
    #[serde(default = "reader_service_default")]
    pub reader_service: bool,
}

/// The reader service is on for a settings file that predates the key.
fn reader_service_default() -> bool {
    true
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: SETTINGS_VERSION,
            font_family: FontFamily::Serif,
            font_size: 19.0,
            line_height: 1.7,
            text_width: 640,
            page_margin: 48,
            alignment: Alignment::Justified,
            hyphenation: true,
            paragraph_indent: true,
            theme: Theme::Light,
            spread: false,
            animation_ms: 320,
            reduced_motion: false,
            page_turn_sound: false,
            reader_service: true,
        }
    }
}

impl Settings {
    /// Keep every value inside a range the reader can show.
    pub fn clamp(&mut self) {
        self.font_size = self.font_size.clamp(12.0, 34.0);
        self.line_height = self.line_height.clamp(1.2, 2.4);
        self.text_width = self.text_width.clamp(320, 1200);
        self.page_margin = self.page_margin.clamp(8, 160);
        self.animation_ms = self.animation_ms.min(1200);
        if self.version == 0 {
            self.version = SETTINGS_VERSION;
        }
    }
}
