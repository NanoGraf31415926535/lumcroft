// Every call into the Rust side lives here.
//
// In a browser, without the Rust side, the same calls answer with sample data
// so the pages can be looked at. The window always takes the real path.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { signedOut } from "./account/types";
import type { AccountView, DeleteReport, ImportReport } from "./account/types";
import {
  demoBooks,
  demoCatalog,
  demoCollections,
  demoReadingSessions,
  demoSettings,
  rememberDemoSession,
} from "./demo";
import { OPENABLE_EXTENSIONS } from "./openable";
import { live } from "./platform";
import type {
  Appearance,
  BookDetails,
  BookRating,
  Catalog,
  CatalogBook,
  Collection,
  Document,
  LibraryEntry,
  PageMark,
  PhoneFile,
  ReadingPosition,
  ReadingSession,
  Settings,
  SystemVoice,
} from "./types";

/// A bookmark as the shelf writes it: a part of the book and a page in it.
interface ShelfMark {
  id: string;
  chapter: number;
  block: number;
  label: string;
}

/// Bookmarks of a browser preview. They last while the page is open, so the
/// same path can be closed and opened again.
const demoMarks = new Map<string, PageMark[]>();
let demoMarkCount = 0;

/// Ratings of a browser preview. They last while the page is open, so a book
/// that is closed and opened again keeps its stars and its note.
const demoRatings = new Map<string, BookRating>();

function demoLibrary(): LibraryEntry[] {
  return demoBooks().map((entry) => {
    const rating = demoRatings.get(entry.path);
    return { ...entry, rating: rating && rating.stars > 0 ? rating.stars : null };
  });
}

function demoDetails(entry: LibraryEntry): BookDetails {
  const rating = demoRatings.get(entry.path);
  return {
    path: entry.path,
    title: entry.title,
    author: entry.author,
    cover: entry.cover,
    language: null,
    description: null,
    format: entry.path.split(".").pop() ?? "book",
    chapters: [],
    words: 0,
    chapter_words: [],
    chapter: null,
    position: entry.position,
    added_at: entry.added_at,
    last_read: entry.last_opened || null,
    stars: rating?.stars ?? 0,
    note: rating?.note ?? "",
    source_name: "Local file",
    source_url: null,
    licence: null,
    licence_url: null,
  };
}

export interface OpenedBook {
  path: string;
  document: Document;
  position: ReadingPosition;
  /// For a web book: the address of the next part, when the page links to it.
  next?: string | null;
  /// One line about the page, such as why it is not in the library.
  notice?: string | null;
}


function call<T>(
  command: string,
  args: Record<string, unknown> | undefined,
  demo: () => T | Promise<T>,
): Promise<T> {
  if (!live) {
    return Promise.resolve(demo());
  }
  return invoke<T>(command, args);
}

/// The shelf keeps the part and the page in its own names.
function markOf(mark: ShelfMark): PageMark {
  return { id: mark.id, section: mark.chapter, page: mark.block, label: mark.label };
}

export const desktopApi = {
  openBook: (path: string) =>
    call<OpenedBook>("open_book", { path }, () => {
      // A browser preview can open a book that a test puts in the page.
      const demo = (
        globalThis as { __pagefoldDemoBook?: (path: string) => OpenedBook }
      ).__pagefoldDemoBook;
      if (demo) {
        return demo(path);
      }
      throw new Error("The reader needs the window.");
    }),
  openWeb: (url: string) =>
    call<OpenedBook>("open_web", { url }, () => {
      throw new Error("The reader needs the window.");
    }),
  refreshWeb: (url: string) =>
    call<OpenedBook>("refresh_web", { url }, () => {
      throw new Error("The reader needs the window.");
    }),
  readClipboard: () => call<string>("read_clipboard", undefined, () => ""),
  platform: () => call<string>("app_platform", undefined, () => "browser"),
  phoneFiles: () => call<PhoneFile[]>("phone_files", undefined, () => []),
  recentBooks: () => call<LibraryEntry[]>("recent_books", undefined, demoLibrary),
  removeBook: (path: string) =>
    call<LibraryEntry[]>("remove_book", { path }, () => {
      demoRatings.delete(path);
      return demoLibrary().filter((entry) => entry.path !== path);
    }),
  bookDetails: (path: string) =>
    call<BookDetails>("book_details", { path }, () => {
      const entry = demoLibrary().find((book) => book.path === path);
      if (!entry) {
        throw new Error("This book is not on the shelf.");
      }
      return demoDetails(entry);
    }),
  bookRating: (path: string) =>
    call<BookRating | null>("book_rating", { path }, () => demoRatings.get(path) ?? null),
  setBookRating: (path: string, stars: number, note: string) =>
    call<BookRating | null>("set_book_rating", { path, stars, note }, () => {
      if (stars <= 0 && !note.trim()) {
        demoRatings.delete(path);
        return null;
      }
      const rating: BookRating = { stars, note: note.trim() };
      demoRatings.set(path, rating);
      return rating;
    }),
  clearLibrary: () => call<LibraryEntry[]>("clear_library", undefined, () => []),
  loadSettings: () => call<Settings>("load_settings", undefined, demoSettings),
  saveSettings: (settings: Settings) =>
    call<Settings>("save_settings", { settings }, () => settings),
  systemVoices: () => call<SystemVoice[]>("system_voices", undefined, () => []),
  speakText: (text: string, voice: string | null, rate: number) =>
    call<void>("speak_text", { text, voice, rate }, () => {
      throw new Error("Speech needs the window.");
    }),
  stopSpeech: () => call<void>("stop_speech", undefined, () => undefined),
  savePosition: (path: string, position: ReadingPosition) =>
    call<LibraryEntry[]>("save_position", { path, position }, demoBooks),
  readingSessions: () =>
    call<ReadingSession[]>("reading_sessions", undefined, demoReadingSessions),
  saveReadingSession: (
    path: string,
    start: number,
    end: number,
    pages: number,
    words: number,
  ) =>
    call<ReadingSession>(
      "save_reading_session",
      { path, start, end, pages, words },
      () => {
        const entry = demoLibrary().find((book) => book.path === path);
        const session: ReadingSession = {
          id: `demo-session-${start}-${pages}`,
          path,
          title: entry?.title ?? path,
          start,
          end,
          pages,
          words,
        };
        rememberDemoSession(session);
        return session;
      },
    ),
  bookmarks: (path: string) =>
    call<ShelfMark[]>("bookmarks", { path }, () =>
      (demoMarks.get(path) ?? []).map((mark) => ({
        id: mark.id,
        chapter: mark.section,
        block: mark.page,
        label: mark.label,
      })),
    ).then((marks) => marks.map(markOf)),
  addBookmark: (path: string, section: number, page: number, label: string) =>
    call<ShelfMark>(
      "add_bookmark",
      { path, chapter: section, block: page, label },
      () => {
        const marks = demoMarks.get(path) ?? [];
        const known = marks.find((mark) => mark.section === section && mark.page === page);
        if (known) {
          return { id: known.id, chapter: known.section, block: known.page, label: known.label };
        }
        demoMarkCount += 1;
        const mark: PageMark = { id: `demo-mark-${demoMarkCount}`, section, page, label };
        demoMarks.set(path, [...marks, mark]);
        return { id: mark.id, chapter: mark.section, block: mark.page, label: mark.label };
      },
    ).then(markOf),
  removeBookmark: (id: string) =>
    call<boolean>("remove_bookmark", { id }, () => {
      for (const [path, marks] of demoMarks) {
        const next = marks.filter((mark) => mark.id !== id);
        if (next.length !== marks.length) {
          demoMarks.set(path, next);
          return true;
        }
      }
      return false;
    }),
  collections: () => call<Collection[]>("collections", undefined, demoCollections),
  addToCollection: (path: string, collection: string) =>
    call<void>("add_to_collection", { path, collection }, () => undefined),
  appearance: () =>
    call<Appearance>("appearance", undefined, () => ({
      theme: "paper",
      name: "",
      shelf_path: "~/Library/Application Support/Pagefold/shelf.json",
      storage: {
        mode: "local_file",
        place: "~/Library/Application Support/Pagefold/shelf.json",
        reason: null,
      },
      storage_sentence: "Local file on this computer",
    })),
  setAppearance: (theme: string, name: string) =>
    call<Appearance>("set_appearance", { theme, name }, () => ({
      theme,
      name,
      shelf_path: "~/Library/Application Support/Pagefold/shelf.json",
      storage: {
        mode: "local_file",
        place: "~/Library/Application Support/Pagefold/shelf.json",
        reason: null,
      },
      storage_sentence: "Local file on this computer",
    })),
  storeSearch: (query: string, subject: string | null) =>
    call<Catalog>("store_search", { query, subject }, () => demoCatalog(query, subject)),
  /// How far a download has come. It answers a function that stops listening.
  onStoreProgress: async (
    handler: (id: string, received: number, total: number | null) => void,
  ): Promise<() => void> => {
    if (!live) {
      return () => undefined;
    }
    const stop = await listen<{ id: string; received: number; total: number | null }>(
      "store-progress",
      (event) => handler(event.payload.id, event.payload.received, event.payload.total),
    );
    return () => {
      void stop();
    };
  },
  storeAdd: (book: CatalogBook) =>
    call<LibraryEntry>("store_add", { book }, () => {
      throw new Error("Downloading a book needs the window.");
    }),
  openExternal: (url: string) =>
    call<void>("open_external", { url }, () => undefined),
  // The account. In a browser preview there is no account, so the pages show
  // the sign in screen and never a local shelf.
  account: () => call<AccountView>("account", undefined, signedOut),
  accountSignIn: () =>
    call<{ url: string }>("account_sign_in", undefined, () => {
      throw new Error("The sign-in page needs the window.");
    }),
  accountSignOut: () =>
    call<Record<string, never>>("account_sign_out", undefined, () => ({})),
  accountDelete: () =>
    call<DeleteReport>("account_delete", undefined, () => {
      throw new Error("Deleting an account needs the window.");
    }),
  accountImportCheck: () =>
    call<ImportReport>("account_import_check", undefined, () => ({
      found: false,
      before: 0,
      after: 0,
      imported: 0,
      message: "",
    })),
  accountImport: () =>
    call<ImportReport>("account_import", undefined, () => ({
      found: false,
      before: 0,
      after: 0,
      imported: 0,
      message: "",
    })),
  accountImportDismiss: () =>
    call<Record<string, never>>("account_import_dismiss", undefined, () => ({})),
  /// Tell the page that the account changed, as the Rust side does.
  onAccountChanged: async (handler: (view: AccountView) => void): Promise<() => void> => {
    if (!live) {
      return () => undefined;
    }
    const stop = await listen<AccountView>("account-changed", (event) => handler(event.payload));
    return () => {
      void stop();
    };
  },
  async pickFile(): Promise<string | null> {
    if (!live) {
      return null;
    }
    const picked = await openDialog({
      multiple: false,
      directory: false,
      title: "Open a book",
      filters: [{ name: "Books and documents", extensions: OPENABLE_EXTENSIONS }],
    });
    return typeof picked === "string" ? picked : null;
  },
};

export function errorMessage(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Something went wrong.";
}
