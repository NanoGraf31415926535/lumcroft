// The one list of themes.
//
// The app, the reader and the terminal reader in `crates/pagefold-cli` all read
// the same file, `themes.json`. To add a theme, add one entry there. No code
// changes are needed in any of the three places.
//
// Every colour of the product comes from a token here. No CSS file and no
// other module holds a colour literal, and a test checks that.

import data from "./themes.json" with { type: "json" };
import csvText from "../../../docs/themes.csv?raw";
import { inkWipe } from "./transitions";

export type ThemeBase = "light" | "sepia" | "dark" | "black";

/// Every colour one theme defines. The names follow the job, not the colour.
export interface ThemeColors {
  /// The app page behind everything.
  page: string;
  /// Panels and bars that sit on the page.
  surface: string;
  /// A surface that sits on a surface, such as a card in a panel.
  raised: string;
  /// Body text.
  text: string;
  /// Secondary text: labels, hints, counts.
  muted: string;
  /// Links, the active rail item and the brand mark.
  accent: string;
  /// Text that sits on the accent.
  onAccent: string;
  /// A quiet accent, such as a chip or a cover.
  accentSoft: string;
  /// Lines and edges.
  border: string;
  /// The ring of a focused control.
  focus: string;
  /// The background of selected text.
  selection: string;
  /// The colour of selected text.
  selectionText: string;
  /// The rail behind the navigation.
  rail: string;
  /// The bar above a page.
  header: string;
  /// The paper of a book page in the reader.
  readerPaper: string;
  /// The text of a book page.
  readerText: string;
  /// The edge of a book page.
  readerBorder: string;
  /// A book card on the shelf.
  card: string;
  /// One row of the settings page.
  row: string;
  /// A panel that opens over the page.
  dialog: string;
  /// The face of a button.
  button: string;
  /// The words on a button.
  buttonText: string;
  /// The thumb of a scrollbar.
  scrollbar: string;
  /// A message about a failure.
  danger: string;
  /// A warning or a limit reached.
  warning: string;
  /// A finished or successful step.
  success: string;
  /// A quiet note of information.
  info: string;
  /// The faintest fill, such as the head of a table.
  tintSoft: string;
  /// A light fill, such as inline code or a hovered row.
  tint: string;
  /// A firmer fill, such as a pressed row.
  tintStrong: string;
  /// The shadow of the book.
  shadow: string;
  /// The shadow of a card.
  shadowSoft: string;
  /// The dark layer behind a panel.
  overlay: string;
  /// The fold between two pages.
  gutterShade: string;
  /// The shade of a page that turns.
  leafShade: string;
}

/// One theme: a name, a short note, and every colour it needs.
export interface Theme {
  name: string;
  /// The place of the theme in the list.
  order: number;
  label: string;
  note: string;
  /// The reading mode of the theme. The shelf keeps it for the terminal.
  base: ThemeBase;
  colors: ThemeColors;
  /// Five marker colours, for highlights and notes.
  highlights: string[];
}

/// The CSS variable that carries each token.
const VARIABLES: Record<keyof ThemeColors, string> = {
  page: "--bg",
  surface: "--surface",
  raised: "--raised",
  text: "--ink",
  muted: "--muted",
  accent: "--accent",
  onAccent: "--accent-ink",
  accentSoft: "--accent-soft",
  border: "--line",
  focus: "--focus",
  selection: "--selection",
  selectionText: "--selection-ink",
  rail: "--rail-bg",
  header: "--header-bg",
  readerPaper: "--reader-paper",
  readerText: "--reader-ink",
  readerBorder: "--reader-line",
  card: "--card",
  row: "--row",
  dialog: "--dialog",
  button: "--button",
  buttonText: "--button-ink",
  scrollbar: "--scrollbar",
  danger: "--danger",
  warning: "--warning",
  success: "--success",
  info: "--info",
  tintSoft: "--tint-soft",
  tint: "--tint",
  tintStrong: "--tint-strong",
  shadow: "--shadow",
  shadowSoft: "--shadow-soft",
  overlay: "--overlay",
  gutterShade: "--gutter-shade",
  leafShade: "--leaf-shade",
};

const file = data as { version: number; themes: Record<string, Omit<Theme, "name">> };

/// One parsed column of the CSV table: its colour tokens and its highlights.
export interface CsvTheme {
  colors: Record<string, string>;
  highlights: string[];
}

/// Split one row of the theme table. A comma inside a quoted cell or inside
/// a colour function such as a translucent overlay belongs to the value, not the row.
export function splitThemeRow(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  let depth = 0;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth = Math.max(0, depth - 1);
    }
    if (char === "," && depth === 0) {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

/// Read the theme CSV table: one row per token, one column per theme.
/// Throws a plain error when the table has no token column or no themes.
export function parseThemesCsv(text: string): Record<string, CsvTheme> {
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    throw new Error("The theme table is empty.");
  }
  const header = splitThemeRow(lines[0]!);
  if ((header[0] ?? "").trim() !== "token") {
    throw new Error("The theme table must start with a token column.");
  }
  const names = header.slice(1).map((name) => name.trim());
  const out: Record<string, CsvTheme> = {};
  for (const name of names) {
    out[name] = { colors: {}, highlights: [] };
  }
  for (const line of lines.slice(1)) {
    const cells = splitThemeRow(line);
    const token = cells[0] ?? "";
    names.forEach((name, index) => {
      const value = cells[index + 1] ?? "";
      if (!value) {
        return;
      }
      const highlight = /^highlight(\d+)$/.exec(token);
      if (highlight) {
        out[name]!.highlights[Number(highlight[1]) - 1] = value;
      } else {
        out[name]!.colors[token] = value;
      }
    });
  }
  return out;
}

/// The themes read from docs/themes.csv, the table the app ships with.
export const CSV_THEMES: Record<string, CsvTheme> = parseThemesCsv(csvText);

/// Every theme, in the order of the file. Colours and highlights come from the
/// CSV table so a theme can be edited there; names, notes and base come from
/// themes.json.
export const THEMES: Theme[] = Object.entries(file.themes)
  .map(([name, theme]) => ({
    name,
    ...theme,
    colors: { ...theme.colors, ...(CSV_THEMES[name]?.colors ?? {}) } as ThemeColors,
    highlights: CSV_THEMES[name]?.highlights.length === 5 ? CSV_THEMES[name]!.highlights : theme.highlights,
  }))
  .sort((first, second) => first.order - second.order);

export const DEFAULT_THEME = "leather";

const STORE_KEY = "pagefold.theme";

/// Old names of the reader themes, kept so a saved shelf still finds its look.
const ALIASES: Record<string, string> = {
  light: "paper",
  dark: "ink",
  black: "night",
};

/** The theme with this name, or the default theme when the name is unknown. */
export function themeByName(name: string | null | undefined): Theme {
  const wanted = name ? (ALIASES[name] ?? name) : null;
  return THEMES.find((theme) => theme.name === wanted) ?? THEMES[0]!;
}

/** The name of the theme that was last used, or the default theme. */
export function storedTheme(): string {
  try {
    return themeByName(window.localStorage.getItem(STORE_KEY)).name;
  } catch {
    return DEFAULT_THEME;
  }
}

/**
 * Put one theme on the whole document: the shell, the pages, the reader and
 * every panel. One call changes the look of the app.
 */
export function applyTheme(name: string, origin?: Element | null): Theme {
  const theme = themeByName(name);
  const root = document.documentElement;
  const changed = root.dataset?.theme !== theme.name;
  for (const [token, value] of Object.entries(theme.colors)) {
    root.style.setProperty(VARIABLES[token as keyof ThemeColors], value);
  }
  theme.highlights.forEach((value, index) => {
    root.style.setProperty(`--highlight-${index + 1}`, value);
  });
  root.dataset.theme = theme.name;
  root.dataset.mode = theme.base;
  root.style.colorScheme = theme.base === "light" || theme.base === "sepia" ? "light" : "dark";
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.content = theme.colors.header;
  }
  try {
    window.localStorage.setItem(STORE_KEY, theme.name);
  } catch {
    // A window that keeps no storage still shows the theme for this session.
  }
  if (changed && origin) {
    inkWipe(origin);
  }
  return theme;
}

/**
 * The CSS variables of one theme, without touching the document.
 *
 * A screen that wears a palette of its own, such as the door, sets these on
 * its own root element. Every value still comes from `themes.json`.
 */
export function themeVariables(name: string): Record<string, string> {
  const theme = themeByName(name);
  const values: Record<string, string> = {};
  for (const [token, value] of Object.entries(theme.colors)) {
    values[VARIABLES[token as keyof ThemeColors]] = value;
  }
  return values;
}

/** The contrast of two colours, from 1 to 21. */
export function contrastRatio(first: string, second: string): number {
  const lighter = Math.max(relativeLuminance(first), relativeLuminance(second));
  const darker = Math.min(relativeLuminance(first), relativeLuminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

function relativeLuminance(value: string): number {
  const [red = 0, green = 0, blue = 0] = channels(value);
  const parts = [red, green, blue].map((channel) => {
    const ratio = channel / 255;
    return ratio <= 0.03928 ? ratio / 12.92 : Math.pow((ratio + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * parts[0]! + 0.7152 * parts[1]! + 0.0722 * parts[2]!;
}

/** The three channels of a colour such as 1a2b3c. */
export function channels(value: string): number[] {
  const clean = value.trim().replace("#", "");
  const size = clean.length === 3 ? 1 : 2;
  return [0, 1, 2].map((index) =>
    Number.parseInt(clean.slice(index * size, index * size + size) || "0", 16),
  );
}
