// The book as a list of parts, and where each part starts in the book.
//
// One part is one chapter. A book whose chapters have no names, such as a text
// file or a PDF, is split at the headings inside it, so the contents panel can
// still name each part. A part with no heading at all is named by the pages it
// holds, so the panel is never empty.
//
// Every rule here is a plain function, so a test can check the list, the page
// starts and the percent without a window.

import type { Block, Document } from "./types";

/// The deepest heading that starts a part of a book with no chapter names.
const SECTION_HEADING = 2;

/// One part of a book: a chapter, or the part of a chapter from one heading.
export interface Section {
  /// The chapter of the document that holds the part.
  chapter: number;
  /// The first block of the chapter that the part shows.
  start: number;
  /// The heading that starts the part, when the chapter has no title.
  title: string | null;
}

/// One row of the contents panel.
export interface ContentsRow {
  /// The index of the part in the section list.
  section: number;
  chapter: number;
  /// The name in the panel. Never empty.
  title: string;
  /// How many pages the part has, from the last measure.
  pages: number;
  /// The first page of the part, counted from 0 in the whole book.
  firstPage: number;
}

/// A page of the reader in the whole book.
export interface PagePlace {
  section: number;
  /// The page inside the part, from 0.
  page: number;
}

function headingOf(block: Block | undefined): string | null {
  if (!block || block.type !== "heading" || block.level > SECTION_HEADING) {
    return null;
  }
  const text = block.content.text.trim();
  return text.length > 0 ? text : null;
}

/// The parts of a book, in reading order.
///
/// A chapter that has a name is one part. A book with no chapter name at all
/// is split at its headings, so a long file of text still has a list. A page
/// range names any part that has no name and no heading.
export function bookSections(book: Document): Section[] {
  const chapters = book.chapters;
  if (chapters.length === 0) {
    return [{ chapter: 0, start: 0, title: null }];
  }
  const named = chapters.some((chapter) => (chapter.title ?? "").trim().length > 0);
  const sections: Section[] = [];
  chapters.forEach((chapter, index) => {
    if (named) {
      sections.push({ chapter: index, start: 0, title: null });
      return;
    }
    const starts = [0];
    chapter.blocks.forEach((block, at) => {
      if (at > 0 && headingOf(block)) {
        starts.push(at);
      }
    });
    for (const start of starts) {
      sections.push({ chapter: index, start, title: headingOf(chapter.blocks[start]) });
    }
  });
  return sections;
}

/// The name for a part that has no name and no heading.
export function pageRangeTitle(firstPage: number, pages: number): string {
  if (pages <= 1) {
    return `Page ${firstPage + 1}`;
  }
  return `Pages ${firstPage + 1}-${firstPage + pages}`;
}

/// True when a part holds words, a picture or a table that a page can show.
///
/// An empty wrapper, a space and a rule of its own are not text: a page that
/// holds only those would look blank. The reader says a part with none of this
/// has no text instead of drawing an empty sheet.
export function blocksHaveContent(blocks: Block[]): boolean {
  return blocks.some((block) => {
    switch (block.type) {
      case "heading":
      case "paragraph":
      case "quote":
        return block.content.text.trim().length > 0;
      case "list":
        return block.items.some((item) => item.text.trim().length > 0);
      case "code":
        return block.text.trim().length > 0;
      case "footnote":
        return block.label.trim().length > 0 || block.content.text.trim().length > 0;
      case "table":
        return [...block.header, ...block.rows.flat()].some(
          (cell) => cell.text.trim().length > 0,
        );
      case "image":
        return true;
      case "divider":
        return false;
    }
  });
}

/// How many pages a part has, from a measure that may not have run yet.
function partPages(pages: number[] | undefined, index: number): number {
  const found = pages?.[index];
  return Number.isFinite(found) && (found as number) > 0 ? Math.floor(found as number) : 1;
}

/// The contents rows of a book, with the page that each part starts on.
export function contentsRows(book: Document, sections: Section[], pages: number[]): ContentsRow[] {
  let first = 0;
  return sections.map((section, index) => {
    const count = partPages(pages, index);
    const chapter = book.chapters[section.chapter];
    const named = (chapter?.title ?? "").trim();
    const title = section.title ?? (named || pageRangeTitle(first, count));
    const row: ContentsRow = {
      section: index,
      chapter: section.chapter,
      title,
      pages: count,
      firstPage: first,
    };
    first += count;
    return row;
  });
}

/// The number of pages in the whole book.
export function pagesInBook(pages: number[]): number {
  return pages.reduce((total, _found, index) => total + partPages(pages, index), 0);
}

/// The share of the book that is read when `page` (from 0) is on the screen.
export function percentOfPage(page: number, total: number): number {
  const pages = Math.max(1, Math.floor(total));
  const shown = Math.min(Math.max(page + 1, 1), pages);
  return shown / pages;
}

/// What the next chapter command does.
export type ChapterStep = { kind: "section"; section: number } | { kind: "url" };

/// The next chapter, from the list of parts.
///
/// A web novel can start three chapters on one page, or give a chapter no page
/// of its own. The step is still one row down the list. Only the last row of a
/// web book goes on to the address after the book.
export function nextChapterStep(
  rows: ContentsRow[],
  current: number,
  hasUrl: boolean,
): ChapterStep | null {
  if (rows.length === 0) {
    return hasUrl ? { kind: "url" } : null;
  }
  const here = Math.min(Math.max(Math.floor(current), 0), rows.length - 1);
  if (here + 1 < rows.length) {
    return { kind: "section", section: here + 1 };
  }
  return hasUrl ? { kind: "url" } : null;
}

/// The previous chapter, from the list of parts.
///
/// Like the next step, it moves one row up the list. A numbered chapter or a
/// repeated chapter name changes nothing, because the row is the place in the
/// list and the title is only its name.
export function previousChapterStep(rows: ContentsRow[], current: number): ChapterStep | null {
  if (rows.length === 0) {
    return null;
  }
  const here = Math.min(Math.max(Math.floor(current), 0), rows.length - 1);
  return here > 0 ? { kind: "section", section: here - 1 } : null;
}

/// Where a saved place in a chapter sits among the parts of the book.
///
/// The saved page counts from the first page of the chapter, so a chapter that
/// is split at its headings keeps the place that the reader saved.
export function placeOf(rows: ContentsRow[], chapter: number, page: number): PagePlace {
  const inside = rows.filter((row) => row.chapter === chapter);
  if (inside.length === 0) {
    return { section: 0, page: 0 };
  }
  let offset = Math.max(0, Math.floor(page));
  for (const row of inside) {
    if (offset < row.pages) {
      return { section: row.section, page: offset };
    }
    offset -= row.pages;
  }
  const last = inside[inside.length - 1] as ContentsRow;
  return { section: last.section, page: last.pages - 1 };
}

/// Where a page of a part sits in its chapter, for the saved position.
export function chapterPage(
  rows: ContentsRow[],
  section: number,
  page: number,
): { chapter: number; page: number } {
  const row = rows[section] ?? rows[0];
  if (!row) {
    return { chapter: 0, page: 0 };
  }
  const first = rows.find((candidate) => candidate.chapter === row.chapter) ?? row;
  return { chapter: row.chapter, page: row.firstPage - first.firstPage + Math.max(0, page) };
}
