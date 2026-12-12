// Boot the window: the start screen, files, web pages, drag and drop.

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { api, errorMessage, OPENABLE_EXTENSIONS } from "./api";
import { BookView } from "./reader";
import { startScreen } from "./start";
import type { LibraryEntry, PhoneFile, Settings } from "./types";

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

function loadingScreen(host: string): HTMLElement {
  const screen = document.createElement("div");
  screen.className = "loading";
  const site = document.createElement("p");
  site.className = "loading-site";
  site.textContent = host;
  const note = document.createElement("p");
  note.className = "loading-note";
  note.textContent = "Fetching the page and setting the type.";
  screen.append(site, note);
  return screen;
}

function fileName(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

async function boot(): Promise<void> {
  const app = document.querySelector<HTMLElement>("#app");
  if (!app) {
    return;
  }

  let settings: Settings = await api.loadSettings();
  let view: BookView | null = null;
  let notice: string | null = null;
  let phoneFiles: PhoneFile[] = [];

  const platform = await api.platform().catch(() => "unknown");
  const isPhone = platform === "ios" || platform === "android";

  if (isPhone) {
    document.documentElement.dataset.platform = platform;
  }

  const persistSettings = (next: Settings) => {
    settings = next;
    void api.saveSettings(next).then((saved) => {
      settings = saved;
    });
  };

  const entryFor = async (book: Awaited<ReturnType<typeof api.openBook>>): Promise<LibraryEntry> => {
    const entries = await api.recentBooks();
    return (
      entries.find((candidate) => candidate.path === book.path) ?? {
        path: book.path,
        title: book.document.metadata.title ?? book.path,
        author: book.document.metadata.author,
        cover: null,
        position: book.position,
        added_at: 0,
        last_opened: 0,
      }
    );
  };

  const loadPhoneFiles = async () => {
    if (!isPhone) {
      return;
    }
    phoneFiles = await api.phoneFiles().catch(() => []);
  };

  const showLibrary = async () => {
    view?.destroy();
    view = null;
    const entries = await api.recentBooks();
    await loadPhoneFiles();
    app.replaceChildren(
      startScreen(
        entries,
        {
          onOpenFile: () => {
            void openFromDialog();
          },
          onOpenEntry: (entry) => {
            void openPath(entry.path);
          },
          onOpenUrl: (url) => {
            void openUrl(url);
          },
          onPaste: () => api.readClipboard().catch(() => ""),
          onRemove: (path) => {
            void api.removeBook(path).then(() => showLibrary());
          },
          onClear: () => {
            void api.clearLibrary().then(() => showLibrary());
          },
          onOpenPhoneFile: (file) => {
            void openPath(file.path);
          },
        },
        notice,
        phoneFiles,
      ),
    );
    notice = null;
  };

  const showBook = (entry: LibraryEntry, book: Awaited<ReturnType<typeof api.openBook>>) => {
    view?.destroy();
    const bookView = new BookView(
      settings,
      {
        onSettings: persistSettings,
        onLibrary: () => {
          void showLibrary();
        },
        onOpenUrl: (url) => {
          void openUrl(url);
        },
        onRefresh: (url) => {
          void refresh(url);
        },
        onPaste: () => api.readClipboard().catch(() => ""),
      },
      { compact: isPhone },
    );
    view = bookView;
    app.replaceChildren(bookView.element);
    bookView.open(entry, book.document);
  };

  const openUrl = async (raw: string) => {
    const url = raw.trim();
    if (!url) {
      return;
    }
    app.replaceChildren(loadingScreen(hostOf(url)));
    try {
      const book = await api.openWeb(url);
      showBook(await entryFor(book), book);
    } catch (error) {
      notice = errorMessage(error);
      await showLibrary();
    }
  };

  const refresh = async (url: string) => {
    try {
      const book = await api.refreshWeb(url);
      if (view) {
        view.reload(book.document);
      } else {
        showBook(await entryFor(book), book);
      }
    } catch (error) {
      notice = errorMessage(error);
      await showLibrary();
    }
  };

  const openPath = async (path: string) => {
    if (path.startsWith("http://") || path.startsWith("https://")) {
      await openUrl(path);
      return;
    }
    const suffix = extension(path);
    if (suffix && !OPENABLE_EXTENSIONS.includes(suffix)) {
      notice = `Cannot open .${suffix} files.`;
      await showLibrary();
      return;
    }
    app.replaceChildren(loadingScreen(fileName(path)));
    try {
      const book = await api.openBook(path);
      showBook(await entryFor(book), book);
    } catch (error) {
      notice = errorMessage(error);
      await showLibrary();
    }
  };

  const openFromDialog = async () => {
    try {
      const picked = await api.pickFile();
      if (picked) {
        await openPath(picked);
      }
    } catch (error) {
      notice = errorMessage(error);
      await showLibrary();
    }
  };

  window.addEventListener("keydown", (event) => {
    if (event.key !== "F11" || isPhone) {
      return;
    }
    event.preventDefault();
    void getCurrentWindow()
      .isFullscreen()
      .then((full) => getCurrentWindow().setFullscreen(!full))
      .catch(() => undefined);
  });

  if (!isPhone) {
    try {
      await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === "drop" && event.payload.paths.length > 0) {
          const first = event.payload.paths[0];
          if (first) {
            void openPath(first);
          }
        }
      });
    } catch {
      // Without drag and drop the open button still works.
    }
  }

  // A file sent with "Open in Pagefold" lands in the app folder while the app
  // is in the background, so the start screen looks again when it returns.
  window.addEventListener("focus", () => {
    if (!view) {
      void showLibrary();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (!view && document.visibilityState === "visible") {
      void showLibrary();
    }
  });

  await showLibrary();
}

void boot();
