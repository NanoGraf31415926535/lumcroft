//! Delimited text: CSV and TSV files become one table.
//!
//! The delimiter is found from the text itself, so a CSV with semicolons or a
//! tab separated file with a .txt ending still opens as a table.

use std::path::Path;

use crate::error::{Error, Result};
use crate::model::{Block, Chapter, Document, Metadata, StyledText};

/// Most rows Pagefold reads from one file.
pub(crate) const MAX_ROWS: usize = 20_000;
/// Most columns Pagefold reads from one file.
pub(crate) const MAX_COLUMNS: usize = 200;
/// Lines used to find the delimiter.
const SNIFF_LINES: usize = 20;

const CANDIDATES: [char; 4] = [',', ';', '\t', '|'];

/// Parse a CSV or TSV file: the first row is the header.
pub fn parse(bytes: &[u8], path_hint: Option<&Path>) -> Result<Document> {
    let text = crate::detect::decode_text(bytes).ok_or_else(|| Error::Parse {
        format: "delimited text".to_string(),
        message: "the file is not text in a known encoding".to_string(),
    })?;
    let text = text.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    if text.trim().is_empty() {
        return Err(Error::Parse {
            format: "delimited text".to_string(),
            message: "the file is empty".to_string(),
        });
    }

    let delimiter = sniff_delimiter(&text, path_hint);
    let mut records: Vec<Vec<String>> = Vec::new();
    let mut truncated = false;
    for record in read_records(&text, delimiter) {
        if records.len() > MAX_ROWS {
            truncated = true;
            break;
        }
        records.push(record);
    }

    if records.is_empty() {
        return Err(Error::Parse {
            format: "delimited text".to_string(),
            message: "the file has no rows".to_string(),
        });
    }

    let width = records[0].len().clamp(1, MAX_COLUMNS);
    let header: Vec<StyledText> = records[0]
        .iter()
        .take(width)
        .map(|cell| StyledText::new(cell.trim()))
        .collect();
    let rows: Vec<Vec<StyledText>> = records
        .iter()
        .skip(1)
        .map(|record| {
            (0..width)
                .map(|index| {
                    StyledText::new(record.get(index).map(String::as_str).unwrap_or("").trim())
                })
                .collect()
        })
        .collect();

    let mut blocks = vec![Block::Table { header, rows }];
    if truncated {
        blocks.push(Block::Paragraph {
            content: StyledText::new(format!(
                "Only the first {MAX_ROWS} rows are shown. The rest of the file is not \
                 part of this document."
            )),
        });
    }

    let mut document = Document::new(Metadata::default());
    document.chapters.push(Chapter {
        title: None,
        blocks,
    });
    Ok(document)
}

/// Pick the delimiter that gives the most columns, and the steadiest ones.
fn sniff_delimiter(text: &str, path_hint: Option<&Path>) -> char {
    let preferred = match path_hint
        .and_then(|path| path.extension())
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.to_ascii_lowercase())
        .as_deref()
    {
        Some("tsv") | Some("tab") => '\t',
        _ => ',',
    };

    let lines: Vec<&str> = text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .take(SNIFF_LINES)
        .collect();

    let mut best = (preferred, 0usize);
    for candidate in CANDIDATES {
        let score = candidate_score(&lines, candidate);
        if score > best.1 {
            best = (candidate, score);
        }
    }
    best.0
}

/// Score a delimiter by the columns it gives: many columns, and every line equal.
fn candidate_score(lines: &[&str], delimiter: char) -> usize {
    if lines.is_empty() {
        return 0;
    }
    let counts: Vec<usize> = lines
        .iter()
        .map(|line| count_fields(line, delimiter))
        .collect();
    let widest = counts.iter().copied().max().unwrap_or(0);
    if widest < 2 {
        return 0;
    }
    let steady = counts.iter().filter(|count| **count == widest).count();
    steady.saturating_mul(widest)
}

/// Count fields on one line, ignoring delimiters inside quotes.
fn count_fields(line: &str, delimiter: char) -> usize {
    let mut fields = 1usize;
    let mut in_quotes = false;
    let mut characters = line.chars().peekable();
    while let Some(character) = characters.next() {
        match character {
            '"' if in_quotes && characters.peek() == Some(&'"') => {
                characters.next();
            }
            '"' => in_quotes = !in_quotes,
            _ if character == delimiter && !in_quotes => fields += 1,
            _ => {}
        }
    }
    fields
}

/// Read every record, with doubled quotes and quoted delimiters understood.
fn read_records(text: &str, delimiter: char) -> Vec<Vec<String>> {
    let mut records: Vec<Vec<String>> = Vec::new();
    let mut record: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut characters = text.chars().peekable();

    while let Some(character) = characters.next() {
        match character {
            '"' if in_quotes && characters.peek() == Some(&'"') => {
                characters.next();
                field.push('"');
            }
            '"' => in_quotes = !in_quotes,
            _ if character == delimiter && !in_quotes => {
                if record.len() < MAX_COLUMNS {
                    record.push(std::mem::take(&mut field));
                } else {
                    field.clear();
                }
            }
            '\n' if !in_quotes => {
                if record.len() < MAX_COLUMNS {
                    record.push(std::mem::take(&mut field));
                } else {
                    field.clear();
                }
                push_record(&mut records, &record);
                record.clear();
            }
            '\r' => {}
            _ => field.push(character),
        }
    }

    if !field.is_empty() || !record.is_empty() {
        if record.len() < MAX_COLUMNS {
            record.push(field);
        }
        push_record(&mut records, &record);
    }
    records
}

fn push_record(records: &mut Vec<Vec<String>>, record: &[String]) {
    if record.iter().any(|cell| !cell.trim().is_empty()) {
        records.push(record.to_vec());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Block;

    fn table(document: &Document) -> (&Vec<StyledText>, &Vec<Vec<StyledText>>) {
        match document.chapters[0].blocks.first() {
            Some(Block::Table { header, rows }) => (header, rows),
            other => panic!("unexpected block: {other:?}"),
        }
    }

    #[test]
    fn csv_fixture_becomes_a_table_with_quotes() {
        let bytes = include_bytes!("../../tests/fixtures/sample.csv");
        let document = parse(bytes, Some(Path::new("sample.csv"))).expect("parse csv");
        let (header, rows) = table(&document);
        assert_eq!(
            header
                .iter()
                .map(|cell| cell.text.as_str())
                .collect::<Vec<_>>(),
            vec!["Name", "Role", "Quote"]
        );
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0][2].text, "One, two");
        assert_eq!(rows[1][2].text, "She said \"hello\"");
        assert_eq!(rows[2][2].text, "");
    }

    #[test]
    fn tsv_fixture_keeps_tabs_apart() {
        let bytes = include_bytes!("../../tests/fixtures/sample.tsv");
        let document = parse(bytes, Some(Path::new("sample.tsv"))).expect("parse tsv");
        let (header, rows) = table(&document);
        assert_eq!(header.len(), 3);
        assert_eq!(header[1].text, "Country");
        assert_eq!(rows[1][0].text, "Lisbon");
    }

    #[test]
    fn a_semicolon_file_is_found_without_an_ending() {
        let document = parse(b"a;b;c\n1;2;3\n4;5;6\n", None).expect("parse");
        let (header, rows) = table(&document);
        assert_eq!(header.len(), 3);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1][2].text, "6");
    }

    #[test]
    fn ragged_rows_are_padded_to_the_header() {
        let document = parse(b"a,b,c\n1,2\n", Some(Path::new("x.csv"))).expect("parse");
        let (header, rows) = table(&document);
        assert_eq!(header.len(), 3);
        assert_eq!(rows[0].len(), 3);
        assert_eq!(rows[0][2].text, "");
    }

    #[test]
    fn row_count_is_capped() {
        let mut text = String::from("a,b\n");
        for index in 0..(MAX_ROWS + 5) {
            text.push_str(&format!("{index},x\n"));
        }
        let document = parse(text.as_bytes(), Some(Path::new("big.csv"))).expect("parse");
        let (_, rows) = table(&document);
        assert_eq!(rows.len(), MAX_ROWS);
        assert!(matches!(
            document.chapters[0].blocks.last(),
            Some(Block::Paragraph { .. })
        ));
    }

    #[test]
    fn empty_input_is_an_error() {
        let error = parse(b"   \n", Some(Path::new("empty.csv"))).expect_err("empty");
        assert!(matches!(error, Error::Parse { .. }), "unexpected: {error}");
    }

    #[test]
    fn a_single_column_file_still_opens() {
        let document = parse(b"one\ntwo\nthree\n", Some(Path::new("list.csv"))).expect("parse");
        let (header, rows) = table(&document);
        assert_eq!(header.len(), 1);
        assert_eq!(rows.len(), 2);
    }
}
