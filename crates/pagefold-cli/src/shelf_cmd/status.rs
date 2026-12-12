//! `pagefold shelf status`: where the shelf keeps its data, and why.

use pagefold_shelf::Shelf;

pub fn run(shelf: &Shelf) -> Result<(), String> {
    let status = shelf.storage();
    let mode = match status.mode {
        pagefold_shelf::StorageMode::Database => "database",
        pagefold_shelf::StorageMode::LocalFile => "local file",
    };
    println!("mode: {mode}");
    println!("place: {}", status.place);
    println!(
        "books: {}",
        shelf.books().map_err(|error| error.to_string())?.len()
    );
    println!("{}", status.sentence());
    if status.reason.is_some() {
        println!("to copy this shelf into the database, run: pagefold shelf sync --to-database");
    }
    Ok(())
}
