// The collection filter: membership is by collection id, not by name.
//
// Books in two collections and a book in none: each collection shows only
// its own books, and "All books" shows all three.

import assert from "node:assert/strict";
import test from "node:test";

import { filterBooks } from "../src/collection-filter.ts";
import { entries, putBook, shelfDocumentOf, shelfOfDocument } from "../src/platform/web-shelf.ts";
import type { Document, LibraryEntry } from "../src/types.ts";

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

function entry(title: string, collections: string[]): LibraryEntry {
  return {
    id: `/books/${title}.epub`,
    path: `/books/${title}.epub`,
    title,
    author: "A writer",
    cover: null,
    position: { chapter: 0, page: 0, percent: 0 },
    added_at: 1,
    last_opened: 1,
    rating: null,
    collections,
    from_folder: false,
    missing: false,
  };
}

test("the collection filter narrows the shelf to the books in that collection", () => {
  const shelf = [
    entry("Evening Train", ["c-evening", "c-travel"]),
    entry("Evening Soup", ["c-evening"]),
    entry("No Collection", []),
  ];
  assert.deepEqual(
    filterBooks(shelf, { collectionId: "c-evening" }).map((book) => book.title),
    ["Evening Train", "Evening Soup"],
  );
  assert.deepEqual(
    filterBooks(shelf, { collectionId: "c-travel" }).map((book) => book.title),
    ["Evening Train"],
  );
  assert.deepEqual(
    filterBooks(shelf, { collectionId: null }).map((book) => book.title),
    ["Evening Train", "Evening Soup", "No Collection"],
  );
  assert.deepEqual(
    filterBooks(shelf, { collectionId: "c-evening", query: "soup" }).map((book) => book.title),
    ["Evening Soup"],
  );
  // A collection name is not an id and never matches.
  assert.deepEqual(filterBooks(shelf, { collectionId: "c-travel", query: "travel" }), []);
});

test("collection ids survive a web shelf round trip and filter the right books", () => {
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    ratings: {},
    sessions: [],
    settings: {},
    theme: "paper",
    name: "",
    collections: [
      { id: "c-evening", name: "Evening", order: 0 },
      { id: "c-travel", name: "Travel", order: 1 },
    ],
    members: {
      "c-evening": ["/books/Evening Train.epub", "/books/Evening Soup.epub"],
      "c-travel": ["/books/Evening Train.epub"],
    },
  };
  putBook(state, "/books/Evening Train.epub", documentOf("Evening Train"));
  putBook(state, "/books/Evening Soup.epub", documentOf("Evening Soup"));
  putBook(state, "/books/No Collection.epub", documentOf("No Collection"));

  const document = shelfDocumentOf(state);
  const train = document.books.find((book) => book.title === "Evening Train");
  assert.deepEqual(train?.collections, ["c-evening", "c-travel"]);
  assert.deepEqual(
    document.books.find((book) => book.title === "No Collection")?.collections,
    [],
  );

  const back = shelfOfDocument(document);
  assert.deepEqual(
    filterBooks(entries(back), { collectionId: "c-evening" })
      .map((book) => book.title)
      .sort(),
    ["Evening Soup", "Evening Train"],
  );
  assert.deepEqual(
    filterBooks(entries(back), { collectionId: "c-travel" }).map((book) => book.title),
    ["Evening Train"],
  );
  assert.equal(
    filterBooks(entries(back), { collectionId: "c-evening" }).some(
      (book) => book.title === "No Collection",
    ),
    false,
  );
  const noCollection = entries(back).find((book) => book.title === "No Collection");
  assert.deepEqual(noCollection?.collections, []);
});
