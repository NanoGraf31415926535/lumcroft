// The settings of a reader that has never changed anything.
//
// The shell, the browser preview, the Type panel and the reader all start
// from this one copy. A page that changes a value writes it through
// `settings-store.ts`, so every view sees the same reading page.

import { DEFAULT_FONT } from "./fonts";
import type { Settings } from "./types";

/// The type and the page of a new reader.
export function defaultSettings(): Settings {
  return {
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
    turn: "slide",
    animation_ms: 200,
    reduced_motion: false,
    page_turn_sound: false,
    reader_service: true,
  };
}

/// True when two settings show the same page. The reader uses it to skip a
/// measure of a book that already has these settings.
export function sameSettings(first: Settings | null, second: Settings | null): boolean {
  return JSON.stringify(first) === JSON.stringify(second);
}
