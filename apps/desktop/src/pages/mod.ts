// The shared part of the pages: the page state, the themes and the small helpers.
//
// Each page lives in its own file next to this one.

import type { Appearance, Collection, LibraryEntry, Settings } from "../types";

export interface PageHandlers {
  openFile: () => void;
  openEntry: (entry: LibraryEntry) => void;
  openUrl: (url: string) => void;
  removeBook: (path: string) => void;
  addToCollection: (path: string, collection: string) => void;
  saveSettings: (settings: Settings) => void;
  setTheme: (theme: string) => void;
  setName: (name: string) => void;
  goStore: () => void;
  /// A book that came from the store is now on the shelf.
  storeAdded: (entry: LibraryEntry) => void;
}

export interface PageState {
  books: LibraryEntry[];
  collections: Collection[];
  settings: Settings;
  appearance: Appearance;
  notice: string | null;
}

/** The name of the theme, and the reading theme it stands for. */
export const THEMES: { name: string; label: string; base: Settings["theme"] }[] = [
  { name: "paper", label: "Paper", base: "light" },
  { name: "sepia", label: "Sepia", base: "sepia" },
  { name: "nord", label: "Nord", base: "light" },
  { name: "forest", label: "Forest", base: "light" },
  { name: "ink", label: "Ink", base: "dark" },
  { name: "night", label: "Night", base: "black" },
];

export const THEME_PREVIEW: Record<string, { bg: string; ink: string; soft: string }> = {
  paper: { bg: "#fbf9f4", ink: "#3f3a33", soft: "#8a8377" },
  sepia: { bg: "#f7efdc", ink: "#4e412f", soft: "#8a7c66" },
  nord: { bg: "#f2f6fa", ink: "#26323c", soft: "#6b7c8c" },
  forest: { bg: "#f1f6ef", ink: "#22312a", soft: "#63756a" },
  ink: { bg: "#232830", ink: "#e5e8ee", soft: "#9aa3b1" },
  night: { bg: "#171a1f", ink: "#e2e5ea", soft: "#8b929e" },
};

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

export function bookButton(entry: LibraryEntry, handlers: PageHandlers): HTMLElement {
  const button = element("button", "book-card");
  button.type = "button";
  button.title = `${entry.title} by ${entry.author ?? "an unknown author"}`;
  button.append(coverOf(entry), element("span", "card-title", entry.title));
  button.append(element("span", "card-author", entry.author ?? "Unknown author"));
  button.addEventListener("click", () => handlers.openEntry(entry));
  return button;
}
