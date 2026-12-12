// The app shell: one rail, one page at a time, and a palette on Cmd-K.

import { api, errorMessage } from "./api";
import { THEMES } from "./pages/mod";
import { homePage } from "./pages/home";
import { libraryPage } from "./pages/library";
import { settingsPage } from "./pages/settings";
import { themesPage } from "./pages/themes";
import { storePage } from "./store";
import type { PageHandlers, PageState } from "./pages/mod";
import type { LibraryEntry, Settings } from "./types";

export type Route = "home" | "library" | "store" | "settings" | "themes";

export interface ShellActions {
  openFile: () => void;
  openEntry: (entry: LibraryEntry) => void;
  openUrl: (url: string) => void;
}

const ICONS: Record<string, string> = {
  home: "M3 11.5 12 4l9 7.5M6 10v9h12v-9",
  library: "M4 5h4v14H4zM10 5h4v14h-4zM16.5 6l3 13",
  store: "M4 8h16l-1 12H5zM8 8V6a4 4 0 0 1 8 0v2",
  settings:
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4",
  read: "M5 5c3 0 5 1 7 2.5C14 6 16 5 19 5v13c-3 0-5 1-7 2.5C10 19 8 18 5 18zM12 7.5V21",
  themes: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 9-9c0-2-1.6-3-3.4-3H16a2 2 0 0 1 0-4 2 2 0 0 0-2-2z",
};

function svg(path: string): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(ns, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(ns, "path");
  line.setAttribute("d", path);
  icon.append(line);
  return icon;
}

function baseTheme(name: string): Settings["theme"] {
  return THEMES.find((theme) => theme.name === name)?.base ?? "light";
}

/** Mount the shell into the page. */
export function mountShell(root: HTMLElement, hooks: ShellActions): void {
  const state: PageState = {
    books: [],
    collections: [],
    settings: {
      version: 1,
      font_family: "serif",
      font_size: 19,
      line_height: 1.7,
      text_width: 640,
      page_margin: 48,
      alignment: "justified",
      hyphenation: true,
      paragraph_indent: true,
      theme: "light",
      spread: false,
      animation_ms: 320,
      reduced_motion: false,
      page_turn_sound: false,
    },
    appearance: {
      theme: "paper",
      name: "",
      shelf_path: "",
      storage: { mode: "local_file", place: "", reason: null },
      storage_sentence: "Local file on this computer",
    },
    notice: null,
  };

  const wanted = new URLSearchParams(window.location.search).get("page");
  const known: Route[] = ["home", "library", "store", "settings", "themes"];
  let route: Route = known.find((item) => item === wanted) ?? "home";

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

  const addRail = (name: Route, label: string, icon: string) => {
    const button = document.createElement("button");
    button.className = "rail-item";
    button.type = "button";
    button.append(svg(icon), document.createTextNode(label));
    button.addEventListener("click", () => go(name));
    rail.append(button);
    railButtons.push({ route: name, button });
  };

  addRail("home", "Home", ICONS.home ?? "");
  addRail("library", "Library", ICONS.library ?? "");
  addRail("store", "Store", ICONS.store ?? "");
  addRail("settings", "Settings", ICONS.settings ?? "");
  addRail("themes", "Themes", ICONS.themes ?? "");

  const spacer = document.createElement("div");
  spacer.className = "rail-spacer";
  rail.append(spacer);

  const readButton = document.createElement("button");
  readButton.className = "rail-item";
  readButton.type = "button";
  readButton.append(svg(ICONS.read ?? ""), document.createTextNode("Read"));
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

  const handlers: PageHandlers = {
    openFile: hooks.openFile,
    openEntry: hooks.openEntry,
    openUrl: () => askForUrl(),
    removeBook: (path) => {
      void api
        .removeBook(path)
        .then((books) => {
          state.books = books;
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
        .then(() => {
          state.notice = `Added to ${collection}.`;
          paint();
        })
        .catch((error) => {
          state.notice = errorMessage(error);
          paint();
        });
    },
    saveSettings: (settings) => {
      state.settings = settings;
      void api.saveSettings(settings).then((saved) => {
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
  };

  const applyTheme = async (theme: string) => {
    document.documentElement.dataset.theme = theme;
    try {
      const settings = await api.saveSettings({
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

  const askForUrl = () => {
    const url = window.prompt("Open a web address", "https://");
    if (url && url.trim().length > 8) {
      hooks.openUrl(url.trim());
    }
  };

  const go = (next: Route) => {
    route = next;
    paint();
  };

  const page = (): HTMLElement => {
    if (route === "library") {
      return libraryPage(state, handlers);
    }
    if (route === "settings") {
      return settingsPage(state, handlers);
    }
    if (route === "themes") {
      return themesPage(state, handlers);
    }
    if (route === "store") {
      return storePage(state, handlers);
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

    type Action = { label: string; hint: string; run: () => void };
    const actions: Action[] = [
      { label: "Go to Home", hint: "G H", run: () => go("home") },
      { label: "Go to Library", hint: "G L", run: () => go("library") },
      { label: "Go to Store", hint: "G S", run: () => go("store") },
      { label: "Go to Settings", hint: "G ,", run: () => go("settings") },
      { label: "Go to Themes", hint: "G T", run: () => go("themes") },
      { label: "Open a file", hint: "O", run: () => hooks.openFile() },
      { label: "Open a web address", hint: "W", run: askForUrl },
      {
        label: "Continue reading",
        hint: "C",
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
        label.textContent = action.label;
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
        api.loadSettings(),
        api.appearance(),
      ]);
      state.books = books;
      state.collections = collections;
      state.settings = settings;
      state.appearance = appearance;
      const theme = THEMES.some((item) => item.name === appearance.theme)
        ? appearance.theme
        : "paper";
      document.documentElement.dataset.theme = theme;
      paint();
    } catch (error) {
      state.notice = errorMessage(error);
      paint();
    }
  })();
}
