//! Format parsers and the entry points that pick one.

pub mod docx;
pub mod epub;
pub mod html;
pub mod image;
pub mod markdown;
pub mod pdf;
pub mod text;

use std::fs;
use std::path::{Path, PathBuf};

use crate::detect::{self, Format};
use crate::error::{Error, Result};
use crate::model::{Document, ImageAsset, Source};

/// Read a file from disk and parse it.
pub fn parse_path(path: &Path) -> Result<Document> {
    let bytes = fs::read(path).map_err(|source| Error::Io {
        path: path.display().to_string(),
        source,
    })?;
    let mut document = parse_bytes(&bytes, Some(path))?;
    document.metadata.source = Some(Source::Path {
        path: path.display().to_string(),
    });
    if document.metadata.title.is_none() {
        document.metadata.title = path
            .file_stem()
            .map(|stem| stem.to_string_lossy().trim().to_string())
            .filter(|stem| !stem.is_empty());
    }
    Ok(document)
}

/// Parse bytes with an optional path hint for detection and relative images.
pub fn parse_bytes(bytes: &[u8], path_hint: Option<&Path>) -> Result<Document> {
    let format = detect::detect(path_hint, bytes)?;
    match format {
        Format::Text => text::parse(bytes, path_hint),
        Format::Markdown => markdown::parse(bytes, path_hint),
        Format::Html => html::parse(bytes, path_hint),
        Format::Epub => epub::parse(bytes),
        Format::Docx => docx::parse(bytes),
        Format::Pdf => pdf::parse(bytes),
        Format::Image => image::parse(bytes, path_hint),
        Format::Mobi => Err(Error::UnsupportedFormat {
            format: "MOBI".to_string(),
            message: "convert the file to EPUB first".to_string(),
        }),
        Format::Azw3 => Err(Error::UnsupportedFormat {
            format: "AZW3".to_string(),
            message: "convert the file to EPUB first".to_string(),
        }),
    }
}

/// Build an image asset from bytes, with the size cap applied.
pub(crate) fn image_asset(
    bytes: &[u8],
    src: impl Into<String>,
    alt: Option<String>,
    media_type: Option<String>,
) -> ImageAsset {
    ImageAsset::from_bytes(bytes, src, alt, media_type)
}

/// Resolve a relative link against a base folder. Returns None for remote or empty links.
pub(crate) fn resolve_href(base_dir: Option<&Path>, href: &str) -> Option<PathBuf> {
    let href = href.split('#').next().unwrap_or(href).trim();
    if href.is_empty() {
        return None;
    }
    let lower = href.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("mailto:")
    {
        return None;
    }
    Some(match base_dir {
        Some(dir) => dir.join(href),
        None => PathBuf::from(href),
    })
}

/// Load an image from the file system and embed it when it fits the size cap.
pub(crate) fn embed_image_from_href(
    base_dir: Option<&Path>,
    href: &str,
    alt: Option<String>,
) -> ImageAsset {
    let media_type = detect::image_media_type(None, Some(Path::new(href)));
    let Some(path) = resolve_href(base_dir, href) else {
        return ImageAsset {
            src: href.to_string(),
            alt,
            media_type,
            data_base64: None,
            note: None,
        };
    };
    match fs::read(&path) {
        Ok(bytes) => {
            let media_type = detect::image_media_type(Some(&bytes), Some(&path));
            image_asset(&bytes, href.to_string(), alt, media_type)
        }
        Err(_) => ImageAsset {
            src: href.to_string(),
            alt,
            media_type,
            data_base64: None,
            note: Some(format!("cannot read image file {}", path.display())),
        },
    }
}
