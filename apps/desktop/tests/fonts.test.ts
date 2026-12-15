// The font list is the one place a reader finds a face.
//
// Run with `npm test`. The test reads `src/fonts.json`, checks that every file
// is in `public/fonts` and is a font, that every face names its licence, and
// that the weight a family can draw stays inside what the file holds.

import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  DEFAULT_FONT,
  FONTS,
  faceOf,
  fontById,
  fontFaceCss,
  fontForKind,
  fontStack,
  hasWeights,
  weightIn,
  weightStep,
  weightsOf,
  withFont,
} from "../src/fonts.ts";
import type { FontFace } from "../src/fonts.ts";
import type { Settings } from "../src/types.ts";

/// The type of a reader that has never changed anything, as the app builds it.
/// The copy lives in `src/settings-defaults.ts`; this one keeps the test clear
/// of the app modules that a browser needs.
const freshType: Settings = {
  version: 2,
  font_family: "serif",
  font: DEFAULT_FONT,
  font_size: 19,
  font_weight: 400,
  line_height: 1.7,
  text_width: 640,
  page_margin: 48,
  alignment: "justified",
  hyphenation: true,
  indent: 1.6,
  paragraph_spacing: 0,
  paragraph_indent: true,
  theme: "light",
  spread: false,
  animation_ms: 320,
  reduced_motion: false,
  page_turn_sound: false,
  reader_service: true,
};

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const fontDir = join(app, "public", "fonts");
const listFile = join(app, "src", "fonts.json");
const licences = join(fontDir, "LICENCES.md");

const raw = JSON.parse(readFileSync(listFile, "utf8")) as {
  version: number;
  default: string;
  fonts: FontFace[];
};

test("the list holds twelve faces or more and sixteen at most", () => {
  assert.ok(FONTS.length >= 12, `only ${FONTS.length} faces`);
  assert.ok(FONTS.length <= 16, `${FONTS.length} faces is more than the bundle holds`);
  assert.equal(FONTS.length, raw.fonts.length, "the app reads the list as it is");
  assert.ok(FONTS.some((face) => face.id === DEFAULT_FONT), "the default is in the list");
});

test("every face has a plain id and a name of its own", () => {
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const face of FONTS) {
    assert.match(face.id, /^[a-z0-9-]+$/, `bad id ${face.id}`);
    assert.ok(face.name.trim().length > 0, `${face.id} has no name`);
    assert.ok(face.note.trim().length > 0, `${face.id} has no note`);
    assert.ok(!ids.has(face.id), `two faces share the id ${face.id}`);
    assert.ok(!names.has(face.name), `two faces share the name ${face.name}`);
    ids.add(face.id);
    names.add(face.name);
  }
});

test("the list holds serifs, sans faces, a slab, a mono and a face for hard text", () => {
  const of = (kind: FontFace["kind"]) => FONTS.filter((face) => face.kind === kind);
  assert.ok(of("serif").length >= 5, "long reading needs several serifs");
  assert.ok(of("sans").length >= 3, "a few clean sans faces");
  assert.ok(of("slab").length >= 1, "a slab");
  assert.ok(of("mono").length >= 1, "a mono for code in books");
  assert.ok(
    FONTS.some((face) => face.id === "opendyslexic"),
    "a face for readers who find text hard",
  );
});

test("every font file is there, is a font, and is small", () => {
  for (const face of FONTS) {
    assert.ok(face.files.length > 0, `${face.id} has no file`);
    for (const part of face.files) {
      const path = join(fontDir, part.file);
      const size = statSync(path).size;
      assert.ok(size > 4_000, `${part.file} is only ${size} bytes`);
      assert.ok(size < 150_000, `${part.file} is ${size} bytes, too big to bundle`);
      const head = readFileSync(path).subarray(0, 4).toString("latin1");
      assert.equal(head, "wOF2", `${part.file} is not a WOFF2 font`);
    }
  }
});

test("the folder holds no font that the list forgets", () => {
  const files = readdirSync(fontDir).filter((name) => name.endsWith(".woff2"));
  const listed = new Set(FONTS.flatMap((face) => face.files.map((part) => part.file)));
  for (const file of files) {
    assert.ok(listed.has(file), `${file} is in the folder but not in the list`);
  }
  assert.equal(files.length, listed.size, "every listed file is in the folder");
});

test("every face names its licence, and the licence file is there", () => {
  const text = readFileSync(licences, "utf8");
  for (const face of FONTS) {
    assert.equal(face.licence, "OFL-1.1", `${face.id} is not under the free licence`);
    assert.ok(text.includes(face.name), `${face.name} has no line in LICENCES.md`);
    assert.ok(text.includes(face.licence), `${face.name} does not name its licence`);
  }
  const ofl = readFileSync(join(fontDir, "OFL-1.1.txt"), "utf8");
  assert.ok(ofl.includes("SIL Open Font License, Version 1.1"), "the licence text is there");
});

test("the faces cover the Latin letters and the punctuation of a book", () => {
  for (const face of FONTS) {
    assert.ok(face.unicodeRange.includes("U+0000-00FF"), `${face.id} has no Latin letters`);
    assert.ok(
      /U\+20[0-9A-F]{2}/.test(face.unicodeRange),
      `${face.id} has no curly quotes and dashes`,
    );
  }
});

test("the CSS asks for every file with the weight it holds", () => {
  const css = fontFaceCss();
  for (const face of FONTS) {
    assert.ok(css.includes(`font-family:"${face.name}"`), `${face.id} has no rule`);
    for (const part of face.files) {
      assert.ok(css.includes(`/fonts/${part.file}`), `${part.file} is not loaded`);
      assert.ok(
        css.includes(`font-weight:${part.weight}`),
        `${part.file} does not say its weight`,
      );
    }
    assert.equal((css.match(new RegExp(`font-family:"${face.name}"`, "g")) ?? []).length, face.files.length);
  }
});

test("a family draws only the weights it has", () => {
  for (const face of FONTS) {
    const [light, heavy] = face.weight;
    const weights = weightsOf(face);
    assert.ok(light <= 400 && heavy >= 400, `${face.id} cannot draw a normal line`);
    assert.ok(heavy <= 800, `${face.id} is heavier than the panel offers`);
    assert.ok(hasWeights(face) ? light < heavy : light === heavy);
    assert.equal(weights[0], light, `${face.id} starts at another weight than its lightest file`);
    assert.equal(weights[weights.length - 1], heavy, `${face.id} ends at another weight`);
    assert.equal(weightIn(face, 200), light, `${face.id} goes lighter than its lightest`);
    assert.equal(weightIn(face, 900), heavy, `${face.id} goes heavier than its heaviest`);
    assert.ok(weights.includes(weightIn(face, 550)), `${face.id} picked a weight it has no file for`);
    assert.ok(weightStep(face) >= 50, `${face.id} has a step of its own`);
  }
  const fixed = FONTS.filter((face) => !hasWeights(face));
  assert.deepEqual(
    fixed.map((face) => face.id),
    ["opendyslexic"],
    "only the face with one weight has no weight row",
  );
  const twoFiles = FONTS.filter((face) => face.files.length === 2);
  assert.ok(twoFiles.length >= 3, "a few faces come as two fixed files");
  for (const face of twoFiles) {
    const expected = face.id === "newsreader" ? [400, 500] : [400, 700];
    assert.deepEqual(weightsOf(face), expected, `${face.id} offers a weight it has no file for`);
    assert.equal(
      weightStep(face),
      expected[1]! - expected[0]!,
      `${face.id} slider offers a weight it has no file for`,
    );
  }
});

test("a face picks the fallback of its kind and keeps the old family in step", () => {
  assert.match(fontStack(fontById("newsreader")), /Newsreader.*Georgia/);
  assert.match(fontStack(fontById("jetbrains-mono")), /monospace/);
  assert.match(fontStack(fontById("inter")), /sans-serif/);
  assert.match(fontStack(fontById("bitter")), /Georgia/, "a slab falls back to a serif");

  assert.equal(fontById("no-such-face").id, DEFAULT_FONT);
  assert.equal(fontForKind("mono").kind, "mono");
  assert.equal(fontForKind(undefined).kind, "serif");

  const settings = withFont(freshType, "jetbrains-mono");
  assert.equal(settings.font, "jetbrains-mono");
  assert.equal(settings.font_family, "mono");
  assert.equal(settings.font_weight, 400);
  assert.equal(withFont(settings, "opendyslexic").font_weight, 400, "one weight stays one");
});

test("an old settings file with no face keeps the family it had", () => {
  assert.equal(faceOf({ ...freshType, font: "" }).kind, "serif");
  assert.equal(faceOf({ ...freshType, font: "", font_family: "sans" }).kind, "sans");
  assert.equal(faceOf({ ...freshType, font: "", font_family: "mono" }).id, "jetbrains-mono");
});

test("a new reader starts on a face of the list", () => {
  assert.ok(FONTS.some((face) => face.id === DEFAULT_FONT));
  assert.equal(fontById(DEFAULT_FONT).id, DEFAULT_FONT);
  assert.ok(freshType.font_weight >= 300 && freshType.font_weight <= 800);
  assert.ok(freshType.indent >= 0 && freshType.paragraph_spacing >= 0);
});
