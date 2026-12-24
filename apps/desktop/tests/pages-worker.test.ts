// The Pages worker in front of the shelf Worker: it serves `.html` pages
// without a redirect, and only this site may call `/api` through it.

import assert from "node:assert/strict";
import test from "node:test";

import pagesWorker from "../public/_worker.js";

const site = "https://pagefold-23p.pages.dev";

interface StubEnv {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  PAGEFOLD_PROXY_SECRET?: string;
}

function assertSecurityHeaders(answer: Response): void {
  assert.match(answer.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.equal(answer.headers.get("x-frame-options"), "DENY");
  assert.equal(answer.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(
    answer.headers.get("permissions-policy"),
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  );
  assert.equal(answer.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
  assert.equal(answer.headers.get("x-content-type-options"), "nosniff");
}

function env(seen?: Request[]): StubEnv {
  return {
    ASSETS: {
      async fetch(request: Request) {
        seen?.push(request);
        return new Response("asset", { status: 200 });
      },
    },
  };
}

async function withFetch<T>(
  handler: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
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

test("a request from another site is refused before it reaches the Worker", async () => {
  let forwarded = false;
  await withFetch(
    async () => {
      forwarded = true;
      return new Response("{}", { status: 200 });
    },
    async () => {
      const request = new Request(`${site}/api/v1/shelf`, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: "{}",
      });
      const answer = await pagesWorker.fetch(request, env());
      assert.equal(answer.status, 403);
      assert.equal(answer.headers.get("cache-control"), "no-store");
      assert.equal(forwarded, false);
    },
  );
});

test("this site's own call goes to the Worker with the site as its origin", async () => {
  const calls: { url: string; origin: string | null; method: string }[] = [];
  await withFetch(
    async (input, init) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      calls.push({ url: target, origin: headers.get("origin"), method: init?.method ?? "GET" });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    async () => {
      const request = new Request(`${site}/api/v1/shelf?x=1`, {
        headers: { origin: site },
      });
      const answer = await pagesWorker.fetch(request, env());
      assert.equal(answer.status, 200);
      assert.deepEqual(calls, [
        {
          url: "https://pagefold-fetch.artemsakhnyuk33.workers.dev/v1/shelf?x=1",
          origin: site,
          method: "GET",
        },
      ]);
    },
  );
});

test("the .html address is served as the page itself", async () => {
  const seen: Request[] = [];
  const request = new Request(`${site}/signin.html`);
  const answer = await pagesWorker.fetch(request, env(seen));
  assert.equal(answer.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(new URL(seen[0]!.url).pathname, "/signin");
});

const APP_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Lumcroft</title><meta property="og:title" content="Old title" /><meta name="twitter:card" content="summary" /><meta name="description" content="Old description" /></head><body><div id="app"></div></body></html>`;

function htmlEnv(html = APP_HTML): StubEnv {
  return {
    ASSETS: {
      async fetch() {
        return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
      },
    },
  };
}

test("a published share link gets the book title, Open Graph and Twitter tags", async () => {
  const book = {
    id: "pb_1",
    title: 'A <Book> & "More"',
    author: "Ada Writer",
    description: "A short description for previews.",
    cover_url: "/api/v1/store/books/pb_1/cover",
    share_code: "PF7K2M",
    price_pence: 499,
    is_free: false,
  };
  let called = "";
  await withFetch(
    async (input) => {
      called = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return new Response(JSON.stringify({ book }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    async () => {
      const answer = await pagesWorker.fetch(new Request(`${site}/b/pf7k2m`), htmlEnv());
      assert.equal(answer.status, 200);
      assert.equal(answer.headers.get("content-type"), "text/html; charset=utf-8");
      assertSecurityHeaders(answer);
      assert.equal(called, "https://pagefold-fetch.artemsakhnyuk33.workers.dev/v1/share/PF7K2M");
      const html = await answer.text();
      assert.match(html, /<title>A &lt;Book&gt; &amp; &quot;More&quot;<\/title>/);
      assert.equal((html.match(/property="og:title"/g) ?? []).length, 1, "the old og:title is replaced");
      assert.match(html, /property="og:title" content="A &lt;Book&gt; &amp; &quot;More&quot;"/);
      assert.match(html, /property="og:description" content="A short description for previews\."/);
      assert.match(html, /property="og:image" content="https:\/\/pagefold-23p\.pages\.dev\/api\/v1\/store\/books\/pb_1\/cover"/);
      assert.match(html, /property="og:url" content="https:\/\/pagefold-23p\.pages\.dev\/b\/PF7K2M"/);
      assert.match(html, /property="book:author" content="Ada Writer"/);
      assert.match(html, /name="twitter:card" content="summary_large_image"/);
      assert.match(html, /name="twitter:title" content="A &lt;Book&gt; &amp; &quot;More&quot;"/);
      assert.match(html, /name="twitter:description" content="A short description for previews\."/);
      assert.match(html, /name="twitter:image" content="https:\/\/pagefold-23p\.pages\.dev\/api\/v1\/store\/books\/pb_1\/cover"/);
      assert.match(html, /rel="canonical" href="https:\/\/pagefold-23p\.pages\.dev\/b\/PF7K2M"/);
      assert.doesNotMatch(html, /name="robots" content="noindex"/);
      assert.doesNotMatch(html, /Old title|Old description/);
    },
  );
});

test("a share link without a cover uses the absolute default preview image", async () => {
  const book = {
    id: "pb_2",
    title: "No Cover Book",
    author: "A. Writer",
    description: "",
    cover_url: null,
    share_code: "PF7K2N",
  };
  await withFetch(
    async () =>
      new Response(JSON.stringify({ book }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    async () => {
      const answer = await pagesWorker.fetch(new Request(`${site}/b/PF7K2N`), htmlEnv());
      assert.equal(answer.status, 200);
      const html = await answer.text();
      assert.match(html, /property="og:image" content="https:\/\/pagefold-23p\.pages\.dev\/social\.png"/);
      assert.match(html, /name="twitter:image" content="https:\/\/pagefold-23p\.pages\.dev\/social\.png"/);
      assert.match(html, /property="og:description" content="No Cover Book by A\. Writer on Lumcroft\."/);
    },
  );
});

test("an unknown or unpublished share code gets a 404 with noindex and no book tags", async () => {
  let called = 0;
  await withFetch(
    async () => {
      called += 1;
      return new Response(JSON.stringify({ error: "That share code was not found." }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    },
    async () => {
      const answer = await pagesWorker.fetch(new Request(`${site}/b/ZZZZZZ`), htmlEnv());
      assert.equal(answer.status, 404);
      assert.equal(answer.headers.get("x-robots-tag"), "noindex");
      assert.equal(answer.headers.get("cache-control"), "no-store");
      assertSecurityHeaders(answer);
      const html = await answer.text();
      assert.match(html, /<title>Book not found - Lumcroft<\/title>/);
      assert.match(html, /name="robots" content="noindex"/);
      assert.match(html, /property="og:image" content="https:\/\/pagefold-23p\.pages\.dev\/social\.png"/);
      assert.doesNotMatch(html, /Old title|Old description/);
      assert.equal(called, 1);
    },
  );
});

test("an open-proxy path is refused and never reaches another host", async () => {
  let forwarded = false;
  await withFetch(
    async () => {
      forwarded = true;
      return new Response("{\"headers\":{}}", { status: 200 });
    },
    async () => {
      for (const path of [
        "/api//evil.example/x",
        "/api//httpbin.org/headers",
        "/api/v1/../..//evil.example/x",
        "/api/v1/%2f%2fevil.example/x",
        "/api/",
        "/api",
      ]) {
        const request = new Request(`${site}${path}`, {
          headers: { cookie: "pagefold_session=not-a-real-session", authorization: "Bearer not-real" },
        });
        const answer = await pagesWorker.fetch(request, env());
        assert.equal(forwarded, false, `${path} reached fetch`);
        if (path.startsWith("/api//") || path.includes("%2f") || path === "/api/" || path === "/api") {
          assert.equal(answer.status, 404, path);
        }
      }
    },
  );
});

test("the health path still goes to the fixed Worker origin", async () => {
  const targets: string[] = [];
  await withFetch(
    async (input) => {
      targets.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    async () => {
      const answer = await pagesWorker.fetch(new Request(`${site}/api/health`), env());
      assert.equal(answer.status, 200);
      assert.deepEqual(targets, ["https://pagefold-fetch.artemsakhnyuk33.workers.dev/health"]);
    },
  );
});

test("the proxy passes the real client address with a proof and drops a forged copy", async () => {
  const seen: Headers[] = [];
  await withFetch(
    async (_input, init) => {
      seen.push(new Headers(init?.headers));
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    },
    async () => {
      const request = new Request(`${site}/api/v1/shelf`, {
        headers: {
          origin: site,
          "cf-connecting-ip": "203.0.113.7",
          "x-pagefold-client-ip": "198.51.100.1",
          "x-pagefold-proxy": "wrong-secret",
        },
      });
      const answer = await pagesWorker.fetch(request, {
        ...env(),
        PAGEFOLD_PROXY_SECRET: "shared-secret",
      });
      assert.equal(answer.status, 200);
      assert.equal(seen[0]?.get("x-pagefold-client-ip"), "203.0.113.7");
      assert.equal(seen[0]?.get("x-pagefold-proxy"), "shared-secret");
    },
  );
});

test("a malformed or empty share code is a 404 without asking the Worker", async () => {
  let called = 0;
  await withFetch(
    async () => {
      called += 1;
      return new Response("{}", { status: 200 });
    },
    async () => {
      for (const path of ["/b/ABC0EF", "/b/ABCIEF", "/b/", "/b", "/b/TOOLONG"]) {
        const answer = await pagesWorker.fetch(new Request(`${site}${path}`), htmlEnv());
        assert.equal(answer.status, 404, path);
        assert.equal(answer.headers.get("x-robots-tag"), "noindex", path);
        const html = await answer.text();
        assert.match(html, /name="robots" content="noindex"/, path);
        assert.match(html, /<title>Book not found - Lumcroft<\/title>/, path);
      }
    },
  );
  assert.equal(called, 0);
});
