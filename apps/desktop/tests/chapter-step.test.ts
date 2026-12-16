// The next chapter is the next part of the list, whatever its page.
//
// Run with `npm test`. A web novel has chapters that start on the same page,
// chapters with no words of their own, and chapter names that are numbers. The
// next command must still move one row down the contents list, never to the
// next page that starts a chapter.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  bookSections,
  contentsRows,
  nextChapterStep,
  previousChapterStep,
} from "../src/contents.ts";
import type { ContentsRow } from "../src/contents.ts";
import type { Document } from "../src/types.ts";

function row(
  section: number,
  title: string,
  pages: number,
  firstPage: number,
): ContentsRow {
  return { section, chapter: section, title, pages, firstPage };
}

// Three chapters start on page 4. One chapter has no page of its own.
const serial = [
  row(0, "2080", 4, 0),
  row(1, "2081", 1, 4),
  row(2, "2082", 1, 4),
  row(3, "2083", 1, 4),
  row(4, "2084", 0, 5),
  row(5, "2085", 3, 5),
];

test("the next chapter is one row down, even when three chapters share a page", () => {
  assert.deepEqual(nextChapterStep(serial, 0, false), { kind: "section", section: 1 });
  assert.deepEqual(nextChapterStep(serial, 1, false), { kind: "section", section: 2 });
  assert.deepEqual(nextChapterStep(serial, 2, false), { kind: "section", section: 3 });
});

test("the next chapter is the empty chapter, not the chapter after it", () => {
  assert.deepEqual(nextChapterStep(serial, 3, false), { kind: "section", section: 4 });
});

test("the next chapter of the last row is the way on, or nothing", () => {
  assert.deepEqual(nextChapterStep(serial, 5, true), { kind: "url" });
  assert.equal(nextChapterStep(serial, 5, false), null);
});

test("a chapter name that is a number changes nothing", () => {
  // The names are digits, so the step never reads a number out of them.
  for (let index = 0; index < serial.length - 1; index += 1) {
    assert.deepEqual(nextChapterStep(serial, index, true), {
      kind: "section",
      section: index + 1,
    });
  }
});

test("the made serial book steps through its empty chapters", () => {
  const path = new URL("./fixtures/books/serial-empty.json", import.meta.url);
  const book = JSON.parse(readFileSync(path, "utf8")) as Document;
  const sections = bookSections(book);
  const rows = contentsRows(
    book,
    sections,
    sections.map(() => 1),
  );
  assert.equal(rows.length, 6);
  assert.deepEqual(
    rows.map((row) => row.title),
    ["2079", "2080", "2081", "2082", "2083", "2084"],
  );
  for (let index = 0; index < rows.length - 1; index += 1) {
    assert.deepEqual(nextChapterStep(rows, index, true), {
      kind: "section",
      section: index + 1,
    });
  }
});

test("the empty wrapper export keeps 2081 to 2084 and steps through them", () => {
  // The real Novel Phoenix export: numbered chapter files whose wrappers have
  // no words of their own. The titles come from each XHTML head, so the empty
  // chapters stay in the list and never let 2080 jump to 2084 or 2085.
  const path = new URL("./fixtures/books/empty-wrapper.json", import.meta.url);
  const book = JSON.parse(readFileSync(path, "utf8")) as Document;
  const sections = bookSections(book);
  const rows = contentsRows(
    book,
    sections,
    sections.map(() => 1),
  );
  assert.equal(rows.length, 6);
  assert.deepEqual(
    rows.map((row) => row.title),
    ["2080", "2081", "2082", "2083", "2084", "2085"],
  );
  for (let index = 0; index < rows.length - 1; index += 1) {
    assert.deepEqual(nextChapterStep(rows, index, true), {
      kind: "section",
      section: index + 1,
    });
    assert.deepEqual(previousChapterStep(rows, index + 1), {
      kind: "section",
      section: index,
    });
  }
  assert.equal(previousChapterStep(rows, 0), null);
});

test("a long book of short chapters steps one chapter across 2080", () => {
  const chapters: Document["chapters"] = Array.from({ length: 2086 }, (_, index) => {
    const number = index + 1;
    // Chapters 2081 to 2084 have empty bodies, like the export that skipped
    // them. They still have their names, so every part stays in the list.
    const empty = number >= 2081 && number <= 2084;
    return {
      title: String(number),
      blocks: empty
        ? []
        : [
            {
              type: "paragraph",
              content: { text: `${number} is a short chapter of this long book.`, spans: [] },
            },
          ],
    };
  });
  const book: Document = {
    schema_version: 2,
    metadata: {
      title: "A long book of short chapters",
      author: null,
      language: "en",
      source: null,
      cover: null,
    },
    chapters,
  };
  const sections = bookSections(book);
  const rows = contentsRows(
    book,
    sections,
    sections.map(() => 1),
  );
  assert.equal(rows.length, 2086);
  const at = rows.findIndex((row) => row.title === "2080");
  assert.ok(at >= 0);
  assert.equal(rows[at]?.title, "2080");
  assert.equal(rows[at + 1]?.title, "2081");
  assert.equal(rows[at + 4]?.title, "2084");
  assert.equal(rows[at + 5]?.title, "2085");
  for (let number = 2080; number <= 2084; number += 1) {
    const index = rows.findIndex((row) => row.title === String(number));
    assert.deepEqual(nextChapterStep(rows, index, false), {
      kind: "section",
      section: index + 1,
    });
    assert.deepEqual(previousChapterStep(rows, index + 1), {
      kind: "section",
      section: index,
    });
  }
  assert.equal(rows[at + 1]?.title, "2081");
  assert.equal(rows[at - 1]?.title, "2079");
});

test("duplicate chapter titles still move exactly one chapter each way", () => {
  const chapter = (title: string): Document["chapters"][number] => ({
    title,
    blocks: [
      {
        type: "paragraph",
        content: { text: `${title} has its own words in the list.`, spans: [] },
      },
    ],
  });
  const book: Document = {
    schema_version: 2,
    metadata: {
      title: "A book with repeated chapter names",
      author: null,
      language: "en",
      source: null,
      cover: null,
    },
    chapters: [
      chapter("Chapter 2080"),
      chapter("Chapter 2081"),
      chapter("Chapter 2081"),
      chapter("Chapter 2081"),
      chapter("Chapter 2082"),
    ],
  };
  const sections = bookSections(book);
  const rows = contentsRows(
    book,
    sections,
    sections.map(() => 1),
  );
  assert.equal(rows.length, 5);
  assert.deepEqual(
    rows.map((row) => row.title),
    ["Chapter 2080", "Chapter 2081", "Chapter 2081", "Chapter 2081", "Chapter 2082"],
  );
  for (let index = 0; index < rows.length - 1; index += 1) {
    assert.deepEqual(nextChapterStep(rows, index, false), {
      kind: "section",
      section: index + 1,
    });
    assert.deepEqual(previousChapterStep(rows, index + 1), {
      kind: "section",
      section: index,
    });
  }
  assert.equal(nextChapterStep(rows, rows.length - 1, false), null);
  assert.equal(previousChapterStep(rows, 0), null);
});
