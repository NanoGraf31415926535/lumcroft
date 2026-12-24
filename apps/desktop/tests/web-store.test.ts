// Store downloads on the web: one real Project Gutenberg book and one real
// Internet Archive book go through the Worker /v1/fetch route, add to the
// browser shelf and open in the web build. The test skips cleanly when the
// network is not there.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { handleFileFetch } from "../../worker/src/file-fetch.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const originalFetch = globalThis.fetch;

const emptyShelf = () => ({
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

async function reachable(url: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await originalFetch(url, { redirect: "follow", signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

test("a real Gutenberg book and a real Internet Archive book add and open on the web shelf", async (t) => {
  if (!(await reachable("https://www.gutenberg.org/")) || !(await reachable("https://archive.org/"))) {
    t.skip("the network is not available");
    return;
  }

  const globals = globalThis as unknown as {
    window?: unknown;
    document?: unknown;
  };
  const hadWindow = "window" in globals;
  const hadDocument = "document" in globals;
  const oldWindow = globals.window;
  const oldDocument = globals.document;
  // The built WebAssembly parser lives in public/wasm after build:wasm. The
  // frontend test job does not build it, so a tiny parser stand-in keeps the
  // real fetch, add and open path running there.
  const builtParser = join(root, "public", "wasm", "lumcroft_wasm.js");
  let stubFolder: string | null = null;
  let baseURI = `${pathToFileURL(join(root, "public")).href}/`;
  if (!existsSync(builtParser)) {
    stubFolder = mkdtempSync(join(tmpdir(), "lumcroft-web-store-"));
    mkdirSync(join(stubFolder, "wasm"));
    writeFileSync(
      join(stubFolder, "wasm", "lumcroft_wasm.js"),
      `export default async function () {}\nexport function parse_epub() {\n  return JSON.stringify({\n    schema_version: 1,\n    metadata: {\n      title: null,\n      author: null,\n      language: "en",\n      source: null,\n      cover: { src: "", alt: null, media_type: "image/png", data_base64: "iVBORw0KGgo=" },\n    },\n    chapters: [{ title: "Chapter 1", blocks: [{ type: "paragraph", content: { text: "Text from the book.", spans: [] } }] }],\n  });\n}\n`,
    );
    baseURI = `${pathToFileURL(stubFolder).href}/`;
  }
  globals.window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  globals.document = { baseURI };

  let shelfDocument = emptyShelf();
  const cors = { "access-control-allow-origin": "*" };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("/api/v1/shelf")) {
      if ((init?.method ?? "GET") === "PUT") {
        shelfDocument = JSON.parse(String(init?.body ?? "{}"));
        return new Response(JSON.stringify({ saved: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(shelfDocument), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.startsWith("file:")) {
      const bytes = await readFile(fileURLToPath(url));
      return new Response(bytes, {
        status: 200,
        headers: url.endsWith(".wasm") ? { "content-type": "application/wasm" } : undefined,
      });
    }
    if (url.includes("/v1/fetch?")) {
      return handleFileFetch(new Request(url, init), cors, {
        timeoutMs: 60_000,
        fetchImpl: originalFetch,
      });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const { forgetShelf } = await import("../src/platform/web-shelf.ts");
  const { webApi } = await import("../src/platform/web-api.ts");

  try {
    forgetShelf();
    const gutenberg = {
      id: "gutenberg:11",
      source: "gutenberg",
      source_id: "11",
      title: "Alice's Adventures in Wonderland",
      authors: ["Lewis Carroll"],
      language: "en",
      licence: "Public domain",
      licence_url: "https://www.gutenberg.org/policy/license.html",
      source_url: "https://www.gutenberg.org/ebooks/11",
      download_url: "https://www.gutenberg.org/ebooks/11.epub3.images",
      cover_url: null,
      cover_licence: "",
      subject: "Fiction",
    };
    const archive = {
      id: "archive:ArtOfWarBySunTzu",
      source: "archive",
      source_id: "ArtOfWarBySunTzu",
      title: "Art Of War By Sun Tzu",
      authors: ["Sun Tzu"],
      language: "en",
      licence: "Public domain",
      licence_url: "https://archive.org/about/terms.php",
      source_url: "https://archive.org/details/ArtOfWarBySunTzu",
      download_url:
        "https://archive.org/download/ArtOfWarBySunTzu/Art-of-War-%20by%20sun%20tzu.epub",
      cover_url: null,
      cover_licence: "",
      subject: "Philosophy",
    };

    const first = await webApi.storeAdd(gutenberg);
    assert.equal(first.path, "store:gutenberg:11.epub");
    assert.equal(first.title, "Alice's Adventures in Wonderland");
    const firstBook = await webApi.openBook(first.path);
    assert.ok(firstBook.document.chapters.length > 0, "the Gutenberg EPUB opens with chapters");
    assert.equal(firstBook.document.metadata.title, "Alice's Adventures in Wonderland");
    assert.equal(firstBook.document.metadata.author, "Lewis Carroll");

    const second = await webApi.storeAdd(archive);
    assert.equal(second.path, "store:archive:ArtOfWarBySunTzu.epub");
    assert.equal(second.title, "Art Of War By Sun Tzu");
    const secondBook = await webApi.openBook(second.path);
    assert.ok(secondBook.document.chapters.length > 0, "the Internet Archive EPUB opens with chapters");
    assert.equal(secondBook.document.metadata.title, "Art Of War By Sun Tzu");

    // Both books are on the account shelf document the browser writes.
    const saved = shelfDocument.books as Array<{
      id: string;
      title: string;
      cover_path: string | null;
      from_store: unknown;
    }>;
    assert.deepEqual(
      saved.map((book) => book.id).sort(),
      ["store:archive:ArtOfWarBySunTzu.epub", "store:gutenberg:11.epub"],
    );
    const alice = saved.find((book) => book.id === "store:gutenberg:11.epub");
    assert.ok(alice?.cover_path?.startsWith("data:image/"), "the Gutenberg cover is stored as metadata");
    const listed = await webApi.recentBooks();
    assert.ok(listed.some((book) => book.title === "Alice's Adventures in Wonderland"));
    assert.ok(listed.some((book) => book.title === "Art Of War By Sun Tzu"));
  } finally {
    forgetShelf();
    globalThis.fetch = originalFetch;
    if (stubFolder) {
      rmSync(stubFolder, { recursive: true, force: true });
    }
    if (hadWindow) {
      globals.window = oldWindow;
    } else {
      delete globals.window;
    }
    if (hadDocument) {
      globals.document = oldDocument;
    } else {
      delete globals.document;
    }
  }
});
