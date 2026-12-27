// The public copy: the reader is free, and the store has free public domain
// books and books from writers, some free and some priced. No page says that
// every book or the whole store is free.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { installFakeDom } from "./fake-dom.ts";

installFakeDom();
const { landingPage } = await import("../src/site/landing.ts");
const { developerPage } = await import("../src/site/developer.ts");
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
  assert.match(text, /Lumcroft is free and open source\. The reader and all its features are free, with no tiers, no trial and no adverts\./);
  assert.match(
    text,
    /Free public-domain classics from Standard Ebooks, Project Gutenberg and Internet Archive/,
  );
  assert.equal(text.includes("Ebooks libres"), false, "the landing names a source that is not in the bundled store");
  assert.match(text, /Free public-domain classics and some priced books from writers\./);
  assert.match(text, /Some are free and some have a price set by the writer\./);
  assert.match(text, /An account is required to use the reader and the store\./);
  assert.match(text, /An account is needed to prevent abuse and keep your shelf\./);
  assert.match(
    text,
    /Store books and saved pages open on every device\. Your own EPUB or PDF stays on the device where you opened it\. Lumcroft needs a connection to open your shelf and save notes\./,
  );
  assert.match(
    text,
    /EPUB, PDF, DOCX, Markdown, HTML, plain text and comics in the core; EPUB and PDF in the browser\./,
  );
  assert.match(text, /Ask AI about the open book\. No setup needed\./);
  assert.match(text, /Library borrowing is not connected yet\./);
  assert.match(text, /translated text goes to a translation service/i);
  assert.match(text, /dictionaryapi\.dev/);
  assert.match(text, /Reddit comments load only when/i);
  assert.equal(text.includes("The same books open on every device"), false);
  assert.equal(text.includes("Terminal reader"), false, "the terminal is no longer in the feature grid");

  const storeLine = clean(page.querySelector(".store-line")?.textContent ?? "");
  assert.equal(storeLine.includes("\u2014"), false, "the store line has no em dash");
  assert.match(storeLine, /Some books are free and some have a price set by the writer\./);

  const actions = [...page.querySelectorAll<HTMLAnchorElement>("a.site-button")].map((link) => ({
    label: clean(link.textContent ?? ""),
    href: link.getAttribute("href"),
  }));
  assert.deepEqual(actions[0], { label: "Create a free account to read", href: SITE.create });
  assert.ok(actions.some((link) => link.label === "Sign in" && link.href === SITE.signIn));
  assert.ok(actions.some((link) => link.label === "See books in the store" && link.href === "#store"));
  assert.ok(
    actions.some((link) => link.label === "Open @lumcroft_shelf_bot" && link.href === "https://t.me/lumcroft_shelf_bot"),
    "the landing page has no Read in Telegram button for the shelf bot",
  );
  assert.match(text, /Sign in to open the full store\./);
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
    "../../crates/lumcroft-catalog/src/lib.rs",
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
  const developerText = clean(developerPage().textContent);
  assert.match(
    developerText,
    /EPUB, PDF, DOCX, Markdown, HTML, plain text and comics in the core; EPUB and PDF in the browser\./,
  );
  assert.match(
    developerText,
    /Store books and saved pages open on every device\. Your own EPUB or PDF stays on the device where you opened it\. Lumcroft needs a connection to open your shelf and save notes\./,
  );
  assert.match(read("src/store.ts"), /Standard Ebooks, Project Gutenberg and Internet Archive/);
  assert.equal(read("src/store.ts").includes("Ebooks libres"), false);
  assert.match(read("src-tauri/src/lib.rs"), /Public domain books/);
  assert.match(read("../../crates/lumcroft-catalog/src/lib.rs"), /Public domain books/);
});
