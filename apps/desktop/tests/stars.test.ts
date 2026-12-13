import assert from "node:assert/strict";
import test from "node:test";

import { clampStars, fillOf, starsForTap, starsText } from "../src/star-rules.ts";

test("a rating is kept in half stars between zero and five", () => {
  assert.equal(clampStars(4.2), 4);
  assert.equal(clampStars(4.3), 4.5);
  assert.equal(clampStars(-2), 0);
  assert.equal(clampStars(9), 5);
  assert.equal(clampStars(Number.NaN), 0);
});

test("a tap on the left half of a star gives half of it", () => {
  assert.equal(starsForTap(2, 4, 20), 2.5);
  assert.equal(starsForTap(2, 16, 20), 3);
  assert.equal(starsForTap(0, 1, 20), 0.5);
});

test("a star is empty, half or full", () => {
  assert.equal(fillOf(4.5, 3), 100);
  assert.equal(fillOf(4.5, 4), 50);
  assert.equal(fillOf(4, 4), 0);
});

test("a rating reads as a plain number", () => {
  assert.equal(starsText(4), "4");
  assert.equal(starsText(4.5), "4.5");
  assert.equal(starsText(0), "0");
});
