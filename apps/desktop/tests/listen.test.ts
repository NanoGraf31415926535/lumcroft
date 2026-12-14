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
