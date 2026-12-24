// The theme file is the one place a colour may live.
//
// Run with `npm test`. The test reads `src/themes.json`, checks that every
// theme is complete and readable, and fails when a colour literal appears in
// any other file of the app or of the terminal reader.

import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { CSV_THEMES, THEMES, contrastRatio, parseThemesCsv, themeByName } from "../src/theme.ts";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const repo = join(app, "..", "..");
const themeFile = join(app, "src", "themes.json");
// The Google mark keeps its own brand colours, which are not theme colours.
const brandMarks = join(app, "src", "account", "marks.ts");

const TOKENS = [
  "page",
  "surface",
  "raised",
  "text",
  "muted",
  "accent",
  "onAccent",
  "accentSoft",
  "border",
  "focus",
  "selection",
  "selectionText",
  "rail",
  "header",
  "readerPaper",
  "readerText",
  "readerBorder",
  "card",
  "row",
  "dialog",
  "button",
  "buttonText",
  "scrollbar",
  "danger",
  "warning",
  "success",
  "info",
  "tintSoft",
  "tint",
  "tintStrong",
  "shadow",
  "shadowSoft",
  "overlay",
  "gutterShade",
  "leafShade",
] as const;

const BASES = ["light", "sepia", "dark", "black"];

interface RawTheme {
  name: string;
  order: number;
  label: string;
  note: string;
  base: string;
  colors: Record<string, string>;
  highlights: string[];
}

const raw = JSON.parse(readFileSync(themeFile, "utf8")) as {
  version: number;
  themes: Record<string, RawTheme>;
};
const rawThemes = Object.values(raw.themes);

/** Every file under a folder, with the extensions the product uses. */
function filesUnder(folder: string, extensions: string[]): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(folder)) {
    const path = join(folder, entry);
    if (statSync(path).isDirectory()) {
      found.push(...filesUnder(path, extensions));
    } else if (extensions.some((extension) => entry.endsWith(extension))) {
      found.push(path);
    }
  }
  return found;
}

// A colour, not a function that happens to start with the same letters.
const COLOUR = /#[0-9a-fA-F]{3,8}\b|rgba?\(\s*[\d.]|hsla?\(\s*[\d.]/;
const NAMED =
  /:\s*(white|black|red|blue|green|gray|grey|silver|navy|teal|maroon|olive|purple|orange|pink|brown|gold|cream|beige)\b/i;
const RUST_COLOUR =
  /Color::(Rgb|Black|White|Red|Green|Yellow|Magenta|Cyan|Gray|DarkGray|LightRed|LightGreen|LightYellow|LightBlue|LightMagenta|LightCyan)\b/;

test("the list holds twelve themes or more", () => {
  assert.ok(rawThemes.length >= 12, `only ${rawThemes.length} themes`);
  const names = rawThemes.map((theme) => theme.name);
  assert.equal(new Set(names).size, names.length, "two themes share a name");
});

test("every theme has a name, a note and a base", () => {
  for (const theme of rawThemes) {
    assert.match(theme.name, /^[a-z0-9-]+$/, `bad name ${theme.name}`);
    assert.ok(theme.label.trim().length > 0, `${theme.name} has no label`);
    assert.ok(theme.note.trim().length > 0, `${theme.name} has no note`);
    assert.ok(BASES.includes(theme.base), `${theme.name} has base ${theme.base}`);
    assert.equal(typeof theme.order, "number", `${theme.name} has no order`);
    assert.equal(theme.highlights.length, 5, `${theme.name} needs five highlights`);
    for (const highlight of theme.highlights) {
      assert.match(highlight, /^#[0-9a-f]{6}$/i, `${theme.name} highlight ${highlight}`);
    }
  }
});

test("every theme defines every token", () => {
  for (const theme of rawThemes) {
    for (const token of TOKENS) {
      const value = theme.colors[token];
      assert.equal(typeof value, "string", `${theme.name} has no ${token}`);
      assert.ok(value.length > 0, `${theme.name} has an empty ${token}`);
    }
    const extra = Object.keys(theme.colors).filter(
      (key) => !(TOKENS as readonly string[]).includes(key),
    );
    assert.deepEqual(extra, [], `${theme.name} has unknown tokens ${extra.join(", ")}`);
  }
});

test("the app reads the file in its own order", () => {
  assert.equal(THEMES.length, rawThemes.length);
  const orders = THEMES.map((theme) => theme.order);
  assert.deepEqual([...orders].sort((a, b) => a - b), orders);
  for (const theme of THEMES) {
    assert.equal(theme.colors.page, rawThemes.find((one) => one.name === theme.name)?.colors.page);
  }
});

test("text is readable on its own background", () => {
  const pairs: Array<[string, string, number]> = [
    ["text", "page", 4.5],
    ["text", "surface", 4.5],
    ["text", "raised", 4.5],
    ["text", "card", 4.5],
    ["text", "row", 4.5],
    ["text", "dialog", 4.5],
    ["text", "rail", 4.5],
    ["text", "header", 4.5],
    ["text", "button", 4.5],
    ["buttonText", "button", 4.5],
    ["selectionText", "selection", 4.5],
    ["muted", "page", 4.5],
    ["muted", "surface", 4.5],
    ["readerText", "readerPaper", 4.5],
    ["onAccent", "accent", 4.5],
    ["accent", "page", 3],
    ["accent", "surface", 3],
  ];
  for (const theme of rawThemes) {
    for (const [ink, paper, need] of pairs) {
      const value = contrastRatio(theme.colors[ink]!, theme.colors[paper]!);
      assert.ok(
        value >= need,
        `${theme.name}: ${ink} on ${paper} is ${value.toFixed(2)}, needs ${need}`,
      );
    }
  }
});

test("a row keeps commas inside colour functions, and every overlay keeps its dim layer", () => {
  const parsed = parseThemesCsv(
    [
      "token,paper,ink",
      'overlay,rgba(0, 0, 0, 0.28),"rgba(10, 20, 30, 0.55)"',
      "shadow,0 1px 2px rgba(0, 0, 0, 0.2),inset 0 0 0 1px rgba(0, 0, 0, 0.3)",
      "highlight1,#ffee88,#334455",
    ].join("\n"),
  );
  assert.equal(parsed.paper?.colors.overlay, "rgba(0, 0, 0, 0.28)");
  assert.equal(parsed.ink?.colors.overlay, "rgba(10, 20, 30, 0.55)");
  assert.equal(parsed.paper?.colors.shadow, "0 1px 2px rgba(0, 0, 0, 0.2)");
  for (const theme of THEMES) {
    const overlay = theme.colors.overlay;
    assert.match(overlay, /^rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\.\d+\s*\)$/, `${theme.name} overlay: ${overlay}`);
    assert.equal(CSV_THEMES[theme.name]?.colors.overlay, overlay);
  }
});

test("the old reader names still find a theme", () => {
  assert.equal(themeByName("dark").name, "ink");
  assert.equal(themeByName("black").name, "night");
  assert.equal(themeByName("light").name, "paper");
  assert.equal(themeByName("no-such-theme").name, "leather");
});

test("no colour lives outside the theme file", () => {
  const appFiles = [...filesUnder(join(app, "src"), [".css", ".ts"]), join(app, "index.html")];
  const cliFiles = filesUnder(join(repo, "crates", "lumcroft-cli", "src"), [".rs"]);
  const offenders: string[] = [];

  for (const file of appFiles) {
    if (file === themeFile || file === brandMarks) {
      continue;
    }
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        if (COLOUR.test(line) || NAMED.test(line)) {
          offenders.push(`${relative(repo, file)}:${index + 1}: ${line.trim()}`);
        }
      });
  }
  for (const file of cliFiles) {
    const readingScreen = file.endsWith(join("reader", "themes.rs"));
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        if (COLOUR.test(line) || (!readingScreen && RUST_COLOUR.test(line))) {
          offenders.push(`${relative(repo, file)}:${index + 1}: ${line.trim()}`);
        }
      });
  }
  assert.deepEqual(offenders, [], `colours outside themes.json:\n${offenders.join("\n")}`);
});
