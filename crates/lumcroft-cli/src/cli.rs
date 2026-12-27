//! The command line itself. The two binaries call `main_entry`.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use lumcroft_core::detect::{self, Format};
use lumcroft_core::parse_path;
use lumcroft_shelf::{Shelf, ShelfError};

use crate::{account_cmd, manual_cmd, read_cmd, shelf_cmd, web_cmd};

#[derive(Parser)]
#[command(
    name = "lumcroft",
    version,
    about = "Inspect a Lumcroft document and use the shelf",
    disable_help_subcommand = true
)]
struct Cli {
    /// Use another shelf file instead of the default one
    #[arg(long, global = true, value_name = "PATH")]
    shelf: Option<PathBuf>,
    #[command(subcommand)]
    command: Command,
}

/// Commands for one web page. A target is a web address or a saved file.
#[derive(Subcommand)]
enum WebCommand {
    /// Read a page as a book and print it
    Read {
        /// A web address or a saved HTML file
        target: String,
        /// Print the document model as JSON instead of plain text
        #[arg(long)]
        json: bool,
    },
    /// Show the title, the block and character counts, and the text
    Inspect {
        /// A web address or a saved HTML file
        target: String,
        /// Print every block that was dropped, with the reason
        #[arg(long)]
        why: bool,
        /// The page address to resolve links against, for a saved file
        #[arg(long, value_name = "URL")]
        base: Option<String>,
    },
}

#[derive(Subcommand)]
enum Command {
    /// Print the parsed document model as JSON
    Dump { file: PathBuf },
    /// Print the plain text of the document
    Text { file: PathBuf },
    /// List every format Lumcroft reads
    Formats,
    /// Read a web page, or show what the reader does with one
    Web {
        #[command(subcommand)]
        command: WebCommand,
    },
    /// Open the reading screen, or the shelf picker when no book is named
    Read {
        /// A file, a web address or a book id
        target: Option<String>,
    },
    /// Use the shelf: the library, positions, marks and settings
    Shelf {
        #[command(subcommand)]
        command: shelf_cmd::ShelfCommand,
    },
    /// Manage collections on the shelf
    Collection {
        #[command(subcommand)]
        command: shelf_cmd::CollectionCommand,
    },
    /// Sign in to your Lumcroft account from the terminal
    Login {
        /// Print the link and code without opening a browser
        #[arg(long)]
        no_browser: bool,
    },
    /// Sign out on this computer and end the session
    Logout,
    /// Show the Lumcroft account signed in on this computer
    Whoami,
    /// List the manual topics, or print one topic
    Help {
        /// A topic id, such as read-aloud
        topic: Option<String>,
    },
}

/// The one entry point of `lumcroft` and `lumcroft-cli`.
pub fn main_entry() -> ExitCode {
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
    let shelf_path = cli.shelf;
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
        Command::Web { command } => match command {
            WebCommand::Read { target, json } => web_cmd::read(&target, json)?,
            WebCommand::Inspect { target, why, base } => web_cmd::inspect(&target, why, base)?,
        },
        Command::Read { target } => {
            let shelf = open_shelf(shelf_path.as_deref())?;
            read_cmd::run(shelf, target)?;
        }
        Command::Shelf { command } => {
            let shelf = open_shelf(shelf_path.as_deref())?;
            shelf_cmd::run(command, &shelf)?;
        }
        Command::Collection { command } => {
            let shelf = open_shelf(shelf_path.as_deref())?;
            shelf_cmd::run_collection(command, &shelf)?;
        }
        Command::Login { no_browser } => account_cmd::login(no_browser)?,
        Command::Logout => account_cmd::logout()?,
        Command::Whoami => account_cmd::whoami()?,
        Command::Help { topic } => manual_cmd::print(topic.as_deref())?,
    }
    Ok(())
}

/// Open the shelf file that the flags name, or the shelf of the signed in
/// account.
///
/// The installed app keeps its account in the system keychain. The terminal
/// reads the same entry and reaches the same Worker shelf as the desktop app
/// and the web reader. Without a signed in account, the development database
/// (`DATABASE_URL` and `PAGEFOLD_USER_ID`) still works. `--shelf <path>`
/// always opens one shelf file on purpose.
fn open_shelf(path: Option<&Path>) -> Result<Shelf, String> {
    if let Some(path) = path {
        return Shelf::open(path).map_err(|error| error.to_string());
    }
    let folder = Shelf::data_dir().ok_or_else(|| {
        "Lumcroft cannot find the folder for your shelf on this computer".to_string()
    })?;
    if let Some(account) = lumcroft_account::saved_account() {
        let token = account.token()?;
        return Shelf::remote(
            &lumcroft_account::api_url(),
            token,
            folder.join(lumcroft_shelf::SHELF_FILE),
        )
        .map_err(|error| {
            format!(
                "cannot open your Lumcroft account shelf: {error}; run `lumcroft login` to sign in again"
            )
        });
    }
    match Shelf::open_default() {
        Ok(shelf) => Ok(shelf),
        Err(ShelfError::NotSignedIn) | Err(ShelfError::NoDatabase) => Err(
            "no Lumcroft account is signed in on this computer; run `lumcroft login` to sign in, or pass --shelf <path> for a local shelf file that works offline".to_string(),
        ),
        Err(error) => Err(error.to_string()),
    }
}

/// Print the format table that the README also lists.
fn print_formats() {
    let formats = detect::supported();
    let widest_name = formats
        .iter()
        .map(|format| format.as_str().len())
        .max()
        .unwrap_or(0);

    println!("Lumcroft reads {} kinds of file:", formats.len());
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
