// Shared helpers, constants and upload parsing for the publisher service.
//
// The routes live in publisher.ts and re-export these values.
// The role is read from Postgres on every request. A publisher sees only their
// own books and numbers; an admin sees every publisher. Readers are refused
// with the same 403 on every route here. Paid files and full text are served
// only through pagefold_publisher_access(), which checks a real paid purchase.

import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";
import { checkPdf, extractEpub } from "./upload-verify.ts";
import { sessionOwner } from "./auth.ts";
import { allowDaily, allowVisitor, positive } from "./limits.ts";
import type { LimitEnv, LimitKind } from "./limits.ts";
import {
  PAYMENTS_NOT_SET_UP,
  StripeError,
  createCheckoutSession,
  ensureStripeProduct,
  refundStripePayment,
  stripeConfigured,
  stripeWebhookConfigured,
} from "./stripe.ts";
import type { PublisherBookRow, StripeEnv } from "./stripe.ts";

export interface PublisherEnv extends StripeEnv, LimitEnv {}

/// The shared limit of one public storefront route. Refusals are plain 429s.
export async function publicLimit(
  request: Request,
  env: PublisherEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
  kind: Extract<LimitKind, "store" | "preview" | "cover" | "share">,
  perMinute: number,
  perHour: number,
  dailyCap: number,
): Promise<Response | null> {
  if (!(await allowVisitor(request, env, kind, perMinute, perHour, open))) {
    return json(429, { error: "Too many requests. Try again in a few minutes." }, cors);
  }
  if (!(await allowDaily(kind, dailyCap, open))) {
    return json(429, { error: "This service has reached its limit for today. Try again tomorrow." }, cors);
  }
  return null;
}

export const TERMS_VERSION = "2026-12-16";
// Distribution licence, version 2. Author Studio shows this plain wording
// before an author accepts it, and acceptance is stored once per version.
export const LICENCE_VERSION = "2026-12-28";
export const LICENCE_SENTENCE = "You keep the copyright in your book. You give Lumcroft a limited, non-exclusive licence to store, show, sell and deliver your book in the store while you list it. You can publish the book elsewhere at any time. Basic publishing is free.";
export const LICENCE_POINTS = [
  "Your rights stay with you. You keep the copyright in your book.",
  "You give Lumcroft a limited, non-exclusive licence to store, show, sell and deliver the book in the Lumcroft store while you list it.",
  "The licence is non-exclusive. You can publish the same book elsewhere, in any form, at any time.",
  "Basic publishing is free. Paid books share net revenue 50/50 as the publisher terms describe. Real payouts depend on a payment provider that can pay you.",
  "You can unpublish the book, export the book and its metadata, and ask for it to be removed. Buyers who paid keep access to what they bought.",
  "Lumcroft can hold or remove a book for rights, safety or abuse problems.",
];
export const LICENCE_TEXT = [
  "Lumcroft distribution licence, version 2 (28 December 2026)",
  "",
  "1. Your rights stay with you. You keep the copyright in your book.",
  "2. You give Lumcroft a limited, non-exclusive licence to store, show, sell and deliver your book in the Lumcroft store while you list it. This licence is only for running the Lumcroft store.",
  "3. The licence is non-exclusive. You can publish the same book elsewhere, in any form, at any time.",
  "4. Basic publishing is free. For a paid book, Lumcroft and you split net revenue 50/50 as the publisher terms describe. Real payouts depend on a payment provider that can pay you.",
  "5. You can unpublish your book, export your book and its metadata, and ask for it to be removed. Buyers who paid keep access to what they bought.",
  "6. Lumcroft can hold or remove a book for rights, safety or abuse problems.",
  "",
  "This is a plain summary of the distribution terms. It is not legal advice and does not replace the full terms.",
].join("\n");
export const TERMS_SENTENCE =
  "By publishing on Lumcroft you confirm that you own the book or control the rights to sell it. You allow Lumcroft to sell the book and deliver it to buyers. Lumcroft and the publisher split net revenue 50/50 each month. Lumcroft may remove a book or hold it from the store for rights or abuse problems.";
export const TERMS_POINTS = [
  "You own the book or have the right to sell it.",
  "Lumcroft may sell the book and deliver it to buyers.",
  "Net revenue after card fees and refunds is split 50/50 each month.",
  "Lumcroft may remove or hold a book for rights or abuse problems.",
];
export const MIN_PRICE_PENCE = 99;
export const MAX_PRICE_PENCE = 9999;
export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_COVER_BYTES = 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 3 * 1024 * 1024;
export const MAX_UPLOADS_PER_HOUR = 10;

export const ADMIN_ONLY = "This part of Lumcroft is for admins only.";
export const PUBLISHER_ONLY = "This part of Lumcroft is for publishers only.";

export const BOOK_META_COLUMNS = `id, publisher_id, title, author, description, language,
  categories, tags, format, file_name, file_size, file_sha256, word_count,
  price_pence, feedback_consent_reddit, status, reject_reason,
  stripe_product_id, stripe_price_id, share_code, submitted_at, reviewed_at, published_at,
  unpublished_at, created_at, updated_at, cover_data is not null as has_cover,
  validation_status, validation_note, extracted_at, sample_type, sample_percent, sample_mode, sample_chapter`;

export function json(status: number, body: unknown, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export function binary(
  status: number,
  bytes: Uint8Array,
  contentType: string,
  cors: Record<string, string>,
  extra: Record<string, string> = {},
): Response {
  const body = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(body).set(bytes);
  return new Response(body, {
    status,
    headers: {
      ...cors,
      "content-type": contentType,
      "content-length": String(bytes.byteLength),
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      ...extra,
    },
  });
}

export function bytesOfBase64(value: string): Uint8Array {
  const clean = value.replace(/\s+/g, "");
  const binaryText = atob(clean);
  const bytes = new Uint8Array(binaryText.length);
  for (let index = 0; index < binaryText.length; index += 1) {
    bytes[index] = binaryText.charCodeAt(index);
  }
  return bytes;
}

export function hexOf(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return hexOf(await crypto.subtle.digest("SHA-256", copy));
}

export async function sha256Text(value: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(value));
}

export function base64Size(value: string): number {
  const clean = value.replace(/\s+/g, "");
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 !== 0) {
    return -1;
  }
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return (clean.length / 4) * 3 - padding;
}

export function cleanText(value: unknown, max: number, keepLines = false): string {
  if (typeof value !== "string") return "";
  let text = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  text = keepLines ? text.replace(/\r\n?/g, "\n").trim() : text.replace(/\s+/g, " ").trim();
  return text.slice(0, max);
}

export function cleanList(value: unknown, maxItems: number, maxLen: number): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = cleanText(item, maxLen);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function safeFileName(raw: unknown, format: "epub" | "pdf"): string {
  const original = typeof raw === "string" ? raw : "";
  const base = original.split(/[\\/]/).pop() ?? "";
  let stem = base.replace(/\.[A-Za-z0-9]{1,8}$/, "");
  stem = stem
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/[^A-Za-z0-9._ -]+/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^\.+|\.+$/g, "")
    .trim()
    .slice(0, 100);
  if (!stem) stem = "book";
  return `${stem}.${format}`;
}

export function cleanLink(href: unknown): string | null {
  if (typeof href !== "string") return null;
  const trimmed = href.trim().slice(0, 1000);
  if (/^(https?:|mailto:)/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function cleanStyled(value: unknown, maxChars: number): { text: string; spans: unknown[] } {
  const held = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const text = cleanText(held.text, maxChars, true);
  const spans: unknown[] = [];
  if (Array.isArray(held.spans)) {
    for (const span of held.spans.slice(0, 2000)) {
      if (!span || typeof span !== "object") continue;
      const row = span as Record<string, unknown>;
      const start = Number(row.start);
      const end = Number(row.end);
      const style = (row.style && typeof row.style === "object" ? row.style : {}) as Record<string, unknown>;
      const kind = typeof style.kind === "string" ? style.kind : "";
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || end > text.length) {
        continue;
      }
      if (kind === "bold" || kind === "italic" || kind === "code") {
        spans.push({ start: Math.trunc(start), end: Math.trunc(end), style: { kind } });
      } else if (kind === "link") {
        const href = cleanLink(style.href);
        if (href) spans.push({ start: Math.trunc(start), end: Math.trunc(end), style: { kind, href } });
      }
    }
  }
  return { text, spans };
}

/// Keep only the text blocks a reader needs. Images, scripts and every other
/// block are dropped, so nothing from an upload can run in a page.
export function cleanBlocks(value: unknown, budget: { chars: number }): unknown[] {
  if (!Array.isArray(value)) return [];
  const out: unknown[] = [];
  for (const block of value.slice(0, 20000)) {
    if (!block || typeof block !== "object") continue;
    if (budget.chars <= 0) break;
    const row = block as Record<string, unknown>;
    const type = typeof row.type === "string" ? row.type : "";
    const textOf = (styled: unknown, max: number) => {
      const held = cleanStyled(styled, Math.min(max, budget.chars));
      budget.chars -= held.text.length;
      return held;
    };
    if (type === "heading") {
      const level = Number(row.level);
      const content = textOf(row.content, 1000);
      if (content.text) out.push({ type: "heading", level: Number.isFinite(level) ? Math.max(1, Math.min(6, Math.trunc(level))) : 2, content });
    } else if (type === "paragraph") {
      const content = textOf(row.content, 100000);
      if (content.text) out.push({ type: "paragraph", content });
    } else if (type === "quote") {
      const content = textOf(row.content, 100000);
      if (content.text) out.push({ type: "quote", content });
    } else if (type === "list") {
      const items: unknown[] = [];
      if (Array.isArray(row.items)) {
        for (const item of row.items.slice(0, 1000)) {
          const content = textOf(item, 10000);
          if (content.text) items.push(content);
        }
      }
      if (items.length > 0) out.push({ type: "list", ordered: row.ordered === true, items });
    } else if (type === "code") {
      const text = cleanText(row.text, Math.min(100000, budget.chars), true);
      budget.chars -= text.length;
      if (text) out.push({ type: "code", language: cleanText(row.language, 40) || null, text });
    } else if (type === "table") {
      const header: unknown[] = [];
      const rows: unknown[][] = [];
      if (Array.isArray(row.header)) {
        for (const cell of row.header.slice(0, 50)) {
          const content = textOf(cell, 2000);
          header.push(content);
        }
      }
      if (Array.isArray(row.rows)) {
        for (const cells of row.rows.slice(0, 2000)) {
          if (!Array.isArray(cells)) continue;
          rows.push(cells.slice(0, 50).map((cell) => textOf(cell, 2000)));
        }
      }
      if (header.length > 0 || rows.length > 0) out.push({ type: "table", header, rows });
    } else if (type === "footnote") {
      const content = textOf(row.content, 10000);
      if (content.text) out.push({ type: "footnote", label: cleanText(row.label, 40), content });
    } else if (type === "divider") {
      out.push({ type: "divider" });
    }
  }
  return out;
}

export function sanitizeDocument(raw: unknown, fallback: { title: string; author: string; language: string }): {
  document: Record<string, unknown>;
  words: number;
} | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "The book text could not be read from this file. Upload an EPUB or PDF with readable text." };
  }
  const doc = raw as Record<string, unknown>;
  if (!Array.isArray(doc.chapters)) {
    return { error: "The book text could not be read from this file. Upload an EPUB or PDF with readable text." };
  }
  const budget = { chars: 2_500_000 };
  const chapters: { title: string | null; blocks: unknown[] }[] = [];
  for (const chapter of doc.chapters.slice(0, 2000)) {
    if (!chapter || typeof chapter !== "object") continue;
    const row = chapter as Record<string, unknown>;
    const title = cleanText(row.title, 500) || null;
    const blocks = cleanBlocks(row.blocks, budget);
    if (blocks.length > 0 || title) chapters.push({ title, blocks });
    if (budget.chars <= 0) break;
  }
  const wordCount = countWords(chapters);
  if (wordCount <= 0) {
    return { error: "The book file has no readable text. A scanned PDF without a text layer cannot be published." };
  }
  return {
    document: {
      schema_version: 2,
      metadata: {
        title: fallback.title,
        author: fallback.author,
        language: fallback.language,
        source: { kind: "path", path: "pagefold:publisher" },
        cover: null,
      },
      chapters,
    },
    words: wordCount,
  };
}

export function plainWords(text: string): number {
  return text.split(/\s+/).filter((word) => word.length > 0).length;
}

export function styledWords(value: unknown): number {
  const held = (value && typeof value === "object" ? value : {}) as { text?: unknown };
  return typeof held.text === "string" ? plainWords(held.text) : 0;
}

export function blockWords(block: unknown): number {
  if (!block || typeof block !== "object") return 0;
  const row = block as Record<string, unknown>;
  switch (row.type) {
    case "heading":
    case "paragraph":
    case "quote":
    case "footnote":
      return styledWords(row.content);
    case "list":
      return Array.isArray(row.items) ? row.items.reduce((total: number, item) => total + styledWords(item), 0) : 0;
    case "code":
      return typeof row.text === "string" ? plainWords(row.text) : 0;
    case "table":
      return [
        ...(Array.isArray(row.header) ? row.header : []),
        ...(Array.isArray(row.rows) ? row.rows.flat() : []),
      ].reduce((total: number, cell) => total + styledWords(cell), 0);
    default:
      return 0;
  }
}

export function countWords(chapters: { blocks: unknown[] }[]): number {
  let total = 0;
  for (const chapter of chapters) {
    for (const block of chapter.blocks) total += blockWords(block);
  }
  return total;
}

export function truncateStyled(value: unknown, maxWords: number): { value: unknown; used: number } {
  const held = (value && typeof value === "object" ? value : {}) as { text?: unknown; spans?: unknown };
  const text = typeof held.text === "string" ? held.text : "";
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) {
    return { value: { text, spans: Array.isArray(held.spans) ? held.spans : [] }, used: words.length };
  }
  const cut = words.slice(0, Math.max(0, maxWords)).join(" ");
  const spans = Array.isArray(held.spans)
    ? (held.spans as { start?: number; end?: number }[])
        .filter((span) => Number(span.start) === 0 || typeof span.start !== "number")
        .map((span) => ({ ...span, end: Math.min(Number(span.end ?? 0), cut.length) }))
    : [];
  return { value: { text: cut, spans }, used: Math.max(0, maxWords) };
}

/// A small free preview: about 10% of the text, never more than half of it.
export function buildPreview(
  document: Record<string, unknown>,
  totalWords: number,
  percent = 10,
): Record<string, unknown> {
  const share = Math.max(1, Math.min(50, Math.round(percent))) / 100;
  const target = Math.max(1, Math.min(Math.ceil(totalWords * share), Math.max(1, Math.floor(totalWords * 0.5))));
  const sourceChapters = Array.isArray(document.chapters)
    ? (document.chapters as { title: string | null; blocks: unknown[] }[])
    : [];
  let used = 0;
  const chapters: { title: string | null; blocks: unknown[] }[] = [];
  for (const chapter of sourceChapters) {
    if (used >= target) break;
    const blocks: unknown[] = [];
    for (const block of chapter.blocks) {
      if (used >= target) break;
      const words = blockWords(block);
      if (words <= 0) {
        blocks.push(block);
        continue;
      }
      if (used + words > target) {
        const remaining = target - used;
        if (remaining > 0) {
          const row = block as Record<string, unknown>;
          if (row.type === "paragraph" || row.type === "quote" || row.type === "heading") {
            const cut = truncateStyled(row.content, remaining);
            used += cut.used;
            blocks.push({ ...row, content: cut.value });
          } else if (row.type === "list" && Array.isArray(row.items)) {
            const items: unknown[] = [];
            let left = remaining;
            for (const item of row.items) {
              if (left <= 0) break;
              const cut = truncateStyled(item, left);
              used += cut.used;
              left -= cut.used;
              items.push(cut.value);
            }
            if (items.length > 0) blocks.push({ ...row, items });
          } else if (row.type === "code" && typeof row.text === "string") {
            const cut = row.text.split(/\s+/).filter(Boolean).slice(0, remaining).join(" ");
            used += plainWords(cut);
            blocks.push({ ...row, text: cut });
          }
        }
        break;
      }
      blocks.push(block);
      used += words;
    }
    if (blocks.length > 0) chapters.push({ title: chapter.title, blocks });
  }
  return {
    chapters,
    words: used,
    total_words: totalWords,
    percent: totalWords > 0 ? Math.round((used / totalWords) * 100) : 0,
  };
}

export interface SampleChoice {
  sample_type: "none" | "percent" | "first_chapter";
  sample_percent: number;
}

/// Read the sample choice from a request. Old callers send none and get the
/// default short sample of 10 percent.
export function parseSample(body: Record<string, unknown>): SampleChoice | { error: string } {
  const rawType = typeof body.sample_type === "string" ? body.sample_type.trim().toLowerCase() : "";
  const sampleType = rawType === "" ? "percent" : rawType;
  if (sampleType !== "none" && sampleType !== "percent" && sampleType !== "first_chapter") {
    return { error: "Choose no sample, a short sample or the first chapter free." };
  }
  let percent = 10;
  if (body.sample_percent !== undefined && body.sample_percent !== null && body.sample_percent !== "") {
    const value = typeof body.sample_percent === "number" ? body.sample_percent : Number(body.sample_percent);
    if (!Number.isInteger(value)) {
      return { error: "Give the sample length as a whole percent." };
    }
    percent = value;
  }
  if (sampleType === "percent" && (percent < 1 || percent > 50)) {
    return { error: "A short sample must be between 1 and 50 percent of the book." };
  }
  return { sample_type: sampleType, sample_percent: percent };
}

/// Build the public preview from the stored book text for one sample choice.
export function samplePreview(
  document: Record<string, unknown>,
  totalWords: number,
  sampleType: string,
  percent: number,
): { preview: Record<string, unknown>; sampleChapter: string | null } {
  const chapters = Array.isArray(document.chapters)
    ? (document.chapters as { title: string | null; blocks: unknown[] }[])
    : [];
  if (sampleType === "none" || chapters.length === 0) {
    return { preview: { chapters: [], words: 0, total_words: totalWords, percent: 0 }, sampleChapter: null };
  }
  if (sampleType === "first_chapter") {
    const first = chapters[0]!;
    const words = countWords([first]);
    return {
      preview: {
        chapters: [first],
        words,
        total_words: totalWords,
        percent: totalWords > 0 ? Math.round((words / totalWords) * 100) : 0,
      },
      sampleChapter: first.title ?? null,
    };
  }
  const preview = buildPreview(document, totalWords, percent);
  return { preview, sampleChapter: chapters[0]?.title ?? null };
}

export function parsePrice(body: Record<string, unknown>): { pence: number } | { error: string } {
  const isFree = body.is_free === true || body.price_pence === 0 || body.price_pence === "0";
  if (isFree) {
    return { pence: 0 };
  }
  const raw = body.price_pence;
  const pence = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isInteger(pence)) {
    return { error: "Give a price in whole pence, or choose Free." };
  }
  if (pence < MIN_PRICE_PENCE || pence > MAX_PRICE_PENCE) {
    return { error: "A paid book must cost between £0.99 and £99.99." };
  }
  return { pence };
}

export interface FileInput {
  format: "epub" | "pdf";
  title: string;
  author: string;
  language: string;
  file_name: string;
  file_size: number;
  file_sha256: string;
  file_data: string;
  document_json: string;
  preview_json: string;
  word_count: number;
  validation_status: "pending" | "passed" | "failed";
  validation_note: string;
  sample_type: "none" | "percent" | "first_chapter";
  sample_percent: number;
  sample_mode: "none" | "server_extract" | "admin_review" | "legacy";
  sample_chapter: string | null;
}

export async function parseFileAndDocument(
  body: Record<string, unknown>,
  meta: { title: string; author: string; language: string },
): Promise<FileInput | { error: string }> {
  const rawFile = body.file_base64;
  if (typeof rawFile !== "string" || !rawFile.trim()) {
    return { error: "Choose an EPUB or PDF file for the book." };
  }
  const size = base64Size(rawFile);
  if (size < 0) {
    return { error: "The book file could not be read. Choose an EPUB or PDF file again." };
  }
  if (size <= 0) {
    return { error: "The book file is empty." };
  }
  if (size > MAX_FILE_BYTES) {
    return { error: "That book file is larger than 16 MB. Choose a smaller file." };
  }
  let bytes: Uint8Array;
  try {
    bytes = bytesOfBase64(rawFile);
  } catch {
    return { error: "The book file could not be read. Choose an EPUB or PDF file again." };
  }
  const isPdf = bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  const format: "epub" | "pdf" | null = isPdf ? "pdf" : isZip ? "epub" : null;
  if (!format) {
    return { error: "Only EPUB and PDF files can be uploaded." };
  }
  const givenName = typeof body.file_name === "string" ? body.file_name.toLowerCase() : "";
  if (givenName && !givenName.endsWith(`.${format}`)) {
    return { error: "The file name does not match the file contents. Upload an EPUB or PDF file." };
  }
  // The uploaded file decides the text. For an EPUB the server opens the
  // file and ignores body.document completely. A PDF is checked here and its
  // text comes from the browser parser until an admin confirms it, so it stays
  // pending and cannot be approved as verified without that review.
  const sample = parseSample(body);
  if ("error" in sample) {
    return { error: sample.error };
  }
  let rawDoc: unknown;
  let validationStatus: "pending" | "passed" | "failed";
  let validationNote: string;
  let fileMeta: { title?: string; author?: string; language?: string } = {};
  let extractedSampleChapter: string | null = null;
  if (format === "epub") {
    const checked = await extractEpub(bytes, meta);
    if (!checked.ok) {
      return { error: checked.note };
    }
    rawDoc = checked.document;
    validationStatus = "passed";
    validationNote = checked.note;
    fileMeta = checked.metadata;
    extractedSampleChapter = checked.sampleChapter;
  } else {
    const checked = checkPdf(bytes);
    if (!checked.ok) {
      return { error: checked.note };
    }
    rawDoc = body.document;
    validationStatus = "pending";
    validationNote = checked.note;
    fileMeta = checked.metadata;
  }
  // Title and author come from the file metadata when the file carries them.
  const effective = {
    title: fileMeta.title ?? meta.title,
    author: fileMeta.author ?? meta.author,
    language: fileMeta.language ?? meta.language,
  };
  const cleaned = sanitizeDocument(rawDoc, effective);
  if ("error" in cleaned) {
    return cleaned;
  }
  const documentJson = JSON.stringify(cleaned.document);
  if (documentJson.length > MAX_DOCUMENT_BYTES) {
    return { error: "The book text is too large to publish here. Choose a smaller book." };
  }
  const built = samplePreview(cleaned.document, cleaned.words, sample.sample_type, sample.sample_percent);
  const sampleMode = sample.sample_type === "none"
    ? "none"
    : format === "epub"
      ? "server_extract"
      : "admin_review";
  const sampleChapter = built.sampleChapter ?? extractedSampleChapter;
  return {
    format,
    title: effective.title,
    author: effective.author,
    language: effective.language,
    file_name: safeFileName(body.file_name ?? `book.${format}`, format),
    file_size: bytes.byteLength,
    file_sha256: await sha256HexBytes(bytes),
    file_data: rawFile.replace(/\s+/g, ""),
    document_json: documentJson,
    preview_json: JSON.stringify(built.preview),
    word_count: cleaned.words,
    validation_status: validationStatus,
    validation_note: validationNote.slice(0, 500),
    sample_type: sample.sample_type,
    sample_percent: sample.sample_percent,
    sample_mode: sampleMode,
    sample_chapter: sampleChapter ? sampleChapter.slice(0, 200) : null,
  };
}

export interface CoverInput {
  cover_type: string | null;
  cover_data: string | null;
}

export function parseCover(body: Record<string, unknown>, required: boolean): CoverInput | { error: string } | undefined {
  if (!Object.prototype.hasOwnProperty.call(body, "cover")) {
    return required ? undefined : undefined;
  }
  const raw = body.cover;
  if (raw === null || raw === undefined) {
    return { cover_type: null, cover_data: null };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "The cover image could not be read." };
  }
  const row = raw as Record<string, unknown>;
  const type = typeof row.type === "string" ? row.type.toLowerCase() : "";
  const allowed = ["image/jpeg", "image/png", "image/webp"];
  if (!allowed.includes(type)) {
    return { error: "A cover must be a JPEG, PNG or WebP image." };
  }
  const data = typeof row.data_base64 === "string" ? row.data_base64.replace(/\s+/g, "") : "";
  const size = base64Size(data);
  if (size <= 0) {
    return { error: "The cover image is empty." };
  }
  if (size > MAX_COVER_BYTES) {
    return { error: "That cover image is larger than 1 MB. Choose a smaller image." };
  }
  let bytes: Uint8Array;
  try {
    bytes = bytesOfBase64(data);
  } catch {
    return { error: "The cover image could not be read." };
  }
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const webp = bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  const matches = (type === "image/jpeg" && jpeg) || (type === "image/png" && png) || (type === "image/webp" && webp);
  if (!matches) {
    return { error: "The cover image does not match its file type." };
  }
  return { cover_type: type, cover_data: data };
}

export async function readObject(request: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const stated = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(stated) && stated > maxBytes) {
    throw new BodyError(413, "That upload is too large.");
  }
  const raw = await request.text();
  if (raw.length > maxBytes) {
    throw new BodyError(413, "That upload is too large.");
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new BodyError(400, "That request is not JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BodyError(400, "That request must be a JSON object.");
  }
  return value as Record<string, unknown>;
}

export class BodyError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function countUpload(db: Db, owner: string): Promise<boolean> {
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  try {
    const rows = await db.run(null, [
      {
        text: `insert into auth_tries (bucket, window_start, used) values ($1, $2, 1)
               on conflict (bucket, window_start) do update set used = auth_tries.used + 1
               returning used`,
        values: [`upload:user:${owner}`, hourStart],
      },
      { text: "delete from auth_tries where window_start < $1", values: [hourStart - 2 * 3_600_000] },
    ]);
    return Number(rows[0]?.[0]?.used ?? 0) <= MAX_UPLOADS_PER_HOUR;
  } catch {
    return true;
  }
}

/// Decode one path segment, or null when the percent-encoding is broken.
export function decodePart(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function parseRow(rows: Record<string, unknown>[][], index = 0, field = "book"): unknown {
  const held = rows[index]?.[0]?.[field];
  if (typeof held === "string") {
    try {
      return JSON.parse(held);
    } catch {
      return held;
    }
  }
  return held ?? null;
}

export function cleanMonth(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(trimmed)) {
    throw new BodyError(400, "Give a month such as 2026-12.");
  }
  return trimmed;
}

export function cleanDay(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) {
    throw new BodyError(400, "Give a date such as 2026-12-16.");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new BodyError(400, "Give a real date such as 2026-12-16.");
  }
  return trimmed;
}

export function databaseStatus(error: unknown, cors: Record<string, string>): Response {
  const failure = asDbError(error);
  if (failure.code === "42501") return json(403, { error: PUBLISHER_ONLY }, cors);
  if (failure.code === "28000") return json(401, { error: "Sign in to use your shelf." }, cors);
  if (failure.code === "P0002") return json(404, { error: "That book or purchase was not found." }, cors);
  if (failure.code === "P0001") return json(409, { error: failure.message || "That action conflicts with the current state." }, cors);
  if (failure.code === "22007") return json(400, { error: "Give a real month or date." }, cors);
  if (failure.code === "22023" || failure.code.startsWith("22")) {
    return json(400, { error: failure.message || "That request has a value Lumcroft cannot keep." }, cors);
  }
  console.error("pagefold publisher database error", failure.code, failure.message);
  return json(500, { error: "The publisher service answered with an error. Try again." }, cors);
}

export async function profileOf(db: Db, owner: string): Promise<Record<string, unknown>> {
  const rows = await db.run(owner, [{ text: "select pagefold_publisher_profile() as profile" }]);
  return (parseRow(rows, 0, "profile") as Record<string, unknown>) ?? {};
}

/// Add each book's share code and share link to a dashboard answer. The
/// dashboard function stays unchanged; the codes come from the same table.
export async function withShareCodes(
  db: Db,
  owner: string,
  dashboard: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const books = Array.isArray(dashboard.books)
    ? (dashboard.books as Record<string, unknown>[])
    : [];
  if (books.length === 0) {
    return dashboard;
  }
  try {
    const rows = await db.run(owner, [
      {
        text: `select coalesce(jsonb_object_agg(id, share_code), '{}'::jsonb) as codes
               from pagefold_publisher_books
               where share_code is not null
                 and (publisher_id = auth.user_id() or pagefold_is_admin())`,
      },
    ]);
    const codes = (parseRow(rows, 0, "codes") as Record<string, string> | null) ?? {};
    const merged = books.map((book) => {
      const code = typeof codes[String(book.id)] === "string" ? codes[String(book.id)] : null;
      return {
        ...book,
        share_code: code,
        share_url: code ? `/b/${code}` : null,
      };
    });
    return { ...dashboard, books: merged };
  } catch {
    return dashboard;
  }
}

export async function isAdmin(db: Db, owner: string): Promise<boolean> {
  const rows = await db.run(owner, [{ text: "select pagefold_is_admin() as ok" }]);
  return rows[0]?.[0]?.ok === true;
}
