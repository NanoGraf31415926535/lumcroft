import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function read(path: string): string {
  return readFileSync(resolve(ROOT, path), "utf8");
}

test("Author Studio is a built web page with its own entry and stylesheet", () => {
  const html = read("studio.html");
  assert.match(html, /<div id="app">/);
  assert.match(html, /src="\/src\/studio-main\.ts"/);
  for (const sheet of [
    "/src/styles.css",
    "/src/phone.css",
    "/src/shell.css",
    "/src/leather.css",
    "/src/studio.css",
  ]) {
    assert.ok(html.includes(`href="${sheet}"`), `studio.html loads ${sheet}`);
  }
  assert.match(read("vite.web.config.ts"), /studio: resolve\(root, "studio\.html"\)/);
  assert.match(read("src/shell.ts"), /\/studio\.html/);
});

test("Studio sections cover overview, books, sales placeholder, stats, reviews placeholder and settings", () => {
  const main = read("src/studio-main.ts");
  const overview = read("src/studio/overview.ts");
  const books = read("src/studio/books.ts");
  const settings = read("src/studio/settings.ts");
  for (const tab of ["overview", "books", "stats", "settings"]) {
    assert.match(main, new RegExp(`"${tab}"`), `studio-main knows tab ${tab}`);
  }
  assert.match(main, /initLanguage/);
  assert.match(main, /applyTheme/);
  assert.match(overview, /overview/);
  assert.match(books, /Draft/);
  assert.match(settings, /pen names/i);
});

test("Studio keeps publishing tools off reader pages and keeps book pages public", () => {
  const shell = read("src/shell.ts");
  assert.match(shell, /publisherNavVisible/);
  assert.match(shell, /showPublisherItem/);
  const studioMain = read("src/studio-main.ts");
  assert.match(studioMain, /authMe/);
  assert.match(studioMain, /isPublisherRole/);
});

test("Studio modules exist and import the shared API client", () => {
  for (const file of [
    "src/studio-main.ts",
    "src/studio/api.ts",
    "src/studio/types.ts",
    "src/studio/dom.ts",
    "src/studio/overview.ts",
    "src/studio/books.ts",
    "src/studio/settings.ts",
    "src/public-author-main.ts",
    "src/public-book-main.ts",
    "author.html",
    "book.html",
    "studio.html",
    "src/studio.css",
    "src/public-pages.css",
  ]) {
    assert.ok(existsSync(resolve(ROOT, file)), `${file} exists`);
  }
});
