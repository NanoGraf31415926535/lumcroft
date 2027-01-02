// The signed in web portal fills the window under the site header.
//
// The landing footer must not be mounted in portal mode, and the portal rail
// must not override the phone bottom bar's own auto height. The CSS check is
// DOM-less: it reads the stylesheets in the same order as web.html, collects
// the matching rules for a rail and resolves them by specificity and order at
// each width.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { installFakeDom } from "./fake-dom.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

const { document } = installFakeDom();
const { mountFrame } = await import("../src/site/frame.ts");

interface FakeNode {
  tag: string;
  id?: string;
  classes: string[];
}

interface Rule {
  selectors: string[];
  declarations: Map<string, string>;
  media: string[];
  order: number;
}

function mediaMatches(query: string, width: number): boolean {
  const clauses = query.split(/\band\b/i).map((part) => part.trim());
  if (clauses.length === 0) {
    return false;
  }
  for (const clause of clauses) {
    const match = /^\(\s*(min|max)-width:\s*([\d.]+)px\s*\)$/.exec(clause);
    if (!match) {
      // Features such as prefers-reduced-motion are not part of this layout.
      return false;
    }
    const limit = Number(match[2]);
    if (match[1] === "min" && width < limit) {
      return false;
    }
    if (match[1] === "max" && width > limit) {
      return false;
    }
  }
  return true;
}

function parseDeclarations(body: string): Map<string, string> {
  const declarations = new Map<string, string>();
  for (const raw of body.split(";")) {
    const colon = raw.indexOf(":");
    if (colon < 0) {
      continue;
    }
    const name = raw.slice(0, colon).trim().toLowerCase();
    const value = raw
      .slice(colon + 1)
      .replace(/!important/gi, "")
      .trim()
      .replace(/\s+/g, " ");
    if (name && value) {
      declarations.set(name, value);
    }
  }
  return declarations;
}

function matchingBrace(css: string, open: number): number {
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === "{") {
      depth += 1;
    } else if (css[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }
  return css.length - 1;
}

function collectRules(css: string, media: string[], rules: Rule[]): void {
  let index = 0;
  while (index < css.length) {
    while (index < css.length && /\s/.test(css[index] ?? "")) {
      index += 1;
    }
    const open = css.indexOf("{", index);
    if (open < 0) {
      break;
    }
    const prelude = css.slice(index, open).trim();
    const close = matchingBrace(css, open);
    const body = css.slice(open + 1, close);
    if (prelude.startsWith("@media")) {
      collectRules(body, [...media, prelude.slice("@media".length).trim()], rules);
    } else if (!prelude.startsWith("@")) {
      const selectors = prelude
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      if (selectors.length > 0) {
        rules.push({
          selectors,
          declarations: parseDeclarations(body),
          media,
          order: rules.length,
        });
      }
    }
    index = close + 1;
  }
}

function compoundMatches(node: FakeNode, compound: string): boolean {
  const tag = /^[a-zA-Z][\w-]*/.exec(compound);
  if (tag && node.tag !== tag[0].toLowerCase()) {
    return false;
  }
  for (const match of compound.matchAll(/#([\w-]+)/g)) {
    if (node.id !== match[1]) {
      return false;
    }
  }
  for (const match of compound.matchAll(/\.([\w-]+)/g)) {
    if (!node.classes.includes(match[1]!)) {
      return false;
    }
  }
  return true;
}

function selectorMatches(nodes: FakeNode[], selector: string): number | null {
  if (/[:>+~[\]]/.test(selector)) {
    return null;
  }
  const parts = selector.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return null;
  }
  const target = nodes[nodes.length - 1];
  if (!target || !compoundMatches(target, parts[parts.length - 1]!)) {
    return null;
  }
  let parent = nodes.length - 2;
  for (let part = parts.length - 2; part >= 0; part -= 1) {
    while (parent >= 0 && !compoundMatches(nodes[parent]!, parts[part]!)) {
      parent -= 1;
    }
    if (parent < 0) {
      return null;
    }
    parent -= 1;
  }
  let ids = 0;
  let classes = 0;
  let tags = 0;
  for (const part of parts) {
    ids += (part.match(/#[\w-]+/g) ?? []).length;
    classes += (part.match(/\.[\w-]+/g) ?? []).length;
    if (/^[a-zA-Z]/.test(part)) {
      tags += 1;
    }
  }
  return ids * 1_000_000 + classes * 1_000 + tags;
}

function computed(
  nodes: FakeNode[],
  rules: Rule[],
  width: number,
): Map<string, string> {
  const values = new Map<string, string>();
  const winners = new Map<string, { specificity: number; order: number }>();
  for (const rule of rules) {
    if (!rule.media.every((query) => mediaMatches(query, width))) {
      continue;
    }
    let specificity = -1;
    for (const selector of rule.selectors) {
      const score = selectorMatches(nodes, selector);
      if (score !== null && score > specificity) {
        specificity = score;
      }
    }
    if (specificity < 0) {
      continue;
    }
    for (const [name, value] of rule.declarations) {
      const previous = winners.get(name);
      if (
        !previous ||
        specificity > previous.specificity ||
        (specificity === previous.specificity && rule.order >= previous.order)
      ) {
        winners.set(name, { specificity, order: rule.order });
        values.set(name, value);
      }
    }
  }
  return values;
}

const html = readFileSync("web.html", "utf8");
const stylesheets = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="(\/src\/[^"]+\.css)"/g)].map(
  (match) => match[1]!.replace(/^\//, ""),
);
const rules: Rule[] = [];
for (const path of stylesheets) {
  collectRules(readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""), [], rules);
}

const htmlNode: FakeNode = { tag: "html", classes: [] };

function portalContext(target: FakeNode, extra: FakeNode[] = []): FakeNode[] {
  const body: FakeNode = { tag: "body", classes: ["has-site-frame", "is-portal"] };
  return [htmlNode, body, ...extra, target];
}

const appNode: FakeNode = { tag: "div", id: "app", classes: [] };
const shellNode: FakeNode = { tag: "div", classes: ["shell"] };
const railNode: FakeNode = { tag: "nav", classes: ["rail"] };
const browserNode: FakeNode = { tag: "div", classes: ["browser"] };

test("the portal frame removes the public site header and mounts no landing footer", () => {
  // Paint the landing frame first, as web-main does before authMe answers.
  mountFrame({ active: "home" });
  assert.equal(document.body.querySelectorAll(".site-top").length, 1);
  assert.equal(document.body.querySelectorAll(".site-nav").length, 1);
  assert.equal(document.body.querySelectorAll(".site-foot").length, 1);

  mountFrame({ portal: true });
  assert.equal(document.body.classList.contains("has-site-frame"), true);
  assert.equal(document.body.querySelectorAll(".site-top").length, 0, "no public header inside the app");
  assert.equal(document.body.querySelectorAll(".site-nav").length, 0, "no public site links inside the app");
  assert.equal(document.body.querySelectorAll(".site-foot").length, 0);
  assert.equal(document.body.querySelectorAll(".skip-link").length, 1);
});

test("the site navigation wraps on a phone instead of scrolling sideways", () => {
  const css = readFileSync(join(root, "src", "site", "site.css"), "utf8");
  const phone = css.slice(css.indexOf("/* ---------- the modern phone layout ---------- */"));
  const nav = /\.site-nav \{([\s\S]*?)\}/.exec(phone)?.[1] ?? "";
  assert.match(nav, /flex-wrap: wrap/);
  assert.doesNotMatch(nav, /overflow-x: auto|flex-wrap: nowrap/);
});

test("a non-portal page keeps the public navigation and footer", () => {
  mountFrame({ active: "help" });
  assert.equal(document.body.querySelectorAll(".site-top").length, 1);
  assert.equal(document.body.querySelectorAll(".site-foot").length, 1);
  assert.equal(document.body.querySelectorAll(".site-auth").length, 1);
  const header = document.body.querySelector(".site-top");
  assert.ok(header);
  const links = header.querySelectorAll(".site-link");
  assert.equal(links.find((link) => link.textContent === "Home")?.href, "/");
  assert.equal(links.find((link) => link.textContent === "Store")?.href, "/#store");
  assert.equal(links.find((link) => link.textContent === "Fanbases")?.href, "/funbases.html");
  assert.equal(links.find((link) => link.textContent === "Help")?.href, "/help.html");
  assert.equal(links.find((link) => link.textContent === "Contact")?.href, "/contact.html");
});

for (const width of [320, 390, 430, 760, 761, 1000, 1280]) {
  test(`the portal layout is right at ${width}px wide`, () => {
    const bodyStyle = computed([htmlNode, { tag: "body", classes: ["has-site-frame", "is-portal"] }], rules, width);
    assert.equal(bodyStyle.get("height"), "100dvh");
    assert.equal(bodyStyle.get("overflow"), "hidden");

    const app = computed(
      portalContext({ tag: "div", id: "app", classes: [] }),
      rules,
      width,
    );
    assert.equal(app.get("flex"), "1 1 0");
    assert.equal(app.get("min-height"), "0");
    assert.equal(app.get("overflow"), "hidden");

    const shell = computed(
      portalContext(shellNode, [appNode]),
      rules,
      width,
    );
    assert.equal(shell.get("height"), "100%");
    assert.equal(shell.get("overflow"), "hidden");

    const top = computed(
      portalContext({ tag: "header", classes: ["app-top"] }, [appNode, shellNode]),
      rules,
      width,
    );
    const rail = computed(portalContext(railNode, [appNode, shellNode]), rules, width);

    if (width <= 760) {
      assert.equal(shell.get("grid-template-rows"), "auto minmax(0, 1fr)");
      assert.equal(top.get("display"), "flex", "the compact top bar is visible on a phone");
      assert.equal(top.get("grid-row"), "1");
      assert.equal(rail.get("position"), "fixed", "the phone rail is a slide-in drawer");
      assert.equal(rail.get("top"), "0");
      assert.equal(rail.get("left"), "0");
      assert.equal(rail.get("bottom"), "0");
      assert.equal(rail.get("height"), "100dvh");
      assert.equal(rail.get("flex-direction"), "column");
      assert.equal(rail.get("transform"), "translateX(-105%)");
      assert.equal(rail.get("visibility"), "hidden");

      const openShell: FakeNode = { tag: "div", classes: ["shell", "is-nav-open"] };
      const openRail = computed(portalContext(railNode, [appNode, openShell]), rules, width);
      assert.equal(openRail.get("transform"), "none");
      assert.equal(openRail.get("visibility"), "visible");
    } else {
      assert.equal(shell.get("grid-template-rows"), "minmax(0, 1fr)");
      assert.equal(top.get("display"), "none", "the wide window uses the fixed side column");
      assert.equal(rail.get("height"), "100%", "the desktop rail fills the app height");
      assert.equal(rail.get("position"), "sticky");
      assert.equal(rail.get("top"), "0");
      assert.equal(rail.get("flex-direction"), "column");
    }
  });
}

test("the desktop Tauri window keeps its own layout with no portal frame", () => {
  const nodes = [htmlNode, { tag: "body", classes: [] }, appNode, shellNode, railNode];
  const shell = computed(nodes.slice(0, -1), rules, 1280);
  const rail = computed(nodes, rules, 1280);
  assert.equal(shell.get("height"), "100dvh");
  assert.equal(shell.get("overflow"), "hidden");
  assert.equal(rail.get("height"), "100%");
  assert.equal(rail.get("position"), "sticky");
  assert.equal(rail.get("flex-direction"), "column");
});

test("the in-app browser fills the shell area instead of the whole viewport", () => {
  const nodes = portalContext(browserNode, [appNode, shellNode, { tag: "main", classes: [] }]);
  const browser = computed(nodes, rules, 1280);
  assert.equal(browser.get("height"), "100%");
});
