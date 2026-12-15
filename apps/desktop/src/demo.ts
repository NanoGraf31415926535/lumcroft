// Sample data for a browser preview. The window itself talks to Rust.

import { defaultSettings } from "./settings-defaults";
import type {
  Catalog,
  CatalogBook,
  Collection,
  LibraryEntry,
  ReadingSession,
  ReadingStatsDay,
  Settings,
} from "./types";

function book(
  title: string,
  author: string,
  path: string,
  percent: number,
  added: number,
  read: number,
  collections: string[] = [],
): LibraryEntry {
  return {
    id: path,
    path,
    title,
    author,
    cover: null,
    position: { chapter: Math.round(percent * 9), page: 4, percent },
    added_at: added,
    last_opened: read,
    rating: null,
    collections,
    from_folder: false,
    missing: false,
  };
}

const now = 1_767_000_000;

export function demoBooks(): LibraryEntry[] {
  const preset = (globalThis as { __pagefoldDemoBooks?: LibraryEntry[] }).__pagefoldDemoBooks;
  if (preset) {
    return preset;
  }
  return [
    book("The Long Winter", "Ada Example", "/books/the-long-winter.epub", 0.42, now - 900, now - 60, ["c-evening"]),
    book("Notes from the Coast", "Mira Sol", "/books/coast.md", 0.12, now - 8_000, now - 7_000, ["c-travel"]),
    book("A Field Guide to Rivers", "Elias Thorne", "/books/rivers.pdf", 0.68, now - 26_000, now - 20_000, ["c-evening", "c-travel"]),
    book("The Quiet Hours", "Nora Vale", "/books/quiet-hours.epub", 0, now - 40_000, 0, ["c-evening"]),
    book("Letters on Typography", "Jan Rehl", "/books/typography.epub", 1, now - 60_000, now - 50_000),
    book("The Orchard Year", "Tomas Berg", "/books/orchard.fb2", 0.05, now - 90_000, now - 80_000),
    book("Stone and Salt", "Ruth Alder", "/books/stone.docx", 0.33, now - 120_000, now - 100_000),
    book("A Small Atlas", "Kit Mara", "https://example.com/atlas", 0, now - 200_000, 0),
  ];
}

/// Sample reading for the browser preview. The first call makes sessions for
/// the last two weeks, so the Reading page has a bar to show. A test can put
/// its own list in `__pagefoldDemoSessions` before the page starts.
let demoSessionList: ReadingSession[] | null = null;

export function demoReadingSessions(): ReadingSession[] {
  if (demoSessionList) {
    return demoSessionList;
  }
  const preset = (globalThis as { __pagefoldDemoSessions?: ReadingSession[] })
    .__pagefoldDemoSessions;
  if (preset) {
    demoSessionList = [...preset];
    return demoSessionList;
  }
  const now = Math.floor(Date.now() / 1000);
  const day = 86_400;
  const shape = [
    { days: 0, minutes: 38 },
    { days: 1, minutes: 24 },
    { days: 2, minutes: 51 },
    { days: 4, minutes: 16 },
    { days: 5, minutes: 33 },
    { days: 8, minutes: 28 },
    { days: 11, minutes: 45 },
    { days: 13, minutes: 21 },
  ];
  demoSessionList = shape.map((item, index) => {
    const start = now - item.days * day - 3_600;
    // A calm pace of a page every 90 seconds, at about 125 words a page.
    const pages = Math.max(1, Math.round(item.minutes / 1.5));
    return {
      id: `demo-session-${index}`,
      path: "/books/the-long-winter.epub",
      title: "The Long Winter",
      start,
      end: start + item.minutes * 60,
      pages,
      words: pages * 125,
    };
  });
  return demoSessionList;
}

/// Keep a session that a preview reader saved, so the Reading page shows it.
export function rememberDemoSession(session: ReadingSession): void {
  demoSessionList = [...(demoSessionList ?? demoReadingSessions()), session];
}

/// Sample daily stats for the browser preview. The first call fills the last
/// two weeks so the Stats screen has bars to show. A test can set its own list
/// in `__pagefoldDemoStats`.
let demoStatList: ReadingStatsDay[] | null = null;

export function demoReadingStats(): ReadingStatsDay[] {
  if (demoStatList) {
    return demoStatList;
  }
  const preset = (globalThis as { __pagefoldDemoStats?: ReadingStatsDay[] }).__pagefoldDemoStats;
  if (preset) {
    demoStatList = [...preset];
    return demoStatList;
  }
  const today = new Date();
  const shape = [
    { days: 0, minutes: 38, pages: 24 },
    { days: 1, minutes: 24, pages: 16 },
    { days: 2, minutes: 51, pages: 30 },
    { days: 4, minutes: 16, pages: 9 },
    { days: 5, minutes: 33, pages: 20 },
    { days: 8, minutes: 28, pages: 15 },
    { days: 11, minutes: 45, pages: 26 },
    { days: 13, minutes: 21, pages: 12 },
  ];
  demoStatList = shape.map((item) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - item.days);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
      date.getDate(),
    ).padStart(2, "0")}`;
    return {
      date: key,
      seconds: item.minutes * 60,
      pages: item.pages,
      books_finished: item.days === 0 ? 1 : 0,
    };
  });
  return demoStatList;
}

/// Add one stats batch in the preview, the way a reading session does.
export function rememberDemoStats(batch: ReadingStatsDay): ReadingStatsDay {
  const list = [...demoReadingStats()];
  const found = list.find((row) => row.date === batch.date);
  const next = found
    ? {
        ...found,
        seconds: found.seconds + batch.seconds,
        pages: found.pages + batch.pages,
        books_finished: found.books_finished + batch.books_finished,
      }
    : { ...batch };
  demoStatList = [...list.filter((row) => row.date !== batch.date), next].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  return next;
}

export function demoCollections(): Collection[] {
  return [
    { id: "c-evening", name: "Evening", order: 0 },
    { id: "c-travel", name: "Travel", order: 1 },
  ];
}

export function demoSettings(): Settings {
  return defaultSettings();
}

function storeBook(
  source: "standard" | "gutenberg" | "archive" | "ebooksgratuits",
  slug: string,
  title: string,
  author: string,
  subject: string | null,
): CatalogBook {
  if (source === "standard") {
    return {
      id: `standard:${slug}`,
      source,
      source_id: slug,
      title,
      authors: [author],
      language: "en",
      licence: "CC0 1.0",
      licence_url: "https://creativecommons.org/publicdomain/zero/1.0/",
      source_url: `https://standardebooks.org/ebooks/${slug}`,
      download_url: `https://standardebooks.org/ebooks/${slug}/downloads/${slug}.epub`,
      cover_url: null,
      cover_licence: "CC0",
      subject,
    };
  }
  if (source === "archive") {
    return {
      id: `archive:${slug}`,
      source,
      source_id: slug,
      title,
      authors: [author],
      language: "en",
      licence: "Public domain, marked on the item",
      licence_url: "https://archive.org/about/terms.php",
      source_url: `https://archive.org/details/${slug}`,
      download_url: `https://archive.org/download/${slug}/${slug}.epub`,
      cover_url: null,
      cover_licence: "not confirmed",
      subject,
    };
  }
  if (source === "ebooksgratuits") {
    return {
      id: `ebooksgratuits:${slug}`,
      source,
      source_id: slug,
      title,
      authors: [author],
      language: "fr",
      licence: "Public domain in France",
      licence_url: "https://www.ebooksgratuits.com/ebooks.php",
      source_url: `https://www.ebooksgratuits.com/details.php?book=${slug}`,
      download_url: `https://www.ebooksgratuits.com/epub/${slug}.epub`,
      cover_url: null,
      cover_licence: "not confirmed",
      subject,
    };
  }
  return {
    id: `gutenberg:${slug}`,
    source,
    source_id: slug,
    title,
    authors: [author],
    language: "en",
    licence: "Public domain in the US",
    licence_url: "https://www.gutenberg.org/policy/license.html",
    source_url: `https://www.gutenberg.org/ebooks/${slug}`,
    download_url: `https://www.gutenberg.org/ebooks/${slug}.epub3.images`,
    cover_url: null,
    cover_licence: "not confirmed",
    subject,
  };
}

const DEMO_CATALOGUE: CatalogBook[] = [
  storeBook("standard", "persuasion", "Persuasion", "Jane Austen", "Fiction"),
  storeBook("standard", "frankenstein", "Frankenstein", "Mary Shelley", "Fiction"),
  storeBook("standard", "the-time-machine", "The Time Machine", "H. G. Wells", "Fiction"),
  storeBook("standard", "meditations", "Meditations", "Marcus Aurelius", "Philosophy"),
  storeBook("standard", "walden", "Walden", "Henry David Thoreau", "Philosophy"),
  storeBook("standard", "the-odyssey", "The Odyssey", "Homer", "Poetry"),
  storeBook("gutenberg", "1342", "Pride and Prejudice", "Jane Austen", "Fiction"),
  storeBook("gutenberg", "11", "Alice's Adventures in Wonderland", "Lewis Carroll", "Fiction"),
  storeBook(
    "gutenberg",
    "1661",
    "The Adventures of Sherlock Holmes",
    "Arthur Conan Doyle",
    "Fiction",
  ),
  storeBook("gutenberg", "2701", "Moby-Dick; Or, The Whale", "Herman Melville", "Fiction"),
  storeBook("gutenberg", "345", "Dracula", "Bram Stoker", "Fiction"),
  storeBook("gutenberg", "98", "A Tale of Two Cities", "Charles Dickens", "History"),
  storeBook("gutenberg", "28885", "The Wealth of Nations", "Adam Smith", "Science"),
  storeBook("gutenberg", "2009", "On the Origin of Species", "Charles Darwin", "Science"),
  storeBook("archive", "leavesofgrass00whit", "Leaves of Grass", "Walt Whitman", "Poetry"),
  storeBook(
    "archive",
    "soulsofblackfolk00dubo",
    "The Souls of Black Folk",
    "W. E. B. Du Bois",
    "History",
  ),
  storeBook(
    "ebooksgratuits",
    "3543",
    "La Femme fidèle",
    "Sigrid Undset",
    "Fiction",
  ),
  storeBook(
    "ebooksgratuits",
    "1544",
    "Le Tour du monde en quatre-vingts jours",
    "Jules Verne",
    "Travel",
  ),
  storeBook("ebooksgratuits", "784", "Les Fleurs du mal", "Charles Baudelaire", "Poetry"),
];

/// What the store page shows in a plain browser.
export function demoCatalog(query: string, subject: string | null = null): Catalog {
  const needle = query.trim().toLowerCase();
  const books = DEMO_CATALOGUE.filter((book) => {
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
    books,
    offline: false,
    cached: false,
    fetched_at: Math.floor(Date.now() / 1000),
    notice: null,
  };
}
