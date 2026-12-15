// The book file route: allowlist, redirects, size, timeout and content type,
// plus a real download of one Gutenberg and one Internet Archive book that
// skips cleanly when the network is not there.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  allowedBookUrl,
  handleFileFetch,
  MAX_BOOK_BYTES,
} from "../src/file-fetch.ts";

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
};

function ask(url: string, init: RequestInit = {}): Request {
  return new Request(`https://worker.test/v1/fetch?url=${encodeURIComponent(url)}`, init);
}

test("only https book URLs on Gutenberg and Internet Archive are allowed", () => {
  for (const url of [
    "https://www.gutenberg.org/ebooks/11.epub3.images",
    "https://gutenberg.org/cache/epub/11/pg11-images-3.epub",
    "https://aleph.gutenberg.org/cache/epub/11/pg11-images-3.epub",
    "https://www.gutenberg.net.au/ebooks01/0100011h.html",
    "https://archive.org/download/ArtOfWarBySunTzu/Art-of-War.epub",
    "https://ia600504.us.archive.org/28/items/ArtOfWarBySunTzu/book.epub",
    "https://dn760107.eu.archive.org/0/items/Alice/alice.epub",
  ]) {
    assert.ok(allowedBookUrl(url), `${url} should be allowed`);
  }
  for (const url of [
    "http://www.gutenberg.org/ebooks/11.epub3.images",
    "https://gutenberg.org.evil.test/book.epub",
    "https://evilgutenberg.org/book.epub",
    "https://example.com/book.epub",
    "https://www.gutenberg.org:8443/book.epub",
    "https://user:pass@www.gutenberg.org/book.epub",
    "file:///etc/passwd",
    "not a url",
    "",
  ]) {
    assert.equal(allowedBookUrl(url), null, `${url} should be refused`);
  }
});

test("the route refuses another method, a missing URL and a non-allowlisted site", async () => {
  const post = await handleFileFetch(ask("https://www.gutenberg.org/ebooks/11.epub3.images", { method: "POST" }), cors);
  assert.equal(post.status, 405);
  assert.match(await post.text(), /GET/);

  const empty = await handleFileFetch(new Request("https://worker.test/v1/fetch"), cors);
  assert.equal(empty.status, 400);

  const refused = await handleFileFetch(ask("https://example.com/book.epub"), cors);
  assert.equal(refused.status, 400);
  assert.match(refused.headers.get("content-type") ?? "", /text\/plain/);
});

test("an allowlisted redirect is followed and the bytes keep the right content type", async () => {
  const called: string[] = [];
  const mock: typeof fetch = async (input) => {
    const url = String(input);
    called.push(url);
    if (called.length === 1) {
      return new Response(null, {
        status: 302,
        headers: { location: "https://aleph.gutenberg.org/cache/epub/11/pg11-images-3.epub" },
      });
    }
    return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
      status: 200,
      headers: { "content-type": "application/octet-stream" },
    });
  };
  const response = await handleFileFetch(
    ask("https://www.gutenberg.org/ebooks/11.epub3.images"),
    cors,
    { fetchImpl: mock },
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/epub+zip");
  assert.equal(response.headers.get("content-length"), "4");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.deepEqual([...bytes], [0x50, 0x4b, 0x03, 0x04]);
  assert.equal(called.length, 2);
  assert.ok(called[1]?.includes("aleph.gutenberg.org"));
});

test("an Internet Archive download host redirect stays allowed", async () => {
  const mock: typeof fetch = async (input) => {
    if (String(input).includes("archive.org/download/")) {
      return new Response(null, {
        status: 302,
        headers: { location: "https://ia600504.us.archive.org/28/items/ArtOfWar/book.epub" },
      });
    }
    return new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { "content-type": "application/epub+zip" },
    });
  };
  const response = await handleFileFetch(
    ask("https://archive.org/download/ArtOfWarBySunTzu/book.epub"),
    cors,
    { fetchImpl: mock },
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/epub+zip");
});

test("a redirect away from the allowlist is refused before the site is called", async () => {
  let hops = 0;
  const mock: typeof fetch = async (input) => {
    hops += 1;
    if (hops === 1) {
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.test/secret.epub" },
      });
    }
    throw new Error("the disallowed host must never be called");
  };
  const response = await handleFileFetch(
    ask("https://www.gutenberg.org/ebooks/11.epub3.images"),
    cors,
    { fetchImpl: mock },
  );
  assert.equal(response.status, 400);
  assert.match(await response.text(), /Project Gutenberg and Internet Archive/);
  assert.equal(hops, 1);
});

test("a file larger than the cap is refused by content length and by streamed bytes", async () => {
  const stated: typeof fetch = async () =>
    new Response(new Uint8Array(0), {
      status: 200,
      headers: { "content-length": String(MAX_BOOK_BYTES + 1), "content-type": "application/pdf" },
    });
  const tooBig = await handleFileFetch(ask("https://archive.org/download/x/book.pdf"), cors, {
    fetchImpl: stated,
  });
  assert.equal(tooBig.status, 413);

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      controller.enqueue(new Uint8Array([4, 5, 6]));
      controller.close();
    },
  });
  const streamed: typeof fetch = async () =>
    new Response(stream, { status: 200, headers: { "content-type": "application/epub+zip" } });
  const smallCap = await handleFileFetch(ask("https://archive.org/download/x/book.epub"), cors, {
    fetchImpl: streamed,
    maxBytes: 4,
  });
  assert.equal(smallCap.status, 413);
  assert.match(await smallCap.text(), /too large/i);
});

test("a site that never answers stops at the timeout", async () => {
  const slow: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("Aborted", "AbortError"));
      });
    });
  const response = await handleFileFetch(
    ask("https://www.gutenberg.org/ebooks/11.epub3.images"),
    cors,
    { fetchImpl: slow, timeoutMs: 20 },
  );
  assert.equal(response.status, 504);
  assert.match(await response.text(), /too long/i);
});

async function reachable(url: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, { redirect: "follow", signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

test("real Gutenberg and Internet Archive books download through /v1/fetch", async (t) => {
  const books = [
    {
      title: "Alice's Adventures in Wonderland",
      url: "https://www.gutenberg.org/ebooks/11.epub3.images",
    },
    {
      title: "The Art of War",
      url: "https://archive.org/download/ArtOfWarBySunTzu/Art-of-War-%20by%20sun%20tzu.epub",
    },
  ];
  if (!(await reachable("https://www.gutenberg.org/")) || !(await reachable("https://archive.org/"))) {
    t.skip("the network is not available");
    return;
  }
  for (const book of books) {
    const response = await handleFileFetch(ask(book.url), cors, { timeoutMs: 60_000 });
    if (response.status !== 200) {
      assert.fail(`${book.title}: ${response.status} ${await response.text()}`);
    }
    assert.equal(response.headers.get("content-type"), "application/epub+zip", book.title);
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.ok(bytes.byteLength > 10_000, `${book.title} is a real book file`);
    assert.equal(bytes[0], 0x50, `${book.title} is a zip/EPUB`);
    assert.equal(bytes[1], 0x4b, `${book.title} is a zip/EPUB`);
  }
});
