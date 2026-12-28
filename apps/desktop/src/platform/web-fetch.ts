// Book and page fetching for the web shell: the Worker file fetch, the web
// page fetch, and the file picker. No shelf state lives here.

import { fetchedPageOf, needsWorkerBookFetch, workerEndpoint } from "../fetch-service";
import type { FetchedPage } from "../types";

const BOOK_LIMIT = 64 * 1024 * 1024;

function workerUrl(): string {
  return workerEndpoint();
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

async function readBookBytes(
  url: string,
  id: string | undefined,
  signal: AbortSignal,
  onProgress?: (received: number, total: number | null) => void,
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
      onProgress?.(received, stated > 0 ? stated : null);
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

export async function fetchBytes(
  url: string,
  id?: string,
  onProgress?: (received: number, total: number | null) => void,
): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 90_000);
  try {
    let address = url;
    for (let hop = 0; hop < 3; hop += 1) {
      const bytes = await readBookBytes(address, id, controller.signal, onProgress);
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

export function chooseFile(): Promise<File | null> {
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

export async function fetchFromWorker(url: string): Promise<Record<string, unknown>> {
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
        "The fetch service could not be reached. Check your connection. Store books and saved pages open on every device. Your own EPUB or PDF stays on the device where you opened it. Lumcroft needs a connection to open your shelf and save notes.",
      );
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchWebPage(raw: string): Promise<FetchedPage> {
  const url = normalizeUrl(raw);
  return fetchedPageOf(await fetchFromWorker(url));
}

export function finalWebUrl(fallback: string, document: { metadata: { source?: { url?: string } | null } }): string {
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
