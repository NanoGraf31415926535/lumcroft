//! PDF parser: text per page, one chapter per page.

use crate::error::{Error, Result};
use crate::model::{Chapter, Document, Metadata};
use crate::parsers::text::paragraphs_from_text;

/// Parse a PDF and keep every page as a chapter.
pub fn parse(bytes: &[u8]) -> Result<Document> {
    let pages =
        pdf_extract::extract_text_from_mem_by_pages(bytes).map_err(|error| Error::Parse {
            format: "PDF".to_string(),
            message: error.to_string(),
        })?;

    let mut chapters: Vec<Chapter> = Vec::new();
    for (index, page) in pages.iter().enumerate() {
        let blocks = paragraphs_from_text(page);
        if blocks.is_empty() {
            continue;
        }
        chapters.push(Chapter {
            title: Some(format!("Page {}", index + 1)),
            blocks,
        });
    }

    if chapters.is_empty() {
        return Err(Error::Parse {
            format: "PDF".to_string(),
            message: "no extractable text found".to_string(),
        });
    }

    let mut document = Document::new(Metadata::default());
    document.chapters = chapters;
    Ok(document)
}
