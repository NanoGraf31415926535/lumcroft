//! `lumcroft shelf sync`: read the account shelf and its theme, or copy a
//! local shelf file into the database once.

use lumcroft_shelf::Shelf;

pub fn run(shelf: &Shelf, to_database: bool) -> Result<(), String> {
    if to_database {
        let report = shelf
            .sync_to_database()
            .map_err(|error| error.to_string())?;
        println!("copied one way into the database: {}", report.line());
        return Ok(());
    }
    if shelf.is_database() {
        let settings = shelf.settings().map_err(|error| error.to_string())?;
        let books = shelf.books().map_err(|error| error.to_string())?.len();
        let theme = crate::reader::themes::chosen(&settings);
        println!("the account shelf is read and written directly: {books} books");
        println!("account theme: {theme}");
        return Ok(());
    }
    Err(
        "this is a local shelf file; run `lumcroft login` to use the account shelf, or `lumcroft shelf sync --to-database` to copy it into a database"
            .to_string(),
    )
}
