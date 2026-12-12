// Home, Library and Settings, drawn from the shelf.

import type { Appearance, Collection, LibraryEntry, Settings } from "./types";

export interface PageHandlers {
  openFile: () => void;
  openEntry: (entry: LibraryEntry) => void;
  openUrl: () => void;
  removeBook: (path: string) => void;
  addToCollection: (path: string, collection: string) => void;
  saveSettings: (settings: Settings) => void;
  setTheme: (theme: string) => void;
  setName: (name: string) => void;
  goStore: () => void;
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

const THEME_PREVIEW: Record<string, { bg: string; ink: string; soft: string }> = {
  paper: { bg: "#fbf9f4", ink: "#3f3a33", soft: "#8a8377" },
  sepia: { bg: "#f7efdc", ink: "#4e412f", soft: "#8a7c66" },
  nord: { bg: "#f2f6fa", ink: "#26323c", soft: "#6b7c8c" },
  forest: { bg: "#f1f6ef", ink: "#22312a", soft: "#63756a" },
  ink: { bg: "#232830", ink: "#e5e8ee", soft: "#9aa3b1" },
  night: { bg: "#171a1f", ink: "#e2e5ea", soft: "#8b929e" },
};

function element<K extends keyof HTMLElementTagNameMap>(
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

function initials(title: string): string {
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

function percentOf(entry: LibraryEntry): number {
  return Math.round(Math.min(1, Math.max(0, entry.position.percent)) * 100);
}

function greeting(name: string): string {
  const hour = new Date().getHours();
  const part = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const trimmed = name.trim();
  return trimmed ? `${part}, ${trimmed}` : part;
}

function bookButton(entry: LibraryEntry, handlers: PageHandlers): HTMLElement {
  const button = element("button", "book-card");
  button.type = "button";
  button.title = `${entry.title} by ${entry.author ?? "an unknown author"}`;
  button.append(coverOf(entry), element("span", "card-title", entry.title));
  button.append(element("span", "card-author", entry.author ?? "Unknown author"));
  button.addEventListener("click", () => handlers.openEntry(entry));
  return button;
}

/** The first page: the book in hand, what came in lately, and the count. */
export function homePage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page");
  const head = element("header", "page-head");
  const words = element("div");
  words.append(
    element("h1", "greeting", greeting(state.appearance.name)),
    element("p", "subtle", "A quiet place for the book you are reading."),
  );
  const actions = element("div", "pill-row");
  const open = element("button", "button primary", "Open a file");
  open.type = "button";
  open.addEventListener("click", handlers.openFile);
  actions.append(open);
  head.append(words, actions);
  page.append(head);

  if (state.notice) {
    page.append(element("p", "page-notice", state.notice));
  }

  if (state.books.length === 0) {
    const empty = element("div", "empty-state");
    empty.append(
      element("h2", undefined, "Your shelf is empty"),
      element(
        "p",
        undefined,
        "Open a book from your Mac, or look through the free books in the store. Everything you add stays on this machine.",
      ),
    );
    const row = element("div", "pill-row");
    row.style.justifyContent = "center";
    const file = element("button", "button primary", "Open a file");
    file.type = "button";
    file.addEventListener("click", handlers.openFile);
    const store = element("button", "button", "Browse the store");
    store.type = "button";
    store.addEventListener("click", handlers.goStore);
    row.append(file, store);
    empty.append(row);
    page.append(empty);
    return page;
  }

  const read = [...state.books]
    .filter((entry) => entry.last_opened > 0)
    .sort((left, right) => right.last_opened - left.last_opened)[0];
  const current = read ?? state.books[0];
  if (current) {
    const card = element("button", "continue-card");
    card.type = "button";
    card.append(coverOf(current, false));
    const body = element("div", "continue-body");
    body.append(
      element("p", "section-title", percentOf(current) > 0 ? "Continue reading" : "Start reading"),
      element("h2", undefined, current.title),
      element("p", "byline", current.author ?? "Unknown author"),
    );
    const progress = element("div", "progress");
    const bar = element("span");
    bar.style.width = `${percentOf(current)}%`;
    progress.append(bar);
    body.append(
      progress,
      element("p", "progress-label", `${percentOf(current)}% read`),
    );
    card.append(body);
    card.addEventListener("click", () => handlers.openEntry(current));
    page.append(card);
  }

  const recent = [...state.books]
    .sort((left, right) => right.added_at - left.added_at)
    .slice(0, 8);
  const section = element("section");
  section.append(element("p", "section-title", "Recently added"));
  const row = element("div", "row-of-books");
  for (const entry of recent) {
    row.append(bookButton(entry, handlers));
  }
  section.append(row);
  page.append(section);

  const count = state.books.length;
  page.append(
    element(
      "p",
      "shelf-count",
      count === 1 ? "One book on your shelf" : `${count} books on your shelf`,
    ),
  );
  return page;
}

type Sort = "title" | "author" | "last" | "added";

function sorted(books: LibraryEntry[], sort: Sort): LibraryEntry[] {
  const copy = [...books];
  copy.sort((left, right) => {
    if (sort === "author") {
      return (left.author ?? "").localeCompare(right.author ?? "");
    }
    if (sort === "last") {
      return right.last_opened - left.last_opened;
    }
    if (sort === "added") {
      return right.added_at - left.added_at;
    }
    return left.title.localeCompare(right.title);
  });
  return copy;
}

/** One menu at the pointer, closed by the next click. */
function openMenu(
  x: number,
  y: number,
  entry: LibraryEntry,
  collections: Collection[],
  handlers: PageHandlers,
  redraw: () => void,
): void {
  document.querySelector(".menu")?.remove();
  const menu = element("div", "menu");
  menu.style.left = `${Math.min(x, Math.max(12, window.innerWidth - 220))}px`;
  menu.style.top = `${Math.min(y, Math.max(12, window.innerHeight - 220))}px`;

  const open = element("button", undefined, "Open");
  open.type = "button";
  open.addEventListener("click", () => {
    menu.remove();
    handlers.openEntry(entry);
  });
  menu.append(open);

  if (collections.length > 0) {
    const title = element("p", "section-title", "Add to collection");
    title.style.padding = "8px 12px 2px";
    menu.append(title);
    for (const collection of collections) {
      const item = element("button", undefined, collection.name);
      item.type = "button";
      item.addEventListener("click", () => {
        menu.remove();
        handlers.addToCollection(entry.path, collection.name);
      });
      menu.append(item);
    }
  }

  menu.append(element("hr"));
  const remove = element("button", undefined, "Remove from shelf");
  remove.type = "button";
  remove.addEventListener("click", () => {
    menu.remove();
    handlers.removeBook(entry.path);
  });
  menu.append(remove);

  document.body.append(menu);
  const close = (event: Event) => {
    if (!menu.contains(event.target as Node)) {
      menu.remove();
      document.removeEventListener("pointerdown", close);
      redraw();
    }
  };
  setTimeout(() => document.addEventListener("pointerdown", close), 0);
}

/** The library: search, sort, two views, and a menu on a book. */
export function libraryPage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page");
  let view: "grid" | "list" = "grid";
  let query = "";
  let sort: Sort = "last";

  const head = element("header", "page-head");
  const words = element("div");
  words.append(
    element("h1", "greeting", "Library"),
    element("p", "subtle", "Every book you have opened or added."),
  );
  head.append(words);
  page.append(head);

  if (state.notice) {
    page.append(element("p", "page-notice", state.notice));
  }

  const toolbar = element("div", "toolbar");
  const search = element("div", "search-field");
  const searchInput = element("input");
  searchInput.type = "search";
  searchInput.placeholder = "Search title or author";
  searchInput.setAttribute("aria-label", "Search the library");
  search.append(searchInput);

  const sorter = element("select", "select");
  sorter.setAttribute("aria-label", "Sort");
  for (const [value, label] of [
    ["last", "Last read"],
    ["added", "Recently added"],
    ["title", "Title"],
    ["author", "Author"],
  ] as [Sort, string][]) {
    const option = element("option", undefined, label);
    option.value = value;
    sorter.append(option);
  }

  const segmented = element("div", "segmented");
  const gridButton = element("button", undefined, "Grid");
  gridButton.type = "button";
  const listButton = element("button", undefined, "List");
  listButton.type = "button";
  segmented.append(gridButton, listButton);

  const add = element("button", "button", "Open a file");
  add.type = "button";
  add.addEventListener("click", handlers.openFile);

  toolbar.append(search, sorter, segmented, add);
  page.append(toolbar);

  const results = element("div", "grid");
  page.append(results);

  const paint = () => {
    gridButton.setAttribute("aria-pressed", String(view === "grid"));
    listButton.setAttribute("aria-pressed", String(view === "list"));
    const needle = query.trim().toLowerCase();
    const books = sorted(
      state.books.filter((entry) => {
        const matches =
          !needle ||
          entry.title.toLowerCase().includes(needle) ||
          (entry.author ?? "").toLowerCase().includes(needle);
        return matches;
      }),
      sort,
    );
    results.className = view === "grid" ? "grid" : "list";
    results.replaceChildren();
    if (books.length === 0) {
      const empty = element("p", "subtle", "No book matches this search.");
      results.append(empty);
      return;
    }
    for (const entry of books) {
      if (view === "grid") {
        const wrapper = element("div");
        wrapper.append(bookButton(entry, handlers));
        wrapper.addEventListener("contextmenu", (event) => {
          event.preventDefault();
          openMenu(event.clientX, event.clientY, entry, state.collections, handlers, paint);
        });
        let timer = 0;
        wrapper.addEventListener("pointerdown", () => {
          window.clearTimeout(timer);
          timer = window.setTimeout(() => {
            const rect = wrapper.getBoundingClientRect();
            openMenu(rect.left + 20, rect.top + 20, entry, state.collections, handlers, paint);
          }, 550);
        });
        const cancel = () => window.clearTimeout(timer);
        wrapper.addEventListener("pointerup", cancel);
        wrapper.addEventListener("pointerleave", cancel);
        results.append(wrapper);
      } else {
        const row = element("button", "list-item");
        row.type = "button";
        row.append(coverOf(entry), element("span", "card-title", entry.title));
        row.append(element("span", "card-author", entry.author ?? "Unknown author"));
        row.addEventListener("click", () => handlers.openEntry(entry));
        row.addEventListener("contextmenu", (event) => {
          event.preventDefault();
          openMenu(event.clientX, event.clientY, entry, state.collections, handlers, paint);
        });
        results.append(row);
      }
    }
  };

  searchInput.addEventListener("input", () => {
    query = searchInput.value;
    paint();
  });
  sorter.addEventListener("change", () => {
    sort = sorter.value as Sort;
    paint();
  });
  gridButton.addEventListener("click", () => {
    view = "grid";
    paint();
  });
  listButton.addEventListener("click", () => {
    view = "list";
    paint();
  });

  paint();
  return page;
}

function slider(
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  format: (value: number) => string,
  change: (value: number) => void,
): HTMLElement {
  const row = element("div", "field-row");
  const name = element("label", undefined, label);
  const input = element("input");
  input.type = "range";
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  const output = element("output", undefined, format(value));
  input.addEventListener("input", () => {
    const next = Number(input.value);
    output.textContent = format(next);
    change(next);
  });
  row.append(name, input, output);
  return row;
}

function toggle(
  label: string,
  value: boolean,
  change: (value: boolean) => void,
): HTMLElement {
  const row = element("div", "field-row");
  const name = element("label", undefined, label);
  const input = element("input");
  input.type = "checkbox";
  input.checked = value;
  input.style.accentColor = "var(--accent)";
  input.style.width = "18px";
  input.style.height = "18px";
  input.addEventListener("change", () => change(input.checked));
  row.append(name, input);
  return row;
}

/** Settings: the look, the reading, where it is kept, and what this is. */
export function settingsPage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page");
  const head = element("header", "page-head");
  const words = element("div");
  words.append(
    element("h1", "greeting", "Settings"),
    element("p", "subtle", "The same shelf the terminal reads."),
  );
  head.append(words);
  page.append(head);

  const grid = element("div", "settings-grid");

  // Appearance.
  const look = element("section", "card-panel");
  look.append(element("h2", undefined, "Appearance"));
  const chips = element("div", "chips");
  for (const [font, label] of [
    ["serif", "Serif"],
    ["sans", "Sans"],
    ["mono", "Mono"],
  ] as [Settings["font_family"], string][]) {
    const chip = element("button", "chip", label);
    chip.type = "button";
    chip.setAttribute("aria-pressed", String(state.settings.font_family === font));
    chip.addEventListener("click", () => {
      handlers.saveSettings({ ...state.settings, font_family: font });
    });
    chips.append(chip);
  }
  look.append(chips);
  look.append(
    slider("Text size", state.settings.font_size, 12, 34, 1, (v) => `${v}`, (v) =>
      handlers.saveSettings({ ...state.settings, font_size: v }),
    ),
    slider("Line height", state.settings.line_height, 1.2, 2.4, 0.1, (v) => v.toFixed(1), (v) =>
      handlers.saveSettings({ ...state.settings, line_height: v }),
    ),
    slider("Page margin", state.settings.page_margin, 8, 160, 4, (v) => `${v}`, (v) =>
      handlers.saveSettings({ ...state.settings, page_margin: v }),
    ),
  );
  const layout = element("div", "chips");
  for (const [value, label] of [
    [false, "Single page"],
    [true, "Two pages"],
  ] as [boolean, string][]) {
    const chip = element("button", "chip", label);
    chip.type = "button";
    chip.setAttribute("aria-pressed", String(state.settings.spread === value));
    chip.addEventListener("click", () => {
      handlers.saveSettings({ ...state.settings, spread: value });
    });
    layout.append(chip);
  }
  look.append(layout);

  // Reading behaviour.
  const reading = element("section", "card-panel");
  reading.append(element("h2", undefined, "Reading"));
  reading.append(
    toggle("Hyphenation", state.settings.hyphenation, (value) =>
      handlers.saveSettings({ ...state.settings, hyphenation: value }),
    ),
    toggle("Indent paragraphs", state.settings.paragraph_indent, (value) =>
      handlers.saveSettings({ ...state.settings, paragraph_indent: value }),
    ),
    toggle("Reduce motion", state.settings.reduced_motion, (value) =>
      handlers.saveSettings({ ...state.settings, reduced_motion: value }),
    ),
    toggle("Page turn sound", state.settings.page_turn_sound, (value) =>
      handlers.saveSettings({ ...state.settings, page_turn_sound: value }),
    ),
  );
  const nameRow = element("div", "field-row");
  nameRow.append(element("label", undefined, "Your name"));
  const nameInput = element("input", "select");
  nameInput.type = "text";
  nameInput.value = state.appearance.name;
  nameInput.placeholder = "Optional";
  nameInput.addEventListener("change", () => handlers.setName(nameInput.value));
  nameRow.append(nameInput);
  reading.append(nameRow);

  // Storage.
  const storage = element("section", "card-panel");
  storage.append(element("h2", undefined, "Storage"));
  storage.append(
    element("p", "subtle", "Books, positions, marks and settings live in one shelf file."),
    element("p", "mono", state.appearance.shelf_path),
    element(
      "p",
      "subtle",
      "The terminal reads the same file. The app keeps no library of its own.",
    ),
  );

  // Account and about.
  const account = element("section", "card-panel");
  account.append(
    element("h2", undefined, "Account"),
    element("p", "subtle", "Sync between machines is not ready yet. This shelf stays on this device."),
  );

  const about = element("section", "card-panel");
  about.append(element("h2", undefined, "About"));
  about.append(
    element("p", "about-line", "Pagefold 0.1.0"),
    element("p", "about-line", "Rust core, Tauri 2 window"),
    element("p", "subtle", "Books are not uploaded anywhere."),
  );

  grid.append(look, reading, storage, account, about);
  page.append(grid);
  return page;
}

/** The themes, each one a live page of text. */
export function themesPage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page");
  const head = element("header", "page-head");
  const words = element("div");
  words.append(
    element("h1", "greeting", "Themes"),
    element("p", "subtle", "Pick a paper. It is saved to the shelf."),
  );
  head.append(words);
  page.append(head);

  const grid = element("div", "themes");
  for (const theme of THEMES) {
    const card = element("button", "theme-card");
    card.type = "button";
    card.setAttribute("aria-pressed", String(state.appearance.theme === theme.name));
    const preview = element("div", "theme-preview");
    const colours = THEME_PREVIEW[theme.name] ?? THEME_PREVIEW.paper;
    if (colours) {
      preview.style.background = colours.bg;
      preview.style.color = colours.ink;
      preview.style.borderColor = colours.soft;
    }
    const title = element("strong", undefined, "The Quiet Hours");
    preview.append(title);
    preview.append(
      element(
        "span",
        undefined,
        "The rain had stopped by the time the train pulled out, and the platform smelled of wet stone.",
      ),
    );
    card.append(preview, element("p", "theme-name", theme.label));
    card.addEventListener("click", () => handlers.setTheme(theme.name));
    grid.append(card);
  }
  page.append(grid);
  return page;
}

/** The store, before the catalogue is in this build. */
export function storePage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page");
  const head = element("header", "page-head");
  const words = element("div");
  words.append(
    element("h1", "greeting", "Store"),
    element("p", "subtle", "Free books from Standard Ebooks and Project Gutenberg."),
  );
  head.append(words);
  page.append(head);

  const note = element("div", "store-note");
  note.append(
    element("h2", undefined, "The catalogue is not in this build"),
    element(
      "p",
      "subtle",
      "The plan is a searchable list with a subject row, a cover for every book, its language and licence, and one Add button that puts the book on your shelf. The books come from Standard Ebooks and Project Gutenberg, with a link to the page of each book.",
    ),
    element(
      "p",
      "subtle",
      `For now, add a book from a file. Your shelf holds ${state.books.length} ${
        state.books.length === 1 ? "book" : "books"
      }.`,
    ),
  );
  const open = element("button", "button primary", "Open a file");
  open.type = "button";
  open.addEventListener("click", handlers.openFile);
  note.append(open);
  page.append(note);
  return page;
}
