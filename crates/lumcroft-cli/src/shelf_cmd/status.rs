//! `lumcroft shelf status`: where the shelf keeps its data, and why.

use lumcroft_shelf::Shelf;

pub fn run(shelf: &Shelf) -> Result<(), String> {
    let status = shelf.storage();
    let mode = match status.mode {
        lumcroft_shelf::StorageMode::Database => "database",
        lumcroft_shelf::StorageMode::LocalFile => "local file",
    };
    println!("mode: {mode}");
    println!("place: {}", status.place);
    println!(
        "books: {}",
        shelf.books().map_err(|error| error.to_string())?.len()
    );
    println!("{}", status.sentence());
    Ok(())
}
