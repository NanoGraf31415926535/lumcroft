// The feel rules: tap thirds, swipes, turn length, scrubber and reading time.

import assert from "node:assert/strict";
import test from "node:test";

import {
  LONGEST_TURN,
  isTap,
  pageAt,
  readingTime,
  swipeTurn,
  tapZone,
  turnDuration,
} from "../src/feel.ts";

test("a tap on the left third goes back and on the right third goes forward", () => {
  assert.equal(tapZone(10, 0, 900), "back");
  assert.equal(tapZone(299, 0, 900), "back");
  assert.equal(tapZone(450, 0, 900), "middle");
  assert.equal(tapZone(601, 0, 900), "forward");
  assert.equal(tapZone(890, 0, 900), "forward");
});

test("the thirds count from the page, not from the window", () => {
  assert.equal(tapZone(110, 100, 900), "back");
  assert.equal(tapZone(400, 100, 900), "middle");
  assert.equal(tapZone(820, 100, 900), "forward");
});

test("a tap is a touch that did not move, and a swipe is long and sideways", () => {
  assert.ok(isTap(3, -4));
  assert.ok(!isTap(12, 0));
  assert.equal(swipeTurn(-80, 10), "forward");
  assert.equal(swipeTurn(80, 10), "backward");
  assert.equal(swipeTurn(-40, 0), null, "a short move is not a turn");
  assert.equal(swipeTurn(-60, 80), null, "a mostly vertical move is not a turn");
});

test("a slide or a fade takes the chosen time, and a reduced motion takes none", () => {
  const slide = { turn: "slide" as const, animation_ms: 200, reduced_motion: false };
  assert.equal(turnDuration(slide, false), 200);
  assert.equal(turnDuration({ ...slide, turn: "fade" }, false), 200);
  assert.equal(turnDuration({ ...slide, turn: "off" }, false), 0);
  assert.equal(turnDuration({ ...slide, reduced_motion: true }, false), 0);
  assert.equal(turnDuration(slide, true), 0);
  assert.equal(turnDuration({ ...slide, animation_ms: 5000 }, false), LONGEST_TURN);
  assert.equal(turnDuration({ ...slide, animation_ms: 0 }, false), 0);
});

test("the scrubber lands on the page under the hand", () => {
  const rows = [
    { firstPage: 0, pages: 10 },
    { firstPage: 10, pages: 5 },
    { firstPage: 15, pages: 10 },
  ];
  assert.deepEqual(pageAt(rows, 0), { section: 0, page: 0 });
  assert.deepEqual(pageAt(rows, 9), { section: 0, page: 9 });
  assert.deepEqual(pageAt(rows, 10), { section: 1, page: 0 });
  assert.deepEqual(pageAt(rows, 14), { section: 1, page: 4 });
  assert.deepEqual(pageAt(rows, 24), { section: 2, page: 9 });
  assert.deepEqual(pageAt(rows, 99), { section: 2, page: 9 }, "past the end is the last page");
  assert.equal(pageAt([], 3), null);
});

test("the end of the book says how long it was", () => {
  assert.equal(readingTime(10), "12 minutes");
  assert.equal(readingTime(50), "1 hour");
  assert.equal(readingTime(225), "4.5 hours");
});
