// The designed loading and failed screens shown while a file opens.

import { errorMessage } from "./api";
import type { Cover } from "./types";
import { coverSource, initials } from "./pages/mod";

export interface LoadingScreenOptions {
  cover?: Cover | null;
  title?: string;
}

export function loadingScreen(
  host: string,
  noteText = "Fetching the page and setting the type.",
  options: LoadingScreenOptions = {},
): HTMLElement {
  const screen = document.createElement("div");
  screen.className = "loading";
  screen.setAttribute("role", "status");
  screen.setAttribute("aria-live", "polite");
  const block = document.createElement("div");
  block.className = "loading-block";
  const cover = document.createElement("div");
  cover.className = "cover loading-cover";
  const source = coverSource(options.cover ?? null);
  if (source) {
    const image = document.createElement("img");
    image.setAttribute("src", source);
    image.setAttribute("alt", "");
    cover.append(image);
  } else {
    cover.className = "cover loading-cover is-letters";
    cover.textContent = initials(options.title ?? host);
  }
  const title = document.createElement("div");
  title.className = "skeleton-line loading-title";
  title.setAttribute("aria-hidden", "true");
  const author = document.createElement("div");
  author.className = "skeleton-line loading-author";
  author.setAttribute("aria-hidden", "true");
  const site = document.createElement("p");
  site.className = "loading-site";
  site.textContent = host;
  const note = document.createElement("p");
  note.className = "loading-note";
  note.textContent = noteText;
  block.append(cover, title, author, site, note);
  screen.append(block);
  return screen;
}

/// One plain sentence for an open error, with the parser wrapper removed.
export function plainOpenReason(error: unknown): string {
  const text = errorMessage(error);
  return text
    .replace(/^cannot parse PDF:\s*/i, "")
    .replace(/^invalid document:\s*/i, "")
    .trim() || "The file could not be opened.";
}

/// A designed failed state for a file that cannot open, with a plain reason.
export function failedScreen(
  name: string,
  reason: string,
  actions: { back: () => void; another: () => void },
  cover: Cover | null = null,
): HTMLElement {
  const screen = document.createElement("section");
  screen.className = "open-failed";
  screen.setAttribute("role", "alert");
  const kicker = document.createElement("p");
  kicker.className = "open-failed-kicker";
  kicker.textContent = "Lumcroft";
  const art = document.createElement("div");
  art.className = "cover open-failed-cover";
  const source = coverSource(cover);
  if (source) {
    const image = document.createElement("img");
    image.setAttribute("src", source);
    image.setAttribute("alt", "");
    art.append(image);
  } else {
    art.className = "cover open-failed-cover is-letters";
    art.textContent = name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word.charAt(0).toUpperCase())
      .join("");
  }
  const title = document.createElement("h1");
  title.textContent = "Cannot open this book";
  const file = document.createElement("p");
  file.className = "open-failed-file";
  file.textContent = name;
  const line = document.createElement("p");
  line.className = "open-failed-reason";
  line.textContent = reason;
  const row = document.createElement("div");
  row.className = "open-failed-actions";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "primary-button";
  back.textContent = "Back to the library";
  back.addEventListener("click", actions.back);
  const another = document.createElement("button");
  another.type = "button";
  another.className = "chrome-button";
  another.textContent = "Open another file";
  another.addEventListener("click", actions.another);
  row.append(back, another);
  screen.append(art, kicker, title, file, line, row);
  return screen;
}

