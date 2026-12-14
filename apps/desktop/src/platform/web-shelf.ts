// The shelf of the web app: books, settings, marks and stats in IndexedDB.
//
// The desktop app keeps the same data in a JSON file or in Neon. The pages
// only see `api`, so they do not know which store answered.

import { defaultSettings } from "../settings-defaults";
import type {
  BookRating,
  Collection,
  Cover,
  Document,
  LibraryEntry,
  PageMark,
  ReadingPosition,
  ReadingSession,
  Settings,
} from "../types";

export interface WebBook {
  entry: LibraryEntry;
  document: Document;
}

export interface WebShelf {
  version: 1;
  books: Record<string, WebBook>;
  marks: Record<string, PageMark[]>;
  ratings: Record<string, BookRating>;
  sessions: ReadingSession[];
  settings: Settings;
  theme: string;
  name: string;
  collections: Collection[];
  members: Record<string, string[]>;
}

const DB_NAME = "pagefold";
const DB_VERSION = 1;
const STORE = "shelf";
const KEY = "state";

let cache: WebShelf | null = null;
let opening: Promise<IDBDatabase> | null = null;
let writing: Promise<unknown> = Promise.resolve();
let memoryOnly = false;

export function webShelfIsMemoryOnly(): boolean {
  return memoryOnly;
}

function emptyShelf(): WebShelf {
  return {
    version: 1,
    books: {},
    marks: {},
    ratings: {},
    sessions: [],
    settings: defaultSettings(),
    theme: "paper",
    name: "",
    collections: [
      { id: "c-evening", name: "Evening", order: 0 },
      { id: "c-travel", name: "Travel", order: 1 },
    ],
    members: {},
  };
}

function openDatabase(): Promise<IDBDatabase> {
  if (opening) {
    return opening;
  }
  opening = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("This browser has no IndexedDB."));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE)) {
        database.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("The shelf did not open."));
    request.onblocked = () => reject(new Error("The shelf is open in another tab."));
  });
  return opening;
}

function readState(): Promise<WebShelf> {
  return openDatabase().then(
    (database) =>
      new Promise<WebShelf>((resolve, reject) => {
        const transaction = database.transaction(STORE, "readonly");
        const request = transaction.objectStore(STORE).get(KEY);
        request.onsuccess = () => {
          const value = request.result as WebShelf | undefined;
          resolve(value && value.version === 1 ? value : emptyShelf());
        };
        request.onerror = () => reject(request.error ?? new Error("The shelf was not read."));
      }),
  );
}

function writeState(state: WebShelf): Promise<void> {
  return openDatabase().then(
    (database) =>
      new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(STORE, "readwrite");
        transaction.objectStore(STORE).put(state, KEY);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () =>
          reject(transaction.error ?? new Error("The shelf was not saved."));
      }),
  );
}

/** The shelf as it is now. The first call reads IndexedDB. */
export async function shelf(): Promise<WebShelf> {
  if (cache) {
    return cache;
  }
  try {
    cache = await readState();
  } catch {
    memoryOnly = true;
    cache = emptyShelf();
  }
  return cache;
}

/** Change the shelf, and write the new copy before the answer is returned. */
export function updateShelf(change: (state: WebShelf) => void): Promise<WebShelf> {
  const job = writing.then(async () => {
    const state = await shelf();
    change(state);
    if (!memoryOnly) {
      try {
        await writeState(state);
      } catch {
        memoryOnly = true;
      }
    }
    return state;
  });
  writing = job.catch(() => undefined);
  return job;
}

export function coverOf(document: Document): Cover | null {
  const cover = document.metadata.cover;
  if (!cover?.data_base64) {
    return null;
  }
  return {
    media_type: cover.media_type ?? "image/jpeg",
    data_base64: cover.data_base64,
  };
}

export function fileName(path: string): string {
  const part = path.split(/[\\/]/).pop();
  return part && part.length > 0 ? part : path;
}

export function newEntry(path: string, document: Document, now = Math.floor(Date.now() / 1000)): LibraryEntry {
  return {
    path,
    title: document.metadata.title ?? fileName(path),
    author: document.metadata.author,
    cover: coverOf(document),
    position: { chapter: 0, page: 0, percent: 0 },
    added_at: now,
    last_opened: now,
    rating: null,
  };
}

export function putBook(
  state: WebShelf,
  path: string,
  document: Document,
  options: { open?: boolean } = {},
): LibraryEntry {
  const known = state.books[path]?.entry;
  const entry: LibraryEntry = known
    ? {
        ...known,
        title: document.metadata.title ?? known.title,
        author: document.metadata.author ?? known.author,
        cover: coverOf(document) ?? known.cover,
        last_opened: options.open ? Math.floor(Date.now() / 1000) : known.last_opened,
      }
    : newEntry(path, document);
  state.books[path] = { entry, document };
  return entry;
}

export function setPosition(state: WebShelf, path: string, position: ReadingPosition): void {
  const book = state.books[path];
  if (!book) {
    return;
  }
  book.entry = {
    ...book.entry,
    position,
    last_opened: Math.floor(Date.now() / 1000),
  };
}

export function entries(state: WebShelf): LibraryEntry[] {
  return Object.values(state.books)
    .map((book) => book.entry)
    .sort((first, second) => second.last_opened - first.last_opened);
}
