//! Format detection by magic bytes, container markers and file extension.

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
    Doc,
    Pdf,
    Image,
    Mobi,
    Azw3,
    Fb2,
    Rtf,
    Odt,
    Ods,
    Cbz,
    Cbr,
    Csv,
    Tsv,
    Xlsx,
    Json,
    Yaml,
    Pptx,
    Srt,
    Vtt,
    Lrc,
    Log,
    /// Unknown format whose bytes still look like text: shown as plain text.
    Fallback,
}

impl Format {
    pub fn as_str(self) -> &'static str {
        match self {
            Format::Text => "plain text",
            Format::Markdown => "Markdown",
            Format::Html => "HTML",
            Format::Epub => "EPUB",
            Format::Docx => "DOCX",
            Format::Doc => "old Word file",
            Format::Pdf => "PDF",
            Format::Image => "image",
            Format::Mobi => "MOBI",
            Format::Azw3 => "AZW3",
            Format::Fb2 => "FB2",
            Format::Rtf => "RTF",
            Format::Odt => "ODT",
            Format::Ods => "ODS",
            Format::Cbz => "CBZ comic",
            Format::Cbr => "CBR comic",
            Format::Csv => "CSV",
            Format::Tsv => "TSV",
            Format::Xlsx => "XLSX",
            Format::Json => "JSON",
            Format::Yaml => "YAML",
            Format::Pptx => "PPTX",
            Format::Srt => "SRT subtitles",
            Format::Vtt => "VTT subtitles",
            Format::Lrc => "LRC lyrics",
            Format::Log => "log file",
            Format::Fallback => "plain text",
        }
    }

    /// File endings that select this format, without the dot.
    pub fn extensions(self) -> &'static [&'static str] {
        match self {
            Format::Text => &["txt", "text"],
            Format::Log => &["log", "out", "err"],
            Format::Markdown => &["md", "markdown", "mdown", "mkd"],
            Format::Html => &["html", "htm", "xhtml"],
            Format::Epub => &["epub"],
            Format::Docx => &["docx"],
            Format::Doc => &["doc"],
            Format::Pdf => &["pdf"],
            Format::Image => &[
                "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "svg", "avif",
            ],
            Format::Mobi => &["mobi", "prc"],
            Format::Azw3 => &["azw3", "azw"],
            Format::Fb2 => &["fb2"],
            Format::Rtf => &["rtf"],
            Format::Odt => &["odt", "ott"],
            Format::Ods => &["ods", "ots"],
            Format::Cbz => &["cbz"],
            Format::Cbr => &["cbr"],
            Format::Csv => &["csv"],
            Format::Tsv => &["tsv"],
            Format::Xlsx => &["xlsx", "xlsm"],
            Format::Json => &["json"],
            Format::Yaml => &["yaml", "yml"],
            Format::Pptx => &["pptx"],
            Format::Srt => &["srt"],
            Format::Vtt => &["vtt"],
            Format::Lrc => &["lrc"],
            Format::Fallback => &[],
        }
    }

    /// What Pagefold does with this format, in one line.
    pub fn description(self) -> &'static str {
        match self {
            Format::Text => "plain text, wrapped into paragraphs",
            Format::Log => "logs and other line based text",
            Format::Markdown => "Markdown with headings, lists and code",
            Format::Html => "web pages such as saved articles",
            Format::Epub => "EPUB books with chapters and pictures",
            Format::Docx => "Word documents with pictures",
            Format::Doc => "old Word documents: Pagefold says how to save them as DOCX or RTF",
            Format::Pdf => "PDF documents, page by page",
            Format::Image => "pictures shown as a single page",
            Format::Mobi => "Kindle books: PalmDOC, MOBI and HUFF/CDIC",
            Format::Azw3 => "Kindle books, also with the KF8 part",
            Format::Fb2 => "FictionBook XML with sections and pictures",
            Format::Rtf => "Rich Text with bold, italic and headings",
            Format::Odt => "OpenDocument text with headings",
            Format::Ods => "OpenDocument sheets as tables",
            Format::Cbz => "comic archives, one page per picture",
            Format::Cbr => "comic archives in RAR, needs the archive unpacked first",
            Format::Csv => "comma separated values as a table",
            Format::Tsv => "tab separated values as a table",
            Format::Xlsx => "Excel sheets, one chapter per sheet",
            Format::Json => "JSON as indented text",
            Format::Yaml => "YAML as indented text",
            Format::Pptx => "slides with their notes",
            Format::Srt => "subtitles with their time stamps",
            Format::Vtt => "WebVTT subtitles with their time stamps",
            Format::Lrc => "lyrics with their time stamps",
            Format::Fallback => "any other text file, shown as it is",
        }
    }
}

impl std::fmt::Display for Format {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Every format Pagefold reads, in the order the command line prints them.
pub fn supported() -> Vec<Format> {
    vec![
        Format::Text,
        Format::Log,
        Format::Markdown,
        Format::Html,
        Format::Epub,
        Format::Docx,
        Format::Doc,
        Format::Pdf,
        Format::Image,
        Format::Mobi,
        Format::Azw3,
        Format::Fb2,
        Format::Rtf,
        Format::Odt,
        Format::Ods,
        Format::Csv,
        Format::Tsv,
        Format::Xlsx,
        Format::Json,
        Format::Yaml,
        Format::Cbz,
        Format::Cbr,
        Format::Pptx,
        Format::Srt,
        Format::Vtt,
        Format::Lrc,
        Format::Fallback,
    ]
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
    if let Some(format) = from_content(bytes) {
        return Ok(format);
    }
    if let Some(format) = from_extension(path) {
        return Ok(format);
    }
    if looks_like_text(bytes) {
        return Ok(Format::Fallback);
    }
    Err(Error::UnknownFormat {
        hint: path
            .map(|path| path.display().to_string())
            .unwrap_or_else(|| "the input".to_string()),
    })
}

/// True when the bytes are UTF-8, a byte order mark of UTF-16, or a text
/// encoding Pagefold can decode without reading it as binary data.
pub fn looks_like_text(bytes: &[u8]) -> bool {
    if bytes.is_empty() {
        return false;
    }
    if let Some(text) = decode_text(bytes) {
        // A few control characters are normal in text, many mean binary.
        let mut controls = 0usize;
        let mut total = 0usize;
        for character in text.chars() {
            total += 1;
            if character == '\0' {
                return false;
            }
            if character.is_control() && !matches!(character, '\n' | '\r' | '\t' | '\u{0c}') {
                controls += 1;
            }
        }
        return total > 0 && controls * 100 < total;
    }
    false
}

/// Decode bytes as UTF-8, then as a common single byte text encoding.
pub fn decode_text(bytes: &[u8]) -> Option<String> {
    if let Ok(text) = std::str::from_utf8(bytes) {
        return Some(text.to_string());
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (text, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return Some(text.into_owned());
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (text, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return Some(text.into_owned());
    }
    // Windows-1252 always decodes, so only keep it when the bytes look like text.
    let (text, _, had_errors) = encoding_rs::WINDOWS_1252.decode(bytes);
    if had_errors {
        return None;
    }
    if text
        .chars()
        .any(|character| character == '\0' || character == '\u{fffd}')
    {
        return None;
    }
    Some(text.into_owned())
}

fn from_magic(bytes: &[u8]) -> Option<Format> {
    if bytes.starts_with(b"%PDF-") {
        return Some(Format::Pdf);
    }
    if bytes.len() >= 68 && &bytes[60..68] == b"BOOKMOBI" {
        return Some(Format::Mobi);
    }
    if bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) {
        // An old Office file, made of OLE2 blocks. Word, Excel and PowerPoint
        // share it, so Pagefold asks for a newer copy instead of guessing.
        return Some(Format::Doc);
    }
    if bytes.starts_with(b"Rar!\x1a\x07") {
        return Some(Format::Cbr);
    }
    if is_image(bytes) {
        return Some(Format::Image);
    }
    if starts_with_rtf(bytes) {
        return Some(Format::Rtf);
    }
    if is_fb2(bytes) {
        return Some(Format::Fb2);
    }
    None
}

fn starts_with_rtf(bytes: &[u8]) -> bool {
    let head: Vec<u8> = bytes
        .iter()
        .take(16)
        .copied()
        .filter(|byte| !byte.is_ascii_whitespace())
        .collect();
    head.starts_with(b"{\\rtf")
}

fn is_fb2(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(4096)];
    let text = String::from_utf8_lossy(head);
    let lowered = text.to_ascii_lowercase();
    lowered.contains("<fictionbook") || lowered.contains("><fictionbook")
}

fn from_content(bytes: &[u8]) -> Option<Format> {
    let head = &bytes[..bytes.len().min(4096)];
    let Ok(text) = std::str::from_utf8(head) else {
        return None;
    };
    let trimmed = text.trim_start_matches(['\u{feff}', ' ', '\t', '\r', '\n']);
    // A single JSON value that parses wins over the extension.
    if (trimmed.starts_with('{') || trimmed.starts_with('['))
        && bytes.len() >= 2
        && serde_json::from_str::<serde_json::Value>(&decode_text(bytes)?).is_ok()
    {
        return Some(Format::Json);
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
    if bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*\0") {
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
    let names: Vec<String> = archive.file_names().map(str::to_string).collect();
    if let Ok(mut entry) = archive.by_name("mimetype") {
        let mut mimetype = String::new();
        // The mimetype entry is a few bytes. Read it with a cap, so a hostile
        // zip cannot use the probe to fill the memory.
        if std::io::Read::read_to_string(&mut std::io::Read::take(&mut entry, 1024), &mut mimetype)
            .is_ok()
        {
            let mimetype = mimetype.trim();
            if mimetype.contains("epub") {
                return Some(Format::Epub);
            }
            if mimetype.contains("opendocument.text") {
                return Some(Format::Odt);
            }
            if mimetype.contains("opendocument.spreadsheet") {
                return Some(Format::Ods);
            }
        }
    }
    if names.iter().any(|name| name == "word/document.xml") {
        return Some(Format::Docx);
    }
    if names.iter().any(|name| name == "xl/workbook.xml") {
        return Some(Format::Xlsx);
    }
    if names.iter().any(|name| name == "ppt/presentation.xml") {
        return Some(Format::Pptx);
    }
    if names.iter().any(|name| name == "META-INF/container.xml") {
        return Some(Format::Epub);
    }
    if names.iter().any(|name| name == "content.xml") {
        return Some(Format::Odt);
    }
    None
}

fn from_extension(path: Option<&Path>) -> Option<Format> {
    let extension = path?.extension()?.to_str()?.to_ascii_lowercase();
    supported()
        .into_iter()
        .find(|format| format.extensions().contains(&extension.as_str()))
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
