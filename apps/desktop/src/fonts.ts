// The one list of fonts.
//
// Every face the reader can use is in `fonts.json`, and every file is in
// `public/fonts`, with the licences next to it. To change the list, change that
// file; no other module holds a font name. `node tools/fetch-fonts.mjs`
// downloads the faces and writes both the list and the licence file.
//
// A test checks that every file is there, that every file is a font, that every
// face names its licence, and that the list is one list.

import data from "./fonts.json" with { type: "json" };
import type { Settings } from "./types";

/// The shape of a face, used for the fallback and the small note in the panel.
export type FontKind = "serif" | "sans" | "mono" | "slab";

/// One file of a face, with the weights it covers. "400 700" is a variable
/// file; "400" and "700" are two fixed files.
export interface FontFile {
  file: string;
  weight: string;
}

/// One face of the list.
export interface FontFace {
  id: string;
  name: string;
  kind: FontKind;
  note: string;
  /// The licence of the face, such as OFL-1.1.
  licence: string;
  /// The lightest and the heaviest weight the face has.
  weight: [number, number];
  files: FontFile[];
  /// The characters that the Latin file holds, in CSS form.
  unicodeRange: string;
}

const file = data as { version: number; default: string; fonts: FontFace[] };

/// Every face, in the order of the list.
export const FONTS: FontFace[] = file.fonts;

/// The face of a new reader.
export const DEFAULT_FONT = file.default;

/// The face after the name of a book format that has no font of its own.
const KIND_FALLBACK: Record<FontKind, string> = {
  serif: "literata",
  slab: "literata",
  sans: "inter",
  mono: "jetbrains-mono",
};

/// The face with this id, or the default face when the id is unknown.
export function fontById(id: string | null | undefined): FontFace {
  return (
    FONTS.find((face) => face.id === id) ??
    FONTS.find((face) => face.id === DEFAULT_FONT) ??
    (FONTS[0] as FontFace)
  );
}

/// The face that a book format asks for, such as the serif of a novel.
export function fontForKind(kind: string | null | undefined): FontFace {
  const known = FONTS.some((face) => face.kind === kind) ? (kind as FontKind) : "serif";
  return fontById(KIND_FALLBACK[known]);
}

/// The face that the settings show. An older settings file has no face id, so
/// the face comes from its font family.
export function faceOf(settings: Settings): FontFace {
  return settings.font ? fontById(settings.font) : fontForKind(settings.font_family);
}

/// Every weight that the files of a face hold. A variable file holds a range,
/// such as 400 to 700; two fixed files hold their two weights only.
export function weightsOf(face: FontFace): number[] {
  const found = new Set<number>();
  for (const part of face.files) {
    const numbers = part.weight.trim().split(/\s+/).map(Number);
    const last = numbers[numbers.length - 1] as number;
    const first = numbers[0] as number;
    if (numbers.length === 1) {
      found.add(first);
    } else {
      for (let weight = first; weight <= last; weight += 50) {
        found.add(weight);
      }
    }
  }
  return [...found].sort((first, second) => first - second);
}

/// True when the face has more than one weight to choose from.
export function hasWeights(face: FontFace): boolean {
  return weightsOf(face).length > 1;
}

/// The distance between two weights of a face, for its one slider.
export function weightStep(face: FontFace): number {
  const weights = weightsOf(face);
  let step = 0;
  for (let index = 1; index < weights.length; index += 1) {
    const gap = (weights[index] as number) - (weights[index - 1] as number);
    step = step === 0 ? gap : Math.min(step, gap);
  }
  return step === 0 ? 50 : step;
}

/// A weight that the face can draw. A fixed face keeps its one weight, and a
/// face of two files picks the nearer of them.
export function weightIn(face: FontFace, weight: number): number {
  let best = weightsOf(face)[0] as number;
  for (const option of weightsOf(face)) {
    if (Math.abs(option - weight) <= Math.abs(best - weight)) {
      best = option;
    }
  }
  return best;
}

/// The CSS font stack of a face: the face itself, then a like system face.
export function fontStack(face: FontFace): string {
  const fallback =
    face.kind === "mono"
      ? 'ui-monospace, "SF Mono", Menlo, Consolas, monospace'
      : face.kind === "sans"
        ? '-apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif'
        : 'Georgia, "Times New Roman", serif';
  return `"${face.name}", ${fallback}`;
}

/// The settings with this face chosen, and a weight that the face can draw.
///
/// The old font family is kept in step, because the shelf keeps it for the
/// terminal reader, which has its own faces.
export function withFont(settings: Settings, id: string): Settings {
  const face = fontById(id);
  return {
    ...settings,
    font: face.id,
    font_family: face.kind === "slab" ? "serif" : face.kind,
    font_weight: weightIn(face, settings.font_weight),
  };
}

/// The `@font-face` rules of every bundled file.
///
/// The rules are built from the list, so a face that is in the list is loaded,
/// and a file that is not in the list is never asked for.
export function fontFaceCss(): string {
  const rules: string[] = [];
  for (const face of FONTS) {
    for (const part of face.files) {
      rules.push(
        [
          "@font-face{",
          `font-family:"${face.name}";`,
          `src:url("/fonts/${part.file}") format("woff2");`,
          `font-weight:${part.weight};`,
          "font-style:normal;",
          "font-display:swap;",
          `unicode-range:${face.unicodeRange};`,
          "}",
        ].join(""),
      );
    }
  }
  return rules.join("\n");
}

/**
 * Put every bundled face in the document once.
 *
 * The faces are loaded from the app folder, which works in the window and in a
 * browser preview, because `public` is copied as it is.
 */
export function installFonts(target: Document = document): void {
  if (target.querySelector("style[data-pagefold-fonts]")) {
    return;
  }
  const style = target.createElement("style");
  style.dataset.pagefoldFonts = "true";
  style.textContent = fontFaceCss();
  target.head.append(style);
}
