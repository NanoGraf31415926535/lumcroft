// Every call into the Rust side lives here.
//
// In a browser, without the Rust side, the same calls answer with sample data
// so the pages can be looked at. The window always takes the real path.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { signedOut } from "./account/types";
import { fetchedPageOf, workerEndpoint } from "./fetch-service";
import type { AccountView, DeleteReport, ImportReport } from "./account/types";
import {
  demoBooks,
  demoCatalog,
  demoCollections,
  demoReadingSessions,
  demoReadingStats,
  demoSettings,
  rememberDemoSession,
  rememberDemoStats,
} from "./demo";
import { OPENABLE_EXTENSIONS } from "./openable";
import { live } from "./platform";
import type {
  Appearance,
  BookAbout,
  BookDetails,
  BookRating,
  Catalog,
  CatalogBook,
  DiscoverBook,
  DiscoverHome,
  DiscoverSearchResult,
  Collection,
  Document,
  FolderBrowse,
  FolderScanResult,
  FolderState,
  Highlight,
  LibraryEntry,
  Note,
  NotificationList,
  NotificationReadResult,
  PageMark,
  PhoneFile,
  ReadingPosition,
  ReadingSession,
  ReadingStatsDay,
  ReaderTalk,
  SavedWebPage,
  Settings,
  StoreBookDetails,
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

/// Highlights and notes of a browser preview, kept for the open page.
const demoHighlights = new Map<string, Highlight[]>();
const demoNotes = new Map<string, Note[]>();
let demoHighlightCount = 0;
let demoNoteCount = 0;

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
  /// The language of the chosen copy, when one was kept.
  language?: string | null;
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
  readPdf: (path: string) =>
    call<ArrayBuffer>("read_pdf", { path }, () => {
      throw new Error("The reader needs the window to show original PDF pages.");
    }),
  openWeb: (url: string) =>
    call<OpenedBook>("open_web", { url }, () => {
      throw new Error("The reader needs the window.");
    }),
  refreshWeb: (url: string) =>
    call<OpenedBook>("refresh_web", { url }, () => {
      throw new Error("The reader needs the window.");
    }),
  fetchPage: (url: string) =>
    call<unknown>("fetch_web_page", { url }, () => {
      throw new Error("The browser needs the window.");
    }).then((payload) => fetchedPageOf(payload)),
  saveWebPage: (url: string, document: Document) =>
    call<SavedWebPage>("save_web_page", { url, document }, () => {
      throw new Error("The browser needs the window.");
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
  notificationsList: () =>
    call<NotificationList>("notifications_list", undefined, () => ({ unread: 0, notifications: [] })),
  notificationRead: (id: string) =>
    call<NotificationReadResult>("notification_read", { id }, () => ({ updated: 0, unread: 0 })),
  notificationsReadAll: () =>
    call<NotificationReadResult>("notifications_read_all", undefined, () => ({ updated: 0, unread: 0 })),
  readingStats: () => call<ReadingStatsDay[]>("reading_stats", undefined, demoReadingStats),
  saveReadingStats: (date: string, seconds: number, pages: number, booksFinished: number) =>
    call<ReadingStatsDay>(
      "save_reading_stats",
      { date, seconds, pages, booksFinished },
      () => rememberDemoStats({ date, seconds, pages, books_finished: booksFinished }),
    ),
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
  highlights: (path: string) =>
    call<Highlight[]>("highlights", { path }, () => [...(demoHighlights.get(path) ?? [])]),
  saveHighlight: (
    path: string,
    highlight: {
      id?: string;
      chapter: number;
      block: number;
      start: number;
      end: number;
      text: string;
      colour: string;
    },
  ) =>
    call<Highlight>(
      "save_highlight",
      {
        path,
        id: highlight.id ?? "",
        chapter: highlight.chapter,
        block: highlight.block,
        start: highlight.start,
        end: highlight.end,
        text: highlight.text,
        colour: highlight.colour,
      },
      () => {
        const list = demoHighlights.get(path) ?? [];
        const known = highlight.id
          ? list.find((item) => item.id === highlight.id)
          : undefined;
        demoHighlightCount += known ? 0 : 1;
        const saved: Highlight = {
          id: known?.id ?? `demo-highlight-${demoHighlightCount}`,
          book: path,
          chapter: highlight.chapter,
          block: highlight.block,
          start: highlight.start,
          end: highlight.end,
          text: highlight.text.trim(),
          colour: highlight.colour,
          created_at: known?.created_at ?? Math.floor(Date.now() / 1000),
        };
        demoHighlights.set(path, [...list.filter((item) => item.id !== saved.id), saved]);
        return saved;
      },
    ),
  updateHighlight: (path: string, id: string, colour: string) =>
    call<Highlight>("update_highlight", { path, id, colour }, () => {
      const list = demoHighlights.get(path) ?? [];
      const known = list.find((item) => item.id === id);
      if (!known) {
        throw new Error(`there is no highlight with the id ${id}`);
      }
      const saved = { ...known, colour };
      demoHighlights.set(path, list.map((item) => (item.id === id ? saved : item)));
      return saved;
    }),
  removeHighlight: (path: string, id: string) =>
    call<boolean>("remove_highlight", { path, id }, () => {
      const list = demoHighlights.get(path) ?? [];
      const next = list.filter((item) => item.id !== id);
      demoHighlights.set(path, next);
      return next.length !== list.length;
    }),
  notes: (path: string) =>
    call<Note[]>("notes", { path }, () => [...(demoNotes.get(path) ?? [])]),
  saveNote: (
    path: string,
    note: {
      id?: string;
      chapter: number;
      block: number;
      start: number;
      end: number;
      text: string;
      highlight: string | null;
    },
  ) =>
    call<Note>(
      "save_note",
      {
        path,
        id: note.id ?? "",
        chapter: note.chapter,
        block: note.block,
        start: note.start,
        end: note.end,
        text: note.text,
        highlight: note.highlight,
      },
      () => {
        const list = demoNotes.get(path) ?? [];
        const known = note.id ? list.find((item) => item.id === note.id) : undefined;
        demoNoteCount += known ? 0 : 1;
        const saved: Note = {
          id: known?.id ?? `demo-note-${demoNoteCount}`,
          book: path,
          chapter: note.chapter,
          block: note.block,
          start: note.start,
          end: note.end,
          text: note.text.trim(),
          highlight: note.highlight,
          created_at: known?.created_at ?? Math.floor(Date.now() / 1000),
        };
        demoNotes.set(path, [...list.filter((item) => item.id !== saved.id), saved]);
        return saved;
      },
    ),
  removeNote: (path: string, id: string) =>
    call<boolean>("remove_note", { path, id }, () => {
      const list = demoNotes.get(path) ?? [];
      const next = list.filter((item) => item.id !== id);
      demoNotes.set(path, next);
      return next.length !== list.length;
    }),
  writeClipboard: (text: string) =>
    call<boolean>("write_clipboard", { text }, async () => {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    }),
  collections: () => call<Collection[]>("collections", undefined, demoCollections),
  addToCollection: (path: string, collection: string) =>
    call<void>("add_to_collection", { path, collection }, () => undefined),
  folders: () =>
    call<FolderState>("folder_state", undefined, () => ({
      supported: false,
      message: "Folder books are on the Mac or in the app folder.",
      places: [],
      watched: [],
    })),
  browseFolder: (path?: string | null) =>
    call<FolderBrowse>("browse_folder", { path: path ?? null }, () => {
      throw new Error("Folder books are on the Mac or in the app folder.");
    }),
  addFolder: (path: string) =>
    call<FolderScanResult>("add_folder", { path }, () => {
      throw new Error("Folder books are on the Mac or in the app folder.");
    }),
  removeFolder: (path: string) =>
    call<FolderScanResult>("remove_folder", { path }, () => {
      throw new Error("Folder books are on the Mac or in the app folder.");
    }),
  refreshFolders: () =>
    call<FolderScanResult>("refresh_folders", undefined, () => ({
      added: 0,
      updated: 0,
      missing: 0,
      skipped: [],
      watched: [],
      books: demoLibrary(),
    })),
  appearance: () =>
    call<Appearance>("appearance", undefined, () => ({
      theme: "paper",
      name: "",
      shelf_path: "~/Library/Application Support/Lumcroft/shelf.json",
      storage: {
        mode: "local_file",
        place: "~/Library/Application Support/Lumcroft/shelf.json",
        reason: null,
      },
      storage_sentence: "Local file on this computer",
    })),
  setAppearance: (theme: string, name: string) =>
    call<Appearance>("set_appearance", { theme, name }, () => ({
      theme,
      name,
      shelf_path: "~/Library/Application Support/Lumcroft/shelf.json",
      storage: {
        mode: "local_file",
        place: "~/Library/Application Support/Lumcroft/shelf.json",
        reason: null,
      },
      storage_sentence: "Local file on this computer",
    })),
  storeSearch: (query: string, subject: string | null, _sort?: string, _tag?: string | null) =>
    call<Catalog>("store_search", { query, subject }, () => demoCatalog(query, subject)),
  /// P4 discovery is a web service call; the desktop window shows no
  /// discovery spots until its own store search returns rows.
  discoverHome: async (): Promise<DiscoverHome> => ({
    new_releases: [],
    fresh_voices: [],
    hidden_gems: [],
  }),
  discoverSearch: async (params: {
    q?: string;
    sort?: string;
    category?: string | null;
    tag?: string | null;
    free?: boolean;
    limit?: number;
    offset?: number;
  } = {}): Promise<DiscoverSearchResult> => ({
    books: [],
    total: 0,
    limit: params.limit ?? 20,
    offset: params.offset ?? 0,
    sort: params.sort ?? "relevance",
    query: params.q ?? "",
    category: params.category ?? null,
    tag: params.tag ?? null,
    free_only: params.free === true,
    ranking: {},
  }),
  discoverBook: async (_id: string): Promise<DiscoverBook | null> => null,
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
  storeBook: async (book: CatalogBook): Promise<StoreBookDetails> => ({
    book,
    copies: 1,
    languages: 1,
    in_library: false,
    entry: null,
    chosen_copy: null,
    copies_list: [],
  }),
  bookAbout: async (title: string, author: string | null): Promise<BookAbout> => {
    const response = await fetch(
      `${workerEndpoint()}/v1/about?title=${encodeURIComponent(title)}&author=${encodeURIComponent(author ?? "")}`,
      { headers: { accept: "application/json" } },
    );
    const body = (await response.json().catch(() => ({}))) as {
      description?: unknown;
      key?: unknown;
      cached?: unknown;
      error?: unknown;
    };
    if (!response.ok) {
      throw new Error(
        typeof body.error === "string" ? body.error : `The book description answered ${response.status}.`,
      );
    }
    return {
      description: typeof body.description === "string" ? body.description : null,
      key: typeof body.key === "string" ? body.key : null,
      cached: body.cached === true,
    };
  },
  readerTalk: async (title: string, author: string | null, lang: string): Promise<ReaderTalk> => {
    const response = await fetch(
      `${workerEndpoint()}/v1/reader-talk?title=${encodeURIComponent(title)}&author=${encodeURIComponent(author ?? "")}&lang=${encodeURIComponent(lang)}`,
      { headers: { accept: "application/json" } },
    );
    const body = (await response.json().catch(() => ({}))) as {
      posts?: unknown;
      source?: unknown;
      translated?: unknown;
      cached?: unknown;
      fetched_at?: unknown;
      error?: unknown;
    };
    if (!response.ok) {
      throw new Error(
        typeof body.error === "string" ? body.error : `Reader talk answered ${response.status}.`,
      );
    }
    const posts = Array.isArray(body.posts)
      ? (body.posts as ReaderTalk["posts"]).filter(
          (post) =>
            post &&
            typeof post.title === "string" &&
            typeof post.url === "string" &&
            typeof post.excerpt === "string",
        )
      : [];
    return {
      posts,
      source:
        body.source === "reddit" || body.source === "hacker-news" ? body.source : "none",
      translated: body.translated === true,
      cached: body.cached === true,
      fetched_at: typeof body.fetched_at === "number" ? body.fetched_at : 0,
    };
  },
  editionsCount: async (title: string, author: string | null) => {
    try {
      const response = await fetch(
        `${workerEndpoint()}/v1/editions?title=${encodeURIComponent(title)}&author=${encodeURIComponent(author ?? "")}`,
        { headers: { accept: "application/json" } },
      );
      if (!response.ok) {
        return { languages: 1, editions: 0 };
      }
      const body = (await response.json()) as { languages?: unknown; editions?: unknown };
      return {
        languages: typeof body.languages === "number" && body.languages > 0 ? Math.floor(body.languages) : 1,
        editions: typeof body.editions === "number" && body.editions > 0 ? Math.floor(body.editions) : 0,
      };
    } catch {
      return { languages: 1, editions: 0 };
    }
  },
  chooseCopy: async (_path: string, _language?: string | null) => [] as LibraryEntry[],
  setBookLanguage: async (_path: string, _language: string | null) => [] as LibraryEntry[],
  openExternal: (url: string) =>
    call<void>("open_external", { url }, () => undefined),
  // The account. In a browser preview there is no account, so the pages show
  // the sign in screen and never a local shelf.
  account: () => call<AccountView>("account", undefined, signedOut),
  accountSignIn: (email: string, password: string) =>
    call<AccountView>("account_sign_in", { email, password }, () => {
      throw new Error("The sign-in page needs the window.");
    }),
  accountRegister: (email: string, password: string) =>
    call<string>("account_register", { email, password }, () => {
      throw new Error("Making an account needs the window.");
    }),
  accountSignOut: () =>
    call<AccountView>("account_sign_out", undefined, () => signedOut()),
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
