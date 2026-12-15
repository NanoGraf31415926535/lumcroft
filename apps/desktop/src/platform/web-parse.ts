// EPUB parsing in the browser, through the Rust parser in WebAssembly.
//
// The module is `crates/pagefold-wasm`. It builds `pagefold_wasm.js` and
// `pagefold_wasm_bg.wasm` into `public/wasm` before the web bundle is built.
// It is fetched the first time a book is opened, not on the first page load.

import {
  PDF_BROKEN_MESSAGE,
  PDF_LOCKED_MESSAGE,
  reflowPdf,
  type PdfPageInput,
  type PdfTextItem,
} from "../pdf-text";
import { THEMES } from "../theme";
import type { Document } from "../types";

interface WasmModule {
  default: (input?: string | URL | Request | Response | BufferSource) => Promise<unknown>;
  parse_epub: (bytes: Uint8Array) => string;
}

const MAX_INPUT_BYTES = 64 * 1024 * 1024;

let loading: Promise<WasmModule> | null = null;

function load(): Promise<WasmModule> {
  loading ??= (async () => {
    const moduleUrl = new URL("wasm/pagefold_wasm.js", document.baseURI).href;
    const module = (await import(/* @vite-ignore */ moduleUrl)) as WasmModule;
    await module.default();
    return module;
  })();
  return loading;
}

/** Parse one EPUB with the same Rust parser that the desktop app uses. */
export async function parseEpub(bytes: Uint8Array): Promise<Document> {
  if (bytes.byteLength > MAX_INPUT_BYTES) {
    throw new Error("This file is larger than 64 MB, so it was not opened.");
  }
  const module = await load();
  const json = module.parse_epub(bytes);
  return JSON.parse(json) as Document;
}


interface PdfJsTextItem {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  fontName?: string;
  hasEOL?: boolean;
}

interface PdfJsMetadata {
  info?: { Title?: unknown; Author?: unknown; Language?: unknown };
  metadata?: { get?: (name: string) => unknown } | null;
}

function asText(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (Array.isArray(value)) {
    const first = value.find((part) => typeof part === "string" && part.trim());
    return typeof first === "string" ? first.trim() : null;
  }
  return null;
}

/// The catalog /Lang entry is not part of PDF.js metadata, so read the common
/// uncompressed catalog form from the bytes when no XMP language is present.
function catalogLanguage(bytes: Uint8Array): string | null {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 256 * 1024)));
  const literal = /\/Lang\s*\(([^)]{1,40})\)/.exec(head);
  if (literal?.[1]) {
    const value = literal[1].trim();
    if (value) return value;
  }
  const hex = /\/Lang\s*<([0-9A-Fa-f\s]{2,100})>/.exec(head);
  if (hex?.[1]) {
    const clean = hex[1].replace(/\s+/g, "");
    let out = "";
    for (let index = 0; index + 1 < clean.length; index += 2) {
      const code = Number.parseInt(clean.slice(index, index + 2), 16);
      if (Number.isFinite(code) && code >= 32 && code < 127) out += String.fromCharCode(code);
    }
    return out || null;
  }
  return null;
}

/// Parse a PDF in the browser: PDF.js reads the text layer and metadata, and
/// the same reflow rules as the Rust parser build the book.
export async function parsePdf(bytes: Uint8Array, fallbackTitle: string | null = null): Promise<Document> {
  if (bytes.byteLength > MAX_INPUT_BYTES) {
    throw new Error("This file is larger than 64 MB, so it was not opened.");
  }
  if (bytes.byteLength < 5 || !new TextDecoder("latin1").decode(bytes.subarray(0, 5)).startsWith("%PDF-")) {
    throw new Error(PDF_BROKEN_MESSAGE);
  }
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({
      data: bytes.slice(),
      useWorkerFetch: false,
    }).promise;
    try {
      const pages: PdfPageInput[] = [];
      for (let index = 1; index <= doc.numPages; index += 1) {
        const page = await doc.getPage(index);
        const viewport = page.getViewport({ scale: 1 });
        const content = await page.getTextContent();
        const items: PdfTextItem[] = [];
        for (const raw of content.items) {
          const item = raw as PdfJsTextItem;
          if (typeof item.str !== "string" || !Array.isArray(item.transform)) continue;
          items.push({
            str: item.str,
            transform: item.transform,
            width: typeof item.width === "number" ? item.width : 0,
            height: typeof item.height === "number" ? item.height : 0,
            fontName: item.fontName,
            hasEOL: item.hasEOL,
          });
        }
        pages.push({ width: viewport.width, height: viewport.height, items });
        page.cleanup();
      }
      const meta = (await doc.getMetadata().catch(() => ({}))) as PdfJsMetadata;
      const info = meta.info ?? {};
      const xmpLanguage = asText(meta.metadata?.get?.("dc:language"));
      const language = asText(info.Language) ?? xmpLanguage ?? catalogLanguage(bytes);
      const book = reflowPdf(
        pages,
        {
          title: asText(info.Title),
          author: asText(info.Author),
          language,
          pageCount: doc.numPages,
        },
        fallbackTitle,
      );
      // A scan has no text lines for an SVG cover, so draw its first page as a
      // cover when the browser has a canvas. A real window always does.
      if (!book.metadata.cover && typeof globalThis.window !== "undefined" && typeof globalThis.document?.createElement === "function") {
        try {
          const first = await doc.getPage(1);
          const viewport = first.getViewport({ scale: 0.4 });
          const canvas = globalThis.document.createElement("canvas");
          canvas.width = Math.max(1, Math.floor(viewport.width));
          canvas.height = Math.max(1, Math.floor(viewport.height));
          const context = canvas.getContext("2d");
          if (context) {
            const light = THEMES.find((theme) => theme.base === "light")?.colors ?? THEMES[0]!.colors;
            context.save();
            context.fillStyle = light.page;
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.restore();
            await first.render({ canvas, canvasContext: context, viewport }).promise;
            const url = canvas.toDataURL("image/jpeg", 0.82);
            const base64 = url.split(",")[1];
            if (base64) {
              book.metadata.cover = {
                src: "pdf-cover.jpg",
                alt: book.metadata.title,
                media_type: "image/jpeg",
                data_base64: base64,
              };
            }
          }
          first.cleanup();
        } catch {
          // The scan message and original pages still work without a cover.
        }
      }
      return book;
    } finally {
      await doc.loadingTask.destroy().catch(() => undefined);
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    const text = error instanceof Error ? error.message : String(error);
    if (/larger than 64 MB/i.test(text)) throw error;
    if (name === "PasswordException" || /password|encrypt/i.test(`${name} ${text}`)) {
      throw new Error(PDF_LOCKED_MESSAGE);
    }
    throw new Error(PDF_BROKEN_MESSAGE);
  }
}
