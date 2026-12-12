//! Command line tool to inspect Pagefold documents.

use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use pagefold_core::detect::{self, Format};
use pagefold_core::parse_path;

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
    /// List every format Pagefold reads
    Formats,
    /// Read a web page as a book and print it
    Web {
        url: String,
        /// Print the document model as JSON instead of plain text
        #[arg(long)]
        json: bool,
    },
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

fn run(cli: Cli) -> Result<(), String> {
    match cli.command {
        Command::Dump { file } => {
            let document = parse_path(&file).map_err(|error| error.to_string())?;
            let json = serde_json::to_string_pretty(&document)
                .map_err(|error| format!("cannot write JSON: {error}"))?;
            println!("{json}");
        }
        Command::Text { file } => {
            let document = parse_path(&file).map_err(|error| error.to_string())?;
            println!("{}", document.plain_text());
        }
        Command::Formats => print_formats(),
        Command::Web { url, json } => {
            let document = pagefold_web::load(&url).map_err(|error| error.to_string())?;
            if json {
                let model = serde_json::to_string_pretty(&document)
                    .map_err(|error| format!("cannot write JSON: {error}"))?;
                println!("{model}");
            } else {
                println!("{}", document.plain_text());
            }
        }
    }
    Ok(())
}

/// Print the format table that the README also lists.
fn print_formats() {
    let formats = detect::supported();
    let widest_name = formats
        .iter()
        .map(|format| format.as_str().len())
        .max()
        .unwrap_or(0);

    println!("Pagefold reads {} kinds of file:", formats.len());
    for format in formats {
        let mut endings = format.extensions().join(", ");
        if format == Format::Fallback {
            endings = "any other text file".to_string();
        }
        println!(
            "  {:<width$}  {:<28}  {}",
            format.as_str(),
            endings,
            format.description(),
            width = widest_name
        );
    }
}
