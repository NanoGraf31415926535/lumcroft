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
    version: 3,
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
    theme: "dark",
    spread: true,
    turn: "slide",
    animation_ms: 200,
    reduced_motion: false,
    page_turn_sound: false,
    reader_service: true,
    voice: "",
    voice_speed: 1,
    voice_pitch: 1,
    language: "",
    translate_book: false,
    translate_target: "",
    show_original: false,
  };
}

/// True when two settings show the same page. The reader uses it to skip a
/// measure of a book that already has these settings.
export function sameSettings(first: Settings | null, second: Settings | null): boolean {
  return JSON.stringify(first) === JSON.stringify(second);
}

/// Set a new app language. A translation target that was following the old
/// app language follows the new one; an explicit different target stays.
/// An empty target already means "follow the app language".
export function withAppLanguage(settings: Settings, language: string): Settings {
  const previous = (settings.language ?? "").trim().toLowerCase();
  const target = (settings.translate_target ?? "").trim();
  const followsApp =
    target !== "" && previous !== "" && target.toLowerCase() === previous;
  return {
    ...settings,
    language,
    translate_target: followsApp ? "" : target,
  };
}

/// True when two settings show the same page. The voice settings do not move
/// a word, so a change of voice, speed or pitch never measures the book again.
export function samePageSettings(first: Settings | null, second: Settings | null): boolean {
  if (!first || !second) {
    return first === second;
  }
  const pageShape = (settings: Settings) =>
    JSON.stringify({
      ...settings,
      voice: "",
      voice_speed: 0,
      voice_pitch: 0,
      translate_book: false,
      translate_target: "",
      show_original: false,
      // These change how a page turns or sounds, not how it is set.
      turn: "",
      animation_ms: 0,
      reduced_motion: false,
      page_turn_sound: false,
    });
  return pageShape(first) === pageShape(second);
}

/// The parts of the page layout that decide the page count. A change to any of
/// them needs a new measure. The page-turn style and its length are not here.
export function pageGeometryKey(
  settings: Settings,
  width: number,
  height: number,
  compact: boolean,
  faceId: string,
): string {
  return [
    width,
    height,
    faceId,
    settings.font_weight,
    settings.font_size,
    settings.line_height,
    settings.text_width,
    settings.page_margin,
    settings.alignment,
    settings.hyphenation,
    settings.indent,
    settings.paragraph_spacing,
    settings.spread ? "spread" : "single",
    compact ? "compact" : "wide",
  ].join(":");
}
