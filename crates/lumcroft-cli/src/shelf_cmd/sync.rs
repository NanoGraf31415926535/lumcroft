//! `lumcroft shelf sync --to-database`: a one way copy into the database.

use lumcroft_shelf::Shelf;

pub fn run(shelf: &Shelf, to_database: bool) -> Result<(), String> {
    if !to_database {
        return Err("say where to copy: lumcroft shelf sync --to-database".to_string());
    }
    let report = shelf
        .sync_to_database()
        .map_err(|error| error.to_string())?;
    println!("copied one way into the database: {}", report.line());
    Ok(())
}
