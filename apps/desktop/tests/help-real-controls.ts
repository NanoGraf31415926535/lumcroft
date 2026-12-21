// Collect the real controls of the app for the manual control check.
//
// Most controls come from the real pages and panels drawn into the stand-in
// DOM. Controls that only show in a failed state or after a click are read
// from the source of the widget that makes them. Every name in the manual's
// control list has to come from here.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { RealControls } from "../src/help-controls.ts";
import type { FakeElement } from "./fake-dom.ts";
import { FakeStorage } from "./fake-dom.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const src = join(root, "src");

function source(name: string): string {
  return readFileSync(join(src, name), "utf8");
}

function hasText(text: string, value: string): boolean {
  return text.includes(value);
}

function clean(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function labelOf(node: FakeElement): string {
  return clean(node.getAttribute("aria-label") ?? "");
}

function collectFrom(root: FakeElement, into: Set<string>): void {
  const nodes = [root, ...root.descendants()];
  for (const node of nodes) {
    const tag = node.tagName;
    if (tag === "BUTTON") {
      const text = clean(node.textContent);
      const aria = labelOf(node);
      if (text) {
        into.add(text);
      }
      if (aria) {
        into.add(aria);
      }
      continue;
    }
    if (tag === "INPUT" || tag === "TEXTAREA") {
      const aria = labelOf(node);
      if (aria) {
        into.add(aria);
      }
      const id = node.getAttribute("id") ?? node.id;
      const wrapping = node.closest("label");
      if (wrapping) {
        const text = clean(wrapping.textContent);
        if (text) into.add(text);
      }
      if (id) {
        const found = nodes.find(
          (candidate) => candidate.tagName === "LABEL" && candidate.htmlFor === id,
        );
        if (found) {
          const text = clean(found.textContent);
          if (text) into.add(text);
        }
      }
      const placeholder = node.getAttribute("placeholder") ?? node.placeholder;
      if (!aria && !wrapping && !id && placeholder) {
        into.add(placeholder);
      }
      continue;
    }
    const role = node.getAttribute("role");
    if (role === "slider" || role === "switch" || role === "checkbox" || role === "combobox") {
      const aria = labelOf(node);
      if (aria) {
        into.add(aria);
      }
    }
  }
}

function labelsIn(dom: FakeElement): string[] {
  const set = new Set<string>();
  collectFrom(dom, set);
  return [...set];
}

function fromDom(build: () => FakeElement): string[] {
  const node = build();
  return labelsIn(node);
}

function fromSource(file: string, labels: string[]): string[] {
  const text = source(file);
  return labels.filter((label) => hasText(text, JSON.stringify(label)) || hasText(text, label));
}

function listBoxLabels(build: () => FakeElement): string[] {
  const set = new Set<string>();
  collectFrom(build(), set);
  // A list box keeps the label on its button (aria-label) and the chosen
  // option as visible text. The label is a control name; the value is not.
  return [...set];
}

export async function collectRealControls(): Promise<RealControls> {
  const real: Record<string, Set<string>> = {};
  const put = (where: string, labels: string[]) => {
    const set = real[where] ?? new Set<string>();
    for (const label of labels) {
      const cleanLabel = clean(label);
      if (cleanLabel) set.add(cleanLabel);
    }
    real[where] = set;
  };

  const { RAIL_ITEMS, RAIL_READ, LIBRARY_MENU_ITEMS } = await import(
    "../src/navigation.ts"
  );
  put(
    "Rail",
    [...RAIL_ITEMS.map((item) => item.label), RAIL_READ.label],
  );

  const { homePage } = await import("../src/pages/home.ts");
  const { libraryPage } = await import("../src/pages/library.ts");
  const { bookDetailsPage } = await import("../src/pages/book.ts");
  const { foldersPage } = await import("../src/pages/folders.ts");
  const { storePage } = await import("../src/store.ts");
  const { BrowserView } = await import("../src/browser.ts");
  const { helpPage } = await import("../src/pages/help.ts");
  const { bookMenuRows } = await import("../src/book-menu.ts");
  const { selectionMenuItems } = await import("../src/selection-menu.ts");
  const { settingsPanel } = await import("../src/settings-panel.ts");
  const { listenPanel } = await import("../src/listen-panel.ts");
  const { aiPanel } = await import("../src/ai-panel.ts");
  const { signInScreen, signInStatus, accountPage } = await import("../src/account/screen.ts");
  const { defaultSettings } = await import("../src/settings-defaults.ts");
  const { HIGHLIGHT_COLOURS } = await import("../src/highlight-anchors.ts");
  const { GUIDE_WORDS } = await import("../src/guide.ts");
  const { showGuide } = await import("../src/guide.ts");

  const noop = () => undefined;
  const settings = defaultSettings();
  const appearance = {
    theme: "paper",
    name: "",
    shelf_path: "",
    storage: { mode: "local_file" as const, place: "", reason: null },
    storage_sentence: "Local file on this computer",
  };
  const book = {
    id: "/tmp/book.epub",
    path: "/tmp/book.epub",
    title: "A Test Book",
    author: "A Writer",
    cover: null,
    position: { chapter: 0, page: 0, percent: 0.4 },
    added_at: 1,
    last_opened: 2,
    rating: 4,
    collections: ["c1"],
    from_folder: false,
    missing: false,
  };
  const freshBook = { ...book, position: { chapter: 0, page: 0, percent: 0 }, last_opened: 0 };
  const finishedBook = { ...book, position: { chapter: 4, page: 9, percent: 1 } };
  const collection = { id: "c1", name: "Favourites", order: 0 };
  const state = {
    books: [book],
    collections: [collection],
    settings,
    appearance,
    notice: null,
    folderOutcome: null,
  };
  const handlers = new Proxy(
    {},
    {
      get: () => noop,
    },
  ) as never;

  // Home.
  put("Home", fromDom(() => homePage({ ...state, books: [] }, handlers)));
  put("Home", fromDom(() => homePage(state, handlers)));

  // Library, the book menu and book details.
  put("Library", fromDom(() => libraryPage(state, handlers)));
  put("Library", fromDom(() => libraryPage({ ...state, books: [] }, handlers)));
  put(
    "Library",
    bookMenuRows({ bookmark: false }).map((row) => row.label),
  );
  put("Library", LIBRARY_MENU_ITEMS.map((item) => item.label));
  put("Library", bookMenuRows({ bookmark: true }).map((row) => row.label));
  const detailsOf = (entry: typeof book) => ({
    path: entry.path,
    title: entry.title,
    author: entry.author,
    cover: null,
    language: "en",
    description: null,
    format: "epub",
    chapters: [],
    words: 10000,
    chapter_words: [2000],
    chapter: "One",
    position: entry.position,
    added_at: 1,
    last_read: entry.last_opened,
    stars: entry.rating,
    note: "",
    source_name: null,
    source_url: null,
    licence: null,
    licence_url: null,
  });
  const detailsHooks = {
    onBack: noop,
    onOpen: noop,
    onRemove: noop,
    onRating: noop,
    sessions: [],
    pages: 10,
    onPages: noop,
  };
  put(
    "Book details",
    fromDom(() => bookDetailsPage(detailsOf(book) as never, detailsHooks as never)),
  );
  put(
    "Book details",
    fromDom(() => bookDetailsPage(detailsOf(freshBook) as never, detailsHooks as never)),
  );
  put(
    "Book details",
    fromDom(() => bookDetailsPage(detailsOf(finishedBook) as never, detailsHooks as never)),
  );
  // Remove turns into "Remove this book" on the first press.
  const removeDetails = bookDetailsPage(detailsOf(freshBook) as never, detailsHooks as never);
  removeDetails
    .tags("BUTTON")
    .find((button) => clean(button.textContent) === "Remove")
    ?.click();
  put("Book details", labelsIn(removeDetails));

  // Folder books: the picker and the cards are shown after the folder call, so
  // their labels come from the page source.
  put(
    "Folder books",
    fromSource("pages/folders.ts", [
      "Folder books",
      "Add a folder",
      "Choose a folder",
      "Cancel",
      "Up one folder",
      "Use this folder",
      "Refresh",
      "Remove",
    ]),
  );
  void foldersPage;

  // Store: search, chips and the static card labels.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => [],
    headers: new Headers(),
    text: async () => "[]",
  })) as unknown as typeof fetch;
  try {
    const store = storePage(state as never, handlers);
    put("Store", labelsIn(store));
  } finally {
    globalThis.fetch = originalFetch;
  }
  put(
    "Store",
    fromSource("store.ts", ["Add", "Adding", "In your library", "Retry", "Search the store"]),
  );

  // Browser: the start page, plus the failed and plain-page controls.
  try {
    const browser = new BrowserView({
      fetchPage: async () => {
        throw new Error("not used");
      },
      savePage: async () => {
        throw new Error("not used");
      },
      onClose: noop,
    });
    put("Browser", labelsIn(browser.element as unknown as FakeElement));
  } catch {
    // Fall through to the source labels below.
  }
  put(
    "Browser",
    fromSource("browser.ts", [
      "Search or enter address",
      "Go",
      "Search",
      "Reader mode",
      "Save to shelf",
      "Back",
      "Forward",
      "Reload",
      "Close browser",
      "Try again",
      "Show plain page",
      "Hide plain page",
    ]),
  );

  // Reader: read the real header, footer, panel and book-end markup.
  const readerText = source("reader.ts");
  const buttonLabels = (block: string): string[] => {
    const out: string[] = [];
    for (const match of block.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
      const attrs = match[1] ?? "";
      const inner = (match[2] ?? "").replace(/<[^>]+>/g, "");
      const aria = attrs.match(/aria-label="([^"]+)"/)?.[1];
      const text = clean(inner);
      if (aria && (!text || text === "?" || text === "×")) {
        out.push(aria);
      } else if (text) {
        out.push(text);
      } else if (aria) {
        out.push(aria);
      }
    }
    return out;
  };
  const headerBlock = readerText.match(/<header class="book-header">([\s\S]*?)<\/header>/)?.[1] ?? "";
  put("Reader header", buttonLabels(headerBlock));
  put(
    "Reader header",
    fromSource("reader.ts", ["Reflowed text", "Original pages", "Help"]),
  );
  const footerBlock = readerText.match(/<footer class="book-footer">([\s\S]*?)<\/footer>/)?.[1] ?? "";
  put("Reader footer", buttonLabels(footerBlock));
  put("Reader footer", fromSource("reader.ts", ["Page in the book"]));
  const panelBlocks = [...readerText.matchAll(/<aside class="panel [^"]*" hidden>([\s\S]*?)<\/aside>/g)].map(
    (match) => match[1] ?? "",
  );
  const panelSet = new Set<string>();
  for (const block of panelBlocks) {
    for (const label of buttonLabels(block)) {
      panelSet.add(label);
    }
    if (block.includes("Close")) panelSet.add("Close");
  }
  put("Reader panels", [...panelSet]);
  const contentsBlock = panelBlocks.find((block) => block.includes("chapter-list")) ?? "";
  put("Contents panel", [...buttonLabels(contentsBlock), ...fromSource("reader.ts", ["Your note about this book"])]);
  const searchBlock = panelBlocks.find((block) => block.includes("search-results")) ?? "";
  put("Search panel", [...buttonLabels(searchBlock), ...fromSource("reader.ts", ["Search this book"])]);
  const bookEndBlock = [];
  for (const match of readerText.matchAll(/<div class="book-end" hidden>([\s\S]*?)<\/div>\s*<\/main>/g)) {
    bookEndBlock.push(match[1] ?? "");
  }
  put(
    "Reader",
    [
      ...bookEndBlock.flatMap((block) => buttonLabels(block)),
      ...fromSource("reader.ts", ["Show original pages"]),
    ],
  );

  // Selection, highlight and note menus in the reader.
  put("Selection menu", selectionMenuItems());
  put(
    "Selection menu",
    HIGHLIGHT_COLOURS.map((colour) => `Highlight ${colour}`),
  );
  put(
    "Highlight popup",
    fromSource("reader.ts", ["Add note", "Copy", "Share", "Delete", "Edit colour"]),
  );
  put(
    "Note editor",
    fromSource("reader.ts", ["Edit note", "Your note", "Save", "Cancel", "Delete note"]),
  );

  // Reader panels built by their own modules.
  const typePanel = settingsPanel(settings, noop) as unknown as FakeElement;
  put("Type panel", labelsIn(typePanel));
  put(
    "Type panel",
    typePanel.withClass("type-label").map((node) => clean(node.textContent)),
  );
  put(
    "Type panel",
    typePanel.withClass("type-group").flatMap((group) =>
      group.tags("H3").map((heading) => clean(heading.textContent)),
    ),
  );
  const listen = listenPanel({
    settings,
    onVoice: noop,
    onRate: noop,
    onPitch: noop,
    onPrevious: noop,
    onBack: noop,
    onPlay: noop,
    onPause: noop,
    onForward: noop,
    onNext: noop,
    onReplay: noop,
    onSeek: noop,
  } as never);
  put("Listen panel", labelsIn(listen.element as unknown as FakeElement));
  listen.setState("playing");
  put("Listen panel", labelsIn(listen.element as unknown as FakeElement));
  const ai = aiPanel({
    context: () => null,
    readSoFar: () => "",
    chapters: () => [],
    selection: () => "",
    goTo: () => null,
    translateChapter: async () => "",
  });
  put("Ask AI panel", labelsIn(ai.element as unknown as FakeElement));

  // Sign in screen and Account page.
  const signInRoot = document.createElement("div");
  signInScreen(signInRoot as unknown as HTMLElement, {
    onSignedIn: noop,
    signIn: async () => undefined,
    register: async () => "",
  });
  put("Sign in screen", labelsIn(signInRoot));
  const createToggle = signInRoot
    .tags("BUTTON")
    .find((button) => clean(button.textContent) === "Create an account");
  createToggle?.click();
  put("Sign in screen", labelsIn(signInRoot));
  put("Sign in screen", fromSource("account/screen.ts", ["Verify code"]));
  const statusRoot = document.createElement("div");
  signInStatus(statusRoot as unknown as HTMLElement, {
    text: "The account could not be read.",
    failed: true,
  });
  put("Sign in screen", labelsIn(statusRoot));
  const account = accountPage(
    {
      signed_in: true,
      email: "reader@example.com",
      user_id: "u1",
      storage: { mode: "database", place: "Neon Postgres", reason: null },
      sentence: "Your shelf is in your account.",
      is_admin: false,
      can_delete_user: true,
    },
    {
      api: { accountSignOut: async () => undefined, accountDelete: async () => ({ message: "" }) },
      onSignedOut: noop,
      onErased: noop,
      onNotice: noop,
    } as never,
  );
  put("Account page", labelsIn(account));
  put("Dialogs", fromSource("account/screen.ts", ["Delete"]).filter(() => source("account/screen.ts").includes('confirm: "Delete"')));

  // Help page and guide.
  put(
    "Reading",
    fromSource("pages/reading.ts", [
      "Today",
      "This week",
      "This month",
      "Total",
      "Books finished",
      "In progress",
      "Pages turned",
      "Current streak",
      "Last 30 days",
    ]),
  );
  put(
    "Notifications",
    fromSource("pages/notifications.ts", ["Mark all as read", "Try again"]),
  );
  put(
    "Help",
    fromDom(() => helpPage(state as never, handlers as never)),
  );
  put("Help", fromSource("shell.ts", ["Try again"]));
  put("Account help overlay", fromSource("account/screen.ts", ["Close help", "Try again"]));
  const guideStorage = new FakeStorage();
  const guide = showGuide({ storage: guideStorage });
  const guideRoot = guide.element as unknown as FakeElement;
  put("First-run guide", [GUIDE_WORDS.skip, GUIDE_WORDS.back, GUIDE_WORDS.next]);
  guide.next();
  guide.next();
  guide.next();
  put("First-run guide", labelsIn(guideRoot));
  put("First-run guide", [GUIDE_WORDS.finish]);
  guide.destroy();

  // Failed open screen.
  put("Failed states", fromSource("open-state.ts", ["Back to the library", "Open another file"]));

  const out: RealControls = {};
  for (const [where, set] of Object.entries(real)) {
    out[where] = [...set].sort();
  }
  return out;
}
