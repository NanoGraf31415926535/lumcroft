// One icon set: one grid, one stroke, one size scale.
//
// These checks run without a window. They read the source, so a new icon that
// breaks the grid, a second stroke width or a stray size fails here.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const src = join(root, "src");

function walk(folder: string, want: (name: string) => boolean): string[] {
  const found: string[] = [];
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) {
      found.push(...walk(path, want));
    } else if (want(name)) {
      found.push(path);
    }
  }
  return found;
}

const sources = walk(src, (name) => /\.(ts|css)$/.test(name));
const iconsFile = join(src, "icons.ts");
// The provider marks are filled brand logos, not icons of the app's set.
const brandMarks = join(src, "account", "marks.ts");
const iconSource = readFileSync(iconsFile, "utf8");

test("only the icon file draws a path", () => {
  const marks = ["viewBox", "stroke-width", "stroke-linecap", "stroke-linejoin"];
  const offenders: string[] = [];
  for (const path of sources) {
    if (path === iconsFile || path === brandMarks) {
      continue;
    }
    const text = readFileSync(path, "utf8");
    for (const mark of marks) {
      if (text.includes(mark)) {
        offenders.push(`${path} has ${mark}`);
      }
    }
  }
  assert.deepEqual(offenders, [], offenders.join("\n"));
});

test("every icon is one path on a 24 grid", () => {
  const block = iconSource.split("export const ICON_PATHS")[1]?.split("\n};\n")[0] ?? "";
  const paths = [...block.matchAll(/"([^"]+)"/g)]
    .map((match) => match[1] ?? "")
    .filter((value) => value.startsWith("M"));
  assert.equal(paths.length, 33, "one path for every name");
  for (const path of paths) {
    assert.match(path, /^M/, `a path starts with a move: ${path}`);
    // A path may step by a relative amount, so a value is checked by size: a
    // number larger than the grid means the drawing left the 24 box.
    const numbers = [...path.matchAll(/-?\d+(?:\.\d+)?/g)].map((match) => Number(match[0]));
    assert.ok(numbers.length > 1, `${path} has points`);
    for (const number of numbers) {
      assert.ok(Math.abs(number) <= 24, `${number} leaves the 24 grid in ${path}`);
    }
  }
});

test("the stroke is one width and one shape", () => {
  const widths = [...iconSource.matchAll(/stroke-width", "([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(widths, ["1.5"]);
  assert.match(iconSource, /stroke-linecap", "round"/);
  assert.match(iconSource, /stroke-linejoin", "round"/);
  assert.match(iconSource, /viewBox", "0 0 24 24"/);
});

test("every icon is drawn at one of the four sizes", () => {
  const offenders: string[] = [];
  for (const path of sources) {
    if (path === iconsFile) {
      continue;
    }
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(/icon\([^;]*?size:\s*(\d+)/g)) {
      offenders.push(`${path}: size ${match[1]}`);
    }
  }
  assert.deepEqual(offenders, [], `use ICON_SIZE.inline, rail, header or feature\n${offenders.join("\n")}`);
});
