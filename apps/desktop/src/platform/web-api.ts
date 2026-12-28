// The web shell behind `api`: IndexedDB, the file picker, the bundled store
// and the browser voice. The pages call the same methods as in the window.

import { authDelete, authLogin, authLogout, authMe, authRegister } from "../account/browser";
import type { AccountView } from "../account/types";
import type * as Desktop from "../desktop-api";
import { safeExternalUrl } from "../external-link";
import {
  serverStoreBook,
  serverStoreBooks,
  storeContent,
  storeFileBytes,
} from "../publisher-api";
import { defaultSettings } from "../settings-defaults";
import { FOLDER_UNSUPPORTED_MESSAGE, unsupportedFolderState } from "../folder-watch";
import type {
  Appearance,
  BookAbout,
  BookDetails,
  BookRating,
  Catalog,
  CatalogBook,
  Collection,
  Document,
  FetchedPage,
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
} from "../types";
import type { OpenedBook } from "../desktop-api";
import { parseEpub, parsePdf } from "./web-parse";
import {
  chooseFile,
  fetchBytes,
  fetchWebPage,
  finalWebUrl,
  normalizeUrl,
} from "./web-fetch";
import {
  appearanceOf,
  chapterWords,
  extension,
  isPdfFile,
  localPath,
  now,
  platformName,
  stemOf,
  storePath,
  textClean,
  titleOf,
} from "./web-helpers";
import {
  addReaderToCollection,
  removeReaderHighlight,
  removeReaderNote,
  saveReaderHighlight,
  saveReaderNote,
  saveReaderPosition,
  updateReaderHighlight,
} from "./web-reader";
import {
  notificationListOf,
  notificationResultOf,
  webNotificationsRequest,
  webStatsRequest,
} from "./web-services";
import {
  chooseCopy,
  chosenCopyFor,
  copiesOf,
  entries,
  fileName,
  forgetShelf,
  languageOfDocument,
  putBook,
  savePageToShelf,
  setBookLanguage,
  setPosition,
  shelf,
  updateShelf,
  workIdOf,
} from "./web-shelf";
import { editionsFor, storeCopiesOf } from "./web-store-util";
import { discoverBook, discoverHome, discoverSearch, discoverStoreBooks } from "./web-discover";

type Api = typeof Desktop.desktopApi;

function accountView(me: {
  signed_in: boolean;
  email: string | null;
  user_id: string | null;
  is_admin?: boolean;
  role?: string;
}): AccountView {
  return {
    signed_in: me.signed_in,
    email: me.email,
    user_id: me.user_id,
    is_admin: me.signed_in === true && me.is_admin === true,
    role: me.signed_in === true ? me.role ?? (me.is_admin === true ? "admin" : "reader") : "reader",
    storage: { mode: "database", place: "Your Lumcroft account", reason: null },
    sentence: me.signed_in
      ? "Store books and saved pages open on every device. Your own EPUB or PDF stays on the device where you opened it. Lumcroft needs a connection to open your shelf and save notes."
      : "Sign in to use Lumcroft. Your shelf and your reading are kept in your account.",
    can_delete_user: true,
  };
}

const STORE_INDEX = "store-index.json";
/// PDF bytes of this visit, kept for the original-page view. A PDF is parsed
/// once, and the original view reads the same bytes without asking for them
/// again.
const pdfBytes = new Map<string, Uint8Array>();
/// Files the picker selected but the reader has not parsed yet. Parsing starts
/// in `openBook`, so the loading screen is already on the page.
const pendingFiles = new Map<string, File>();

let catalog: CatalogBook[] | null = null;
let catalogLoading: Promise<CatalogBook[]> | null = null;
let progress: ((id: string, received: number, total: number | null) => void) | null = null;

async function loadCatalog(): Promise<CatalogBook[]> {
  if (catalog) {
    return catalog;
  }
  catalogLoading ??= (async () => {
    const response = await fetch(STORE_INDEX, { cache: "no-cache" });
    if (!response.ok) {
      throw new Error("The store list could not be loaded. Check your connection.");
    }
    const list = (await response.json()) as CatalogBook[];
    if (!Array.isArray(list)) {
      throw new Error("The store list is not in the right shape.");
    }
    catalog = list;
    return list;
  })();
  try {
    return await catalogLoading;
  } finally {
    catalogLoading = null;
  }
}


function opened(
  path: string,
  document: Document,
  position: ReadingPosition,
  language?: string | null,
): OpenedBook {
  return language === undefined ? { path, document, position } : { path, document, position, language };
}




async function openWebBook(raw: string, keepPlace: boolean): Promise<OpenedBook> {
  const requested = normalizeUrl(raw);
  const page = await fetchWebPage(requested);
  if (!page.readerFound || page.document.chapters.length === 0) {
    throw new Error("The fetch service did not find readable text on that page.");
  }
  const document = page.document;
  const url = finalWebUrl(requested, document);
  let position: ReadingPosition = { chapter: 0, page: 0, percent: 0 };
  await updateShelf((state) => {
    const known = state.books[url]?.entry ?? state.books[requested]?.entry;
    putBook(state, url, document, { open: true });
    if (keepPlace && known) {
      position = known.position;
      setPosition(state, url, known.position);
    }
  });
  return opened(url, document, position);
}

async function saveWebPage(raw: string, document: Document): Promise<SavedWebPage> {
  const url = finalWebUrl(normalizeUrl(raw), document);
  if (!document.chapters.some((chapter) => chapter.blocks.length > 0)) {
    throw new Error("The page has no text to save.");
  }
  const copy: Document = {
    schema_version: document.schema_version,
    metadata: { ...document.metadata, source: { kind: "url", url } },
    chapters: document.chapters,
  };
  let answer: SavedWebPage | null = null;
  await updateShelf((state) => {
    answer = savePageToShelf(state, url, copy);
  });
  if (!answer) {
    throw new Error("The page was not saved.");
  }
  return answer;
}

export const webApi: Api = {
  openBook: async (path: string): Promise<OpenedBook> => {
    if (path.startsWith("http://") || path.startsWith("https://")) {
      const saved = (await shelf()).books[path];
      if (!saved) {
        return openWebBook(path, false);
      }
    }
    const pending = pendingFiles.get(path);
    if (pending) {
      pendingFiles.delete(path);
      const bytes = new Uint8Array(await pending.arrayBuffer());
      const pdf = isPdfFile(pending.name);
      const document = pdf ? await parsePdf(bytes, stemOf(pending.name)) : await parseEpub(bytes);
      if (pdf) pdfBytes.set(path, bytes.slice());
      await updateShelf((state) => {
        putBook(state, path, document, { open: true });
      });
      return opened(path, document, { chapter: 0, page: 0, percent: 0 });
    }
    let state = await shelf();
    let target = path;
    const chosen = state.books[path] ? chosenCopyFor(state, path) : null;
    if (chosen && chosen !== path && state.books[chosen]) {
      target = chosen;
    }
    let book = state.books[target];
    if (!book) {
      throw new Error("This book is not in this browser's shelf. Add it from the Store or open a file.");
    }
    // A book with no saved text cannot open in this browser. Say what is true
    // on the web: its text is not with the account yet, and adding it again
    // brings the text back.
    if (book.document.chapters.length === 0) {
      throw new Error(
        `${book.entry.title} is on your shelf, but its text is not saved with your account yet. Add it again from the Store, or open it on the device that has the file.`,
      );
    }
    await updateShelf((next) => {
      setPosition(next, target, next.books[target]?.entry.position ?? book.entry.position);
    });
    state = await shelf();
    book = state.books[target] ?? book;
    return opened(target, book.document, book.entry.position, book.entry.language ?? null);
  },

  readPdf: async (path: string): Promise<ArrayBuffer> => {
    let bytes = pdfBytes.get(path);
    if (!bytes && path.startsWith("store:pub-")) {
      const rawId = path.slice("store:pub-".length).replace(/\.pdf$/i, "");
      bytes = await storeFileBytes(rawId);
      pdfBytes.set(path, bytes.slice());
    }
    if (!bytes && path.startsWith("store:")) {
      const books = await loadCatalog();
      const book = books.find((candidate) => storePath(candidate) === path);
      if (book) {
        bytes = await fetchBytes(book.download_url, book.id);
        pdfBytes.set(path, bytes.slice());
      }
    }
    if (!bytes) {
      throw new Error("Open the PDF file again to show its original pages.");
    }
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  },

  openWeb: (url: string): Promise<OpenedBook> => openWebBook(url, false),

  refreshWeb: (url: string): Promise<OpenedBook> => openWebBook(url, true),

  fetchPage: (url: string): Promise<FetchedPage> => fetchWebPage(url),

  saveWebPage: (url: string, document: Document): Promise<SavedWebPage> =>
    saveWebPage(url, document),

  readClipboard: async (): Promise<string> => {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return "";
    }
  },

  platform: async (): Promise<string> => platformName(),

  phoneFiles: async (): Promise<PhoneFile[]> => [],

  recentBooks: async (): Promise<LibraryEntry[]> => entries(await shelf()),

  removeBook: async (path: string): Promise<LibraryEntry[]> => {
    pdfBytes.delete(path);
    pendingFiles.delete(path);
    const state = await updateShelf((next) => {
      delete next.books[path];
      delete next.marks[path];
      delete next.ratings[path];
      next.highlights = (next.highlights ?? []).filter((item) => item.book !== path);
      next.notes = (next.notes ?? []).filter((item) => item.book !== path);
      for (const name of Object.keys(next.members)) {
        next.members[name] = (next.members[name] ?? []).filter((item) => item !== path);
      }
    });
    return entries(state);
  },

  bookDetails: async (path: string): Promise<BookDetails> => {
    const state = await shelf();
    const book = state.books[path];
    if (!book) {
      throw new Error("This book is not on the shelf.");
    }
    const { document, entry } = book;
    const words = chapterWords(document);
    let copies: number | undefined;
    let languages: number | undefined;
    if (path.startsWith("store:pub-")) {
      copies = 1;
      languages = 1;
    } else if (path.startsWith("store:")) {
      try {
        const books = await loadCatalog();
        const author = entry.author ?? document.metadata.author ?? null;
        copies = storeCopiesOf(books, { title: entry.title, authors: author ? [author] : [] });
        languages = (await editionsFor(entry.title, author)).languages;
      } catch {
        // The details screen still opens when the store index or Open Library
        // cannot be reached; the line shows the count it did find.
      }
    }
    return {
      path,
      title: entry.title,
      author: entry.author,
      cover: entry.cover,
      // The book keeps its own language. A translation target is a reading
      // choice, not the language of the file on the shelf.
      language: languageOfDocument(document),
      description: null,
      format: extension(path),
      chapters: document.chapters.map((_, index) => titleOf(document, index)),
      words: words.reduce((total, count) => total + count, 0),
      chapter_words: words,
      chapter: document.chapters[entry.position.chapter]
        ? titleOf(document, entry.position.chapter)
        : null,
      position: entry.position,
      added_at: entry.added_at,
      last_read: entry.last_opened > 0 ? entry.last_opened : null,
      stars: entry.rating ?? 0,
      note: state.ratings[path]?.note ?? "",
      source_name: path.startsWith("store:")
        ? "The store"
        : path.startsWith("local:")
          ? "Local file"
          : path.startsWith("http")
            ? "Web page"
            : "Browser shelf",
      source_url: path.startsWith("http") ? path : null,
      licence: null,
      licence_url: null,
      copies,
      languages,
      chosen_copy: chosenCopyFor(state, path) ?? path,
      copies_list: copiesOf(state, path).map((item) => ({
        path: item.path,
        title: item.title,
        format: extension(item.path),
        language: languageOfDocument(state.books[item.path]?.document) ?? item.language ?? null,
        chosen: (chosenCopyFor(state, path) ?? path) === item.path,
      })),
    };
  },

  bookRating: async (path: string): Promise<BookRating | null> => {
    return (await shelf()).ratings[path] ?? null;
  },

  setBookRating: async (path: string, stars: number, note: string): Promise<BookRating | null> => {
    let answer: BookRating | null = null;
    await updateShelf((state) => {
      const book = state.books[path];
      if (!book) {
        return;
      }
      const clean = note.trim();
      if (stars <= 0 && !clean) {
        delete state.ratings[path];
        book.entry = { ...book.entry, rating: null };
        answer = null;
        return;
      }
      answer = { stars, note: clean };
      state.ratings[path] = answer;
      book.entry = { ...book.entry, rating: stars > 0 ? stars : null };
    });
    return answer;
  },

  clearLibrary: async (): Promise<LibraryEntry[]> => {
    await updateShelf((state) => {
      state.books = {};
      state.marks = {};
      state.highlights = [];
      state.notes = [];
      state.ratings = {};
      state.members = {};
    });
    return [];
  },

  loadSettings: async (): Promise<Settings> => {
    const state = await shelf();
    return { ...defaultSettings(), ...state.settings };
  },

  saveSettings: async (settings: Settings): Promise<Settings> => {
    await updateShelf((state) => {
      state.settings = settings;
    });
    return settings;
  },

  systemVoices: async (): Promise<SystemVoice[]> => [],

  speakText: async (): Promise<void> => {
    throw new Error("The browser uses its own voices.");
  },

  stopSpeech: async (): Promise<void> => undefined,

  savePosition: async (path: string, position: ReadingPosition): Promise<LibraryEntry[]> => {
    return saveReaderPosition(path, position);
  },

  readingSessions: async (): Promise<ReadingSession[]> => {
    return [...(await shelf()).sessions].sort((first, second) => second.start - first.start);
  },

  notificationsList: async (): Promise<NotificationList> => {
    return notificationListOf(await webNotificationsRequest("/v1/notifications"));
  },

  notificationRead: async (id: string): Promise<NotificationReadResult> => {
    return notificationResultOf(
      await webNotificationsRequest(`/v1/notifications/${encodeURIComponent(id)}/read`, {
        method: "POST",
        body: "{}",
      }),
    );
  },

  notificationsReadAll: async (): Promise<NotificationReadResult> => {
    return notificationResultOf(
      await webNotificationsRequest("/v1/notifications/read-all", { method: "POST", body: "{}" }),
    );
  },

  readingStats: async (): Promise<ReadingStatsDay[]> => {
    const body = await webStatsRequest("/v1/stats");
    const days = Array.isArray(body.days) ? body.days : [];
    return days.map((row) => {
      const held = row as Record<string, unknown>;
      return {
        date: typeof held.date === "string" ? held.date : "",
        seconds: typeof held.seconds === "number" ? held.seconds : 0,
        pages: typeof held.pages === "number" ? held.pages : 0,
        books_finished: typeof held.books_finished === "number" ? held.books_finished : 0,
      };
    });
  },

  saveReadingStats: async (
    date: string,
    seconds: number,
    pages: number,
    booksFinished: number,
  ): Promise<ReadingStatsDay> => {
    const body = await webStatsRequest("/v1/stats", {
      method: "POST",
      body: JSON.stringify({ date, seconds, pages, books_finished: booksFinished }),
    });
    const held = (body.day ?? {}) as Record<string, unknown>;
    return {
      date: typeof held.date === "string" ? held.date : date,
      seconds: typeof held.seconds === "number" ? held.seconds : seconds,
      pages: typeof held.pages === "number" ? held.pages : pages,
      books_finished:
        typeof held.books_finished === "number" ? held.books_finished : booksFinished,
    };
  },

  saveReadingSession: async (
    path: string,
    start: number,
    end: number,
    pages: number,
    words: number,
  ): Promise<ReadingSession> => {
    const state = await shelf();
    const title = state.books[path]?.entry.title ?? fileName(path);
    const session: ReadingSession = {
      id: `web-${start}-${Math.round(pages)}-${Math.random().toString(36).slice(2, 8)}`,
      path,
      title,
      start,
      end,
      pages,
      words,
    };
    await updateShelf((next) => {
      next.sessions = [...next.sessions, session];
    });
    return session;
  },

  bookmarks: async (path: string): Promise<PageMark[]> => {
    return [...((await shelf()).marks[path] ?? [])];
  },

  addBookmark: async (
    path: string,
    section: number,
    page: number,
    label: string,
  ): Promise<PageMark> => {
    let answer: PageMark | null = null;
    await updateShelf((state) => {
      const marks = state.marks[path] ?? [];
      const known = marks.find((mark) => mark.section === section && mark.page === page);
      if (known) {
        answer = known;
        return;
      }
      const mark: PageMark = {
        id: `web-mark-${Date.now()}-${marks.length}`,
        section,
        page,
        label,
      };
      state.marks[path] = [...marks, mark];
      answer = mark;
    });
    if (!answer) {
      throw new Error("The bookmark was not saved.");
    }
    return answer;
  },

  removeBookmark: async (id: string): Promise<boolean> => {
    let removed = false;
    await updateShelf((state) => {
      for (const path of Object.keys(state.marks)) {
        const marks = state.marks[path] ?? [];
        const next = marks.filter((mark) => mark.id !== id);
        if (next.length !== marks.length) {
          state.marks[path] = next;
          removed = true;
        }
      }
    });
    return removed;
  },

  highlights: async (path: string): Promise<Highlight[]> => {
    const state = await shelf();
    return [...(state.highlights ?? [])]
      .filter((item) => item.book === path)
      .sort((first, second) => first.chapter - second.chapter || first.start - second.start);
  },

  saveHighlight: async (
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
  ): Promise<Highlight> => {
    if (!textClean(highlight.text)) {
      throw new Error("The highlight is empty.");
    }
    return saveReaderHighlight(path, { ...highlight, text: textClean(highlight.text) });
  },

  updateHighlight: async (path: string, id: string, colour: string): Promise<Highlight> => {
    return updateReaderHighlight(path, id, colour || "yellow");
  },

  removeHighlight: async (path: string, id: string): Promise<boolean> => {
    return removeReaderHighlight(path, id);
  },

  notes: async (path: string): Promise<Note[]> => {
    const state = await shelf();
    return [...(state.notes ?? [])]
      .filter((item) => item.book === path)
      .sort((first, second) => first.created_at - second.created_at);
  },

  saveNote: async (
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
  ): Promise<Note> => {
    if (!textClean(note.text)) {
      throw new Error("The note is empty.");
    }
    return saveReaderNote(path, { ...note, text: textClean(note.text) });
  },

  removeNote: async (path: string, id: string): Promise<boolean> => {
    return removeReaderNote(path, id);
  },

  writeClipboard: async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  },

  collections: async (): Promise<Collection[]> => {
    return [...(await shelf()).collections].sort((first, second) => first.order - second.order);
  },

  addToCollection: async (path: string, collection: string): Promise<void> => {
    return addReaderToCollection(path, collection);
  },

  folders: async (): Promise<FolderState> => unsupportedFolderState(),

  browseFolder: async (): Promise<FolderBrowse> => {
    throw new Error(FOLDER_UNSUPPORTED_MESSAGE);
  },

  addFolder: async (): Promise<FolderScanResult> => {
    throw new Error(FOLDER_UNSUPPORTED_MESSAGE);
  },

  removeFolder: async (): Promise<FolderScanResult> => {
    throw new Error(FOLDER_UNSUPPORTED_MESSAGE);
  },

  refreshFolders: async (): Promise<FolderScanResult> => ({
    added: 0,
    updated: 0,
    missing: 0,
    skipped: [],
    watched: [],
    books: entries(await shelf()),
  }),

  appearance: async (): Promise<Appearance> => appearanceOf(await shelf()),

  setAppearance: async (theme: string, name: string): Promise<Appearance> => {
    const state = await updateShelf((next) => {
      next.theme = theme;
      next.name = name;
    });
    return appearanceOf(state);
  },

  discoverHome,
  discoverSearch,
  discoverBook,

  storeSearch: async (
    query: string,
    subject: string | null,
    sort = "relevance",
    tag: string | null = null,
  ): Promise<Catalog> => {
    const bundled = await loadCatalog();
    // Writer books come from server discovery: real search across title,
    // author, pen name, tags and categories, fair sorting and free samples.
    let published: CatalogBook[] = [];
    try {
      published = await discoverStoreBooks(query, subject, sort, tag);
    } catch {
      published = await serverStoreBooks();
    }
    const books = [...published, ...bundled];
    const needle = query.trim().toLowerCase();
    const found = books.filter((book) => {
      if (book.source === "publisher") {
        // Server discovery already matched and filtered writer books.
        return true;
      }
      if (subject && book.subject !== subject) {
        return false;
      }
      if (!needle) {
        return true;
      }
      return (
        book.title.toLowerCase().includes(needle) ||
        book.authors.some((author) => author.toLowerCase().includes(needle)) ||
        (book.subject ?? "").toLowerCase().includes(needle)
      );
    });
    return {
      books: found.map((book) => ({
        ...book,
        copies: storeCopiesOf(books, book),
      })),
      offline: false,
      cached: false,
      fetched_at: now(),
      notice: null,
    };
  },

  onStoreProgress: async (
    handler: (id: string, received: number, total: number | null) => void,
  ): Promise<() => void> => {
    progress = handler;
    return () => {
      if (progress === handler) {
        progress = null;
      }
    };
  },

  storeAdd: async (book: CatalogBook): Promise<LibraryEntry> => {
    const path = storePath(book);
    if (book.source === "publisher") {
      const rawId = book.publisher_book_id ?? String(book.id).replace(/^pub-/, "");
      const content = await storeContent(rawId);
      if (!content.full || !content.document) {
        throw new Error("Buy this book before adding it to your shelf.");
      }
      const document = content.document;
      if (!document.metadata.title?.trim()) document.metadata.title = book.title;
      if (!document.metadata.author && book.authors?.[0]) document.metadata.author = book.authors[0];
      const publisherInfo = await serverStoreBook(rawId).catch(() => null);
      if (publisherInfo) {
        document.metadata.language = document.metadata.language || publisherInfo.language;
        if (publisherInfo.cover_url) {
          document.metadata.cover = {
            src: publisherInfo.cover_url,
            alt: publisherInfo.title,
            media_type: "image/jpeg",
          };
        }
      }
      let entry: LibraryEntry | null = null;
      await updateShelf((state) => {
        entry = putBook(state, path, document);
      });
      if (!entry) {
        throw new Error("The book was not added.");
      }
      return entry;
    }
    const bytes = await fetchBytes(book.download_url, book.id, (received, total) => {
      progress?.(book.id, received, total);
    });
    const pdf = isPdfFile(book.download_url) || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
    const document = pdf ? await parsePdf(bytes, book.title) : await parseEpub(bytes);
    // The store card knows the title and author even when the file carries no
    // metadata, as some Internet Archive scans do.
    if (!document.metadata.title?.trim()) {
      document.metadata.title = book.title;
    }
    if (!document.metadata.author && book.authors?.[0]) {
      document.metadata.author = book.authors[0];
    }
    if (pdf) pdfBytes.set(path, bytes.slice());
    let entry: LibraryEntry | null = null;
    await updateShelf((state) => {
      entry = putBook(state, path, document);
    });
    if (!entry) {
      throw new Error("The book was not added.");
    }
    return entry;
  },

  storeBook: async (book: CatalogBook): Promise<StoreBookDetails> => {
    if (book.source === "publisher") {
      const rawId = book.publisher_book_id ?? String(book.id).replace(/^pub-/, "");
      const info = await serverStoreBook(rawId);
      // A signed-out visitor can open a public book page. The shelf needs an
      // account, so a 401 here means an empty shelf, not a failed book page.
      const state = await shelf().catch(() => null);
      const path = storePath(book);
      const entry = state ? (state.books[path]?.entry ?? null) : null;
      const updated: CatalogBook = {
        ...book,
        title: info.title,
        authors: [info.author],
        language: info.language,
        description: info.description,
        categories: info.categories ?? [],
        tags: info.tags ?? [],
        price_pence: info.price_pence,
        is_free: info.is_free,
        feedback_consent_reddit: info.feedback_consent_reddit,
        publisher_name: info.publisher_name,
        publisher_id: info.publisher_id,
        publisher_book_id: info.id,
        format: info.format,
        word_count: info.word_count,
        cover_url: info.cover_url,
        average_rating: info.average_rating,
        rating_count: info.rating_count,
        share_code: info.share_code ?? book.share_code ?? null,
      };
      const copyOf = (shelfEntry: LibraryEntry) => ({
        path: shelfEntry.path,
        title: shelfEntry.title,
        format: extension(shelfEntry.path),
        language: languageOfDocument(state?.books[shelfEntry.path]?.document) ?? shelfEntry.language ?? null,
        chosen: true,
      });
      return {
        book: updated,
        copies: 1,
        languages: 1,
        in_library: entry !== null,
        entry,
        chosen_copy: entry ? copyOf(entry) : null,
        copies_list: entry ? [copyOf(entry)] : [],
        publisher: info,
      };
    }
    const books = await loadCatalog().catch(() => [book]);
    const author = book.authors[0] ?? null;
    const copies = storeCopiesOf(books, book);
    const languages = (await editionsFor(book.title, author)).languages;
    const state = await shelf().catch(() => null);
    if (!state) {
      return {
        book,
        copies,
        languages,
        in_library: false,
        entry: null,
        chosen_copy: null,
        copies_list: [],
      };
    }
    const work = workIdOf(book.title, author);
    const shelfCopies = entries(state).filter(
      (entry) => (entry.work_id || workIdOf(entry.title, entry.author)) === work,
    );
    const chosenPath = shelfCopies.length > 0 ? chosenCopyFor(state, shelfCopies[0]!.path) : null;
    const chosenEntry = shelfCopies.find((entry) => entry.path === chosenPath) ?? shelfCopies[0] ?? null;
    const copyOf = (entry: LibraryEntry) => ({
      path: entry.path,
      title: entry.title,
      format: extension(entry.path),
      language: languageOfDocument(state.books[entry.path]?.document) ?? entry.language ?? null,
      chosen: entry.path === chosenEntry?.path,
    });
    return {
      book,
      copies,
      languages,
      in_library: shelfCopies.length > 0,
      entry: chosenEntry,
      chosen_copy: chosenEntry ? copyOf(chosenEntry) : null,
      copies_list: shelfCopies.map(copyOf),
    };
  },

  bookAbout: async (title: string, author: string | null): Promise<BookAbout> => {
    const response = await fetch(
      `/api/v1/about?title=${encodeURIComponent(title)}&author=${encodeURIComponent(author ?? "")}`,
      { credentials: "include", headers: { accept: "application/json" } },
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
      `/api/v1/reader-talk?title=${encodeURIComponent(title)}&author=${encodeURIComponent(author ?? "")}&lang=${encodeURIComponent(lang)}`,
      { credentials: "include", headers: { accept: "application/json" } },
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

  editionsCount: async (
    title: string,
    author: string | null,
  ): Promise<{ languages: number; editions: number }> => editionsFor(title, author),

  chooseCopy: async (path: string, language?: string | null): Promise<LibraryEntry[]> => {
    const state = await updateShelf((next) => {
      chooseCopy(next, path, language);
    });
    return entries(state);
  },

  setBookLanguage: async (path: string, language: string | null): Promise<LibraryEntry[]> => {
    const state = await updateShelf((next) => {
      setBookLanguage(next, path, language);
    });
    return entries(state);
  },

  openExternal: async (url: string): Promise<void> => {
    const safe = safeExternalUrl(url);
    if (!safe) {
      throw new Error("only http and https links open in the browser");
    }
    window.open(safe, "_blank", "noopener,noreferrer");
  },

  pickFile: async (): Promise<string | null> => {
    const file = await chooseFile();
    if (!file) {
      return null;
    }
    if (!file.name.toLowerCase().endsWith(".epub") && !file.name.toLowerCase().endsWith(".pdf")) {
      throw new Error("The web version opens EPUB and PDF files. Pick a file that ends in .epub or .pdf.");
    }
    const path = localPath(file);
    pendingFiles.set(path, file);
    return path;
  },

  // The account of the browser build. The session is an HttpOnly cookie of the
  // shelf Worker; the shelf itself lives in Neon under the account.
  account: async (): Promise<AccountView> => accountView(await authMe()),
  accountSignIn: async (email: string, password: string): Promise<AccountView> => {
    await authLogin(email, password);
    return accountView(await authMe());
  },
  accountRegister: async (
    email: string,
    password: string,
    role: "reader" | "publisher" = "reader",
  ): Promise<string> => {
    return authRegister(email, password, role);
  },
  accountSignOut: async (): Promise<AccountView> => {
    await authLogout();
    forgetShelf();
    return accountView({ signed_in: false, email: null, user_id: null });
  },
  accountDelete: async () => {
    const message = await authDelete();
    forgetShelf();
    return { shelf_erased: true, removed: 0, user_deleted: true, message };
  },
  accountImportCheck: async () => ({
    found: false,
    before: 0,
    after: 0,
    imported: 0,
    message: "The browser has no old shelf file. Nothing to bring in.",
  }),
  accountImport: async () => ({
    found: false,
    before: 0,
    after: 0,
    imported: 0,
    message: "The browser has no old shelf file. Nothing to bring in.",
  }),
  accountImportDismiss: async (): Promise<Record<string, never>> => ({}),
};
