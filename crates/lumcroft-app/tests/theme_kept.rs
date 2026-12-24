//! One theme name paints the whole app, so a change of type must keep it.
//!
//! The app theme lives in the theme field of the shelf settings. The reader
//! settings live in the same record, so saving them must not write the old
//! reading mode over the theme name.

use std::path::Path;

use lumcroft_app::{save_settings, settings, shelf_at, FontFamily, Shelf};

fn shelf(name: &str) -> Shelf {
    let folder = std::env::temp_dir().join(format!("pagefold-theme-{name}"));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    shelf_at(folder.join("shelf.json")).unwrap()
}

#[test]
fn a_change_of_type_keeps_the_theme_name() {
    let shelf = shelf("kept");
    let mut stored = shelf.settings().unwrap();
    stored.theme = "forest".to_string();
    shelf.set_settings(stored).unwrap();

    let mut wanted = settings(&shelf).unwrap();
    wanted.font_family = FontFamily::Sans;
    wanted.font_size = 21.0;
    save_settings(&shelf, wanted).unwrap();

    assert_eq!(shelf.settings().unwrap().theme, "forest");
    let kept = settings(&shelf).unwrap();
    assert_eq!(kept.font_family, FontFamily::Sans);
    assert_eq!(kept.font_size, 21.0);
}

#[test]
fn a_theme_that_was_never_picked_stays_at_the_default() {
    let shelf = shelf("default");
    let mut wanted = settings(&shelf).unwrap();
    wanted.line_height = 1.8;
    save_settings(&shelf, wanted).unwrap();
    assert_eq!(shelf.settings().unwrap().theme, "leather");
}

#[test]
fn every_theme_name_survives_the_shelf() {
    let shelf = shelf("names");
    for name in ["paper", "night", "sepia", "forest", "high-contrast"] {
        let mut stored = shelf.settings().unwrap();
        stored.theme = name.to_string();
        shelf.set_settings(stored).unwrap();
        let mut wanted = settings(&shelf).unwrap();
        wanted.page_margin = 64;
        save_settings(&shelf, wanted).unwrap();
        assert_eq!(shelf.settings().unwrap().theme, name, "{name} was lost");
    }
}

#[test]
fn the_shelf_file_is_where_the_name_lives() {
    let folder = std::env::temp_dir().join("pagefold-theme-file");
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    let path = folder.join("shelf.json");
    let shelf = shelf_at(&path).unwrap();
    let mut stored = shelf.settings().unwrap();
    stored.theme = "ember".to_string();
    shelf.set_settings(stored).unwrap();
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.contains("ember"), "the name is in the shelf file");
    assert!(Path::new(&path).exists());
}
