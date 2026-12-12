//! Format detection by magic bytes and file extension.

use std::path::Path;

use crate::error::{Error, Result};

/// Formats that Pagefold can name.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Text,
    Markdown,
    Html,
    Epub,
    Docx,
    Pdf,
    Image,
    Mobi,
    Azw3,
}

impl Format {
    pub fn as_str(self) -> &'static str {
        match self {
            Format::Text => "plain text",
            Format::Markdown => "Markdown",
            Format::Html => "HTML",
            Format::Epub => "EPUB",
            Format::Docx => "DOCX",
            Format::Pdf => "PDF",
            Format::Image => "image",
            Format::Mobi => "MOBI",
            Format::Azw3 => "AZW3",
        }
    }
}

impl std::fmt::Display for Format {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Detect the format of a file from its bytes, then from its extension.
pub fn detect(path: Option<&Path>, bytes: &[u8]) -> Result<Format> {
    if bytes.is_empty() {
        return Err(Error::InvalidDocument {
            message: "the input is empty".to_string(),
        });
    }
    if let Some(format) = from_magic(bytes) {
        return Ok(format);
    }
    if is_zip(bytes) {
        if let Some(format) = from_zip(bytes) {
            return Ok(format);
        }
    }
    if let Some(format) = from_extension(path) {
        return Ok(format);
    }
    Err(Error::UnknownFormat {
        hint: path
            .map(|path| path.display().to_string())
            .unwrap_or_else(|| "the input".to_string()),
    })
}

fn from_magic(bytes: &[u8]) -> Option<Format> {
    if bytes.starts_with(b"%PDF-") {
        return Some(Format::Pdf);
    }
    if bytes.len() >= 68 && &bytes[60..68] == b"BOOKMOBI" {
        return Some(Format::Mobi);
    }
    if is_image(bytes) {
        return Some(Format::Image);
    }
    None
}

fn is_image(bytes: &[u8]) -> bool {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return true;
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return true;
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return true;
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return true;
    }
    if bytes.starts_with(b"BM") {
        return true;
    }
    if bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*") {
        return true;
    }
    let head = &bytes[..bytes.len().min(512)];
    let text = String::from_utf8_lossy(head);
    let trimmed = text.trim_start();
    trimmed.starts_with("<svg") || (trimmed.starts_with("<?xml") && text.contains("<svg"))
}

fn is_zip(bytes: &[u8]) -> bool {
    bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06")
}

fn from_zip(bytes: &[u8]) -> Option<Format> {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).ok()?;
    if let Ok(mut entry) = archive.by_name("mimetype") {
        let mut mimetype = String::new();
        if std::io::Read::read_to_string(&mut entry, &mut mimetype).is_ok()
            && mimetype.contains("epub")
        {
            return Some(Format::Epub);
        }
    }
    if archive.by_name("word/document.xml").is_ok() {
        return Some(Format::Docx);
    }
    if archive.by_name("META-INF/container.xml").is_ok() {
        return Some(Format::Epub);
    }
    None
}

fn from_extension(path: Option<&Path>) -> Option<Format> {
    let extension = path?.extension()?.to_str()?.to_ascii_lowercase();
    Some(match extension.as_str() {
        "txt" | "text" | "log" => Format::Text,
        "md" | "markdown" | "mdown" | "mkd" => Format::Markdown,
        "html" | "htm" | "xhtml" => Format::Html,
        "epub" => Format::Epub,
        "docx" => Format::Docx,
        "pdf" => Format::Pdf,
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "tif" | "tiff" | "svg" | "avif" => {
            Format::Image
        }
        "mobi" | "prc" => Format::Mobi,
        "azw3" | "azw" => Format::Azw3,
        _ => return None,
    })
}

/// Guess the media type of an image from its bytes, then from its path.
pub fn image_media_type(bytes: Option<&[u8]>, path: Option<&Path>) -> Option<String> {
    if let Some(bytes) = bytes {
        if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
            return Some("image/png".to_string());
        }
        if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
            return Some("image/jpeg".to_string());
        }
        if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
            return Some("image/gif".to_string());
        }
        if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
            return Some("image/webp".to_string());
        }
        if bytes.starts_with(b"BM") {
            return Some("image/bmp".to_string());
        }
        if bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*") {
            return Some("image/tiff".to_string());
        }
    }
    let extension = path?.extension()?.to_str()?.to_ascii_lowercase();
    let media_type = match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        _ => return None,
    };
    Some(media_type.to_string())
}
