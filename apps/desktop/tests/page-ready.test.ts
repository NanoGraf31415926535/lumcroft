// The web pages hide their content until the stylesheets are ready. Home also
// holds the page hidden again when a signed in visitor leaves the landing page
// for the app shell, because the early landing paint may have lifted the mask.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { installFakeDom } from "./fake-dom.ts";

const { document } = installFakeDom();
const { holdPage, revealPage } = await import("../src/page-ready.ts");

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

function stylesheet(): ReturnType<typeof document.createElement> {
  const link = document.createElement("link");
  link.setAttribute("rel", "stylesheet");
  document.documentElement.append(link);
  return link;
}

function load(link: ReturnType<typeof stylesheet>): void {
  (link as unknown as { sheet: unknown }).sheet = {};
  link.emit("load");
}

test("reveal waits for the stylesheets, and a hold cancels an early reveal", async () => {
  document.body.replaceChildren();
  document.documentElement.className = "is-booting";
  const first = stylesheet();
  revealPage();
  await tick();
  assert.equal(document.documentElement.classList.contains("is-booting"), true);

  // The account answer arrives while the landing reveal is still waiting.
  holdPage();
  const boot = stylesheet();
  load(first);
  await tick();
  assert.equal(
    document.documentElement.classList.contains("is-booting"),
    true,
    "the cancelled landing reveal must not lift the mask",
  );

  revealPage();
  await tick();
  assert.equal(
    document.documentElement.classList.contains("is-booting"),
    true,
    "the app shell reveal waits for the stylesheet it added",
  );
  load(boot);
  await tick();
  assert.equal(
    document.documentElement.classList.contains("is-booting"),
    false,
    "the page shows once every stylesheet is ready",
  );
});

test("reveal waits for a stylesheet added while the fonts and frame are pending", async () => {
  document.body.replaceChildren();
  document.documentElement.className = "is-booting";
  const frames: (() => void)[] = [];
  const originalFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
    frames.push(() => callback(0));
    return frames.length;
  }) as typeof requestAnimationFrame;
  (document as unknown as { fonts?: unknown }).fonts = { ready: Promise.resolve() };
  try {
    const first = stylesheet();
    revealPage();
    load(first);
    await tick();
    // The reveal is now waiting on the next frame. A dynamic import adds a
    // second stylesheet before that frame runs.
    const late = stylesheet();
    frames.shift()?.();
    await tick();
    assert.equal(
      document.documentElement.classList.contains("is-booting"),
      true,
      "the late stylesheet keeps the mask on",
    );
    load(late);
    await tick();
    while (frames.length > 0) {
      frames.shift()?.();
      await tick();
    }
    assert.equal(document.documentElement.classList.contains("is-booting"), false);
  } finally {
    globalThis.requestAnimationFrame = originalFrame;
  }
});

test("every web page carries the boot mask and reveals from its entry", () => {
  const config = readFileSync("vite.web.config.ts", "utf8");
  const pages = [...config.matchAll(/resolve\(root,\s*"([^"]+\.html)"\)/g)].map((match) => match[1]!);
  assert.ok(pages.length >= 10, "the web build lists its pages");
  for (const page of pages) {
    const html = readFileSync(page, "utf8");
    assert.match(html, /<html[^>]*\bclass="is-booting"/, `${page} starts hidden`);
    const hide = html.indexOf("html.is-booting body{visibility:hidden}");
    const stylesheetAt = html.indexOf('rel="stylesheet"');
    assert.ok(hide >= 0, `${page} hides the body with an inline style`);
    assert.ok(stylesheetAt < 0 || hide < stylesheetAt, `${page} hides before its stylesheets`);
    assert.match(html, /<noscript><style>html\.is-booting body\{visibility:visible\}<\/style><\/noscript>/, `${page} shows without scripts`);
    const script = /<script type="module" src="\/src\/([^"]+)"/.exec(html);
    assert.ok(script, `${page} loads an entry script`);
    const entry = readFileSync(`src/${script[1]}`, "utf8");
    assert.match(entry, /from "\.{1,2}\/page-ready"/, `${page} entry uses the shared reveal`);
    assert.match(entry, /revealPage\(\)/, `${page} entry reveals the page`);
  }
});

test("Home holds the mask again before the signed in app shell replaces the landing page", () => {
  const source = readFileSync("src/web-main.ts", "utf8");
  assert.match(source, /import \{ holdPage, revealPage \} from "\.\/page-ready"/);
  const signedIn = source.slice(source.indexOf("if (!account.signed_in)"));
  const holdAt = signedIn.indexOf("holdPage();");
  const portalAt = signedIn.indexOf('mountFrame({ portal: true })');
  const classAt = signedIn.indexOf('document.body.classList.add("is-portal")');
  assert.ok(holdAt >= 0, "the signed in branch holds the page");
  assert.ok(portalAt > holdAt, "the landing frame changes only while the page is held");
  assert.ok(classAt > holdAt, "the portal class is added only while the page is held");
});
