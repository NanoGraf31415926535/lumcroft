// The Pages worker in front of the shelf Worker: it serves `.html` pages
// without a redirect, and only this site may call `/api` through it.

import assert from "node:assert/strict";
import test from "node:test";

import pagesWorker from "../public/_worker.js";

const site = "https://pagefold-23p.pages.dev";

interface StubEnv {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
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
