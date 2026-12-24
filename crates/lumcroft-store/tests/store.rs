//! The old store files are read and never written.

use std::path::PathBuf;

use lumcroft_store::{Legacy, Theme};

fn folder(name: &str) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let folder = std::env::temp_dir().join(format!("lumcroft-store-{name}-{nanos}"));
    std::fs::create_dir_all(&folder).expect("create the folder");
    folder
}

#[test]
fn a_folder_with_no_old_files_gives_defaults() {
    let folder = folder("empty");
    let legacy = Legacy::open(&folder);
    assert!(legacy.library().is_empty());
    let settings = legacy.settings();
    assert_eq!(settings.theme, Theme::Light);
    assert_eq!(settings.font_size, 19.0);

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn the_library_comes_back_with_the_newest_book_first() {
    let folder = folder("library");
    std::fs::write(
        folder.join("library.json"),
        r#"[{"path":"/books/old.epub","title":"Old","last_opened":10},
            {"path":"/books/new.pdf","title":"New","last_opened":99}]"#,
    )
    .expect("write the library");
    std::fs::write(
        folder.join("settings.json"),
        r#"{"theme":"dark","font_size":22.0,"font_family":"mono"}"#,
    )
    .expect("write the settings");

    let legacy = Legacy::open(&folder);
    let library = legacy.library();
    assert_eq!(library.len(), 2);
    assert_eq!(library[0].title, "New");
    assert_eq!(library[1].title, "Old");

    let settings = legacy.settings();
    assert_eq!(settings.theme, Theme::Dark);
    assert_eq!(settings.font_size, 22.0);

    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn a_read_leaves_the_old_files_alone() {
    let folder = folder("readonly");
    let library = r#"[{"path":"/books/one.epub","title":"One"}]"#;
    std::fs::write(folder.join("library.json"), library).expect("write the library");

    let legacy = Legacy::open(&folder);
    let _ = legacy.library();
    let again = std::fs::read_to_string(folder.join("library.json")).expect("read it back");
    assert_eq!(again, library, "the file did not change");
    assert!(
        !folder.join("settings.json").exists(),
        "nothing was written"
    );

    let _ = std::fs::remove_dir_all(&folder);
}
