// Folder books: the plain lines, including the one line on phone and web.

import assert from "node:assert/strict";
import test from "node:test";

import {
  FOLDER_UNSUPPORTED_MESSAGE,
  folderOutcomeLine,
  folderSkipLine,
  readFolderState,
  unsupportedFolderState,
  watchedFolderDetail,
} from "../src/folder-watch.ts";

test("a phone or the web gets one plain line about folder books", () => {
  const state = unsupportedFolderState();
  assert.equal(state.supported, false);
  assert.equal(state.message, "Folder books are on the Mac or in the app folder.");
  assert.equal(state.message, FOLDER_UNSUPPORTED_MESSAGE);
  assert.deepEqual(state.watched, []);
  assert.deepEqual(state.places, []);
});

test("the folder outcome is one line with added, updated and missing", () => {
  const line = folderOutcomeLine({ added: 2, updated: 1, missing: 3 });
  assert.equal(line, "Scan result: 2 added, 1 updated, 3 missing.");
  assert.equal(line.split("\n").length, 1);
});

test("the watched folder shows its types and its count", () => {
  assert.equal(
    watchedFolderDetail({
      path: "/Users/ada/Books",
      added_at: 1,
      book_count: 4,
      missing_count: 1,
      file_types: ["EPUB", "PDF"],
    }),
    "EPUB, PDF · 4 books · 1 missing",
  );
  assert.equal(
    watchedFolderDetail({
      path: "/Users/ada/Books",
      added_at: 1,
      book_count: 0,
      missing_count: 0,
      file_types: [],
    }),
    "No book files · 0 books",
  );
});

test("a skipped file gives its name and plain reason", () => {
  assert.equal(
    folderSkipLine({
      path: "/Users/ada/Books/broken.pdf",
      name: "broken.pdf",
      reason: "The file is damaged or incomplete, so it could not be read.",
    }),
    "Skipped broken.pdf: The file is damaged or incomplete, so it could not be read.",
  );
});

test("a missing folder answer falls back to the plain unsupported line", async () => {
  const state = await readFolderState(async () => null as never);
  assert.equal(state.supported, false);
  assert.equal(state.message, FOLDER_UNSUPPORTED_MESSAGE);
  const desktop = await readFolderState(async () => ({
    supported: true,
    message: "",
    places: [{ name: "Books", path: "/Users/ada/Books" }],
    watched: [],
  }));
  assert.equal(desktop.supported, true);
  assert.equal(desktop.places[0]?.name, "Books");
});
