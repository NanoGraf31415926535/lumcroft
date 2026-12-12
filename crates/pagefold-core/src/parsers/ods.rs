//! OpenDocument spreadsheet parser: each sheet becomes one chapter with the
//! first row as the table header.

use std::path::Path;

use crate::error::{Error, Result};
use crate::model::{Block, Chapter, Document, Metadata, StyledText, StyledTextBuilder};
use crate::parsers::odt::{
    archive_of, attr, find_child, read_entry, xml_document, MAX_REPEAT, MAX_TABLE_COLUMNS,
    MAX_TABLE_ROWS,
};

/// Parse an OpenDocument spreadsheet.
pub fn parse(bytes: &[u8], path_hint: Option<&Path>) -> Result<Document> {
    let mut archive = archive_of(bytes, "ODS")?;
    let content = read_entry(&mut archive, "content.xml")?;
    let meta = read_entry(&mut archive, "meta.xml").ok();
    let document = xml_document(&content)?;
    let root = document.root_element();

    let mut chapters: Vec<Chapter> = Vec::new();
    if let Some(spreadsheet) =
        find_child(root, "body").and_then(|body| find_child(body, "spreadsheet"))
    {
        for table in spreadsheet
            .children()
            .filter(|child| child.is_element() && child.tag_name().name() == "table")
        {
            if let Some(chapter) = read_table(table) {
                chapters.push(chapter);
            }
        }
    }

    if chapters.is_empty() {
        return Err(Error::Parse {
            format: "ODS".to_string(),
            message: "the spreadsheet has no readable rows".to_string(),
        });
    }

    let mut parsed = Document::new(read_metadata(meta.as_deref()));
    parsed.chapters = chapters;
    parsed.metadata.title = parsed.metadata.title.take().or_else(|| {
        path_hint.and_then(|path| {
            path.file_stem()
                .map(|stem| stem.to_string_lossy().to_string())
        })
    });
    Ok(parsed)
}

fn read_metadata(meta: Option<&str>) -> Metadata {
    let mut metadata = Metadata::default();
    let Some(meta) = meta else {
        return metadata;
    };
    let Some(document) = tree(meta) else {
        return metadata;
    };
    for node in document.descendants().filter(|node| node.is_element()) {
        let text = node
            .text()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string);
        match node.tag_name().name() {
            "title" if metadata.title.is_none() => metadata.title = text,
            "creator" if metadata.author.is_none() => metadata.author = text,
            "language" if metadata.language.is_none() => metadata.language = text,
            _ => {}
        }
    }
    metadata
}

/// One sheet as a chapter whose only block is a table.
fn read_table(table: roxmltree::Node) -> Option<Chapter> {
    let title = attr(table, "name").map(str::to_string);
    let mut rows: Vec<Vec<StyledText>> = Vec::new();

    read_rows(table, &mut rows);

    if rows.is_empty() {
        return None;
    }
    // The first row of the sheet repeats as a header when the sheet grows, so
    // it holds the column names.
    let width = rows.iter().map(Vec::len).max().unwrap_or(0);
    let mut header = rows.remove(0);
    header.resize_with(width, StyledText::default);
    for row in &mut rows {
        row.resize_with(width, StyledText::default);
    }

    Some(Chapter {
        title,
        blocks: vec![Block::Table { header, rows }],
    })
}

/// Walk the rows of a sheet, also inside the group wrappers ODF allows.
fn read_rows(node: roxmltree::Node, rows: &mut Vec<Vec<StyledText>>) {
    for child in node.children().filter(|child| child.is_element()) {
        if rows.len() >= MAX_TABLE_ROWS {
            return;
        }
        match child.tag_name().name() {
            "table-row" => read_row(child, rows),
            "table-header-rows" | "table-row-group" | "table-rows" => read_rows(child, rows),
            _ => {}
        }
    }
}

/// Read one row, expanding repeated cells and repeated rows.
fn read_row(row: roxmltree::Node, rows: &mut Vec<Vec<StyledText>>) {
    let repeated = attr(row, "number-rows-repeated")
        .and_then(|value| value.trim().parse::<usize>().ok())
        .unwrap_or(1)
        .max(1);
    let mut cells: Vec<StyledText> = Vec::new();
    for cell in row.children().filter(|cell| {
        cell.is_element() && matches!(cell.tag_name().name(), "table-cell" | "covered-table-cell")
    }) {
        if cells.len() >= MAX_TABLE_COLUMNS {
            break;
        }
        let repeat = attr(cell, "number-columns-repeated")
            .and_then(|value| value.trim().parse::<usize>().ok())
            .unwrap_or(1)
            .clamp(1, MAX_REPEAT)
            .min(MAX_TABLE_COLUMNS - cells.len());
        let text = cell_text(cell);
        for _ in 0..repeat {
            cells.push(text.clone());
        }
    }
    while cells.last().is_some_and(|cell| cell.is_empty()) {
        cells.pop();
    }
    if cells.is_empty() {
        return;
    }
    // Padding rows at the end of a sheet repeat thousands of times, so a huge
    // count only keeps one row.
    let copies = if repeated > MAX_REPEAT { 1 } else { repeated };
    for _ in 0..copies {
        if rows.len() >= MAX_TABLE_ROWS {
            return;
        }
        rows.push(cells.clone());
    }
}

/// Text of one cell: every paragraph inside it, joined with a space.
fn cell_text(cell: roxmltree::Node) -> StyledText {
    let mut builder = StyledTextBuilder::new();
    let mut paragraphs: Vec<StyledText> = Vec::new();
    for child in cell.descendants().filter(|node| node.is_element()) {
        if !matches!(child.tag_name().name(), "p" | "h") {
            continue;
        }
        let mut inner = StyledTextBuilder::new();
        collect_inline(child, &mut inner);
        let text = inner.finish();
        if !text.is_empty() {
            paragraphs.push(text);
        }
    }
    if paragraphs.is_empty() {
        // A cell can hold its text directly, without a paragraph.
        collect_inline(cell, &mut builder);
    }
    for paragraph in paragraphs {
        builder.append(paragraph);
    }
    builder.finish()
}

fn collect_inline(node: roxmltree::Node, builder: &mut StyledTextBuilder) {
    for child in node.children() {
        if child.is_text() {
            if let Some(text) = child.text() {
                builder.push_collapsed(text, &[]);
            }
            continue;
        }
        if !child.is_element() {
            continue;
        }
        match child.tag_name().name() {
            "s" => {
                let count = attr(child, "c")
                    .and_then(|value| value.trim().parse::<usize>().ok())
                    .unwrap_or(1)
                    .clamp(1, 64);
                builder.push_raw(&" ".repeat(count));
            }
            "tab" => builder.push_raw("\t"),
            "line-break" => builder.push_raw("\n"),
            "p" | "h" => builder.push_raw(" "),
            _ => collect_inline(child, builder),
        }
    }
}

/// Parse XML with no DTD and the shared node limit.
fn tree(text: &str) -> Option<roxmltree::Document<'_>> {
    crate::parsers::limits::parse_xml(text, "ODS").ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};

    const CONTENT: &str = include_str!("../../tests/fixtures/ods-content.xml");

    const META: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
    xmlns:dc="http://purl.org/dc/elements/1.1/">
  <office:meta><dc:title>Sample ODS</dc:title><dc:creator>Ada Example</dc:creator></office:meta>
</office:document-meta>"#;

    fn sample() -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, bytes) in [
            (
                "mimetype",
                b"application/vnd.oasis.opendocument.spreadsheet".as_slice(),
            ),
            ("content.xml", CONTENT.as_bytes()),
            ("meta.xml", META.as_bytes()),
        ] {
            writer.start_file(name, options).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn each_sheet_becomes_a_chapter() {
        let document = parse(&sample(), None).unwrap();
        let titles: Vec<String> = document
            .chapters
            .iter()
            .filter_map(|chapter| chapter.title.clone())
            .collect();
        assert_eq!(titles, vec!["Sheet1", "Sheet2"]);
        assert_eq!(document.metadata.title.as_deref(), Some("Sample ODS"));
        assert_eq!(document.metadata.author.as_deref(), Some("Ada Example"));
    }

    #[test]
    fn first_row_is_the_header() {
        let document = parse(&sample(), None).unwrap();
        let table = match &document.chapters[0].blocks[0] {
            Block::Table { header, rows } => (header, rows),
            other => panic!("unexpected block: {other:?}"),
        };
        assert_eq!(table.0.len(), 2);
        assert_eq!(table.0[0].text, "Name");
        assert_eq!(table.0[1].text, "Amount");
        assert_eq!(table.1.len(), 2);
        assert_eq!(table.1[0][0].text, "Widget");
        assert_eq!(table.1[1][1].text, "12.5");
    }

    #[test]
    fn repeated_rows_and_columns_are_expanded_once() {
        let document = parse(&sample(), None).unwrap();
        let table = match &document.chapters[1].blocks[0] {
            Block::Table { header, rows } => (header, rows),
            other => panic!("unexpected block: {other:?}"),
        };
        assert_eq!(table.0[0].text, "Note");
        // The row repeats three times; the padding row at the end is dropped.
        assert_eq!(table.1.len(), 3);
        assert_eq!(table.1[0][0].text, "same");
        assert_eq!(table.1[2][0].text, "same");
    }

    #[test]
    fn broken_zip_returns_an_error() {
        let error = parse(b"PK\x03\x04 not really", None).unwrap_err();
        assert!(matches!(error, Error::Parse { .. }), "error was: {error}");
    }
}

#[cfg(test)]
mod limits_test {
    /// A file with more than a million nodes must be refused, not followed.
    /// The nodes are siblings, so the parser never nests deeply.
    #[test]
    fn a_node_bomb_is_refused() {
        let mut xml = String::from("<root>");
        for _ in 0..1_200_000 {
            xml.push_str("<a/>");
        }
        assert!(super::tree(&xml).is_none(), "the node bomb was read");
    }
}
