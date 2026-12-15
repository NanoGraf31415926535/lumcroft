// The shared part of the pages: the page state, the themes and the small helpers.
//
// Each page lives in its own file next to this one.

import { liftCover } from "../motion";
import { starRow } from "../stars";
import type { Appearance, BookRating, Collection, LibraryEntry, Settings } from "../types";

// The one list of themes lives in `theme.ts` and `themes.json`. The pages read
// it from here, and the viewer never keeps a second list.
export { THEMES } from "../theme";
export type { Theme } from "../theme";

export type HelpPage =
  | "home"
  | "library"
  | "reading"
  | "stats"
  | "store"
  | "settings"
  | "themes"
  | "folders"
  | "browser"
  | "account"
  | "help";

export interface PageHandlers {
  openFile: () => void;
  /// Open a book. `fromStart` begins at the first page, not the saved page.
  openEntry: (entry: LibraryEntry, fromStart?: boolean) => void;
  /// Open the details screen of a book, before it is read or while it is read.
  openDetails: (entry: LibraryEntry) => void;
  openUrl: (url: string) => void;
  /// The stars or the note of a book changed. The cards follow at once.
  ratingChanged: (path: string, rating: BookRating | null) => void;
  removeBook: (path: string) => void;
  addToCollection: (path: string, collection: string) => void;
  saveSettings: (settings: Settings) => void;
  setTheme: (theme: string) => void;
  setName: (name: string) => void;
  goStore: () => void;
  goLibrary: () => void;
  goFolders: () => void;
  /// The folder scan changed the shelf. `outcome` is its one line, or null.
  foldersChanged: (books: LibraryEntry[], outcome: string | null) => void;
  /// Go to a page from Help. The reader is opened by `openReaderPanel`.
  goPage: (page: HelpPage) => void;
  /// Open the last book, and the named reader panel when there is one.
  openReaderPanel: (panel?: "type" | "contents" | "listen" | "ai" | "search") => void;
  /// Open Help from the Library menu.
  goHelp: () => void;
  /// Open Stats from the Library menu.
  goStats: () => void;
  /// Show the first-run guide again from Help.
  replayGuide: () => void;
  /// A book that came from the store is now on the shelf.
  storeAdded: (entry: LibraryEntry) => void;
}

export interface PageState {
  books: LibraryEntry[];
  collections: Collection[];
  settings: Settings;
  appearance: Appearance;
  notice: string | null;
  /// The latest folder scan line, shown on the folder books screen.
  folderOutcome: string | null;
}

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

export function initials(title: string): string {
  return title
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");
}

export function formatOf(entry: LibraryEntry): string {
  if (entry.path.startsWith("http")) {
    return "web";
  }
  const dot = entry.path.lastIndexOf(".");
  return dot === -1 ? "book" : entry.path.slice(dot + 1).toUpperCase();
}

/** A cover as the eye sees it: an image when there is one, letters when not. */
export function coverOf(entry: LibraryEntry, tag = true): HTMLElement {
  const cover = element("div", "cover");
  if (entry.cover) {
    const image = element("img");
    image.src = `data:${entry.cover.media_type};base64,${entry.cover.data_base64}`;
    image.alt = "";
    cover.append(image);
  } else {
    cover.classList.add("is-letters");
    cover.textContent = initials(entry.title);
  }
  if (tag && !entry.cover) {
    cover.append(element("span", "tag", formatOf(entry)));
  }
  return cover;
}

export function percentOf(entry: LibraryEntry): number {
  return Math.round(Math.min(1, Math.max(0, entry.position.percent)) * 100);
}

export function greeting(name: string): string {
  const hour = new Date().getHours();
  const part = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const trimmed = name.trim();
  return trimmed ? `${part}, ${trimmed}` : part;
}

/// A small mark on a book row: it came from a folder, or its file is missing.
export function sourceMark(entry: LibraryEntry): HTMLElement | null {
  const hasFolder = entry.from_folder === true;
  const isMissing = entry.missing === true;
  if (!hasFolder && !isMissing) {
    return null;
  }
  const marks = element("span", "book-marks");
  if (hasFolder) {
    marks.append(element("span", "book-mark", "Folder"));
  }
  if (isMissing) {
    marks.append(element("span", "book-mark is-missing", "Missing"));
  }
  return marks;
}

export function bookButton(entry: LibraryEntry, handlers: PageHandlers): HTMLElement {
  const button = element("button", "book-card");
  button.type = "button";
  button.title = `${entry.title} by ${entry.author ?? "an unknown author"}`;
  const text = element("span", "book-text");
  text.append(element("span", "card-title", entry.title));
  text.append(element("span", "card-author", entry.author ?? "Unknown author"));
  const mark = sourceMark(entry);
  if (mark) {
    text.append(mark);
  }
  if (entry.rating && entry.rating > 0) {
    const rating = element("span", "card-rating");
    rating.append(starRow({ value: entry.rating, size: 12, label: "Your rating" }));
    text.append(rating);
  }
  const percent = percentOf(entry);
  const meta = element("span", "card-meta");
  const bar = element("span", "progress");
  const fill = element("span");
  fill.style.width = `${percent}%`;
  bar.append(fill);
  meta.append(bar, element("span", "meta-percent", `${percent}%`));
  text.append(meta);
  button.append(coverOf(entry), text);
  button.addEventListener("click", () => {
    liftCover(button.querySelector(".cover"), entry.path);
    handlers.openDetails(entry);
  });
  return button;
}
