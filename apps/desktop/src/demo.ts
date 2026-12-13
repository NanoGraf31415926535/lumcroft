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
  source: "standard" | "gutenberg",
  slug: string,
  title: string,
  author: string,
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
  };
}

const DEMO_CATALOGUE: CatalogBook[] = [
  storeBook("standard", "persuasion", "Persuasion", "Jane Austen"),
  storeBook("standard", "frankenstein", "Frankenstein", "Mary Shelley"),
  storeBook("standard", "the-time-machine", "The Time Machine", "H. G. Wells"),
  storeBook("standard", "meditations", "Meditations", "Marcus Aurelius"),
  storeBook("standard", "walden", "Walden", "Henry David Thoreau"),
  storeBook("gutenberg", "1342", "Pride and Prejudice", "Jane Austen"),
  storeBook("gutenberg", "11", "Alice's Adventures in Wonderland", "Lewis Carroll"),
  storeBook("gutenberg", "1661", "The Adventures of Sherlock Holmes", "Arthur Conan Doyle"),
  storeBook("gutenberg", "2701", "Moby-Dick; Or, The Whale", "Herman Melville"),
  storeBook("gutenberg", "345", "Dracula", "Bram Stoker"),
];

/// What the store page shows in a plain browser.
export function demoCatalog(query: string): Catalog {
  const needle = query.trim().toLowerCase();
  const books = needle
    ? DEMO_CATALOGUE.filter(
        (book) =>
          book.title.toLowerCase().includes(needle) ||
          book.authors.some((author) => author.toLowerCase().includes(needle)),
      )
    : DEMO_CATALOGUE;
  return {
    books,
    offline: false,
    cached: false,
    fetched_at: Math.floor(Date.now() / 1000),
    notice: null,
  };
}
