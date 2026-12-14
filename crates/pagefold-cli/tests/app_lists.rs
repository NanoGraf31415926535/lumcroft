//! The app has its own copy of the list of openable endings. This test keeps
//! it in step with `pagefold-cli formats`.

use pagefold_core::detect::{self, Format};

/// Endings that the reader opens, in the order the app lists them.
fn openable_endings() -> Vec<&'static str> {
    let refused = [Format::Doc, Format::Cbr];
    detect::supported()
        .into_iter()
        .filter(|format| !refused.contains(format))
        .flat_map(|format| format.extensions().iter().copied())
        .collect()
}

fn read_app_file(relative: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(relative);
    std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

#[test]
fn the_desktop_picker_lists_every_ending() {
    let source = read_app_file("apps/desktop/src/openable.ts");
    for ending in openable_endings() {
        assert!(
            source.contains(&format!("\"{ending}\"")),
            "apps/desktop/src/openable.ts has no \"{ending}\""
        );
    }
}

#[test]
fn the_rust_side_lists_every_ending() {
    let source = read_app_file("apps/desktop/src-tauri/src/lib.rs");
    for ending in openable_endings() {
        assert!(
            source.contains(&format!("\"{ending}\"")),
            "the OPENABLE list has no \"{ending}\""
        );
    }
}

#[test]
fn refused_endings_stay_out_of_the_picker() {
    let source = read_app_file("apps/desktop/src/api.ts");
    for ending in ["doc", "cbr"] {
        assert!(
            !source.contains(&format!("\"{ending}\"")),
            "{ending} must not be offered"
        );
    }
}
