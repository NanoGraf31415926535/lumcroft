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
import { fetchedPageOf, needsWorkerBookFetch, workerEndpoint } from "../fetch-service";
import { defaultSettings } from "../settings-defaults";
import { FOLDER_UNSUPPORTED_MESSAGE, unsupportedFolderState } from "../folder-watch";
import type {
  Appearance,
  AppNotification,
  Block,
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
  StyledText,
  SystemVoice,
} from "../types";
import type { OpenedBook } from "../desktop-api";
import { parseEpub, parsePdf } from "./web-parse";
import {
  chooseCopy,
  chosenCopyFor,
  copiesOf,
  entries,
  fileName,
  languageOfDocument,
  normalizeWorkText,
  putBook,
  savePageToShelf,
  setBookLanguage,
  setPosition,
  forgetShelf,
  shelf,
  updateShelf,
  workIdOf,
} from "./web-shelf";
import type { WebShelf } from "./web-shelf";

type Api = typeof Desktop.desktopApi;

const STORE_INDEX = "store-index.json";
const BOOK_LIMIT = 64 * 1024 * 1024;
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

function workerUrl(): string {
  return workerEndpoint();
}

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
    storage: { mode: "database", place: "Your Pagefold account", reason: null },
    sentence: me.signed_in
      ? "Store books and saved pages open on every device. Your own EPUB or PDF stays on the device where you opened it. Pagefold needs a connection to open your shelf and save notes."
      : "Sign in to use Pagefold. Your shelf and your reading are kept in your account.",
    can_delete_user: true,
  };
}

function now(): number {
  return Math.floor(Date.now() / 1000);
}

function textClean(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function extension(path: string): string {
  const clean = fileName(path.split("?")[0] ?? path);
  const dot = clean.lastIndexOf(".");
  return dot === -1 ? "book" : clean.slice(dot + 1).toLowerCase();
}

function platformName(): string {
  const agent = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(agent)) {
    return "ios";
  }
  if (/Android/i.test(agent)) {
    return "android";
  }
  return "web";
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("The web address is empty.");
  }
  const full = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(full);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Pagefold can fetch only http and https addresses.");
  }
  return parsed.href;
}

function storePath(book: CatalogBook): string {
  const ending =
    book.source === "publisher" && (book.format === "pdf" || book.format === "epub")
      ? book.format
      : /\.pdf(?:\?|$)/i.test(book.download_url)
        ? "pdf"
        : "epub";
  return `store:${book.id}.${ending}`;
}

function isPdfFile(name: string): boolean {
  return name.toLowerCase().split("?")[0]!.endsWith(".pdf");
}

function stemOf(name: string): string {
  const clean = fileName(name);
  const dot = clean.lastIndexOf(".");
  return dot > 0 ? clean.slice(0, dot) : clean;
}

function localPath(file: File): string {
  return `local:${file.name}`;
}

function plainWords(text: string): number {
  return text.split(/\s+/).filter((word) => word.length > 0).length;
}

function styledWords(text: StyledText): number {
  return plainWords(text.text);
}

function blockWords(block: Block): number {
  switch (block.type) {
    case "heading":
    case "paragraph":
    case "quote":
      return styledWords(block.content);
    case "list":
      return block.items.reduce((total, item) => total + styledWords(item), 0);
    case "code":
      return plainWords(block.text);
    case "table":
      return [...block.header, ...block.rows.flat()].reduce(
        (total, cell) => total + styledWords(cell),
        0,
      );
    case "footnote":
      return styledWords(block.content);
    case "image":
      return plainWords(block.alt ?? "");
    case "divider":
      return 0;
  }
}

function chapterWords(document: Document): number[] {
  return document.chapters.map((chapter) =>
    chapter.blocks.reduce((total, block) => total + blockWords(block), 0),
  );
}

function titleOf(document: Document, index: number): string {
  return document.chapters[index]?.title ?? `Chapter ${index + 1}`;
}

function appearanceOf(state: WebShelf): Appearance {
  return {
    theme: state.theme,
    name: state.name,
    shelf_path: "Your Pagefold account",
    storage: {
      mode: "database",
      place: "Your Pagefold account",
      reason: null,
    },
    storage_sentence: "Your account keeps your shelf and your reading, and syncs them between your devices.",
  };
}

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

async function readBookBytes(
  url: string,
  id: string | undefined,
  signal: AbortSignal,
): Promise<Uint8Array> {
  // Project Gutenberg and the Internet Archive do not send CORS headers, so
  // their book files come through the same fetch Worker as web pages.
  const throughWorker = needsWorkerBookFetch(url);
  const target = throughWorker
    ? `${workerUrl()}/v1/fetch?url=${encodeURIComponent(url)}`
    : url;
  const response = await fetch(target, {
    signal,
    redirect: "follow",
    headers: throughWorker
      ? { accept: "application/epub+zip,application/pdf,application/octet-stream,*/*;q=0.8" }
      : undefined,
  });
  if (!response.ok) {
    const words = (await response.text().catch(() => "")).trim();
    throw new Error(words || `The book source answered ${response.status}.`);
  }
  const stated = Number(response.headers.get("content-length") ?? "0");
  if (stated > BOOK_LIMIT) {
    throw new Error("This book is larger than 64 MB, so it was not opened.");
  }
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > BOOK_LIMIT) {
      throw new Error("This book is larger than 64 MB, so it was not opened.");
    }
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }
    received += value.byteLength;
    if (received > BOOK_LIMIT) {
      await reader.cancel();
      throw new Error("This book is larger than 64 MB, so it was not opened.");
    }
    chunks.push(value);
    if (id) {
      progress?.(id, received, stated > 0 ? stated : null);
    }
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function fetchBytes(url: string, id?: string): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 90_000);
  try {
    let address = url;
    for (let hop = 0; hop < 3; hop += 1) {
      const bytes = await readBookBytes(address, id, controller.signal);
      const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
      if (zip) {
        return bytes;
      }
      const head = new TextDecoder().decode(bytes.subarray(0, 4096));
      if (!/<html|<meta|<!doctype/i.test(head)) {
        return bytes;
      }
      const refresh = /<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'\s>]+)/i.exec(
        head,
      );
      if (!refresh?.[1]) {
        throw new Error(
          "The book source sent a web page instead of a book. Try another source, or open the file from your Mac.",
        );
      }
      address = new URL(refresh[1], address).href;
    }
    throw new Error("The book source sent too many pages before the book.");
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("The book source took too long to answer.");
    }
    if (error instanceof TypeError) {
      throw new Error("Your browser blocked the download from this book site.");
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

function chooseFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".epub,application/epub+zip,.pdf,application/pdf";
    input.style.position = "fixed";
    input.style.left = "-10000px";
    input.style.top = "0";
    input.setAttribute("aria-hidden", "true");
    const finish = (file: File | null) => {
      input.remove();
      resolve(file);
    };
    input.addEventListener("change", () => finish(input.files?.[0] ?? null), { once: true });
    input.addEventListener("cancel", () => finish(null), { once: true });
    document.body.append(input);
    input.click();
  });
}



function opened(
  path: string,
  document: Document,
  position: ReadingPosition,
  language?: string | null,
): OpenedBook {
  return language === undefined ? { path, document, position } : { path, document, position, language };
}

/// Copies of the same work in the store index: same normalized title and an
/// author in common.
function sameStoreWork(
  first: { title: string; authors?: string[] | null },
  second: { title: string; authors?: string[] | null },
): boolean {
  const titleA = normalizeWorkText(first.title);
  const titleB = normalizeWorkText(second.title);
  if (!titleA || titleA !== titleB) {
    return false;
  }
  const authorsA = (first.authors ?? []).map(normalizeWorkText).filter(Boolean);
  const authorsB = (second.authors ?? []).map(normalizeWorkText).filter(Boolean);
  if (authorsA.length === 0 || authorsB.length === 0) {
    return true;
  }
  return authorsA.some((author) =>
    authorsB.some(
      (other) =>
        author === other ||
        author.split(" ").some((part) => part.length > 2 && other.split(" ").includes(part)),
    ),
  );
}

function storeCopiesOf(books: CatalogBook[], book: { title: string; authors?: string[] | null }): number {
  return Math.max(1, books.filter((item) => sameStoreWork(item, book)).length);
}

const editionCache = new Map<string, { languages: number; editions: number }>();

async function editionsFor(title: string, author: string | null): Promise<{ languages: number; editions: number }> {
  const key = workIdOf(title, author);
  const held = editionCache.get(key);
  if (held) {
    return held;
  }
  try {
    const response = await fetch(
      `/api/v1/editions?title=${encodeURIComponent(title)}&author=${encodeURIComponent(author ?? "")}`,
      { credentials: "include", headers: { accept: "application/json" } },
    );
    if (!response.ok) {
      throw new Error(`The edition service answered ${response.status}.`);
    }
    const body = (await response.json()) as { languages?: unknown; editions?: unknown };
    const answer = {
      languages: typeof body.languages === "number" && body.languages > 0 ? Math.floor(body.languages) : 1,
      editions: typeof body.editions === "number" && body.editions > 0 ? Math.floor(body.editions) : 0,
    };
    editionCache.set(key, answer);
    return answer;
  } catch {
    return { languages: 1, editions: 0 };
  }
}

async function webStatsRequest(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const headers = new Headers(init.headers);
  if (init.body) {
    headers.set("content-type", "application/json");
  }
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { ...init, headers, credentials: "include" });
  } catch {
    throw new Error("The stats service cannot be reached. Check your connection and try again.");
  }
  if (response.status === 401) {
    throw new Error("Your sign in has ended. Sign in again.");
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(
      typeof body.error === "string" ? body.error : `The stats service answered ${response.status}.`,
    );
  }
  return body;
}

async function webNotificationsRequest(
  path: string,
  init: RequestInit = {},
): Promise<Record<string, unknown>> {
  const headers = new Headers(init.headers);
  if (init.body) {
    headers.set("content-type", "application/json");
  }
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { ...init, headers, credentials: "include" });
  } catch {
    throw new Error("Your notifications cannot be reached. Check your connection and try again.");
  }
  if (response.status === 401) {
    throw new Error("Your sign in has ended. Sign in again.");
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(
      typeof body.error === "string" ? body.error : `The notifications service answered ${response.status}.`,
    );
  }
  return body;
}

function notificationOf(value: unknown): AppNotification | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const held = value as Record<string, unknown>;
  const id = typeof held.id === "string" ? held.id : typeof held.id === "number" ? String(held.id) : "";
  if (!id) {
    return null;
  }
  return {
    id,
    kind: typeof held.kind === "string" ? held.kind : "update",
    tone: held.tone === "negative" ? "negative" : "positive",
    title: typeof held.title === "string" ? held.title : "Update",
    body: typeof held.body === "string" ? held.body : "",
    link: typeof held.link === "string" && held.link ? held.link : null,
    read: held.read === true,
    read_at: typeof held.read_at === "string" ? held.read_at : null,
    created_at: typeof held.created_at === "string" ? held.created_at : "",
  };
}

function notificationListOf(body: Record<string, unknown>): NotificationList {
  const rows = Array.isArray(body.notifications) ? body.notifications : [];
  const notifications = rows.map(notificationOf).filter((item): item is AppNotification => item !== null);
  const unread = typeof body.unread === "number" ? body.unread : notifications.filter((item) => !item.read).length;
  return { unread, notifications };
}

function notificationResultOf(body: Record<string, unknown>): NotificationReadResult {
  return {
    updated: typeof body.updated === "number" ? body.updated : 0,
    unread: typeof body.unread === "number" ? body.unread : 0,
  };
}

async function fetchFromWorker(url: string): Promise<Record<string, unknown>> {
  const worker = workerUrl();
  if (!worker) {
    throw new Error(
      "Page fetching is not set up in this build. Open a book from the Store or from a file. The deploy notes in docs/web-deploy.md show how to add the fetch service.",
    );
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await fetch(`${worker}/?url=${encodeURIComponent(url)}`, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      const words = (await response.text()).trim();
      throw new Error(words || `The fetch service answered ${response.status}.`);
    }
    return (await response.json()) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("The fetch service took too long to answer.");
    }
    if (error instanceof TypeError) {
      throw new Error(
        "The fetch service could not be reached. Check your connection. Store books and saved pages open on every device. Your own EPUB or PDF stays on the device where you opened it. Pagefold needs a connection to open your shelf and save notes.",
      );
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchWebPage(raw: string): Promise<FetchedPage> {
  const url = normalizeUrl(raw);
  return fetchedPageOf(await fetchFromWorker(url));
}

function finalWebUrl(fallback: string, document: Document): string {
  const source = document.metadata.source?.url;
  if (!source) {
    return fallback;
  }
  try {
    return normalizeUrl(source);
  } catch {
    return fallback;
  }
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
    const state = await updateShelf((next) => {
      setPosition(next, path, position);
    });
    return entries(state);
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
    let saved: Highlight | null = null;
    await updateShelf((state) => {
      if (!state.books[path]) {
        throw new Error("This book is not on the shelf.");
      }
      const list = state.highlights ?? [];
      const known = highlight.id
        ? list.find((item) => item.id === highlight.id && item.book === path)
        : undefined;
      const nextId =
        known?.id ?? `web-highlight-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      saved = {
        id: nextId,
        book: path,
        chapter: highlight.chapter,
        block: highlight.block,
        start: highlight.start,
        end: Math.max(highlight.start, highlight.end),
        text: textClean(highlight.text),
        colour: highlight.colour || "yellow",
        created_at: known?.created_at ?? now(),
      };
      state.highlights = [...list.filter((item) => item.id !== nextId), saved];
    });
    if (!saved) {
      throw new Error("The highlight was not saved.");
    }
    return saved;
  },

  updateHighlight: async (path: string, id: string, colour: string): Promise<Highlight> => {
    let saved: Highlight | null = null;
    await updateShelf((state) => {
      const list = state.highlights ?? [];
      const known = list.find((item) => item.id === id && item.book === path);
      if (!known) {
        throw new Error(`there is no highlight with the id ${id}`);
      }
      saved = { ...known, colour: colour || "yellow" };
      state.highlights = list.map((item) => (item.id === id ? saved! : item));
    });
    if (!saved) {
      throw new Error("The highlight was not changed.");
    }
    return saved;
  },

  removeHighlight: async (path: string, id: string): Promise<boolean> => {
    let removed = false;
    await updateShelf((state) => {
      const list = state.highlights ?? [];
      const next = list.filter((item) => !(item.id === id && item.book === path));
      state.highlights = next;
      removed = next.length !== list.length;
    });
    return removed;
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
    let saved: Note | null = null;
    await updateShelf((state) => {
      const list = state.notes ?? [];
      const known = note.id
        ? list.find((item) => item.id === note.id && item.book === path)
        : undefined;
      const nextId =
        known?.id ?? `web-note-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      saved = {
        id: nextId,
        book: path,
        chapter: note.chapter,
        block: note.block,
        start: note.start,
        end: Math.max(note.start, note.end),
        text: textClean(note.text),
        highlight: note.highlight,
        created_at: known?.created_at ?? now(),
      };
      state.notes = [...list.filter((item) => item.id !== nextId), saved];
    });
    if (!saved) {
      throw new Error("The note was not saved.");
    }
    return saved;
  },

  removeNote: async (path: string, id: string): Promise<boolean> => {
    let removed = false;
    await updateShelf((state) => {
      const list = state.notes ?? [];
      const next = list.filter((item) => !(item.id === id && item.book === path));
      state.notes = next;
      removed = next.length !== list.length;
    });
    return removed;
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
    const state = await shelf();
    const chosen = state.collections.find(
      (item) => item.id === collection || item.name === collection,
    );
    if (!chosen) {
      throw new Error("There is no such collection.");
    }
    await updateShelf((next) => {
      const members = next.members[chosen.id] ?? [];
      if (!members.includes(path)) {
        next.members[chosen.id] = [...members, path];
      }
      const book = next.books[path];
      if (book && !book.entry.collections.includes(chosen.id)) {
        book.entry.collections = [...book.entry.collections, chosen.id];
      }
    });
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

  storeSearch: async (query: string, subject: string | null): Promise<Catalog> => {
    const bundled = await loadCatalog();
    const published = await serverStoreBooks();
    const books = [...published, ...bundled];
    const needle = query.trim().toLowerCase();
    const found = books.filter((book) => {
      if (book.source === "publisher") {
        if (subject) {
          const categories = book.categories ?? [];
          const words = [book.title, book.publisher_name ?? ""];
          if (!categories.some((name) => name.toLowerCase() === subject.toLowerCase())) {
            return false;
          }
          if (needle && !words.some((word) => word.toLowerCase().includes(needle))) {
            return false;
          }
          return true;
        }
        if (!needle) return true;
        return (
          book.title.toLowerCase().includes(needle) ||
          book.authors.some((author) => author.toLowerCase().includes(needle)) ||
          (book.publisher_name ?? "").toLowerCase().includes(needle) ||
          (book.description ?? "").toLowerCase().includes(needle) ||
          (book.categories ?? []).some((name) => name.toLowerCase().includes(needle)) ||
          (book.tags ?? []).some((tag) => tag.toLowerCase().includes(needle))
        );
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
    const bytes = await fetchBytes(book.download_url, book.id);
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
