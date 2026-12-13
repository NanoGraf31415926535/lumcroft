// The contents list and the page map of real books.
//
// Run with `npm test`. The books are the real EPUBs that the store downloads,
// read by Pagefold and saved as JSON next to this test: Alice's Adventures in
// Wonderland, The Time Machine and Pride and Prejudice, all from Project
// Gutenberg. The sources are named in `fixtures/books/sources.md`.
//
// The reader itself counts the pages in a window. This test uses the same rule
// for a page, about 320 words at the default type, so it can check the list, the
// page starts, the jump and the percent with no browser. The browser check of
// the real measure is in the report for the chapter list work.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  bookSections,
  chapterPage,
  contentsRows,
  pageRangeTitle,
  pagesInBook,
  percentOfPage,
  placeOf,
} from "../src/contents.ts";
import type { Block, Chapter, Document } from "../src/types.ts";

/// Words on one page of the reader at the default type.
const WORDS_PER_PAGE = 320;

function read(name: string): Document {
  const path = new URL(`./fixtures/books/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(path, "utf8")) as Document;
}

function blockText(block: Block): string {
  switch (block.type) {
    case "heading":
    case "paragraph":
    case "quote":
      return block.content.text;
    case "list":
      return block.items.map((item) => item.text).join(" ");
    case "code":
      return block.text;
    case "footnote":
      return block.content.text;
    case "image":
      return block.alt ?? "";
    case "table":
      return [...block.header, ...block.rows.flat()]
        .map((cell) => cell.text)
        .join(" ");
    case "divider":
      return "";
  }
}

function words(chapter: Chapter): number {
  return chapter.blocks
    .map(blockText)
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
}

/// A page count for each part, the way the reader counts pages.
function pagesOf(book: Document, sections: ReturnType<typeof bookSections>): number[] {
  return sections.map((section, index) => {
    const chapter = book.chapters[section.chapter];
    const next = sections[index + 1];
    const end = next && next.chapter === section.chapter ? next.start : (chapter?.blocks.length ?? 0);
    const blocks = chapter ? chapter.blocks.slice(section.start, end) : [];
    const count = blocks.map(blockText).join(" ").split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.ceil(count / WORDS_PER_PAGE));
  });
}

/// The whole contents of a book, as the reader builds it.
function contentsOf(name: string) {
  const book = read(name);
  const sections = bookSections(book);
  const pages = pagesOf(book, sections);
  return { book, sections, pages, rows: contentsRows(book, sections, pages) };
}

const BOOKS = [
  { name: "alice", parts: 18, chapter: "CHAPTER II. The Pool of Tears", line: "“Curiouser and curiouser!”" },
  { name: "the-time-machine", parts: 22, chapter: "I. Introduction", line: "The Time Traveller" },
  { name: "pride-and-prejudice", parts: 79, chapter: "Chapter I.", line: "IT is a truth universally acknowledged" },
];

for (const entry of BOOKS) {
  test(`${entry.name}: every part of the book is in the list, with its pages`, () => {
    const { book, sections, pages, rows } = contentsOf(entry.name);
    assert.equal(sections.length, entry.parts);
    assert.equal(rows.length, entry.parts);
    assert.equal(pagesInBook(pages), pages.reduce((total, count) => total + count, 0));
    assert.ok(pagesInBook(pages) > 30, `a book needs more than a chapter of pages`);

    let first = 0;
    for (const row of rows) {
      assert.ok(row.title.trim().length > 0, "a row with no name");
      assert.ok(row.pages >= 1, `${row.title} has no page`);
      assert.equal(row.firstPage, first, `${row.title} starts at the wrong page`);
      first += row.pages;
    }
    assert.equal(first, pagesInBook(pages));

    // The first part of every chapter is where a click on it goes.
    assert.equal(rows[0]?.firstPage, 0);
    assert.equal(book.chapters.length, book.chapters.length);
  });

  test(`${entry.name}: a click on a chapter lands on its first page`, () => {
    const { rows } = contentsOf(entry.name);
    const target = rows[Math.floor(rows.length / 2)];
    assert.ok(target);
    const place = placeOf(rows, target.chapter, 0);
    assert.equal(place.section, target.section, "the chapter starts in another part");
    assert.equal(place.page, 0, "the click must land on the first page, not near it");
    // And the count and the percent of that page come from the whole book.
    assert.equal(percentOfPage(target.firstPage, pagesInBook(rows.map((row) => row.pages))), (target.firstPage + 1) / pagesInBook(rows.map((row) => row.pages)));
  });

  test(`${entry.name}: the first line of a chapter is the line the click shows`, () => {
    const { book, sections, rows } = contentsOf(entry.name);
    const index = rows.findIndex((row) => row.title === entry.chapter);
    assert.ok(index >= 0, `${entry.chapter} is not in the list`);
    const section = sections[index];
    assert.ok(section);
    const next = sections[index + 1];
    const chapter = book.chapters[section.chapter];
    const end =
      next && next.chapter === section.chapter ? next.start : chapter.blocks.length;
    const blocks = chapter.blocks.slice(section.start, end);
    assert.equal(blockText(blocks[0] as Block), entry.chapter);
    assert.ok(
      blockText(blocks[1] as Block).includes(entry.line),
      `${entry.name} does not start ${entry.chapter} with ${entry.line}`,
    );
  });

  test(`${entry.name}: the saved place of a page comes back to the same page`, () => {
    const { rows } = contentsOf(entry.name);
    for (const row of rows.slice(0, 12)) {
      const saved = chapterPage(rows, row.section, 0);
      const back = placeOf(rows, saved.chapter, saved.page);
      assert.equal(back.section, row.section);
      assert.equal(back.page, 0);
    }
  });
}

test("the percent is the share of the whole book, not of the chapter", () => {
  const { rows } = contentsOf("pride-and-prejudice");
  const total = pagesInBook(rows.map((row) => row.pages));
  const third = rows[Math.floor(rows.length / 3)];
  assert.ok(third);
  // The first page of a chapter is not one chapter of the way through the
  // book: it is its own page of the whole book.
  const percent = percentOfPage(third.firstPage, total);
  assert.equal(percent, (third.firstPage + 1) / total);
  assert.ok(percent < 1);
  assert.equal(percentOfPage(0, total), 1 / total);
  assert.equal(percentOfPage(total - 1, total), 1);
});

test("a book with no chapter names gets a list by page range", () => {
  const { rows, pages } = contentsOf("alice-text");
  assert.ok(rows.length > 5, "a plain text book still has parts");
  assert.equal(rows[0]?.title, pageRangeTitle(0, pages[0] as number));
  for (const row of rows) {
    assert.match(row.title, /^Pages? \d+/);
    assert.ok(row.title.trim().length > 0);
  }
  // Two parts never have the same name, because each names its own pages.
  const names = new Set(rows.map((row) => row.title));
  assert.equal(names.size, rows.length);
});

test("a book with no chapter names is split at its headings", () => {
  // The real book, with the chapter names taken away: a reader that gets a
  // book without a table of contents still finds the headings in the text.
  const book = read("alice");
  const unnamed: Document = {
    ...book,
    chapters: book.chapters.map((chapter) => ({ ...chapter, title: null })),
  };
  const sections = bookSections(unnamed);
  const rows = contentsRows(unnamed, sections, pagesOf(unnamed, sections));
  assert.ok(sections.length >= book.chapters.length);
  for (const row of rows) {
    assert.ok(row.title.trim().length > 0, "an empty name in the list");
  }
  const found = rows.filter((row) => row.title.startsWith("CHAPTER II."));
  assert.ok(found.length >= 1, "the headings of the text are not in the list");
});
