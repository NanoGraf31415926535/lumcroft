//! XLSX parser: one chapter per sheet, every sheet a table.

use std::collections::HashMap;
use std::io::{Cursor, Read};
use std::path::Path;

use crate::error::{Error, Result};
use crate::model::{Block, Chapter, Document, Metadata, StyledText};

/// Most rows Lumcroft reads from one sheet.
const MAX_ROWS: usize = 20_000;

/// Parse an Excel workbook.
pub fn parse(bytes: &[u8], _path_hint: Option<&Path>) -> Result<Document> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|error| Error::Parse {
        format: "XLSX".to_string(),
        message: format!("cannot open the container: {error}"),
    })?;

    let workbook = read_text(&mut archive, "xl/workbook.xml")?.ok_or_else(|| Error::Parse {
        format: "XLSX".to_string(),
        message: "the workbook has no xl/workbook.xml".to_string(),
    })?;
    let shared = read_text(&mut archive, "xl/sharedStrings.xml")
        .ok()
        .flatten()
        .map(|xml| read_shared_strings(&xml))
        .unwrap_or_default();
    let rels = read_text(&mut archive, "xl/_rels/workbook.xml.rels")
        .ok()
        .flatten()
        .map(|xml| read_rels(&xml))
        .unwrap_or_default();

    let sheets = read_sheets(&workbook)?;
    if sheets.is_empty() {
        return Err(Error::Parse {
            format: "XLSX".to_string(),
            message: "the workbook has no sheets".to_string(),
        });
    }

    let mut chapters: Vec<Chapter> = Vec::new();
    for (name, target) in sheets {
        let path = rels
            .get(&target)
            .cloned()
            .unwrap_or_else(|| format!("xl/{target}"));
        let Some(xml) = read_text(&mut archive, &path).ok().flatten() else {
            continue;
        };
        let (header, rows) = read_sheet(&xml, &shared);
        if header.is_empty() && rows.is_empty() {
            continue;
        }
        let blocks = vec![Block::Table { header, rows }];
        chapters.push(Chapter {
            title: Some(name),
            blocks,
        });
    }

    if chapters.is_empty() {
        return Err(Error::Parse {
            format: "XLSX".to_string(),
            message: "the workbook has no cells Lumcroft can read".to_string(),
        });
    }

    let mut document = Document::new(Metadata::default());
    document.chapters = chapters;
    Ok(document)
}

fn read_text(archive: &mut zip::ZipArchive<Cursor<&[u8]>>, name: &str) -> Result<Option<String>> {
    let mut entry = match archive.by_name(name) {
        Ok(entry) => entry,
        Err(_) => return Ok(None),
    };
    let mut text = String::new();
    entry
        .read_to_string(&mut text)
        .map_err(|error| Error::Parse {
            format: "XLSX".to_string(),
            message: format!("cannot read {name}: {error}"),
        })?;
    Ok(Some(text))
}

fn parse_xml(xml: &str) -> Result<roxmltree::Document<'_>> {
    crate::parsers::limits::parse_xml(xml, "XLSX")
}

/// Sheet names with the relationship id of their worksheet.
fn read_sheets(xml: &str) -> Result<Vec<(String, String)>> {
    let document = parse_xml(xml)?;
    let mut sheets: Vec<(String, String)> = Vec::new();
    for node in document
        .descendants()
        .filter(|node| node.tag_name().name() == "sheet")
    {
        let Some(name) = node.attribute("name") else {
            continue;
        };
        let id = node
            .attributes()
            .find(|attribute| attribute.name() == "id")
            .map(|attribute| attribute.value().to_string())
            .unwrap_or_default();
        sheets.push((name.to_string(), id));
    }
    Ok(sheets)
}

/// Relationship id to worksheet path inside the archive.
fn read_rels(xml: &str) -> HashMap<String, String> {
    let mut map: HashMap<String, String> = HashMap::new();
    let Some(document) = tree(xml) else {
        return map;
    };
    for node in document
        .descendants()
        .filter(|node| node.tag_name().name() == "Relationship")
    {
        let (Some(id), Some(target)) = (node.attribute("Id"), node.attribute("Target")) else {
            continue;
        };
        let target = target.trim_start_matches('/');
        let target = if target.starts_with("xl/") {
            target.to_string()
        } else {
            format!("xl/{target}")
        };
        map.insert(id.to_string(), target);
    }
    map
}

fn read_shared_strings(xml: &str) -> Vec<String> {
    let Some(document) = tree(xml) else {
        return Vec::new();
    };
    document
        .descendants()
        .filter(|node| node.tag_name().name() == "si")
        .map(|node| {
            // A string can be split into runs; every <t> belongs to it.
            node.descendants()
                .filter(|child| child.tag_name().name() == "t")
                .filter_map(|child| child.text())
                .collect::<String>()
        })
        .collect()
}

/// Rows of one sheet as text, the first row used as the header.
fn read_sheet(xml: &str, shared: &[String]) -> (Vec<StyledText>, Vec<Vec<StyledText>>) {
    let Some(document) = tree(xml) else {
        return (Vec::new(), Vec::new());
    };
    let mut rows: Vec<Vec<StyledText>> = Vec::new();
    for row in document
        .descendants()
        .filter(|node| node.tag_name().name() == "row")
    {
        if rows.len() > MAX_ROWS {
            break;
        }
        let mut cells: Vec<StyledText> = Vec::new();
        for cell in row.children().filter(|node| node.is_element()) {
            if cell.tag_name().name() != "c" {
                continue;
            }
            let column = cell.attribute("r").map(column_index).unwrap_or(cells.len());
            let value = cell_value(cell, shared);
            while cells.len() < column {
                cells.push(StyledText::new(""));
            }
            if cells.len() == column {
                cells.push(StyledText::new(value));
            } else if let Some(existing) = cells.get_mut(column) {
                *existing = StyledText::new(value);
            }
        }
        if cells.iter().any(|cell| !cell.text.is_empty()) {
            rows.push(cells);
        }
    }

    if rows.is_empty() {
        return (Vec::new(), Vec::new());
    }

    let width = rows.iter().map(Vec::len).max().unwrap_or(0).clamp(1, 200);
    for row in rows.iter_mut() {
        row.resize_with(width, || StyledText::new(""));
    }
    let header = rows.remove(0);
    (header, rows)
}

/// The text of one cell. Numbers and dates stay as the workbook stored them.
fn cell_value(cell: roxmltree::Node<'_, '_>, shared: &[String]) -> String {
    let kind = cell.attribute("t").unwrap_or("");
    let value = cell
        .children()
        .find(|node| node.is_element() && node.tag_name().name() == "v")
        .and_then(|node| node.text())
        .map(str::trim)
        .unwrap_or("");
    match kind {
        "inlineStr" => cell
            .descendants()
            .filter(|node| node.tag_name().name() == "t")
            .filter_map(|node| node.text())
            .collect::<String>(),
        "s" => value
            .parse::<usize>()
            .ok()
            .and_then(|index| shared.get(index).cloned())
            .unwrap_or_default(),
        "b" => match value {
            "1" => "TRUE".to_string(),
            "0" => "FALSE".to_string(),
            other => other.to_string(),
        },
        _ => value.to_string(),
    }
}

/// Column number from a cell reference such as `B7`.
fn column_index(reference: &str) -> usize {
    let mut column = 0usize;
    for character in reference.chars() {
        if character.is_ascii_alphabetic() {
            let value = character.to_ascii_uppercase() as u8 - b'A' + 1;
            column = column.saturating_mul(26).saturating_add(usize::from(value));
        } else {
            break;
        }
    }
    column.saturating_sub(1).min(199)
}

/// Parse XML with no DTD and the shared node limit.
fn tree(text: &str) -> Option<roxmltree::Document<'_>> {
    crate::parsers::limits::parse_xml(text, "XLSX").ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_zip() -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let entries = [
            (
                "xl/workbook.xml",
                include_str!("../../tests/fixtures/xlsx-workbook.xml"),
            ),
            (
                "xl/_rels/workbook.xml.rels",
                include_str!("../../tests/fixtures/xlsx-workbook-rels.xml"),
            ),
            (
                "xl/sharedStrings.xml",
                include_str!("../../tests/fixtures/xlsx-shared-strings.xml"),
            ),
            (
                "xl/worksheets/sheet1.xml",
                include_str!("../../tests/fixtures/xlsx-sheet1.xml"),
            ),
            (
                "xl/worksheets/sheet2.xml",
                include_str!("../../tests/fixtures/xlsx-sheet2.xml"),
            ),
        ];
        for (name, data) in entries {
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            writer.start_file(name, options).expect("start file");
            std::io::Write::write_all(&mut writer, data.as_bytes()).expect("write entry");
        }
        writer.finish().expect("finish zip").into_inner()
    }

    #[test]
    fn every_sheet_is_a_chapter_with_a_header_row() {
        let document = parse(&build_zip(), Some(Path::new("book.xlsx"))).expect("parse xlsx");
        let titles: Vec<String> = document
            .chapters
            .iter()
            .filter_map(|chapter| chapter.title.clone())
            .collect();
        assert_eq!(titles, vec!["Books", "Notes"]);

        let table = match &document.chapters[0].blocks[0] {
            Block::Table { header, rows } => (header, rows),
            other => panic!("unexpected block: {other:?}"),
        };
        assert_eq!(
            table
                .0
                .iter()
                .map(|cell| cell.text.as_str())
                .collect::<Vec<_>>(),
            vec!["Title", "Pages"]
        );
        assert_eq!(table.1.len(), 2);
        assert_eq!(table.1[0][0].text, "Lumcroft");
        assert_eq!(table.1[0][1].text, "320");
        assert_eq!(table.1[1][0].text, "Third");
        assert_eq!(table.1[1][1].text, "12.5");
    }

    #[test]
    fn a_second_sheet_keeps_its_own_table() {
        let document = parse(&build_zip(), None).expect("parse xlsx");
        let table = match &document.chapters[1].blocks[0] {
            Block::Table { header, rows } => (header, rows),
            other => panic!("unexpected block: {other:?}"),
        };
        assert_eq!(table.0[0].text, "Second");
        assert_eq!(table.1[0][0].text, "Lumcroft");
    }

    #[test]
    fn column_letters_map_to_positions() {
        assert_eq!(column_index("A1"), 0);
        assert_eq!(column_index("B7"), 1);
        assert_eq!(column_index("AA2"), 26);
        assert_eq!(column_index("7"), 0);
    }

    #[test]
    fn broken_container_is_an_error() {
        let error = parse(b"not a zip", None).expect_err("broken");
        assert!(matches!(error, Error::Parse { .. }), "unexpected: {error}");
    }

    #[test]
    fn a_workbook_without_sheets_is_an_error() {
        let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        writer.start_file("xl/workbook.xml", options).expect("file");
        std::io::Write::write_all(
            &mut writer,
            br#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"></workbook>"#,
        )
        .expect("write");
        let bytes = writer.finish().expect("finish").into_inner();
        let error = parse(&bytes, None).expect_err("no sheets");
        assert!(matches!(error, Error::Parse { .. }), "unexpected: {error}");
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
        let error = super::parse_xml(&xml).unwrap_err();
        assert!(error.to_string().contains("invalid XML"), "{error}");
    }
}
