// Share codes, share links and the line ready to paste.

import assert from "node:assert/strict";
import test from "node:test";

import {
  SHARE_CODE_PATTERN,
  normalizeShareCode,
  shareCodeFromPath,
  sharePasteText,
  shareUrlForCode,
} from "../src/share-book.ts";

test("share codes are easy to read and type", () => {
  assert.equal(normalizeShareCode(" pf7-k2m "), "PF7K2M");
  assert.equal(normalizeShareCode("PF7 K2M"), "PF7K2M");
  assert.match("PF7K2M", SHARE_CODE_PATTERN);
  for (const bad of [
    "PF7K2",
    "PF7K2MM",
    "ABC0EF",
    "ABCIEF",
    "ABCOEF",
    "ABCLEF",
    "ABC1EF",
    "abc0ef",
  ]) {
    assert.doesNotMatch(bad, SHARE_CODE_PATTERN, bad);
  }
});

test("share paths and links", () => {
  assert.equal(shareCodeFromPath("/b/pf7k2m"), "PF7K2M");
  assert.equal(shareCodeFromPath("/b/PF7K2M/"), "PF7K2M");
  assert.equal(shareCodeFromPath("/b/"), "");
  assert.equal(shareCodeFromPath("/b"), "");
  assert.equal(shareCodeFromPath("/store"), null);
  assert.equal(
    shareUrlForCode("pf7k2m", "https://pagefold-23p.pages.dev/"),
    "https://pagefold-23p.pages.dev/b/PF7K2M",
  );
  assert.equal(
    sharePasteText({ title: "The Book", author: "A. Writer" }, "https://x.test/b/PF7K2M"),
    'Read "The Book" by A. Writer on Lumcroft: https://x.test/b/PF7K2M',
  );
  assert.equal(
    sharePasteText({ title: "The Book", author: "" }, "https://x.test/b/PF7K2M"),
    'Read "The Book" on Lumcroft: https://x.test/b/PF7K2M',
  );
});
