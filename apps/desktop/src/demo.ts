// Sample data for a browser preview. The window itself talks to Rust.

import type { Collection, LibraryEntry, Settings } from "./types";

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
  };
}
