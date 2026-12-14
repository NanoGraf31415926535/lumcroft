//! Comic archives: every picture in a CBZ becomes one page.
//!
//! CBR needs a RAR unpacker, which in Rust needs the `unrar` C++ library, so
//! Pagefold asks for the archive to be unpacked or saved as CBZ instead.

use std::cmp::Ordering;
use std::io::{Cursor, Read};
use std::path::Path;

use crate::detect::image_media_type;
use crate::error::{Error, Result};
use crate::model::{Block, Chapter, Document, Metadata};
use crate::parsers::image_asset;

/// Longest single picture Pagefold will load out of an archive.
pub(crate) const MAX_ENTRY_BYTES: u64 = 64 * 1024 * 1024;

const IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "gif", "webp", "bmp", "avif"];

/// Parse a comic archive, one chapter per picture, in page order.
pub fn parse(bytes: &[u8], path_hint: Option<&Path>) -> Result<Document> {
    if is_rar(bytes) || ends_with(path_hint, "cbr") {
        return Err(Error::UnsupportedFormat {
            format: "CBR comic".to_string(),
            message: "Pagefold cannot open RAR comics yet. Unpack the .cbr file (for \
                      example with The Unarchiver) or save it as .cbz, then open that."
                .to_string(),
        });
    }

    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|error| Error::Parse {
        format: "CBZ comic".to_string(),
        message: format!("cannot open the archive: {error}"),
    })?;

    let mut pages: Vec<(String, Vec<u8>)> = Vec::new();
    for index in 0..archive.len() {
        let mut entry = match archive.by_index(index) {
            Ok(entry) => entry,
            Err(error) => {
                return Err(Error::Parse {
                    format: "CBZ comic".to_string(),
                    message: format!("cannot read entry {index}: {error}"),
                })
            }
        };
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().to_string();
        if !has_image_ending(&name) {
            continue;
        }
        if entry.size() > MAX_ENTRY_BYTES {
            continue;
        }
        let mut data = Vec::new();
        if entry.read_to_end(&mut data).is_err() {
            continue;
        }
        if data.is_empty() {
            continue;
        }
        pages.push((name, data));
    }

    if pages.is_empty() {
        return Err(Error::Parse {
            format: "CBZ comic".to_string(),
            message: "the archive has no pictures that Pagefold can show (jpg, png, gif, \
                      webp, bmp)"
                .to_string(),
        });
    }

    pages.sort_by(|left, right| natural_cmp(&left.0, &right.0));

    let mut chapters: Vec<Chapter> = Vec::new();
    for (name, data) in pages {
        let media_type = image_media_type(Some(&data), Some(Path::new(&name)));
        let alt = page_title(&name);
        let image = image_asset(&data, name.clone(), Some(alt), media_type);
        chapters.push(Chapter {
            title: Some(page_title(&name)),
            blocks: vec![Block::Image(image)],
        });
    }

    let mut document = Document::new(Metadata::default());
    if let Some(chapter) = chapters.first() {
        if let Some(Block::Image(image)) = chapter.blocks.first() {
            document.metadata.cover = Some(image.clone());
        }
    }
    document.chapters = chapters;
    Ok(document)
}

fn is_rar(bytes: &[u8]) -> bool {
    bytes.starts_with(b"Rar!\x1a\x07")
}

fn ends_with(path_hint: Option<&Path>, wanted: &str) -> bool {
    path_hint
        .and_then(|path| path.extension())
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.eq_ignore_ascii_case(wanted))
        .unwrap_or(false)
}

fn has_image_ending(name: &str) -> bool {
    let extension = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    IMAGE_EXTENSIONS.contains(&extension.as_str())
}

/// The page name without its folder and ending, for the chapter list.
fn page_title(name: &str) -> String {
    let file = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let stem = match file.rfind('.') {
        Some(dot) if dot > 0 => &file[..dot],
        _ => file,
    };
    let cleaned = stem.trim().replace('_', " ");
    if cleaned.is_empty() {
        file.to_string()
    } else {
        cleaned
    }
}

/// Compare two names so that page10 comes after page9 and before page11.
fn natural_cmp(left: &str, right: &str) -> Ordering {
    let left_tokens = tokens(left);
    let right_tokens = tokens(right);
    for (left_token, right_token) in left_tokens.iter().zip(right_tokens.iter()) {
        let order = match (left_token, right_token) {
            (Token::Number(a), Token::Number(b)) => a.cmp(b),
            (Token::Text(a), Token::Text(b)) => a.cmp(b),
            (Token::Number(_), Token::Text(_)) => Ordering::Less,
            (Token::Text(_), Token::Number(_)) => Ordering::Greater,
        };
        if order != Ordering::Equal {
            return order;
        }
    }
    left_tokens
        .len()
        .cmp(&right_tokens.len())
        .then_with(|| left.cmp(right))
}

enum Token {
    Number(u64),
    Text(String),
}

fn tokens(value: &str) -> Vec<Token> {
    let mut tokens: Vec<Token> = Vec::new();
    let mut characters = value.chars().peekable();
    while let Some(&character) = characters.peek() {
        if character.is_ascii_digit() {
            let mut number: u64 = 0;
            while let Some(&digit) = characters.peek() {
                if !digit.is_ascii_digit() {
                    break;
                }
                number = number
                    .saturating_mul(10)
                    .saturating_add(u64::from(digit as u8 - b'0'));
                characters.next();
            }
            tokens.push(Token::Number(number));
        } else {
            let mut text = String::new();
            while let Some(&next) = characters.peek() {
                if next.is_ascii_digit() {
                    break;
                }
                text.push(next.to_ascii_lowercase());
                characters.next();
            }
            tokens.push(Token::Text(text));
        }
    }
    tokens
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Block;

    /// A valid 1x1 PNG, small enough to keep the test fast.
    const PNG: &[u8] = &[
        0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1F,
        0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00,
        0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49,
        0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ];

    fn zip_of(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, data) in entries {
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            writer.start_file(*name, options).expect("start file");
            std::io::Write::write_all(&mut writer, data).expect("write file");
        }
        writer.finish().expect("finish zip").into_inner()
    }

    #[test]
    fn pages_come_in_natural_order() {
        let bytes = zip_of(&[
            ("page10.png", PNG),
            ("page9.png", PNG),
            ("page2.png", PNG),
            ("notes.txt", b"read me"),
        ]);
        let document = parse(&bytes, Some(Path::new("comic.cbz"))).expect("parse comic");
        let titles: Vec<String> = document
            .chapters
            .iter()
            .filter_map(|chapter| chapter.title.clone())
            .collect();
        assert_eq!(titles, vec!["page2", "page9", "page10"]);
    }

    #[test]
    fn every_page_is_one_picture_and_a_chapter() {
        let bytes = zip_of(&[("001-cover.png", PNG), ("002.png", PNG)]);
        let document = parse(&bytes, Some(Path::new("comic.cbz"))).expect("parse comic");
        assert_eq!(document.chapters.len(), 2);
        let image = match &document.chapters[0].blocks[0] {
            Block::Image(image) => image,
            other => panic!("unexpected block: {other:?}"),
        };
        assert_eq!(image.media_type.as_deref(), Some("image/png"));
        assert!(image.data_base64.is_some());
        assert_eq!(image.alt.as_deref(), Some("001-cover"));
        assert!(document.metadata.cover.is_some());
    }

    #[test]
    fn folders_do_not_change_the_order() {
        assert_eq!(natural_cmp("a/2.jpg", "a/10.jpg"), Ordering::Less);
        assert_eq!(natural_cmp("a/2.jpg", "b/2.jpg"), Ordering::Less);
        assert_eq!(natural_cmp("B/1.jpg", "a/1.jpg"), Ordering::Greater);
    }

    #[test]
    fn cbr_asks_for_an_unpacked_archive() {
        let bytes = b"Rar!\x1a\x07\x00rest of the archive".to_vec();
        let error = parse(&bytes, Some(Path::new("comic.cbr"))).expect_err("cbr is refused");
        assert!(
            matches!(error, Error::UnsupportedFormat { ref format, .. } if format == "CBR comic"),
            "unexpected error: {error}"
        );
        assert!(error.to_string().contains(".cbz"));
    }

    #[test]
    fn an_archive_without_pictures_is_an_error() {
        let bytes = zip_of(&[("readme.txt", b"no pictures here")]);
        let error = parse(&bytes, Some(Path::new("comic.cbz"))).expect_err("no pictures");
        assert!(matches!(error, Error::Parse { .. }), "unexpected: {error}");
    }

    #[test]
    fn broken_bytes_do_not_panic() {
        let error = parse(b"not a zip at all", Some(Path::new("comic.cbz"))).expect_err("broken");
        assert!(matches!(error, Error::Parse { .. }), "unexpected: {error}");
    }
}
