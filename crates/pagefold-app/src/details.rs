//! The few facts about a book that the details screen shows and the reader
//! never needs: the description and the rights line from the book file.
//!
//! The reader stops at the text. This module opens the EPUB package once and
//! reads only the package document, so the extraction stays as it is. A file
//! that is not an EPUB, or one that cannot be read, gives nothing, and the
//! details screen hides those rows instead of inventing words.

use std::io::{Cursor, Read};
use std::path::Path;

use zip::ZipArchive;

/// The largest package document that is read. A real one is a few kilobytes.
const MAX_OPF_BYTES: usize = 1024 * 1024;

/// What the package of a book says about itself.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FileNotes {
    pub description: Option<String>,
    pub rights: Option<String>,
}

/// Read the description and the rights line from a book file.
///
/// Only an EPUB carries them. Every other kind of file, and every failure,
/// gives an empty answer.
pub fn file_notes(path: &Path) -> FileNotes {
    if path.extension().and_then(|value| value.to_str()) != Some("epub") {
        return FileNotes::default();
    }
    let Ok(bytes) = std::fs::read(path) else {
        return FileNotes::default();
    };
    let Ok(mut archive) = ZipArchive::new(Cursor::new(bytes)) else {
        return FileNotes::default();
    };
    let Ok(container) = read_entry(&mut archive, "META-INF/container.xml") else {
        return FileNotes::default();
    };
    let Some(opf_path) = attribute(&container, "full-path") else {
        return FileNotes::default();
    };
    let Ok(opf) = read_entry(&mut archive, &opf_path) else {
        return FileNotes::default();
    };
    notes_from_opf(&opf)
}

fn read_entry(archive: &mut ZipArchive<Cursor<Vec<u8>>>, name: &str) -> Result<String, ()> {
    let file = archive.by_name(name).map_err(|_| ())?;
    let mut text = String::new();
    file.take(MAX_OPF_BYTES as u64)
        .read_to_string(&mut text)
        .map_err(|_| ())?;
    Ok(text)
}

/// The description and the rights line in one package document.
pub fn notes_from_opf(opf: &str) -> FileNotes {
    FileNotes {
        description: tag_text(opf, "dc:description"),
        rights: tag_text(opf, "dc:rights"),
    }
}

/// The text inside one tag, with the markup taken out and the spaces tidied.
fn tag_text(xml: &str, name: &str) -> Option<String> {
    let open = format!("<{name}");
    let start = xml.find(&open)?;
    let rest = &xml[start + open.len()..];
    let body = rest.split_once('>')?.1;
    let end = body.find(&format!("</{name}>"))?;
    let inside = &body[..end];
    let text = strip_tags(inside);
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    Some(text.to_string())
}

/// One attribute of the first tag that has it.
fn attribute(xml: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=\"");
    let start = xml.find(&needle)?;
    let rest = &xml[start + needle.len()..];
    let end = rest.find('"')?;
    Some(rest[..end].to_string())
}

/// Take the tags out of a piece of XML and unescape the five common entities.
fn strip_tags(xml: &str) -> String {
    let mut text = String::new();
    let mut inside = false;
    for letter in xml.chars() {
        match letter {
            '<' => inside = true,
            '>' => inside = false,
            _ if !inside => text.push(letter),
            _ => {}
        }
    }
    unescape(&text)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn unescape(text: &str) -> String {
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_package_with_a_description_gives_both_lines() {
        let opf = r#"<package><metadata>
            <dc:description>A book about <em>many</em> things &amp; one more.</dc:description>
            <dc:rights>Public domain in the USA.</dc:rights>
        </metadata></package>"#;
        let notes = notes_from_opf(opf);
        assert_eq!(
            notes.description.as_deref(),
            Some("A book about many things & one more.")
        );
        assert_eq!(notes.rights.as_deref(), Some("Public domain in the USA."));
    }

    #[test]
    fn a_package_without_them_gives_nothing() {
        let opf = r#"<package><metadata><dc:title>A book</dc:title></metadata></package>"#;
        assert_eq!(notes_from_opf(opf), FileNotes::default());
    }
}
