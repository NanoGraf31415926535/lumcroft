// The designed loading and failed screens shown while a file opens.

import { errorMessage } from "./api";
import type { Cover } from "./types";

export function loadingScreen(
  host: string,
  noteText = "Fetching the page and setting the type.",
): HTMLElement {
  const screen = document.createElement("div");
  screen.className = "loading";
  screen.setAttribute("role", "status");
  screen.setAttribute("aria-live", "polite");
  const site = document.createElement("p");
  site.className = "loading-site";
  site.textContent = host;
  const note = document.createElement("p");
  note.className = "loading-note";
  note.textContent = noteText;
  screen.append(site, note);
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
  kicker.textContent = "Pagefold";
  const art = document.createElement("div");
  art.className = "cover open-failed-cover";
  if (cover?.data_base64) {
    const image = document.createElement("img");
    image.setAttribute(
      "src",
      `data:${cover.media_type || "image/jpeg"};base64,${cover.data_base64}`,
    );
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

