// The one fetch Worker the browser screen calls. The build puts its address
// in `VITE_PAGEFOLD_FETCH_URL`; the public Worker is the fallback, so a local
// build and the window use the same service.

import type { Block, Document, FetchedPage } from "./types";

export const FETCH_WORKER_URL = "https://pagefold-fetch.artemsakhnyuk33.workers.dev";

/// True when a store book URL must go through the Worker because the book
/// site does not allow a browser to fetch it directly.
export function needsWorkerBookFetch(raw: string): boolean {
  let host: string;
  try {
    host = new URL(raw).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  return ["gutenberg.org", "gutenberg.net.au", "archive.org"].some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
}

export function workerEndpoint(): string {
  const env = (import.meta as { env?: Record<string, string> }).env;
  const configured = (env?.VITE_PAGEFOLD_FETCH_URL ?? "").trim().replace(/\/+$/, "");
  return configured || FETCH_WORKER_URL;
}

/** Read the fetch Worker's answer into the shape the browser screen uses. */
export function fetchedPageOf(payload: unknown): FetchedPage {
  if (!payload || typeof payload !== "object") {
    throw new Error("The fetch service sent an answer that could not be read.");
  }
  const raw = payload as Record<string, unknown>;
  const document = payload as Document;
  if (!Array.isArray(document.chapters)) {
    throw new Error("The fetch service sent an answer that could not be read.");
  }
  document.metadata = document.metadata ?? {
    title: null,
    author: null,
    language: null,
    source: null,
    cover: null,
  };
  document.metadata.read_via = document.metadata.read_via ?? "fetch service";
  const plain = Array.isArray(raw.plain) ? (raw.plain as Block[]) : [];
  const readerFound =
    typeof raw.reader_found === "boolean"
      ? raw.reader_found
      : document.chapters.some((chapter) => chapter.blocks.length > 0);
  return { document, readerFound, plain };
}
