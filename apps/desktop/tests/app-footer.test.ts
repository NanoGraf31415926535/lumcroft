// The app footer: the site footer's public page links, once, in every shell.
//
// The same words and addresses as the site footer, without Home and Store
// (they already sit in the rail). Help keeps the guide target so the first-run
// guide still points at a real control after Help leaves the rail.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { installFakeDom } from "./fake-dom.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const dom = installFakeDom();
const { APP_FOOTER_COLUMNS, createAppFooter } = await import("../src/app-footer.ts");

type FooterLink = {
  textContent: string;
  dataset: Record<string, string>;
  getAttribute(name: string): string | null;
};
type FooterNode = {
  textContent: string;
  withClass(name: string): FooterNode[];
  tags(tag: string): FooterNode[];
};

test("the app footer carries the site footer page links once, in the same words", () => {
  dom.document.reset();
  const footer = createAppFooter(2026) as unknown as FooterNode;
  assert.deepEqual(
    APP_FOOTER_COLUMNS.map((column) => [column.title, column.links.map((link) => link.label)]),
    [
      ["Product", ["What's new", "Community", "Fanbases", "Help", "Donate"]],
      ["Company", ["About the developer", "Contact", "Privacy", "Community rules", "Report abuse or copyright"]],
      ["Code", ["GitHub repository", "MIT license"]],
    ],
  );

  const links = footer.withClass("app-footer-link") as unknown as FooterLink[];
  assert.deepEqual(
    links.map((link) => [link.textContent, link.getAttribute("href")]),
    [
      ["What's new", "/whats-new.html"],
      ["Community", "/community.html"],
      ["Fanbases", "/funbases.html"],
      ["Help", "/help.html"],
      ["Donate", "/donate.html"],
      ["About the developer", "/developer.html"],
      ["Contact", "/contact.html"],
      ["Privacy", "/privacy.html"],
      ["Community rules", "/community.html#rules"],
      ["Report abuse or copyright", "/report.html"],
      ["GitHub repository", "https://github.com/NanoGraf31415926535/lumcroft"],
      ["MIT license", "https://github.com/NanoGraf31415926535/lumcroft/blob/main/LICENSE"],
    ],
  );
  const hrefs = links.map((link) => link.getAttribute("href"));
  assert.equal(new Set(hrefs).size, hrefs.length, "the footer repeats a link");
  assert.ok(!hrefs.includes("/about.html"), "the footer links a page that does not exist");
  assert.ok(!hrefs.includes("/") && !hrefs.includes("/#store"), "the footer repeats rail pages");

  const help = links.find((link) => link.textContent === "Help")!;
  assert.equal(help.dataset.guide, "help", "the guide lost its Help target");
  assert.equal(links.find((link) => link.textContent === "What's new")?.dataset.guide, undefined);
  for (const label of ["GitHub repository", "MIT license"]) {
    const outside = links.find((link) => link.textContent === label)!;
    assert.equal(outside.getAttribute("target"), "_blank");
    assert.equal(outside.getAttribute("rel"), "noreferrer");
  }
  assert.equal(links.find((link) => link.textContent === "Help")?.getAttribute("target"), null);
  assert.ok(footer.textContent.includes("\u00a9 2026 Lumcroft, free and open source"));
  assert.ok(footer.textContent.includes("Made in London"));
});

test("every signed-in shell loads the footer and has no duplicate rail links", () => {
  for (const page of ["index.html", "web.html", "admin.html", "publisher.html"]) {
    const html = readFileSync(join(root, page), "utf8");
    assert.match(html, /src="\/src\/rail-groups-enhance\.ts"/, `${page} does not load the shell enhancer`);
  }
  const enhancer = readFileSync(join(root, "src", "rail-groups-enhance.ts"), "utf8");
  assert.match(enhancer, /import\s*\{\s*createAppFooter\s*\}\s*from\s*"\.\/app-footer"/);
  assert.match(enhancer, /querySelector<HTMLElement>\("#app \.shell > main"\)/);
  assert.match(enhancer, /main\.append\(createAppFooter\(\)\)/);
  for (const shell of ["shell.ts", "admin-main.ts", "publisher-main.ts"]) {
    const source = readFileSync(join(root, "src", shell), "utf8");
    assert.doesNotMatch(source, /label:\s*"Contact"/, `${shell} still has a Contact rail entry`);
    assert.doesNotMatch(source, /addRail\("Contact"/, `${shell} still has a Contact rail entry`);
    assert.doesNotMatch(source, /addRail\("Help"/, `${shell} still has a Help rail entry`);
  }
  const navigation = readFileSync(join(root, "src", "navigation.ts"), "utf8");
  assert.doesNotMatch(navigation, /label:\s*"Contact"/, "the rail still has Contact");
  assert.doesNotMatch(navigation, /label:\s*"Help"/, "the rail or Library menu still has Help");
  assert.doesNotMatch(navigation, /Whats new|What's new/, "What's new must stay out of the rail");
});
