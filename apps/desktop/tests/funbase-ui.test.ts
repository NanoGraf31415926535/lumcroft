// Funbase frontend: the public page at /f/<slug>, the Author Studio fanbase
// tab, the fanbase tab on the author page, the link on the book page, the
// admin moderation area, the Terms and Privacy sections, and the Pages worker
// route for /f/<slug>. These are source checks; the Worker suite tests every
// endpoint against Postgres.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import pagesWorker from "../public/_worker.js";

const app = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string): string => readFileSync(join(app, path), "utf8");
const site = "https://lumcroft.pages.dev";
const WORKER = "https://pagefold-fetch.artemsakhnyuk33.workers.dev";

test("the fanbase page has a real address, styling, no markup writes and no uploads", () => {
  const html = read("funbase.html");
  assert.match(html, /<div id="app"><\/div>/);
  assert.ok(html.includes('src="/src/public-funbase-main.ts"'));
  assert.ok(html.includes('href="/src/public-pages.css"'));
  assert.ok(html.includes('href="/src/leather.css"'));
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /html\.is-booting body\{visibility:hidden\}/);
  assert.match(read("vite.web.config.ts"), /funbase: resolve\(root, "funbase\.html"\)/);

  const source = read("src/public-funbase-main.ts");
  assert.doesNotMatch(source, /\.innerHTML\b/);
  assert.doesNotMatch(source, /\binsertAdjacentHTML\b|\bdocument\.write\b/);
  assert.doesNotMatch(source, /\balert\(|\bconfirm\(|\bprompt\(/);
  assert.doesNotMatch(source, /type\s*=\s*"file"|type=file|FormData|multipart/i, "fanbases have no uploads");
  assert.doesNotMatch(source, /\/v1\/publisher|\/v1\/studio|\/v1\/author\/me/);
  for (const route of [
    "/v1/funbase/public/",
    "/v1/funbase/join",
    "/v1/funbase/posts",
    "/v1/funbase/queue",
    "/v1/funbase/ban",
    "/v1/auth/email/verify/request",
    "/v1/auth/email/verify/confirm",
    "/react",
    "/report",
    "/moderate",
  ]) {
    assert.ok(source.includes(route), `the fanbase page calls ${route}`);
  }
  for (const words of ["Author fanbase", "Author post", "Join fanbase", "Leave fanbase", "Waiting for review", "like", "love", "spam", "abuse", "nudity", "other", "Review queue", "Sign in to join"]) {
    assert.ok(source.toLowerCase().includes(words.toLowerCase()), `the fanbase page has ${words}`);
  }
  const css = read("src/public-pages.css");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "public-pages.css has no colour literals");
  assert.match(css, /\.funbase-comment\.is-reply/);
  assert.match(css, /@media \(max-width: 640px\)/);
});

test("Author Studio has a fanbase tab that creates and edits the author's own fanbase", () => {
  const source = read("src/studio-main.ts");
  assert.ok(source.includes('["fanbase", "Fanbase"]'), "Studio lists the Fanbase tab");
  assert.match(source, /renderFanbase/);
  const tab = read("src/studio/fanbase.ts");
  for (const needed of ["funbaseMine", "saveFanbase", "Create fanbase", "Save fanbase", "Open public page", "Short description", "Public address", "One fanbase per author"]) {
    assert.ok(tab.includes(needed), `the fanbase tab has ${needed}`);
  }
  assert.doesNotMatch(tab, /\.innerHTML\b|\balert\(|\bconfirm\(|\bprompt\(/);
  const api = read("src/studio/api.ts");
  assert.ok(api.includes("/v1/funbase/mine"));
  assert.ok(api.includes("/v1/funbase/save"));
});

test("the author page has a fanbase tab and the book page has a fanbase link", () => {
  const author = read("src/public-author-main.ts");
  assert.ok(author.includes("/api/v1/funbase/author/"));
  assert.ok(author.includes("Open the fanbase"));
  assert.ok(author.includes("fanbase-tab"));
  const book = read("src/public-book-main.ts");
  assert.ok(book.includes("Author fanbase"));
  assert.ok(book.includes("loadFanbaseLink"));
  assert.ok(book.includes("/api/v1/funbase/author/"));
  assert.doesNotMatch(author, /\.innerHTML\b|\balert\(|\bconfirm\(|\bprompt\(/);
  assert.doesNotMatch(book, /\.innerHTML\b|\balert\(|\bconfirm\(|\bprompt\(/);
});

test("the admin area lists fanbase reports with hide, delete, dismiss and account ban actions", () => {
  const source = read("src/admin-main.ts");
  for (const needed of ["/v1/funbase/queue", "/v1/funbase/admin/reports/", "/v1/funbase/admin/lock", "Fanbases", "Hide comment", "Delete comment", "Dismiss report", "Ban account from commenting", "Unlock commenting"]) {
    assert.ok(source.includes(needed), `the admin area has ${needed}`);
  }
  assert.match(source, /funbaseCard\(funbase\)/);
});

test("Terms and Privacy have a user content section for fanbases", () => {
  const terms = read("src/site/terms.ts");
  assert.ok(terms.includes("Fanbases and user content"));
  assert.match(terms, /do not allow image or file uploads/i);
  assert.match(terms, /verified email/i);
  assert.match(terms, /Reports go to the fanbase author and to the Lumcroft admin/i);
  assert.match(terms, /Repeated fanbase bans lock commenting/i);
  const privacy = read("src/site/privacy.ts");
  assert.ok(privacy.includes("Fanbases and comments"));
  assert.match(privacy, /reports you send or receive/i);
  assert.match(privacy, /Rate limits: comment counts are kept per account and per connection address/i);
});

test("the locales keep the new fanbase strings in step", () => {
  const root = join(app, "..", "..");
  const en = JSON.parse(readFileSync(join(root, "locales", "en.json"), "utf8")) as Record<string, string>;
  for (const key of ["Fanbase", "Fanbases", "Find an author fanbase", "Search fanbases", "No fanbases yet", "Load more", "Author fanbase", "Create fanbase", "Save fanbase", "Open the fanbase", "Waiting for review", "Ban account from commenting"]) {
    assert.equal(en[key], key, `en.json has ${key}`);
  }
  const folders = readdirSync(join(root, "locales")).filter((name) => name.endsWith(".json") && name !== "en.json" && name !== "site.json" && name !== "overrides.json");
  assert.ok(folders.length >= 15, "all locale files are present");
  for (const name of folders) {
    const table = JSON.parse(readFileSync(join(root, "locales", name), "utf8")) as Record<string, string>;
    for (const key of ["Fanbase", "Fanbases", "Find an author fanbase", "Author fanbase", "Create fanbase", "Save fanbase"]) {
      assert.ok(typeof table[key] === "string" && table[key].length > 0, `${name} has ${key}`);
    }
  }
});

test("the fanbase directory page lists, searches and links to each fanbase", () => {
  const html = read("funbases.html");
  assert.match(html, /<div id="app"><\/div>/);
  assert.ok(html.includes('src="/src/public-funbases-main.ts"'));
  assert.ok(html.includes('href="/src/public-pages.css"'));
  assert.ok(html.includes('href="/src/leather.css"'));
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /html\.is-booting body\{visibility:hidden\}/);
  assert.match(read("vite.web.config.ts"), /funbases: resolve\(root, "funbases\.html"\)/);

  const source = read("src/public-funbases-main.ts");
  assert.doesNotMatch(source, /\.innerHTML\b/);
  assert.doesNotMatch(source, /\binsertAdjacentHTML\b|\bdocument\.write\b/);
  assert.doesNotMatch(source, /\balert\(|\bconfirm\(|\bprompt\(/);
  assert.doesNotMatch(source, /type\s*=\s*"file"|FormData|multipart/i, "the directory has no uploads");
  assert.doesNotMatch(source, /\/v1\/publisher|\/v1\/studio|\/v1\/author\/me/);
  for (const needed of [
    "/v1/funbase/list",
    'get("q")',
    "history.replaceState",
    "replaceChildren",
    "/f/",
    "/authors/",
    "Loading fanbases",
    "No fanbases yet",
    "Open Author Studio",
    "No fanbases match your search",
    "Clear search",
    "Fanbases",
    "Find an author fanbase",
    "Search fanbases",
    "Latest post",
    "No posts yet",
    "member",
    "post",
    "Load more",
  ]) {
    assert.ok(source.includes(needed), `the directory page has ${needed}`);
  }
  for (const words of ["Fanbases", "Find an author fanbase", "Search fanbases", "No fanbases yet", "Load more"]) {
    assert.ok(source.toLowerCase().includes(words.toLowerCase()), `the directory page has ${words}`);
  }

  const css = read("src/public-pages.css");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "public-pages.css has no colour literals");
  assert.match(css, /\.funbase-directory-grid/);
  assert.match(css, /\.funbase-directory-grid \{[\s\S]*grid-template-columns: 1fr/);
  // The count and the empty state sit in one list column with a small gap,
  // and empty hosts take no room, so the empty state stays close below it.
  assert.match(source, /funbase-directory-list/);
  assert.match(css, /\.funbase-directory-list \{[\s\S]*gap: var\(--space-lg\)/);
  assert.match(css, /\.funbase-directory-grid:empty,\s*\.funbase-directory-state:empty,\s*\.funbase-directory-more:empty \{\s*display: none;/);
  assert.match(css, /\.funbase-directory-empty \{[\s\S]*padding: 0;/);

  const info = read("src/site-info.ts");
  assert.match(info, /fanbases: "\/funbases\.html"/);
  const frame = read("src/site/frame.ts");
  assert.match(frame, /navLink\("Fanbases", SITE\.fanbases, active === "fanbases"\)/);
  assert.match(frame, /label: "Fanbases", href: SITE\.fanbases/);
  assert.match(read("src/app-footer.ts"), /label: "Fanbases", href: SITE\.fanbases/);
  assert.match(frame, /\| "fanbases"/);
  assert.ok(read("public/sitemap.xml").includes("https://lumcroft.pages.dev/funbases.html"));
});

interface StubEnv {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
}

const TEMPLATE = `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Old title</title><meta property="og:title" content="Old title" /></head><body><div id="app"></div></body></html>`;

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

test("the Pages worker serves /f/<slug> with the fanbase template, title and social tags", async () => {
  const assets: string[] = [];
  const called: string[] = [];
  await withFetch(
    async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      called.push(url);
      return new Response(
        JSON.stringify({
          fanbase: { slug: "ada-room", name: "Ada <Room> & \"More\"", description: "Notes from the desk." },
          author: { slug: "ada-writer", display_name: "Ada Writer" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
    async () => {
      const answer = await pagesWorker.fetch(new Request(`${site}/f/ada-room`), htmlEnv(assets));
      assert.equal(answer.status, 200);
      assert.deepEqual(assets, ["/funbase.html"]);
      assert.deepEqual(called, [`${WORKER}/v1/funbase/public/ada-room`]);
      const html = await answer.text();
      assert.match(html, /<title>Ada &lt;Room&gt; &amp; &quot;More&quot; - Lumcroft<\/title>/);
      assert.match(html, /property="og:title" content="Ada &lt;Room&gt; &amp; &quot;More&quot;"/);
      assert.match(html, /property="og:description" content="Notes from the desk\."/);
      assert.match(html, /property="og:url" content="https:\/\/lumcroft\.pages\.dev\/f\/ada-room"/);
      assert.doesNotMatch(html, /Old title/);
    },
  );
});

test("an unknown fanbase answers 404 with noindex and a bad slug never reaches the Worker", async () => {
  const assets: string[] = [];
  await withFetch(
    async () => new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } }),
    async () => {
      const answer = await pagesWorker.fetch(new Request(`${site}/f/not-here`), htmlEnv(assets));
      assert.equal(answer.status, 404);
      assert.equal(answer.headers.get("x-robots-tag"), "noindex");
      assert.deepEqual(assets, ["/funbase.html"]);
      const html = await answer.text();
      assert.match(html, /<title>Fanbase not found - Lumcroft<\/title>/);
      assert.match(html, /name="robots" content="noindex"/);
    },
  );
  let called = 0;
  await withFetch(
    async () => {
      called += 1;
      return new Response("{}", { status: 200 });
    },
    async () => {
      for (const path of ["/f/%E0%A4%A", "/f/a--b", "/f/a_b"]) {
        const answer = await pagesWorker.fetch(new Request(`${site}${path}`), htmlEnv());
        assert.equal(answer.status, 404, path);
      }
      assert.equal(called, 0);
    },
  );
});
