// Single-row reader writes for the web shell. Each call saves one row through
// `/v1/reader/*` and then updates only this visit's shelf cache. The whole
// shelf document is never sent again for a position, mark or collection.

import type { Highlight, LibraryEntry, Note } from "../types";
import { readerRequest } from "./web-services";
import {
  forgetHighlight,
  forgetNote,
  rememberHighlight,
  rememberMembership,
  rememberNote,
  rememberPosition,
  shelf,
} from "./web-shelf";

function numberIn(value: unknown, fallback = 0): number {
  const found = typeof value === "number" ? value : Number(value);
  return Number.isFinite(found) ? found : fallback;
}

function stringIn(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function highlightOf(value: unknown, path: string): Highlight {
  const held = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    id: stringIn(held.id),
    book: stringIn(held.book, path),
    chapter: numberIn(held.chapter),
    block: numberIn(held.block),
    start: numberIn(held.start),
    end: numberIn(held.end),
    text: stringIn(held.text),
    colour: stringIn(held.colour, "yellow"),
    created_at: numberIn(held.created_at),
  };
}

function noteOf(value: unknown, path: string): Note {
  const held = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const highlight = held.highlight;
  return {
    id: stringIn(held.id),
    book: stringIn(held.book, path),
    chapter: numberIn(held.chapter),
    block: numberIn(held.block),
    start: numberIn(held.start),
    end: numberIn(held.end),
    text: stringIn(held.text),
    highlight: typeof highlight === "string" && highlight ? highlight : null,
    created_at: numberIn(held.created_at),
  };
}

/// Save the exact place through the single-row route, then remember it here.
export async function saveReaderPosition(
  path: string,
  position: { chapter: number; page: number; percent: number },
): Promise<LibraryEntry[]> {
  await shelf();
  const body = await readerRequest("/v1/reader/position", {
    method: "POST",
    body: JSON.stringify({
      book: path,
      chapter: position.chapter,
      block: position.page,
      percent: position.percent,
    }),
  });
  const saved = (body.position ?? {}) as Record<string, unknown>;
  return rememberPosition(path, {
    chapter: numberIn(saved.chapter, position.chapter),
    page: numberIn(saved.block, position.page),
    percent: numberIn(saved.percent, position.percent),
  });
}

/// Save or recolour a highlight through the single-row route.
export async function saveReaderHighlight(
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
): Promise<Highlight> {
  await shelf();
  const body = await readerRequest("/v1/reader/highlights", {
    method: "POST",
    body: JSON.stringify({
      id: highlight.id ?? "",
      book: path,
      chapter: highlight.chapter,
      block: highlight.block,
      start: highlight.start,
      end: Math.max(highlight.start, highlight.end),
      text: highlight.text,
      colour: highlight.colour || "yellow",
    }),
  });
  const saved = highlightOf(body.highlight, path);
  rememberHighlight(saved);
  return saved;
}

/// Recolour an existing highlight. The row is saved again as one row.
export async function updateReaderHighlight(
  path: string,
  id: string,
  colour: string,
): Promise<Highlight> {
  const state = await shelf();
  const known = (state.highlights ?? []).find((item) => item.id === id && item.book === path);
  if (!known) {
    throw new Error(`there is no highlight with the id ${id}`);
  }
  const body = await readerRequest("/v1/reader/highlights", {
    method: "POST",
    body: JSON.stringify({
      id: known.id,
      book: path,
      chapter: known.chapter,
      block: known.block,
      start: known.start,
      end: known.end,
      text: known.text,
      colour: colour || "yellow",
    }),
  });
  const saved = highlightOf(body.highlight, path);
  rememberHighlight(saved);
  return saved;
}

/// Remove one highlight through the single-row route.
export async function removeReaderHighlight(path: string, id: string): Promise<boolean> {
  await shelf();
  const body = await readerRequest(`/v1/reader/highlights/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  const result = (body.result ?? {}) as Record<string, unknown>;
  const present = forgetHighlight(id, path);
  return result.removed === true || present;
}

/// Save or edit a note through the single-row route.
export async function saveReaderNote(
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
): Promise<Note> {
  await shelf();
  const body = await readerRequest("/v1/reader/notes", {
    method: "POST",
    body: JSON.stringify({
      id: note.id ?? "",
      book: path,
      chapter: note.chapter,
      block: note.block,
      start: note.start,
      end: Math.max(note.start, note.end),
      text: note.text,
      highlight: note.highlight ?? "",
    }),
  });
  const saved = noteOf(body.note, path);
  rememberNote(saved);
  return saved;
}

/// Remove one note through the single-row route.
export async function removeReaderNote(path: string, id: string): Promise<boolean> {
  await shelf();
  const body = await readerRequest(`/v1/reader/notes/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  const result = (body.result ?? {}) as Record<string, unknown>;
  const present = forgetNote(id, path);
  return result.removed === true || present;
}

/// Put a book in a collection through the single-row membership route.
export async function addReaderToCollection(path: string, collection: string): Promise<void> {
  const state = await shelf();
  const chosen = state.collections.find(
    (item) => item.id === collection || item.name === collection,
  );
  if (!chosen) {
    throw new Error("There is no such collection.");
  }
  await readerRequest(`/v1/reader/collections/${encodeURIComponent(chosen.id)}/books`, {
    method: "POST",
    body: JSON.stringify({ book: path, member: true }),
  });
  rememberMembership(chosen.id, path, true);
}
