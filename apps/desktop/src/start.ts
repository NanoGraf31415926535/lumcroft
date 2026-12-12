// The start screen: a website field, recent books as cards, and the open button.

import type { LibraryEntry } from "./types";

export interface StartHandlers {
  onOpenFile: () => void;
  onOpenEntry: (entry: LibraryEntry) => void;
  onOpenUrl: (url: string) => void;
  onPaste: () => Promise<string>;
  onRemove: (path: string) => void;
  onClear: () => void;
}

function initials(title: string): string {
  return title
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");
}

function card(entry: LibraryEntry, handlers: StartHandlers): HTMLElement {
  const element = document.createElement("article");
  element.className = "card";

  const open = document.createElement("button");
  open.className = "card-open";
  open.type = "button";
  open.title = entry.path;
  open.addEventListener("click", () => handlers.onOpenEntry(entry));

  const cover = document.createElement("div");
  cover.className = "card-cover";
  if (entry.cover) {
    const image = document.createElement("img");
    image.src = `data:${entry.cover.media_type};base64,${entry.cover.data_base64}`;
    image.alt = "";
    cover.append(image);
  } else {
    cover.classList.add("is-empty");
    const letters = document.createElement("span");
    letters.textContent = initials(entry.title);
    cover.append(letters);
  }

  const body = document.createElement("div");
  body.className = "card-body";
  const title = document.createElement("span");
  title.className = "card-title";
  title.textContent = entry.title;
  const author = document.createElement("span");
  author.className = "card-author";
  const isWeb = entry.path.startsWith("http");
  author.textContent = isWeb
    ? `Web - ${entry.author ?? "site"}`
    : entry.author ?? "Unknown author";
  const progress = document.createElement("div");
  progress.className = "card-progress";
  const bar = document.createElement("span");
  bar.className = "card-progress-bar";
  const percent = Math.round(Math.min(1, Math.max(0, entry.position.percent)) * 100);
  bar.style.width = `${percent}%`;
  const label = document.createElement("span");
  label.className = "card-percent";
  label.textContent = `${percent}%`;
  progress.append(bar, label);

  body.append(title, author, progress);
  open.append(cover, body);
  element.append(open);

  const remove = document.createElement("button");
  remove.className = "card-remove";
  remove.type = "button";
  remove.textContent = "Remove";
  remove.addEventListener("click", (event) => {
    event.stopPropagation();
    handlers.onRemove(entry.path);
  });
  element.append(remove);
  return element;
}

/** The field where a web address is typed or pasted. */
function urlBar(handlers: StartHandlers): HTMLElement {
  const form = document.createElement("form");
  form.className = "url-bar";

  const input = document.createElement("input");
  input.type = "text";
  input.className = "url-input";
  input.placeholder = "https://example.com/article";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", "Web address");

  const open = document.createElement("button");
  open.className = "primary-button";
  open.type = "submit";
  open.textContent = "Open website";

  const paste = document.createElement("button");
  paste.className = "chrome-button";
  paste.type = "button";
  paste.textContent = "Paste";
  paste.addEventListener("click", () => {
    void handlers.onPaste().then((text) => {
      if (text.trim()) {
        input.value = text.trim();
        input.focus();
      }
    });
  });

  form.append(input, open, paste);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = input.value.trim();
    if (value) {
      handlers.onOpenUrl(value);
    }
  });
  return form;
}

/** Build the start screen. */
export function startScreen(
  entries: LibraryEntry[],
  handlers: StartHandlers,
  message: string | null,
): HTMLElement {
  const screen = document.createElement("div");
  screen.className = "start";

  const header = document.createElement("header");
  header.className = "start-header";
  const brand = document.createElement("div");
  const name = document.createElement("h1");
  name.textContent = "Pagefold";
  const tagline = document.createElement("p");
  tagline.textContent = "Open a file or a web page and read it as a book.";
  brand.append(name, tagline);

  const actions = document.createElement("div");
  actions.className = "start-actions";
  const open = document.createElement("button");
  open.className = "chrome-button";
  open.type = "button";
  open.textContent = "Open a file";
  open.addEventListener("click", () => handlers.onOpenFile());
  actions.append(open);
  if (entries.length > 0) {
    const clear = document.createElement("button");
    clear.className = "chrome-button";
    clear.type = "button";
    clear.textContent = "Clear library";
    clear.addEventListener("click", () => handlers.onClear());
    actions.append(clear);
  }
  header.append(brand, actions);
  screen.append(header);
  screen.append(urlBar(handlers));

  if (message) {
    const notice = document.createElement("p");
    notice.className = "notice";
    notice.textContent = message;
    screen.append(notice);
  }

  if (entries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    const line = document.createElement("p");
    line.textContent = "No books yet. Open a file, paste a web address, or drop a file on this window.";
    empty.append(line);
    screen.append(empty);
    return screen;
  }

  const grid = document.createElement("div");
  grid.className = "cards";
  for (const entry of entries) {
    grid.append(card(entry, handlers));
  }
  screen.append(grid);
  return screen;
}
