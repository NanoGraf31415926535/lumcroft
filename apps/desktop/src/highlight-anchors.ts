// Highlights and notes are kept as a text position, never as a pixel offset.
//
// A highlight names a chapter and a character range in that chapter. The text
// of a block is the same text that the page draws, so the range is found again
// after a new font size, a new theme, a page turn or a new window size. Older
// highlights that kept only their words are found by those words.

import type { Section } from "./contents";
import type { Block, Chapter, Document, Highlight, Note } from "./types";

/// The four marker colours that every theme has a shade for.
export const HIGHLIGHT_COLOURS = ["yellow", "green", "blue", "pink"] as const;
export type HighlightColour = (typeof HIGHLIGHT_COLOURS)[number];

/// The CSS variable that draws one colour in the current theme.
export function colourVariable(colour: string): string {
  if (colour === "orange") {
    return "--highlight-5";
  }
  const index = HIGHLIGHT_COLOURS.indexOf(colour as HighlightColour);
  return `--highlight-${index >= 0 ? index + 1 : 1}`;
}

/// The words of one block as the page draws them.
export function blockPlainText(block: Block): string {
  switch (block.type) {
    case "heading":
    case "paragraph":
    case "quote":
      return block.content.text;
    case "list":
      return block.items.map((item) => item.text).join("");
    case "code":
      return block.text;
    case "table":
      return [...block.header, ...block.rows.flat()].map((cell) => cell.text).join("");
    case "footnote":
      return `${block.label}${block.content.text}`;
    case "image":
      return block.alt ?? block.note ?? "";
    case "divider":
      return "";
  }
}

export interface BlockSpan {
  block: number;
  chapterStart: number;
  chapterEnd: number;
  text: string;
}

export interface ChapterLayout {
  text: string;
  spans: BlockSpan[];
}

/// The text of a chapter and where each block sits inside it.
export function chapterLayout(chapter: Chapter): ChapterLayout {
  let text = "";
  const spans: BlockSpan[] = [];
  chapter.blocks.forEach((block, index) => {
    const words = blockPlainText(block);
    if (words.length === 0) {
      return;
    }
    if (spans.length > 0) {
      text += "\n\n";
    }
    const chapterStart = text.length;
    text += words;
    spans.push({
      block: index,
      chapterStart,
      chapterEnd: text.length,
      text: words,
    });
  });
  return { text, spans };
}

/// The whole text of a chapter in reading order.
export function chapterPlainText(chapter: Chapter): string {
  return chapterLayout(chapter).text;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/// The chapter character offset of one place in one block.
export function chapterOffsetOf(
  chapter: Chapter,
  blockIndex: number,
  local: number,
): number | null {
  const layout = chapterLayout(chapter);
  const span = layout.spans.find((item) => item.block === blockIndex);
  if (!span) {
    return null;
  }
  return span.chapterStart + clamp(local, 0, span.text.length);
}

/// The anchor for a selection that starts and ends inside one chapter.
export function anchorFromRange(
  chapterIndex: number,
  chapter: Chapter,
  from: { block: number; local: number },
  to: { block: number; local: number },
): { chapter: number; block: number; start: number; end: number; text: string } | null {
  const layout = chapterLayout(chapter);
  const startOffset = chapterOffsetOf(chapter, from.block, from.local);
  const endOffset = chapterOffsetOf(chapter, to.block, to.local);
  if (startOffset === null || endOffset === null) {
    return null;
  }
  let start = startOffset;
  let end = endOffset;
  if (end < start) {
    [start, end] = [end, start];
  }
  if (end <= start) {
    return null;
  }
  const text = layout.text.slice(start, end);
  return {
    chapter: chapterIndex,
    block: from.block,
    start,
    end,
    text: text.trim(),
  };
}

/// An anchor for a known chapter range, such as one hit of a search.
export function anchorFromChapterRange(
  chapterIndex: number,
  chapter: Chapter,
  start: number,
  end: number,
): { chapter: number; block: number; start: number; end: number; text: string } | null {
  const layout = chapterLayout(chapter);
  const low = clamp(Math.floor(start), 0, layout.text.length);
  const high = clamp(Math.floor(end), 0, layout.text.length);
  if (high <= low) {
    return null;
  }
  const first = layout.spans.find(
    (span) => low >= span.chapterStart && low < span.chapterEnd,
  );
  return {
    chapter: chapterIndex,
    block: first?.block ?? layout.spans[0]?.block ?? 0,
    start: low,
    end: high,
    text: layout.text.slice(low, high).trim(),
  };
}

function foldSpace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function findWords(text: string, words: string): { start: number; end: number } | null {
  const clean = words.trim();
  if (!clean) {
    return null;
  }
  const exact = text.indexOf(clean);
  if (exact >= 0) {
    return { start: exact, end: exact + clean.length };
  }
  const folded = foldSpace(clean);
  const flat = foldSpace(text);
  const at = flat.indexOf(folded);
  if (at < 0) {
    return null;
  }
  // Walk the original text to map the flat offset back to the real range.
  let seen = 0;
  let start = -1;
  let end = -1;
  let inSpace = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? "";
    const space = /\s/.test(character);
    if (space) {
      if (inSpace) {
        continue;
      }
      inSpace = true;
    } else {
      inSpace = false;
    }
    if (seen >= at && start < 0) {
      start = index;
    }
    seen += 1;
    if (seen >= at + folded.length) {
      end = index + 1;
      break;
    }
  }
  if (start < 0 || end <= start) {
    return null;
  }
  return { start, end };
}

export interface HighlightSpan {
  block: number;
  chapterStart: number;
  chapterEnd: number;
  localStart: number;
  localEnd: number;
}

export interface ResolvedHighlight {
  chapter: number;
  block: number;
  start: number;
  end: number;
  text: string;
  spans: HighlightSpan[];
}

/// Find the place of a stored highlight in a book again, by its text position.
///
/// The stored character range wins when the words there are the words that
/// were marked. An old mark with no range, or a range whose words changed,
/// falls back to the marked words in the chapter.
export function resolveHighlight(
  book: Document,
  highlight: Pick<Highlight, "chapter" | "block" | "start" | "end" | "text">,
): ResolvedHighlight | null {
  const chapter = book.chapters[highlight.chapter];
  if (!chapter) {
    return null;
  }
  const layout = chapterLayout(chapter);
  if (layout.text.length === 0) {
    return null;
  }
  const wanted = foldSpace(highlight.text);
  let start = Number.isFinite(highlight.start) ? Math.floor(highlight.start) : 0;
  let end = Number.isFinite(highlight.end) ? Math.floor(highlight.end) : 0;
  start = clamp(start, 0, layout.text.length);
  end = clamp(end, 0, layout.text.length);
  let valid = end > start;
  if (valid && wanted.length > 0) {
    const here = foldSpace(layout.text.slice(start, end));
    valid = here === wanted;
  }
  if (!valid) {
    const found = findWords(layout.text, highlight.text);
    if (found) {
      start = found.start;
      end = found.end;
    } else {
      const span = layout.spans.find((item) => item.block === highlight.block);
      if (span && wanted.length > 0 && span.text.trim().length > 0) {
        start = span.chapterStart;
        end = span.chapterEnd;
      } else {
        return null;
      }
    }
  }
  if (end <= start) {
    return null;
  }
  const spans: HighlightSpan[] = [];
  for (const span of layout.spans) {
    const low = Math.max(start, span.chapterStart);
    const high = Math.min(end, span.chapterEnd);
    if (high > low) {
      spans.push({
        block: span.block,
        chapterStart: span.chapterStart,
        chapterEnd: span.chapterEnd,
        localStart: low - span.chapterStart,
        localEnd: high - span.chapterStart,
      });
    }
  }
  if (spans.length === 0) {
    return null;
  }
  return {
    chapter: highlight.chapter,
    block: spans[0]!.block,
    start,
    end,
    text: layout.text.slice(start, end),
    spans,
  };
}

/// Where a highlight sits in the parts of the reader, for a jump.
export function locateHighlight(
  book: Document,
  sections: Section[],
  highlight: Pick<Highlight, "chapter" | "block" | "start" | "end" | "text">,
): { section: number; range: ResolvedHighlight } | null {
  if (!book.chapters[highlight.chapter]) {
    return null;
  }
  const range = resolveHighlight(book, highlight) ?? {
    chapter: highlight.chapter,
    block: highlight.block,
    start: highlight.start,
    end: highlight.end,
    text: highlight.text,
    spans: [],
  };
  const at = range.spans[0]?.block ?? highlight.block;
  for (let index = 0; index < sections.length; index += 1) {
    const section = sections[index];
    if (!section || section.chapter !== highlight.chapter) {
      continue;
    }
    const next = sections[index + 1];
    const end =
      next && next.chapter === section.chapter ? next.start : Number.POSITIVE_INFINITY;
    if (at >= section.start && at < end) {
      return { section: index, range };
    }
  }
  const first = sections.findIndex((section) => section.chapter === highlight.chapter);
  return first >= 0 ? { section: first, range } : null;
}

/// The notes that belong to one highlight, in order.
export function notesForHighlight(notes: Note[], highlightId: string): Note[] {
  return notes
    .filter((note) => note.highlight === highlightId)
    .sort((first, second) => first.created_at - second.created_at);
}

/// A date for a highlight, as a short readable day.
export function highlightDate(seconds: number, locale?: string): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "";
  }
  try {
    return new Date(seconds * 1000).toLocaleDateString(locale, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return new Date(seconds * 1000).toISOString().slice(0, 10);
  }
}

/// The whole book's highlights as Markdown, for copying into a note.
export function highlightsMarkdown(options: {
  bookTitle: string;
  book: Document;
  highlights: Highlight[];
  notes: Note[];
  chapterTitles?: string[];
  locale?: string;
}): string {
  const sorted = [...options.highlights].sort(
    (first, second) =>
      first.chapter - second.chapter ||
      first.start - second.start ||
      first.created_at - second.created_at,
  );
  const lines: string[] = [`# ${options.bookTitle.trim() || "Highlights"}`, ""];
  if (sorted.length === 0) {
    lines.push("No highlights yet.", "");
    return lines.join("\n");
  }
  for (const highlight of sorted) {
    const chapter = options.book.chapters[highlight.chapter];
    const title =
      (options.chapterTitles?.[highlight.chapter] ?? "").trim() ||
      (chapter?.title ?? "").trim() ||
      `Chapter ${highlight.chapter + 1}`;
    const resolved = resolveHighlight(options.book, highlight);
    const quote = (resolved?.text ?? highlight.text).trim();
    lines.push(`## ${title}`, "");
    for (const line of quote.split(/\r?\n/)) {
      lines.push(`> ${line}`);
    }
    lines.push("");
    for (const note of notesForHighlight(options.notes, highlight.id)) {
      lines.push(`**Note:** ${note.text.trim()}`, "");
    }
    const date = highlightDate(highlight.created_at, options.locale ?? "en-GB");
    if (date) {
      lines.push(`_${date}_`, "");
    }
  }
  return lines.join("\n").trimEnd() + "\n";
}
