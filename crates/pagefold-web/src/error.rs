//! Errors with messages a reader can act on.

/// Everything that can go wrong while loading a web page.
#[derive(Debug, thiserror::Error)]
pub enum WebError {
    #[error("{url} is not a valid web address")]
    InvalidUrl { url: String },

    #[error("only http and https addresses can be opened")]
    UnsupportedScheme,

    #[error("cannot reach {host}: {message}")]
    Connection { host: String, message: String },

    #[error("{url} answered with status {status}")]
    Status { url: String, status: u16 },

    #[error("the page is larger than 10 MB")]
    TooLarge,

    #[error("the page is not readable: {message}")]
    NotReadable { message: String },

    #[error("{url} was not opened: {message}")]
    Blocked { url: String, message: String },

    #[error("the image at {url} could not be used: {message}")]
    Image { url: String, message: String },
}

/// Result type used by this crate.
pub type Result<T> = std::result::Result<T, WebError>;

impl WebError {
    pub(crate) fn connection(url: &url::Url, source: &reqwest::Error) -> Self {
        Self::Connection {
            host: url.host_str().unwrap_or("the site").to_string(),
            message: if source.is_timeout() {
                "the site took too long to answer".to_string()
            } else if source.is_connect() {
                "no connection to the site".to_string()
            } else {
                source.to_string()
            },
        }
    }
}
