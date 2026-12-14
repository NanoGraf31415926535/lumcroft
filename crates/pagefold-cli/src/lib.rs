//! Parts of the Pagefold command line that are not the command line itself.
//!
//! The reading screen lives here, apart from the binary, so a test can drive
//! its keys and read its frames without a terminal. The two binaries,
//! `pagefold` and `pagefold-cli`, both call [`main_entry`].

mod cli;
mod manual_cmd;
mod read_cmd;
mod shelf_cmd;
mod web_cmd;

pub mod reader;

pub use cli::main_entry;
