// Boot a shell: the pages, the reader, files and web pages.
//
// The desktop entry passes drag and drop and fullscreen. The web entry passes
// its own file picker, and leaves the rest to the browser.

import { enterAccount, offerImport } from "./account/gate";
import { api, errorMessage, OPENABLE_EXTENSIONS } from "./api";
import { installFonts } from "./fonts";
import { countKey, rememberPages } from "./measure";
import { BookView } from "./reader";
import { applyMotionSetting, dropCover, settleCover } from "./motion";
import { loadSettings, onSettings, saveSettings } from "./settings-store";
import { mountShell } from "./shell";
import type { ShellStart } from "./shell";
import type { LibraryEntry, Settings } from "./types";
import { messageDialog } from "./controls";
import { failedScreen, loadingScreen, plainOpenReason } from "./open-state";

/// The few things a shell gives the shared boot.
export interface BootPlatform {
  /// Hear about a file dropped on the window.
  onDrop?: (open: (path: string) => void) => void | Promise<void>;
  /// Go in or out of fullscreen. A browser tab has its own control.
  toggleFullscreen?: () => void;
}

function extension(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot === -1 ? "" : path.slice(dot + 1).toLowerCase();
}

function hostOf(url: string): string {
  try {
    const parsed = new URL(url.includes("://") ? url : `https://${url}`);
    return parsed.host || url;
  } catch {
    return url;
  }
}

function fileName(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

export async function bootApp(shell: BootPlatform = {}): Promise<void> {
  const app = document.querySelector<HTMLElement>("#app");
  if (!app) {
    return;
  }

  // The door comes first. Without an account the page shows the sign in
  // screen and stops here: there is no local shelf to fall back on.
  const account = await enterAccount(app);
  if (!account) {
    return;
  }

  installFonts();
  let settings: Settings = await loadSettings();
  applyMotionSetting(settings);
  let view: BookView | null = null;
  // Every view writes the one copy in the settings store. A change reaches the
  // page that is open, and a book that opens later starts from it.
  onSettings((next) => {
    settings = next;
    applyMotionSetting(next);
    view?.setSettings(next);
  });
  // A number for the reading session. A book that arrives after the reader was
  // left must stay away, or the reader would come back on its own.
  let session = 0;

  const platform = await api.platform().catch(() => "unknown");
  const isPhone = platform === "ios" || platform === "android";
  if (isPhone) {
    document.documentElement.dataset.platform = platform;
  }

  // A slider sends a value for every step. The page follows at once, and the
  // shelf is written once the hand stops.
  let pendingSettings: Settings | null = null;
  let saveTimer = 0;
  const flushSettings = () => {
    if (pendingSettings === null) {
      return;
    }
    const next = pendingSettings;
    pendingSettings = null;
    window.clearTimeout(saveTimer);
    saveTimer = 0;
    void saveSettings(next).catch((error) => {
      void messageDialog("Cannot save the settings", errorMessage(error));
    });
  };
  const persistSettings = (next: Settings) => {
    pendingSettings = next;
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flushSettings, 200);
  };
  window.addEventListener("beforeunload", flushSettings);

  /// The shelf entry of the book that was just opened. The place comes from
  /// the book itself, because a fetched chapter joins a book and asks for the
  /// chapter that was just fetched, not for the place saved last time.
  const entryFor = async (
    book: Awaited<ReturnType<typeof api.openBook>>,
  ): Promise<LibraryEntry> => {
    const entries = await api.recentBooks();
    const found = entries.find((candidate) => candidate.path === book.path);
    const entry: LibraryEntry = found ?? {
      id: book.path,
      path: book.path,
      title: book.document.metadata.title ?? book.path,
      author: book.document.metadata.author,
      cover: null,
      position: book.position,
      added_at: 0,
      last_opened: 0,
      rating: null,
      collections: [],
      from_folder: false,
      missing: false,
    };
    return { ...entry, position: book.position };
  };

  // The single loading screen that stays over the reader until its first
  // page is on the screen. One screen from the click to the words: no blank
  // reader and no second loading screen in between.
  let opening: HTMLElement | null = null;
  let openingTimer = 0;

  const dropOpening = () => {
    window.clearTimeout(openingTimer);
    openingTimer = 0;
    if (opening) {
      opening.remove();
      opening = null;
    }
  };

  const finishOpening = (loader: HTMLElement | null) => {
    if (!loader || !loader.isConnected) {
      return;
    }
    if (opening === loader) {
      window.clearTimeout(openingTimer);
      openingTimer = 0;
      opening = null;
    }
    if (loader.classList.contains("is-leaving")) {
      return;
    }
    loader.classList.add("is-leaving");
    window.setTimeout(() => loader.remove(), 220);
  };

  const showShell = (start?: ShellStart) => {
    session += 1;
    dropCover();
    dropOpening();
    flushSettings();
    view?.destroy();
    view = null;
    mountShell(
      app,
      {
        openFile: () => {
          void openFromDialog();
        },
        openEntry: (entry, fromStart) => {
          void openPath(entry.path, fromStart === true, entry);
        },
        openUrl: (url) => {
          void openUrl(url);
        },
      },
      start,
    );
  };

  const showBook = (entry: LibraryEntry, book: Awaited<ReturnType<typeof api.openBook>>) => {
    view?.destroy();
    const loader = opening;
    if (loader) {
      window.clearTimeout(openingTimer);
      openingTimer = 0;
      opening = loader;
    }
    const bookView = new BookView(
      settings,
      {
        onSettings: persistSettings,
        onLibrary: () => {
          showShell({ route: "library" });
        },
        onOpenUrl: (url) => {
          void openUrl(url);
        },
        onRefresh: (url) => {
          void refresh(url);
        },
        onNext: (url) => {
          void openNext(url);
        },
        onPaste: () => api.readClipboard().catch(() => ""),
        onDetails: (entry) => {
          // The reader has counted the book already, so its details screen
          // shows the same number at once.
          if (view) {
            const count = view.pageCount();
            if (count.final && count.pages > 0) {
              rememberPages(
                entry.path,
                countKey(settings, window.innerWidth, window.innerHeight),
                count.pages,
              );
            }
          }
          showShell({ route: "book", entry, fromReader: true });
        },
        onHelp: () => {
          showShell({ route: "help" });
        },
        onReady: () => {
          finishOpening(loader);
        },
      },
      { compact: isPhone },
    );
    view = bookView;
    app.replaceChildren(bookView.element);
    if (loader) {
      // The same screen that was in the shell moves over the reader and
      // fades away once the first page is measured. The fallback keeps a
      // slow book from holding the screen forever.
      loader.classList.add("loading-overlay");
      app.append(loader);
      opening = loader;
      openingTimer = window.setTimeout(() => finishOpening(loader), 15_000);
    }
    bookView.open(entry, book.document);
    bookView.setNext(book.next ?? null);
    bookView.setNotice(book.notice ?? null);
  };

  /// Show a loading screen inside the shell when one is open, so the page
  /// header stays in place and the page does not jump while a book opens.
  const showLoading = (screen: HTMLElement): void => {
    window.clearTimeout(openingTimer);
    openingTimer = 0;
    opening = screen;
    const main = app.querySelector<HTMLElement>(".shell > main");
    if (main) {
      main.replaceChildren(screen);
    } else {
      app.replaceChildren(screen);
    }
  };

  const openUrl = async (raw: string) => {
    const url = raw.trim();
    if (!url) {
      return;
    }
    const mine = ++session;
    showLoading(loadingScreen(hostOf(url)));
    try {
      const book = await api.openWeb(url);
      const entry = await entryFor(book);
      if (mine !== session) {
        return;
      }
      showBook(entry, book);
    } catch (error) {
      if (mine !== session) {
        return;
      }
      showShell();
      window.setTimeout(() => {
        void messageDialog("Cannot open the page", errorMessage(error));
      }, 0);
    }
  };

  const refresh = async (url: string) => {
    const mine = session;
    try {
      const book = await api.refreshWeb(url);
      if (mine !== session) {
        return;
      }
      if (view) {
        view.reload(book.document);
        view.setNext(book.next ?? null);
      } else {
        const entry = await entryFor(book);
        if (mine === session) {
          showBook(entry, book);
        }
      }
    } catch (error) {
      if (mine !== session) {
        return;
      }
      showShell();
      window.setTimeout(() => {
        void messageDialog("Cannot refresh the page", errorMessage(error));
      }, 0);
    }
  };

  /// Go on with the next part of a web book, in the book view that is open.
  const openNext = async (url: string) => {
    const mine = ++session;
    try {
      const book = await api.openWeb(url);
      const entry = await entryFor(book);
      if (mine !== session) {
        return;
      }
      if (view) {
        view.open(entry, book.document);
        view.setNext(book.next ?? null);
        view.setNotice(book.notice ?? null);
      } else {
        showBook(entry, book);
      }
    } catch (error) {
      if (mine !== session) {
        return;
      }
      window.setTimeout(() => {
        void messageDialog("Cannot open the next chapter", errorMessage(error));
      }, 0);
    }
  };

  /// Open a book from the library, or a file from the disk.
  ///
  /// A saved web chapter is on the shelf, so it opens from the shelf and needs
  /// no network. Only a link that was never saved is fetched from its site.
  const openPath = async (path: string, fromStart = false, knownEntry?: LibraryEntry) => {
    const web = path.startsWith("http://") || path.startsWith("https://");
    if (!web) {
      const suffix = extension(path);
      if (suffix && !OPENABLE_EXTENSIONS.includes(suffix)) {
        void messageDialog(
          "Cannot open this file",
          `Lumcroft cannot open .${suffix} files. Open an EPUB or a PDF.`,
        );
        return;
      }
    }
    const mine = ++session;
    const suffix = extension(path);
    const pdf = suffix === "pdf" || path.toLowerCase().includes(".pdf");
    const loading = loadingScreen(
      fileName(path),
      pdf ? "Opening the PDF and setting the type." : "Opening the book and setting the type.",
      { cover: knownEntry?.cover ?? null, title: knownEntry?.title ?? fileName(path) },
    );
    showLoading(loading);
    settleCover(path, loading.querySelector<HTMLElement>(".loading-cover"));
    try {
      const book = await api.openBook(path);
      const entry = await entryFor(book);
      if (mine !== session) {
        return;
      }
      showBook(fromStart ? { ...entry, position: { chapter: 0, page: 0, percent: 0 } } : entry, book);
    } catch (error) {
      if (mine !== session) {
        return;
      }
      if (web) {
        await openUrl(path);
        return;
      }
      // A book from the account shelf keeps its real title and cover on the
      // failed state, not the path or a blank card.
      const known = (await api.recentBooks().catch(() => [] as LibraryEntry[])).find(
        (entry) => entry.path === path,
      );
      dropOpening();
      app.replaceChildren(
        failedScreen(
          known?.title ?? fileName(path),
          plainOpenReason(error),
          {
            back: () => showShell(),
            another: () => {
              void openFromDialog();
            },
          },
          known?.cover ?? null,
        ),
      );
    }
  };

  const openFromDialog = async () => {
    try {
      const picked = await api.pickFile();
      if (picked) {
        await openPath(picked);
      }
    } catch (error) {
      void messageDialog("Cannot open the file", errorMessage(error));
    }
  };

  window.addEventListener("keydown", (event) => {
    if (event.key !== "F11" || isPhone || !shell.toggleFullscreen) {
      return;
    }
    event.preventDefault();
    shell.toggleFullscreen();
  });

  if (!isPhone && shell.onDrop) {
    try {
      await shell.onDrop((path) => {
        void openPath(path);
      });
    } catch {
      // Without drag and drop the open button still works.
    }
  }

  // A link from the legacy shelf page asks for a book to open in the reader:
  // `/?page=library&open=<path>`. The open parameter is removed first, so a
  // later page change never carries it again.
  const bootParams = new URLSearchParams(window.location.search);
  const openTarget = bootParams.get("open");
  if (openTarget) {
    bootParams.delete("open");
    const query = bootParams.toString();
    try {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
      );
    } catch {
      // The book still opens when the address cannot change.
    }
  }

  showShell();

  if (openTarget) {
    void openPath(openTarget);
  }

  // The first sign in with an old shelf file offers the books once.
  void offerImport();
}
