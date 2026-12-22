// Publisher books: upload drafts, moderation, the store, paid checkout and the
// publisher/admin dashboards.
//
// The role is read from Postgres on every request. A publisher sees only their
// own books and numbers; an admin sees every publisher. Readers are refused
// with the same 403 on every route here. Paid files and full text are served
// only through pagefold_publisher_access(), which checks a real paid purchase.

import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";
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
async function publicLimit(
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
export const TERMS_SENTENCE =
  "By publishing on Pagefold you confirm that you own the book or control the rights to sell it. You allow Pagefold to sell the book and deliver it to buyers. Pagefold and the publisher split net revenue 50/50 each month. Pagefold may remove a book or hold it from the store for rights or abuse problems.";
export const TERMS_POINTS = [
  "You own the book or have the right to sell it.",
  "Pagefold may sell the book and deliver it to buyers.",
  "Net revenue after card fees and refunds is split 50/50 each month.",
  "Pagefold may remove or hold a book for rights or abuse problems.",
];
export const MIN_PRICE_PENCE = 99;
export const MAX_PRICE_PENCE = 9999;
export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_COVER_BYTES = 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 3 * 1024 * 1024;
export const MAX_UPLOADS_PER_HOUR = 10;

const ADMIN_ONLY = "This part of Pagefold is for admins only.";
const PUBLISHER_ONLY = "This part of Pagefold is for publishers only.";

const BOOK_META_COLUMNS = `id, publisher_id, title, author, description, language,
  categories, tags, format, file_name, file_size, file_sha256, word_count,
  price_pence, feedback_consent_reddit, status, reject_reason,
  stripe_product_id, stripe_price_id, share_code, submitted_at, reviewed_at, published_at,
  unpublished_at, created_at, updated_at, cover_data is not null as has_cover`;

function json(status: number, body: unknown, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function binary(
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

function bytesOfBase64(value: string): Uint8Array {
  const clean = value.replace(/\s+/g, "");
  const binaryText = atob(clean);
  const bytes = new Uint8Array(binaryText.length);
  for (let index = 0; index < binaryText.length; index += 1) {
    bytes[index] = binaryText.charCodeAt(index);
  }
  return bytes;
}

function hexOf(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return hexOf(await crypto.subtle.digest("SHA-256", copy));
}

function base64Size(value: string): number {
  const clean = value.replace(/\s+/g, "");
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 !== 0) {
    return -1;
  }
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return (clean.length / 4) * 3 - padding;
}

function cleanText(value: unknown, max: number, keepLines = false): string {
  if (typeof value !== "string") return "";
  let text = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  text = keepLines ? text.replace(/\r\n?/g, "\n").trim() : text.replace(/\s+/g, " ").trim();
  return text.slice(0, max);
}

function cleanList(value: unknown, maxItems: number, maxLen: number): string[] {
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

function safeFileName(raw: unknown, format: "epub" | "pdf"): string {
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

function cleanLink(href: unknown): string | null {
  if (typeof href !== "string") return null;
  const trimmed = href.trim().slice(0, 1000);
  if (/^(https?:|mailto:)/i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function cleanStyled(value: unknown, maxChars: number): { text: string; spans: unknown[] } {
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
function cleanBlocks(value: unknown, budget: { chars: number }): unknown[] {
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

function sanitizeDocument(raw: unknown, fallback: { title: string; author: string; language: string }): {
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

function plainWords(text: string): number {
  return text.split(/\s+/).filter((word) => word.length > 0).length;
}

function styledWords(value: unknown): number {
  const held = (value && typeof value === "object" ? value : {}) as { text?: unknown };
  return typeof held.text === "string" ? plainWords(held.text) : 0;
}

function blockWords(block: unknown): number {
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

function countWords(chapters: { blocks: unknown[] }[]): number {
  let total = 0;
  for (const chapter of chapters) {
    for (const block of chapter.blocks) total += blockWords(block);
  }
  return total;
}

function truncateStyled(value: unknown, maxWords: number): { value: unknown; used: number } {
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
function buildPreview(document: Record<string, unknown>, totalWords: number): Record<string, unknown> {
  const target = Math.max(1, Math.min(Math.ceil(totalWords * 0.1), Math.max(1, Math.floor(totalWords * 0.5))));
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

function parsePrice(body: Record<string, unknown>): { pence: number } | { error: string } {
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

interface FileInput {
  format: "epub" | "pdf";
  file_name: string;
  file_size: number;
  file_sha256: string;
  file_data: string;
  document_json: string;
  preview_json: string;
  word_count: number;
}

async function parseFileAndDocument(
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
  const rawDoc = body.document;
  const cleaned = sanitizeDocument(rawDoc, meta);
  if ("error" in cleaned) {
    return cleaned;
  }
  const documentJson = JSON.stringify(cleaned.document);
  if (documentJson.length > MAX_DOCUMENT_BYTES) {
    return { error: "The book text is too large to publish here. Choose a smaller book." };
  }
  const preview = buildPreview(cleaned.document, cleaned.words);
  return {
    format,
    file_name: safeFileName(body.file_name ?? `book.${format}`, format),
    file_size: bytes.byteLength,
    file_sha256: await sha256HexBytes(bytes),
    file_data: rawFile.replace(/\s+/g, ""),
    document_json: documentJson,
    preview_json: JSON.stringify(preview),
    word_count: cleaned.words,
  };
}

interface CoverInput {
  cover_type: string | null;
  cover_data: string | null;
}

function parseCover(body: Record<string, unknown>, required: boolean): CoverInput | { error: string } | undefined {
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

async function readObject(request: Request, maxBytes: number): Promise<Record<string, unknown>> {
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

class BodyError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function countUpload(db: Db, owner: string): Promise<boolean> {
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
function decodePart(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function parseRow(rows: Record<string, unknown>[][], index = 0, field = "book"): unknown {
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

function cleanMonth(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(trimmed)) {
    throw new BodyError(400, "Give a month such as 2026-12.");
  }
  return trimmed;
}

function cleanDay(value: string | null): string | null {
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

function databaseStatus(error: unknown, cors: Record<string, string>): Response {
  const failure = asDbError(error);
  if (failure.code === "42501") return json(403, { error: PUBLISHER_ONLY }, cors);
  if (failure.code === "28000") return json(401, { error: "Sign in to use your shelf." }, cors);
  if (failure.code === "P0002") return json(404, { error: "That book or purchase was not found." }, cors);
  if (failure.code === "P0001") return json(409, { error: failure.message || "That action conflicts with the current state." }, cors);
  if (failure.code === "22007") return json(400, { error: "Give a real month or date." }, cors);
  if (failure.code === "22023" || failure.code.startsWith("22")) {
    return json(400, { error: failure.message || "That request has a value Pagefold cannot keep." }, cors);
  }
  console.error("pagefold publisher database error", failure.code, failure.message);
  return json(500, { error: "The publisher service answered with an error. Try again." }, cors);
}

async function profileOf(db: Db, owner: string): Promise<Record<string, unknown>> {
  const rows = await db.run(owner, [{ text: "select pagefold_publisher_profile() as profile" }]);
  return (parseRow(rows, 0, "profile") as Record<string, unknown>) ?? {};
}

/// Add each book's share code and share link to a dashboard answer. The
/// dashboard function stays unchanged; the codes come from the same table.
async function withShareCodes(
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

async function isAdmin(db: Db, owner: string): Promise<boolean> {
  const rows = await db.run(owner, [{ text: "select pagefold_is_admin() as ok" }]);
  return rows[0]?.[0]?.ok === true;
}

/// Routes that the storefront needs without a sign in: list, details, cover,
/// preview, the gated file and content, preview-read tracking and checkout.
export async function handleStorePublic(
  request: Request,
  path: string,
  env: PublisherEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response | null> {
  if (path === "/v1/store/books") {
    if (request.method !== "GET") {
      return json(405, { error: "The store list is read with GET." }, cors);
    }
    const limited = await publicLimit(
      request,
      env,
      cors,
      open,
      "store",
      positive(env.STORE_RATE_PER_MINUTE, 120),
      positive(env.STORE_RATE_PER_HOUR, 1200),
      positive(env.STORE_DAILY_CAP, 20000),
    );
    if (limited) return limited;
    try {
      const db = await open();
      const rows = await db.run(null, [{ text: "select pagefold_store_books() as books" }]);
      return json(200, { books: parseRow(rows, 0, "books") ?? [] }, cors);
    } catch (error) {
      const failure = asDbError(error);
      if (failure.code === "42P01" || failure.code === "42883") {
        return json(200, { books: [] }, cors);
      }
      return databaseStatus(error, cors);
    }
  }
  const match = /^\/v1\/store\/books\/([^/]+)(?:\/(cover|file|content|preview|checkout|preview-read))?$/.exec(path);
  if (!match) {
    return path.startsWith("/v1/store/") ? json(404, { error: "There is no such store address." }, cors) : null;
  }
  const id = decodePart(match[1] ?? "");
  if (id === null) {
    return json(400, { error: "That book id is not valid." }, cors);
  }
  const action = match[2] ?? "";
  const method = request.method;
  if (action === "" || action === "preview" || action === "cover") {
    const limited =
      action === "cover"
        ? await publicLimit(
            request,
            env,
            cors,
            open,
            "cover",
            positive(env.COVER_RATE_PER_MINUTE, 120),
            positive(env.COVER_RATE_PER_HOUR, 1200),
            positive(env.COVER_DAILY_CAP, 20000),
          )
        : action === "preview"
          ? await publicLimit(
              request,
              env,
              cors,
              open,
              "preview",
              positive(env.PREVIEW_RATE_PER_MINUTE, 120),
              positive(env.PREVIEW_RATE_PER_HOUR, 1200),
              positive(env.PREVIEW_DAILY_CAP, 20000),
            )
          : await publicLimit(
              request,
              env,
              cors,
              open,
              "store",
              positive(env.STORE_RATE_PER_MINUTE, 120),
              positive(env.STORE_RATE_PER_HOUR, 1200),
              positive(env.STORE_DAILY_CAP, 20000),
            );
    if (limited) return limited;
  }
  try {
    const db = await open();
    const owner = await sessionOwner(request, open);

    if (action === "" || action === "preview") {
      if (method !== "GET") return json(405, { error: "A book page is read with GET." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_store_book($1) as book", values: [id] },
      ]);
      const book = parseRow(rows, 0, "book") as Record<string, unknown> | null;
      if (!book) {
        return json(404, { error: "This book is not in the store." }, cors);
      }
      if (action === "preview") {
        return json(200, { book_id: id, preview: book.preview ?? null }, cors);
      }
      return json(200, { book, owned: book.owned === true }, cors);
    }

    if (action === "cover") {
      if (method !== "GET") return json(405, { error: "A cover is read with GET." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_publisher_cover($1) as cover", values: [id] },
      ]);
      const cover = parseRow(rows, 0, "cover") as { cover_type?: string; cover_data?: string } | null;
      if (!cover || typeof cover.cover_data !== "string") {
        return json(404, { error: "This book has no cover image." }, cors);
      }
      const bytes = bytesOfBase64(cover.cover_data);
      return binary(200, bytes, cover.cover_type || "image/jpeg", cors, {
        "cache-control": "public, max-age=300",
      });
    }

    if (action === "file") {
      if (method !== "GET") return json(405, { error: "A book file is read with GET." }, cors);
      const accessRows = await db.run(owner, [
        { text: "select pagefold_publisher_access($1) as access", values: [id] },
      ]);
      const access = String(accessRows[0]?.[0]?.access ?? "missing");
      if (access === "missing" || access === "none") {
        return json(404, { error: "This book is not in the store." }, cors);
      }
      if (access !== "full") {
        return json(403, {
          error: "Buy this book before reading or downloading its file.",
          locked: true,
        }, cors);
      }
      const rows = await db.run(owner, [
        { text: "select pagefold_publisher_file($1) as file", values: [id] },
      ]);
      const file = parseRow(rows, 0, "file") as { format?: string; file_data?: string; file_name?: string } | null;
      if (!file || typeof file.file_data !== "string") {
        return json(403, { error: "This book file is not available.", locked: true }, cors);
      }
      const bytes = bytesOfBase64(file.file_data);
      const type = file.format === "pdf" ? "application/pdf" : "application/epub+zip";
      const name = (file.file_name ?? `book.${file.format ?? "epub"}`).replace(/["\\\r\n]/g, "_");
      return binary(200, bytes, type, cors, {
        "content-disposition": `attachment; filename="${name}"`,
      });
    }

    if (action === "content") {
      if (method !== "GET") return json(405, { error: "Book text is read with GET." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_publisher_content($1) as content", values: [id] },
      ]);
      const content = parseRow(rows, 0, "content") as Record<string, unknown> | null;
      if (!content) {
        const accessRows = await db.run(owner, [
          { text: "select pagefold_publisher_access($1) as access", values: [id] },
        ]);
        const access = String(accessRows[0]?.[0]?.access ?? "missing");
        if (access === "missing" || access === "none") {
          return json(404, { error: "This book is not in the store." }, cors);
        }
        return json(403, { error: "This book is not available.", locked: true }, cors);
      }
      return json(200, content, cors);
    }

    if (action === "preview-read") {
      if (method !== "POST") return json(405, { error: "A preview read is recorded with POST." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_publisher_events_track($1, 'preview') as tracked", values: [id] },
      ]);
      return json(200, parseRow(rows, 0, "tracked") ?? { tracked: false }, cors);
    }

    if (action === "checkout") {
      if (method !== "POST") return json(405, { error: "A checkout is started with POST." }, cors);
      if (!owner) return json(401, { error: "Sign in to buy a book." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_publisher_checkout_book($1) as book", values: [id] },
      ]);
      const book = parseRow(rows, 0, "book") as
        | (PublisherBookRow & { publisher_email?: string })
        | null;
      if (!book) return json(404, { error: "This book is not in the store." }, cors);
      if (book.status !== "approved") {
        return json(409, { error: "This book is not on sale right now." }, cors);
      }
      if (book.price_pence <= 0) {
        return json(400, { error: "This book is free. Add it to your shelf instead." }, cors);
      }
      const ownedRows = await db.run(owner, [
        { text: "select pagefold_purchase_has($1) as owned", values: [id] },
      ]);
      if (ownedRows[0]?.[0]?.owned === true) {
        return json(409, { error: "You already own this book.", already_owned: true }, cors);
      }
      if (!stripeConfigured(env)) {
        return json(503, { error: PAYMENTS_NOT_SET_UP, payments: "unset" }, cors);
      }
      const buyerRows = await db.run(owner, [
        { text: "select email from auth_credentials where user_id = auth.user_id()" },
      ]);
      const buyerEmail = String(buyerRows[0]?.[0]?.email ?? "");
      const purchaseId = `pur_${hexOf(crypto.getRandomValues(new Uint8Array(12)))}`;
      const origin =
        (env.PAGEFOLD_ALLOWED_ORIGIN ?? "").trim() ||
        request.headers.get("origin") ||
        "https://pagefold-23p.pages.dev";
      let stripe;
      try {
        stripe = await ensureStripeProduct(db, owner, book, env);
        const session = await createCheckoutSession(env, {
          priceId: stripe.price_id,
          bookId: book.id,
          buyerId: owner,
          publisherId: book.publisher_id,
          purchaseId,
          buyerEmail,
          siteOrigin: origin,
        });
        try {
          await db.run(owner, [
            {
              text: "select pagefold_purchase_pending($1, $2, $3, $4, $5, $6, $7) as saved",
              values: [purchaseId, book.id, owner, book.price_pence, "gbp", session.id, stripe.price_id],
            },
          ]);
        } catch (error) {
          console.error("pagefold checkout pending row:", asDbError(error).message);
        }
        return json(200, { url: session.url, id: session.id, purchase_id: purchaseId }, cors);
      } catch (error) {
        if (error instanceof StripeError) {
          return json(error.status, { error: error.message }, cors);
        }
        throw error;
      }
    }
    return json(404, { error: "There is no such store address." }, cors);
  } catch (error) {
    if (error instanceof BodyError) return json(error.status, { error: error.message }, cors);
    return databaseStatus(error, cors);
  }
}

/// Resolve a share code without a sign in. Only approved books are returned;
/// an unknown, pending or unpublished code answers 404.
export async function handleSharePublic(
  request: Request,
  path: string,
  env: PublisherEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response | null> {
  if (path !== "/v1/share" && !path.startsWith("/v1/share/")) {
    return null;
  }
  if (request.method !== "GET") {
    return json(405, { error: "A share code is read with GET." }, cors);
  }
  const limited = await publicLimit(
    request,
    env,
    cors,
    open,
    "share",
    positive(env.SHARE_RATE_PER_MINUTE, 60),
    positive(env.SHARE_RATE_PER_HOUR, 600),
    positive(env.SHARE_DAILY_CAP, 5000),
  );
  if (limited) return limited;
  const raw = path.slice("/v1/share".length).replace(/^\/+/, "");
  let code = "";
  try {
    code = decodeURIComponent(raw).trim().toUpperCase();
  } catch {
    code = "";
  }
  if (!/^[A-HJ-KM-NP-Z2-9]{6}$/.test(code)) {
    return json(404, { error: "That share code was not found." }, cors);
  }
  try {
    const db = await open();
    const owner = await sessionOwner(request, open);
    const rows = await db.run(owner, [
      { text: "select pagefold_store_book_by_code($1) as book", values: [code] },
    ]);
    const book = parseRow(rows, 0, "book") as Record<string, unknown> | null;
    if (!book) {
      return json(404, { error: "That share code was not found." }, cors);
    }
    return json(200, { book }, cors);
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code === "42P01" || failure.code === "42883") {
      return json(404, { error: "That share code was not found." }, cors);
    }
    return databaseStatus(error, cors);
  }
}

/// Signed in publisher and admin routes: `/v1/publisher/...` and the publisher
/// part of `/v1/admin/...`.
export async function handlePublisher(
  request: Request,
  path: string,
  env: PublisherEnv,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response | null> {
  const isPublisherPath = path.startsWith("/v1/publisher/");
  const isAdminPath =
    path.startsWith("/v1/admin/publisher/") ||
    path.startsWith("/v1/admin/purchases/") ||
    path === "/v1/admin/purchases" ||
    path === "/v1/admin/payouts" ||
    path === "/v1/admin/audit";
  if (!isPublisherPath && !isAdminPath) {
    return null;
  }
  try {
    const profile = await profileOf(db, owner);
    const role = String(profile.role ?? "reader");
    const admin = role === "admin" || profile.is_admin === true;
    if (isAdminPath) {
      if (!admin) return json(403, { error: ADMIN_ONLY }, cors);
      return await adminRoutes(request, path, env, db, owner, cors);
    }
    if (!admin && role !== "publisher") {
      return json(403, { error: PUBLISHER_ONLY }, cors);
    }
    return await publisherRoutes(request, path, env, db, owner, cors, profile, admin);
  } catch (error) {
    if (error instanceof BodyError) return json(error.status, { error: error.message }, cors);
    if (error instanceof StripeError) return json(error.status, { error: error.message }, cors);
    return databaseStatus(error, cors);
  }
}

async function publisherRoutes(
  request: Request,
  path: string,
  env: PublisherEnv,
  db: Db,
  owner: string,
  cors: Record<string, string>,
  profile: Record<string, unknown>,
  admin: boolean,
): Promise<Response> {
  if (path === "/v1/publisher/me" && request.method === "GET") {
    const termsAccepted =
      profile.terms_accepted === true && String(profile.terms_version ?? "") === TERMS_VERSION;
    return json(200, {
      profile: { ...profile, terms_accepted: termsAccepted },
      terms: {
        version: TERMS_VERSION,
        sentence: TERMS_SENTENCE,
        points: TERMS_POINTS,
        accepted: profile.terms_accepted === true,
        accepted_version: profile.terms_version ?? null,
        accepted_at: profile.terms_accepted_at ?? null,
        current: termsAccepted,
      },
      admin,
    }, cors);
  }

  if (path === "/v1/publisher/terms" && request.method === "POST") {
    const body = await readObject(request, 64 * 1024);
    const version = cleanText(body.version, 40);
    if (version !== TERMS_VERSION) {
      return json(400, { error: "The publisher terms have changed. Reload the page and read them again." }, cors);
    }
    const displayName = cleanText(body.display_name, 80);
    const rows = await db.run(owner, [
      {
        text: "select pagefold_publisher_terms_accept($1, $2) as terms",
        values: [version, displayName],
      },
    ]);
    return json(200, { terms: parseRow(rows, 0, "terms") }, cors);
  }

  if (path === "/v1/publisher/dashboard" && request.method === "GET") {
    const url = new URL(request.url);
    const month = cleanMonth(url.searchParams.get("month"));
    const publisherId = (url.searchParams.get("publisher_id") ?? "").trim();
    const rows = await db.run(owner, [
      {
        text: "select pagefold_publisher_dashboard($1, $2) as dashboard",
        values: [publisherId || null, month],
      },
    ]);
    const dashboard = (parseRow(rows, 0, "dashboard") as Record<string, unknown>) ?? {};
    return json(200, await withShareCodes(db, owner, dashboard), cors);
  }

  if (path === "/v1/publisher/books" && request.method === "POST") {
    const termsAccepted =
      profile.terms_accepted === true && String(profile.terms_version ?? "") === TERMS_VERSION;
    if (!termsAccepted) {
      return json(403, {
        error: "Accept the publisher terms before the first upload.",
        terms_required: true,
      }, cors);
    }
    if (!(await countUpload(db, owner))) {
      return json(429, { error: "You have uploaded a lot of books in a short time. Try again in an hour." }, cors);
    }
    const body = await readObject(request, 32 * 1024 * 1024);
    const title = cleanText(body.title, 200);
    const author = cleanText(body.author, 200);
    const description = cleanText(body.description, 5000, true);
    const languageRaw = cleanText(body.language, 20).toLowerCase() || "en";
    if (!title) return json(400, { error: "Give the book a title." }, cors);
    if (!author) return json(400, { error: "Give the book an author." }, cors);
    if (!/^[a-z]{2,8}(-[a-z0-9]{2,8}){0,2}$/.test(languageRaw)) {
      return json(400, { error: "Give a language code such as en, fr or de." }, cors);
    }
    const price = parsePrice(body);
    if ("error" in price) return json(400, { error: price.error }, cors);
    const file = await parseFileAndDocument(body, { title, author, language: languageRaw });
    if ("error" in file) return json(400, { error: file.error }, cors);
    const cover = parseCover(body, false);
    if (cover && "error" in cover) return json(400, { error: cover.error }, cors);
    const categories = cleanList(body.categories, 8, 40);
    const tags = cleanList(body.tags, 12, 40);
    const consent = body.feedback_consent_reddit === true;
    const id = `pb_${hexOf(crypto.getRandomValues(new Uint8Array(12)))}`;

    const rows = await db.run(owner, [
      {
        text: `insert into pagefold_publisher_books (
                 id, publisher_id, title, author, description, language, categories, tags,
                 cover_type, cover_data, format, file_name, file_size, file_sha256, file_data,
                 document_json, preview_json, word_count, price_pence, feedback_consent_reddit,
                 status
               ) values (
                 $1, auth.user_id(), $2, $3, $4, $5,
                 array(select jsonb_array_elements_text($6::jsonb)),
                 array(select jsonb_array_elements_text($7::jsonb)),
                 $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16::jsonb, $17, $18, $19, 'draft'
               )
               returning ${BOOK_META_COLUMNS}`,
        values: [
          id,
          title,
          author,
          description,
          languageRaw,
          JSON.stringify(categories),
          JSON.stringify(tags),
          cover?.cover_type ?? null,
          cover?.cover_data ?? null,
          file.format,
          file.file_name,
          file.file_size,
          file.file_sha256,
          file.file_data,
          file.document_json,
          file.preview_json,
          file.word_count,
          price.pence,
          consent,
        ],
      },
    ]);
    return json(201, { book: rows[0]?.[0] ?? null }, cors);
  }

  const bookMatch = /^\/v1\/publisher\/books\/([^/]+)(?:\/(submit|unpublish))?$/.exec(path);
  if (bookMatch) {
    const id = decodePart(bookMatch[1] ?? "");
    if (id === null) return json(400, { error: "That book id is not valid." }, cors);
    const action = bookMatch[2] ?? "";
    if (action === "submit" && request.method === "POST") {
      const exists = await db.run(owner, [
        { text: "select status from pagefold_publisher_books where id = $1 and publisher_id = auth.user_id()", values: [id] },
      ]);
      if (!exists[0]?.[0]) return json(404, { error: "That book is not yours." }, cors);
      const rows = await db.run(owner, [
        {
          text: `update pagefold_publisher_books
                 set status = 'pending', submitted_at = now(), reject_reason = null, updated_at = now()
                 where id = $1 and publisher_id = auth.user_id()
                   and status in ('draft', 'rejected', 'unpublished')
                 returning ${BOOK_META_COLUMNS}`,
          values: [id],
        },
      ]);
      if (!rows[0]?.[0]) {
        return json(409, { error: "Only a draft, rejected or unpublished book can be sent for review." }, cors);
      }
      return json(200, { book: rows[0][0] }, cors);
    }
    if (action === "unpublish" && request.method === "POST") {
      const exists = await db.run(owner, [
        { text: "select status from pagefold_publisher_books where id = $1 and publisher_id = auth.user_id()", values: [id] },
      ]);
      if (!exists[0]?.[0]) return json(404, { error: "That book is not yours." }, cors);
      const rows = await db.run(owner, [
        {
          text: `update pagefold_publisher_books
                 set status = 'unpublished', unpublished_at = now(), updated_at = now()
                 where id = $1 and publisher_id = auth.user_id()
                   and status in ('approved', 'pending')
                 returning ${BOOK_META_COLUMNS}`,
          values: [id],
        },
      ]);
      if (!rows[0]?.[0]) {
        return json(409, { error: "Only a published or pending book can be unpublished." }, cors);
      }
      return json(200, { book: rows[0][0] }, cors);
    }

    if (request.method === "GET") {
      const rows = await db.run(owner, [
        {
          text: `select ${BOOK_META_COLUMNS} from pagefold_publisher_books
                 where id = $1 and (publisher_id = auth.user_id() or pagefold_is_admin())`,
          values: [id],
        },
      ]);
      if (!rows[0]?.[0]) return json(404, { error: "That book was not found." }, cors);
      return json(200, { book: rows[0][0] }, cors);
    }

    if (request.method === "DELETE") {
      const rows = await db.run(owner, [
        {
          text: `delete from pagefold_publisher_books
                 where id = $1 and publisher_id = auth.user_id()
                   and status in ('draft', 'rejected')
                 returning id`,
          values: [id],
        },
      ]);
      if (!rows[0]?.[0]) {
        return json(409, { error: "Only a draft or rejected book can be deleted." }, cors);
      }
      return json(200, { removed: id }, cors);
    }

    if (request.method === "PUT") {
      const existingRows = await db.run(owner, [
        {
          text: `select id, status, title, author, price_pence, format, file_sha256
                 from pagefold_publisher_books
                 where id = $1 and publisher_id = auth.user_id()`,
          values: [id],
        },
      ]);
      const existing = existingRows[0]?.[0];
      if (!existing) return json(404, { error: "That book is not yours." }, cors);
      const body = await readObject(request, 32 * 1024 * 1024);
      const title = cleanText(body.title, 200);
      const author = cleanText(body.author, 200);
      const description = cleanText(body.description, 5000, true);
      const languageRaw = cleanText(body.language, 20).toLowerCase() || "en";
      if (!title) return json(400, { error: "Give the book a title." }, cors);
      if (!author) return json(400, { error: "Give the book an author." }, cors);
      if (!/^[a-z]{2,8}(-[a-z0-9]{2,8}){0,2}$/.test(languageRaw)) {
        return json(400, { error: "Give a language code such as en, fr or de." }, cors);
      }
      const price = parsePrice(body);
      if ("error" in price) return json(400, { error: price.error }, cors);
      const categories = cleanList(body.categories, 8, 40);
      const tags = cleanList(body.tags, 12, 40);
      const consent = body.feedback_consent_reddit === true;
      const cover = parseCover(body, false);
      if (cover && "error" in cover) return json(400, { error: cover.error }, cors);

      const hasFile = typeof body.file_base64 === "string" && body.file_base64.trim().length > 0;
      let file: FileInput | null = null;
      if (hasFile) {
        const parsed = await parseFileAndDocument(body, { title, author, language: languageRaw });
        if ("error" in parsed) return json(400, { error: parsed.error }, cors);
        file = parsed;
      } else if (existing.format !== "epub" && existing.format !== "pdf") {
        return json(400, { error: "Choose an EPUB or PDF file for the book." }, cors);
      }

      const oldStatus = String(existing.status);
      const sensitive =
        title !== String(existing.title) ||
        author !== String(existing.author) ||
        price.pence !== Number(existing.price_pence) ||
        (file !== null && file.file_sha256 !== String(existing.file_sha256));
      let newStatus = oldStatus;
      let newSubmittedAt: string | null = null;
      let clearReason = false;
      if (oldStatus === "approved" && sensitive) {
        newStatus = "pending";
        newSubmittedAt = new Date().toISOString();
      } else if (oldStatus === "rejected") {
        newStatus = "draft";
        clearReason = true;
      }

      const updates: string[] = [
        "title = $2", "author = $3", "description = $4", "language = $5",
        "categories = array(select jsonb_array_elements_text($6::jsonb))",
        "tags = array(select jsonb_array_elements_text($7::jsonb))",
        "price_pence = $8", "feedback_consent_reddit = $9",
      ];
      const values: unknown[] = [
        id, title, author, description, languageRaw,
        JSON.stringify(categories), JSON.stringify(tags), price.pence, consent,
      ];
      let nextParam = 10;
      if (cover !== undefined) {
        updates.push(`cover_type = $${String(nextParam)}`, `cover_data = $${String(nextParam + 1)}`);
        values.push(cover.cover_type, cover.cover_data);
        nextParam += 2;
      }
      if (file) {
        updates.push(
          `format = $${String(nextParam)}`,
          `file_name = $${String(nextParam + 1)}`,
          `file_size = $${String(nextParam + 2)}`,
          `file_sha256 = $${String(nextParam + 3)}`,
          `file_data = $${String(nextParam + 4)}`,
          `document_json = $${String(nextParam + 5)}::jsonb`,
          `preview_json = $${String(nextParam + 6)}::jsonb`,
          `word_count = $${String(nextParam + 7)}`,
        );
        values.push(
          file.format, file.file_name, file.file_size, file.file_sha256, file.file_data,
          file.document_json, file.preview_json, file.word_count,
        );
        nextParam += 8;
        // A new file or price may need a fresh Stripe price on the same product.
        updates.push("stripe_price_id = null");
      }
      updates.push(
        `status = $${String(nextParam)}`,
        `updated_at = now()`,
        `submitted_at = coalesce($${String(nextParam + 1)}::timestamptz, submitted_at)`,
        clearReason ? "reject_reason = null" : "reject_reason = reject_reason",
      );
      values.push(newStatus, newSubmittedAt);

      const rows = await db.run(owner, [
        {
          text: `update pagefold_publisher_books
                 set ${updates.join(", ")}
                 where id = $1 and publisher_id = auth.user_id() and status = $${String(nextParam + 2)}
                 returning ${BOOK_META_COLUMNS}`,
          values: [...values, oldStatus],
        },
      ]);
      if (!rows[0]?.[0]) {
        return json(409, { error: "This book changed while you were editing it. Reload and try again." }, cors);
      }
      return json(200, { book: rows[0][0] }, cors);
    }
    return json(405, { error: "Use GET, PUT or DELETE for a publisher book." }, cors);
  }

  return json(404, { error: "There is no such publisher address." }, cors);
}

async function adminRoutes(
  request: Request,
  path: string,
  env: PublisherEnv,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response> {
  if (path === "/v1/admin/publisher/overview" && request.method === "GET") {
    const url = new URL(request.url);
    const month = cleanMonth(url.searchParams.get("month"));
    const publisherId = (url.searchParams.get("publisher_id") ?? "").trim();
    const rows = await db.run(owner, [
      {
        text: "select pagefold_publisher_dashboard($1, $2) as dashboard",
        values: [publisherId || null, month],
      },
    ]);
    const dashboard = (parseRow(rows, 0, "dashboard") as Record<string, unknown>) ?? {};
    return json(200, {
      ...(await withShareCodes(db, owner, dashboard)),
      stripe: {
        secret_key: stripeConfigured(env) ? "set" : "unset",
        webhook_secret: stripeWebhookConfigured(env) ? "set" : "unset",
      },
    }, cors);
  }

  if (path === "/v1/admin/audit" && request.method === "GET") {
    const rows = await db.run(owner, [{ text: "select pagefold_admin_audit_list() as entries" }]);
    return json(200, { entries: parseRow(rows, 0, "entries") ?? [] }, cors);
  }

  if (path === "/v1/admin/purchases" && request.method === "GET") {
    const rows = await db.run(owner, [
      {
        text: `select jsonb_agg(jsonb_build_object(
                 'id', p.id, 'book_id', p.book_id, 'book_title', b.title,
                 'buyer_id', p.buyer_id,
                 'buyer_email', coalesce(nullif(bu.email, ''), bc.email, ''),
                 'publisher_id', p.publisher_id,
                 'amount_pence', p.amount_pence, 'currency', p.currency,
                 'status', p.status, 'stripe_fee_pence', p.stripe_fee_pence,
                 'created_at', p.created_at, 'paid_at', p.paid_at,
                 'refunded_at', p.refunded_at, 'refund_note', p.refund_note
               ) order by p.created_at desc) as purchases
               from (
                 select * from pagefold_purchases order by created_at desc limit 200
               ) p
               join pagefold_publisher_books b on b.id = p.book_id
               join pagefold_users bu on bu.id = p.buyer_id
               left join auth_credentials bc on bc.user_id = bu.id`,
      },
    ]);
    return json(200, { purchases: parseRow(rows, 0, "purchases") ?? [] }, cors);
  }

  if (path === "/v1/admin/payouts" && request.method === "POST") {
    const body = await readObject(request, 64 * 1024);
    const publisherId = cleanText(body.publisher_id, 120);
    const month = cleanMonth(typeof body.month === "string" ? body.month : "") ?? "";
    const reference = cleanText(body.reference, 120);
    const paidOn = cleanDay(typeof body.paid_on === "string" ? body.paid_on : null);
    if (!publisherId) return json(400, { error: "Choose a publisher." }, cors);
    if (!month) return json(400, { error: "Choose the month of the statement." }, cors);
    if (!reference) return json(400, { error: "Give a payment reference." }, cors);
    const rows = await db.run(owner, [
      {
        text: "select pagefold_admin_mark_payout($1, $2, $3, $4::date) as payout",
        values: [publisherId, month, reference, paidOn],
      },
    ]);
    return json(200, { payout: parseRow(rows, 0, "payout") }, cors);
  }

  const purchaseMatch = /^\/v1\/admin\/purchases\/([^/]+)\/refund$/.exec(path);
  if (purchaseMatch && request.method === "POST") {
    const id = decodePart(purchaseMatch[1] ?? "");
    if (id === null) return json(400, { error: "That purchase id is not valid." }, cors);
    const body = await readObject(request, 64 * 1024);
    const note = cleanText(body.note, 500);
    const rows = await db.run(owner, [
      { text: "select pagefold_admin_purchase_get($1) as purchase", values: [id] },
    ]);
    const purchase = parseRow(rows, 0, "purchase") as Record<string, unknown> | null;
    if (!purchase) return json(404, { error: "That purchase was not found." }, cors);
    if (purchase.status !== "paid") {
      return json(409, { error: "Only a paid purchase can be refunded." }, cors);
    }
    let stripeRefundId: string | null = null;
    const paymentIntent = typeof purchase.stripe_payment_intent_id === "string" ? purchase.stripe_payment_intent_id : "";
    if (stripeConfigured(env) && paymentIntent) {
      try {
        stripeRefundId = await refundStripePayment(env, paymentIntent);
      } catch (error) {
        if (error instanceof StripeError) {
          return json(error.status, { error: `Stripe refused the refund: ${error.message}` }, cors);
        }
        throw error;
      }
    }
    const saved = await db.run(owner, [
      {
        text: "select pagefold_admin_refund_purchase($1, $2, $3) as purchase",
        values: [id, note, stripeRefundId],
      },
    ]);
    return json(200, { purchase: parseRow(saved, 0, "purchase"), stripe_refund_id: stripeRefundId }, cors);
  }

  const reviewMatch = /^\/v1\/admin\/publisher\/books\/([^/]+)\/(approve|reject|stripe)$/.exec(path);
  if (reviewMatch && request.method === "POST") {
    const id = decodePart(reviewMatch[1] ?? "");
    if (id === null) return json(400, { error: "That book id is not valid." }, cors);
    const action = reviewMatch[2] ?? "";
    if (action === "approve" || action === "reject") {
      const body = action === "reject" ? await readObject(request, 64 * 1024) : {};
      const reason = cleanText(body.reason, 500);
      if (action === "reject" && !reason) {
        return json(400, { error: "Give the publisher a reason for the rejection." }, cors);
      }
      const rows = await db.run(owner, [
        {
          text: "select pagefold_admin_review_book($1, $2, $3) as book",
          values: [id, action, action === "reject" ? reason : null],
        },
      ]);
      let stripe: Record<string, unknown> = { ok: false, missing: "not needed" };
      if (action === "approve") {
        const bookRows = await db.run(owner, [
          {
            text: `select id, publisher_id, title, price_pence, status, stripe_product_id, stripe_price_id
                   from pagefold_publisher_books where id = $1`,
            values: [id],
          },
        ]);
        const book = bookRows[0]?.[0] as unknown as PublisherBookRow | undefined;
        if (book && book.price_pence > 0) {
          if (!stripeConfigured(env)) {
            stripe = { ok: false, missing: "STRIPE_SECRET_KEY" };
          } else {
            try {
              const made = await ensureStripeProduct(db, owner, book, env);
              stripe = { ok: true, ...made, stripe_product_id: made.product_id, stripe_price_id: made.price_id };
            } catch (error) {
              stripe = {
                ok: false,
                error: error instanceof Error ? error.message : "Stripe did not answer.",
              };
            }
          }
        }
      }
      return json(200, { book: parseRow(rows, 0, "book"), stripe }, cors);
    }
    if (action === "stripe") {
      const bookRows = await db.run(owner, [
        {
          text: `select id, publisher_id, title, price_pence, status, stripe_product_id, stripe_price_id
                 from pagefold_publisher_books where id = $1`,
          values: [id],
        },
      ]);
      const book = bookRows[0]?.[0] as unknown as PublisherBookRow | undefined;
      if (!book) return json(404, { error: "That book was not found." }, cors);
      if (book.price_pence <= 0) {
        return json(400, { error: "A free book needs no Stripe product." }, cors);
      }
      if (!stripeConfigured(env)) {
        return json(503, { error: PAYMENTS_NOT_SET_UP, missing: "STRIPE_SECRET_KEY" }, cors);
      }
      try {
        const made = await ensureStripeProduct(db, owner, book, env);
        return json(200, { stripe: { ok: true, ...made } }, cors);
      } catch (error) {
        if (error instanceof StripeError) {
          return json(error.status, { error: error.message }, cors);
        }
        throw error;
      }
    }
  }

  return json(404, { error: "There is no such admin address." }, cors);
}
