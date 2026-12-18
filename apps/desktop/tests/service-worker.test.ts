// The service worker keeps static assets only. It never answers an account
// API call, a request with credentials, or a request with an authorization
// header, because those answers belong to one signed in account.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const origin = "https://pagefold-23p.pages.dev";

type FetchEventLike = {
  request: Request;
  respondWith: (answer: Promise<Response>) => void;
  waitUntil: (answer: Promise<unknown>) => void;
};

function worker() {
  const listeners = new Map<string, (event: never) => void>();
  const cache = {
    async match() {
      return undefined;
    },
    async put() {},
  };
  const sandbox = {
    URL,
    Request,
    Response,
    Headers,
    fetch: async () => new Response("static asset", { status: 200 }),
    caches: {
      async open() {
        return cache;
      },
      async keys() {
        return [];
      },
      async delete() {
        return true;
      },
    },
    self: {
      location: { origin },
      addEventListener(type: string, listener: (event: never) => void) {
        listeners.set(type, listener);
      },
      async skipWaiting() {},
      clients: { async claim() {} },
    },
  };
  vm.runInNewContext(source, sandbox);
  const fetchListener = listeners.get("fetch");
  assert.ok(fetchListener, "the worker listens for fetch events");

  const handle = async (request: Request) => {
    let handled = false;
    let answer: Promise<Response> | null = null;
    const event: FetchEventLike = {
      request,
      respondWith(value) {
        handled = true;
        answer = value;
      },
      waitUntil() {},
    };
    fetchListener(event as never);
    if (answer) {
      await answer;
    }
    return handled;
  };
  return { handle };
}

test("the service worker never handles /api/ requests", async () => {
  const { handle } = worker();
  for (const path of ["/api", "/api/v1/shelf", "/api/v1/auth/me", "/api/v1/stats"]) {
    assert.equal(
      await handle(new Request(`${origin}${path}`)),
      false,
      `${path} must reach the network`,
    );
    assert.equal(
      await handle(new Request(`${origin}${path}`, { credentials: "include" })),
      false,
      `${path} with credentials must reach the network`,
    );
  }
});

test("the service worker never handles credentialed or authorized requests", async () => {
  const { handle } = worker();
  assert.equal(
    await handle(new Request(`${origin}/assets/app.js`, { credentials: "include" })),
    false,
    "a credentialed request must reach the network",
  );
  assert.equal(
    await handle(
      new Request(`${origin}/assets/app.js`, {
        headers: { authorization: "Bearer example" },
      }),
    ),
    false,
    "a request with an authorization header must reach the network",
  );
  assert.equal(
    await handle(new Request(`${origin}/assets/app.js`)),
    true,
    "a plain static asset is still served by the worker",
  );
});

test("the cache name moved on from the version that cached the account API", () => {
  assert.match(source, /const CACHE = "pagefold-v19";/);
  assert.equal(source.includes("pagefold-v7"), false);
});
