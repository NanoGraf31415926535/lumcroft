// The app shell: one rail, one page at a time, and a palette on Cmd-K.

import { accountPage } from "./account/screen";
import type { AccountView } from "./account/types";
import { signedOut } from "./account/types";
import { api, errorMessage } from "./api";
import { BrowserView } from "./browser";
import { folderOutcomeLine } from "./folder-watch";
import { icon, ICON_SIZE } from "./icons";
import type { IconName } from "./icons";
import { countKey, knownPages, measurePages } from "./measure";
import { bookDetailsPage } from "./pages/book";
import { THEMES } from "./pages/mod";
import { defaultSettings } from "./settings-defaults";
import {
  currentSettings,
  loadSettings,
  saveSettings as saveReaderSettings,
} from "./settings-store";
import { applyTheme as paintTheme } from "./theme";
import { foldersPage } from "./pages/folders";
import { helpPage } from "./pages/help";
import { homePage } from "./pages/home";
import { libraryPage } from "./pages/library";
import { readingPage } from "./pages/reading";
import { settingsPage } from "./pages/settings";
import { themesPage } from "./pages/themes";
import { storePage } from "./store";
import type { PageHandlers, PageState } from "./pages/mod";
import type { BookRating, LibraryEntry, Settings } from "./types";
import { messageDialog } from "./controls";
import { liftCover, settleCover } from "./motion";

export type Route =
  | "home"
  | "library"
  | "reading"
  | "store"
  | "settings"
  | "themes"
  | "folders"
  | "help"
  | "account"
  | "browser"
  | "book";

/// Where the shell opens, and which book details to show when it does.
export interface ShellStart {
  route?: Route;
  entry?: LibraryEntry;
  notice?: string;
  /// The reader opened the book details, so the way back returns to reading.
  fromReader?: boolean;
}

export interface ShellActions {
  openFile: () => void;
  openEntry: (entry: LibraryEntry, fromStart?: boolean) => void;
  openUrl: (url: string) => void;
}

function baseTheme(name: string): Settings["theme"] {
  return THEMES.find((theme) => theme.name === name)?.base ?? "light";
}

/** Mount the shell into the page. */
export function mountShell(root: HTMLElement, hooks: ShellActions, start?: ShellStart): void {
  const state: PageState = {
    books: [],
    collections: [],
    settings: currentSettings() ?? defaultSettings(),
    appearance: {
      theme: "paper",
      name: "",
      shelf_path: "",
      storage: { mode: "local_file", place: "", reason: null },
      storage_sentence: "Local file on this computer",
    },
    notice: start?.notice ?? null,
    folderOutcome: null,
  };

  const wanted = new URLSearchParams(window.location.search).get("page");
  const known: Route[] = ["home", "library", "reading", "store", "settings", "themes", "folders", "help", "browser"];
  let route: Route = start?.route ?? known.find((item) => item === wanted) ?? "home";
  let lastRoute: Route = route === "browser" ? "home" : route;
  let browserView: BrowserView | null = null;
  let selected: LibraryEntry | null = start?.entry ?? null;
  let accountView: AccountView = signedOut();
  void api
    .account()
    .then((next) => {
      accountView = next;
      if (route === "account") {
        paint();
      }
    })
    .catch(() => undefined);

  const shell = document.createElement("div");
  shell.className = "shell";
  const rail = document.createElement("nav");
  rail.className = "rail";
  rail.setAttribute("aria-label", "Pagefold");
  const main = document.createElement("main");
  const brand = document.createElement("p");
  brand.className = "rail-brand";
  brand.textContent = "Pagefold";
  rail.append(brand);
  const railButtons: { route: Route; button: HTMLButtonElement }[] = [];

  const addRail = (name: Route, label: string, iconName: IconName) => {
    const button = document.createElement("button");
    button.className = "rail-item";
    button.type = "button";
    button.append(icon(iconName, { size: ICON_SIZE.rail }), document.createTextNode(label));
    button.addEventListener("click", () => go(name));
    rail.append(button);
    railButtons.push({ route: name, button });
  };

  addRail("home", "Home", "home");
  addRail("library", "Library", "library");
  addRail("browser", "Browser", "globe");
  addRail("reading", "Reading", "chart");
  addRail("store", "Store", "store");
  addRail("settings", "Settings", "settings");
  addRail("themes", "Themes", "themes");
  addRail("help", "Help", "help");
  addRail("account", "Account", "person");

  const spacer = document.createElement("div");
  spacer.className = "rail-spacer";
  rail.append(spacer);

  const divider = document.createElement("div");
  divider.className = "rail-divider";
  rail.append(divider);

  const readButton = document.createElement("button");
  readButton.className = "rail-item rail-read";
  readButton.type = "button";
  readButton.append(icon("read", { size: ICON_SIZE.rail }), document.createTextNode("Read"));
  readButton.title = "Open the book you read last";
  readButton.addEventListener("click", () => {
    const last = [...state.books].sort((a, b) => b.last_opened - a.last_opened)[0];
    if (last) {
      hooks.openEntry(last);
    } else if (state.books[0]) {
      hooks.openEntry(state.books[0]);
    } else {
      hooks.openFile();
    }
  });
  rail.append(readButton);

  const key = document.createElement("p");
  key.className = "rail-key";
  key.textContent = "Cmd K";
  rail.append(key);

  shell.append(rail, main);
  root.replaceChildren(shell);

  /// Open the last book and then the panel that Help asked for. The reader
  /// keeps its own header, so Help presses the same button a reader would.
  function openReaderPanel(panel?: "type" | "contents" | "listen"): void {
    const last =
      [...state.books].sort((a, b) => b.last_opened - a.last_opened)[0] ?? state.books[0];
    if (!last) {
      go("library");
      return;
    }
    hooks.openEntry(last);
    if (!panel) {
      return;
    }
    const panelClass =
      panel === "contents" ? "chapter-panel" : panel === "type" ? "type-panel" : "listen-panel";
    const action = panel === "type" ? "settings" : panel;
    let tries = 0;
    const timer = window.setInterval(() => {
      const button = document.querySelector<HTMLButtonElement>(
        `.reader [data-action="${action}"]`,
      );
      const open = document.querySelector<HTMLElement>(`.reader .${panelClass}`);
      if (button && open && !open.hidden) {
        window.clearInterval(timer);
        return;
      }
      if (button) {
        button.click();
      }
      tries += 1;
      if (tries > 600) {
        window.clearInterval(timer);
      }
    }, 50);
  }

  const openInBrowser = (url?: string) => {
    if (route !== "browser") {
      lastRoute = route;
    }
    route = "browser";
    paint();
    if (url) {
      void browserView?.navigate(url);
    }
  };

  const closeBrowser = () => {
    route = lastRoute === "browser" ? "home" : lastRoute;
    paint();
  };

  const ensureBrowser = (): BrowserView => {
    if (!browserView) {
      browserView = new BrowserView({
        fetchPage: (url) => api.fetchPage(url),
        savePage: (url, document) => api.saveWebPage(url, document),
        onClose: closeBrowser,
      });
    }
    return browserView;
  };

  const handlers: PageHandlers = {
    openFile: hooks.openFile,
    openEntry: hooks.openEntry,
    openDetails: (entry) => {
      selected = entry;
      route = "book";
      lastRoute = "book";
      paint();
    },
    openUrl: (url) => openInBrowser(url),
    ratingChanged: (path, rating: BookRating | null) => {
      const stars = rating && rating.stars > 0 ? rating.stars : null;
      state.books = state.books.map((book) =>
        book.path === path ? { ...book, rating: stars } : book,
      );
      if (selected && selected.path === path) {
        selected = { ...selected, rating: stars };
      }
    },
    removeBook: (path) => {
      void api
        .removeBook(path)
        .then((books) => {
          state.books = books;
          state.notice = "Removed from your library.";
          if (selected && selected.path === path) {
            selected = null;
          }
          if (route === "book") {
            route = "library";
          }
          paint();
        })
        .catch((error) => {
          state.notice = errorMessage(error);
          paint();
        });
    },
    addToCollection: (path, collection) => {
      void api
        .addToCollection(path, collection)
        .then(async () => {
          const name =
            state.collections.find((item) => item.id === collection)?.name ?? collection;
          state.books = await api.recentBooks().catch(() => state.books);
          state.notice = `Added to ${name}.`;
          paint();
        })
        .catch((error) => {
          state.notice = errorMessage(error);
          paint();
        });
    },
    saveSettings: (settings) => {
      state.settings = settings;
      void saveReaderSettings(settings).then((saved) => {
        state.settings = saved;
        paint();
      });
    },
    setTheme: (theme) => {
      void applyTheme(theme);
    },
    setName: (name) => {
      void api
        .setAppearance(state.appearance.theme, name)
        .then((appearance) => {
          state.appearance = appearance;
          paint();
        })
        .catch((error) => {
          state.notice = errorMessage(error);
          paint();
        });
    },
    goStore: () => go("store"),
    goLibrary: () => go("library"),
    goFolders: () => go("folders"),
    foldersChanged: (books, outcome) => {
      state.books = books;
      state.folderOutcome = outcome;
    },
    goPage: (page) => go(page),
    openReaderPanel,
    storeAdded: (entry) => {
      // Keep the list in step at once. The Store page stays as it is, and the
      // Library shows the new book when the reader goes there.
      state.books = [entry, ...state.books.filter((book) => book.path !== entry.path)];
    },
  };

  const applyTheme = async (theme: string) => {
    // One theme paints the whole app at once, before the shelf is asked.
    paintTheme(theme);
    try {
      const settings = await saveReaderSettings({
        ...state.settings,
        theme: baseTheme(theme),
      });
      state.settings = settings;
      state.appearance = await api.setAppearance(theme, state.appearance.name);
    } catch (error) {
      state.notice = errorMessage(error);
    }
    paint();
  };

  const go = (next: Route) => {
    route = next;
    if (next !== "browser") {
      lastRoute = next;
    }
    paint();
  };

  /// The details screen, with the book opened for its facts and its page
  /// count. The facts come first, so the screen is calm while the count runs.
  const detailsPage = (entry: LibraryEntry): HTMLElement => {
    const host = document.createElement("div");
    host.className = "page";
    host.append(document.createTextNode("Opening the book details."));
    const key = countKey(state.settings, window.innerWidth, window.innerHeight);
    const pages = knownPages(entry.path, key);
    void Promise.all([
      api.bookDetails(entry.path),
      api.readingSessions().catch(() => []),
    ])
      .then(([details, sessions]) => {
        if (!host.isConnected) {
          return;
        }
        const open = () => {
          liftCover(host.querySelector(".details-cover .cover"), details.path);
          hooks.openEntry(entry);
        };
        host.replaceChildren(
          bookDetailsPage(details, {
            backLabel: start?.fromReader ? "Back to the book" : "Library",
            onBack: () => {
              if (start?.fromReader) {
                hooks.openEntry(entry);
              } else {
                go("library");
              }
            },
            onOpen: open,
            onRemove: (path) => handlers.removeBook(path),
            onRating: (path, rating) => handlers.ratingChanged(path, rating),
            sessions,
            pages,
            onPages: (path, fill) => {
              if (pages && pages > 0) {
                fill(pages);
                return;
              }
              void measurePages(path, key, state.settings, false).then(fill);
            },
          }),
        );
        settleCover(details.path, host.querySelector(".details-cover .cover"));
      })
      .catch((error) => {
        if (!host.isConnected) {
          return;
        }
        const line = document.createElement("p");
        line.className = "page-notice";
        line.textContent = errorMessage(error);
        host.replaceChildren(line);
      });
    return host;
  };

  const page = (): HTMLElement => {
    if (route === "book" && selected) {
      return detailsPage(selected);
    }
    if (route === "book") {
      route = "library";
    }
    if (route === "library") {
      return libraryPage(state, handlers);
    }
    if (route === "folders") {
      return foldersPage(state, handlers);
    }
    if (route === "reading") {
      return readingPage(state, handlers);
    }
    if (route === "settings") {
      return settingsPage(state, handlers);
    }
    if (route === "themes") {
      return themesPage(state, handlers);
    }
    if (route === "help") {
      return helpPage(state, handlers);
    }
    if (route === "store") {
      return storePage(state, handlers);
    }
    if (route === "browser") {
      return ensureBrowser().element;
    }
    if (route === "account") {
      return accountPage(accountView, {
        api,
        onSignedOut: () => window.location.reload(),
        onErased: (report) => {
          void messageDialog("Account deleted", report.message).then(() =>
            window.location.reload(),
          );
        },
        onNotice: (text) => {
          void messageDialog("Account", text);
        },
      });
    }
    return homePage(state, handlers);
  };

  const paint = () => {
    for (const item of railButtons) {
      if (item.route === route) {
        item.button.setAttribute("aria-current", "page");
      } else {
        item.button.removeAttribute("aria-current");
      }
    }
    main.replaceChildren(page());
    document.title = `Pagefold - ${route === "themes" ? "Themes" : route.charAt(0).toUpperCase() + route.slice(1)}`;
  };

  /** The palette: a few actions, found by typing. */
  const palette = () => {
    document.querySelector(".palette-backdrop")?.remove();
    const backdrop = document.createElement("div");
    backdrop.className = "palette-backdrop";
    const box = document.createElement("div");
    box.className = "palette";
    const input = document.createElement("input");
    input.placeholder = "Where to?";
    input.setAttribute("aria-label", "Command");
    const list = document.createElement("div");
    list.className = "palette-list";

    type Action = { label: string; hint: string; icon: IconName; run: () => void };
    const actions: Action[] = [
      { label: "Go to Home", hint: "G H", icon: "home", run: () => go("home") },
      { label: "Go to Library", hint: "G L", icon: "library", run: () => go("library") },
      { label: "Go to Folder books", hint: "G F", icon: "library", run: () => go("folders") },
      { label: "Go to Browser", hint: "G B", icon: "globe", run: () => go("browser") },
      { label: "Go to Reading", hint: "G R", icon: "chart", run: () => go("reading") },
      { label: "Go to Store", hint: "G S", icon: "store", run: () => go("store") },
      { label: "Go to Settings", hint: "G ,", icon: "settings", run: () => go("settings") },
      { label: "Go to Themes", hint: "G T", icon: "themes", run: () => go("themes") },
      { label: "Go to Help", hint: "G H", icon: "help", run: () => go("help") },
      { label: "Go to Account", hint: "G A", icon: "person", run: () => go("account") },
      { label: "Open a file", hint: "O", icon: "plus", run: () => hooks.openFile() },
      { label: "Open a web address", hint: "W", icon: "globe", run: () => openInBrowser() },
      {
        label: "Continue reading",
        hint: "C",
        icon: "read",
        run: () => {
          const last = [...state.books].sort((a, b) => b.last_opened - a.last_opened)[0];
          if (last) {
            hooks.openEntry(last);
          }
        },
      },
    ];

    let chosen = 0;
    const draw = () => {
      const needle = input.value.trim().toLowerCase();
      const shown = actions.filter((action) =>
        action.label.toLowerCase().includes(needle),
      );
      chosen = Math.min(chosen, Math.max(0, shown.length - 1));
      list.replaceChildren();
      shown.forEach((action, index) => {
        const item = document.createElement("button");
        item.className = "palette-item";
        item.type = "button";
        item.setAttribute("aria-selected", String(index === chosen));
        const label = document.createElement("span");
        label.className = "palette-label";
        label.append(icon(action.icon, { size: ICON_SIZE.inline }), document.createTextNode(action.label));
        const hint = document.createElement("small");
        hint.textContent = action.hint;
        item.append(label, hint);
        item.addEventListener("click", () => {
          backdrop.remove();
          action.run();
        });
        list.append(item);
      });
    };

    input.addEventListener("input", draw);
    input.addEventListener("keydown", (event) => {
      const shown = actions.filter((action) =>
        action.label.toLowerCase().includes(input.value.trim().toLowerCase()),
      );
      if (event.key === "Escape") {
        backdrop.remove();
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        chosen = Math.min(chosen + 1, Math.max(0, shown.length - 1));
        draw();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        chosen = Math.max(0, chosen - 1);
        draw();
      } else if (event.key === "Enter") {
        event.preventDefault();
        const action = shown[chosen];
        backdrop.remove();
        action?.run();
      }
    });
    backdrop.addEventListener("pointerdown", (event) => {
      if (event.target === backdrop) {
        backdrop.remove();
      }
    });

    box.append(input, list);
    backdrop.append(box);
    document.body.append(backdrop);
    draw();
    input.focus();
  };

  window.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      palette();
    }
  });

  paint();

  void (async () => {
    try {
      const [books, collections, settings, appearance] = await Promise.all([
        api.recentBooks(),
        api.collections(),
        loadSettings(),
        api.appearance(),
      ]);
      state.books = books;
      state.collections = collections;
      state.settings = settings;
      state.appearance = appearance;
      const theme = THEMES.some((item) => item.name === appearance.theme)
        ? appearance.theme
        : "paper";
      paintTheme(theme);
      paint();
    } catch (error) {
      state.notice = errorMessage(error);
      paint();
    }
    // On app start, refresh every watched folder away from the window. The
    // first page is already drawn, and a scan changes the shelf when it ends.
    try {
      const folders = await api.folders();
      if (!folders.supported || folders.watched.length === 0) {
        return;
      }
      const result = await api.refreshFolders();
      state.books = result.books;
      state.folderOutcome = folderOutcomeLine(result);
      if (
        route === "home" ||
        route === "library" ||
        route === "reading" ||
        route === "folders"
      ) {
        paint();
      }
    } catch (error) {
      // A folder that cannot be read must not stop the app or hide the shelf.
      state.folderOutcome = errorMessage(error);
      if (route === "library" || route === "folders") {
        paint();
      }
    }
  })();
}
