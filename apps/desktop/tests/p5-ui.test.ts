// P5 community pages: the public book page reviews, the author page updates
// and follow button, the community page, the report page, and the report and
// rules links in both footers. These are source checks; the behaviour of every
// endpoint is tested against Postgres in the Worker suite.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string): string => readFileSync(join(app, path), "utf8");

test("community and report pages have a real address, styling and textContent only", () => {
  for (const [htmlFile, entry] of [
    ["community.html", "/src/community-main.ts"],
    ["report.html", "/src/report-main.ts"],
  ]) {
    const html = read(htmlFile);
    assert.match(html, /<div id="app"><\/div>/);
    assert.ok(html.includes(`src="${entry}"`), `${htmlFile} loads ${entry}`);
    assert.ok(html.includes('href="/src/public-pages.css"'), `${htmlFile} loads the public page styling`);
    assert.match(html, /viewport-fit=cover/);
  }
  const vite = read("vite.web.config.ts");
  assert.match(vite, /community: resolve\(root, "community\.html"\)/);
  assert.match(vite, /report: resolve\(root, "report\.html"\)/);

  for (const file of [
    "src/community-main.ts",
    "src/report-main.ts",
    "src/public-book-main.ts",
    "src/public-author-main.ts",
  ]) {
    const source = read(file);
    assert.doesNotMatch(source, /\.innerHTML\b/, `${file} must use textContent`);
    assert.doesNotMatch(source, /\balert\(|\bconfirm\(|\bprompt\(/, `${file} must not use native dialogs`);
    assert.doesNotMatch(source, /\binsertAdjacentHTML\b|\bdocument\.write\b/, `${file} must not write markup`);
    assert.match(source, /textContent|el\(/, `${file} renders with the DOM helpers`);
  }
});

test("both footers carry the community, rules and report links", () => {
  const info = read("src/site-info.ts");
  assert.match(info, /community: "\/community\.html"/);
  assert.match(info, /rules: "\/community\.html#rules"/);
  assert.match(info, /report: "\/report\.html"/);
  assert.match(info, /rightsEmail: "rights@pagefold\.app"/);

  for (const file of ["src/site/frame.ts", "src/app-footer.ts"]) {
    const source = read(file);
    assert.match(source, /label: "Community", href: SITE\.community/, `${file} has the community link`);
    assert.match(source, /label: "Community rules", href: SITE\.rules/, `${file} has the rules link`);
    assert.match(
      source,
      /label: "Report abuse or copyright", href: SITE\.report/,
      `${file} has the report link`,
    );
  }
});

test("the public book page has reviews, the bought mark, author reply, comments and report links", () => {
  const source = read("src/public-book-main.ts");
  assert.match(source, /\/api\/v1\/community\/reviews/);
  assert.match(source, /Bought it/);
  assert.match(source, /\/comments`/);
  assert.match(source, /\/reply`/);
  assert.match(source, /The author replied/);
  assert.match(source, /Report this review/);
  assert.match(source, /Report abuse or copyright on this book/);
  assert.match(source, /report\.html\?/);
  assert.match(source, /needs_consent/);
  assert.match(source, /\/community\.html#rules/);
  assert.match(source, /bought_it/);
  // The page never computes the bought mark itself; it shows the Worker's value.
  assert.match(source, /review\.bought_it/);
});

test("the public author page has updates, follow and the approved author note", () => {
  const source = read("src/public-author-main.ts");
  assert.match(source, /\/community\/authors\/\$\{encodeURIComponent\(author\.slug\)\}\/updates/);
  assert.match(source, /\/v1\/community\/authors\/updates/);
  assert.match(source, /\/v1\/community\/follows/);
  assert.match(source, /"Follow"/);
  assert.match(source, /"Unfollow"/);
  assert.match(source, /Post update/);
  assert.match(source, /Only approved authors can post updates/);
  assert.match(source, /type: "author_update"/);
  assert.match(source, /needs_consent/);
});

test("the community page covers rules consent, profile privacy, lists, clubs, feed and moderation", () => {
  const source = read("src/community-main.ts");
  for (const needed of [
    "/v1/community/rules",
    "/v1/community/consent",
    "/v1/community/profile",
    "/v1/community/lists",
    "/lists/shared/",
    "/v1/community/clubs",
    "/clubs/shared/",
    "/join",
    "/leave",
    "/v1/community/feed",
    "/v1/community/follows",
    "/v1/community/authors/updates",
    "/v1/community/moderation/queue",
    "/v1/community/moderation/audit",
  ]) {
    assert.ok(source.includes(needed), `community page calls ${needed}`);
  }
  assert.match(source, /Private by default/);
  assert.match(source, /private by default/i);
  assert.match(source, /Make public/);
  assert.match(source, /Copy share link/);
  assert.match(source, /Copy club link/);
  assert.match(source, /Join code/);
  assert.match(source, /Hide/);
  assert.match(source, /Restore/);
  assert.match(source, /Remove/);
  assert.match(source, /Dismiss/);
  assert.match(source, /Reason for the action/);
  assert.match(source, /Moderation audit/);
  assert.match(source, /is_admin/);
});

test("the report page says where reports go and records them through the Worker", () => {
  const source = read("src/report-main.ts");
  assert.match(source, /\/v1\/community\/reports/);
  assert.match(source, /Where reports go/);
  assert.match(source, /admin moderation queue/);
  assert.match(source, /Nothing is removed silently/);
  assert.match(source, /rights@pagefold\.app/);
  assert.match(source, /SITE\.rightsEmail/);
  for (const type of ["review", "comment", "author_update", "copyright", "abuse"]) {
    assert.ok(source.includes(`"${type}"`), `report page offers ${type}`);
  }
  assert.match(source, /already_open/);
});

test("the app store book page shows community review ratings when a book has reviews", () => {
  const source = read("src/pages/store-book.ts");
  assert.match(source, /P5 community reviews feed the store book page rating/);
  assert.match(source, /typeof info\.rating_count === "number" && info\.rating_count > 0/);
  const at = source.indexOf("P5 community reviews feed the store book page rating");
  const block = source.slice(at, at + 500);
  assert.match(block, /ratingText\.textContent/);
  assert.match(block, /info\.average_rating/);
});

test("the community and report pages do not call author or publisher tools", () => {
  for (const file of ["src/community-main.ts", "src/report-main.ts"]) {
    const source = read(file);
    assert.doesNotMatch(source, /\/v1\/publisher|\/v1\/studio|\/v1\/author\/me/, `${file} stays on community routes`);
  }
});
