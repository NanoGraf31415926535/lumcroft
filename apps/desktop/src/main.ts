// Boot the window: the start screen, file opening, drag and drop.

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { api, errorMessage, OPENABLE_EXTENSIONS } from "./api";
import { BookView } from "./reader";
import { startScreen } from "./start";
import type { LibraryEntry, Settings } from "./types";

function extension(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot === -1 ? "" : path.slice(dot + 1).toLowerCase();
}

async function boot(): Promise<void> {
  const app = document.querySelector<HTMLElement>("#app");
  if (!app) {
    return;
  }

  let settings: Settings = await api.loadSettings();
  let view: BookView | null = null;
  let notice: string | null = null;

  const persistSettings = (next: Settings) => {
    settings = next;
    void api.saveSettings(next).then((saved) => {
      settings = saved;
    });
  };

  const showLibrary = async () => {
    view?.destroy();
    view = null;
    const entries = await api.recentBooks();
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
          onRemove: (path) => {
            void api.removeBook(path).then(() => showLibrary());
          },
          onClear: () => {
            void api.clearLibrary().then(() => showLibrary());
          },
        },
        notice,
      ),
    );
    notice = null;
  };

  const showBook = (entry: LibraryEntry, book: Awaited<ReturnType<typeof api.openBook>>) => {
    view?.destroy();
    const bookView = new BookView(settings, {
      onSettings: persistSettings,
      onLibrary: () => {
        void showLibrary();
      },
    });
    view = bookView;
    app.replaceChildren(bookView.element);
    bookView.open(entry, book.document);
  };

  const openPath = async (path: string) => {
    const suffix = extension(path);
    if (suffix && !OPENABLE_EXTENSIONS.includes(suffix)) {
      notice = `Cannot open .${suffix} files.`;
      await showLibrary();
      return;
    }
    try {
      const book = await api.openBook(path);
      const entries = await api.recentBooks();
      const entry =
        entries.find((candidate) => candidate.path === book.path) ??
        ({
          path: book.path,
          title: book.document.metadata.title ?? path,
          author: book.document.metadata.author,
          cover: null,
          position: book.position,
          added_at: 0,
          last_opened: 0,
        } satisfies LibraryEntry);
      showBook(entry, book);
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
    if (event.key !== "F11") {
      return;
    }
    event.preventDefault();
    void getCurrentWindow()
      .isFullscreen()
      .then((full) => getCurrentWindow().setFullscreen(!full))
      .catch(() => undefined);
  });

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

  await showLibrary();
}

void boot();
