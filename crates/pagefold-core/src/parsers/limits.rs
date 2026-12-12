//! Limits that keep a hostile or very large file from ending the reader.
//!
//! Every parser takes its caps from here, so one format cannot drift from the
//! next. A limit is never raised to make a test pass.

use std::fs::File;
use std::io::{Read, Seek};
use std::path::Path;

use crate::error::{Error, Result};

/// Largest file that Pagefold reads from disk.
pub const MAX_INPUT_BYTES: u64 = 64 * 1024 * 1024;

/// Largest single entry that Pagefold reads out of a zip file.
pub const MAX_ENTRY_BYTES: u64 = 8 * 1024 * 1024;

/// Largest total of all zip entries that Pagefold reads for one document.
pub const MAX_TOTAL_BYTES: u64 = 32 * 1024 * 1024;

/// Most zip entries that Pagefold reads for one document.
pub const MAX_ENTRIES: usize = 512;

/// Most nodes that one XML document may have.
pub const MAX_XML_NODES: u32 = 1_000_000;

/// Most elements that one XML document may nest. A deeper file is refused
/// before the parser walks it, because a deep tree can overflow the stack.
pub const MAX_XML_DEPTH: usize = 256;

fn megabytes(bytes: u64) -> u64 {
    bytes / (1024 * 1024)
}

/// Read a whole file, and refuse it when it is larger than the input cap.
pub fn read_file(path: &Path) -> Result<Vec<u8>> {
    let file = File::open(path).map_err(|source| Error::Io {
        path: path.display().to_string(),
        source,
    })?;
    read_capped(file, MAX_INPUT_BYTES, "the file")
}

/// Read at most `cap` bytes. One extra byte is asked for, so a larger input is
/// noticed instead of silently cut.
pub fn read_capped(mut reader: impl Read, cap: u64, name: &str) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader
        .by_ref()
        .take(cap + 1)
        .read_to_end(&mut bytes)
        .map_err(|source| Error::InvalidDocument {
            message: format!("{name} could not be read: {source}"),
        })?;
    if bytes.len() as u64 > cap {
        return Err(Error::InvalidDocument {
            message: format!(
                "{name} is larger than {} MB, so it was not opened",
                megabytes(cap)
            ),
        });
    }
    Ok(bytes)
}

/// The bytes read out of the zip files of one document.
#[derive(Debug, Default)]
pub struct ZipBudget {
    entries: usize,
    total: u64,
}

impl ZipBudget {
    pub fn new() -> Self {
        Self::default()
    }

    /// Bytes read so far from the archive of this document.
    pub fn total(&self) -> u64 {
        self.total
    }

    /// Read one entry, with the size caps and the entry name check applied.
    pub fn read<R: Read + Seek>(
        &mut self,
        archive: &mut zip::ZipArchive<R>,
        name: &str,
        format: &str,
    ) -> Result<Vec<u8>> {
        check_entry_name(name, format)?;
        self.entries += 1;
        if self.entries > MAX_ENTRIES {
            return Err(Error::InvalidDocument {
                message: format!(
                    "{format} has more than {MAX_ENTRIES} parts, so it was not opened"
                ),
            });
        }
        if self.total >= MAX_TOTAL_BYTES {
            return Err(Error::InvalidDocument {
                message: format!(
                    "{format} is larger than {} MB when unpacked, so it was not opened",
                    megabytes(MAX_TOTAL_BYTES)
                ),
            });
        }

        let mut entry = archive.by_name(name).map_err(|error| Error::Parse {
            format: format.to_string(),
            message: format!("cannot read {name}: {error}"),
        })?;
        // The size in the header is a claim, not a fact, so the cap is also
        // applied to the bytes that are really read.
        if entry.size() > MAX_ENTRY_BYTES {
            return Err(Error::InvalidDocument {
                message: format!(
                    "the part {name} of this {format} is larger than {} MB, so the file was not opened",
                    megabytes(MAX_ENTRY_BYTES)
                ),
            });
        }

        let room = MAX_TOTAL_BYTES - self.total;
        let cap = MAX_ENTRY_BYTES.min(room);
        let mut bytes = Vec::new();
        entry
            .by_ref()
            .take(cap + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| Error::Parse {
                format: format.to_string(),
                message: format!("cannot read {name}: {error}"),
            })?;
        if bytes.len() as u64 > cap {
            return Err(Error::InvalidDocument {
                message: format!(
                    "the part {name} of this {format} is larger than allowed, so the file was not opened"
                ),
            });
        }
        self.total += bytes.len() as u64;
        Ok(bytes)
    }

    /// Read one entry as text, with lossy decoding for broken bytes.
    pub fn read_text<R: Read + Seek>(
        &mut self,
        archive: &mut zip::ZipArchive<R>,
        name: &str,
        format: &str,
    ) -> Result<String> {
        let bytes = self.read(archive, name, format)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }
}

/// Refuse an entry name that could leave the archive folder.
pub fn check_entry_name(name: &str, format: &str) -> Result<()> {
    let bad = name.is_empty()
        || name.starts_with('/')
        || name.starts_with('\\')
        || name.contains('\\')
        || name.contains(':')
        || name.split('/').any(|part| part == "..");
    if bad {
        return Err(Error::InvalidDocument {
            message: format!("this {format} has a part with an unsafe name, so it was not opened"),
        });
    }
    Ok(())
}

/// Refuse XML that nests deeper than `MAX_XML_DEPTH`.
///
/// The scan walks the tags only, so it is cheap. Comments, CDATA, processing
/// instructions and the doctype are skipped, and a self closing tag does not
/// open a level.
fn check_depth(text: &str, format: &str) -> Result<()> {
    let bytes = text.as_bytes();
    let mut depth = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] != b'<' {
            index += 1;
            continue;
        }
        let rest = &text[index..];
        // Length of a construct that holds no element of its own.
        let skipped = if rest.starts_with("<!--") {
            rest.find("-->").map(|end| end + 3)
        } else if rest.starts_with("<![CDATA[") {
            rest.find("]]>").map(|end| end + 3)
        } else if rest.starts_with("<?") {
            rest.find("?>").map(|end| end + 2)
        } else if rest.starts_with("<!") {
            rest.find('>').map(|end| end + 1)
        } else {
            None
        };
        if let Some(length) = skipped {
            index += length;
            continue;
        }
        let Some(end) = rest.find('>') else {
            break;
        };
        let inside = &rest[1..end];
        if inside.starts_with('/') {
            depth = depth.saturating_sub(1);
        } else if !inside.trim_end().ends_with('/') {
            depth += 1;
            if depth > MAX_XML_DEPTH {
                return Err(Error::InvalidDocument {
                    message: format!(
                        "the XML in this {format} nests deeper than {MAX_XML_DEPTH} levels, so it was not opened"
                    ),
                });
            }
        }
        index += end + 1;
    }
    Ok(())
}

/// Parse XML with the rules of the review: no DTD, a depth cap and a node cap.
pub fn parse_xml<'a>(text: &'a str, format: &str) -> Result<roxmltree::Document<'a>> {
    check_depth(text, format)?;
    let options = roxmltree::ParsingOptions {
        allow_dtd: false,
        nodes_limit: MAX_XML_NODES,
    };
    roxmltree::Document::parse_with_options(text, options).map_err(|error| Error::Parse {
        format: format.to_string(),
        message: format!("invalid XML: {error}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// Build a zip in memory with the given entries.
    fn zip_of(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut buffer = std::io::Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut buffer);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            for (name, bytes) in entries {
                writer.start_file(*name, options).unwrap();
                writer.write_all(bytes).unwrap();
            }
            writer.finish().unwrap();
        }
        buffer.into_inner()
    }

    #[test]
    fn a_large_entry_is_refused() {
        let big = vec![0u8; (MAX_ENTRY_BYTES + 1) as usize];
        let bytes = zip_of(&[("big.bin", &big)]);
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        let mut budget = ZipBudget::new();
        let error = budget.read(&mut archive, "big.bin", "EPUB").unwrap_err();
        assert!(error.to_string().contains("larger than"), "{error}");
    }

    #[test]
    fn a_small_entry_is_read() {
        let bytes = zip_of(&[("small.txt", b"hello")]);
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        let mut budget = ZipBudget::new();
        let text = budget.read_text(&mut archive, "small.txt", "EPUB").unwrap();
        assert_eq!(text, "hello");
        assert_eq!(budget.total(), 5);
    }

    #[test]
    fn an_unsafe_entry_name_is_refused() {
        let bytes = zip_of(&[("../secret.txt", b"x")]);
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        let mut budget = ZipBudget::new();
        let error = budget
            .read(&mut archive, "../secret.txt", "EPUB")
            .unwrap_err();
        assert!(error.to_string().contains("unsafe name"), "{error}");
    }

    #[test]
    fn a_large_input_is_refused_with_a_message() {
        let data = vec![0u8; 200];
        let error = read_capped(std::io::Cursor::new(data), 100, "the file").unwrap_err();
        assert!(error.to_string().contains("larger than"), "{error}");
    }

    #[test]
    fn xml_with_a_dtd_is_refused() {
        let text = "<?xml version=\"1.0\"?><!DOCTYPE book [<!ENTITY a \"b\">]><book/>";
        let error = parse_xml(text, "EPUB").unwrap_err();
        assert!(error.to_string().contains("invalid XML"), "{error}");
    }

    #[test]
    fn a_deeply_nested_file_is_refused() {
        let mut text = String::from("<root>");
        for _ in 0..MAX_XML_DEPTH + 1 {
            text.push_str("<a>");
        }
        let error = parse_xml(&text, "EPUB").unwrap_err();
        assert!(error.to_string().contains("nests deeper"), "{error}");
    }

    #[test]
    fn xml_at_the_depth_cap_is_read() {
        // `root` plus 255 nested elements is exactly the cap.
        let mut text = String::from("<root>");
        for _ in 0..MAX_XML_DEPTH - 1 {
            text.push_str("<a>");
        }
        for _ in 0..MAX_XML_DEPTH - 1 {
            text.push_str("</a>");
        }
        text.push_str("</root>");
        let document = parse_xml(&text, "EPUB").unwrap();
        assert_eq!(document.root_element().tag_name().name(), "root");
    }

    #[test]
    fn comments_and_cdata_do_not_count_as_depth() {
        let text = "<root><!-- <a><a><a> --><![CDATA[ <a><a> ]]><b/></root>";
        let document = parse_xml(text, "EPUB").unwrap();
        assert_eq!(document.root_element().tag_name().name(), "root");
    }

    #[test]
    fn plain_xml_is_read() {
        let document = parse_xml("<book><title>x</title></book>", "EPUB").unwrap();
        assert_eq!(document.root_element().tag_name().name(), "book");
    }
}
