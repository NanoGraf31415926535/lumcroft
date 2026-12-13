// The order of the library. It is a plain rule, away from the page, so a test
// can check it without a window.

import type { LibraryEntry } from "./types";

export type Sort = "title" | "author" | "last" | "added" | "rating";

/// The two books in one order. A book with no rating comes after every rated
/// book, and two books with the same stars go by title.
export function compareBooks(left: LibraryEntry, right: LibraryEntry, sort: Sort): number {
  if (sort === "author") {
    return (left.author ?? "").localeCompare(right.author ?? "") ||
      left.title.localeCompare(right.title);
  }
  if (sort === "last") {
    return right.last_opened - left.last_opened;
  }
  if (sort === "added") {
    return right.added_at - left.added_at;
  }
  if (sort === "rating") {
    const mine = left.rating ?? 0;
    const theirs = right.rating ?? 0;
    if (mine !== theirs) {
      return theirs - mine;
    }
    return left.title.localeCompare(right.title);
  }
  return left.title.localeCompare(right.title);
}

/// Every book in the chosen order. The list that comes in is not changed.
export function sortBooks(books: LibraryEntry[], sort: Sort): LibraryEntry[] {
  const copy = [...books];
  copy.sort((left, right) => compareBooks(left, right, sort));
  return copy;
}
