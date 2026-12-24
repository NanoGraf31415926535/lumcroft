//! Image parser: one image becomes a one page document.

use std::path::Path;

use crate::detect::image_media_type;
use crate::error::Result;
use crate::model::{Block, Chapter, Document, Metadata};
use crate::parsers::image_asset;

/// Parse a single image file.
pub fn parse(bytes: &[u8], path: Option<&Path>) -> Result<Document> {
    let src = path
        .map(|path| path.display().to_string())
        .unwrap_or_else(|| "embedded image".to_string());
    let media_type = image_media_type(Some(bytes), path);
    let asset = image_asset(bytes, src, None, media_type);

    let mut metadata = Metadata {
        title: path
            .and_then(Path::file_stem)
            .map(|stem| stem.to_string_lossy().trim().to_string())
            .filter(|stem| !stem.is_empty()),
        cover: Some(asset.clone()),
        ..Metadata::default()
    };
    if metadata.title.is_none() {
        metadata.title = Some("Image".to_string());
    }

    let mut document = Document::new(metadata);
    document.chapters = vec![Chapter {
        title: Some("Page 1".to_string()),
        blocks: vec![Block::Image(asset)],
    }];
    Ok(document)
}
