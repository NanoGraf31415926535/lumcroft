// The reader decides one page or two from the window it is in.
//
// Run with `npm test`. The rules are plain functions in `src/layout.ts`, so the
// test needs no window and no fonts.

import assert from "node:assert/strict";
import test from "node:test";

import { GUTTER, layoutPages, spreadOfPage, spreadStarts } from "../src/layout.ts";

/// A serif at 19 px. One character is about 8.9 px wide, which is what the
/// canvas says for Iowan Old Style at that size.
const SERIF = { font_size: 19, line_height: 1.7, advance: 8.9, preferred: 640, compact: false };
/// The window has a header and a footer, and a stage margin of 48 px a side.
const PAGE_HEIGHT = 640;
const MARGIN = 48;

/** What the reader decides for a window of this size. */
function decide(width: number, height = 820, compact = false) {
  return layoutPages({
    ...SERIF,
    width: width - MARGIN * 2,
    height: height - MARGIN * 2,
    compact,
  });
}

test("a window of 1180 shows two pages", () => {
  const layout = decide(1180);
  assert.equal(layout.pages, 2);
  assert.equal(layout.column, 522);
  assert.equal(layout.window, 522 * 2 + GUTTER);
  assert.equal(layout.side, 0);
  // 522 / 8.9 = 58.6 characters on a line.
  assert.ok(layout.chars >= 52 && layout.chars <= 78, `chars ${layout.chars}`);
});

test("a window of 1440 shows two pages and keeps a margin", () => {
  const layout = decide(1440);
  assert.equal(layout.pages, 2);
  assert.equal(layout.column, 652);
  assert.equal(layout.window, 1344);
  assert.equal(layout.side, 0);
  assert.ok(Math.abs(layout.chars - 73.3) < 0.2, `chars ${layout.chars}`);
});

test("a window of 1600 does not make the line too long", () => {
  const layout = decide(1600);
  assert.equal(layout.pages, 2);
  // 74 characters is the top of the comfortable range.
  assert.equal(layout.column, Math.floor(74 * SERIF.advance));
  assert.ok(layout.chars <= 74);
  // The leftover space is the same on both sides, so the book stays centered.
  assert.equal(layout.side, (1504 - layout.window) / 2);
  assert.ok(layout.side > 0);
});

test("a window of 900 shows one page of the asked measure", () => {
  const layout = decide(900);
  assert.equal(layout.pages, 1);
  assert.equal(layout.column, 640);
  assert.equal(layout.window, 640);
  assert.equal(layout.side, 82);
  assert.ok(Math.abs(layout.chars - 71.9) < 0.2, `chars ${layout.chars}`);
});

test("a window of 420 fills the small page", () => {
  const layout = decide(420, 380);
  assert.equal(layout.pages, 1);
  assert.equal(layout.column, 420 - MARGIN * 2);
  assert.equal(layout.side, 0);
});

test("a phone keeps one page however wide it is", () => {
  assert.equal(decide(1600, 820, true).pages, 1);
});

test("the two-page spread switch turns the second page off", () => {
  const layout = layoutPages({
    ...SERIF,
    width: 1084,
    height: 640,
    preferred: 640,
    spread: false,
  });
  assert.equal(layout.pages, 1);
  assert.equal(layout.window, 640);
});

test("the measure from the type panel is kept inside the range", () => {
  const narrow = layoutPages({
    ...SERIF,
    width: 1504,
    height: 640,
    preferred: 200,
  });
  assert.equal(narrow.pages, 2);
  assert.ok(narrow.chars >= 52);

  const wide = layoutPages({
    ...SERIF,
    width: 1504,
    height: 640,
    preferred: 2000,
  });
  assert.ok(wide.chars <= 74);
});

test("a bigger font needs a wider column, and the page follows", () => {
  // The same window holds two pages at 16 px and only one page at 24 px,
  // because two comfortable columns no longer fit next to each other.
  const small = layoutPages({ ...SERIF, width: 1084, height: 640, font_size: 16, advance: 7.5 });
  const large = layoutPages({ ...SERIF, width: 1084, height: 640, font_size: 24, advance: 11.3 });
  assert.equal(small.pages, 2);
  assert.equal(large.pages, 1);
  assert.ok(large.column > small.column - 1);
  assert.ok(large.chars < small.chars);
});

test("two pages never leave a blank page at the end", () => {
  assert.deepEqual(spreadStarts(1, 2), [0]);
  assert.deepEqual(spreadStarts(2, 2), [0]);
  assert.deepEqual(spreadStarts(3, 2), [0, 1]);
  assert.deepEqual(spreadStarts(4, 2), [0, 2]);
  assert.deepEqual(spreadStarts(5, 2), [0, 2, 3]);
  assert.deepEqual(spreadStarts(6, 2), [0, 2, 4]);
  for (const count of [1, 2, 3, 4, 5, 9, 20]) {
    for (const start of spreadStarts(count, 2)) {
      assert.ok(start >= 0 && start < count, `start ${start} of ${count}`);
      // The right page of the spread exists, or the spread is a single page.
      assert.ok(start + 1 < count || count === 1, `blank right page in ${count}`);
    }
  }
});

test("one page layout has one step for every page", () => {
  assert.deepEqual(spreadStarts(4, 1), [0, 1, 2, 3]);
});

test("a saved page stays on the screen in the pair", () => {
  assert.equal(spreadOfPage([0, 2, 4], 0), 0);
  assert.equal(spreadOfPage([0, 2, 4], 1), 0);
  assert.equal(spreadOfPage([0, 2, 4], 3), 2);
  assert.equal(spreadOfPage([0, 2, 3], 4), 3);
});
