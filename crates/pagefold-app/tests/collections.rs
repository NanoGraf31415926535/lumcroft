//! Collection membership is kept by collection id in the library entries.
//!
//! Three books: one in two collections, one in one collection, and one in
//! none. Filtering by an id shows only the books that belong to it.

use std::path::{Path, PathBuf};

use pagefold_app::{library, open_file, shelf_at, Collection, LibraryEntry, Shelf};

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../pagefold-core/tests/fixtures")
        .join(name)
}

fn open(shelf: &Shelf, name: &str) -> String {
    let path = fixture(name);
    let document = pagefold_core::parse_path(&path).unwrap();
    open_file(shelf, &path, &document).unwrap().id
}

fn in_collection(entries: &[LibraryEntry], id: &str) -> Vec<String> {
    entries
        .iter()
        .filter(|entry| entry.collections.iter().any(|known| known == id))
        .map(|entry| entry.title.clone())
        .collect()
}

#[test]
fn library_entries_carry_collection_ids_and_filter_by_them() {
    let folder = std::env::temp_dir().join(format!("pagefold-collections-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).unwrap();
    let shelf = shelf_at(folder.join("shelf.json")).unwrap();

    let evening = shelf.add_collection(Collection::new("Evening")).unwrap();
    let travel = shelf.add_collection(Collection::new("Travel")).unwrap();
    let both = open(&shelf, "sample.html");
    let one = open(&shelf, "sample.txt");
    let none = open(&shelf, "sample.md");

    shelf.add_to_collection(&both, &evening.id).unwrap();
    shelf.add_to_collection(&both, &travel.id).unwrap();
    shelf.add_to_collection(&one, &evening.id).unwrap();

    let entries = library(&shelf).unwrap();
    let both_entry = entries.iter().find(|entry| entry.id == both).unwrap();
    let one_entry = entries.iter().find(|entry| entry.id == one).unwrap();
    let none_entry = entries.iter().find(|entry| entry.id == none).unwrap();
    assert_eq!(both_entry.collections.len(), 2);
    assert!(both_entry.collections.contains(&evening.id));
    assert!(both_entry.collections.contains(&travel.id));
    assert_eq!(one_entry.collections, vec![evening.id.clone()]);
    assert!(none_entry.collections.is_empty());

    let evening_books: Vec<&str> = entries
        .iter()
        .filter(|entry| entry.collections.contains(&evening.id))
        .map(|entry| entry.id.as_str())
        .collect();
    assert!(evening_books.contains(&both.as_str()));
    assert!(evening_books.contains(&one.as_str()));
    assert!(!evening_books.contains(&none.as_str()));
    assert_eq!(in_collection(&entries, &travel.id).len(), 1);
    assert_eq!(in_collection(&entries, &evening.id).len(), 2);

    // A collection name is not an id.
    assert!(in_collection(&entries, "Evening").is_empty());
    let _ = std::fs::remove_dir_all(&folder);
}
