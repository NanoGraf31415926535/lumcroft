// A signed out visitor on the legacy shelf page gets a way to sign in.

import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDom } from "./fake-dom.ts";

const dom = installFakeDom();
dom.document.reset();
dom.window.location.pathname = "/shelf.html";
const root = dom.document.createElement("div");
root.id = "app";
dom.document.body.append(root);

const realFetch = globalThis.fetch;
globalThis.fetch = (async () =>
  new Response(JSON.stringify({ signed_in: false }), {
    status: 401,
    headers: { "content-type": "application/json" },
  })) as typeof fetch;

try {
  await import("../src/shelf-main.ts");
  await new Promise((resolve) => setTimeout(resolve, 30));
  test("the signed out shelf shows a sign in link and no public footer", () => {
    assert.equal(root.tags("HEADER").length, 1);
    assert.equal(root.tags("FOOTER").length, 0);
    const signIn = root.tags("A").find((link) => link.textContent.trim() === "Sign in");
    assert.ok(signIn, "the signed out shelf has a Sign in link");
    assert.equal(signIn.href, "/signin.html");
    assert.match(root.textContent, /Sign in to see the books on your shelf/);
  });
} finally {
  globalThis.fetch = realFetch;
}
