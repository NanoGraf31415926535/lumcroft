// Where sign in sends a visitor, and that the legacy shelf is never a dead end.

import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDom } from "./fake-dom.ts";

const dom = installFakeDom();
const { APP_LIBRARY_PATH, postSignInTarget, safeNextPath, signInHref } = await import(
  "../src/post-signin.ts"
);

test("sign in lands in the app library by default", () => {
  assert.equal(postSignInTarget(""), APP_LIBRARY_PATH);
  assert.equal(postSignInTarget("?create=1"), APP_LIBRARY_PATH);
  assert.equal(postSignInTarget("?next=%2Fshelf.html"), APP_LIBRARY_PATH);
  assert.equal(postSignInTarget("?next=%2Fsignin.html"), APP_LIBRARY_PATH);
});

test("a safe next path returns to an app page or share book", () => {
  assert.equal(postSignInTarget("?next=%2F%3Fpage%3Dlibrary"), "/?page=library");
  assert.equal(postSignInTarget("?next=%2Fb%2FPF7K2M"), "/b/PF7K2M");
  assert.equal(safeNextPath("//evil.example/"), null);
  assert.equal(safeNextPath("https://evil.example/"), null);
  assert.equal(safeNextPath("/\\evil.example"), null);
  assert.equal(signInHref({ next: "/b/PF7K2M" }), "/signin.html?next=%2Fb%2FPF7K2M");
  assert.equal(signInHref({ create: true }), "/signin.html?create=1");
});

test("the legacy shelf offers the app, clickable books and no public footer", async () => {
  dom.document.reset();
  dom.window.location.pathname = "/shelf.html";
  dom.window.location.search = "";
  const root = dom.document.createElement("div");
  root.id = "app";
  dom.document.body.append(root);

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "/api/v1/auth/me") {
      return new Response(
        JSON.stringify({ signed_in: true, user: { id: "u1", email: "reader@example.com" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url === "/api/v1/shelf") {
      return new Response(
        JSON.stringify({
          books: [
            { id: "/store-book/one.epub", title: "First Book", author: "A. Writer", format: "epub" },
            { id: "/store-book/two.pdf", title: "Second Book", author: null, format: "pdf" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({}), { status: 404, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await import("../src/shelf-main.ts");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(root.tags("HEADER").length, 1);
    assert.equal(root.tags("FOOTER").length, 0);
    const open = root.tags("A").find((link) => link.textContent.trim() === "Open the app");
    assert.ok(open, "the legacy shelf has an Open the app link");
    assert.equal(open.href, "/?page=library");
    const books = root.withClass("shelf-book-link");
    assert.equal(books.length, 2);
    assert.equal(books[0]?.href, "/?page=library&open=%2Fstore-book%2Fone.epub");
    assert.equal(books[1]?.href, "/?page=library&open=%2Fstore-book%2Ftwo.pdf");
    assert.match(root.textContent, /2 books in your account/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
