//! MOBI and AZW3 (Kindle) parser.
//!
//! A Kindle book is a Palm database: a record list, then record 0 with a
//! PalmDOC header and a MOBI header, then the text records, then pictures and
//! index records. Text is stored uncompressed, as PalmDOC LZ77, or as the
//! HUFF/CDIC Huffman code. The text is XHTML, so the HTML parser turns it into
//! chapters; pictures referenced by `recindex` are put back in place.

use std::path::Path;

use crate::detect::decode_text;
use crate::error::{Error, Result};
use crate::model::{Block, Chapter, Document, ImageAsset};
use crate::parsers::html;

const MOBI_MAGIC: &[u8; 4] = b"MOBI";
const HUFF_MAGIC_HEAD: &[u8] = b"HUFF\x00\x00\x00\x18";
const CDIC_MAGIC: &[u8; 4] = b"CDIC";

const COMPRESSION_NONE: u16 = 1;
const COMPRESSION_PALMDOC: u16 = 2;
const COMPRESSION_HUFFCDIC: u16 = 17480;

/// Stop decompression when the text grows past this, so a bad header cannot
/// fill memory.
pub(crate) const MAX_TEXT_BYTES: usize = 64 * 1024 * 1024;

/// Deepest nesting of a phrase inside a phrase in HUFF/CDIC.
const MAX_HUFF_DEPTH: u32 = 32;

/// EXTH record numbers that Pagefold reads.
const EXTH_AUTHOR: u32 = 100;
const EXTH_KF8_BOUNDARY: u32 = 121;
const EXTH_COVER_OFFSET: u32 = 201;
const EXTH_TITLE: u32 = 503;

/// Parse a MOBI or AZW3 file.
pub fn parse(bytes: &[u8], path_hint: Option<&Path>) -> Result<Document> {
    let records = pdb_records(bytes)?;
    let header = Header::read(&records)?;

    if header.encryption != 0 {
        return Err(Error::UnsupportedFormat {
            format: "Kindle book".to_string(),
            message: "the book has DRM protection, so Pagefold cannot read it. \
                      Remove the DRM with the shop you bought it from, or open \
                      the book in another reader."
                .to_string(),
        });
    }

    let text = header.text(&records)?;
    let (rewritten, references) = rewrite_recindex(&text);

    let mut document = match html::parse(rewritten.as_bytes(), path_hint) {
        Ok(document) => document,
        Err(_) => {
            // Broken markup must never lose the book: show the raw text.
            let mut fallback = super::code_document(rewritten.clone(), None);
            fallback.metadata.title = header.title.clone();
            fallback.metadata.author = header.author.clone();
            return Ok(fallback);
        }
    };

    let images = header.images(&records);
    apply_metadata(&mut document, &header);
    document.metadata.cover = header.cover(&records, &images);
    replace_image_references(&mut document, &references, &images);
    add_unreferenced_pictures(&mut document, &references, &images);
    Ok(document)
}

// ---------------------------------------------------------------------------
// Palm database
// ---------------------------------------------------------------------------

/// Split the file into records with the Palm record list.
fn pdb_records(bytes: &[u8]) -> Result<Vec<&[u8]>> {
    let count = read_u16(bytes, 76)
        .ok_or_else(|| parse_error("the file is too short to hold a Palm database header"))?
        as usize;
    if count == 0 {
        return Err(parse_error("the book has no records"));
    }
    let mut offsets: Vec<usize> = Vec::with_capacity(count);
    for index in 0..count {
        let at = 78 + index * 8;
        let offset = read_u32(bytes, at)
            .ok_or_else(|| parse_error("the record list is cut short"))?
            as usize;
        offsets.push(offset);
    }

    let mut records: Vec<&[u8]> = Vec::with_capacity(count);
    for (index, start) in offsets.iter().copied().enumerate() {
        let end = match offsets.get(index + 1) {
            Some(next) => *next,
            None => bytes.len(),
        };
        if end < start || end > bytes.len() {
            return Err(parse_error("the record list points outside the file"));
        }
        records.push(&bytes[start..end]);
    }
    Ok(records)
}

// ---------------------------------------------------------------------------
// Record 0 headers
// ---------------------------------------------------------------------------

struct Header {
    /// Record number of the header record. A hybrid book has a second header.
    base: usize,
    compression: u16,
    text_length: usize,
    text_records: usize,
    encryption: u16,
    encoding: u32,
    first_image: Option<usize>,
    huff_start: Option<usize>,
    huff_count: usize,
    trailing_flags: u16,
    title: Option<String>,
    author: Option<String>,
    cover_offset: Option<usize>,
}

impl Header {
    /// Read the first header, then prefer the KF8 header when the book has one.
    fn read(records: &[&[u8]]) -> Result<Self> {
        let first = Self::read_at(records, 0)?;
        if let Some(base) = first.kf8_base(records) {
            if let Ok(kf8) = Self::read_at(records, base) {
                return Ok(kf8);
            }
        }
        Ok(first)
    }

    fn read_at(records: &[&[u8]], base: usize) -> Result<Self> {
        let record = records
            .get(base)
            .ok_or_else(|| parse_error("the book has no header record"))?;

        let compression =
            read_u16(record, 0).ok_or_else(|| parse_error("the PalmDOC header is cut short"))?;
        let text_length = read_u32(record, 4).unwrap_or(0) as usize;
        let text_records = read_u16(record, 8).unwrap_or(0) as usize;
        let encryption = read_u16(record, 12).unwrap_or(0);

        let mut header = Header {
            base,
            compression,
            text_length,
            text_records,
            encryption,
            encoding: 1252,
            first_image: None,
            huff_start: None,
            huff_count: 0,
            trailing_flags: 0,
            title: None,
            author: None,
            cover_offset: None,
        };

        if record.get(16..20) != Some(MOBI_MAGIC) {
            // A plain PalmDOC book: no MOBI header, no EXTH, no pictures.
            if text_records == 0 {
                return Err(parse_error("the book says it has no text records"));
            }
            return Ok(header);
        }

        let header_length = read_u32(record, 20).unwrap_or(0) as usize;
        header.encoding = read_u32(record, 28).unwrap_or(1252);

        let name_offset = read_u32(record, 84).unwrap_or(0) as usize;
        let name_length = read_u32(record, 88).unwrap_or(0) as usize;
        if name_length > 0 {
            if let Some(name) = record.get(name_offset..name_offset.saturating_add(name_length)) {
                header.title = clean_string(&decode_name(name, header.encoding));
            }
        }

        let first_image = read_u32(record, 108).unwrap_or(u32::MAX);
        if first_image != u32::MAX {
            header.first_image = Some(base + first_image as usize);
        }

        let huff_start = read_u32(record, 112).unwrap_or(0);
        let huff_count = read_u32(record, 116).unwrap_or(0) as usize;
        if huff_start != 0 && huff_count > 0 {
            header.huff_start = Some(base + huff_start as usize);
            header.huff_count = huff_count;
        }

        if header_length >= 228 {
            header.trailing_flags = read_u16(record, 242).unwrap_or(0);
        }

        let exth_flags = read_u32(record, 128).unwrap_or(0);
        if exth_flags & 0x40 != 0 {
            let exth_at = 16 + header_length;
            for (kind, value) in read_exth(record, exth_at) {
                match kind {
                    EXTH_AUTHOR => {
                        header.author = clean_string(&decode_name(value, header.encoding));
                    }
                    EXTH_TITLE => {
                        header.title = clean_string(&decode_name(value, header.encoding));
                    }
                    EXTH_COVER_OFFSET => {
                        if let Ok(offset) = std::str::from_utf8(value) {
                            header.cover_offset = offset.trim().parse::<usize>().ok();
                        }
                    }
                    _ => {}
                }
            }
        }

        if text_records == 0 {
            return Err(parse_error("the book says it has no text records"));
        }
        Ok(header)
    }

    /// A hybrid book holds a second, KF8 header. EXTH 121 is its record number.
    fn kf8_base(&self, records: &[&[u8]]) -> Option<usize> {
        let record = records.get(self.base)?;
        if record.get(16..20) != Some(MOBI_MAGIC) {
            return None;
        }
        let header_length = read_u32(record, 20)? as usize;
        let (_, value) = read_exth(record, 16 + header_length)
            .into_iter()
            .find(|(kind, _)| *kind == EXTH_KF8_BOUNDARY)?;
        let base = std::str::from_utf8(value)
            .ok()?
            .trim()
            .parse::<usize>()
            .ok()?;
        if base == 0 || base >= records.len() {
            return None;
        }
        Some(base)
    }

    /// All text records, decompressed and joined.
    fn text(&self, records: &[&[u8]]) -> Result<String> {
        let start = self.base + 1;
        let end = start.saturating_add(self.text_records);
        if end > records.len() {
            return Err(parse_error("the book ends before its last text record"));
        }

        let mut decompressed = Vec::with_capacity(self.text_length.min(MAX_TEXT_BYTES));
        if self.compression == COMPRESSION_HUFFCDIC {
            let (table, phrases) = self.huff_table(records)?;
            for record in &records[start..end] {
                let text = decompress_huff(record, &table, &phrases)?;
                decompressed.extend_from_slice(&text);
                guard_text_size(decompressed.len())?;
            }
        } else {
            for record in &records[start..end] {
                let mut data: &[u8] = record;
                if let Some(trimmed) = self.trim_trailing(record) {
                    data = trimmed;
                }
                match self.compression {
                    COMPRESSION_NONE => decompressed.extend_from_slice(data),
                    COMPRESSION_PALMDOC => {
                        let text = decompress_palmdoc(data)?;
                        decompressed.extend_from_slice(&text);
                    }
                    other => {
                        return Err(Error::UnsupportedFormat {
                            format: "Kindle book".to_string(),
                            message: format!(
                                "the text uses compression {other}, which Pagefold does not know"
                            ),
                        });
                    }
                }
                guard_text_size(decompressed.len())?;
            }
        }

        if self.text_length > 0 && self.text_length <= decompressed.len() {
            decompressed.truncate(self.text_length);
        }

        let text = if self.encoding == 65001 {
            String::from_utf8_lossy(&decompressed).into_owned()
        } else {
            let (text, _, _) = encoding_rs::WINDOWS_1252.decode(&decompressed);
            text.into_owned()
        };
        Ok(text)
    }

    /// Build the HUFF/CDIC tables from the compression records.
    fn huff_table(&self, records: &[&[u8]]) -> Result<(HuffTable, Vec<Phrase>)> {
        let start = self
            .huff_start
            .ok_or_else(|| parse_error("the book says HUFF/CDIC but gives no HUFF record"))?;
        let end = start.saturating_add(self.huff_count.max(1));
        if end > records.len() {
            return Err(parse_error("the HUFF records are missing"));
        }
        let table = HuffTable::load(records[start])?;
        let mut phrases: Vec<Phrase> = Vec::new();
        let mut total: Option<usize> = None;
        for record in &records[start + 1..end] {
            let loaded = load_cdic(record, total, &mut phrases)?;
            if total.is_none() {
                total = Some(loaded);
            }
        }
        if phrases.is_empty() {
            return Err(parse_error("the book has no CDIC dictionary"));
        }
        Ok((table, phrases))
    }

    /// Pictures, in record order, indexed from the first image record.
    fn images(&self, records: &[&[u8]]) -> Vec<ImageAsset> {
        let Some(first) = self.first_image else {
            return Vec::new();
        };
        let mut images: Vec<ImageAsset> = Vec::new();
        for (offset, record) in records.iter().enumerate().skip(first) {
            if !is_picture(record) {
                // Pictures are sequential, so the first other record ends them.
                break;
            }
            let media_type = crate::detect::image_media_type(Some(record), None);
            images.push(super::image_asset(
                record,
                format!("mobi-image-{}", offset - first),
                None,
                media_type,
            ));
        }
        images
    }

    fn cover(&self, records: &[&[u8]], images: &[ImageAsset]) -> Option<ImageAsset> {
        if let (Some(offset), Some(first)) = (self.cover_offset, self.first_image) {
            let record = records.get(first + offset).copied();
            if let Some(record) = record {
                if is_picture(record) {
                    return Some(super::image_asset(
                        record,
                        "kindle-cover",
                        None,
                        crate::detect::image_media_type(Some(record), None),
                    ));
                }
            }
        }
        images.first().cloned()
    }

    /// Remove the trailing entries that some books add to every text record.
    ///
    /// Only the common case is handled: one count at the end of the record.
    /// Anything else is left in place, so no text is ever lost.
    fn trim_trailing<'a>(&self, record: &'a [u8]) -> Option<&'a [u8]> {
        if self.trailing_flags != 1 {
            return None;
        }
        let mut size = 0usize;
        for index in 1..=4usize {
            let byte = *record.get(record.len().checked_sub(index)?)?;
            size |= usize::from(byte & 0x7f) << (7 * (index - 1));
            if byte & 0x80 == 0 {
                break;
            }
        }
        if size == 0 || size >= record.len() {
            return None;
        }
        record.get(..record.len() - size)
    }
}

// ---------------------------------------------------------------------------
// EXTH
// ---------------------------------------------------------------------------

fn read_exth(record: &[u8], at: usize) -> Vec<(u32, &[u8])> {
    let mut entries: Vec<(u32, &[u8])> = Vec::new();
    if record.get(at..at + 4) != Some(b"EXTH") {
        return entries;
    }
    let length = read_u32(record, at + 4).unwrap_or(0) as usize;
    let count = read_u32(record, at + 8).unwrap_or(0) as usize;
    let end = at.saturating_add(length).min(record.len());
    let mut cursor = at + 12;
    for _ in 0..count {
        let Some(kind) = read_u32(record, cursor) else {
            break;
        };
        let Some(size) = read_u32(record, cursor + 4) else {
            break;
        };
        let size = size as usize;
        if size < 8 {
            break;
        }
        let value_start = cursor + 8;
        let value_end = cursor.saturating_add(size).min(end);
        if value_start > value_end {
            break;
        }
        entries.push((kind, &record[value_start..value_end]));
        cursor = cursor.saturating_add(size);
        if cursor >= end {
            break;
        }
    }
    entries
}

// ---------------------------------------------------------------------------
// PalmDOC and HUFF/CDIC decompression
// ---------------------------------------------------------------------------

/// PalmDOC LZ77: a byte 1 to 8 copies that many literal bytes, 0x80 to 0xBF is
/// a length and distance pair, 0xC0 and up is a space and one character.
fn decompress_palmdoc(input: &[u8]) -> Result<Vec<u8>> {
    let mut out: Vec<u8> = Vec::with_capacity(input.len().saturating_mul(2));
    let mut cursor = 0usize;
    while let Some(byte) = input.get(cursor).copied() {
        cursor += 1;
        match byte {
            0x00 => out.push(0),
            0x01..=0x08 => {
                let count = usize::from(byte);
                let end = cursor
                    .checked_add(count)
                    .ok_or_else(|| parse_error("a PalmDOC literal runs past the record"))?;
                let literals = input
                    .get(cursor..end)
                    .ok_or_else(|| parse_error("a PalmDOC literal runs past the record"))?;
                out.extend_from_slice(literals);
                cursor = end;
            }
            0x09..=0x7f => out.push(byte),
            0x80..=0xbf => {
                let next = *input
                    .get(cursor)
                    .ok_or_else(|| parse_error("a PalmDOC pair is cut short"))?;
                cursor += 1;
                let pair = (u16::from(byte) << 8) | u16::from(next);
                let distance = usize::from((pair >> 3) & 0x7ff);
                let length = usize::from(next & 0x07) + 3;
                if distance == 0 || distance > out.len() {
                    return Err(parse_error(
                        "a PalmDOC pair points before the start of the text",
                    ));
                }
                for _ in 0..length {
                    let index = out.len() - distance;
                    let copied = out[index];
                    out.push(copied);
                }
            }
            _ => {
                out.push(b' ');
                out.push(byte ^ 0x80);
            }
        }
        guard_text_size(out.len())?;
    }
    Ok(out)
}

/// One phrase in a CDIC dictionary.
struct Phrase {
    bytes: Vec<u8>,
    /// True when the phrase is stored as it is, false when it is a code stream.
    literal: bool,
}

/// The two decode tables of the HUFF record.
struct HuffTable {
    /// Indexed by the top eight bits of the code.
    fast: Vec<(u8, bool, u32)>,
    mincode: [u32; 33],
    maxcode: [u32; 33],
}

impl HuffTable {
    fn load(record: &[u8]) -> Result<Self> {
        if !record.starts_with(HUFF_MAGIC_HEAD) {
            return Err(parse_error("the HUFF record has a bad header"));
        }
        let off1 = read_u32(record, 8).unwrap_or(0) as usize;
        let off2 = read_u32(record, 12).unwrap_or(0) as usize;

        let mut fast: Vec<(u8, bool, u32)> = Vec::with_capacity(256);
        for index in 0..256usize {
            let value = read_u32(record, off1 + index * 4)
                .ok_or_else(|| parse_error("the HUFF code table is cut short"))?;
            let length = (value & 0x1f) as u8;
            if length == 0 {
                return Err(parse_error("the HUFF code table has an empty code"));
            }
            let terminal = value & 0x80 != 0;
            let base = value >> 8;
            let maxcode = ((base + 1) << (32 - u32::from(length))).wrapping_sub(1);
            fast.push((length, terminal, maxcode));
        }

        let mut mincode = [0u32; 33];
        let mut maxcode = [0u32; 33];
        for length in 1..=32usize {
            let at = off2 + (length - 1) * 8;
            let low = read_u32(record, at)
                .ok_or_else(|| parse_error("the HUFF length table is cut short"))?;
            let high = read_u32(record, at + 4)
                .ok_or_else(|| parse_error("the HUFF length table is cut short"))?;
            let shift = 32 - length as u32;
            mincode[length] = low << shift;
            maxcode[length] = ((high + 1) << shift).wrapping_sub(1);
        }

        Ok(HuffTable {
            fast,
            mincode,
            maxcode,
        })
    }
}

/// Read one CDIC record into the phrase list. Returns the total count the
/// record announces, so the caller can size the last record.
fn load_cdic(record: &[u8], announced: Option<usize>, phrases: &mut Vec<Phrase>) -> Result<usize> {
    if record.get(0..4) != Some(CDIC_MAGIC) {
        return Err(parse_error("a CDIC record has a bad header"));
    }
    let header_length = read_u32(record, 4).unwrap_or(16) as usize;
    let header_length = header_length.max(16);
    let total = read_u32(record, 8).unwrap_or(0) as usize;
    let code_bits = read_u32(record, 12).unwrap_or(0).min(16);
    let body = record
        .get(header_length..)
        .ok_or_else(|| parse_error("a CDIC record is cut short"))?;

    let total = announced.unwrap_or(total);
    let per_record = 1usize << code_bits;
    let remaining = total.saturating_sub(phrases.len());
    let count = per_record.min(remaining);

    for index in 0..count {
        let offset = read_u16(body, index * 2)
            .ok_or_else(|| parse_error("a CDIC offset table is cut short"))?
            as usize;
        let packed =
            read_u16(body, offset).ok_or_else(|| parse_error("a CDIC phrase is cut short"))?;
        let literal = packed & 0x8000 != 0;
        let length = usize::from(packed & 0x7fff);
        let start = offset
            .checked_add(2)
            .ok_or_else(|| parse_error("a CDIC phrase offset is wrong"))?;
        let end = start
            .checked_add(length)
            .ok_or_else(|| parse_error("a CDIC phrase length is wrong"))?;
        let bytes = body
            .get(start..end)
            .ok_or_else(|| parse_error("a CDIC phrase is cut short"))?
            .to_vec();
        phrases.push(Phrase { bytes, literal });
    }
    Ok(total)
}

/// Bits are read most significant bit first from a 64-bit window that moves
/// forward four bytes at a time, the same way the format stores codes.
struct BitStream<'a> {
    data: &'a [u8],
    offset: usize,
}

impl<'a> BitStream<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, offset: 0 }
    }

    fn fill64(&mut self) -> u64 {
        let mut value = 0u64;
        for index in 0..8usize {
            value <<= 8;
            if let Some(byte) = self.data.get(self.offset.saturating_add(index)) {
                value |= u64::from(*byte);
            }
        }
        self.offset = self.offset.saturating_add(4);
        value
    }
}

/// Decompress one HUFF/CDIC text record.
fn decompress_huff(record: &[u8], table: &HuffTable, phrases: &[Phrase]) -> Result<Vec<u8>> {
    decompress_stream(record, table, phrases, 0)
}

fn decompress_stream(
    data: &[u8],
    table: &HuffTable,
    phrases: &[Phrase],
    depth: u32,
) -> Result<Vec<u8>> {
    if depth > MAX_HUFF_DEPTH {
        return Err(parse_error("a HUFF phrase is nested too deeply"));
    }
    let mut stream = BitStream::new(data);
    let mut out: Vec<u8> = Vec::new();
    let mut bitcount: i32 = 32;
    let mut bitsleft: i32 = i32::try_from(data.len().saturating_mul(8)).unwrap_or(i32::MAX);
    let mut window = stream.fill64();

    loop {
        if bitcount <= 0 {
            bitcount += 32;
            window = stream.fill64();
        }
        let code = (window >> bitcount) as u32;
        let Some(&(mut length, terminal, mut maxcode)) = table.fast.get((code >> 24) as usize)
        else {
            return Err(parse_error("the HUFF code table is too short"));
        };
        if length == 0 {
            return Err(parse_error("a HUFF code has no length"));
        }
        if !terminal {
            while usize::from(length) < 33 && code < table.mincode[usize::from(length)] {
                length += 1;
            }
            if usize::from(length) > 32 {
                return Err(parse_error("a HUFF code is longer than 32 bits"));
            }
            maxcode = table.maxcode[usize::from(length)];
        }

        bitcount -= i32::from(length);
        bitsleft -= i32::from(length);
        if bitsleft < 0 {
            break;
        }

        let index = usize::try_from(maxcode.wrapping_sub(code) >> (32 - u32::from(length)))
            .map_err(|_| parse_error("a HUFF code points outside the dictionary"))?;
        let phrase = phrases
            .get(index)
            .ok_or_else(|| parse_error("a HUFF code points outside the dictionary"))?;
        if phrase.literal || depth >= MAX_HUFF_DEPTH {
            out.extend_from_slice(&phrase.bytes);
        } else {
            let nested = decompress_stream(&phrase.bytes, table, phrases, depth + 1)?;
            out.extend_from_slice(&nested);
        }
        guard_text_size(out.len())?;
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn guard_text_size(size: usize) -> Result<()> {
    if size > MAX_TEXT_BYTES {
        return Err(parse_error("the text of this book is too large to open"));
    }
    Ok(())
}

fn is_picture(record: &[u8]) -> bool {
    crate::detect::image_media_type(Some(record), None).is_some()
}

fn decode_name(bytes: &[u8], encoding: u32) -> String {
    let trimmed = trim_nul(bytes);
    if encoding == 65001 {
        String::from_utf8_lossy(trimmed).into_owned()
    } else if let Some(text) = decode_text(trimmed) {
        text
    } else {
        let (text, _, _) = encoding_rs::WINDOWS_1252.decode(trimmed);
        text.into_owned()
    }
}

fn trim_nul(bytes: &[u8]) -> &[u8] {
    let end = bytes
        .iter()
        .position(|byte| *byte == 0)
        .unwrap_or(bytes.len());
    &bytes[..end]
}

fn clean_string(value: &str) -> Option<String> {
    let trimmed = value.trim().trim_matches('\u{0}').trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn read_u16(bytes: &[u8], at: usize) -> Option<u16> {
    let slice = bytes.get(at..at.checked_add(2)?)?;
    Some(u16::from_be_bytes([slice[0], slice[1]]))
}

fn read_u32(bytes: &[u8], at: usize) -> Option<u32> {
    let slice = bytes.get(at..at.checked_add(4)?)?;
    Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn parse_error(message: &str) -> Error {
    Error::Parse {
        format: "Kindle book".to_string(),
        message: message.to_string(),
    }
}

/// Rewrite `<img recindex="00001">` so the HTML parser can see a source.
fn rewrite_recindex(text: &str) -> (String, Vec<usize>) {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len() + 32);
    let mut references: Vec<usize> = Vec::new();
    let mut cursor = 0usize;
    while cursor < bytes.len() {
        if bytes[cursor..].starts_with(b"recindex") {
            let mut scan = cursor + b"recindex".len();
            while matches!(bytes.get(scan), Some(b' ' | b'=' | b'"' | b'\'')) {
                scan += 1;
            }
            let start = scan;
            while matches!(bytes.get(scan), Some(byte) if byte.is_ascii_digit()) {
                scan += 1;
            }
            if scan > start {
                let number = text
                    .get(start..scan)
                    .and_then(|digits| digits.parse::<usize>().ok());
                if let Some(number) = number {
                    references.push(number);
                    out.push_str(&format!("src=\"mobi-image-{number}\""));
                    cursor = scan;
                    continue;
                }
            }
        }
        if let Some(character) = text[cursor..].chars().next() {
            out.push(character);
            cursor += character.len_utf8();
        } else {
            break;
        }
    }
    (out, references)
}

fn apply_metadata(document: &mut Document, header: &Header) {
    if document.metadata.title.is_none() {
        document.metadata.title = header.title.clone();
    }
    if document.metadata.author.is_none() {
        document.metadata.author = header.author.clone();
    }
}

fn replace_image_references(document: &mut Document, references: &[usize], images: &[ImageAsset]) {
    if references.is_empty() {
        return;
    }
    for chapter in &mut document.chapters {
        for block in &mut chapter.blocks {
            let Block::Image(asset) = block else {
                continue;
            };
            let Some(number) = asset.src.strip_prefix("mobi-image-") else {
                continue;
            };
            let Ok(number) = number.parse::<usize>() else {
                continue;
            };
            // Kindle counts pictures from one, Pagefold from zero.
            let index = number.saturating_sub(1);
            match images.get(index) {
                Some(image) => {
                    let mut replaced = image.clone();
                    replaced.src = asset.src.clone();
                    replaced.alt = asset.alt.clone().or(replaced.alt);
                    *asset = replaced;
                }
                None => {
                    asset.note = Some("this picture is missing from the file".to_string());
                }
            }
        }
    }
}

fn add_unreferenced_pictures(document: &mut Document, references: &[usize], images: &[ImageAsset]) {
    if references.is_empty() && !images.is_empty() {
        document.chapters.push(Chapter {
            title: Some("Pictures".to_string()),
            blocks: images.iter().cloned().map(Block::Image).collect(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u16b(value: u16) -> [u8; 2] {
        value.to_be_bytes()
    }

    fn u32b(value: u32) -> [u8; 4] {
        value.to_be_bytes()
    }

    fn exth_block(records: &[(u32, &[u8])]) -> Vec<u8> {
        let mut body: Vec<u8> = Vec::new();
        for (kind, data) in records {
            body.extend(u32b(*kind));
            body.extend(u32b((8 + data.len()) as u32));
            body.extend(*data);
        }
        let length = 12 + body.len();
        let padding = (4 - length % 4) % 4;
        let mut block = Vec::new();
        block.extend(b"EXTH");
        block.extend(u32b((length + padding) as u32));
        block.extend(u32b(records.len() as u32));
        block.extend(body);
        block.extend(std::iter::repeat_n(0u8, padding));
        block
    }

    struct BookOptions<'a> {
        title: &'a str,
        author: Option<&'a str>,
        compression: u16,
        text_length: usize,
        trailing: u16,
        encryption: u16,
        huff: Vec<Vec<u8>>,
    }

    impl Default for BookOptions<'_> {
        fn default() -> Self {
            Self {
                title: "Kindle Sample",
                author: None,
                compression: COMPRESSION_NONE,
                text_length: 0,
                trailing: 0,
                encryption: 0,
                huff: Vec::new(),
            }
        }
    }

    /// Build a small but valid Palm database with a MOBI header.
    fn build_book(texts: &[Vec<u8>], options: BookOptions<'_>) -> Vec<u8> {
        let text_count = texts.len();
        let huff_start = if options.huff.is_empty() {
            0u32
        } else {
            (1 + text_count) as u32
        };
        let huff_count = options.huff.len();

        let mut exth_records: Vec<(u32, &[u8])> = vec![(EXTH_TITLE, options.title.as_bytes())];
        if let Some(author) = options.author {
            exth_records.push((EXTH_AUTHOR, author.as_bytes()));
        }
        let exth = exth_block(&exth_records);

        let mut header: Vec<u8> = Vec::new();
        header.extend(u16b(options.compression));
        header.extend(u16b(0));
        header.extend(u32b(options.text_length as u32));
        header.extend(u16b(text_count as u16));
        header.extend(u16b(4096));
        header.extend(u16b(options.encryption));
        header.extend(u16b(0));
        header.extend(b"MOBI");
        header.extend(u32b(232));
        header.extend(u32b(2));
        header.extend(u32b(65001));
        header.extend(u32b(0x1234));
        header.extend(u32b(6));
        for _ in 0..10 {
            header.extend(u32b(0xffff_ffff));
        }
        header.extend(u32b((1 + text_count) as u32));
        header.extend(u32b(0));
        header.extend(u32b(options.title.len() as u32));
        header.extend(u32b(0x409));
        header.extend(u32b(0));
        header.extend(u32b(0));
        header.extend(u32b(6));
        header.extend(u32b(u32::MAX));
        header.extend(u32b(huff_start));
        header.extend(u32b(huff_count as u32));
        header.extend(u32b(0));
        header.extend(u32b(0));
        header.extend(u32b(0x40));
        while header.len() < 242 {
            header.push(0);
        }
        header.extend(u16b(options.trailing));
        header.extend(u32b(0));

        let name_offset = (header.len() + exth.len()) as u32;
        header[84..88].copy_from_slice(&u32b(name_offset));
        header.extend(exth);
        header.extend(options.title.as_bytes());

        let mut records: Vec<Vec<u8>> = Vec::new();
        records.push(header);
        records.extend(texts.iter().cloned());
        records.extend(options.huff);

        let data_start = 78 + records.len() * 8 + 2;
        let mut offsets: Vec<u32> = Vec::new();
        let mut position = data_start;
        for record in &records {
            offsets.push(position as u32);
            position += record.len();
        }

        let mut file = vec![0u8; data_start];
        file[60..64].copy_from_slice(b"BOOK");
        file[64..68].copy_from_slice(b"MOBI");
        file[76..78].copy_from_slice(&u16b(records.len() as u16));
        for (index, offset) in offsets.iter().enumerate() {
            let at = 78 + index * 8;
            file[at..at + 4].copy_from_slice(&u32b(*offset));
        }
        for record in records {
            file.extend(record);
        }
        file
    }

    /// A HUFF record whose fast table gives one symbol per whole byte.
    fn huff_record() -> Vec<u8> {
        let mut record = Vec::new();
        record.extend(HUFF_MAGIC_HEAD);
        record.extend(u32b(16));
        record.extend(u32b(16 + 256 * 4));
        for _ in 0..256 {
            record.extend(u32b((2 << 8) | 0x80 | 8));
        }
        for _ in 0..64 {
            record.extend(u32b(0));
        }
        record
    }

    fn cdic_record(phrases: &[&str]) -> Vec<u8> {
        let count = phrases.len();
        let mut body: Vec<u8> = Vec::new();
        let mut position = count * 2;
        for phrase in phrases {
            body.extend(u16b(position as u16));
            position += 2 + phrase.len();
        }
        for phrase in phrases {
            body.extend(u16b(0x8000 | phrase.len() as u16));
            body.extend(phrase.as_bytes());
        }
        let mut record = Vec::new();
        record.extend(b"CDIC");
        record.extend(u32b(16));
        record.extend(u32b(count as u32));
        record.extend(u32b(2));
        record.extend(body);
        record
    }

    fn chapter_titles(document: &Document) -> Vec<String> {
        document
            .chapters
            .iter()
            .filter_map(|chapter| chapter.title.clone())
            .collect()
    }

    #[test]
    fn reads_an_uncompressed_book() {
        let html = include_str!("../../tests/fixtures/sample-mobi-text.html");
        let bytes = build_book(
            &[html.as_bytes().to_vec()],
            BookOptions {
                author: Some("Ada Example"),
                text_length: html.len(),
                ..BookOptions::default()
            },
        );
        let document = parse(&bytes, None).unwrap();
        assert_eq!(document.metadata.title.as_deref(), Some("Kindle Sample"));
        assert_eq!(document.metadata.author.as_deref(), Some("Ada Example"));
        assert_eq!(
            chapter_titles(&document),
            vec!["Chapter one", "Chapter two"]
        );
        assert!(document.plain_text().contains("The second chapter"));
    }

    #[test]
    fn palmdoc_pairs_copy_back() {
        let mut text = b"<p>ABC".to_vec();
        text.extend([0x80, 0x18]);
        text.extend(b"</p>");
        let bytes = build_book(
            &[text],
            BookOptions {
                compression: COMPRESSION_PALMDOC,
                text_length: 12,
                ..BookOptions::default()
            },
        );
        let document = parse(&bytes, None).unwrap();
        assert_eq!(document.plain_text(), "ABCABC");
    }

    #[test]
    fn huff_codes_pick_phrases() {
        let table = HuffTable {
            fast: vec![(8u8, true, ((2u32 + 1) << 24) - 1); 256],
            mincode: [0; 33],
            maxcode: [0; 33],
        };
        let phrases = vec![
            Phrase {
                bytes: b"A".to_vec(),
                literal: true,
            },
            Phrase {
                bytes: b"B".to_vec(),
                literal: true,
            },
            Phrase {
                bytes: b"C".to_vec(),
                literal: true,
            },
        ];
        let out = decompress_huff(&[2, 1, 0], &table, &phrases).unwrap();
        assert_eq!(out, b"ABC");
    }

    #[test]
    fn huff_cdic_book_opens() {
        let phrases = ["<p>Hello</p>", " ", "<h1>Hi</h1>"];
        let bytes = build_book(
            &[vec![0u8, 2u8]],
            BookOptions {
                compression: COMPRESSION_HUFFCDIC,
                huff: vec![huff_record(), cdic_record(&phrases)],
                ..BookOptions::default()
            },
        );
        let document = parse(&bytes, None).unwrap();
        assert_eq!(chapter_titles(&document), vec!["Hi"]);
        assert!(document.plain_text().contains("Hello"));
    }

    #[test]
    fn trailing_count_is_removed() {
        let text = b"<p>Trim me</p>".to_vec();
        let mut record = text.clone();
        record.extend([0x02u8, 0x00u8]);
        let bytes = build_book(
            &[record],
            BookOptions {
                text_length: text.len(),
                trailing: 1,
                ..BookOptions::default()
            },
        );
        let document = parse(&bytes, None).unwrap();
        assert_eq!(document.plain_text(), "Trim me");
    }

    #[test]
    fn a_drm_book_is_refused_with_advice() {
        let bytes = build_book(
            &[b"<p>Hi</p>".to_vec()],
            BookOptions {
                encryption: 2,
                ..BookOptions::default()
            },
        );
        let error = parse(&bytes, None).unwrap_err();
        assert!(
            matches!(error, Error::UnsupportedFormat { ref format, .. } if format == "Kindle book")
        );
        assert!(error.to_string().contains("DRM"));
    }

    #[test]
    fn recindex_is_rewritten() {
        let (text, references) = rewrite_recindex("<img recindex=\"00002\" alt=\"map\">");
        assert_eq!(references, vec![2]);
        assert!(text.contains("src=\"mobi-image-2\""));
        assert!(text.contains("alt=\"map\""));
    }
}
