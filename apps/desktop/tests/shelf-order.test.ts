import assert from "node:assert/strict";
import test from "node:test";

import { sortBooks } from "../src/shelf-order.ts";
import type { LibraryEntry } from "../src/types.ts";

function book(title: string, author: string, rating: number | null): LibraryEntry {
  return {
    id: `/books/${title}.epub`,
    path: `/books/${title}.epub`,
    title,
    author,
    cover: null,
    position: { chapter: 0, page: 0, percent: 0 },
    added_at: 0,
    last_opened: 0,
    rating,
    collections: [],
    from_folder: false,
    missing: false,
  };
}

const shelf = [
  book("Middle", "Zoe Writer", 3),
  book("No stars", "Ada Example", null),
  book("Top", "Bo Writer", 4.5),
  book("Also top", "Ada Example", 4.5),
];

test("rating order puts the most stars first and the unrated last", () => {
  const order = sortBooks(shelf, "rating").map((entry) => entry.title);
  assert.deepEqual(order, ["Also top", "Top", "Middle", "No stars"]);
});

test("author order is by name, then by title", () => {
  const order = sortBooks(shelf, "author").map((entry) => entry.title);
  assert.deepEqual(order, ["Also top", "No stars", "Top", "Middle"]);
});

test("the list that comes in is not changed", () => {
  const before = shelf.map((entry) => entry.title);
  sortBooks(shelf, "rating");
  assert.deepEqual(
    shelf.map((entry) => entry.title),
    before,
  );
});
