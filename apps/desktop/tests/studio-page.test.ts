// Author Studio page: it is built with the web app, loads the Studio entry,
// uses only the app's own styling and calls the Studio API. Readers get no
// author tools.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string): string => readFileSync(join(app, path), "utf8");

function studioSources(): string {
  const folder = join(app, "src", "studio");
  const files = readdirSync(folder).filter((name) => name.endsWith(".ts")).sort();
  return [read("src/studio-main.ts"), ...files.map((name) => readFileSync(join(folder, name), "utf8"))].join("\n");
}

test("Author Studio is a built web page with its own entry and stylesheet", () => {
  const html = read("studio.html");
  assert.match(html, /<div id="app"><\/div>/);
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /src="\/src\/studio-main\.ts"/);
  assert.match(html, /href="\/src\/studio\.css"/);
  assert.match(html, /name="robots" content="noindex"/);
  for (const sheet of ["/src/styles.css", "/src/shell.css", "/src/leather.css", "/src/rtl.css", "/src/studio.css"]) {
    assert.ok(html.includes(`href="${sheet}"`), `studio.html loads ${sheet}`);
  }
  assert.match(read("vite.web.config.ts"), /studio: resolve\(root, "studio\.html"\)/);
  assert.match(read("src/shell.ts"), /\/studio\.html/);
});

test("Studio sections cover overview, books, sales, stats, reviews placeholder and settings", () => {
  const source = studioSources();
  for (const label of ["Overview", "Books", "Sales", "Stats", "Reviews", "Settings"]) {
    assert.ok(source.includes(label), `Studio has the ${label} section`);
  }
  assert.match(source, /Author Studio/);
  assert.match(source, /getEarnings\(\)/);
  assert.match(source, /No paid sales yet/);
  assert.match(source, /Simulation — no real money/);
  assert.match(source, /Stripe Connect/);
  assert.match(source, /No review tools yet/);
  assert.match(source, /Public author page/);
  assert.match(source, /Pen names/);
  assert.match(source, /Consent history/);
  assert.match(source, /Export your account/);
  assert.match(source, /Request removal/);
  assert.match(source, /Free sample/);
  assert.match(source, /first chapter/i);
  assert.match(source, /Send for review/);
  assert.match(source, /Unpublish/);
});

test("Studio hides author tools from readers and signed out visitors", () => {
  const source = studioSources();
  assert.match(source, /Sign in to open Author Studio/);
  assert.match(source, /Author Studio is for publishers/);
  assert.match(source, /This account is a reader account/);
  // The page relies on the server's 401 and 403 answers.
  assert.match(source, /error\.status === 401/);
  assert.match(source, /error\.status === 403/);
  // Read only after the server has answered.
  assert.match(source, /studioMe\(\)/);
  assert.match(source, /studioOverview\(\)/);
});

test("Studio calls the P1 author, publishing, pricing, export, removal and series routes", () => {
  const source = studioSources();
  for (const route of [
    "/v1/publisher/me",
    "/v1/publisher/terms",
    "/v1/studio/overview",
    "/v1/author/me",
    "/v1/author/profile",
    "/v1/author/pen-names",
    "/v1/publisher/books",
    "/pricing",
    "/export",
    "/removal",
    "/submit",
    "/unpublish",
    "/v1/me/export",
    "/v1/author/series",
  ]) {
    assert.ok(source.includes(route), `Studio calls ${route}`);
  }
  assert.match(source, /sample_type/);
  assert.match(source, /sale_price_pence/);
  assert.match(source, /pen_name_id/);
  assert.match(source, /validation_status/);
  assert.match(source, /work_ids/);
});

test("Studio uses textContent and the app's styling, with no native dialogs or colour literals", () => {
  const source = studioSources();
  assert.doesNotMatch(source, /\.innerHTML\b/);
  assert.doesNotMatch(source, /\balert\(|\bconfirm\(|\bprompt\(/);
  assert.doesNotMatch(source, /window\.open\(/);
  assert.doesNotMatch(source, /<dialog/);
  const css = read("src/studio.css");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(css, /rgba?\(|hsla?\(/);
  assert.match(css, /var\(--/);
  assert.match(css, /@media \(max-width: 760px\)/);
  assert.match(read("studio.html"), /href="\/src\/leather\.css"/);
});

test("Studio calls the P2 earnings, transactions, statements and simulation routes", () => {
  const source = studioSources();
  for (const route of [
    "/v1/publisher/earnings",
    "/v1/publisher/earnings/transactions",
    "/v1/publisher/statements",
    "/v1/sim/summary",
  ]) {
    assert.ok(source.includes(route), `Studio calls ${route}`);
  }
  assert.match(source, /pending_pence/);
  assert.match(source, /author_share_pence/);
  assert.match(source, /provider_reference/);
});

test("Publisher page header and public Publish page get an Author Studio button", () => {
  const html = read("publisher.html");
  assert.match(html, /src="\/src\/studio-links\.ts"/);
  const links = read("src/studio-links.ts");
  assert.match(links, /\/studio\.html/);
  assert.match(links, /Author Studio/);
  assert.match(links, /\.publisher-public \.hero-actions/);
  assert.match(links, /\.pub-controls/);
  assert.match(links, /MutationObserver/);
  assert.doesNotMatch(links, /\.innerHTML\b/);
});

test("Studio page shows loading, empty, error and retry states", () => {
  const source = studioSources();
  assert.match(source, /loadingState\("Author Studio"\)/);
  assert.match(source, /Try again/);
  assert.match(source, /No books yet/);
  assert.match(source, /No removal requests/);
  assert.match(source, /No series yet/);
  assert.match(source, /setAttribute\("role", "alert"\)/);
});
