// The reader footer says a page count only when that count was measured
// against the text that is on the screen.
//
// Run with `npm test`. The test needs no browser, because the rules are plain
// functions in `src/page-count.ts`.

import assert from "node:assert/strict";
import test from "node:test";

import { countIsFinal, pageLabelText } from "../src/page-count.ts";

test("the count waits for the fonts", () => {
  // A font that becomes ready later moves the text, so a measure taken before
  // it is a guess, not a count.
  assert.equal(countIsFinal(false, 1180, 820, false), false);
  assert.equal(countIsFinal(true, 1180, 820, true), true);
});

test("the count waits for every font that the pages ask for", () => {
  // The chosen face is in, but another face of the book is still loading.
  // That measure is the measure of a fallback, not of the page.
  assert.equal(countIsFinal(true, 1180, 820, false), false);
});

test("the count waits for a page area with a size", () => {
  // The window is drawn before its first layout has a width or a height. A
  // page area under the smallest page is that first layout, so its count is
  // the count of a page that the reader never shows.
  assert.equal(countIsFinal(true, 0, 820, true), false);
  assert.equal(countIsFinal(true, 1180, 0, true), false);
  assert.equal(countIsFinal(true, 48, 820, true), false, "a squeezed stage is not a page");
  assert.equal(countIsFinal(true, 390, 700, true), true, "a phone still has pages");
});

test("the footer says Counting pages while the text is not settled", () => {
  assert.equal(
    pageLabelText({ page: 0, count: 18, final: false, spread: false }),
    "Counting pages",
  );
});

test("the chapter count never looks like a page count", () => {
  // Shadow Slave opened with one placeholder page for each of its 18 parts.
  // The footer must not say 18 pages before the book is measured.
  assert.equal(
    pageLabelText({ page: 0, count: 18, final: false, spread: false }),
    "Counting pages",
  );
});

test("a delayed font gives the same count before and after document.fonts.ready", () => {
  // The first measure reads the fallback font and says 18 pages. The measure
  // after the font arrives says 4. The reader shows no count on the first one,
  // and the count that it does show is the settled one, before and after.
  const before = pageLabelText({ page: 0, count: 18, final: false, spread: false });
  assert.equal(before, "Counting pages");

  const measured = pageLabelText({ page: 0, count: 4, final: false, spread: false });
  assert.equal(measured, "Counting pages", "the same text, so no count");

  const settled = pageLabelText({ page: 0, count: 4, final: true, spread: false });
  assert.equal(settled, "Page 1 of 4");

  const again = pageLabelText({ page: 0, count: 4, final: true, spread: false });
  assert.equal(again, settled, "a second measure of the same text agrees");
});

test("the later measure wins when two measures disagree", () => {
  const first = pageLabelText({ page: 0, count: 18, final: true, spread: false });
  const later = pageLabelText({ page: 0, count: 4, final: true, spread: false });
  assert.equal(first, "Page 1 of 18");
  assert.equal(later, "Page 1 of 4");
  assert.notEqual(first, later, "the count on screen is the one from the last measure");
});

test("a spread names both pages", () => {
  assert.equal(pageLabelText({ page: 0, count: 4, final: true, spread: true }), "Page 1-2 of 4");
  assert.equal(pageLabelText({ page: 2, count: 4, final: true, spread: true }), "Page 3-4 of 4");
});
