// A screen page must fill its paper from the top margin to the bottom margin.
// The phone inset stays small at the top and bottom, the flow measures with
// WebKit column settings, and a translated part is measured once as a whole so
// a page turn never moves the text.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const phone = readFileSync(new URL("../src/phone.css", import.meta.url), "utf8");
const styles = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const reader = readFileSync(new URL("../src/reader.ts", import.meta.url), "utf8");
const settingsPanel = readFileSync(new URL("../src/settings-panel.ts", import.meta.url), "utf8");

test("a phone page keeps its top and bottom inset small", () => {
  const stage = /\.stage\s*\{([^}]*)\}/.exec(phone)?.[1] ?? "";
  assert.match(stage, /padding-top:\s*min\(var\(--margin\),\s*24px\)/);
  assert.match(stage, /padding-bottom:\s*min\(var\(--margin\),\s*24px\)/);
  assert.doesNotMatch(stage, /padding-top:\s*var\(--margin\)/);
});

test("the flow fills columns with WebKit settings and no huge composited layer", () => {
  const flow = /\.flow\s*\{([^}]*)\}/.exec(styles)?.[1] ?? "";
  assert.match(flow, /-webkit-column-fill:\s*auto/);
  assert.match(flow, /column-fill:\s*auto/);
  assert.match(flow, /align-content:\s*start/);
  assert.doesNotMatch(flow, /will-change:\s*transform/);
});

test("translation measures the whole part before a page turn", () => {
  assert.ok(reader.includes("private async translateSection("));
  assert.equal(reader.includes("translateVisiblePage"), false);
  assert.ok(reader.includes("this.translationJobKey = jobKey;"));
});

test("a failed translation shows a retry note and never keeps the loading label", () => {
  assert.ok(reader.includes("translation-note-retry"));
  assert.ok(reader.includes("Try again"));
  assert.ok(reader.includes("Translation failed. Showing the original text."));
  assert.ok(reader.includes("private retryTranslation()"));
  assert.ok(reader.includes("TRANSLATION_DEADLINE_MS"));
  assert.ok(reader.includes("window.clearTimeout(deadline)"));
  assert.equal(reader.includes("if (run !== this.translationRun || signal.aborted)"), false);
  assert.equal(/this\.translationRun\s*\|\|\s*signal\.aborted/.test(reader), false);
  assert.ok(reader.includes("Promise.race(["));
  assert.ok(reader.includes("private finishTranslationFailure("));
  assert.ok(styles.includes(".reader > .translation-note[hidden]"));
  assert.ok(styles.includes(".translation-note-retry"));
});

test("the reader falls back to the free endpoint when the Worker is refused", () => {
  const client = readFileSync(new URL("../src/translate-client.ts", import.meta.url), "utf8");
  assert.ok(client.includes("BROWSER_ENDPOINT"));
  assert.ok(client.includes("requestBrowserTranslation"));
  assert.ok(client.includes("parseBrowserBatch"));
  assert.ok(client.includes("workerDown"));
  assert.ok(client.includes("WORKER_TIMEOUT_MS"));
});

test("a tap on translated text keeps the normal menu and page turn", () => {
  assert.equal(reader.includes("is-original"), false);
  assert.equal(styles.includes("is-original"), false);
  assert.equal(reader.includes("translated-block.is-original"), false);
  assert.ok(reader.includes("tapZone(event.clientX, rect.left, rect.width)"));
  assert.ok(reader.includes('closest<HTMLAnchorElement>("a[href]")'));
  assert.ok(reader.includes("show-original"));
  assert.equal(settingsPanel.includes("Tap a paragraph"), false);
  assert.ok(settingsPanel.includes("Show original text"));
});
