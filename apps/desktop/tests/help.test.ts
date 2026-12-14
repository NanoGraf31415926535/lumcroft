// The manual is one file for the Help page and `pagefold help`.
//
// These checks keep the topic list whole, and keep every shortcut named in the
// table tied to a key that the source actually handles.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const src = join(root, "src");
const manual = JSON.parse(readFileSync(join(src, "manual.json"), "utf8")) as {
  version: number;
  topics: Array<{
    id: string;
    title: string;
    why: string;
    steps: string[];
    limits?: Array<{ key: string; label: string; value: string }>;
    go: { page: string; panel?: string; label: string };
  }>;
  shortcuts: Array<{
    keys: string;
    codes: string[];
    action: string;
    where: string;
    sources: string[];
  }>;
};

const required = [
  "getting-started",
  "add-a-book",
  "reading",
  "chapters-and-progress",
  "type-and-themes",
  "read-aloud",
  "bookmarks-position-details",
  "reading-stats",
  "keyboard",
  "book-wont-open",
  "your-data",
];

test("every required topic is present, with a why, steps and a Go there target", () => {
  assert.equal(manual.version, 1);
  assert.ok(manual.topics.length >= required.length);
  const ids = new Set(manual.topics.map((topic) => topic.id));
  for (const id of required) {
    assert.ok(ids.has(id), `missing topic ${id}`);
  }
  for (const topic of manual.topics) {
    assert.ok(topic.id.trim().length > 0);
    assert.ok(topic.title.trim().length > 0);
    assert.ok(topic.why.trim().length > 0);
    assert.ok(topic.steps.length >= 1, `${topic.id} has no steps`);
    for (const step of topic.steps) {
      assert.ok(step.trim().length > 0, `${topic.id} has an empty step`);
    }
    assert.ok(topic.go.label.trim().length > 0, `${topic.id} has no Go there label`);
    assert.ok(
      ["home", "library", "reading", "store", "settings", "themes", "reader"].includes(
        topic.go.page,
      ),
      `${topic.id} has a bad page`,
    );
  }
});

test("the manual has no em dash, en dash or emoji", () => {
  const text = readFileSync(join(src, "manual.json"), "utf8");
  assert.equal(text.includes("\u2014"), false, "the manual has an em dash");
  assert.equal(text.includes("\u2013"), false, "the manual has an en dash");
  assert.equal(/\p{Emoji_Presentation}/u.test(text), false, "the manual has an emoji");
});

test("every shortcut is handled by the source file it names", () => {
  assert.ok(manual.shortcuts.length >= 30);
  for (const shortcut of manual.shortcuts) {
    assert.ok(shortcut.keys.trim().length > 0);
    assert.ok(shortcut.action.trim().length > 0);
    assert.ok(shortcut.where.trim().length > 0);
    assert.ok(shortcut.codes.length > 0);
    assert.ok(shortcut.sources.length > 0);
    const sources = shortcut.sources.map((source) => readFileSync(join(src, source), "utf8"));
    for (const code of shortcut.codes) {
      const wanted = /^(metaKey|ctrlKey|shiftKey)$/.test(code) ? code : `"${code}"`;
      assert.ok(
        sources.some(
          (text) => text.includes(wanted) || text.includes(`${code}:`),
        ),
        `${shortcut.action} names ${code}, but no named source handles it`,
      );
    }
  }
});

test("the shortcut table names the reader, library and menu keys", () => {
  const all = manual.shortcuts.map((shortcut) => `${shortcut.keys} ${shortcut.action}`).join("\n");
  for (const key of ["B", "C", "L", "[", "]", "Escape", "Cmd K or Ctrl K", "F11"]) {
    assert.ok(all.includes(key), `the table does not name ${key}`);
  }
  for (const action of [
    "Open the book at the first page",
    "Open book details",
    "Add a bookmark",
    "Rate the book",
    "Remove the book",
  ]) {
    assert.ok(all.includes(action), `the table does not name ${action}`);
  }
});

test("the limit values are the real ones, with the constants behind them", () => {
  const topic = manual.topics.find((item) => item.id === "book-wont-open");
  assert.ok(topic?.limits, "the book-wont-open topic has no limits");
  const values = new Map(topic.limits.map((limit) => [limit.key, limit.value]));
  assert.equal(values.get("max_input"), "64 MB");
  assert.equal(values.get("max_entry"), "8 MB");
  assert.equal(values.get("max_total"), "32 MB");
  assert.equal(values.get("max_entries"), "512");
  assert.equal(values.get("max_xml_nodes"), "1,000,000");
  assert.equal(values.get("max_xml_depth"), "256 levels");
  assert.equal(values.get("max_page"), "10 MB");
  assert.equal(values.get("max_image"), "4 MB");
  assert.equal(values.get("max_pages"), "5");
  assert.equal(values.get("max_images"), "40");
  assert.equal(values.get("max_redirects"), "5");
});
