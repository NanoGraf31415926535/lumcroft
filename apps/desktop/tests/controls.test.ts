import assert from "node:assert/strict";
import test from "node:test";

import { nextEnabled, snapValue, stepValue, valueFromX } from "../src/control-math.ts";

test("a slider value sits on the step grid and never leaves the range", () => {
  assert.equal(snapValue(7.4, 0, 10, 1), 7);
  assert.equal(snapValue(7.5, 0, 10, 1), 8);
  assert.equal(snapValue(-4, 0, 10, 1), 0);
  assert.equal(snapValue(40, 0, 10, 1), 10);
  assert.equal(snapValue(1.21, 1.2, 2.4, 0.05), 1.2);
  assert.equal(snapValue(1.24, 1.2, 2.4, 0.05), 1.25);
});

test("the pointer maps to a value from the left end to the right end", () => {
  assert.equal(valueFromX(0, 0, 200, 0, 100, 1), 0);
  assert.equal(valueFromX(200, 0, 200, 0, 100, 1), 100);
  assert.equal(valueFromX(100, 0, 200, 0, 100, 1), 50);
  assert.equal(valueFromX(80, 20, 160, 0, 10, 1), 4);
  assert.equal(valueFromX(-30, 0, 200, 0, 100, 1), 0);
});

test("arrow keys move one step, Home and End move to the ends", () => {
  assert.equal(stepValue(5, 0, 10, 1, 1), 6);
  assert.equal(stepValue(5, 0, 10, 1, -1), 4);
  assert.equal(stepValue(0, 0, 10, 1, -1), 0);
  assert.equal(stepValue(10, 0, 10, 1, 1), 10);
  assert.equal(stepValue(5, 0, 10, 1, "home"), 0);
  assert.equal(stepValue(5, 0, 10, 1, "end"), 10);
  assert.equal(stepValue(5, 0, 100, 1, "pageUp"), 15);
  assert.equal(stepValue(5, 0, 100, 1, "pageDown"), 0);
});

test("a list skips a disabled row and can stop at the end", () => {
  const rows = [{}, { disabled: true }, {}, {}];
  assert.equal(nextEnabled(rows, 0, 1), 2);
  assert.equal(nextEnabled(rows, 2, -1), 0);
  assert.equal(nextEnabled(rows, 3, 1), 0);
  assert.equal(nextEnabled(rows, 3, 1, false), 3);
  assert.equal(nextEnabled(rows, 0, -1, false), 0);
});
