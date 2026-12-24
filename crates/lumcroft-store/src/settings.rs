//! Reader settings, kept between runs.

use serde::{Deserialize, Serialize};

/// Version of the settings file. Increase it when a change needs a migration.
///
/// Version 2 adds `font`, `font_weight`, `indent` and `paragraph_spacing`. An
/// older file keeps the look it had: the indent and the paragraph space come
/// from its `paragraph_indent` switch.
/// Version 3 makes two pages the default on a wide window. An older file that
/// kept one page had the old default, not always a choice.
pub const SETTINGS_VERSION: u32 = 3;

/// Font family choice for the book text.
///
/// The app chooses one of the faces in `apps/desktop/src/fonts.json`. This
/// three part choice is still what the shelf keeps for the terminal, so it
/// follows the chosen face.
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

/// How a page leaves the screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Turn {
    Slide,
    Fade,
    Off,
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
    /// The face of the reader, by the id of the list in `fonts.json`. Empty
    /// means the app picks the face for `font_family`.
    pub font: String,
    pub font_size: f32,
    /// The weight of the text, from 300 to 800. A face with one weight keeps it.
    pub font_weight: u16,
    pub line_height: f32,
    /// Widest line of text, in pixels. The reader keeps the line in a band.
    pub text_width: u32,
    /// Space between the text and the left and right window edge, in pixels.
    pub page_margin: u32,
    pub alignment: Alignment,
    pub hyphenation: bool,
    /// Whitespace at the first line of a paragraph, in em. Zero means none.
    pub indent: f32,
    /// Space between two paragraphs, in em.
    pub paragraph_spacing: f32,
    /// The switch of an older reader. Kept so an old file still means what it
    /// meant; the app uses `indent` and `paragraph_spacing` instead.
    pub paragraph_indent: bool,
    pub theme: Theme,
    /// Two page spread on wide windows.
    pub spread: bool,
    /// The choice of page turn.
    pub turn: Turn,
    /// Length of the page turn in milliseconds. Zero turns pages with no animation.
    pub animation_ms: u32,
    pub reduced_motion: bool,
    pub page_turn_sound: bool,
    /// Read a page that JavaScript builds through a reader service. On by
    /// default, because those pages give almost no text otherwise.
    #[serde(default = "reader_service_default")]
    pub reader_service: bool,
    /// The chosen system voice, by its URI or its name. Empty means the system
    /// default voice.
    pub voice: String,
    /// Speed of the voice, from 0.5 to 3.0. Normal is 1.0.
    pub voice_speed: f32,
    /// Pitch of the voice, from 0.5 to 2.0. Normal is 1.0.
    pub voice_pitch: f32,
    /// The saved interface language code, or empty when the account has no
    /// choice yet.
    #[serde(default)]
    pub language: String,
}

/// The reader service is on for a settings file that predates the key.
fn reader_service_default() -> bool {
    true
}

/// The longest face id that the reader keeps.
const MAX_FONT_ID: usize = 40;

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: SETTINGS_VERSION,
            font_family: FontFamily::Serif,
            font: String::new(),
            font_size: 19.0,
            font_weight: 400,
            line_height: 1.7,
            text_width: 640,
            page_margin: 48,
            alignment: Alignment::Justified,
            hyphenation: true,
            indent: 1.6,
            paragraph_spacing: 0.0,
            paragraph_indent: true,
            theme: Theme::Light,
            spread: true,
            turn: Turn::Slide,
            animation_ms: 200,
            reduced_motion: false,
            page_turn_sound: false,
            reader_service: true,
            voice: String::new(),
            voice_speed: 1.0,
            voice_pitch: 1.0,
            language: String::new(),
        }
    }
}

impl Settings {
    /// Keep every value inside a range the reader can show.
    pub fn clamp(&mut self) {
        self.font = clean_font(&self.font);
        self.font_weight = self.font_weight.clamp(300, 800);
        self.font_size = self.font_size.clamp(12.0, 34.0);
        self.line_height = self.line_height.clamp(1.2, 2.4);
        self.text_width = self.text_width.clamp(320, 1200);
        self.page_margin = self.page_margin.clamp(8, 160);
        self.indent = self.indent.clamp(0.0, 2.5);
        self.paragraph_spacing = self.paragraph_spacing.clamp(0.0, 1.5);
        // A page turn is short. A long one reads as a wait, not as a turn.
        self.animation_ms = self.animation_ms.min(400);
        self.voice = self.voice.trim().chars().take(200).collect();
        self.voice_speed = self.voice_speed.clamp(0.5, 3.0);
        self.voice_pitch = self.voice_pitch.clamp(0.5, 2.0);
        if self.version < 2 {
            // An older reader chose either an indent or space between
            // paragraphs. Keep the look that was chosen.
            self.indent = if self.paragraph_indent { 1.6 } else { 0.0 };
            self.paragraph_spacing = if self.paragraph_indent { 0.0 } else { 0.85 };
        }
        if self.version < 3 {
            // The older default was one page. A file from before version 3
            // starts with the new two-page default once.
            self.spread = true;
        }
        if self.version < SETTINGS_VERSION {
            self.version = SETTINGS_VERSION;
        }
    }
}

/// A face id with nothing in it that the list cannot hold.
fn clean_font(font: &str) -> String {
    font.trim()
        .chars()
        .filter(|letter| letter.is_ascii_alphanumeric() || *letter == '-')
        .take(MAX_FONT_ID)
        .collect()
}
