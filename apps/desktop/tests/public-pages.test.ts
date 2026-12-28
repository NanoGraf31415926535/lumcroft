// Public author pages at /authors/<slug> and public book pages at /books/<slug>.
// The Pages worker adds the title, description and social tags for link
// previews, escapes every value, answers 404 with noindex when a page is not
// published, and keeps the /api proxy and the /b/<code> share pages intact.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import pagesWorker from "../public/_worker.js";

const app = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string): string => readFileSync(join(app, path), "utf8");
const site = "https://lumcroft.pages.dev";
const WORKER = "https://pagefold-fetch.artemsakhnyuk33.workers.dev";

interface StubEnv {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  PAGEFOLD_PROXY_SECRET?: string;
}

const TEMPLATE = `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Lumcroft</title><meta property="og:title" content="Old title" /><meta name="description" content="Old description" /></head><body><div id="app"></div></body></html>`;

function htmlEnv(seen?: string[]): StubEnv {
  return {
    ASSETS: {
      async fetch(input: Request) {
        seen?.push(new URL(input.url).pathname);
        return new Response(TEMPLATE, { status: 200, headers: { "content-type": "text/html" } });
      },
    },
  };
}

async function withFetch<T>(
  handler: (input: string | URL | Request) => Promise<Response>,
  run: () => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = handler as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

test("the public page sources use the app styling, textContent and only published data", () => {
  for (const [htmlFile, entry, css] of [
    ["author.html", "/src/public-author-main.ts", "/src/public-pages.css"],
    ["book.html", "/src/public-book-main.ts", "/src/public-pages.css"],
  ]) {
    const html = read(htmlFile);
    assert.match(html, /<div id="app"><\/div>/);
    assert.ok(html.includes(`src="${entry}"`), `${htmlFile} loads ${entry}`);
    assert.ok(html.includes(`href="${css}"`), `${htmlFile} loads ${css}`);
    assert.match(html, /viewport-fit=cover/);
  }
  assert.match(read("vite.web.config.ts"), /author: resolve\(root, "author\.html"\)/);
  assert.match(read("vite.web.config.ts"), /book: resolve\(root, "book\.html"\)/);
  for (const file of ["src/public-author-main.ts", "src/public-book-main.ts"]) {
    const source = read(file);
    assert.doesNotMatch(source, /\.innerHTML\b/, `${file} must use textContent`);
    assert.doesNotMatch(source, /\balert\(|\bconfirm\(|\bprompt\(/, `${file} must not use native dialogs`);
    assert.doesNotMatch(source, /\/v1\/publisher|\/v1\/studio|\/v1\/author\/me|\/v1\/me\//, `${file} must not call author tools`);
    assert.match(source, /textContent|el\(/, `${file} renders with the DOM helpers`);
    assert.match(source, /Loading/, `${file} has a loading state`);
  }
  for (const file of ["src/public-pages.css", "src/studio.css"]) {
    const css = read(file);
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, `${file} has no colour literals`);
  }
  assert.match(read("src/public-author-main.ts"), /\/api\/v1\/authors\//);
  assert.match(read("src/public-book-main.ts"), /\/api\/v1\/books\//);
  assert.match(read("src/public-book-main.ts"), /Free sample/);
});

test("a public author page gets the author name, bio, social tags and the author template", async () => {
  const author = {
    slug: "ada-writer",
    display_name: 'Ada <script>alert(1)</script> & "Writer"',
    bio: "A bio with <b>markup</b> & ampersands that must be escaped.",
    website_url: "https://example.com",
    pen_names: [{ name: "Ada", slug: "ada", bio: "", is_default: true }],
  };
  const books = [{ id: "pb_1", title: "First Book", cover_url: "/api/v1/store/books/pb_1/cover", work_slug: "first-book" }];
  const called: string[] = [];
  const assets: string[] = [];
  await withFetch(
    async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      called.push(url);
      if (url === `${WORKER}/v1/authors/ada-writer`) {
        return new Response(JSON.stringify({ author }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === `${WORKER}/v1/authors/ada-writer/books`) {
        return new Response(JSON.stringify({ slug: "ada-writer", books }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    },
    async () => {
      const answer = await pagesWorker.fetch(new Request(`${site}/authors/ada-writer`), htmlEnv(assets));
      assert.equal(answer.status, 200);
      assert.equal(answer.headers.get("content-type"), "text/html; charset=utf-8");
      assert.match(answer.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
      assert.equal(answer.headers.get("x-frame-options"), "DENY");
      assert.deepEqual(assets, ["/author.html"]);
      assert.deepEqual(called, [`${WORKER}/v1/authors/ada-writer`, `${WORKER}/v1/authors/ada-writer/books`]);
      const html = await answer.text();
      assert.match(html, /<title>Ada &lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;Writer&quot; - Lumcroft<\/title>/);
      assert.match(html, /property="og:title" content="Ada &lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;Writer&quot;"/);
      assert.match(html, /property="og:description" content="A bio with &lt;b&gt;markup&lt;\/b&gt; &amp; ampersands that must be escaped\."/);
      assert.match(html, /property="og:url" content="https:\/\/lumcroft\.pages\.dev\/authors\/ada-writer"/);
      assert.match(html, /rel="canonical" href="https:\/\/lumcroft\.pages\.dev\/authors\/ada-writer"/);
      assert.match(html, /property="og:image" content="https:\/\/lumcroft\.pages\.dev\/api\/v1\/store\/books\/pb_1\/cover"/);
      assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
      assert.doesNotMatch(html, /Old title|Old description/);
      assert.doesNotMatch(html, /name="robots" content="noindex"/);
    },
  );
});

test("a public book page gets the book title, author, description and the book template", async () => {
  const book = {
    id: "pb_2",
    work_slug: "a-book",
    title: 'A <Book> & "More"',
    author: "Ada Writer",
    description: "A short description for previews.",
    cover_url: "/api/v1/store/books/pb_2/cover",
    price_pence: 499,
    is_free: false,
  };
  const called: string[] = [];
  const assets: string[] = [];
  await withFetch(
    async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      called.push(url);
      if (url === `${WORKER}/v1/books/a-book`) {
        return new Response(JSON.stringify({ book }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    },
    async () => {
      const answer = await pagesWorker.fetch(new Request(`${site}/books/a-book`), htmlEnv(assets));
      assert.equal(answer.status, 200);
      assert.deepEqual(assets, ["/book.html"]);
      assert.deepEqual(called, [`${WORKER}/v1/books/a-book`]);
      const html = await answer.text();
      assert.match(html, /<title>A &lt;Book&gt; &amp; &quot;More&quot; by Ada Writer - Lumcroft<\/title>/);
      assert.match(html, /property="og:title" content="A &lt;Book&gt; &amp; &quot;More&quot;"/);
      assert.match(html, /property="book:author" content="Ada Writer"/);
      assert.match(html, /property="og:description" content="A short description for previews\."/);
      assert.match(html, /property="og:image" content="https:\/\/lumcroft\.pages\.dev\/api\/v1\/store\/books\/pb_2\/cover"/);
      assert.match(html, /property="og:url" content="https:\/\/lumcroft\.pages\.dev\/books\/a-book"/);
      assert.doesNotMatch(html, /Old title|Old description/);
      assert.equal((html.match(/property="og:title"/g) ?? []).length, 1);
    },
  );
});

test("unknown or unpublished author and book pages answer 404 with noindex", async () => {
  for (const [path, template, title] of [
    ["/authors/not-here", "/author.html", "Author not found - Lumcroft"],
    ["/books/not-here", "/book.html", "Book not found - Lumcroft"],
  ] as const) {
    const assets: string[] = [];
    await withFetch(
      async () => new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } }),
      async () => {
        const answer = await pagesWorker.fetch(new Request(`${site}${path}`), htmlEnv(assets));
        assert.equal(answer.status, 404, path);
        assert.equal(answer.headers.get("x-robots-tag"), "noindex", path);
        assert.equal(answer.headers.get("cache-control"), "no-store", path);
        assert.deepEqual(assets, [template], path);
        const html = await answer.text();
        assert.match(html, new RegExp(`<title>${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}<\\/title>`));
        assert.match(html, /name="robots" content="noindex"/);
        assert.doesNotMatch(html, /property="og:title" content="Old title"/);
      },
    );
  }
});

test("a bad author or book slug is refused before it reaches the Worker", async () => {
  let called = 0;
  await withFetch(
    async () => {
      called += 1;
      return new Response("{}", { status: 200 });
    },
    async () => {
      for (const path of ["/authors/%E0%A4%A", "/authors/a--b", "/books/bad--slug", "/books/a_b"]) {
        const answer = await pagesWorker.fetch(new Request(`${site}${path}`), htmlEnv());
        assert.equal(answer.status, 404, path);
        assert.equal(answer.headers.get("cache-control"), "no-store", path);
      }
      assert.equal(called, 0);
    },
  );
});

test("the share pages and the /api proxy keep their behaviour beside the new public pages", async () => {
  const targets: string[] = [];
  const assets: string[] = [];
  await withFetch(
    async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      targets.push(url);
      return new Response(JSON.stringify({ ok: true, book: { title: "T", author: "A", share_code: "PF7K2M" }, books: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    async () => {
      const share = await pagesWorker.fetch(new Request(`${site}/b/PF7K2M`), htmlEnv(assets));
      assert.equal(share.status, 200);
      assert.deepEqual(assets, ["/index.html"]);
      const api = await pagesWorker.fetch(new Request(`${site}/api/v1/shelf`), htmlEnv());
      assert.equal(api.status, 200);
    },
  );
  assert.deepEqual(targets, [`${WORKER}/v1/share/PF7K2M`, `${WORKER}/v1/shelf`]);
});
