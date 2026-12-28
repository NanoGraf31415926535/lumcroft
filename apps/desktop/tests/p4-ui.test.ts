// P4 discovery and reading AI in the browser shell: server search and sorting,
// fair section spots, rich book page data, citations from the ask route, and
// an honest error when no AI provider is configured.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { askAiAbout } from "../src/ai.ts";

const app = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string): string => readFileSync(join(app, path), "utf8");

test("the storefront uses server discovery, sorting, tag filter and fair section spots", () => {
  const store = read("src/store.ts");
  const webDiscover = read("src/platform/web-discover.ts");
  const webApi = read("src/platform/web-api.ts");

  // Three section spots that are not the same books.
  assert.match(store, /\.discoverHome\(\)/);
  assert.match(store, /New releases/);
  assert.match(store, /Fresh voices/);
  assert.match(store, /Hidden gems/);
  // Search and sorting call the server discovery routes.
  assert.match(store, /\.storeSearch\(query, subject, sort, tag \|\| null\)/);
  for (const value of ["relevance", "fair", "newest", "price_low", "price_high", "title"]) {
    assert.ok(store.includes(`["${value}",`), `the store offers the ${value} sort`);
  }
  assert.match(store, /Filter by tag/);
  assert.match(webApi, /discoverStoreBooks\(query, subject, sort, tag\)/);
  assert.match(webDiscover, /\/v1\/discover\/search/);
  assert.match(webDiscover, /\/v1\/discover\/home/);
  assert.match(webDiscover, /\/v1\/discover\/books\//);
  // Discovery calls the public route with no account requirement.
  assert.doesNotMatch(webDiscover, /Authorization|Bearer/);
});

test("discovery maps stored book data, author page, series and sample flags", async () => {
  const { catalogOfDiscover, discoverSearch } = await import("../src/platform/web-discover.ts");
  const realFetch = globalThis.fetch;
  let seen = "";
  globalThis.fetch = (async (input: string | URL | Request) => {
    seen = String(input);
    return new Response(
      JSON.stringify({
        books: [
          {
            id: "pb_1",
            title: "New Book",
            author: "A Writer",
            pen_name: "Pen Name",
            author_slug: "a-writer",
            author_url: "/authors/a-writer",
            work_id: "w1",
            work_slug: "new-book",
            work_url: "/books/new-book",
            description: "Stored description",
            language: "en",
            categories: ["Fiction"],
            tags: ["space"],
            format: "epub",
            price_pence: 499,
            list_price_pence: 499,
            sale_price_pence: null,
            on_sale: false,
            is_free: false,
            cover_url: "/api/v1/store/books/pb_1/cover",
            published_at: "2026-12-01T00:00:00Z",
            word_count: 1200,
            average_rating: 0,
            rating_count: 0,
            series: { id: "s1", title: "First Series", slug: "first-series", position: 1, url: "/series/first-series" },
            has_sample: true,
            sample_title: "Chapter One",
          },
        ],
        total: 1,
        limit: 50,
        offset: 0,
        sort: "fair",
        query: "space",
        category: "Fiction",
        tag: "space",
        free_only: false,
        ranking: { no_paid_placement: true },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    const answer = await discoverSearch({
      q: "space",
      sort: "fair",
      category: "Fiction",
      tag: "space",
      limit: 50,
    });
    assert.match(seen, /\/api\/v1\/discover\/search\?/);
    assert.match(seen, /q=space/);
    assert.match(seen, /sort=fair/);
    assert.match(seen, /category=Fiction/);
    assert.match(seen, /tag=space/);
    assert.equal(answer.total, 1);
    assert.equal(answer.ranking.no_paid_placement, true);
    const card = catalogOfDiscover(answer.books[0]!);
    assert.equal(card.id, "pub-pb_1");
    assert.equal(card.publisher_book_id, "pb_1");
    assert.equal(card.title, "New Book");
    assert.equal(card.authors[0], "A Writer");
    assert.equal(card.pen_name, "Pen Name");
    assert.equal(card.author_url, "/authors/a-writer");
    assert.equal(card.series_title, "First Series");
    assert.equal(card.series_url, "/series/first-series");
    assert.equal(card.price_pence, 499);
    assert.equal(card.is_free, false);
    assert.deepEqual(card.tags, ["space"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the rich book page shows series, author page and verified title from discovery", () => {
  const page = read("src/pages/store-book.ts");
  assert.match(page, /\.discoverBook\(rawId\)/);
  assert.match(page, /info\.series\?\.title/);
  assert.match(page, /info\.series\.url/);
  assert.match(page, /info\.author_url/);
  assert.match(page, /discover-author-link/);
  assert.match(page, /info\.verified/);
  assert.match(page, /Title and author checked against the stored file/);
  // The free preview of a paid book is still rendered from the stored preview.
  assert.match(page, /trackPreview\(info\.preview/);
});

test("Ask about this book sends only selected passages and shows checked citations", () => {
  const panel = read("src/ai-panel.ts");
  assert.match(panel, /Ask about this book/);
  assert.match(panel, /askAiAbout\(question, passages/);
  assert.match(panel, /passages\.length < 4/);
  assert.match(panel, /Passages this answer came from/);
  assert.match(panel, /Chapter \$\{String\(citation\.chapter \+ 1\)\}: “\$\{citation\.quote\}”/);
  assert.match(panel, /options\.goTo\(citation\.chapter, citation\.quote, askedQuestion\)/);
  // An error from the helper (including "not set up") is shown as it is.
  assert.match(panel, /error\.message/);
  assert.doesNotMatch(panel, /No AI provider is configured yet\. The answer/);
});

test("askAiAbout posts only the question and passages, and keeps citations or an honest error", async () => {
  const realFetch = globalThis.fetch;
  const realWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  const passages = [
    { chapter: 1, block: 0, start: 0, end: 40, text: "It was a bright cold day in April." },
    { chapter: 1, block: 1, start: 0, end: 28, text: "The clocks were striking thirteen." },
  ];
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  let mode: "ok" | "none" = "ok";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) });
    if (mode === "none") {
      return new Response(
        JSON.stringify({
          error: "The AI helper is not set up on this service yet. No AI provider is configured.",
          configured: false,
        }),
        { status: 503, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        answer: "The clocks strike thirteen.",
        citations: [
          { chapter: 1, block: 1, start: 0, end: 28, quote: "The clocks were striking thirteen." },
        ],
        cached: false,
        provider: "primary",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    const answer = await askAiAbout("What time is it?", passages, {
      id: "store:pub-pb_1.epub",
      title: "Nineteen Eighty-Four",
    });
    assert.equal(calls.length, 1);
    assert.match(calls[0]!.url, /\/api\/v1\/ai\/ask$/);
    assert.equal(calls[0]!.body.question, "What time is it?");
    assert.deepEqual(calls[0]!.body.passages, passages);
    // No whole book and no extra fields travel with the question.
    assert.deepEqual(Object.keys(calls[0]!.body).sort(), ["book_id", "book_title", "passages", "question"]);
    assert.equal(answer.text, "The clocks strike thirteen.");
    assert.equal(answer.citations?.length, 1);
    assert.equal(answer.citations?.[0]?.chapter, 1);
    assert.equal(answer.citations?.[0]?.quote, "The clocks were striking thirteen.");

    mode = "none";
    await assert.rejects(
      () => askAiAbout("What time is it?", passages, { id: "store:pub-pb_1.epub" }),
      /not set up on this service yet\. No AI provider is configured\./,
    );
  } finally {
    globalThis.fetch = realFetch;
    if (realWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = realWindow;
    }
  }
});
