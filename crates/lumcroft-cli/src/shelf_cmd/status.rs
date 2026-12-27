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
    let settings = shelf.settings().map_err(|error| error.to_string())?;
    println!("theme: {}", crate::reader::themes::chosen(&settings));
    if shelf.is_database() {
        if let Some(account) = lumcroft_account::saved_account() {
            let who = if account.email.trim().is_empty() {
                account.user_id
            } else {
                account.email
            };
            println!("account: {who}");
        }
    }
    println!("{}", status.sentence());
    Ok(())
}
