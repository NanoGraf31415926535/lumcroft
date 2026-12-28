//! EPUB parser: the OPF spine gives the chapters.

use std::collections::HashMap;
use std::io::Cursor;
use std::path::Path;

use crate::detect::image_media_type;
use crate::error::{Error, Result};
use crate::model::{Block, Chapter, Document, ImageAsset, Metadata};
use crate::parsers::{html, image_asset, limits};

struct ManifestItem {
    href: String,
    media_type: Option<String>,
    properties: Option<String>,
}

/// Parse an EPUB file.
pub fn parse(bytes: &[u8]) -> Result<Document> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|error| Error::Parse {
        format: "EPUB".to_string(),
        message: format!("cannot open the container: {error}"),
    })?;
    let mut budget = limits::ZipBudget::new();

    let container = budget.read_text(&mut archive, "META-INF/container.xml", "EPUB")?;
    let container_doc = limits::parse_xml(&container, "EPUB")?;
    let opf_path = container_doc
        .descendants()
        .find(|node| node.tag_name().name() == "rootfile")
        .and_then(|node| node.attribute("full-path"))
        .map(str::to_string)
        .ok_or_else(|| Error::Parse {
            format: "EPUB".to_string(),
            message: "container.xml has no rootfile".to_string(),
        })?;

    let opf = budget.read_text(&mut archive, &opf_path, "EPUB")?;
    let opf_doc = limits::parse_xml(&opf, "EPUB")?;
    let opf_dir = directory_of(&opf_path);
    let metadata = read_metadata(&opf_doc);

    let mut manifest: HashMap<String, ManifestItem> = HashMap::new();
    for node in opf_doc
        .descendants()
        .filter(|node| node.tag_name().name() == "item")
    {
        if let (Some(id), Some(href)) = (node.attribute("id"), node.attribute("href")) {
            manifest.insert(
                id.to_string(),
                ManifestItem {
                    href: href.to_string(),
                    media_type: node.attribute("media-type").map(str::to_string),
                    properties: node.attribute("properties").map(str::to_string),
                },
            );
        }
    }

    let spine: Vec<String> = opf_doc
        .descendants()
        .filter(|node| node.tag_name().name() == "itemref")
        .filter_map(|node| node.attribute("idref").map(str::to_string))
        .collect();

    let cover = read_cover(&opf_doc, &manifest, &opf_dir, &mut archive, &mut budget);

    let mut chapters: Vec<Chapter> = Vec::new();
    for idref in spine {
        let Some(item) = manifest.get(&idref) else {
            continue;
        };
        if item
            .media_type
            .as_deref()
            .is_some_and(|media_type| media_type.starts_with("image/"))
        {
            continue;
        }
        let path = resolve_path(&opf_dir, &item.href);
        let Ok(content) = budget.read(&mut archive, &path, "EPUB") else {
            continue;
        };
        let text = String::from_utf8_lossy(&content);
        let document = scraper::Html::parse_document(&text);
        let item_dir = directory_of(&path);
        let title = html::document_title(&document);
        let mut item_chapters = html::chapters_from_html(&document, title.as_deref(), None);
        embed_images(&mut item_chapters, &item_dir, &mut archive, &mut budget);
        chapters.extend(item_chapters);
    }

    if chapters.is_empty() {
        return Err(Error::Parse {
            format: "EPUB".to_string(),
            message: "the book has no readable chapters".to_string(),
        });
    }

    let mut document = Document::new(Metadata { cover, ..metadata });
    document.chapters = chapters;
    Ok(document)
}

fn read_metadata(opf: &roxmltree::Document<'_>) -> Metadata {
    let mut metadata = Metadata::default();
    for node in opf.descendants().filter(|node| node.is_element()) {
        let text = node_text(node);
        match node.tag_name().name() {
            "title" if metadata.title.is_none() => metadata.title = text,
            "creator" if metadata.author.is_none() => metadata.author = text,
            "language" if metadata.language.is_none() => metadata.language = text,
            _ => {}
        }
    }
    metadata
}

fn read_cover(
    opf: &roxmltree::Document<'_>,
    manifest: &HashMap<String, ManifestItem>,
    opf_dir: &str,
    archive: &mut zip::ZipArchive<Cursor<&[u8]>>,
    budget: &mut limits::ZipBudget,
) -> Option<ImageAsset> {
    let mut cover: Option<(String, Option<String>)> = None;
    for item in manifest.values() {
        let is_cover = item.properties.as_deref().is_some_and(|properties| {
            properties
                .split_whitespace()
                .any(|part| part == "cover-image")
        });
        if is_cover {
            cover = Some((item.href.clone(), item.media_type.clone()));
            break;
        }
    }

    if cover.is_none() {
        let cover_id = opf
            .descendants()
            .filter(|node| node.tag_name().name() == "meta")
            .find(|node| node.attribute("name") == Some("cover"))
            .and_then(|node| node.attribute("content"));
        if let Some(cover_id) = cover_id {
            if let Some(item) = manifest.get(cover_id) {
                cover = Some((item.href.clone(), item.media_type.clone()));
            }
        }
    }

    let (href, media_type) = cover?;
    let path = resolve_path(opf_dir, &href);
    let bytes = budget.read(archive, &path, "EPUB").ok()?;
    let media_type = media_type.or_else(|| image_media_type(Some(&bytes), Some(Path::new(&href))));
    Some(image_asset(
        &bytes,
        href,
        Some("cover".to_string()),
        media_type,
    ))
}

fn embed_images(
    chapters: &mut [Chapter],
    base: &str,
    archive: &mut zip::ZipArchive<Cursor<&[u8]>>,
    budget: &mut limits::ZipBudget,
) {
    for chapter in chapters.iter_mut() {
        for block in chapter.blocks.iter_mut() {
            let Block::Image(asset) = block else {
                continue;
            };
            if asset.data_base64.is_some() || is_remote(&asset.src) {
                continue;
            }
            let path = resolve_path(base, &asset.src);
            if let Ok(bytes) = budget.read(archive, &path, "EPUB") {
                let media_type = image_media_type(Some(&bytes), Some(Path::new(&asset.src)));
                let alt = asset.alt.clone();
                let src = asset.src.clone();
                *asset = image_asset(&bytes, src, alt, media_type);
            }
        }
    }
}

fn is_remote(href: &str) -> bool {
    let lower = href.to_ascii_lowercase();
    lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("mailto:")
}

fn node_text(node: roxmltree::Node<'_, '_>) -> Option<String> {
    let text = node
        .children()
        .find(|child| child.is_text())?
        .text()?
        .trim();
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

fn directory_of(path: &str) -> String {
    path.rsplit_once('/')
        .map(|(directory, _)| directory.to_string())
        .unwrap_or_default()
}

/// Decode percent escapes in an href (`Chapter%201.xhtml` -> `Chapter 1.xhtml`).
fn percent_decode(href: &str) -> String {
    let bytes = href.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let high = (bytes[index + 1] as char).to_digit(16);
            let low = (bytes[index + 2] as char).to_digit(16);
            if let (Some(high), Some(low)) = (high, low) {
                out.push((high * 16 + low) as u8);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn resolve_path(base_dir: &str, href: &str) -> String {
    let mut parts: Vec<&str> = if base_dir.is_empty() {
        Vec::new()
    } else {
        base_dir.split('/').collect()
    };
    let decoded = percent_decode(href);
    for part in decoded.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}
