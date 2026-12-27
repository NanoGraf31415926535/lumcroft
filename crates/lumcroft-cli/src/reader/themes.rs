//! The theme list of the terminal reader.
//!
//! The list is the same file the desktop window reads,
//! `apps/desktop/src/themes.json`. One theme is one entry there, and the app,
//! the reader and this terminal all show the same names and the same colours.

use std::sync::OnceLock;

use ratatui::style::Color;
use serde::Deserialize;

/// The file, read when the program is built.
const THEMES_JSON: &str = include_str!("../../../../apps/desktop/src/themes.json");

/// The colours of one theme.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Palette {
    pub fg: Color,
    pub bg: Color,
    pub dim: Color,
    pub accent: Color,
}

#[derive(Debug, Deserialize)]
struct File {
    themes: std::collections::BTreeMap<String, Theme>,
}

/// One theme, as the file describes it.
#[derive(Debug, Deserialize)]
pub struct Theme {
    pub name: String,
    pub order: u32,
    pub label: String,
    pub note: String,
    pub base: String,
    pub colors: std::collections::BTreeMap<String, String>,
    pub highlights: Vec<String>,
}

impl Theme {
    /// One colour of the theme, as the terminal draws it.
    pub fn color(&self, token: &str) -> Color {
        let value = self
            .colors
            .get(token)
            .unwrap_or_else(|| panic!("{} has no {token}", self.name));
        let (red, green, blue) =
            rgb(value).unwrap_or_else(|| panic!("{} has a bad colour for {token}", self.name));
        Color::Rgb(red, green, blue)
    }
}

/// The name that a saved setting stands for. Old names keep their look.
pub fn resolve(name: &str) -> &str {
    match name {
        "light" => "paper",
        "dark" => "ink",
        "black" => "night",
        other => other,
    }
}

/// Every theme, in the order of the file.
pub fn themes() -> &'static [Theme] {
    static LIST: OnceLock<Vec<Theme>> = OnceLock::new();
    LIST.get_or_init(|| {
        let file: File =
            serde_json::from_str(THEMES_JSON).expect("themes.json holds the theme list");
        let mut list: Vec<Theme> = file.themes.into_values().collect();
        list.sort_by_key(|theme| theme.order);
        list
    })
}

/// The names of every theme, for the picker.
pub fn theme_names() -> Vec<&'static str> {
    themes().iter().map(|theme| theme.name.as_str()).collect()
}

/// The canonical theme name for a name or an old alias.
pub fn canonical_name(name: &str) -> Option<&'static str> {
    let wanted = resolve(name.trim());
    themes()
        .iter()
        .find(|theme| theme.name == wanted)
        .map(|theme| theme.name.as_str())
}

/// The theme with this name, or the first theme when the name is unknown.
pub fn theme(name: &str) -> &'static Theme {
    let wanted = resolve(name);
    themes()
        .iter()
        .find(|theme| theme.name == wanted)
        .unwrap_or_else(|| &themes()[0])
}

/// The theme that the account shelf chose.
///
/// The website keeps the chosen theme in `extra.pagefold_web_theme` and the
/// desktop app keeps it in `theme`. Either one can carry it, so both are read.
/// Old names light, dark and black still find their theme.
pub fn chosen(settings: &lumcroft_shelf::Settings) -> String {
    if let Some(name) = settings
        .extra
        .get("pagefold_web_theme")
        .and_then(|value| canonical_name(value))
    {
        return name.to_string();
    }
    if let Some(name) = canonical_name(&settings.theme) {
        return name.to_string();
    }
    theme(&settings.theme).name.clone()
}

/// The colours of the reading screen for this theme name.
pub fn palette(name: &str) -> Palette {
    let theme = theme(name);
    Palette {
        fg: theme.color("readerText"),
        bg: theme.color("readerPaper"),
        dim: theme.color("muted"),
        accent: theme.color("accent"),
    }
}

/// The three channels of a colour such as 1a2b3c.
fn rgb(value: &str) -> Option<(u8, u8, u8)> {
    let clean = value.trim().trim_start_matches('#');
    let size = if clean.len() == 3 { 1 } else { 2 };
    let mut parts = [0u8; 3];
    for (index, part) in parts.iter_mut().enumerate() {
        let start = index * size;
        let text = clean.get(start..start + size)?;
        let value = if size == 1 {
            u8::from_str_radix(text, 16).ok()? * 17
        } else {
            u8::from_str_radix(text, 16).ok()?
        };
        *part = value;
    }
    Some((parts[0], parts[1], parts[2]))
}

/// The contrast of two colours, from 1 to 21. Used by the test only.
#[cfg(test)]
fn contrast(first: &str, second: &str) -> f64 {
    let one = luminance(first);
    let two = luminance(second);
    (one.max(two) + 0.05) / (one.min(two) + 0.05)
}

#[cfg(test)]
fn luminance(value: &str) -> f64 {
    let Some((red, green, blue)) = rgb(value) else {
        return 0.0;
    };
    let parts = [red, green, blue].map(|channel| {
        let ratio = f64::from(channel) / 255.0;
        if ratio <= 0.039_28 {
            ratio / 12.92
        } else {
            ((ratio + 0.055) / 1.055).powf(2.4)
        }
    });
    0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn colour(theme: &Theme, token: &str) -> String {
        theme
            .colors
            .get(token)
            .unwrap_or_else(|| panic!("{} has no {token}", theme.name))
            .clone()
    }

    #[test]
    fn the_file_holds_twelve_themes_or_more() {
        assert!(themes().len() >= 12, "only {} themes", themes().len());
    }

    #[test]
    fn every_theme_defines_every_token() {
        let tokens = [
            "page",
            "surface",
            "raised",
            "text",
            "muted",
            "accent",
            "onAccent",
            "accentSoft",
            "border",
            "focus",
            "selection",
            "selectionText",
            "rail",
            "header",
            "readerPaper",
            "readerText",
            "readerBorder",
            "card",
            "row",
            "dialog",
            "button",
            "buttonText",
            "scrollbar",
            "danger",
            "tintSoft",
            "tint",
            "tintStrong",
            "shadow",
            "shadowSoft",
            "overlay",
            "gutterShade",
            "leafShade",
        ];
        for theme in themes() {
            for token in tokens {
                let value = colour(theme, token);
                assert!(!value.is_empty(), "{} has an empty {token}", theme.name);
            }
            assert_eq!(
                theme.highlights.len(),
                5,
                "{} needs five highlights",
                theme.name
            );
            assert!(!theme.note.is_empty(), "{} needs a note", theme.name);
            assert!(!theme.label.is_empty(), "{} needs a label", theme.name);
        }
    }

    #[test]
    fn the_names_are_unique_and_lowercase() {
        let mut names: Vec<&str> = themes().iter().map(|theme| theme.name.as_str()).collect();
        let count = names.len();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), count, "two themes share a name");
        for name in names {
            assert!(
                name.chars().all(|letter| letter.is_ascii_lowercase()
                    || letter.is_ascii_digit()
                    || letter == '-'),
                "{name} is not a plain name"
            );
        }
    }

    #[test]
    fn the_page_keeps_its_contrast() {
        for theme in themes() {
            let pairs = [
                ("readerText", "readerPaper", 4.5),
                ("text", "page", 4.5),
                ("text", "surface", 4.5),
                ("muted", "page", 4.5),
                ("onAccent", "accent", 3.0),
                ("buttonText", "button", 4.5),
            ];
            for (ink, paper, need) in pairs {
                let value = contrast(&colour(theme, ink), &colour(theme, paper));
                assert!(
                    value >= need,
                    "{} {ink} on {paper} is {value:.2}, needs {need}",
                    theme.name
                );
            }
        }
    }

    #[test]
    fn an_unknown_name_reads_as_the_first_theme() {
        let first = themes()[0].name.clone();
        assert_eq!(theme("no-such-theme").name, first);
        assert_eq!(theme("sepia").name, "sepia");
    }

    #[test]
    fn the_old_names_still_find_a_theme() {
        assert_eq!(theme("light").name, "paper");
        assert_eq!(theme("dark").name, "ink");
        assert_eq!(theme("black").name, "night");
    }

    #[test]
    fn the_picker_names_match_the_file() {
        let names = theme_names();
        assert_eq!(names.len(), themes().len());
        assert!(names.contains(&"paper"));
        assert!(names.contains(&"night"));
    }

    #[test]
    fn the_reading_screen_takes_the_theme_colours() {
        let palette = palette("ink");
        assert_eq!(palette.bg, theme("ink").color("readerPaper"));
        assert_eq!(palette.fg, theme("ink").color("readerText"));
        assert_eq!(palette.accent, theme("ink").color("accent"));
        assert_eq!(palette.dim, theme("ink").color("muted"));
        assert_ne!(palette.bg, palette.fg);
    }

    #[test]
    fn every_theme_in_the_file_can_be_chosen_and_drawn() {
        for theme in themes() {
            assert_eq!(canonical_name(&theme.name), Some(theme.name.as_str()));
            let palette = palette(&theme.name);
            assert_ne!(palette.bg, palette.fg, "{} is readable", theme.name);
        }
        for name in ["leather", "paper", "night"] {
            assert_eq!(canonical_name(name), Some(name));
        }
        assert_eq!(canonical_name("light"), Some("paper"));
        assert_eq!(canonical_name("dark"), Some("ink"));
        assert_eq!(canonical_name("black"), Some("night"));
        assert_eq!(canonical_name("no-such-theme"), None);
    }

    #[test]
    fn the_account_theme_wins_over_the_old_setting() {
        let mut settings = lumcroft_shelf::Settings {
            theme: "night".to_string(),
            ..Default::default()
        };
        assert_eq!(chosen(&settings), "night");
        settings
            .extra
            .insert("pagefold_web_theme".to_string(), "paper".to_string());
        assert_eq!(chosen(&settings), "paper");
        settings.theme = "leather".to_string();
        settings
            .extra
            .insert("pagefold_web_theme".to_string(), "dark".to_string());
        assert_eq!(chosen(&settings), "ink");
    }
}
