// The page fetch endpoint and its reader mode, tested on the real saved pages
// of the corpus. No network is used: the Worker's fetch is a stand-in that
// returns the saved HTML that the site served.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import worker, { buildDocument } from "../src/index.ts";
import type { Env } from "../src/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const corpus = join(here, "..", "..", "..", "crates", "pagefold-web", "tests", "corpus");
const realFetch = globalThis.fetch;

beforeEachFetch();
function beforeEachFetch(): void {
  // Each test sets the answer it needs; after every test the real fetch is back.
}
after(() => {
  globalThis.fetch = realFetch;
});

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

async function page(folder: string): Promise<{ html: string; url: string; expect: Record<string, unknown> }> {
  const html = await readFile(join(corpus, folder, "page.html"), "utf8");
  const expect = JSON.parse(await readFile(join(corpus, folder, "expect.json"), "utf8")) as Record<string, unknown>;
  return { html, url: String(expect.url), expect };
}

function textOf(document: ReturnType<typeof buildDocument>): string {
  return document.chapters
    .flatMap((chapter) => chapter.blocks)
    .map((block) => {
      if (block.type === "list") {
        return block.items.map((item) => item.text).join(" ");
      }
      if (block.type === "image") {
        return block.alt ?? "";
      }
      if ("content" in block) {
        return block.content.text;
      }
      return "";
    })
    .join("\n");
}

const env = (): Env => ({
  PAGEFOLD_ALLOWED_ORIGIN: "",
} as Env);

test("five real sites give reader text, metadata and no menu items", async () => {
  const wanted: Array<[string, string, string | null, string | null]> = [
    ["01-news-bbc", "bbc.com", "Jaroslav Lukiv", "2026-12-12"],
    ["06-blog-jvns", "Julia Evans", "Julia Evans", "2024-02-16"],
    ["10-wiki-boilerplate", "en.wikipedia.org", null, null],
    ["11-docs-python", "Python documentation", null, null],
    ["14-gov-vehicle-tax", "GOV.UK", null, "2011-11-09"],
  ];
  for (const [folder, site, author, published] of wanted) {
    const { html, url, expect } = await page(folder);
    const document = buildDocument(html, new URL(url));
    assert.equal(document.reader_found, true, `${folder}: reader mode found the main text`);
    assert.equal(document.metadata.site, site, `${folder}: site`);
    if (author) {
      assert.equal(document.metadata.author, author, `${folder}: author`);
    }
    if (published) {
      assert.ok(
        (document.metadata.published ?? "").startsWith(published),
        `${folder}: date ${document.metadata.published ?? ""}`,
      );
    }
    const body = normalize(textOf(document));
    assert.ok(
      body.includes(normalize(String(expect.title))),
      `${folder}: title in the document`,
    );
    for (const phrase of (expect.must_contain as string[]) ?? []) {
      assert.ok(body.includes(normalize(phrase)), `${folder}: the article is missing ${phrase}`);
    }
    for (const phrase of (expect.must_not_contain as string[]) ?? []) {
      assert.ok(!body.includes(normalize(phrase)), `${folder}: menu or advert kept: ${phrase}`);
    }
  }
});

test("the news article keeps its own pictures and drops placeholders and icons", async () => {
  const { html, url } = await page("01-news-bbc");
  const document = buildDocument(html, new URL(url));
  const images = document.chapters
    .flatMap((chapter) => chapter.blocks)
    .filter((block) => block.type === "image");
  assert.ok(images.length > 0, "the article pictures are kept");
  for (const image of images) {
    if (image.type !== "image") {
      continue;
    }
    assert.match(image.src, /^https:\/\//);
    assert.ok(!/placeholder|logo|icon|1x1/i.test(image.src), `kept a chrome image: ${image.src}`);
  }
});

test("a page cover is a real picture from the page, never its author link", async () => {
  const { html, url } = await page("01-news-bbc");
  const document = buildDocument(html, new URL(url));
  assert.equal(
    document.metadata.cover?.src,
    "https://ichef.bbci.co.uk/news/1024/branded_news/3991/live/2af04c00-f64a-11f1-a177-cdd300155b36.jpg",
  );
  assert.equal(document.metadata.cover?.media_type, "image/jpeg");

  const social = buildDocument(
    '<!doctype html><html><head><title>BBC Story</title>' +
      '<meta property="og:site_name" content="BBC News">' +
      '<meta property="article:author" content="https://www.facebook.com/bbcnews">' +
      '<meta property="og:image" content="/images/story.jpg">' +
      '</head><body><main><article><h1>BBC Story</h1>' +
      '<p>This is a real article with enough words for the reader to find the main text of the page and keep it.</p>' +
      "</article></main></body></html>",
    new URL("https://www.bbc.co.uk/news/articles/real"),
  );
  assert.notEqual(social.metadata.author, "https://www.facebook.com/bbcnews");
  assert.equal(social.metadata.author, "BBC News");
  assert.equal(social.metadata.source.url, "https://www.bbc.co.uk/news/articles/real");
  assert.equal(social.metadata.cover?.src, "https://www.bbc.co.uk/images/story.jpg");

  const firstPicture = buildDocument(
    '<!doctype html><html><head><title>No shared picture</title></head>' +
    '<body><main><article><h1>No shared picture</h1>' +
    '<p>This is a real article with enough words for the reader to find the main text of the page and keep it.</p>' +
    '<img src="/photos/first.jpg" alt="The first picture">' +
    '</article></main></body></html>',
    new URL("https://example.com/story"),
  );
  assert.equal(firstPicture.metadata.cover?.src, "https://example.com/photos/first.jpg");
});

test("a plain page with no article element still gets its main text", async () => {
  const { html, url } = await page("14-gov-vehicle-tax");
  const document = buildDocument(html, new URL(url));
  assert.equal(document.reader_found, true);
  assert.match(normalize(textOf(document)), /use this service to tax your car/);
});

test("a page with no main text says so and carries the plain page for the fallback", async () => {
  const html =
    '<!doctype html><html><head><title>Sign in</title><meta property="og:site_name" content="Example"></head>' +
    '<body><nav><a href="/">Home</a></nav><div class="app-shell">Sign in to continue</div></body></html>';
  const document = buildDocument(html, new URL("https://example.com/sign-in"));
  assert.equal(document.reader_found, false);
  assert.equal(document.chapters.length, 0);
  assert.ok((document.plain ?? []).length > 0, "the plain page is there to show instead");
});

test("the endpoint returns the page as JSON for the browser screen", async () => {
  const { html, url } = await page("06-blog-jvns");
  globalThis.fetch = (async () =>
    new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } })) as typeof fetch;
  const answer = await worker.fetch(
    new Request(`https://worker.test/?url=${encodeURIComponent(url)}`),
    env(),
  );
  assert.equal(answer.status, 200);
  const body = (await answer.json()) as ReturnType<typeof buildDocument>;
  assert.equal(body.reader_found, true);
  assert.equal(body.metadata.title, "Popular git config options");
  assert.equal(body.metadata.author, "Julia Evans");
  assert.equal(body.metadata.site, "Julia Evans");
  assert.ok(body.chapters[0]?.blocks.length > 0);
});

test("the endpoint returns the plain page when no main text is found", async () => {
  const html =
    '<!doctype html><html><head><title>Sign in</title></head><body><nav>Home</nav><div>Sign in to continue</div></body></html>';
  globalThis.fetch = (async () =>
    new Response(html, { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch;
  const answer = await worker.fetch(
    new Request("https://worker.test/?url=https://example.com/sign-in"),
    env(),
  );
  assert.equal(answer.status, 200);
  const body = (await answer.json()) as ReturnType<typeof buildDocument>;
  assert.equal(body.reader_found, false);
  assert.equal(body.chapters.length, 0);
  assert.ok((body.plain ?? []).length > 0);
});

test("a failed fetch says why in one plain sentence", async () => {
  globalThis.fetch = (async () => new Response("missing", { status: 404 })) as typeof fetch;
  const answer = await worker.fetch(
    new Request("https://worker.test/?url=https://example.com/missing"),
    env(),
  );
  assert.equal(answer.status, 502);
  const words = (await answer.text()).trim();
  assert.match(words, /answered 404/);
  assert.doesNotMatch(words, /Error:|at /);
});
