//! Pagefold core: one document model for every format Pagefold reads.

pub mod detect;
pub mod error;
pub mod model;
pub mod parsers;
pub mod split;

#[cfg(test)]
mod manual_limits;

pub use detect::Format;
pub use error::{Error, Result};
pub use model::{
    Block, Chapter, Document, ImageAsset, Metadata, Source, Span, Style, StyledText, SCHEMA_VERSION,
};
pub use parsers::{parse_bytes, parse_path};
