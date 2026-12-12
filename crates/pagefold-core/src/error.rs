//! Error type with messages that a user can act on.

/// Result type used by every parser.
pub type Result<T> = std::result::Result<T, Error>;

/// Everything that can go wrong while reading a document.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("cannot read {path}: {source}")]
    Io {
        path: String,
        #[source]
        source: std::io::Error,
    },

    #[error("cannot detect the format of {hint}")]
    UnknownFormat { hint: String },

    #[error("{format} is not supported yet: {message}")]
    UnsupportedFormat { format: String, message: String },

    #[error("cannot parse {format}: {message}")]
    Parse { format: String, message: String },

    #[error("invalid document: {message}")]
    InvalidDocument { message: String },
}
