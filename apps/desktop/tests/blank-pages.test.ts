// A page on the screen always holds words or a picture.
//
// Run with `npm test`. A part that is shorter than the page window must be one
// page, not a page and a blank half. A part that holds only empty wrappers must
// say so, not draw a sheet with nothing on it.

import assert from "node:assert/strict";
import test from "node:test";

import { blocksHaveContent } from "../src/contents.ts";
import { flowWidthFor, pageColumns, pagesInSpread } from "../src/layout.ts";
import type { Block } from "../src/types.ts";

function text(value: string): Block {
  return { type: "paragraph", content: { text: value, spans: [] } };
}

const image: Block = {
  type: "image",
  src: "cover.jpg",
  alt: "",
  media_type: "image/jpeg",
};

test("a short part is one page, not a page with a blank half", () => {
  // The flow is two columns wide, but only the first column has text. The old
  // rule kept both columns, so the spread showed a page with no text.
  assert.deepEqual(pageColumns([0], 2), [0]);
  assert.deepEqual(pageColumns([1], 2), [1]);
});

test("a column with no text is skipped, and a part with nothing gets one page", () => {
  assert.deepEqual(pageColumns([0, 2], 3), [0, 2]);
  assert.deepEqual(pageColumns([], 2), [0]);
});

test("a long part keeps its own flow box after a short part is measured", () => {
  // The reader measures every part with the one flow box. A short last part
  // used to leave the box three columns wide, so pages after the third page
  // of a twelve-page part sat outside the box and were drawn as blank paper.
  const pageWidth = 486;
  const gap = 40;
  const window = 1012;
  const short = [0, 1, 2];
  const long = Array.from({ length: 12 }, (_, index) => index);
  assert.equal(flowWidthFor(short, pageWidth, gap, window), 1538);
  const box = flowWidthFor(long, pageWidth, gap, window);
  assert.equal(box, 6272);
  assert.ok(box > flowWidthFor(short, pageWidth, gap, window));
  for (const column of long) {
    assert.ok(
      column * (pageWidth + gap) + pageWidth <= box,
      `page ${String(column + 1)} is outside the flow box and would be blank`,
    );
  }
});

test("a one page part fills the window alone", () => {
  assert.equal(pagesInSpread(1, true), 1);
  assert.equal(pagesInSpread(2, true), 2);
  assert.equal(pagesInSpread(3, true), 2);
  assert.equal(pagesInSpread(3, false), 1);
});

test("empty wrappers are not text a page can show", () => {
  // The Novel Phoenix export keeps a wrapper with a space in it around a
  // chapter, and a chapter break can leave the wrapper alone on a page.
  assert.equal(blocksHaveContent([text("   ")]), false);
  assert.equal(blocksHaveContent([]), false);
  assert.equal(blocksHaveContent([text("The hall was quiet.")]), true);
  assert.equal(blocksHaveContent([image]), true);
});
