// Regression tests for the hardening fixes: reader turn controls and layout
// keys, and the flat settings columns shared with the desktop shelf.

import assert from "node:assert/strict";
import test from "node:test";

import { turnPlan } from "../src/feel.ts";
import { defaultSettings, pageGeometryKey, samePageSettings } from "../src/settings-defaults.ts";
import { shelfDocumentOf, shelfOfDocument } from "../src/platform/web-shelf.ts";

test("the page-turn speed and style reach the turn plan", () => {
  const base = defaultSettings();
  assert.deepEqual(turnPlan({ ...base, turn: "slide", animation_ms: 140 }, false), {
    duration: 140,
    style: "slide",
  });
  assert.deepEqual(turnPlan({ ...base, turn: "fade", animation_ms: 200 }, false), {
    duration: 200,
    style: "fade",
  });
  assert.deepEqual(turnPlan({ ...base, turn: "off", animation_ms: 200 }, false), {
    duration: 0,
    style: "off",
  });
  assert.deepEqual(turnPlan({ ...base, turn: "slide", animation_ms: 0 }, false), {
    duration: 0,
    style: "off",
  });
  assert.deepEqual(turnPlan({ ...base, turn: "fade", animation_ms: 320 }, true), {
    duration: 0,
    style: "off",
  });
  assert.deepEqual(turnPlan({ ...base, turn: "slide", animation_ms: 320, reduced_motion: true }, false), {
    duration: 0,
    style: "off",
  });
});

test("the spread switch is part of the layout key and makes a new measure", () => {
  const settings = defaultSettings();
  const single = pageGeometryKey({ ...settings, spread: false }, 900, 700, false, "literata");
  const spread = pageGeometryKey({ ...settings, spread: true }, 900, 700, false, "literata");
  assert.notEqual(single, spread);
  assert.notEqual(
    pageGeometryKey(settings, 900, 700, false, "literata"),
    pageGeometryKey({ ...settings, font_size: settings.font_size + 1 }, 900, 700, false, "literata"),
  );
});

test("a change of turn style or sound is not a page-shape change", () => {
  const base = defaultSettings();
  assert.equal(samePageSettings(base, { ...base, turn: "fade" }), true);
  assert.equal(samePageSettings(base, { ...base, animation_ms: 320 }), true);
  assert.equal(samePageSettings(base, { ...base, reduced_motion: true }), true);
  assert.equal(samePageSettings(base, { ...base, page_turn_sound: true }), true);
  assert.equal(samePageSettings(base, { ...base, font_size: base.font_size + 1 }), false);
  assert.equal(samePageSettings(base, { ...base, spread: !base.spread }), false);
});

test("the web shelf writes and reads the desktop flat settings columns", () => {
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    ratings: {},
    sessions: [],
    settings: {
      ...defaultSettings(),
      font_family: "sans" as const,
      font: "inter",
      font_size: 22,
      line_height: 1.8,
      page_margin: 72,
      theme: "dark" as const,
      spread: false,
    },
    theme: "nord",
    name: "Artem",
    collections: [],
    members: {},
  };
  const document = shelfDocumentOf(state);
  const columns = document.settings as Record<string, unknown>;
  assert.equal(columns.font, "sans", "the flat font column holds the family, not the face id");
  assert.equal(columns.margin, 1.8, "the flat margin column is page_margin / 40");
  assert.equal(columns.theme, "dark");
  assert.equal(columns.layout, "single");

  // A flat-only document written by the desktop app comes back to the reader.
  const desktopOnly = {
    ...document,
    settings: {
      theme: "paper",
      font: "sans",
      size: 22,
      line_height: 1.8,
      margin: 1.2,
      layout: "spread",
      extra: {},
    },
  };
  const back = shelfOfDocument(desktopOnly).settings;
  assert.equal(back.theme, "light", "the old paper default maps to the light reading page");
  assert.equal(back.font_family, "sans");
  assert.equal(back.font, "", "an empty face id lets the family pick the face");
  assert.equal(back.font_size, 22);
  assert.equal(back.line_height, 1.8);
  assert.equal(back.page_margin, 48);
  assert.equal(back.spread, true);
});
