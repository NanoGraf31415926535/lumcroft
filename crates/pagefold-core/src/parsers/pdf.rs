//! PDF parser with metadata, reflowed text, scan detection and a first-page cover.
//!
//! Text is read with `pdf-extract` (MIT) at the glyph positions of the PDF page,
//! then put into reading order: columns first, paragraphs kept, running heads
//! and page numbers dropped, and footnotes kept in the order the page prints
//! them. Page numbers in the shelf are then counted from the reflowed text by
//! the reader; the PDF's own page count lives in `metadata.page_count`.

use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};

use base64::Engine as _;
use pdf_extract::{
    output_doc, Document as PdfDocument, MediaBox, Object, OutputDev, OutputError, Transform,
};

use crate::error::{Error, Result};
use crate::model::{Block, Chapter, Document, ImageAsset, Metadata, StyledText};

const PDF_FORMAT: &str = "PDF";
const SCAN_MESSAGE: &str =
    "This PDF has no text layer. It looks like a scan, so there is no text to reflow. Show the original pages to read it.";
const BROKEN_MESSAGE: &str = "This PDF is damaged or incomplete, so Pagefold cannot open it.";
const LOCKED_MESSAGE: &str =
    "This PDF is locked with a password or encryption, so Pagefold cannot open it.";
const EMPTY_MESSAGE: &str = "This PDF has no pages to read.";

/// A weight for the median font size of a page.
fn median(values: &mut [f64]) -> f64 {
    if values.is_empty() {
        return 12.0;
    }
    values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    values[values.len() / 2]
}

fn utf16(bytes: &[u8], little: bool) -> Option<String> {
    let units: Vec<u16> = bytes
        .chunks(2)
        .filter(|pair| pair.len() == 2)
        .map(|pair| {
            if little {
                u16::from_le_bytes([pair[0], pair[1]])
            } else {
                u16::from_be_bytes([pair[0], pair[1]])
            }
        })
        .collect();
    String::from_utf16(&units).ok()
}

/// Decode a PDF text string. `lopdf` knows PDFDocEncoding, UTF-16BE and UTF-8.
fn text_string(doc: &PdfDocument, object: &Object) -> Option<String> {
    let object = match object {
        Object::Reference(id) => doc.get_object(*id).ok()?,
        other => other,
    };
    let decoded = lopdf::decode_text_string(object).ok().or_else(|| {
        let bytes = object.as_str().ok()?;
        if bytes.starts_with(&[0xfe, 0xff]) {
            utf16(&bytes[2..], false)
        } else if bytes.starts_with(&[0xff, 0xfe]) {
            utf16(&bytes[2..], true)
        } else {
            Some(String::from_utf8_lossy(bytes).into_owned())
        }
    })?;
    let clean = decoded.replace('\0', " ").trim().to_string();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

fn info_dict(doc: &PdfDocument) -> Option<&lopdf::Dictionary> {
    let info = doc.trailer.get(b"Info").ok()?;
    let object = match info {
        Object::Reference(id) => doc.get_object(*id).ok()?,
        other => other,
    };
    object.as_dict().ok()
}

fn info_value(doc: &PdfDocument, key: &[u8]) -> Option<String> {
    let info = info_dict(doc)?;
    let value = info.get(key).ok()?;
    text_string(doc, value)
}

/// Read the first matching element text from an XMP packet, without a full XML tree.
fn xmp_field(xmp: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}");
    let start = xmp.find(&open)?;
    let after_open = &xmp[start..];
    let content_start = after_open.find('>')? + start + 1;
    let content_end = xmp[content_start..].find(&format!("</{tag}>"))? + content_start;
    let inner = &xmp[content_start..content_end];
    // For dc:title / dc:creator the value is in the first rdf:li.
    let value = if let Some(li) = inner.find("<rdf:li") {
        let rest = &inner[li..];
        let open_end = rest.find('>')?;
        let after = &rest[open_end + 1..];
        let close = after.find("</rdf:li>")?;
        &after[..close]
    } else {
        inner
    };
    let text = value.split('<').next().unwrap_or(value).trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

fn xmp_packet(doc: &PdfDocument) -> Option<String> {
    let catalog = doc.catalog().ok()?;
    let metadata = catalog.get(b"Metadata").ok()?;
    let object = match metadata {
        Object::Reference(id) => doc.get_object(*id).ok()?,
        other => other,
    };
    let stream = object.as_stream().ok()?;
    let bytes = stream
        .decompressed_content()
        .unwrap_or_else(|_| stream.content.clone());
    String::from_utf8(bytes).ok()
}

fn read_metadata(doc: &PdfDocument, page_count: u32) -> Metadata {
    let xmp = xmp_packet(doc);
    let title = info_value(doc, b"Title").or_else(|| {
        xmp.as_deref()
            .and_then(|packet| xmp_field(packet, "dc:title"))
    });
    let author = info_value(doc, b"Author").or_else(|| {
        xmp.as_deref()
            .and_then(|packet| xmp_field(packet, "dc:creator"))
    });
    let catalog_lang = doc
        .catalog()
        .ok()
        .and_then(|catalog| catalog.get(b"Lang").ok())
        .and_then(|object| text_string(doc, object));
    let language = catalog_lang
        .or_else(|| info_value(doc, b"Language"))
        .or_else(|| {
            xmp.as_deref()
                .and_then(|packet| xmp_field(packet, "dc:language"))
        });
    Metadata {
        title,
        author,
        language,
        page_count: Some(page_count),
        ..Metadata::default()
    }
}

/// One glyph at its place on the page, with `y` measured from the top.
#[derive(Debug, Clone)]
struct Glyph {
    x: f64,
    y: f64,
    advance: f64,
    font: f64,
    text: String,
}

#[derive(Debug, Default)]
struct PageData {
    width: f64,
    height: f64,
    glyphs: Vec<Glyph>,
}

struct Collector {
    pages: Vec<PageData>,
    flip: Transform,
    offset_x: f64,
}

impl OutputDev for Collector {
    fn begin_page(
        &mut self,
        _page_num: u32,
        media_box: &MediaBox,
        _art_box: Option<(f64, f64, f64, f64)>,
    ) -> std::result::Result<(), OutputError> {
        let width = (media_box.urx - media_box.llx).abs().max(1.0);
        let height = (media_box.ury - media_box.lly).abs().max(1.0);
        self.pages.push(PageData {
            width,
            height,
            glyphs: Vec::new(),
        });
        // The same flip PlainTextOutput uses, so y grows down the page.
        self.flip = Transform::row_major(1.0, 0.0, 0.0, -1.0, 0.0, media_box.ury - media_box.lly);
        self.offset_x = media_box.llx;
        Ok(())
    }

    fn end_page(&mut self) -> std::result::Result<(), OutputError> {
        Ok(())
    }

    fn output_character(
        &mut self,
        trm: &Transform,
        width: f64,
        spacing: f64,
        font_size: f64,
        ch: &str,
    ) -> std::result::Result<(), OutputError> {
        let Some(page) = self.pages.last_mut() else {
            return Ok(());
        };
        let position = trm.post_transform(&self.flip);
        let determinant = (trm.m11 * trm.m22 - trm.m12 * trm.m21).abs();
        let scale = if determinant > 0.0 {
            determinant.sqrt()
        } else {
            1.0
        };
        let font = (font_size * scale).abs().clamp(1.0, 400.0);
        let x = position.m31 - self.offset_x;
        let y = position.m32;
        let advance = (width * font + spacing).max(0.0);
        let text: String = ch
            .chars()
            .map(|c| match c {
                '\u{fb01}' => "fi".to_string(),
                '\u{fb02}' => "fl".to_string(),
                '\u{fb03}' => "ffi".to_string(),
                '\u{fb04}' => "ffl".to_string(),
                '\u{00ad}' => String::new(),
                other => other.to_string(),
            })
            .collect();
        if text.is_empty() {
            return Ok(());
        }
        page.glyphs.push(Glyph {
            x,
            y,
            advance,
            font,
            text,
        });
        Ok(())
    }

    fn begin_word(&mut self) -> std::result::Result<(), OutputError> {
        Ok(())
    }
    fn end_word(&mut self) -> std::result::Result<(), OutputError> {
        Ok(())
    }
    fn end_line(&mut self) -> std::result::Result<(), OutputError> {
        Ok(())
    }
}

/// A run of text on one baseline, inside one column when a page has two.
#[derive(Debug, Clone)]
struct Line {
    x0: f64,
    x1: f64,
    y: f64,
    font: f64,
    text: String,
}

impl Line {
    fn wide(&self, page_width: f64) -> bool {
        self.x0 < page_width * 0.30 && self.x1 > page_width * 0.65
    }
}

fn collapse_space(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Build line segments from the glyphs of one page. Glyphs with a large
/// horizontal gap on the same baseline are separate lines, which keeps the two
/// columns of an academic page apart.
fn lines_from_glyphs(page: &PageData) -> Vec<Line> {
    let mut glyphs: Vec<&Glyph> = page.glyphs.iter().collect();
    glyphs.sort_by(|a, b| {
        a.y.partial_cmp(&b.y)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal))
    });

    // Group glyphs into baselines. A superscript or a footnote marker is a
    // little above or below the baseline and belongs to the same line.
    let mut rows: Vec<Vec<&Glyph>> = Vec::new();
    for glyph in glyphs {
        let joined = rows
            .last()
            .and_then(|row| row.first())
            .is_some_and(|first| (glyph.y - first.y).abs() <= (first.font * 0.55).max(1.5));
        if joined {
            if let Some(row) = rows.last_mut() {
                row.push(glyph);
            }
        } else {
            rows.push(vec![glyph]);
        }
    }

    let mut lines: Vec<Line> = Vec::new();
    for mut row in rows {
        row.sort_by(|a, b| a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal));
        let mut segment: Vec<&Glyph> = Vec::new();
        let mut last_end = f64::NEG_INFINITY;
        let mut first_font: f64 = 12.0;
        let flush = |segment: &mut Vec<&Glyph>, lines: &mut Vec<Line>| {
            if segment.is_empty() {
                return;
            }
            let mut text = String::new();
            let mut prev_end: Option<f64> = None;
            let mut font_sum = 0.0;
            let mut font_count = 0.0;
            for glyph in segment.iter() {
                let glyph_font = glyph.font;
                if let Some(end) = prev_end {
                    let gap = glyph.x - end;
                    if gap > (glyph_font * 0.18).max(1.2) {
                        text.push(' ');
                    }
                }
                if glyph.text == "\n" || glyph.text == "\r" {
                    if !text.ends_with(' ') {
                        text.push(' ');
                    }
                } else {
                    text.push_str(&glyph.text);
                }
                prev_end = Some(glyph.x + glyph.advance);
                font_sum += glyph_font;
                font_count += 1.0;
            }
            let clean = collapse_space(&text);
            if !clean.is_empty() {
                let x0 = segment.first().map(|g| g.x).unwrap_or(0.0);
                let x1 = segment.iter().map(|g| g.x + g.advance).fold(x0, f64::max);
                let y = segment.iter().map(|g| g.y).fold(f64::INFINITY, f64::min);
                let font = if font_count > 0.0 {
                    font_sum / font_count
                } else {
                    12.0
                };
                lines.push(Line {
                    x0,
                    x1,
                    y,
                    font,
                    text: clean,
                });
            }
            segment.clear();
        };

        for glyph in row {
            let gap = if segment.is_empty() {
                0.0
            } else {
                glyph.x - last_end
            };
            let break_segment = !segment.is_empty()
                && gap > (first_font.max(glyph.font) * 2.5).max(page.width * 0.04);
            if break_segment {
                flush(&mut segment, &mut lines);
                first_font = glyph.font;
            }
            if segment.is_empty() {
                first_font = glyph.font;
            }
            last_end = glyph.x + glyph.advance;
            segment.push(glyph);
        }
        flush(&mut segment, &mut lines);
    }
    lines
}

fn is_page_number(text: &str) -> bool {
    let lower = text.trim().to_lowercase();
    let stripped = lower
        .strip_prefix("page ")
        .or_else(|| lower.strip_prefix("p."))
        .unwrap_or(&lower)
        .trim();
    if stripped.is_empty() || stripped.len() > 12 {
        return false;
    }
    if stripped.chars().all(|c| c.is_ascii_digit()) {
        return true;
    }
    // Roman numerals, such as iv, xii.
    stripped.chars().all(|c| "ivxlcdm".contains(c))
        && stripped.chars().any(|c| "ivxlcdm".contains(c))
}

fn normalized_head(text: &str) -> String {
    text.chars()
        .map(|c| {
            if c.is_ascii_digit() {
                '#'
            } else if c.is_whitespace() {
                ' '
            } else {
                c.to_ascii_lowercase()
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// True for a line in the top or bottom margin that is a running head or a
/// page number. A repeated margin line is compared across all pages with
/// digits masked, so "Title 1" and "Title 2" count as the same running head.
fn is_running_head(line: &Line, page_height: f64, repeated: &HashSet<String>) -> bool {
    let in_margin = line.y < page_height * 0.095 || line.y > page_height * 0.90;
    if !in_margin {
        return false;
    }
    if is_page_number(&line.text) {
        return true;
    }
    repeated.contains(&normalized_head(&line.text))
}

fn is_footnote_line(line: &Line, page_height: f64, body_font: f64) -> bool {
    if line.y < page_height * 0.68 {
        return false;
    }
    let small = line.font <= body_font * 0.88;
    let marked = line.text.starts_with('[') && line.text.contains(']');
    small || (marked && line.font <= body_font * 1.05)
}

/// Reading order of lines on one page. Two columns are read left column first,
/// then right column, with full-width headings above or below them.
fn reading_order(lines: Vec<Line>, page_width: f64) -> Vec<Line> {
    if lines.is_empty() {
        return lines;
    }
    let mid = page_width * 0.5;
    let wide = |line: &Line| line.wide(page_width);
    let column_lines: Vec<&Line> = lines.iter().filter(|l| !wide(l)).collect();
    let left_count = column_lines.iter().filter(|l| l.x0 < mid).count();
    let right_count = column_lines.iter().filter(|l| l.x0 >= mid).count();
    let two_columns = left_count >= 2 && right_count >= 2;

    let by_y = |a: &Line, b: &Line| {
        a.y.partial_cmp(&b.y)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.x0.partial_cmp(&b.x0).unwrap_or(std::cmp::Ordering::Equal))
    };
    let mut sorted = lines;
    if !two_columns {
        sorted.sort_by(by_y);
        return sorted;
    }

    let column_min = sorted
        .iter()
        .filter(|l| !wide(l))
        .map(|l| l.y)
        .fold(f64::INFINITY, f64::min);
    let column_max = sorted
        .iter()
        .filter(|l| !wide(l))
        .map(|l| l.y)
        .fold(f64::NEG_INFINITY, f64::max);
    let mut top: Vec<Line> = Vec::new();
    let mut bottom: Vec<Line> = Vec::new();
    let mut middle: Vec<Line> = Vec::new();
    let mut left_lines: Vec<Line> = Vec::new();
    let mut right_lines: Vec<Line> = Vec::new();
    for line in sorted {
        if wide(&line) {
            if line.y <= column_min {
                top.push(line);
            } else if line.y > column_max {
                bottom.push(line);
            } else {
                middle.push(line);
            }
        } else if line.x0 < mid {
            left_lines.push(line);
        } else {
            right_lines.push(line);
        }
    }
    top.sort_by(by_y);
    left_lines.sort_by(by_y);
    right_lines.sort_by(by_y);
    bottom.sort_by(by_y);
    middle.sort_by(by_y);
    let mut ordered: Vec<Line> = Vec::new();
    ordered.extend(top);
    ordered.extend(left_lines);
    ordered.extend(right_lines);
    ordered.extend(middle);
    ordered.extend(bottom);
    ordered
}

fn starts_paragraph(previous: &Line, current: &Line, page_width: f64, body_font: f64) -> bool {
    // A line that moves back up the page starts a new block (a new column or
    // a column above a full-width rule).
    if current.y < previous.y - previous.font * 0.5 {
        return true;
    }
    let gap = current.y - previous.y;
    let same_font = (current.font - previous.font).abs() <= body_font * 0.15;
    if !same_font {
        return true;
    }
    if previous.text.ends_with(':') || previous.text.ends_with('.') {
        // Sentence end followed by a clear vertical gap is a paragraph break.
        if gap > previous.font * 1.45 {
            return true;
        }
    }
    if gap > (previous.font * 1.65).max(body_font * 1.6) {
        return true;
    }
    // A fresh first-line indent on a left-aligned line.
    let indented = current.x0 > previous.x0 + body_font * 0.9;
    let previous_short = previous.x1 < page_width * 0.80;
    indented && previous_short && (current.font - previous.font).abs() <= body_font * 0.1
}

fn join_lines(parts: &[Line]) -> String {
    let mut text = String::new();
    for (index, line) in parts.iter().enumerate() {
        if index > 0 {
            if text.ends_with('-') && !line.text.chars().next().is_some_and(|c| c.is_uppercase()) {
                text.pop();
            } else if !text.ends_with(' ') && !line.text.starts_with(' ') {
                text.push(' ');
            }
        }
        text.push_str(&line.text);
    }
    collapse_space(&text)
}

fn heading_level(line: &Line, body_font: f64) -> u8 {
    if line.font >= body_font * 1.6 {
        1
    } else if line.font >= body_font * 1.25 {
        2
    } else {
        0
    }
}

fn parse_footnote_label(text: &str) -> (String, String) {
    let trimmed = text.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some(close) = rest.find(']') {
            let label = rest[..close].trim().to_string();
            let content = rest[close + 1..].trim().to_string();
            if !label.is_empty() {
                return (label, content);
            }
        }
    }
    for (marker, rest) in [
        ("*", trimmed.strip_prefix('*').map(|r| ("*", r))),
        (
            "\u{2020}",
            trimmed.strip_prefix('\u{2020}').map(|r| ("\u{2020}", r)),
        ),
        (
            "\u{2021}",
            trimmed.strip_prefix('\u{2021}').map(|r| ("\u{2021}", r)),
        ),
    ] {
        if let Some((_, after)) = rest {
            return (marker.to_string(), after.trim().to_string());
        }
    }
    let digits: String = trimmed.chars().take_while(|c| c.is_ascii_digit()).collect();
    if !digits.is_empty() {
        let rest = trimmed[digits.len()..]
            .trim_start_matches(['.', ')', ' '])
            .trim()
            .to_string();
        if !rest.is_empty() {
            return (digits, rest);
        }
    }
    ("Note".to_string(), trimmed.to_string())
}

fn xml_escape(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&apos;"),
            other => escaped.push(other),
        }
    }
    escaped
}

/// Make a cover from the first page: a page with the lines at their measured
/// place, as an SVG image. This keeps the first page recognisable without a
/// raster library, and stays inside the normal embedded-image caps.
fn first_page_cover(page: &PageData, title: Option<&str>) -> Option<ImageAsset> {
    if page.glyphs.is_empty() {
        return None;
    }
    let width = page.width.max(1.0);
    let height = page.height.max(1.0);
    let lines = reading_order(lines_from_glyphs(page), width);
    if lines.is_empty() {
        return None;
    }
    let target_height = 480.0;
    let scale = target_height / height;
    let target_width = (width * scale).max(120.0);
    let mut svg = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {:.0} {:.0}\" role=\"img\" aria-label=\"{}\">\
         <rect width=\"100%\" height=\"100%\" fill=\"#f6f3ec\"/>\
         <rect x=\"{:.2}\" y=\"{:.2}\" width=\"{:.2}\" height=\"{:.2}\" fill=\"#fffdf8\" stroke=\"#ded8ca\"/>",
        target_width,
        target_height,
        xml_escape(title.unwrap_or("PDF first page")),
        target_width * 0.07,
        target_height * 0.05,
        target_width * 0.86,
        target_height * 0.90,
    );
    let ink = "#2f2b25";
    let mut last_y = f64::NEG_INFINITY;
    let mut drawn = 0;
    for line in lines.iter() {
        if line.text.trim().is_empty() {
            continue;
        }
        let x = line.x0 * scale;
        let y = (line.y * scale).max(4.0);
        if y - last_y < 2.0 {
            continue;
        }
        // Keep the cover simple and small: only the first page's visible lines.
        let size = (line.font * scale).clamp(3.2, 28.0);
        let text: String = line.text.chars().take(80).collect();
        svg.push_str(&format!(
            "<text x=\"{:.2}\" y=\"{:.2}\" font-family=\"Georgia, 'Times New Roman', serif\" font-size=\"{:.2}\" fill=\"{}\">{}</text>",
            x,
            y,
            size,
            ink,
            xml_escape(&text)
        ));
        last_y = y;
        drawn += 1;
        if drawn >= 80 || svg.len() > 12_000 {
            break;
        }
    }
    svg.push_str("</svg>");
    let encoded = base64::engine::general_purpose::STANDARD.encode(svg.as_bytes());
    Some(ImageAsset {
        src: "pdf-cover.svg".to_string(),
        alt: title.map(str::to_string),
        media_type: Some("image/svg+xml".to_string()),
        data_base64: Some(encoded),
        note: None,
    })
}

/// Follow indirect objects to the value they point at, with a small cap so a
/// reference loop in a damaged file cannot run forever.
fn resolve_object<'a>(doc: &'a PdfDocument, mut object: &'a Object) -> &'a Object {
    for _ in 0..16 {
        match object {
            Object::Reference(id) => match doc.get_object(*id) {
                Ok(next) => object = next,
                Err(_) => return object,
            },
            _ => return object,
        }
    }
    object
}

/// The resources of a page, or of the nearest parent page tree node that
/// holds them. Inherited resources are common in real PDFs.
fn page_resources<'a>(
    doc: &'a PdfDocument,
    page: &'a lopdf::Dictionary,
) -> Option<&'a lopdf::Dictionary> {
    let mut current = page;
    for _ in 0..16 {
        if let Ok(object) = current.get(b"Resources") {
            if let Ok(resources) = resolve_object(doc, object).as_dict() {
                return Some(resources);
            }
        }
        let parent = current.get(b"Parent").ok()?;
        current = resolve_object(doc, parent).as_dict().ok()?;
    }
    None
}

/// Use the largest JPEG image on the first page as its cover. A scanned page
/// stores its scan as a DCTDecode image stream, so no rendering is needed.
fn first_page_image_cover(
    doc: &PdfDocument,
    page_ids: &[(u32, lopdf::ObjectId)],
    title: Option<&str>,
) -> Option<ImageAsset> {
    let (_, page_id) = page_ids.first()?;
    let page = doc.get_object(*page_id).ok()?;
    let page = resolve_object(doc, page).as_dict().ok()?;
    let resources = page_resources(doc, page)?;
    let xobjects = resources.get(b"XObject").ok()?;
    let xobjects = resolve_object(doc, xobjects).as_dict().ok()?;
    let mut best: Option<(u64, Vec<u8>)> = None;
    for (_, object) in xobjects.iter() {
        let Object::Stream(stream) = resolve_object(doc, object) else {
            continue;
        };
        let dict = &stream.dict;
        let is_image = matches!(
            dict.get(b"Subtype").ok().map(|value| resolve_object(doc, value)),
            Some(Object::Name(name)) if name == b"Image"
        );
        if !is_image {
            continue;
        }
        let is_jpeg = match dict.get(b"Filter").ok().map(|value| resolve_object(doc, value)) {
            Some(Object::Name(name)) => name == b"DCTDecode",
            Some(Object::Array(items)) => items
                .iter()
                .any(|item| matches!(resolve_object(doc, item), Object::Name(name) if name == b"DCTDecode")),
            _ => false,
        };
        if !is_jpeg {
            continue;
        }
        let dimension =
            |key: &[u8]| match dict.get(key).ok().map(|value| resolve_object(doc, value)) {
                Some(Object::Integer(value)) if *value > 0 => *value as u64,
                _ => 0,
            };
        let area = dimension(b"Width").saturating_mul(dimension(b"Height"));
        if area == 0 || stream.content.len() < 4 || stream.content.len() > 4 * 1024 * 1024 {
            continue;
        }
        if best.as_ref().is_none_or(|(best_area, _)| area > *best_area) {
            best = Some((area, stream.content.clone()));
        }
    }
    let (_, bytes) = best?;
    let asset = ImageAsset::from_bytes(
        &bytes,
        "pdf-cover.jpg",
        title.map(str::to_string),
        Some("image/jpeg".to_string()),
    );
    asset.data_base64.as_ref()?;
    Some(asset)
}

fn build_document(metadata: Metadata, pages: &[PageData]) -> Result<Document> {
    let mut page_layouts: Vec<Vec<Line>> = Vec::new();
    let mut repeated: HashMap<String, HashSet<usize>> = HashMap::new();

    for (page_index, page) in pages.iter().enumerate() {
        let mut lines = lines_from_glyphs(page);
        // The margin lines are collected before footnotes are split out,
        // because a page number may be as small as a footnote.
        for line in &lines {
            let in_margin = line.y < page.height * 0.095 || line.y > page.height * 0.90;
            if in_margin && !is_page_number(&line.text) {
                repeated
                    .entry(normalized_head(&line.text))
                    .or_default()
                    .insert(page_index);
            }
        }
        lines.retain(|line| !line.text.trim().is_empty());
        page_layouts.push(lines);
    }

    let repeated_heads: HashSet<String> = repeated
        .into_iter()
        .filter(|(key, pages_seen)| !key.is_empty() && pages_seen.len() >= 2)
        .map(|(key, _)| key)
        .collect();

    let all_fonts: Vec<f64> = page_layouts
        .iter()
        .flat_map(|lines| lines.iter())
        .map(|line| line.font)
        .collect();
    let mut fonts_for_median = all_fonts.clone();
    let body_font = median(&mut fonts_for_median).max(4.0);

    let mut any_text = false;
    let mut chapter_blocks: Vec<Block> = Vec::new();
    let mut chapters: Vec<Chapter> = Vec::new();
    let book_title = metadata.title.clone();

    for (page_index, page) in pages.iter().enumerate() {
        let mut lines = std::mem::take(&mut page_layouts[page_index]);
        lines.retain(|line| !is_running_head(line, page.height, &repeated_heads));

        let mut footnotes: Vec<Line> = Vec::new();
        let mut body: Vec<Line> = Vec::new();
        for line in lines {
            if is_footnote_line(&line, page.height, body_font) {
                footnotes.push(line);
            } else {
                body.push(line);
            }
        }

        let ordered_body = reading_order(body, page.width);
        let ordered_footnotes = reading_order(footnotes, page.width);

        // Group body lines into paragraphs and headings.
        let mut index = 0;
        while index < ordered_body.len() {
            let first = &ordered_body[index];
            let level = heading_level(first, body_font);
            if level > 0 {
                // A heading keeps its own font size and is not merged with body text.
                let mut parts: Vec<Line> = vec![first.clone()];
                index += 1;
                while index < ordered_body.len() {
                    let next = &ordered_body[index];
                    let same_heading = heading_level(next, body_font) > 0
                        && (next.font - first.font).abs() <= body_font * 0.2
                        && (next.y - parts.last().map(|l| l.y).unwrap_or(first.y))
                            <= first.font * 1.8;
                    if !same_heading {
                        break;
                    }
                    parts.push(next.clone());
                    index += 1;
                }
                let text = join_lines(&parts);
                if !text.is_empty() {
                    any_text = true;
                    let heading = Block::Heading {
                        level,
                        content: StyledText::new(text.clone()),
                    };
                    if level == 1 {
                        if !chapter_blocks.is_empty() {
                            chapters.push(Chapter {
                                title: None,
                                blocks: std::mem::take(&mut chapter_blocks),
                            });
                        }
                        chapters.push(Chapter {
                            title: Some(text),
                            blocks: vec![heading],
                        });
                    } else if let Some(last) = chapters.last_mut() {
                        last.blocks.push(heading);
                    } else {
                        chapter_blocks.push(heading);
                    }
                }
                continue;
            }

            let mut parts: Vec<Line> = vec![first.clone()];
            index += 1;
            while index < ordered_body.len() {
                let next = &ordered_body[index];
                if heading_level(next, body_font) > 0 {
                    break;
                }
                if starts_paragraph(parts.last().unwrap_or(first), next, page.width, body_font) {
                    break;
                }
                parts.push(next.clone());
                index += 1;
            }
            let text = join_lines(&parts);
            if !text.is_empty() && text.chars().any(|c| c.is_alphanumeric()) {
                any_text = true;
                let paragraph = Block::Paragraph {
                    content: StyledText::new(text),
                };
                if let Some(last) = chapters.last_mut() {
                    last.blocks.push(paragraph);
                } else {
                    chapter_blocks.push(paragraph);
                }
            }
        }

        // Footnotes stay after the body of the page, in their reading order.
        let mut note_index = 0;
        while note_index < ordered_footnotes.len() {
            let first = &ordered_footnotes[note_index];
            let marked = first.text.starts_with('[')
                || first.text.chars().next().is_some_and(|c| {
                    c.is_ascii_digit() || c == '*' || c == '\u{2020}' || c == '\u{2021}'
                });
            let mut parts: Vec<Line> = vec![first.clone()];
            note_index += 1;
            while note_index < ordered_footnotes.len() {
                let next = &ordered_footnotes[note_index];
                let next_marked = next.text.starts_with('[')
                    || next.text.chars().next().is_some_and(|c| {
                        c.is_ascii_digit() || c == '*' || c == '\u{2020}' || c == '\u{2021}'
                    });
                if marked && next_marked {
                    break;
                }
                if !marked
                    && starts_paragraph(parts.last().unwrap_or(first), next, page.width, body_font)
                {
                    break;
                }
                parts.push(next.clone());
                note_index += 1;
            }
            let combined = join_lines(&parts);
            if combined.is_empty() {
                continue;
            }
            let (label, content) = parse_footnote_label(&combined);
            if content.is_empty() {
                continue;
            }
            any_text = true;
            let note = Block::Footnote {
                label,
                content: StyledText::new(content),
            };
            if let Some(last) = chapters.last_mut() {
                last.blocks.push(note);
            } else {
                chapter_blocks.push(note);
            }
        }
    }

    let mut document = Document::new(metadata);
    if !any_text {
        document.metadata.pdf_scanned = Some(true);
        document.chapters.push(Chapter {
            title: None,
            blocks: vec![Block::Paragraph {
                content: StyledText::new(SCAN_MESSAGE),
            }],
        });
        return Ok(document);
    }

    if !chapter_blocks.is_empty() {
        chapters.insert(
            0,
            Chapter {
                title: book_title.clone(),
                blocks: chapter_blocks,
            },
        );
    }
    document.chapters = chapters;
    Ok(document)
}

fn map_load_error(error: lopdf::Error) -> Error {
    let message = match &error {
        lopdf::Error::Decryption(_) => LOCKED_MESSAGE.to_string(),
        _ => BROKEN_MESSAGE.to_string(),
    };
    Error::Parse {
        format: PDF_FORMAT.to_string(),
        message,
    }
}

/// Parse a PDF into the common document model.
pub fn parse(bytes: &[u8]) -> Result<Document> {
    if !bytes.starts_with(b"%PDF-") && !bytes.windows(5).take(1024).any(|w| w == b"%PDF-") {
        return Err(Error::Parse {
            format: PDF_FORMAT.to_string(),
            message: BROKEN_MESSAGE.to_string(),
        });
    }
    let doc = PdfDocument::load_mem(bytes).map_err(map_load_error)?;
    if doc.is_encrypted() {
        return Err(Error::Parse {
            format: PDF_FORMAT.to_string(),
            message: LOCKED_MESSAGE.to_string(),
        });
    }
    // A PDF without a readable catalog or page tree is damaged. Check before
    // pdf-extract walks it, because its helpers have old panicking paths.
    let catalog_ok = doc.catalog().is_ok();
    let page_ids: Vec<(u32, lopdf::ObjectId)> = if catalog_ok {
        catch_unwind(AssertUnwindSafe(|| doc.get_pages()))
            .map(|pages| pages.into_iter().collect())
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    if page_ids.is_empty() {
        return Err(Error::Parse {
            format: PDF_FORMAT.to_string(),
            message: BROKEN_MESSAGE.to_string(),
        });
    }
    let page_count = u32::try_from(page_ids.len()).unwrap_or(u32::MAX);
    let metadata = read_metadata(&doc, page_count);

    let mut collector = Collector {
        pages: Vec::new(),
        flip: Transform::row_major(1.0, 0.0, 0.0, 1.0, 0.0, 0.0),
        offset_x: 0.0,
    };
    let output = catch_unwind(AssertUnwindSafe(|| output_doc(&doc, &mut collector)));
    match output {
        Ok(Ok(())) => {}
        Ok(Err(error)) => {
            let lower = error.to_string().to_lowercase();
            let message = if lower.contains("password")
                || lower.contains("encrypt")
                || lower.contains("decrypt")
            {
                LOCKED_MESSAGE.to_string()
            } else {
                BROKEN_MESSAGE.to_string()
            };
            return Err(Error::Parse {
                format: PDF_FORMAT.to_string(),
                message,
            });
        }
        Err(_) => {
            return Err(Error::Parse {
                format: PDF_FORMAT.to_string(),
                message: BROKEN_MESSAGE.to_string(),
            });
        }
    }
    if collector.pages.is_empty() {
        return Err(Error::Parse {
            format: PDF_FORMAT.to_string(),
            message: EMPTY_MESSAGE.to_string(),
        });
    }

    // The cover comes from the first page when no cover image is present in
    // the PDF. The first page layout is enough to make a clear thumbnail.
    let mut metadata = metadata;
    if metadata.cover.is_none() {
        metadata.cover = first_page_image_cover(&doc, &page_ids, metadata.title.as_deref())
            .or_else(|| first_page_cover(&collector.pages[0], metadata.title.as_deref()));
    }
    let _ = &metadata.cover;
    build_document(metadata, &collector.pages)
}
