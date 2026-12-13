// Sample data for a browser preview. The window itself talks to Rust.

import type { Catalog, CatalogBook, Collection, LibraryEntry, Settings } from "./types";

function book(
  title: string,
  author: string,
  path: string,
  percent: number,
  added: number,
  read: number,
): LibraryEntry {
  return {
    path,
    title,
    author,
    cover: null,
    position: { chapter: Math.round(percent * 9), page: 4, percent },
    added_at: added,
    last_opened: read,
  };
}

const now = 1_767_000_000;

export function demoBooks(): LibraryEntry[] {
  return [
    book("The Long Winter", "Ada Example", "/books/the-long-winter.epub", 0.42, now - 900, now - 60),
    book("Notes from the Coast", "Mira Sol", "/books/coast.md", 0.12, now - 8_000, now - 7_000),
    book("A Field Guide to Rivers", "Elias Thorne", "/books/rivers.pdf", 0.68, now - 26_000, now - 20_000),
    book("The Quiet Hours", "Nora Vale", "/books/quiet-hours.epub", 0, now - 40_000, 0),
    book("Letters on Typography", "Jan Rehl", "/books/typography.epub", 1, now - 60_000, now - 50_000),
    book("The Orchard Year", "Tomas Berg", "/books/orchard.fb2", 0.05, now - 90_000, now - 80_000),
    book("Stone and Salt", "Ruth Alder", "/books/stone.docx", 0.33, now - 120_000, now - 100_000),
    book("A Small Atlas", "Kit Mara", "https://example.com/atlas", 0, now - 200_000, 0),
  ];
}

export function demoCollections(): Collection[] {
  return [
    { id: "c-evening", name: "Evening", order: 0 },
    { id: "c-travel", name: "Travel", order: 1 },
  ];
}

export function demoSettings(): Settings {
  return {
    version: 1,
    font_family: "serif",
    font_size: 19,
    line_height: 1.7,
    text_width: 640,
    page_margin: 48,
    alignment: "justified",
    hyphenation: true,
    paragraph_indent: true,
    theme: "light",
    spread: false,
    animation_ms: 320,
    reduced_motion: false,
    page_turn_sound: false,
    reader_service: true,
  };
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
