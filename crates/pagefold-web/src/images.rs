//! Download the images of the kept content and put the bytes in the model.

use std::collections::HashMap;

use base64::Engine as _;
use pagefold_core::{Block, Document, ImageAsset};
use url::Url;

use crate::fetch::{PageSource, MAX_IMAGE_BYTES};

/// Images above this count are turned into placeholders.
pub const MAX_IMAGES: usize = 40;

/// Fill every image block with bytes, or a note when it does not work.
pub(crate) fn attach<S: PageSource + ?Sized>(document: &mut Document, source: &S) {
    let mut cache: HashMap<String, Option<Vec<u8>>> = HashMap::new();
    let mut count = 0usize;
    let mut cover: Option<ImageAsset> = None;

    for chapter in &mut document.chapters {
        for block in &mut chapter.blocks {
            let Block::Image(asset) = block else {
                continue;
            };
            if count >= MAX_IMAGES {
                asset.note = Some(format!(
                    "only the first {MAX_IMAGES} images of a page are downloaded"
                ));
                continue;
            }
            count += 1;
            fill(asset, source, &mut cache);
            if cover.is_none() && asset.data_base64.is_some() {
                cover = Some(asset.clone());
            }
        }
    }

    if document.metadata.cover.is_none() {
        document.metadata.cover = cover;
    }
}

fn fill<S: PageSource + ?Sized>(
    asset: &mut ImageAsset,
    source: &S,
    cache: &mut HashMap<String, Option<Vec<u8>>>,
) {
    if asset.src.starts_with("data:") {
        fill_data_url(asset);
        return;
    }

    let Ok(url) = Url::parse(&asset.src) else {
        asset.note = Some("the image has no usable address".to_string());
        return;
    };
    if !matches!(url.scheme(), "http" | "https") {
        asset.note = Some("the image has no usable address".to_string());
        return;
    }

    if !cache.contains_key(&asset.src) {
        cache.insert(asset.src.clone(), source.image(&url).ok());
    }
    let bytes = cache.get(&asset.src).and_then(|value| value.clone());

    let source_url = asset.src.clone();
    match bytes {
        Some(bytes) if bytes.len() <= MAX_IMAGE_BYTES => {
            let media_type = sniff_media_type(&bytes).or_else(|| asset.media_type.clone());
            *asset = ImageAsset::from_bytes(&bytes, source_url, asset.alt.clone(), media_type);
        }
        Some(_) => asset.note = Some("the image is larger than 4 MB".to_string()),
        None => asset.note = Some("the image could not be downloaded".to_string()),
    }
}

/// The media type and bytes of an image inside a `data:` URL.
struct EmbeddedImage {
    media_type: Option<String>,
    bytes: Vec<u8>,
}

fn fill_data_url(asset: &mut ImageAsset) {
    // Check the encoded text before it is decoded, so a huge data URL cannot
    // fill the memory on the way to the size check.
    if asset.src.len() > MAX_IMAGE_BYTES / 3 * 4 + 1024 {
        asset.note = Some("the image is larger than 4 MB".to_string());
        return;
    }
    match decode_data_url(&asset.src) {
        Ok(Some(image)) => {
            if image.bytes.len() > MAX_IMAGE_BYTES {
                asset.note = Some("the image is larger than 4 MB".to_string());
                return;
            }
            *asset = ImageAsset::from_bytes(
                &image.bytes,
                "embedded image",
                asset.alt.clone(),
                image.media_type,
            );
        }
        Ok(None) => asset.note = Some("the image data could not be read".to_string()),
        Err(message) => asset.note = Some(message),
    }
}

fn decode_data_url(source: &str) -> std::result::Result<Option<EmbeddedImage>, String> {
    let Some(rest) = source.strip_prefix("data:") else {
        return Ok(None);
    };
    let Some((meta, data)) = rest.split_once(',') else {
        return Ok(None);
    };
    if !meta.contains(";base64") {
        return Ok(None);
    }
    let media_type = meta
        .split(';')
        .next()
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.trim())
        .map_err(|error| format!("the image data is broken: {error}"))?;
    Ok(Some(EmbeddedImage { media_type, bytes }))
}

fn sniff_media_type(bytes: &[u8]) -> Option<String> {
    let media = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"BM") {
        "image/bmp"
    } else {
        return None;
    };
    Some(media.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset(src: String) -> ImageAsset {
        ImageAsset {
            src,
            alt: None,
            media_type: None,
            data_base64: None,
            note: None,
        }
    }

    #[test]
    fn a_huge_data_url_is_refused_before_decoding() {
        let mut image = asset(format!(
            "data:image/png;base64,{}",
            "A".repeat(MAX_IMAGE_BYTES / 3 * 4 + 2048)
        ));
        fill_data_url(&mut image);
        assert!(image.note.unwrap().contains("4 MB"));
        assert!(image.data_base64.is_none());
    }

    #[test]
    fn a_picture_with_too_many_pixels_is_refused() {
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        png.extend_from_slice(&[0, 0, 0, 13]);
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&30000u32.to_be_bytes());
        png.extend_from_slice(&30000u32.to_be_bytes());
        png.extend_from_slice(&[8, 2, 0, 0, 0]);
        let encoded = base64::engine::general_purpose::STANDARD.encode(&png);
        let mut image = asset(format!("data:image/png;base64,{encoded}"));
        fill_data_url(&mut image);
        assert!(image.note.unwrap().contains("pixels"));
        assert!(image.data_base64.is_none());
    }

    #[test]
    fn a_small_data_url_is_embedded() {
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        png.extend_from_slice(&[0, 0, 0, 13]);
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&1u32.to_be_bytes());
        png.extend_from_slice(&1u32.to_be_bytes());
        png.extend_from_slice(&[8, 2, 0, 0, 0]);
        let encoded = base64::engine::general_purpose::STANDARD.encode(&png);
        let mut image = asset(format!("data:image/png;base64,{encoded}"));
        fill_data_url(&mut image);
        assert!(image.data_base64.is_some());
    }
}
