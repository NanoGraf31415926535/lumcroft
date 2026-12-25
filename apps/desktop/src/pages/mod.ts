// The shared part of the pages: the page state, the themes and the small helpers.
//
// Each page lives in its own file next to this one.

import { liftCover } from "../motion";
import { starRow } from "../stars";
import type { LanguageCode } from "../i18n";
import type {
  Appearance,
  BookRating,
  CatalogBook,
  Collection,
  Cover,
  LibraryEntry,
  Settings,
} from "../types";

// The one list of themes lives in `theme.ts` and `themes.json`. The pages read
// it from here, and the viewer never keeps a second list.
export { THEMES } from "../theme";
export type { Theme } from "../theme";

export type HelpPage =
  | "home"
  | "library"
  | "reading"
  | "store"
  | "settings"
  | "themes"
  | "notifications"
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
  /// Save the chosen interface language in the account settings.
  setLanguage?: (language: LanguageCode) => void;
  setTheme: (theme: string, origin?: Element | null) => void;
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
  /// Open the Admin page from the Library menu when the live account is admin.
  goAdmin?: () => void;
  /// Check for a desktop app update from the Library menu.
  checkForUpdates?: () => void;
  /// Show the first five minutes card again from Help.
  replayGuide: () => void;
  /// A book that came from the store is now on the shelf.
  storeAdded: (entry: LibraryEntry) => void;
  /// Open the page of one store book, before it is added.
  openStoreBook: (book: CatalogBook) => void;
}

export interface PageState {
  books: LibraryEntry[];
  collections: Collection[];
  settings: Settings;
  appearance: Appearance;
  notice: string | null;
  /// The latest folder scan line, shown on the folder books screen.
  folderOutcome: string | null;
  /// True only when the live `/v1/auth/me` answer says the account is admin.
  isAdmin?: boolean;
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
    .map((word) => word.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? "")
    .filter(Boolean)
    .slice(0, 2)
    .join("");
}

export function formatOf(entry: LibraryEntry): string {
  if (entry.path.startsWith("http")) {
    return "WEB";
  }
  const dot = entry.path.lastIndexOf(".");
  return dot === -1 ? "book" : entry.path.slice(dot + 1).toUpperCase();
}

/** The image address of a cover: a remote page picture or a stored data URL. */
export function coverSource(cover: Cover | null | undefined): string | null {
  if (!cover) {
    return null;
  }
  if (cover.url) {
    return cover.url;
  }
  if (!cover.data_base64) {
    return null;
  }
  return `data:${cover.media_type || "image/jpeg"};base64,${cover.data_base64}`;
}

/** The site name of a web address, without `www.`. */
export function siteLabelOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || url;
  } catch {
    return url;
  }
}

/** True when a value is a web address rather than a person's name. */
export function isAddress(value: string | null | undefined): boolean {
  const text = (value ?? "").trim();
  if (!text) {
    return false;
  }
  return (
    /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/i.test(text) ||
    /^[^\s]+\.[a-z]{2,}(?:[/?#].*)?$/i.test(text)
  );
}

/** The line under a book title: a real author, or the saved page's site. */
export function displayAuthor(entry: Pick<LibraryEntry, "author" | "path">): string {
  const author = (entry.author ?? "").trim();
  if (author && !isAddress(author)) {
    return author;
  }
  if (/^https?:\/\//i.test(entry.path)) {
    return siteLabelOf(entry.path);
  }
  return "Unknown author";
}

/** Draw the designed cover of a saved page: its site, title and page lines. */
export function paintPageCover(cover: HTMLElement, title: string, site: string): void {
  cover.classList.add("is-page");
  const top = element("span", "cover-page-site", site);
  const rule = element("span", "cover-page-rule");
  const name = element("span", "cover-page-title", title);
  const lines = element("span", "cover-page-lines");
  lines.setAttribute("aria-hidden", "true");
  cover.append(top, rule, name, lines);
}

/** A cover as the eye sees it: an image when there is one, a designed page
 * cover for a saved web page, and letters when neither is available. */
export function coverOf(entry: LibraryEntry, tag = true): HTMLElement {
  const cover = element("div", "cover");
  const source = coverSource(entry.cover);
  const webPage = /^https?:\/\//i.test(entry.path);
  if (source) {
    const image = element("img");
    image.src = source;
    image.alt = "";
    cover.append(image);
  } else if (webPage) {
    paintPageCover(cover, entry.title, siteLabelOf(entry.path));
  } else {
    cover.classList.add("is-letters");
    cover.textContent = initials(entry.title);
  }
  if (tag && !source && !webPage) {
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
  const author = displayAuthor(entry);
  button.title = `${entry.title} by ${author === "Unknown author" ? "an unknown author" : author}`;
  const text = element("span", "book-text");
  text.append(element("span", "card-title", entry.title));
  text.append(element("span", "card-author", author));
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
