//! Downloading pages and images.

use std::io::Read;
use std::time::Duration;

use reqwest::blocking::{Client, Response};
use reqwest::redirect::Policy;
use reqwest::StatusCode;
use url::Url;

use crate::error::{Result, WebError};
use crate::net;

/// Largest page that is downloaded.
pub const MAX_PAGE_BYTES: usize = 10 * 1024 * 1024;

/// Largest image that is embedded in a document.
pub const MAX_IMAGE_BYTES: usize = 4 * 1024 * 1024;

/// The user agent the reader sends.
pub const USER_AGENT: &str = "Pagefold/0.1";

/// The redirect policy: every hop is checked with the address rules, and a
/// request never follows more than [`net::MAX_REDIRECTS`] hops.
fn policy() -> Policy {
    Policy::custom(|attempt| {
        if attempt.previous().len() >= net::MAX_REDIRECTS {
            return attempt.error("too many redirects");
        }
        match net::check_redirect(attempt.previous(), attempt.url()) {
            Ok(()) => attempt.follow(),
            Err(error) => attempt.error(error.to_string()),
        }
    })
}

/// One downloaded page.
#[derive(Debug, Clone)]
pub struct FetchedPage {
    /// Address after the redirects.
    pub url: Url,
    pub html: String,
    pub content_type: Option<String>,
}

/// Where pages and images come from. A test can replace the network with files.
pub trait PageSource {
    fn page(&self, url: &Url) -> Result<FetchedPage>;
    fn image(&self, url: &Url) -> Result<Vec<u8>>;

    /// True when this source may hand a page to the reader service.
    ///
    /// A test source answers false, so a test never calls the network twice
    /// and a small fixture is never sent away.
    fn reader_service(&self) -> bool {
        false
    }
}

/// The real source: plain HTTP over rustls.
#[derive(Debug, Clone)]
pub struct HttpSource {
    page_client: Client,
    image_client: Client,
}

impl HttpSource {
    pub fn new() -> Result<Self> {
        let page_client = Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(30))
            .redirect(policy())
            .build()
            .map_err(|error| WebError::NotReadable {
                message: error.to_string(),
            })?;
        let image_client = Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(15))
            .redirect(policy())
            .build()
            .map_err(|error| WebError::NotReadable {
                message: error.to_string(),
            })?;
        Ok(Self {
            page_client,
            image_client,
        })
    }
}

impl Default for HttpSource {
    fn default() -> Self {
        // The clients only fail to build on a broken TLS setup, which the
        // caller sees as an error from `new`. Fall back to plain clients.
        Self::new().unwrap_or_else(|_| Self {
            page_client: Client::builder()
                .redirect(policy())
                .build()
                .expect("a plain HTTP client always builds"),
            image_client: Client::builder()
                .redirect(policy())
                .build()
                .expect("a plain HTTP client always builds"),
        })
    }
}

impl PageSource for HttpSource {
    fn reader_service(&self) -> bool {
        true
    }

    fn page(&self, url: &Url) -> Result<FetchedPage> {
        net::check_target(url)?;
        let response = self
            .page_client
            .get(url.clone())
            .send()
            .map_err(|error| WebError::connection(url, &error))?;
        let final_url = response.url().clone();
        let content_type = header(&response, "content-type");
        check_status(url, &response)?;
        if let Some(length) = response.content_length() {
            if length as usize > MAX_PAGE_BYTES {
                return Err(WebError::TooLarge);
            }
        }
        if let Some(kind) = &content_type {
            if !is_html(kind) {
                return Err(WebError::NotReadable {
                    message: format!("the page is {kind}, not a web page"),
                });
            }
        }
        let bytes = read_capped(response, MAX_PAGE_BYTES)?;
        let charset = content_type.as_deref().and_then(charset_of);
        let html = decode(&bytes, charset);
        Ok(FetchedPage {
            url: final_url,
            html,
            content_type,
        })
    }

    fn image(&self, url: &Url) -> Result<Vec<u8>> {
        net::check_target(url)?;
        let response = self
            .image_client
            .get(url.clone())
            .send()
            .map_err(|error| WebError::connection(url, &error))?;
        check_status(url, &response)?;
        if let Some(length) = response.content_length() {
            if length as usize > MAX_IMAGE_BYTES {
                return Err(WebError::Image {
                    url: url.to_string(),
                    message: "the image is larger than 4 MB".to_string(),
                });
            }
        }
        match read_capped(response, MAX_IMAGE_BYTES) {
            Ok(bytes) => Ok(bytes),
            Err(WebError::TooLarge) => Err(WebError::Image {
                url: url.to_string(),
                message: "the image is larger than 4 MB".to_string(),
            }),
            Err(other) => Err(other),
        }
    }
}

fn header(response: &Response, name: &str) -> Option<String> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.to_string())
}

fn check_status(url: &Url, response: &Response) -> Result<()> {
    let status = response.status();
    if status.is_success() || status == StatusCode::NOT_MODIFIED {
        return Ok(());
    }
    Err(WebError::Status {
        url: url.to_string(),
        status: status.as_u16(),
    })
}

fn is_html(content_type: &str) -> bool {
    let lower = content_type.to_ascii_lowercase();
    lower.contains("text/html") || lower.contains("application/xhtml+xml")
}

fn charset_of(content_type: &str) -> Option<&str> {
    content_type
        .split(';')
        .map(str::trim)
        .find_map(|part| part.strip_prefix("charset="))
        .map(|value| value.trim_matches('"'))
}

fn read_capped(mut response: Response, cap: usize) -> Result<Vec<u8>> {
    let mut buffer = Vec::new();
    let mut reader = (&mut response).take(cap as u64 + 1);
    reader
        .read_to_end(&mut buffer)
        .map_err(|error| WebError::NotReadable {
            message: error.to_string(),
        })?;
    if buffer.len() > cap {
        return Err(WebError::TooLarge);
    }
    Ok(buffer)
}

/// Decode the bytes with the given charset, or with UTF-8.
fn decode(bytes: &[u8], charset: Option<&str>) -> String {
    if let Some(encoding) =
        charset.and_then(|label| encoding_rs::Encoding::for_label(label.as_bytes()))
    {
        let (text, _, _) = encoding.decode(bytes);
        return text.into_owned();
    }
    if let Some(encoding) = sniff_meta_charset(bytes) {
        let (text, _, _) = encoding.decode(bytes);
        return text.into_owned();
    }
    String::from_utf8_lossy(bytes).into_owned()
}

fn sniff_meta_charset(bytes: &[u8]) -> Option<&'static encoding_rs::Encoding> {
    let head = &bytes[..bytes.len().min(2048)];
    let text = String::from_utf8_lossy(head).to_ascii_lowercase();
    let start = text.find("charset=")?;
    let rest = &text[start + "charset=".len()..];
    let label: String = rest
        .chars()
        .take_while(|character| {
            character.is_ascii_alphanumeric() || *character == '-' || *character == '_'
        })
        .collect();
    encoding_rs::Encoding::for_label(label.as_bytes())
}
