// The public copy: the reader is free, and the store has free public domain
// books and books from writers, some free and some priced. No page says that
// every book or the whole store is free.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { installFakeDom } from "./fake-dom.ts";

installFakeDom();
const { landingPage } = await import("../src/site/landing.ts");
const { SITE } = await import("../src/site-info.ts");

const clean = (text: string): string => text.replace(/\s+/g, " ").trim();
const read = (path: string): string => readFileSync(path, "utf8");

const OLD_CLAIMS = [
  "Every book is free",
  "A store of free books",
  "Free store books from four sources",
  "Every feature is free",
  "it is free, and it stays free",
  "with free books and your own files",
  "Start reading free",
  "Free books",
  "free books in the store",
  "lists books that are free to read",
];

test("the landing page no longer says every book or the whole store is free", () => {
  const page = landingPage();
  const text = clean(page.textContent);
  for (const old of OLD_CLAIMS) {
    assert.equal(text.includes(old), false, `landing still says: ${old}`);
  }
  assert.match(text, /Pagefold is free and open source\. The reader and all its features are free, with no tiers, no trial and no adverts\./);
  assert.match(
    text,
    /free public domain books from Standard Ebooks, Project Gutenberg, Internet Archive and Ebooks libres et gratuits/,
  );
  assert.match(text, /Writers can also publish their own books\./);
  assert.match(text, /Some are free and some have a price set by the writer\./);

  const storeLine = clean(page.querySelector(".store-line")?.textContent ?? "");
  assert.equal(storeLine.includes("\u2014"), false, "the store line has no em dash");
  assert.match(storeLine, /Some books are free and some have a price set by the writer\./);

  const actions = [...page.querySelectorAll<HTMLAnchorElement>("a.site-button")].map((link) => ({
    label: clean(link.textContent ?? ""),
    href: link.getAttribute("href"),
  }));
  assert.deepEqual(actions[0], { label: "Start reading", href: SITE.create });
  assert.ok(actions.some((link) => link.label === "Sign in" && link.href === SITE.signIn));
});

test("store, help, developer page and web meta tags carry the same plain copy", () => {
  const sources = [
    "src/site/landing.ts",
    "src/store.ts",
    "src/store.css",
    "src/types.ts",
    "src/site/developer.ts",
    "src/pages/home.ts",
    "src/pages/library.ts",
    "src/manual.json",
    "src-tauri/src/lib.rs",
    "../../crates/pagefold-catalog/src/lib.rs",
    "web.html",
  ];
  for (const path of sources) {
    const source = read(path);
    for (const old of OLD_CLAIMS) {
      assert.equal(source.includes(old), false, `${path} still says: ${old}`);
    }
  }
  assert.match(read("src/store.ts"), /Some are free and some have a price set by the writer\./);
  assert.match(read("src/site/developer.ts"), /Some are free and some have a price set by the writer\./);
  assert.match(read("src/manual.json"), /Some are free and some have a price set by the writer\./);
  assert.match(read("web.html"), /free public domain books and books from writers/);
  assert.match(read("src-tauri/src/lib.rs"), /Public domain books/);
  assert.match(read("../../crates/pagefold-catalog/src/lib.rs"), /Public domain books/);
});
