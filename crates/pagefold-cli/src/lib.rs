//! Parts of the Pagefold command line that are not the command line itself.
//!
//! The reading screen lives here, apart from the binary, so a test can drive
//! its keys and read its frames without a terminal.

pub mod reader;
