// The account shelf in the browser: the same books after a round trip, and no
// book of another account.

import assert from "node:assert/strict";
import test from "node:test";

import {
  entries,
  fileName,
  putBook,
  setPosition,
  shelfDocumentOf,
  shelfOfDocument,
} from "../src/platform/web-shelf.ts";
import type { Document } from "../src/types.ts";

function documentOf(title: string): Document {
  return {
    schema_version: 2,
    metadata: {
      title,
      author: "A writer",
      language: "en",
      source: { kind: "path", path: `/books/${title}.epub` },
      cover: null,
    },
    chapters: [
      {
        title: "One",
        blocks: [{ type: "paragraph", content: { text: "Words.", spans: [] } }],
      },
    ],
  } as Document;
}

test("a shelf goes to the account document and comes back", () => {
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    ratings: {},
    sessions: [],
    settings: {},
    theme: "paper",
    name: "",
    collections: [{ id: "c-1", name: "Evening", order: 0 }],
    members: { "c-1": ["/books/First.epub"] },
  };
  putBook(state, "/books/First.epub", documentOf("First"), { open: true });
  putBook(state, "/books/Second.epub", documentOf("Second"));
  setPosition(state, "/books/First.epub", { chapter: 0, page: 3, percent: 42 });
  state.marks["/books/First.epub"] = [
    { id: "m-1", section: 0, page: 2, label: "A place" },
  ];
  const second = state.books["/books/Second.epub"];
  assert.ok(second);
  second.entry.rating = 4;
  state.ratings["/books/Second.epub"] = { stars: 4, note: "Good" };
  state.sessions.push({
    id: "s-1",
    path: "/books/First.epub",
    title: "First",
    start: 10,
    end: 70,
    pages: 12,
    words: 900,
  });

  const document = shelfDocumentOf(state);
  assert.equal(document.books.length, 2);
  assert.equal(document.positions.length, 2);
  assert.equal(document.bookmarks.length, 1);
  assert.equal(document.ratings.length, 1);
  assert.equal(document.sessions.length, 1);

  const back = shelfOfDocument(document);
  assert.deepEqual(
    entries(back).map((entry) => entry.path).sort(),
    ["/books/First.epub", "/books/Second.epub"],
  );
  assert.equal(back.books["/books/First.epub"]?.entry.position.page, 3);
  assert.equal(back.books["/books/First.epub"]?.entry.position.percent, 42);
  assert.equal(back.books["/books/Second.epub"]?.entry.rating, 4);
  assert.equal(back.marks["/books/First.epub"]?.[0]?.label, "A place");
  assert.equal(back.sessions[0]?.pages, 12);
  assert.deepEqual(back.members["c-1"], ["/books/First.epub"]);
  assert.equal(back.books["/books/First.epub"]?.entry.collections.includes("c-1"), true);
  assert.equal(document.books.find((book) => book.id === "/books/First.epub")?.collections[0], "c-1");
});

test("an account with no rows has no books", () => {
  const empty = shelfOfDocument({
    schema_version: 3,
    books: [],
    collections: [],
    positions: [],
    highlights: [],
    notes: [],
    bookmarks: [],
    ratings: [],
    settings: {},
    saved_pages: [],
    sessions: [],
  });
  assert.deepEqual(entries(empty), []);
});

test("a saved web page comes back as a readable book", () => {
  const document = documentOf("An article");
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    ratings: {},
    sessions: [],
    settings: {},
    theme: "paper",
    name: "",
    collections: [],
    members: {},
  };
  putBook(state, "https://example.com/story", document);
  const kept = shelfDocumentOf(state);
  assert.equal(kept.saved_pages.length, 1);
  const back = shelfOfDocument(kept);
  assert.equal(back.books["https://example.com/story"]?.document.chapters.length, 1);
});

test("a file name is the last part of a path", () => {
  assert.equal(fileName("/books/First.epub"), "First.epub");
  assert.equal(fileName("C:\\books\\First.epub"), "First.epub");
});

test("highlight ranges and notes survive the account document", () => {
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    highlights: [],
    notes: [],
    ratings: {},
    sessions: [],
    settings: {},
    theme: "paper",
    name: "",
    collections: [],
    members: {},
  };
  putBook(state, "/books/First.epub", documentOf("First"));
  state.highlights.push({
    id: "h-1",
    book: "/books/First.epub",
    chapter: 0,
    block: 0,
    start: 2,
    end: 7,
    text: "Words",
    colour: "green",
    created_at: 20,
  });
  state.notes.push({
    id: "n-1",
    book: "/books/First.epub",
    chapter: 0,
    block: 0,
    start: 2,
    end: 7,
    text: "A thought",
    highlight: "h-1",
    created_at: 21,
  });
  const document = shelfDocumentOf(state);
  assert.equal(document.highlights.length, 1);
  assert.equal(document.highlights[0]?.start, 2);
  assert.equal(document.highlights[0]?.end, 7);
  assert.equal(document.highlights[0]?.colour, "green");
  assert.equal(document.notes[0]?.highlight, "h-1");
  assert.equal(document.notes[0]?.start, 2);
  const back = shelfOfDocument(document);
  assert.equal(back.highlights[0]?.start, 2);
  assert.equal(back.highlights[0]?.end, 7);
  assert.equal(back.notes[0]?.text, "A thought");
});
