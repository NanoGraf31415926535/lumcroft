//! Chapter splitting for formats that have no chapter structure.

use crate::model::{Block, Chapter, StyledText};

/// Default chapter size when a format gives no headings.
pub const DEFAULT_CHAPTER_WORDS: usize = 1500;

/// Split blocks into chapters of about `words_per_chapter` words.
///
/// A chapter always ends between blocks. A single block that is longer than the
/// limit is cut at sentence ends. Styling is dropped on those cut blocks.
pub fn split_blocks(blocks: Vec<Block>, words_per_chapter: usize) -> Vec<Chapter> {
    let limit = words_per_chapter.max(1);
    let mut chapters: Vec<Chapter> = Vec::new();
    let mut current: Vec<Block> = Vec::new();
    let mut words = 0usize;

    for block in blocks {
        for block in expand_long_block(block, limit) {
            let size = block_words(&block);
            if !current.is_empty() && words + size > limit {
                chapters.push(Chapter {
                    title: None,
                    blocks: std::mem::take(&mut current),
                });
                words = 0;
            }
            words += size;
            current.push(block);
        }
    }

    if !current.is_empty() {
        chapters.push(Chapter {
            title: None,
            blocks: current,
        });
    }

    chapters
}

fn block_words(block: &Block) -> usize {
    block.plain_text().split_whitespace().count()
}

fn expand_long_block(block: Block, limit: usize) -> Vec<Block> {
    if block_words(&block) <= limit {
        return vec![block];
    }
    match block {
        Block::Paragraph { content } => split_long_text(&content.text, limit)
            .into_iter()
            .map(|text| Block::Paragraph {
                content: StyledText::new(text),
            })
            .collect(),
        Block::Quote { content } => split_long_text(&content.text, limit)
            .into_iter()
            .map(|text| Block::Quote {
                content: StyledText::new(text),
            })
            .collect(),
        other => vec![other],
    }
}

/// Cut text into pieces of at most `limit` words, preferably at sentence ends.
fn split_long_text(text: &str, limit: usize) -> Vec<String> {
    let mut sentences: Vec<String> = Vec::new();
    let mut sentence = String::new();
    for word in text.split_whitespace() {
        if !sentence.is_empty() {
            sentence.push(' ');
        }
        sentence.push_str(word);
        if word.ends_with('.') || word.ends_with('!') || word.ends_with('?') {
            sentences.push(std::mem::take(&mut sentence));
        }
    }
    if !sentence.is_empty() {
        sentences.push(sentence);
    }

    let mut pieces: Vec<String> = Vec::new();
    let mut piece = String::new();
    let mut count = 0usize;
    for sentence in sentences {
        let size = sentence.split_whitespace().count();
        if count > 0 && count + size > limit {
            pieces.push(std::mem::take(&mut piece));
            count = 0;
        }
        if !piece.is_empty() {
            piece.push(' ');
        }
        piece.push_str(&sentence);
        count += size;
    }
    if !piece.is_empty() {
        pieces.push(piece);
    }
    pieces
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paragraph(words: usize) -> Block {
        let text = vec!["word"; words].join(" ");
        Block::Paragraph {
            content: StyledText::new(text),
        }
    }

    #[test]
    fn splits_between_blocks() {
        let blocks = vec![paragraph(40), paragraph(40), paragraph(40)];
        let chapters = split_blocks(blocks, 100);
        assert_eq!(chapters.len(), 2);
    }

    #[test]
    fn cuts_a_long_paragraph_at_sentence_end() {
        let text = format!("{}. {}.", "a".repeat(5), "b".repeat(5));
        let block = Block::Paragraph {
            content: StyledText::new(text),
        };
        let chapters = split_blocks(vec![block], 1);
        assert!(chapters.len() >= 2);
    }

    #[test]
    fn empty_input_gives_no_chapters() {
        assert!(split_blocks(Vec::new(), 10).is_empty());
    }
}
