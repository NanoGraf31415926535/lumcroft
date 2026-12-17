// The sentence model of the Listen panel: whole sentences, ten second steps,
// and settings that do not measure the book again.

import assert from "node:assert/strict";
import test from "node:test";

import {
  clampPitch,
  clampRate,
  firstSentenceOnPage,
  formatRate,
  sayWordsPerMinute,
  speechSeconds,
  spokenTextAllowed,
  splitSentences,
  stepBySeconds,
  wordsIn,
} from "../src/listen.ts";

test("a sentence keeps its place in the text", () => {
  const text = "One two. Three four! Five?";
  const sentences = splitSentences(text);
  assert.deepEqual(
    sentences.map((sentence) => sentence.text),
    ["One two.", "Three four!", "Five?"],
  );
  for (const sentence of sentences) {
    assert.equal(text.slice(sentence.start, sentence.end), sentence.text);
  }
});

test("a sentence with no letter or number is not spoken", () => {
  assert.deepEqual(splitSentences("... !!!"), []);
});

test("words and time follow the speed", () => {
  assert.equal(wordsIn("one two three"), 3);
  assert.equal(speechSeconds("one two three", 1), 1);
  assert.equal(speechSeconds("one two three", 2), 0.5);
});

test("ten seconds move whole sentences and never stop inside one", () => {
  const sentences = Array.from({ length: 6 }, () => "word ".repeat(30).trim());
  assert.equal(stepBySeconds(sentences, 3, -1, 10, 1), 2);
  assert.equal(stepBySeconds(sentences, 3, 1, 10, 1), 4);
  assert.equal(stepBySeconds(sentences, 3, 1, 10, 2), 5);
  assert.equal(stepBySeconds(sentences, 3, -1, 10, 2), 1);
  assert.equal(stepBySeconds(sentences, 0, -1, 10, 1), 0);
  assert.equal(stepBySeconds(sentences, 5, 1, 10, 1), 5);
});

test("the first sentence of a page is the one that starts there", () => {
  assert.equal(firstSentenceOnPage([0, 0, 1, 2], 0), 0);
  assert.equal(firstSentenceOnPage([0, 0, 1, 2], 1), 2);
  assert.equal(firstSentenceOnPage([0, 0, 1, 2], 3), 3);
  assert.equal(firstSentenceOnPage([], 2), 0);
});

test("speed and pitch stay in their ranges", () => {
  assert.equal(formatRate(1), "1.0x");
  assert.equal(clampRate(0.1), 0.5);
  assert.equal(clampRate(4), 3);
  assert.equal(clampPitch(0.1), 0.5);
  assert.equal(clampPitch(3), 2);
  assert.equal(sayWordsPerMinute(1), 180);
  assert.equal(sayWordsPerMinute(0.5), 90);
  assert.equal(sayWordsPerMinute(3), 500);
});

test("read aloud speaks only the visible translated or original text", () => {
  const flow = { tagName: "DIV", className: "flow" };
  const translatedBlock = {
    tagName: "P",
    className: "block-paragraph translated-block is-translated",
    parentElement: flow,
  };
  const original = {
    tagName: "SPAN",
    className: "translation-original",
    parentElement: translatedBlock,
  };
  const overlay = {
    tagName: "SPAN",
    className: "translation-overlay",
    parentElement: translatedBlock,
  };
  const plain = { tagName: "P", className: "block-paragraph", parentElement: flow };
  assert.equal(spokenTextAllowed(original, flow, false), false, "hidden original is skipped");
  assert.equal(spokenTextAllowed(overlay, flow, false), true, "translated words are spoken once");
  assert.equal(spokenTextAllowed(original, flow, true), true, "original is spoken when shown");
  assert.equal(spokenTextAllowed(overlay, flow, true), false, "hidden translation is skipped");
  assert.equal(spokenTextAllowed(plain, flow, false), true);
  assert.equal(spokenTextAllowed(plain, flow, true), true);
  for (const element of [
    { tagName: "P", className: "flow-note", parentElement: flow },
    { tagName: "P", className: "translation-note", parentElement: flow },
    { tagName: "BUTTON", className: "pdf-scan-offer", parentElement: flow },
    { tagName: "P", className: "block-paragraph", hidden: true, parentElement: flow },
    { tagName: "P", className: "block-paragraph", parentElement: flow, getAttribute: () => "true" },
  ]) {
    assert.equal(spokenTextAllowed(element, flow, false), false);
  }
});
