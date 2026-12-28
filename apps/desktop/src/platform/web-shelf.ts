// The shelf of the signed in account, in the browser.
//
// The web app keeps no shelf of its own: no IndexedDB, no file. Every read and
// every write goes to the Worker with the session cookie, and the Worker
// keeps the rows in Neon under the account's user id.
//
// The pages call the same functions as before, so they do not know where the
// shelf lives. A book that was opened from a file is on the shelf as metadata,
// and the page text of a web book is kept with the account; a file itself has
// to be opened again on the device that has it.


import { detectTextLanguage, languageTag } from "../language-detect.ts";
import type {
  Block,
  BookRating,
  ChosenCopy,
  Collection,
  Cover,
  Document,
  Highlight,
  LibraryEntry,
  Note,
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
  highlights: Highlight[];
  notes: Note[];
  ratings: Record<string, BookRating>;
  sessions: ReadingSession[];
  settings: Settings;
  theme: string;
  name: string;
  collections: Collection[];
  members: Record<string, string[]>;
  chosen?: Record<string, ChosenCopy>;
}

/// The shelf document that the Worker reads and writes.
interface ShelfBook {
  id: string;
  title: string;
  author: string | null;
  format: string;
  location: string;
  source: string;
  added_at: number;
  last_read: number | null;
  cover_path: string | null;
  collections: string[];
  from_store: unknown | null;
  language?: string | null;
  work_id?: string | null;
}

interface ShelfDocument {
  schema_version: number;
  books: ShelfBook[];
  collections: { id: string; name: string; order: number }[];
  positions: {
    book: string;
    chapter: number;
    block: number;
    percent: number;
    updated_at: number;
  }[];
  highlights: {
    id: string;
    book: string;
    chapter: number;
    block: number;
    start?: number;
    end?: number;
    text: string;
    colour: string;
    created_at: number;
  }[];
  notes: {
    id: string;
    book: string;
    chapter: number;
    block: number;
    start?: number;
    end?: number;
    text: string;
    highlight: string | null;
    created_at: number;
  }[];
  bookmarks: { id: string; book: string; chapter: number; block: number; label: string }[];
  ratings: { book: string; stars: number; note: string; updated_at: number }[];
  /// The Worker keeps these columns; the whole reading page rides along as
  /// one JSON string in `extra`, which the database keeps as it is.
  settings?: Record<string, unknown> | null;
  chosen_copies?: { work: string; book: string; language: string | null; updated_at?: number }[];
  saved_pages: {
    id: string;
    url: string;
    title: string;
    blocks: Document["chapters"][number]["blocks"];
    chapters: Document["chapters"];
    saved_at: number;
    next: string | null;
  }[];
  sessions: { id: string; book: string; start: number; end: number; pages: number; words: number }[];
}

let cache: WebShelf | null = null;
let loading: Promise<WebShelf> | null = null;
let writing: Promise<unknown> = Promise.resolve();
/// The page text of the books of this visit. A reload takes it from the
/// account for a web book, and a file is opened again from the device.
const documents = new Map<string, Document>();

/// The reading page of a shelf this build has never seen. It is the same page
/// `settings-defaults.ts` gives a new reader, copied here so this file has no
/// imports of its own.
function startSettings(): Settings {
  return {
    version: 3,
    font_family: "serif",
    font: "serif",
    font_size: 19,
    font_weight: 400,
    line_height: 1.7,
    text_width: 640,
    page_margin: 48,
    alignment: "justified",
    hyphenation: true,
    indent: 1.6,
    paragraph_spacing: 0,
    paragraph_indent: true,
    theme: "light",
    spread: true,
    turn: "slide",
    animation_ms: 200,
    reduced_motion: false,
    page_turn_sound: false,
    reader_service: true,
    voice: "",
    voice_speed: 1,
    voice_pitch: 1,
    language: "",
    translate_book: false,
    translate_target: "",
    show_original: false,
  };
}

function emptyShelf(): WebShelf {
  return {
    version: 1,
    books: {},
    marks: {},
    highlights: [],
    notes: [],
    ratings: {},
    sessions: [],
    settings: startSettings(),
    theme: "paper",
    name: "",
    collections: [],
    members: {},
    chosen: {},
  };
}

/// Normalize a title or author for matching the same work across editions.
export function normalizeWorkText(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    // Keep letters and numbers of every script, so an Arabic or Cyrillic title
    // has a work id of its own instead of collapsing to an empty string.
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/// The work id of a book: its normalized title and first author.
export function workIdOf(title: string | null | undefined, author: string | null | undefined): string {
  return `${normalizeWorkText(title)}|${normalizeWorkText(author)}`;
}

// The same origin as the page. The Pages worker passes `/api/...` to the
// shelf Worker, so the session cookie is first party and travels with the call.
function serviceAddress(): string {
  return "/api";
}

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const service = serviceAddress();
  const headers = new Headers(init.headers);
  if (init.body) {
    headers.set("content-type", "application/json");
  }
  let response: Response;
  try {
    response = await fetch(`${service}${path}`, { ...init, headers, credentials: "include" });
  } catch {
    throw new Error(
      "The shelf service cannot be reached. Check your connection. Store books and saved pages open on every device. Your own EPUB or PDF stays on the device where you opened it. Lumcroft needs a connection to open your shelf and save notes.",
    );
  }
  if (response.status === 401) {
    throw new Error("Your sign in has ended. Sign in again.");
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `The shelf service answered ${response.status}.`);
  }
  return response;
}

function now(): number {
  return Math.floor(Date.now() / 1000);
}

function formatOf(path: string): string {
  if (path.startsWith("http://") || path.startsWith("https://")) {
    return "web";
  }
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "book" : name.slice(dot + 1).toLowerCase();
}

/// A stored author must be a person. Older saves kept a metadata link such as
/// `https://www.facebook.com/bbcnews` there, so a link is dropped on load and
/// the real saved page address stays in the book id.
function cleanAuthor(value: string | null | undefined): string | null {
  const text = (value ?? "").trim();
  if (!text) {
    return null;
  }
  if (/^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/i.test(text)) {
    return null;
  }
  if (/^[^\s]+\.[a-z]{2,}(?:[/?#].*)?$/i.test(text)) {
    return null;
  }
  return text;
}

/// The shelf keeps the text of a book, not the encoded pictures: a picture can
/// be most of a book's file and makes every shelf call heavy. The reader shows
/// the picture's alt text until the book is opened from its file.
function textOnlyChapters(chapters: Document["chapters"]): Document["chapters"] {
  return chapters.map((chapter) => ({
    ...chapter,
    blocks: chapter.blocks.map((block) =>
      block.type === "image" && block.data_base64
        ? { ...block, src: "", data_base64: undefined }
        : block,
    ),
  }));
}

/// The shelf as the Worker keeps it.
function toDocument(state: WebShelf): ShelfDocument {
  const books: ShelfBook[] = [];
  const positions: ShelfDocument["positions"] = [];
  const bookmarks: ShelfDocument["bookmarks"] = [];
  const ratings: ShelfDocument["ratings"] = [];
  const saved: ShelfDocument["saved_pages"] = [];
  const collections = state.collections.map((item) => ({
    id: item.id,
    name: item.name,
    order: item.order,
  }));

  for (const [path, book] of Object.entries(state.books)) {
    const entry = book.entry;
    books.push({
      id: path,
      title: entry.title,
      author: entry.author,
      format: formatOf(path),
      location: path,
      source: path.startsWith("http") ? "saved_page" : "local_file",
      added_at: entry.added_at || now(),
      last_read: entry.last_opened || null,
      cover_path: coverPathOf(entry.cover),
      collections: state.collections
        .filter((item) => (state.members[item.id] ?? []).includes(path))
        .map((item) => item.id),
      from_store: null,
      language: entry.language ?? null,
      work_id: entry.work_id ?? workIdOf(entry.title, entry.author),
    });
    positions.push({
      book: path,
      chapter: entry.position.chapter,
      block: entry.position.page,
      percent: entry.position.percent,
      updated_at: entry.last_opened || now(),
    });
    if (entry.rating !== null) {
      ratings.push({
        book: path,
        stars: entry.rating,
        note: state.ratings[path]?.note ?? "",
        updated_at: now(),
      });
    }
    for (const mark of state.marks[path] ?? []) {
      bookmarks.push({
        id: mark.id,
        book: path,
        chapter: mark.section,
        block: mark.page,
        label: mark.label,
      });
    }
    const document = documents.get(path) ?? book.document;
    // Every book with text keeps that text with the account: a store book
    // and a local file must open again after a reload, just like a web page.
    if (document.chapters.length > 0) {
      const chapters = textOnlyChapters(document.chapters);
      saved.push({
        id: `page-${path}`,
        url: path,
        title: document.metadata.title ?? entry.title,
        blocks: chapters[0]?.blocks ?? [],
        chapters,
        saved_at: entry.added_at || now(),
        next: null,
      });
    }
  }

  return {
    schema_version: 3,
    books,
    collections,
    positions,
    highlights: (state.highlights ?? []).map((highlight) => ({
      id: highlight.id,
      book: highlight.book,
      chapter: highlight.chapter,
      block: highlight.block,
      start: highlight.start,
      end: highlight.end,
      text: highlight.text,
      colour: highlight.colour,
      created_at: highlight.created_at,
    })),
    notes: (state.notes ?? []).map((note) => ({
      id: note.id,
      book: note.book,
      chapter: note.chapter,
      block: note.block,
      start: note.start,
      end: note.end,
      text: note.text,
      highlight: note.highlight,
      created_at: note.created_at,
    })),
    bookmarks,
    ratings,
    settings: settingsColumn(state.settings, state.theme, state.name),
    chosen_copies: Object.values(state.chosen ?? {}).map((copy) => ({
      work: copy.work,
      book: copy.book,
      language: copy.language ?? null,
      updated_at: copy.updated_at ?? 0,
    })),
    saved_pages: saved,
    sessions: state.sessions.map((session) => ({
      id: session.id,
      book: session.path,
      start: session.start,
      end: session.end,
      pages: session.pages,
      words: session.words,
    })),
  };
}

/// The shelf settings as the Worker holds them. The columns the Worker knows
/// carry the values it uses; the reading page itself travels in `extra`, as a
/// string, so a desktop reader can still read the document.
function settingsColumn(
  settings: Settings,
  theme: string,
  name: string,
): Record<string, unknown> {
  return {
    theme: settings.theme ?? "light",
    // The flat columns follow the Rust shelf contract: font is the family
    // (serif, sans, mono), and margin is page_margin / 40, clamped to 0..4.
    font: settings.font_family,
    size: settings.font_size,
    line_height: settings.line_height,
    margin: Math.min(4, Math.max(0, settings.page_margin / 40)),
    layout: settings.spread ? "spread" : "single",
    extra: {
      pagefold_web_settings: JSON.stringify(settings),
      pagefold_web_theme: theme,
      pagefold_web_name: name,
      theme_updated_at:
        typeof settings.theme_updated_at === "number" ? settings.theme_updated_at : 0,
    },
  };
}

/// The words of one block, for the small language sample.
function blockText(block: Block): string {
  switch (block.type) {
    case "heading":
    case "paragraph":
    case "quote":
    case "footnote":
      return block.content.text;
    case "list":
      return block.items.map((item) => item.text).join("\n");
    case "code":
      return block.text;
    case "table":
      return [...block.header, ...block.rows.flat()].map((cell) => cell.text).join("\n");
    default:
      return "";
  }
}

/// The language of the book text itself, from a short sample of its first
/// chapters. The shelf keeps the reading language of a copy, which changes
/// with a translation, so the file text is the reliable source of the book's
/// own language after a reload.
function languageFromChapters(chapters: Document["chapters"]): string | null {
  const parts: string[] = [];
  let total = 0;
  for (const chapter of chapters) {
    for (const block of chapter.blocks) {
      const text = blockText(block).trim();
      if (!text) {
        continue;
      }
      parts.push(text);
      total += text.length;
      if (total >= 4_000) {
        break;
      }
    }
    if (total >= 4_000) {
      break;
    }
  }
  return languageTag(detectTextLanguage(parts.join("\n"))) || null;
}

/// The book's own language: the language the file names, or the language its
/// text is written in when the saved page no longer carries the file metadata.
export function languageOfDocument(document: Document | null | undefined): string | null {
  if (!document) {
    return null;
  }
  const declared = languageTag(document.metadata.language);
  if (declared) {
    return declared;
  }
  return languageFromChapters(document.chapters);
}

/// A document from a kept web page, so the book reads again after a reload.
function documentOf(
  page: NonNullable<ShelfDocument["saved_pages"]>[number],
  author: string | null = null,
): Document {
  const chapters =
    page.chapters && page.chapters.length > 0
      ? page.chapters
      : [{ title: page.title ?? null, blocks: page.blocks ?? [] }];
  const isWeb = /^https?:\/\//i.test(page.url);
  let site: string | null = null;
  if (isWeb) {
    try {
      site = new URL(page.url).hostname.replace(/^www\./, "");
    } catch {
      site = null;
    }
  }
  return {
    schema_version: 2,
    metadata: {
      title: page.title || page.url,
      author,
      language: languageFromChapters(chapters),
      source: isWeb ? { kind: "url", url: page.url } : { kind: "path", path: page.url },
      cover: null,
      fetched_at: page.saved_at ?? 0,
      read_via: "account",
      site,
    },
    chapters,
  } as Document;
}

/// The shelf as the pages use it.
function fromDocument(document: ShelfDocument): WebShelf {
  const state = emptyShelf();
  const columns = (document.settings ?? {}) as Record<string, unknown>;
  // The flat columns are what a desktop shelf writes. Read them first, so a
  // shelf with no packed reading page still keeps its theme and type.
  const flat: Partial<Settings> = {};
  if (typeof columns.theme === "string") {
    const themeName =
      columns.theme === "paper" ? "light" : columns.theme;
    if (["light", "sepia", "dark", "black"].includes(themeName)) {
      flat.theme = themeName as Settings["theme"];
    }
  }
  if (typeof columns.font === "string" && columns.font) {
    if (["serif", "sans", "mono", "slab"].includes(columns.font)) {
      // A desktop shelf stores the font family, not the face id. An empty face
      // id lets faceOf pick the face of that family.
      flat.font_family = columns.font === "slab" ? "serif" : (columns.font as Settings["font_family"]);
      flat.font = "";
    } else {
      flat.font = columns.font;
    }
  }
  if (typeof columns.size === "number" && Number.isFinite(columns.size)) {
    flat.font_size = columns.size;
  }
  if (typeof columns.line_height === "number" && Number.isFinite(columns.line_height)) {
    flat.line_height = columns.line_height;
  }
  if (typeof columns.margin === "number" && Number.isFinite(columns.margin)) {
    flat.page_margin = Math.min(160, Math.max(0, Math.round(columns.margin * 40)));
  }
  if (typeof columns.layout === "string") {
    flat.spread = columns.layout === "spread";
  }
  state.settings = { ...state.settings, ...flat };
  const packed = ((document.settings?.extra ?? {}) as Record<string, unknown>)
    .pagefold_web_settings;
  let storedVersion = 2;
  if (typeof packed === "string") {
    try {
      const stored = JSON.parse(packed) as Partial<Settings>;
      state.settings = { ...state.settings, ...stored };
      if (typeof stored.version === "number") {
        storedVersion = stored.version;
      }
    } catch {
      // A page this build cannot read starts from the defaults.
    }
  }
  // Version 2 kept the old one-page default from the shelf columns, even when
  // the reader never chose one page. Version 3 starts with two pages on a
  // wide window; a later choice of one page is kept as it is.
  if (storedVersion < 3) {
    state.settings.version = 3;
    state.settings.spread = true;
  }
  const extra = (document.settings?.extra ?? {}) as Record<string, unknown>;
  const storedTheme =
    typeof extra.pagefold_web_theme === "string" ? extra.pagefold_web_theme.trim() : "";
  const storedName =
    typeof extra.pagefold_web_name === "string" ? extra.pagefold_web_name : "";
  const stamp = Number(extra.theme_updated_at ?? 0);
  if (Number.isFinite(stamp) && stamp > 0) {
    state.settings.theme_updated_at = stamp;
  }
  const baseTheme = state.settings.theme ?? "light";
  const baseNames: Record<string, string> = {
    light: "paper",
    dark: "ink",
    sepia: "sepia",
    black: "night",
  };
  state.theme = storedTheme || baseNames[baseTheme] || baseTheme || "paper";
  state.name = storedName;
  state.collections = (document.collections ?? []).map((item) => ({
    id: item.id,
    name: item.name,
    order: item.order,
  }));

  const positions = new Map((document.positions ?? []).map((item) => [item.book, item]));
  const ratings = new Map((document.ratings ?? []).map((item) => [item.book, item]));
  const pages = new Map((document.saved_pages ?? []).map((item) => [item.url, item]));
  const bookmarks = document.bookmarks ?? [];
  state.highlights = (document.highlights ?? []).map((highlight) => ({
    id: highlight.id,
    book: highlight.book,
    chapter: highlight.chapter,
    block: highlight.block,
    start: highlight.start ?? 0,
    end: highlight.end ?? 0,
    text: highlight.text,
    colour: highlight.colour,
    created_at: highlight.created_at,
  }));
  state.notes = (document.notes ?? []).map((note) => ({
    id: note.id,
    book: note.book,
    chapter: note.chapter,
    block: note.block,
    start: note.start ?? 0,
    end: note.end ?? 0,
    text: note.text,
    highlight: note.highlight ?? null,
    created_at: note.created_at,
  }));

  const chosen: Record<string, ChosenCopy> = {};
  for (const item of document.chosen_copies ?? []) {
    if (item.work && item.book) {
      chosen[item.work] = {
        work: item.work,
        book: item.book,
        language: item.language ?? null,
        updated_at: item.updated_at ?? 0,
      };
    }
  }
  for (const book of document.books ?? []) {
    const position = positions.get(book.id);
    const rating = ratings.get(book.id);
    const page = pages.get(book.id);
    const known = documents.get(book.id);
    const author = cleanAuthor(book.author);
    const kept = known ?? (page ? documentOf(page, author) : null);
    const storedCover = coverFromPath(book.cover_path);
    const rawCollections = book.collections ?? [];
    const membership: string[] = [];
    for (const collection of state.collections) {
      // The id is the membership key. An older shelf wrote the collection
      // name; it is brought over to the id once and saved as the id.
      if (rawCollections.includes(collection.id) || rawCollections.includes(collection.name)) {
        membership.push(collection.id);
        state.members[collection.id] = [...(state.members[collection.id] ?? []), book.id];
      }
    }
    const workId = book.work_id?.trim() || workIdOf(book.title, author);
    const entry: LibraryEntry = {
      id: book.id,
      path: book.id,
      title: book.title,
      author,
      language: book.language ?? kept?.metadata.language ?? null,
      work_id: workId,
      cover: storedCover ?? (kept ? coverOf(kept) : null),
      position: {
        chapter: position?.chapter ?? 0,
        page: position?.block ?? 0,
        percent: position?.percent ?? 0,
      },
      added_at: book.added_at ?? 0,
      last_opened: book.last_read ?? book.added_at ?? 0,
      rating: rating && rating.stars > 0 ? rating.stars : null,
      collections: membership,
      from_folder: false,
      // A book that has no page text on this device cannot be opened in this
      // browser. It stays on the shelf with its real title and cover, marked
      // as missing instead of showing a blank card.
      missing: !kept || kept.chapters.length === 0,
    };
    if (rating) {
      state.ratings[book.id] = { stars: rating.stars, note: rating.note ?? "" };
    }
    state.marks[book.id] = bookmarks
      .filter((mark) => mark.book === book.id)
      .map((mark) => ({
        id: mark.id,
        section: mark.chapter,
        page: mark.block,
        label: mark.label,
      }));
    // A book that has no page text waits for its file. The reader shows the
    // shelf entry and says so; it never writes a local shelf to fill the gap.
    const documentForBook: Document = kept ?? {
      schema_version: 2,
      metadata: {
        title: book.title,
        author,
        language: null,
        source: { kind: "path", path: book.id },
        cover: storedCover
          ? {
              src: storedCover.url ?? "",
              alt: null,
              media_type: storedCover.media_type,
              data_base64: storedCover.data_base64 || undefined,
            }
          : null,
      },
      chapters: [],
    } as Document;
    state.books[book.id] = { entry, document: documentForBook };
    const fallbackWork = entry.work_id || workIdOf(entry.title, entry.author);
    if (fallbackWork && !chosen[fallbackWork]) {
      chosen[fallbackWork] = {
        work: fallbackWork,
        book: book.id,
        language: entry.language ?? null,
        updated_at: position?.updated_at ?? 0,
      };
    }
    if (kept) {
      documents.set(book.id, kept);
    }
  }
  state.chosen = chosen;

  state.sessions = (document.sessions ?? []).map((session) => ({
    id: session.id,
    path: session.book,
    title: state.books[session.book]?.entry.title ?? session.book,
    start: session.start,
    end: session.end,
    pages: session.pages,
    words: session.words,
  }));
  return state;
}

const GZIP_CHAPTERS = "pagefold_gzip_chapters";

function base64OfBytes(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode(...bytes.subarray(index, index + step));
  }
  return btoa(binary);
}

function bytesOfBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function gzipBase64(text: string): Promise<string> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const buffer = await new Response(stream).arrayBuffer();
  return base64OfBytes(new Uint8Array(buffer));
}

async function gunzipBase64(data: string): Promise<string> {
  const stream = new Blob([bytesOfBase64(data)])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

/// The Worker pays for every byte it reads, writes and serialises, so the full
/// chapter text of a book travels gzipped in a single string in `chapters`.
/// Older shelves carry a plain array and are read as they are.
export async function packShelfDocument(document: ShelfDocument): Promise<ShelfDocument> {
  if (typeof CompressionStream === "undefined") {
    return document;
  }
  const saved_pages = await Promise.all(
    (document.saved_pages ?? []).map(async (page) => {
      if (!Array.isArray(page.chapters) || page.chapters.length === 0) {
        return page;
      }
      return {
        ...page,
        blocks: [],
        chapters: {
          [GZIP_CHAPTERS]: await gzipBase64(JSON.stringify(page.chapters)),
        } as unknown as Document["chapters"],
      };
    }),
  );
  return { ...document, saved_pages };
}

/// Restore chapter text packed by this build; a packed value this build
/// cannot read is left empty instead of crashing the shelf.
export async function unpackShelfDocument(document: ShelfDocument): Promise<ShelfDocument> {
  if (typeof DecompressionStream === "undefined") {
    return document;
  }
  const saved_pages = await Promise.all(
    (document.saved_pages ?? []).map(async (page) => {
      const packed = page.chapters as unknown;
      const data =
        packed && !Array.isArray(packed) && typeof packed === "object"
          ? (packed as Record<string, unknown>)[GZIP_CHAPTERS]
          : null;
      if (typeof data !== "string") {
        return page;
      }
      try {
        const chapters = JSON.parse(await gunzipBase64(data)) as Document["chapters"];
        if (!Array.isArray(chapters)) {
          return { ...page, chapters: [] };
        }
        return { ...page, chapters, blocks: chapters[0]?.blocks ?? [] };
      } catch {
        return { ...page, chapters: [] };
      }
    }),
  );
  return { ...document, saved_pages };
}

/// Read the shelf of the account once.
async function read(): Promise<WebShelf> {
  const response = await call("/v1/shelf");
  const document = (await response.json()) as ShelfDocument;
  return fromDocument(await unpackShelfDocument(document));
}

/** The shelf as it is now. The first call reads the account. */
export async function shelf(): Promise<WebShelf> {
  if (cache) {
    return cache;
  }
  loading ??= read().then((value) => {
    cache = value;
    return value;
  });
  try {
    return await loading;
  } finally {
    loading = null;
  }
}

/** The shelf is never a copy on this device. */
export function webShelfIsMemoryOnly(): boolean {
  return false;
}

async function save(state: WebShelf): Promise<void> {
  const document = await packShelfDocument(toDocument(state));
  await call("/v1/shelf", {
    method: "PUT",
    body: JSON.stringify(document),
  });
}

/** Change the shelf, and write it to the account before the answer returns. */
export function updateShelf(change: (state: WebShelf) => void): Promise<WebShelf> {
  const job = writing.then(async () => {
    const state = await shelf();
    try {
      change(state);
      await save(state);
      return state;
    } catch (error) {
      // A refused save must not leave the change in this visit's cache: the
      // account is the copy of record.
      cache = null;
      loading = null;
      documents.clear();
      throw error;
    }
  });
  writing = job.catch(() => undefined);
  return job;
}

export function coverOf(document: Document): Cover | null {
  const cover = document.metadata.cover;
  if (!cover) {
    return null;
  }
  if (cover.data_base64) {
    return {
      media_type: cover.media_type ?? "image/jpeg",
      data_base64: cover.data_base64,
    };
  }
  if (cover.src && /^https?:\/\//i.test(cover.src)) {
    return {
      media_type: cover.media_type ?? "image/jpeg",
      data_base64: "",
      url: cover.src,
    };
  }
  return null;
}

function mediaTypeFromUrl(url: string): string {
  const clean = url.split(/[?#]/)[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".gif")) return "image/gif";
  if (clean.endsWith(".svg")) return "image/svg+xml";
  return "image/jpeg";
}

/// The cover kept in the shelf row: a data URL for a file or book, or the
/// public image address of a saved web page. A path to a file on the Mac is
/// not readable in a browser.
function coverFromPath(path: string | null | undefined): Cover | null {
  const value = path?.trim() ?? "";
  if (!value) {
    return null;
  }
  if (/^https?:\/\//i.test(value)) {
    return { media_type: mediaTypeFromUrl(value), data_base64: "", url: value };
  }
  if (!value.startsWith("data:")) {
    return null;
  }
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/i.exec(value);
  if (!match?.[1] || !match[2]) {
    return null;
  }
  return { media_type: match[1].toLowerCase(), data_base64: match[2] };
}

function coverPathOf(cover: Cover | null | undefined): string | null {
  if (!cover) {
    return null;
  }
  if (cover.url && /^https?:\/\//i.test(cover.url)) {
    return cover.url;
  }
  if (!cover.data_base64) {
    return null;
  }
  return `data:${cover.media_type || "image/jpeg"};base64,${cover.data_base64}`;
}

export function fileName(path: string): string {
  const part = path.split(/[\\/]/).pop();
  return part && part.length > 0 ? part : path;
}

export function newEntry(
  path: string,
  document: Document,
  at = Math.floor(Date.now() / 1000),
): LibraryEntry {
  const title = document.metadata.title ?? fileName(path);
  const author = document.metadata.author ?? null;
  return {
    id: path,
    path,
    title,
    author,
    language: document.metadata.language ?? null,
    work_id: workIdOf(title, author),
    cover: coverOf(document),
    position: { chapter: 0, page: 0, percent: 0 },
    added_at: at,
    last_opened: at,
    rating: null,
    collections: [],
    from_folder: false,
    missing: false,
  };
}

export function putBook(
  state: WebShelf,
  path: string,
  document: Document,
  options: { open?: boolean } = {},
): LibraryEntry {
  documents.set(path, document);
  const known = state.books[path]?.entry;
  let entry: LibraryEntry;
  if (known) {
    const title = document.metadata.title ?? known.title;
    const author = document.metadata.author ?? known.author;
    entry = {
      ...known,
      title,
      author,
      cover: coverOf(document) ?? known.cover,
      work_id: known.work_id ?? workIdOf(title, author),
      language: known.language ?? document.metadata.language ?? null,
      last_opened: options.open ? Math.floor(Date.now() / 1000) : known.last_opened,
    };
  } else {
    entry = newEntry(path, document);
  }
  state.books[path] = { entry, document };
  const work = entry.work_id || workIdOf(entry.title, entry.author);
  state.chosen ??= {};
  if (work && !state.chosen[work]) {
    state.chosen[work] = {
      work,
      book: path,
      language: entry.language ?? null,
      updated_at: Math.floor(Date.now() / 1000),
    };
  }
  return entry;
}

/// Save one web page without opening it. The same address replaces the old
/// copy and keeps its place on the shelf.
export function savePageToShelf(
  state: WebShelf,
  path: string,
  document: Document,
): { entry: LibraryEntry; updated: boolean } {
  const updated = Boolean(state.books[path]);
  const entry = putBook(state, path, document, { open: false });
  return { entry, updated };
}

/// Pick one copy of a work for this account. That copy wins on every open.
export function chooseCopy(state: WebShelf, path: string, language?: string | null): LibraryEntry | null {
  const book = state.books[path];
  if (!book) {
    return null;
  }
  state.chosen ??= {};
  const entry = book.entry;
  const work = entry.work_id || workIdOf(entry.title, entry.author);
  if (!work) {
    return entry;
  }
  const nextLanguage = language === undefined ? (entry.language ?? null) : language;
  book.entry = { ...entry, work_id: work, language: nextLanguage };
  state.chosen[work] = {
    work,
    book: path,
    language: nextLanguage,
    updated_at: Math.floor(Date.now() / 1000),
  };
  return book.entry;
}

/// Keep the language of the copy that is being read, such as a translation.
export function setBookLanguage(state: WebShelf, path: string, language: string | null): void {
  const book = state.books[path];
  if (!book) {
    return;
  }
  const entry = book.entry;
  const work = entry.work_id || workIdOf(entry.title, entry.author);
  book.entry = { ...entry, work_id: work, language };
  state.chosen ??= {};
  if (work && state.chosen[work]?.book === path) {
    state.chosen[work] = {
      ...state.chosen[work]!,
      language,
      updated_at: Math.floor(Date.now() / 1000),
    };
  } else if (work && !state.chosen[work]) {
    state.chosen[work] = {
      work,
      book: path,
      language,
      updated_at: Math.floor(Date.now() / 1000),
    };
  }
}

/// The copy that wins for the work of `path`, when it is still on the shelf.
export function chosenCopyFor(state: WebShelf, path: string): string | null {
  const book = state.books[path];
  if (!book) {
    return null;
  }
  const work = book.entry.work_id || workIdOf(book.entry.title, book.entry.author);
  const chosen = work ? state.chosen?.[work] : undefined;
  if (chosen && state.books[chosen.book]) {
    return chosen.book;
  }
  return null;
}

/// Every copy of the same work that sits on the shelf.
export function copiesOf(state: WebShelf, path: string): LibraryEntry[] {
  const book = state.books[path];
  if (!book) {
    return [];
  }
  const work = book.entry.work_id || workIdOf(book.entry.title, book.entry.author);
  return Object.values(state.books)
    .filter((item) => (item.entry.work_id || workIdOf(item.entry.title, item.entry.author)) === work)
    .map((item) => item.entry)
    .sort((first, second) => (second.last_opened ?? 0) - (first.last_opened ?? 0));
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

// Cache-only updates after a single-row `/v1/reader/*` write. The Worker has
// already saved the row, so nothing here sends the whole shelf again.

/// Remember a saved reading place in this visit's shelf.
export function rememberPosition(path: string, position: ReadingPosition): LibraryEntry[] {
  if (!cache) {
    return [];
  }
  const book = cache.books[path];
  if (!book) {
    return entries(cache);
  }
  book.entry = {
    ...book.entry,
    position,
    last_opened: Math.floor(Date.now() / 1000),
  };
  return entries(cache);
}

/// Remember a saved highlight, replacing the row with the same id.
export function rememberHighlight(highlight: Highlight): void {
  if (!cache) {
    return;
  }
  cache.highlights = [
    ...(cache.highlights ?? []).filter(
      (item) => !(item.id === highlight.id && item.book === highlight.book),
    ),
    highlight,
  ];
}

/// Forget a removed highlight in this visit's shelf, and drop a note link.
export function forgetHighlight(id: string, path: string): boolean {
  if (!cache) {
    return false;
  }
  const list = cache.highlights ?? [];
  const next = list.filter((item) => !(item.id === id && item.book === path));
  cache.highlights = next;
  cache.notes = (cache.notes ?? []).map((note) =>
    note.highlight === id && note.book === path ? { ...note, highlight: null } : note,
  );
  return next.length !== list.length;
}

/// Remember a saved note, replacing the row with the same id.
export function rememberNote(note: Note): void {
  if (!cache) {
    return;
  }
  cache.notes = [
    ...(cache.notes ?? []).filter((item) => !(item.id === note.id && item.book === note.book)),
    note,
  ];
}

/// Forget a removed note in this visit's shelf.
export function forgetNote(id: string, path: string): boolean {
  if (!cache) {
    return false;
  }
  const list = cache.notes ?? [];
  const next = list.filter((item) => !(item.id === id && item.book === path));
  cache.notes = next;
  return next.length !== list.length;
}

/// Remember collection membership in this visit's shelf.
export function rememberMembership(collectionId: string, path: string, member: boolean): void {
  if (!cache) {
    return;
  }
  const members = cache.members[collectionId] ?? [];
  cache.members[collectionId] = member
    ? members.includes(path)
      ? members
      : [...members, path]
    : members.filter((item) => item !== path);
  const book = cache.books[path];
  if (!book) {
    return;
  }
  const has = book.entry.collections.includes(collectionId);
  if (member && !has) {
    book.entry = { ...book.entry, collections: [...book.entry.collections, collectionId] };
  } else if (!member && has) {
    book.entry = {
      ...book.entry,
      collections: book.entry.collections.filter((item) => item !== collectionId),
    };
  }
}

export function entries(state: WebShelf): LibraryEntry[] {
  return Object.values(state.books)
    .map((book) => book.entry)
    .sort((first, second) => second.last_opened - first.last_opened);
}

/// Forget the shelf of this visit, as a sign out does.
export function forgetShelf(): void {
  cache = null;
  loading = null;
  documents.clear();
}

// The two shapes, for the tests: one shelf document for the Worker, and the
// same shelf as the pages use.
export const shelfDocumentOf = toDocument;
export const shelfOfDocument = fromDocument;
