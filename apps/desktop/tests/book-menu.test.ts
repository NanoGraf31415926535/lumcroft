import assert from "node:assert/strict";
import test from "node:test";

import { bookMenuRows } from "../src/book-menu.ts";

test("the book menu has the same rows in the same order everywhere", () => {
  const rows = bookMenuRows({ bookmark: false });
  assert.deepEqual(
    rows.map((row) => row.label),
    ["Open", "Read", "Book details", "Add a bookmark", "Rate", "Remove"],
  );
  assert.deepEqual(
    rows.map((row) => row.key),
    ["O", "R", "D", "B", "T", "Del"],
  );
});

test("Add a bookmark is greyed until a book is open", () => {
  const closed = bookMenuRows({ bookmark: false });
  assert.equal(closed.find((row) => row.action === "bookmark")?.disabled, true);
  const open = bookMenuRows({ bookmark: true });
  assert.equal(open.find((row) => row.action === "bookmark")?.disabled, false);
});

test("only Remove is the danger row", () => {
  const rows = bookMenuRows({ bookmark: true });
  assert.deepEqual(
    rows.filter((row) => row.danger).map((row) => row.action),
    ["remove"],
  );
});
