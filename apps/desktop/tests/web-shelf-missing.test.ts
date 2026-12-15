// A desktop book on the account shelf in the browser: real title and cover,
// a clear missing state instead of a blank card, and a plain sentence when it
// cannot be opened without its file.

import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDom } from "./fake-dom.ts";

const dom = installFakeDom();

const COVER =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=";

function shelfDocument() {
  return {
    schema_version: 3,
    books: [
      {
        id: "/Users/reader/Documents/mac.epub",
        title: "A Book From The Mac",
        author: "Mac Writer",
        format: "epub",
        location: "/Users/reader/Documents/mac.epub",
        source: "local_file",
        added_at: 1_700_000_000,
        last_read: 1_700_000_100,
        cover_path: COVER,
        collections: [],
        from_store: null,
      },
    ],
    collections: [],
    positions: [
      {
        book: "/Users/reader/Documents/mac.epub",
        chapter: 3,
        block: 5,
        percent: 0.55,
        updated_at: 1_700_000_100,
      },
    ],
    highlights: [],
    notes: [],
    bookmarks: [],
    ratings: [],
    settings: {},
    saved_pages: [],
    sessions: [],
  };
}

test("a book without its file keeps its real title, cover and place on the shelf", async () => {
  dom.document.reset();
  const { entries, shelfOfDocument, shelfDocumentOf } = await import(
    "../src/platform/web-shelf.ts"
  );
  const state = shelfOfDocument(shelfDocument());
  const entry = entries(state)[0]!;
  assert.equal(entry.title, "A Book From The Mac");
  assert.equal(entry.cover?.media_type, "image/png");
  assert.ok(entry.cover?.data_base64.startsWith("iVBORw0KGgo"));
  assert.equal(entry.missing, true);
  assert.equal(entry.position.chapter, 3);
  assert.equal(entry.position.page, 5);
  assert.equal(entry.position.percent, 0.55);
  assert.equal(entry.last_opened, 1_700_000_100);

  // The cover and place survive a round trip back into the shelf document.
  const again = shelfDocumentOf(state);
  assert.equal(again.books[0]?.cover_path, COVER);
  assert.equal(again.positions[0]?.percent, 0.55);

  // The library card shows the title, the real cover and the Missing mark.
  const { libraryPage } = await import("../src/pages/library.ts");
  const { defaultSettings } = await import("../src/settings-defaults.ts");
  const handlers = new Proxy({}, { get: () => () => undefined }) as never;
  const page = libraryPage(
    {
      books: entries(state),
      collections: [],
      settings: defaultSettings(),
      appearance: {
        theme: "paper",
        name: "",
        shelf_path: "",
        storage: { mode: "database", place: "Neon Postgres", reason: null },
        storage_sentence: "Neon database, connected",
      },
      notice: null,
      folderOutcome: null,
    },
    handlers,
  );
  dom.document.body.append(page as never);
  assert.ok(page.textContent.includes("A Book From The Mac"));
  assert.ok(page.textContent.includes("Missing"));
  const images = page.tags("IMG");
  assert.equal(images.length, 1, "the card shows the stored cover image");
  assert.equal(images[0]?.getAttribute("src"), COVER);
});

test("opening a shelf book whose file is only on the Mac says so plainly", async () => {
  dom.document.reset();
  const { forgetShelf } = await import("../src/platform/web-shelf.ts");
  forgetShelf();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/v1/shelf") && (init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify(shelfDocument()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "unexpected request" }), { status: 500 });
  }) as typeof fetch;
  try {
    const { webApi } = await import("../src/platform/web-api.ts");
    await assert.rejects(
      () => webApi.openBook("/Users/reader/Documents/mac.epub"),
      /A Book From The Mac is on your shelf, but its text is not saved with your account yet/,
    );
  } finally {
    globalThis.fetch = originalFetch;
    forgetShelf();
  }
});
