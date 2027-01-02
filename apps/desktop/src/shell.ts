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
import { contactPage } from "./pages/contact";
import { storeBookPage } from "./pages/store-book";
import { THEMES } from "./pages/mod";
import { defaultSettings, withAppLanguage } from "./settings-defaults";
import {
  currentSettings,
  loadSettings,
  saveSettings as saveReaderSettings,
} from "./settings-store";
import { applyTheme as paintTheme, themeByName } from "./theme";
import { foldersPage } from "./pages/folders";
import { homePage } from "./pages/home";
import { libraryPage } from "./pages/library";
import { readingPage } from "./pages/reading";
import { settingsPage } from "./pages/settings";
import { themesPage } from "./pages/themes";
import { storePage } from "./store";
import type { PageHandlers, PageState } from "./pages/mod";
import type { BookRating, CatalogBook, LibraryEntry, Settings } from "./types";
import { messageDialog } from "./controls";
import { liftCover, settleCover } from "./motion";
import { collapseRow, skeletonHandoff } from "./transitions";
import { createBellBadge, startUnreadWatch } from "./notification-bell";
import { ADMIN_NAV_ITEM, PUBLISHER_NAV_ITEM, adminNavVisible, publisherNavVisible, RAIL_ITEMS, RAIL_READ } from "./navigation";
import { SITE } from "./site-info";
import { publisherCatalogFromServer } from "./publisher-api";
import { resolveShareCode, shareCodeFromPath, shareNotFoundPanel } from "./share-book";
import { resetFirstFive } from "./first-five";
import { desktopFolderBooks } from "./platform";
import { checkForUpdates } from "./updater";

export type Route =
  | "home"
  | "library"
  | "reading"
  | "store"
  | "settings"
  | "themes"
  | "notifications"
  | "folders"
  | "help"
  | "contact"
  | "account"
  | "browser"
  | "book"
  | "store-book";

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
    isAdmin: false,
  };

  const searchParams = new URLSearchParams(window.location.search);
  // Old links to the Stats page open the Reading page, which holds the same
  // numbers and the 30-day chart now.
  const wantedParam = searchParams.get("page");
  const wanted = wantedParam === "stats" ? "reading" : wantedParam;
  const wantedBook = searchParams.get("book");
  const shareCode = shareCodeFromPath(window.location.pathname);
  let shareState: "none" | "loading" | "missing" = shareCode === null ? "none" : "loading";
  const known: Route[] = ["home", "library", "reading", "store", "settings", "themes", "notifications", "folders", "help", "contact", "browser"];
  let route: Route = start?.route ?? known.find((item) => item === wanted) ?? "home";
  let lastRoute: Route = route === "browser" ? "home" : route;
  let browserView: BrowserView | null = null;
  let selected: LibraryEntry | null = start?.entry ?? null;
  let selectedStore: CatalogBook | null = null;
  let accountView: AccountView = signedOut();
  let adminVisible = false;
  let adminLink: HTMLAnchorElement | null = null;
  let publisherVisible = false;
  let publisherLink: HTMLAnchorElement | null = null;
  let studioLink: HTMLAnchorElement | null = null;
  let groupDivider: HTMLElement | null = null;
  let helpModule: typeof import("./pages/help").helpPage | null = null;
  let helpLoading = false;
  let helpError: string | null = null;
  let notificationsModule: typeof import("./pages/notifications").notificationsPage | null = null;
  let notificationsLoading = false;
  let notificationsError: string | null = null;
  // The first paint shows a calm skeleton until the shelf answers, so the
  // empty shelf never flashes before the real books.
  let booting = true;
  let lastPaintedRoute: Route | null = null;
  let paintedReady = false;
  let animateNextPage = false;

  const shell = document.createElement("div");
  shell.className = "shell";

  // The compact top bar: menu, page title, and at most one page action.
  const appTop = document.createElement("header");
  appTop.className = "app-top";
  const menuButton = document.createElement("button");
  menuButton.className = "app-menu-button";
  menuButton.type = "button";
  menuButton.setAttribute("aria-label", "Open menu");
  menuButton.setAttribute("aria-controls", "app-sidebar");
  menuButton.setAttribute("aria-expanded", "false");
  menuButton.append(icon("menu", { size: ICON_SIZE.inline }));
  const topTitle = document.createElement("h1");
  topTitle.className = "app-top-title";
  const topAction = document.createElement("div");
  topAction.className = "app-top-action";
  const topBell = document.createElement("button");
  topBell.type = "button";
  topBell.className = "app-bell";
  topBell.setAttribute("aria-label", "Notifications");
  const topBellBadge = createBellBadge("app-bell-badge");
  topBell.append(icon("bell", { size: ICON_SIZE.inline }), topBellBadge);
  topBell.addEventListener("click", () => go("notifications"));
  appTop.append(menuButton, topTitle, topBell, topAction);

  const rail = document.createElement("nav");
  rail.id = "app-sidebar";
  rail.className = "rail";
  rail.setAttribute("aria-label", "Lumcroft");
  const main = document.createElement("main");
  const railHead = document.createElement("div");
  railHead.className = "rail-head";
  const brand = document.createElement("p");
  brand.className = "rail-brand";
  brand.textContent = "Lumcroft";
  const closeButton = document.createElement("button");
  closeButton.className = "rail-close";
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Close menu");
  closeButton.append(icon("close", { size: ICON_SIZE.inline }));
  railHead.append(brand, closeButton);
  rail.append(railHead);
  const railButtons: { route: string; button: HTMLElement }[] = [];
  let notificationsRailButton: HTMLButtonElement | null = null;
  let notificationsRailBadge: HTMLElement | null = null;

  let navOpen = false;
  const setNavOpen = (open: boolean) => {
    navOpen = open;
    shell.classList.toggle("is-nav-open", open);
    menuButton.setAttribute("aria-expanded", String(open));
  };
  menuButton.addEventListener("click", () => setNavOpen(!navOpen));
  closeButton.addEventListener("click", () => setNavOpen(false));

  const addRail = (name: Route | "fanbases", label: string, iconName: IconName) => {
    if (name === "fanbases") {
      const link = document.createElement("a");
      link.className = "rail-item";
      link.href = SITE.fanbases;
      link.dataset.route = name;
      link.append(icon(iconName, { size: ICON_SIZE.rail }), document.createTextNode(label));
      link.addEventListener("click", () => setNavOpen(false));
      rail.append(link);
      railButtons.push({ route: name, button: link });
      return;
    }
    const button = document.createElement("button");
    button.className = "rail-item";
    button.type = "button";
    button.dataset.route = name;
    button.append(icon(iconName, { size: ICON_SIZE.rail }), document.createTextNode(label));
    if (name === "notifications") {
      notificationsRailButton = button;
      notificationsRailBadge = createBellBadge("rail-badge");
      button.append(notificationsRailBadge);
    }
    button.addEventListener("click", () => go(name));
    if (name === "library") {
      button.dataset.guide = name;
    }
    rail.append(button);
    railButtons.push({ route: name, button });
  };

  /// Add or remove the Admin link on the live account answer. The page keeps
  /// its own guard; this only decides whether the way in is shown.
  const showAdminItem = (visible: boolean) => {
    adminVisible = visible;
    if (visible && !adminLink) {
      adminLink = document.createElement("a");
      adminLink.className = "rail-item rail-admin";
      adminLink.href = ADMIN_NAV_ITEM.href;
      adminLink.dataset.route = "admin";
      adminLink.append(
        icon(ADMIN_NAV_ITEM.icon, { size: ICON_SIZE.rail }),
        document.createTextNode(ADMIN_NAV_ITEM.label),
      );
      adminLink.addEventListener("click", () => setNavOpen(false));
      if (groupDivider) {
        rail.insertBefore(adminLink, groupDivider);
      } else {
        rail.append(adminLink);
      }
    } else if (!visible && adminLink) {
      adminLink.remove();
      adminLink = null;
    }
  };

  /// Add or remove the Publisher link for a live publisher or admin account.
  /// `/publisher.html` keeps its own server-side guard.
  const showPublisherItem = (visible: boolean) => {
    publisherVisible = visible;
    if (visible && !publisherLink) {
      publisherLink = document.createElement("a");
      publisherLink.className = "rail-item rail-publisher";
      publisherLink.href = PUBLISHER_NAV_ITEM.href;
      publisherLink.dataset.route = "publisher";
      publisherLink.append(
        icon(PUBLISHER_NAV_ITEM.icon, { size: ICON_SIZE.rail }),
        document.createTextNode(PUBLISHER_NAV_ITEM.label),
      );
      publisherLink.addEventListener("click", () => setNavOpen(false));
      studioLink = document.createElement("a");
      studioLink.className = "rail-item rail-studio";
      studioLink.href = "/studio.html";
      studioLink.dataset.route = "studio";
      studioLink.append(icon("library", { size: ICON_SIZE.rail }), document.createTextNode("Author Studio"));
      studioLink.addEventListener("click", () => setNavOpen(false));
      if (groupDivider) {
        rail.insertBefore(publisherLink, groupDivider);
        rail.insertBefore(studioLink, groupDivider);
      } else {
        rail.append(publisherLink, studioLink);
      }
    } else if (!visible && publisherLink) {
      publisherLink.remove();
      publisherLink = null;
      studioLink?.remove();
      studioLink = null;
    }
  };

  const refreshAccount = () => {
    void api
      .account()
      .then((next) => {
        accountView = next;
        const admin = adminNavVisible(next);
        state.isAdmin = admin;
        showAdminItem(admin);
        const publisher = publisherNavVisible(next);
        showPublisherItem(publisher);
        if (route === "account" || route === "library") {
          paint();
        }
      })
      .catch(() => {
        accountView = signedOut();
        state.isAdmin = false;
        showAdminItem(false);
        showPublisherItem(false);
        if (route === "account" || route === "library") {
          paint();
        }
      });
  };

  let previousGroup: string | null = null;
  for (const item of RAIL_ITEMS) {
    if (previousGroup && item.group !== previousGroup) {
      groupDivider = document.createElement("div");
      groupDivider.className = "rail-divider rail-group-divider";
      rail.append(groupDivider);
    }
    addRail(item.route, item.label, item.icon);
    previousGroup = item.group;
  }
  const bellBindings = [{ bell: topBell, badge: topBellBadge }];
  if (notificationsRailButton && notificationsRailBadge) {
    bellBindings.push({ bell: notificationsRailButton, badge: notificationsRailBadge });
  }
  startUnreadWatch(bellBindings);
  refreshAccount();
  const onPageShow = (event: PageTransitionEvent) => {
    if (!shell.isConnected) {
      window.removeEventListener("pageshow", onPageShow);
      return;
    }
    if (event.persisted) {
      refreshAccount();
    }
  };
  window.addEventListener("pageshow", onPageShow);

  const spacer = document.createElement("div");
  spacer.className = "rail-spacer";
  rail.append(spacer);

  const divider = document.createElement("div");
  divider.className = "rail-divider rail-end-divider";
  rail.append(divider);

  const readButton = document.createElement("button");
  readButton.className = "rail-item rail-read";
  readButton.type = "button";
  readButton.dataset.guide = "reader";
  readButton.append(icon("read", { size: ICON_SIZE.rail }), document.createTextNode(RAIL_READ.label));
  readButton.title = RAIL_READ.title;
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

  const scrim = document.createElement("div");
  scrim.className = "rail-scrim";
  scrim.addEventListener("click", () => setNavOpen(false));

  shell.append(appTop, rail, scrim, main);
  root.replaceChildren(shell);

  /// Open the last book and then the panel that Help asked for. The reader
  /// keeps its own header, so Help presses the same button a reader would.
  function openReaderPanel(panel?: "type" | "contents" | "listen" | "ai" | "search"): void {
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
    const panelClass = panel === "contents" ? "chapter-panel" : `${panel}-panel`;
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

  const refreshLibrary = () => {
    void api
      .recentBooks()
      .then((books) => {
        if (!shell.isConnected || route !== "library") {
          return;
        }
        state.books = books;
        paint();
      })
      .catch(() => undefined);
  };

  const closeBrowser = () => {
    route = lastRoute === "browser" ? "home" : lastRoute;
    paint();
    if (route === "library") {
      refreshLibrary();
    }
  };

  const ensureBrowser = (): BrowserView => {
    if (!browserView) {
      browserView = new BrowserView({
        fetchPage: (url) => api.fetchPage(url),
        savePage: (url, document) => api.saveWebPage(url, document),
        onClose: closeBrowser,
        onSaved: (entry) => {
          state.books = [entry, ...state.books.filter((book) => book.path !== entry.path)];
        },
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
          if (route === "library") {
            const row = Array.from(shell.querySelectorAll<HTMLElement>("[data-path]")).find(
              (node) => node.dataset.path === path,
            );
            collapseRow(row ?? null, () => paint());
            return;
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
      void saveReaderSettings(settings)
        .then((saved) => {
          state.settings = saved;
          paint();
        })
        .catch((error) => {
          state.notice = errorMessage(error);
          paint();
        });
    },
    setLanguage: (language) => {
      state.settings = withAppLanguage(state.settings, language);
      void saveReaderSettings(state.settings)
        .then((saved) => {
          state.settings = saved;
        })
        .catch((error) => {
          state.notice = errorMessage(error);
        });
    },
    setTheme: (theme, origin) => {
      void applyTheme(theme, origin ?? null);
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
    goHelp: () => go("help"),
    goAdmin: () => window.location.assign(ADMIN_NAV_ITEM.href),
    checkForUpdates: () => {
      void checkForUpdates({ interactive: true });
    },
    replayGuide: () => {
      resetFirstFive();
      go("home");
    },
    storeAdded: (entry) => {
      // Keep the list in step at once. The Store page stays as it is, and the
      // Library shows the new book when the reader goes there.
      state.books = [entry, ...state.books.filter((book) => book.path !== entry.path)];
    },
    openStoreBook: (book) => {
      selectedStore = book;
      route = "store-book";
      lastRoute = "store-book";
      paint();
    },
  };

  const applyTheme = async (theme: string, origin: Element | null = null) => {
    // One theme paints the whole app at once, before the shelf is asked.
    paintTheme(theme, origin);
    try {
      const settings = await saveReaderSettings({
        ...state.settings,
        theme: baseTheme(theme),
        theme_updated_at: Math.floor(Date.now() / 1000),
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
    if (shareCode !== null) {
      shareState = "none";
    }
    setNavOpen(false);
    paint();
    // Every visit to Library reads the shelf again, so a saved page or a
    // change from another device shows at once.
    if (next === "library") {
      refreshLibrary();
    }
  };

  /// A calm skeleton page for a screen whose words are still on their way.
  const loadingPage = (label: string): HTMLElement => {
    const host = document.createElement("div");
    host.className = "page page-loading";
    host.setAttribute("role", "status");
    host.setAttribute("aria-label", label);
    const head = document.createElement("div");
    head.className = "page-loading-head";
    for (const name of ["page-loading-title", "page-loading-line"]) {
      const line = document.createElement("span");
      line.className = `skeleton-line ${name}`;
      line.setAttribute("aria-hidden", "true");
      head.append(line);
    }
    const grid = document.createElement("div");
    grid.className = "page-loading-grid";
    for (let index = 0; index < 3; index += 1) {
      const card = document.createElement("div");
      card.className = "page-loading-card";
      card.setAttribute("aria-hidden", "true");
      const cover = document.createElement("span");
      cover.className = "page-loading-cover";
      card.append(cover);
      for (const name of ["page-loading-line", "page-loading-short"]) {
        const line = document.createElement("span");
        line.className = `skeleton-line ${name}`;
        card.append(line);
      }
      grid.append(card);
    }
    host.append(head, grid);
    return host;
  };

  /// The details screen, with the book opened for its facts and its page
  /// count. The facts come first, so the screen is calm while the count runs.
  const detailsPage = (entry: LibraryEntry): HTMLElement => {
    const host = loadingPage("Opening the book details.");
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
        host.className = "page";
        host.removeAttribute("role");
        host.removeAttribute("aria-label");
        const content = bookDetailsPage(details, {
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
        });
        // The shimmer of the skeleton sweeps away and reveals the details.
        skeletonHandoff(host, () => host.replaceChildren(content));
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
    if (shareState === "loading") {
      return loadingPage("Opening the shared book.");
    }
    if (shareState === "missing") {
      return shareNotFoundPanel({
        signedIn: true,
        onFound: (book) => {
          selectedStore = book;
          shareState = "none";
          route = "store-book";
          lastRoute = "store-book";
          if (book.share_code) {
            try {
              window.history.replaceState(null, "", `/b/${book.share_code}`);
            } catch {
              // The page still opens when the address cannot change.
            }
          }
          paint();
        },
      });
    }
    if (route === "store-book" && selectedStore) {
      return storeBookPage(selectedStore, handlers);
    }
    if (route === "store-book") {
      route = "store";
    }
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
      return helpView();
    }
    if (route === "contact") {
      return contactPage();
    }
    if (route === "notifications") {
      return notificationsView();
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
        onSignedOut: () => {
          accountView = signedOut();
          state.isAdmin = false;
          showAdminItem(false);
          window.location.reload();
        },
        onErased: (report) => {
          accountView = signedOut();
          state.isAdmin = false;
          showAdminItem(false);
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

  const helpView = (): HTMLElement => {
    if (helpError) {
      const host = document.createElement("div");
      host.className = "page";
      const head = document.createElement("header");
      head.className = "page-head";
      const words = document.createElement("div");
      words.className = "page-title";
      const title = document.createElement("h1");
      title.className = "greeting";
      title.textContent = "Help";
      words.append(title);
      head.append(words);
      const notice = document.createElement("p");
      notice.className = "page-notice";
      notice.textContent = `Help could not load. ${helpError}`;
      const retry = document.createElement("button");
      retry.className = "button";
      retry.type = "button";
      retry.textContent = "Try again";
      retry.addEventListener("click", () => {
        helpError = null;
        helpLoading = false;
        paint();
      });
      host.append(head, notice, retry);
      return host;
    }
    if (!helpModule) {
      const host = loadingPage("Opening Help.");
      if (!helpLoading) {
        helpLoading = true;
        void import("./pages/help")
          .then((module) => {
            helpModule = module.helpPage;
            helpLoading = false;
            if (route === "help") {
              animateNextPage = true;
              paint();
            }
          })
          .catch((error) => {
            helpLoading = false;
            helpError = errorMessage(error);
            if (route === "help") {
              paint();
            }
          });
      }
      return host;
    }
    return helpModule(state, handlers);
  };

  const notificationsView = (): HTMLElement => {
    if (notificationsError) {
      const host = document.createElement("div");
      host.className = "page";
      const notice = document.createElement("p");
      notice.className = "page-notice";
      notice.textContent = `Notifications could not load. ${notificationsError}`;
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "button";
      retry.textContent = "Try again";
      retry.addEventListener("click", () => {
        notificationsError = null;
        notificationsLoading = false;
        paint();
      });
      host.append(notice, retry);
      return host;
    }
    if (!notificationsModule) {
      const host = loadingPage("Opening Notifications.");
      if (!notificationsLoading) {
        notificationsLoading = true;
        void import("./pages/notifications")
          .then((module) => {
            notificationsModule = module.notificationsPage;
            notificationsLoading = false;
            if (route === "notifications") {
              animateNextPage = true;
              paint();
            }
          })
          .catch((error) => {
            notificationsLoading = false;
            notificationsError = errorMessage(error);
            if (route === "notifications") {
              paint();
            }
          });
      }
      return host;
    }
    return notificationsModule(state, handlers);
  };

  const routeTitles: Record<Route, string> = {
    home: "Home",
    library: "Library",
    reading: "Reading",
    store: "Store",
    settings: "Settings",
    themes: "Themes",
    notifications: "Notifications",
    folders: "Folder books",
    help: "Help",
    contact: "Contact",
    account: "Account",
    browser: "Browser",
    book: "Book details",
    "store-book": "Book",
  };

  const paint = () => {
    for (const item of railButtons) {
      if (item.route === route) {
        item.button.setAttribute("aria-current", "page");
      } else {
        item.button.removeAttribute("aria-current");
      }
    }
    topTitle.textContent = routeTitles[route] ?? "Lumcroft";
    topAction.replaceChildren();
    if (route === "home") {
      const openTop = document.createElement("button");
      openTop.type = "button";
      openTop.className = "button primary app-top-open";
      openTop.append(icon("plus", { size: ICON_SIZE.inline }), document.createTextNode("Open a file"));
      openTop.addEventListener("click", () => hooks.openFile());
      topAction.append(openTop);
    }
    const routeChanged = lastPaintedRoute !== route;
    const firstReady = !booting && !paintedReady;
    const view = booting ? loadingPage("Loading your shelf.") : page();
    main.replaceChildren(view);
    if (!booting && (routeChanged || firstReady || animateNextPage)) {
      view.classList.add("page-enter");
    }
    animateNextPage = false;
    lastPaintedRoute = route;
    if (!booting) {
      paintedReady = true;
    }
    if (shareCode !== null && shareState === "missing") {
      document.title = "Book not found - Lumcroft";
    } else if (shareCode !== null && shareState === "loading") {
      // Keep the server's book title while the book opens.
    } else if (shareCode !== null && route === "store-book" && selectedStore) {
      document.title = selectedStore.title;
    } else {
      document.title = `Lumcroft - ${routeTitles[route] ?? "Lumcroft"}`;
    }
    // Keep the address in step with the page that is open, so a reload returns
    // to the same place after a visit to the reader or another screen.
    const addressRoutes: Route[] = [
      "home",
      "library",
      "reading",
      "store",
      "settings",
      "themes",
      "notifications",
      "folders",
      "help",
      "contact",
      "browser",
    ];
    if (addressRoutes.includes(route)) {
      try {
        const url = new URL(window.location.href);
        if (route === "home") {
          url.searchParams.delete("page");
        } else {
          url.searchParams.set("page", route);
        }
        if (shareCode !== null && shareState === "none") {
          url.pathname = "/";
        }
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      } catch {
        // A browser that refuses the address still keeps the page open.
      }
    }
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
      ...(desktopFolderBooks()
        ? [{ label: "Go to Folder books", hint: "G F", icon: "library" as IconName, run: () => go("folders" as Route) }]
        : []),
      { label: "Go to Browser", hint: "G B", icon: "globe", run: () => go("browser") },
      { label: "Go to Reading", hint: "G R", icon: "chart", run: () => go("reading") },
      { label: "Go to Store", hint: "G S", icon: "store", run: () => go("store") },
      { label: "Go to Settings", hint: "G ,", icon: "settings", run: () => go("settings") },
      { label: "Go to Themes", hint: "G T", icon: "themes", run: () => go("themes") },
      { label: "Go to Notifications", hint: "", icon: "bell", run: () => go("notifications") },
      { label: "Go to Account", hint: "G A", icon: "person", run: () => go("account") },
      ...(publisherVisible
        ? [
            {
              label: `Go to ${PUBLISHER_NAV_ITEM.label}`,
              hint: "G P",
              icon: PUBLISHER_NAV_ITEM.icon,
              run: () => window.location.assign(PUBLISHER_NAV_ITEM.href),
            },
          ]
        : []),
      ...(adminVisible
        ? [
            {
              label: `Go to ${ADMIN_NAV_ITEM.label}`,
              hint: "G D",
              icon: ADMIN_NAV_ITEM.icon,
              run: () => window.location.assign(ADMIN_NAV_ITEM.href),
            },
          ]
        : []),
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

  const goKeys: Record<string, () => void> = {
    h: () => go("home"),
    l: () => go("library"),
    ...(desktopFolderBooks() ? { f: () => go("folders") } : {}),
    b: () => go("browser"),
    r: () => go("reading"),
    s: () => go("store"),
    ",": () => go("settings"),
    t: () => go("themes"),
    a: () => go("account"),
  };
  let goPending = false;
  let goTimer = 0;
  const clearGo = () => {
    goPending = false;
    window.clearTimeout(goTimer);
    goTimer = 0;
  };
  const typing = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) {
      return false;
    }
    return (
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable
    );
  };

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && navOpen) {
      setNavOpen(false);
      clearGo();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      clearGo();
      palette();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) {
      return;
    }
    if (typing(event.target)) {
      clearGo();
      return;
    }
    if (event.key === "Escape") {
      clearGo();
      return;
    }
    if (document.querySelector(".palette-backdrop, .ctl-scrim, .ctl-dialog")) {
      clearGo();
      return;
    }
    const key = event.key.toLowerCase();
    if (goPending) {
      const action =
        goKeys[key] ??
        (key === "d" && adminVisible
          ? () => window.location.assign(ADMIN_NAV_ITEM.href)
          : key === "p" && publisherVisible
            ? () => window.location.assign(PUBLISHER_NAV_ITEM.href)
            : undefined);
      clearGo();
      if (action) {
        event.preventDefault();
        action();
      }
      return;
    }
    if (key === "g") {
      goPending = true;
      goTimer = window.setTimeout(clearGo, 1500);
      return;
    }
    if (key === "o") {
      event.preventDefault();
      hooks.openFile();
      return;
    }
    if (key === "w") {
      event.preventDefault();
      openInBrowser();
      return;
    }
    if (key === "c") {
      const last = [...state.books].sort((a, b) => b.last_opened - a.last_opened)[0];
      if (last) {
        event.preventDefault();
        hooks.openEntry(last);
      }
    }
  });

  paint();

  // A public share link: `/b/<CODE>` opens the published book, or the friendly
  // not-found panel when the code is wrong or the book is unpublished.
  if (shareCode !== null) {
    if (!shareCode) {
      shareState = "missing";
      paint();
    } else {
      void resolveShareCode(shareCode)
        .then((book) => {
          selectedStore = book;
          shareState = "none";
          route = "store-book";
          lastRoute = "store-book";
          paint();
        })
        .catch(() => {
          shareState = "missing";
          paint();
        });
    }
  }

  // A link from the store or from Checkout: `?page=store&book=pub-...` opens
  // that publisher book's page, and keeps the purchase flag for the return.
  if (wanted === "store" && wantedBook && (wantedBook.startsWith("pub-") || wantedBook.startsWith("pb_"))) {
    void publisherCatalogFromServer(wantedBook)
      .then((book) => {
        selectedStore = book;
        route = "store-book";
        lastRoute = "store-book";
        paint();
      })
      .catch(() => undefined);
  }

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
      const theme = themeByName(appearance.theme).name;
      paintTheme(theme);
      booting = false;
      paint();
    } catch (error) {
      state.notice = errorMessage(error);
      booting = false;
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
