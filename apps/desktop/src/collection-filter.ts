// The library filter: search words and one collection id.
//
// A book is in a collection when its list of collection ids holds that id.
// Membership is never matched by the collection name: two collections may
// share a name, and a name is not an id.

import type { LibraryEntry } from "./types";

export interface LibraryFilter {
  /// Words to find in the title or the author. Empty for no search.
  query?: string;
  /// Id of the chosen collection, or null for every book.
  collectionId?: string | null;
}

/// The books that match both the search and the chosen collection.
export function filterBooks(entries: LibraryEntry[], filter: LibraryFilter = {}): LibraryEntry[] {
  const needle = (filter.query ?? "").trim().toLowerCase();
  const collectionId = filter.collectionId ?? null;
  return entries.filter((entry) => {
    if (collectionId !== null && !(entry.collections ?? []).includes(collectionId)) {
      return false;
    }
    if (!needle) {
      return true;
    }
    return (
      entry.title.toLowerCase().includes(needle) ||
      (entry.author ?? "").toLowerCase().includes(needle)
    );
  });
}
