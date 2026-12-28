// Small pure helpers of the web API: names, paths, word counts and the
// appearance shape. They hold no network or shelf state.

import type { Appearance, Block, CatalogBook, Document, StyledText } from "../types";
import type { WebShelf } from "./web-shelf";
import { fileName } from "./web-shelf";

export function now(): number {
  return Math.floor(Date.now() / 1000);
}

export function textClean(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function extension(path: string): string {
  const clean = fileName(path.split("?")[0] ?? path);
  const dot = clean.lastIndexOf(".");
  return dot === -1 ? "book" : clean.slice(dot + 1).toLowerCase();
}

export function platformName(): string {
  const agent = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(agent)) {
    return "ios";
  }
  if (/Android/i.test(agent)) {
    return "android";
  }
  return "web";
}

export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("The web address is empty.");
  }
  const full = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(full);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Lumcroft can fetch only http and https addresses.");
  }
  return parsed.href;
}

export function storePath(book: CatalogBook): string {
  const ending =
    book.source === "publisher" && (book.format === "pdf" || book.format === "epub")
      ? book.format
      : /\.pdf(?:\?|$)/i.test(book.download_url)
        ? "pdf"
        : "epub";
  return `store:${book.id}.${ending}`;
}

export function isPdfFile(name: string): boolean {
  return name.toLowerCase().split("?")[0]!.endsWith(".pdf");
}

export function stemOf(name: string): string {
  const clean = fileName(name);
  const dot = clean.lastIndexOf(".");
  return dot > 0 ? clean.slice(0, dot) : clean;
}

export function localPath(file: File): string {
  return `local:${file.name}`;
}

export function plainWords(text: string): number {
  return text.split(/\s+/).filter((word) => word.length > 0).length;
}

export function styledWords(text: StyledText): number {
  return plainWords(text.text);
}

export function blockWords(block: Block): number {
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

export function chapterWords(document: Document): number[] {
  return document.chapters.map((chapter) =>
    chapter.blocks.reduce((total, block) => total + blockWords(block), 0),
  );
}

export function titleOf(document: Document, index: number): string {
  return document.chapters[index]?.title ?? `Chapter ${index + 1}`;
}

export function appearanceOf(state: WebShelf): Appearance {
  return {
    theme: state.theme,
    name: state.name,
    shelf_path: "Your Lumcroft account",
    storage: {
      mode: "database",
      place: "Your Lumcroft account",
      reason: null,
    },
    storage_sentence: "Your account keeps your shelf and your reading, and syncs them between your devices.",
  };
}
