//! Format parsers and the entry points that pick one.

pub mod comic;
pub mod data;
pub mod delimited;
pub mod docx;
pub mod epub;
pub mod fb2;
pub mod html;
pub mod image;
pub mod limits;
pub mod markdown;
pub mod mobi;
pub mod ods;
pub mod odt;
#[cfg(feature = "pdf")]
pub mod pdf;
pub mod pptx;
pub mod rtf;
pub mod subtitles;
pub mod text;
pub mod xlsx;

use std::fs;
use std::path::{Path, PathBuf};

use crate::detect::{self, Format};
use crate::error::{Error, Result};
use crate::model::{Block, Chapter, Document, ImageAsset, Source};

/// File endings that Lumcroft reads as an image next to a document.
const IMAGE_ENDINGS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "avif", "svg",
];

/// Read a file from disk and parse it.
pub fn parse_path(path: &Path) -> Result<Document> {
    let bytes = limits::read_file(path)?;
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
    if bytes.len() as u64 > limits::MAX_INPUT_BYTES {
        return Err(Error::InvalidDocument {
            message: format!(
                "this file is larger than {} MB, so it was not opened",
                limits::MAX_INPUT_BYTES / (1024 * 1024)
            ),
        });
    }
    let format = match detect::detect(path_hint, bytes) {
        Ok(format) => format,
        Err(Error::UnknownFormat { hint }) => {
            return Err(Error::UnsupportedFormat {
                format: hint,
                message: "Lumcroft cannot read this file. It looked for PDF, EPUB, DOCX, \
                          MOBI, FB2, RTF, ODT, ODS, CBZ, XLSX and PPTX markers and for \
                          pictures, and the bytes are not text in UTF-8, UTF-16 or \
                          Windows-1252."
                    .to_string(),
            });
        }
        Err(other) => return Err(other),
    };
    match format {
        Format::Text | Format::Log => text::parse(bytes, path_hint),
        Format::Markdown => markdown::parse(bytes, path_hint),
        Format::Html => html::parse(bytes, path_hint),
        Format::Epub => epub::parse(bytes),
        Format::Docx => docx::parse(bytes),
        #[cfg(feature = "pdf")]
        Format::Pdf => pdf::parse(bytes),
        #[cfg(not(feature = "pdf"))]
        Format::Pdf => Err(Error::UnsupportedFormat {
            format: "PDF".to_string(),
            message: "this build of Lumcroft does not include the PDF reader".to_string(),
        }),
        Format::Image => image::parse(bytes, path_hint),
        Format::Mobi | Format::Azw3 => mobi::parse(bytes, path_hint),
        Format::Fb2 => fb2::parse(bytes, path_hint),
        Format::Rtf => rtf::parse(bytes, path_hint),
        Format::Odt => odt::parse(bytes, path_hint),
        Format::Ods => ods::parse(bytes, path_hint),
        Format::Cbz | Format::Cbr => comic::parse(bytes, path_hint),
        Format::Csv | Format::Tsv => delimited::parse(bytes, path_hint),
        Format::Xlsx => xlsx::parse(bytes, path_hint),
        Format::Json | Format::Yaml => data::parse(bytes, path_hint),
        Format::Pptx => pptx::parse(bytes, path_hint),
        Format::Srt | Format::Vtt | Format::Lrc => subtitles::parse(bytes, path_hint),
        Format::Fallback => text::parse_fallback(bytes),
        Format::Doc => Err(Error::UnsupportedFormat {
            format: "old Word file".to_string(),
            message: "Lumcroft cannot read .doc files yet. Open the file in Word, Pages \
                      or LibreOffice and save it as DOCX or RTF, then open that copy."
                .to_string(),
        }),
    }
}

/// A document with one code block, used when only the raw text is known.
pub(crate) fn code_document(text: String, language: Option<String>) -> Document {
    let mut document = Document::new(Default::default());
    document.chapters.push(Chapter {
        title: None,
        blocks: vec![Block::Code { language, text }],
    });
    document
}

/// Build an image asset from bytes, with the size caps applied.
pub(crate) fn image_asset(
    bytes: &[u8],
    src: impl Into<String>,
    alt: Option<String>,
    media_type: Option<String>,
) -> ImageAsset {
    ImageAsset::from_bytes(bytes, src, alt, media_type)
}

/// What an image link in a document points at.
enum Href {
    /// A file inside the folder of the document.
    File(PathBuf),
    /// A remote or inline image: there is nothing on this disk to read.
    Skip,
    /// A link that Lumcroft refuses, with the words for the reader.
    Refused(&'static str),
}

/// Decide what an image link means, and keep it inside the document folder.
///
/// A link that is absolute, starts with `~`, holds `..`, has a scheme, or
/// leaves the folder after canonicalisation is refused. Nothing outside the
/// folder is ever read.
fn classify_href(base_dir: Option<&Path>, href: &str) -> Href {
    let trimmed = href.split(['#', '?']).next().unwrap_or("").trim();
    if trimmed.is_empty() {
        return Href::Skip;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("mailto:")
    {
        return Href::Skip;
    }

    let decoded = percent_decode(trimmed);
    let leaves_the_folder = decoded.starts_with('/')
        || decoded.starts_with('\\')
        || decoded.starts_with('~')
        || decoded.contains(':')
        || decoded.split(['/', '\\']).any(|part| part == "..");
    if leaves_the_folder {
        return Href::Refused(
            "this image link points outside the document folder, so it was not read",
        );
    }

    let Some(base_dir) = base_dir else {
        return Href::Refused("this image is not next to a document on disk, so it was not read");
    };

    let ending = Path::new(&decoded)
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase());
    match ending.as_deref() {
        None => {
            return Href::Refused("this image link has no image ending, so it was not read");
        }
        Some(ending) if !IMAGE_ENDINGS.contains(&ending) => {
            return Href::Refused("this image link is not an image file, so it was not read");
        }
        Some(_) => {}
    }

    let Ok(folder) = fs::canonicalize(base_dir) else {
        return Href::Refused("the folder of the document could not be read");
    };
    let Ok(candidate) = fs::canonicalize(folder.join(&decoded)) else {
        return Href::Refused("this image file was not found next to the document");
    };
    if !candidate.starts_with(&folder) {
        return Href::Refused(
            "this image link points outside the document folder, so it was not read",
        );
    }
    let Ok(metadata) = fs::metadata(&candidate) else {
        return Href::Refused("this image file could not be read");
    };
    if !metadata.is_file() {
        return Href::Refused("this image link is not a file, so it was not read");
    }
    if metadata.len() > crate::model::MAX_EMBEDDED_IMAGE_BYTES as u64 {
        return Href::Refused("this image file is larger than 4 MB, so it was not read");
    }
    Href::File(candidate)
}

/// Decode `%xx` escapes, so a hidden `..` cannot slip past the check.
fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let (Some(high), Some(low)) = (
                bytes
                    .get(index + 1)
                    .and_then(|byte| (*byte as char).to_digit(16)),
                bytes
                    .get(index + 2)
                    .and_then(|byte| (*byte as char).to_digit(16)),
            ) {
                out.push((high * 16 + low) as u8);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Load an image from the file system and embed it when it fits the caps.
pub(crate) fn embed_image_from_href(
    base_dir: Option<&Path>,
    href: &str,
    alt: Option<String>,
) -> ImageAsset {
    let media_type = detect::image_media_type(None, Some(Path::new(href)));
    match classify_href(base_dir, href) {
        Href::File(path) => match fs::read(&path) {
            Ok(bytes) => {
                let media_type = detect::image_media_type(Some(&bytes), Some(&path));
                image_asset(&bytes, href.to_string(), alt, media_type)
            }
            Err(_) => ImageAsset {
                src: href.to_string(),
                alt,
                media_type,
                data_base64: None,
                note: Some("this image file could not be read".to_string()),
            },
        },
        Href::Skip => ImageAsset {
            src: href.to_string(),
            alt,
            media_type,
            data_base64: None,
            note: None,
        },
        Href::Refused(reason) => ImageAsset {
            src: href.to_string(),
            alt,
            media_type,
            data_base64: None,
            note: Some(reason.to_string()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn absolute_and_parent_links_are_refused() {
        let folder = std::env::temp_dir();
        for href in [
            "/etc/passwd",
            "../../secret.txt",
            "~/key.png",
            "%2e%2e/x.png",
        ] {
            assert!(
                matches!(classify_href(Some(&folder), href), Href::Refused(_)),
                "{href} was not refused"
            );
        }
    }

    #[test]
    fn remote_and_inline_links_are_skipped() {
        for href in ["https://example.com/a.png", "data:image/png;base64,AA"] {
            assert!(matches!(classify_href(None, href), Href::Skip));
        }
    }

    #[test]
    fn a_link_without_an_image_ending_is_refused() {
        let folder = std::env::temp_dir();
        assert!(matches!(
            classify_href(Some(&folder), "notes.txt"),
            Href::Refused(_)
        ));
    }

    #[test]
    fn percent_escapes_are_decoded() {
        assert_eq!(percent_decode("a%2Fb%20c"), "a/b c");
        assert_eq!(percent_decode("100%"), "100%");
    }
}
