// The reader's translation client must cover every offered language and read
// the free endpoint's batch answer without dropping a paragraph.

import assert from "node:assert/strict";
import test from "node:test";

import { LANGUAGES } from "../src/i18n.ts";
import { googleLanguage, parseBrowserBatch, splitLongText } from "../src/translate-client.ts";

test("all 16 target languages map to the codes the free endpoint expects", () => {
  assert.equal(LANGUAGES.length, 16);
  assert.deepEqual(
    LANGUAGES.map((item) => googleLanguage(item.code)),
    ["en", "es", "fr", "de", "it", "pt", "nl", "pl", "ru", "uk", "tr", "ar", "hi", "zh-CN", "ja", "ko"],
  );
});

test("a browser batch answer is read for every paragraph", () => {
  const answer = parseBrowserBatch(
    [
      ["Hola", "en"],
      ["Mundo", "en"],
    ],
    2,
  );
  assert.deepEqual(answer.texts, ["Hola", "Mundo"]);
  assert.equal(answer.detected, "en");
  assert.deepEqual(parseBrowserBatch([["Hola", "en"]], 1).texts, ["Hola"]);
  assert.deepEqual(parseBrowserBatch(["Hola", "Mundo"], 2).texts, ["Hola", "Mundo"]);
  assert.deepEqual(parseBrowserBatch(["Hola"], 1).texts, ["Hola"]);
  assert.deepEqual(parseBrowserBatch(["Hola", "en"], 1).texts, ["Hola"]);
  assert.throws(() => parseBrowserBatch([["Hola", "en"]], 2));
  assert.throws(() => parseBrowserBatch([["", "en"]], 1));
  assert.throws(() => parseBrowserBatch([""], 1));
});

test("a very long paragraph splits into pieces that fit one request", () => {
  const long = "word ".repeat(3000).trim();
  const pieces = splitLongText(long);
  assert.ok(pieces.length >= 2);
  assert.equal(pieces.join(" "), long);
});
