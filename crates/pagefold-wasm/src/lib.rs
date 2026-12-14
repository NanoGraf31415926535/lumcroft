//! The EPUB parser of `pagefold-core`, compiled to WebAssembly.
//!
//! The browser calls `parse_epub` with the bytes of a book. The answer is the
//! same `Document` JSON that the desktop app gets from Rust, so the reader
//! has one shape to draw in both places.
//!
//! The PDF parser is left out of this build (`pagefold-core` without its
//! `pdf` feature). The worker crate is small, and the web app says plainly
//! that it opens EPUB files only.

use pagefold_core::parsers::epub;
use pagefold_core::Document;
use wasm_bindgen::prelude::*;

/// The largest file that the browser parser reads, in bytes. It matches the
/// Rust side of Pagefold.
const MAX_INPUT_BYTES: usize = 64 * 1024 * 1024;

/// Parse one EPUB into the JSON of a `Document`.
#[wasm_bindgen]
pub fn parse_epub(bytes: &[u8]) -> Result<String, JsValue> {
    if bytes.len() > MAX_INPUT_BYTES {
        return Err(JsValue::from_str(
            "this file is larger than 64 MB, so it was not opened",
        ));
    }
    let document: Document =
        epub::parse(bytes).map_err(|error| JsValue::from_str(&error.to_string()))?;
    serde_json::to_string(&document).map_err(|error| {
        JsValue::from_str(&format!("the book could not be written as JSON: {error}"))
    })
}
