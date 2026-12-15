// In-book search: every hit of a word or phrase, with its chapter and context.
//
// Search reads the same chapter text that highlights use, so a hit has a real
// character range and can be jumped to and marked. Matching ignores case and
// accents. A thick book is searched in short slices, so a page turn never waits
// for the whole book.

import { chapterLayout } from "./highlight-anchors";
import type { Document } from "./types";

/// Fold case and accents, so `Café` matches `cafe`.
export function foldText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export interface SearchHit {
  /// Place of the hit in the whole result list.
  index: number;
  chapter: number;
  chapterTitle: string;
  start: number;
  end: number;
  match: string;
  before: string;
  after: string;
}

function beforeContext(raw: string): string {
  let clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length > 58) {
    clean = clean.slice(-58);
    const space = clean.indexOf(" ");
    if (space >= 0 && space < clean.length - 2) {
      clean = clean.slice(space + 1);
    }
  }
  return clean;
}

function afterContext(raw: string): string {
  let clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length > 64) {
    clean = clean.slice(0, 64);
    const space = clean.lastIndexOf(" ");
    if (space > 12) {
      clean = clean.slice(0, space);
    }
  }
  return clean;
}

function chapterTitleOf(chapter: Document["chapters"][number], index: number): string {
  const name = (chapter.title ?? "").trim();
  return name.length > 0 ? name : `Chapter ${index + 1}`;
}

/// Every hit of `query` in one chapter.
export function searchChapter(
  chapter: Document["chapters"][number],
  chapterIndex: number,
  foldedNeedle: string,
  offset = 0,
): SearchHit[] {
  if (!foldedNeedle) {
    return [];
  }
  const layout = chapterLayout(chapter);
  if (layout.text.length === 0) {
    return [];
  }
  const folded = foldText(layout.text);
  const title = chapterTitleOf(chapter, chapterIndex);
  const hits: SearchHit[] = [];
  let from = 0;
  while (from <= folded.length - foldedNeedle.length) {
    const at = folded.indexOf(foldedNeedle, from);
    if (at < 0) {
      break;
    }
    const start = Math.min(at, layout.text.length);
    const end = Math.min(at + foldedNeedle.length, layout.text.length);
    if (end > start) {
      hits.push({
        index: offset + hits.length,
        chapter: chapterIndex,
        chapterTitle: title,
        start,
        end,
        match: layout.text.slice(start, end),
        before: beforeContext(layout.text.slice(Math.max(0, start - 110), start)),
        after: afterContext(layout.text.slice(end, end + 120)),
      });
    }
    from = at + Math.max(1, foldedNeedle.length);
  }
  return hits;
}

function queryNeedle(query: string): string {
  return foldText(query.replace(/\s+/g, " ").trim());
}

/// Search the whole book. Same as the reader's search, without the pauses.
export function searchBook(book: Document, query: string): SearchHit[] {
  const needle = queryNeedle(query);
  if (!needle) {
    return [];
  }
  const hits: SearchHit[] = [];
  book.chapters.forEach((chapter, index) => {
    const found = searchChapter(chapter, index, needle, hits.length);
    hits.push(...found);
  });
  return hits;
}

export interface ChunkedSearchOptions {
  /// Stop if this answers true, such as when the panel was closed.
  cancelled?: () => boolean;
  /// Wait between slices of work. The default gives the browser a frame.
  yieldFn?: () => Promise<void>;
  /// Longest stretch of work before a pause, in milliseconds.
  sliceMs?: number;
}

/// Search a thick book without holding the page turn for long.
export async function searchBookChunked(
  book: Document,
  query: string,
  options: ChunkedSearchOptions = {},
): Promise<SearchHit[]> {
  const needle = queryNeedle(query);
  if (!needle) {
    return [];
  }
  const cancelled = options.cancelled ?? (() => false);
  const sliceMs = options.sliceMs ?? 8;
  const pause =
    options.yieldFn ??
    (() => new Promise<void>((resolve) => window.setTimeout(resolve, 0)));
  const hits: SearchHit[] = [];
  let sliceStart = Date.now();
  for (let index = 0; index < book.chapters.length; index += 1) {
    if (cancelled()) {
      return [];
    }
    const chapter = book.chapters[index];
    if (chapter) {
      const found = searchChapter(chapter, index, needle, hits.length);
      hits.push(...found);
    }
    if (Date.now() - sliceStart >= sliceMs) {
      await pause();
      sliceStart = Date.now();
      if (cancelled()) {
        return [];
      }
    }
  }
  return hits;
}
