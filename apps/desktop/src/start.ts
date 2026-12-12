// The start screen: a website field, files on a phone, recent books as cards.

import type { LibraryEntry, PhoneFile } from "./types";

export interface StartHandlers {
  onOpenFile: () => void;
  onOpenEntry: (entry: LibraryEntry) => void;
  onOpenUrl: (url: string) => void;
  onPaste: () => Promise<string>;
  onRemove: (path: string) => void;
  onClear: () => void;
  onOpenPhoneFile: (file: PhoneFile) => void;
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

/** Files that are already in the app folder, which a phone can always read. */
function phoneSection(files: PhoneFile[], handlers: StartHandlers): HTMLElement {
  const section = document.createElement("section");
  section.className = "phone-files";
  const heading = document.createElement("h2");
  heading.textContent = "In Pagefold's folder";
  const hint = document.createElement("p");
  hint.className = "phone-hint";
  hint.textContent =
    "Put books in the Pagefold folder in Files, or share a book to Pagefold. They appear here.";
  section.append(heading, hint);

  const list = document.createElement("div");
  list.className = "phone-list";
  for (const file of files) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "phone-file";
    const name = document.createElement("span");
    name.className = "phone-file-name";
    name.textContent = file.name;
    const open = document.createElement("span");
    open.className = "phone-file-open";
    open.textContent = "Open";
    button.append(name, open);
    button.addEventListener("click", () => handlers.onOpenPhoneFile(file));
    list.append(button);
  }
  section.append(list);
  return section;
}

/** Build the start screen. */
export function startScreen(
  entries: LibraryEntry[],
  handlers: StartHandlers,
  message: string | null,
  phoneFiles: PhoneFile[] | null = null,
): HTMLElement {
  const screen = document.createElement("div");
  screen.className = "start";
  if (phoneFiles) {
    screen.classList.add("is-phone");
  }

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

  if (phoneFiles) {
    screen.append(phoneSection(phoneFiles, handlers));
  }

  if (entries.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    const line = document.createElement("p");
    line.textContent = phoneFiles
      ? "No books yet. Share a book to Pagefold, or paste a web address."
      : "No books yet. Open a file, paste a web address, or drop a file on this window.";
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
