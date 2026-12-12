//! Command line tool to inspect Pagefold documents.

use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use pagefold_core::{parse_path, Error, Result};

#[derive(Parser)]
#[command(name = "pagefold-cli", version, about = "Inspect a Pagefold document")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Print the parsed document model as JSON
    Dump { file: PathBuf },
    /// Print the plain text of the document
    Text { file: PathBuf },
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    match run(cli) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("error: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run(cli: Cli) -> Result<()> {
    match cli.command {
        Command::Dump { file } => {
            let document = parse_path(&file)?;
            let json = serde_json::to_string_pretty(&document).map_err(|error| {
                Error::InvalidDocument {
                    message: format!("cannot write JSON: {error}"),
                }
            })?;
            println!("{json}");
        }
        Command::Text { file } => {
            let document = parse_path(&file)?;
            println!("{}", document.plain_text());
        }
    }
    Ok(())
}
