// Book translation and edition counts for Pagefold.
//
// The browser never calls the free Google endpoint and never calls Open
// Library for a count: this Worker does both, so there is no key in a page and
// no cross-origin surprise. Every translated paragraph is cached in Postgres
// under a hash of (source text + source language + target language), so a
// paragraph is translated once ever. Edition language counts from Open Library
// are cached the same way.
//
// The free endpoint is used only here. No AI service is called for a book
// translation, because reading a whole book through a paid model costs too
// much.

import { sessionOwner } from "./auth.ts";
import { visitorId } from "./client-ip.ts";
import type { ProxyEnv } from "./client-ip.ts";
import { asDbError } from "./db.ts";
import type { Db, Query } from "./db.ts";

export interface TranslateEnv extends ProxyEnv {
  /// Most translation requests one visitor may make in a minute. Default 120.
  TRANSLATE_RATE_PER_MINUTE?: string;
  /// Most translation requests one visitor may make in an hour. Default 2000.
  TRANSLATE_RATE_PER_HOUR?: string;
  /// Most translation requests every visitor together may make in a day. Default 5000.
  TRANSLATE_DAILY_CAP?: string;
  /// Most edition-count requests one visitor may make in a minute. Default 300.
  EDITIONS_RATE_PER_MINUTE?: string;
  /// Most edition-count requests one visitor may make in an hour. Default 3000.
  EDITIONS_RATE_PER_HOUR?: string;
  /// Most edition-count requests every visitor together may make in a day. Default 2000.
  EDITIONS_DAILY_CAP?: string;
  /// Most book-description requests one visitor may make in a minute. Default 120.
  ABOUT_RATE_PER_MINUTE?: string;
  /// Most book-description requests one visitor may make in an hour. Default 1200.
  ABOUT_RATE_PER_HOUR?: string;
  /// Most book-description requests every visitor together may make in a day. Default 800.
  ABOUT_DAILY_CAP?: string;
  /// Most reader-talk requests one visitor may make in a minute. Default 60.
  TALK_RATE_PER_MINUTE?: string;
  /// Most reader-talk requests one visitor may make in an hour. Default 600.
  TALK_RATE_PER_HOUR?: string;
  /// Most reader-talk requests every visitor together may make in a day. Default 400.
  TALK_DAILY_CAP?: string;
}

/// One refusal with a status and a plain sentence for a reader.
export class TranslateRefusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/// One failed upstream try, with a short reason for the Worker log.
class UpstreamError extends Error {}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/// Plain text from a translation service that sends a few HTML entities.
function decodeBasics(text: string): string {
  const code = (raw: string, base: number): string => {
    const value = Number.parseInt(raw, base);
    return Number.isFinite(value) && value >= 0 && value <= 0x10ffff
      ? String.fromCodePoint(value)
      : "";
  };
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, digits: string) => code(digits, 16))
    .replace(/&#(\d+);/g, (_, digits: string) => code(digits, 10))
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

/// The free Google endpoints. No key travels with them. The `translate_a/t`
/// endpoints of the browser extension client are tried first, with the older
/// `translate_a/single` endpoint close behind because it often answers when
/// the extension endpoints send an empty list.
const GOOGLE_ENDPOINTS = [
  "https://clients5.google.com/translate_a/t",
  "https://translate.googleapis.com/translate_a/single",
  "https://translate.googleapis.com/translate_a/t",
  "https://translate.google.com/translate_a/t",
] as const;
/// Google can refuse one call for a Worker address and allow the next one.
const GOOGLE_ROUNDS = 2;
const GOOGLE_RETRY_PAUSE_MS = 250;
/// The second free endpoint, used only when Google refuses or fails.
const MYMEMORY_ENDPOINT = "https://api.mymemory.translated.net/get";
/// MyMemory accepts about 500 characters in one query.
const MYMEMORY_CHUNK = 450;
/// The size of one chunk sent to the free endpoint, in characters.
export const CHUNK_SIZE = 1500;
/// The most texts one request may carry, the longest one text, and the most
/// characters one request may carry together.
const MAX_TEXTS = 200;
const MAX_TEXT = 20_000;
const MAX_TOTAL_TEXT = 120_000;
const DAY_MS = 86_400_000;
/// How long one upstream call may take before the reader is told it failed.
const UPSTREAM_TIMEOUT_MS = 15_000;
const EDITION_TIMEOUT_MS = 10_000;
/// The in-memory cache of this isolate, in front of Postgres.
const MEMORY_CACHE_SIZE = 500;
const translationMemory = new Map<string, { translated: string; detected: string }>();
const editionMemory = new Map<string, EditionCount>();
const rateMemory = new Map<string, { minute: number; minuteUsed: number; hour: number; hourUsed: number }>();
const dailyMemory = new Map<string, { dayStart: number; used: number }>();

export interface EditionCount {
  languages: number;
  editions: number;
  key: string | null;
}

type Json = Record<string, unknown>;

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

function hex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return hex(digest);
}

/// The cache key of one paragraph: the hash of its text, source and target.
export async function translationHash(
  text: string,
  source: string,
  target: string,
): Promise<string> {
  return await sha256Hex(`${text}\n${source}\n${target}`);
}

function positive(value: string | undefined, fallback: number): number {
  const found = Number((value ?? "").trim());
  return Number.isFinite(found) && found > 0 ? Math.floor(found) : fallback;
}

/// Count one request of one visitor in memory and in `ai_use`, then say if it
/// is within the two limits. The database is the shared count between isolates;
/// the memory count keeps a tight limit in one isolate even when the database
/// is slow.
export async function allowVisitor(
  request: Request,
  env: TranslateEnv,
  kind: "translate" | "editions" | "about" | "talk" | "page",
  perMinute: number,
  perHour: number,
  open: () => Promise<Db>,
): Promise<boolean> {
  const visitor = visitorId(request, env);
  const now = Date.now();
  const minute = Math.floor(now / 60_000);
  const hour = Math.floor(now / 3_600_000);
  const key = `${kind}:${visitor}`;
  const held = rateMemory.get(key);
  const next =
    held && held.minute === minute && held.hour === hour
      ? { minute, hour, minuteUsed: held.minuteUsed + 1, hourUsed: held.hourUsed + 1 }
      : held && held.hour === hour
        ? { minute, hour, minuteUsed: held.minute === minute ? held.minuteUsed + 1 : 1, hourUsed: held.hourUsed + 1 }
        : { minute, hour, minuteUsed: 1, hourUsed: 1 };
  rateMemory.set(key, next);
  if (next.minuteUsed > perMinute || next.hourUsed > perHour) {
    return false;
  }
  try {
    const db = await open();
    const rows = await db.run(null, [
      {
        text: `insert into ai_use (bucket, window_start, used) values ($1, $2, 1)
               on conflict (bucket, window_start) do update set used = ai_use.used + 1
               returning used`,
        values: [`${kind}:minute:${visitor}`, minute],
      },
      {
        text: `insert into ai_use (bucket, window_start, used) values ($1, $2, 1)
               on conflict (bucket, window_start) do update set used = ai_use.used + 1
               returning used`,
        values: [`${kind}:hour:${visitor}`, hour],
      },
    ]);
    const minuteUsed = Number(rows[0]?.[0]?.used ?? 0);
    const hourUsed = Number(rows[1]?.[0]?.used ?? 0);
    if (minuteUsed > perMinute || hourUsed > perHour) {
      return false;
    }
  } catch {
    // The usage table may not be there yet; the memory count still stands.
  }
  return true;
}

/// Count one request of one kind across every visitor in a UTC day. The
/// database keeps the shared count; memory keeps it when there is no database.
export async function allowDaily(
  kind: "translate" | "editions" | "about" | "talk" | "page",
  cap: number,
  open: () => Promise<Db>,
): Promise<boolean> {
  const dayStart = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  const bucket = `${kind}:day`;
  try {
    const db = await open();
    const rows = await db.run(null, [
      {
        text: `insert into ai_use (bucket, window_start, used) values ($1, $2, 1)
               on conflict (bucket, window_start) do update set used = ai_use.used + 1
               returning used`,
        values: [bucket, dayStart],
      },
      {
        text: "delete from ai_use where window_start < $1 and bucket like '%:day'",
        values: [dayStart - 2 * DAY_MS],
      },
    ]);
    return Number(rows[0]?.[0]?.used ?? 0) <= cap;
  } catch {
    const held = dailyMemory.get(bucket);
    const used = held && held.dayStart === dayStart ? held.used + 1 : 1;
    dailyMemory.set(bucket, { dayStart, used });
    return used <= cap;
  }
}

async function readBody(request: Request): Promise<unknown> {
  const stated = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(stated) && stated > 2 * 1024 * 1024) {
    throw new TranslateRefusal(413, "That text is too long to translate.");
  }
  const raw = await request.text();
  if (raw.length > 2 * 1024 * 1024) {
    throw new TranslateRefusal(413, "That text is too long to translate.");
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new TranslateRefusal(400, "That request is not JSON.");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TranslateRefusal(400, "That request must be a JSON object.");
  }
  return value;
}

/// The language code the free endpoints use for one app language tag.
export function googleLanguage(value: string): string {
  const clean = value.trim().toLowerCase();
  if (clean === "zh" || clean === "zh-hans" || clean === "zh-cn") {
    return "zh-cn";
  }
  if (clean === "zh-hant" || clean === "zh-tw" || clean === "zh-hk" || clean === "zh-mo") {
    return "zh-tw";
  }
  return clean;
}

export function languageCode(value: unknown, fallback: string): string {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!clean) {
    return fallback;
  }
  if (clean.toLowerCase() === "auto") {
    return "auto";
  }
  if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/.test(clean)) {
    throw new TranslateRefusal(400, "That language code is not valid.");
  }
  return googleLanguage(clean);
}

/// Split one paragraph into chunks of about `limit` characters, cutting at a
/// word or sentence edge where possible.
export function chunkText(text: string, limit = CHUNK_SIZE): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) {
    return [""];
  }
  if (clean.length <= limit) {
    return [clean];
  }
  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf(" ", limit);
    if (cut < Math.floor(limit * 0.5)) {
      cut = limit;
    }
    const piece = rest.slice(0, cut).trim();
    if (piece) {
      chunks.push(piece);
    }
    rest = rest.slice(cut).trim();
  }
  if (rest) {
    chunks.push(rest);
  }
  return chunks;
}

/// Read one answer of the free Google endpoint: its segments and detected
/// language. There are two shapes:
/// - `[[["translated", "source", ...], ...], null, "en", ...]` from
///   `translate_a/single`;
/// - `[["translated", "en"]]` from `translate_a/t` with the browser client.
export function parseGoogleTranslation(payload: unknown): { text: string; detected: string } {
  if (!Array.isArray(payload) || payload.length === 0) {
    throw new TranslateRefusal(502, "Translation is not available right now.");
  }
  let text = "";
  let detected = "";
  if (typeof payload[0] === "string") {
    // translate_a/t with a named source language: a flat list of strings.
    text = payload[0];
    detected = typeof payload[1] === "string" ? payload[1] : "";
  } else if (Array.isArray(payload[0])) {
    const first = payload[0] as unknown[];
    if (typeof first[0] === "string") {
      // translate_a/t: one pair of the translated text and the detected language.
      text = first[0];
      detected = typeof first[1] === "string" ? first[1] : "";
    } else {
      // translate_a/single: one segment array per sentence.
      text = first
        .map((segment) =>
          Array.isArray(segment) && typeof segment[0] === "string" ? segment[0] : "",
        )
        .join("");
      detected = typeof payload[2] === "string" ? payload[2] : "";
    }
  }
  if (!text.trim()) {
    throw new TranslateRefusal(502, "Translation is not available right now.");
  }
  return { text: text.trim(), detected };
}

export async function fetchWithTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/// Google refuses bursts of calls from one Worker address, so upstream calls
/// from this isolate go out one at a time. The queue is shared by every
/// request in the isolate, not just by one page.
let googleTail: Promise<void> = Promise.resolve();

function serialGoogle<T>(task: () => Promise<T>): Promise<T> {
  const answer = googleTail.then(task, task);
  googleTail = answer.then(
    () => undefined,
    () => undefined,
  );
  return answer;
}

/// Ask one free Google endpoint for one chunk. No key is sent or needed.
async function googleChunk(
  chunk: string,
  source: string,
  target: string,
  endpoint: string,
): Promise<{ text: string; detected: string }> {
  const client = endpoint.endsWith("/translate_a/t") ? "dict-chrome-ex" : "gtx";
  const extra = client === "gtx" ? "&dt=t" : "";
  const url =
    `${endpoint}?client=${client}&sl=${encodeURIComponent(source)}` +
    `&tl=${encodeURIComponent(target)}${extra}&q=${encodeURIComponent(chunk)}`;
  let response: Response;
  try {
    response = await serialGoogle(() =>
      fetchWithTimeout(
        url,
        { method: "GET", headers: { accept: "application/json" } },
        UPSTREAM_TIMEOUT_MS,
      ),
    );
  } catch (error) {
    throw new UpstreamError(`google fetch: ${reasonOf(error)}`);
  }
  if (!response.ok) {
    throw new UpstreamError(`google answered ${response.status}`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new UpstreamError("google sent a non-JSON answer");
  }
  try {
    return parseGoogleTranslation(payload);
  } catch (error) {
    throw new UpstreamError(`google answer: ${reasonOf(error)}`);
  }
}

/// Read one row of a translate_a/t answer: a `[text, language]` pair with
/// `sl=auto`, or a plain translated string with a named source language.
function googleBatchRow(row: unknown): { text: string; detected: string } | null {
  if (typeof row === "string") {
    return { text: row.trim(), detected: "" };
  }
  if (!Array.isArray(row)) {
    return null;
  }
  if (typeof row[0] === "string") {
    return {
      text: row[0].trim(),
      detected: typeof row[1] === "string" ? row[1].trim() : "",
    };
  }
  if (Array.isArray(row[0])) {
    return googleBatchRow(row[0]);
  }
  return null;
}

/// Read a multi-paragraph translate_a/t answer: one row for each `q` that was
/// sent, in either the pair shape or the flat-string shape.
function parseGoogleBatch(
  payload: unknown,
  count: number,
): { texts: string[]; detected: string } {
  if (!Array.isArray(payload)) {
    throw new UpstreamError("google sent a batch that is not a list");
  }
  const parsed = payload.map(googleBatchRow);
  const texts = parsed.map((row) => row?.text ?? "");
  if (parsed.some((row) => row === null) || texts.length !== count || texts.some((text) => !text)) {
    throw new UpstreamError("google sent an incomplete batch");
  }
  return {
    texts,
    detected: parsed.find((row) => row?.detected)?.detected ?? "",
  };
}

/// Translate several small paragraphs in one `translate_a/t` request. This is
/// the normal path for a page, so a page of four paragraphs is one call, not
/// four calls that Google may refuse as a burst.
async function googleBatchChunk(
  pieces: string[],
  source: string,
  target: string,
): Promise<{ texts: string[]; detected: string }> {
  let failure: unknown = null;
  for (let round = 0; round < GOOGLE_ROUNDS; round += 1) {
    if (round > 0) {
      await new Promise((resolve) => setTimeout(resolve, GOOGLE_RETRY_PAUSE_MS));
    }
    for (const endpoint of GOOGLE_ENDPOINTS) {
      if (!endpoint.endsWith("/translate_a/t")) {
        continue;
      }
      const params = new URLSearchParams();
      params.set("client", "dict-chrome-ex");
      params.set("sl", source);
      params.set("tl", target);
      for (const piece of pieces) {
        params.append("q", piece);
      }
      const url = `${endpoint}?${params.toString()}`;
      let response: Response;
      try {
        response = await serialGoogle(() =>
          fetchWithTimeout(
            url,
            { method: "GET", headers: { accept: "application/json" } },
            UPSTREAM_TIMEOUT_MS,
          ),
        );
      } catch (error) {
        failure = new UpstreamError(`google batch fetch: ${reasonOf(error)}`);
        continue;
      }
      if (!response.ok) {
        failure = new UpstreamError(`google batch answered ${response.status}`);
        continue;
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        failure = new UpstreamError("google batch sent a non-JSON answer");
        continue;
      }
      try {
        return parseGoogleBatch(payload, pieces.length);
      } catch (error) {
        failure = error;
      }
    }
  }
  throw failure instanceof Error
    ? failure
    : new UpstreamError("google batch failed");
}

/// Ask MyMemory for one small piece. It needs a source language or `autodetect`.
async function myMemoryPiece(
  text: string,
  source: string,
  target: string,
): Promise<{ text: string; detected: string }> {
  const from = source === "auto" ? "autodetect" : source;
  const url =
    `${MYMEMORY_ENDPOINT}?q=${encodeURIComponent(text)}` +
    `&langpair=${encodeURIComponent(`${from}|${target}`)}`;
  let response: Response;
  try {
    response = await fetchWithTimeout(
      url,
      { method: "GET", headers: { accept: "application/json" } },
      UPSTREAM_TIMEOUT_MS,
    );
  } catch (error) {
    throw new UpstreamError(`mymemory fetch: ${reasonOf(error)}`);
  }
  if (!response.ok) {
    throw new UpstreamError(`mymemory answered ${response.status}`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new UpstreamError("mymemory sent a non-JSON answer");
  }
  const row = payload && typeof payload === "object" ? (payload as Json) : {};
  const data =
    row.responseData && typeof row.responseData === "object"
      ? (row.responseData as Json)
      : {};
  const status = Number(row.responseStatus ?? 200);
  const translated =
    typeof data.translatedText === "string"
      ? decodeBasics(data.translatedText).trim()
      : "";
  if (
    row.quotaFinished === true ||
    (Number.isFinite(status) && status >= 400) ||
    !translated ||
    /^MYMEMORY WARNING/i.test(translated)
  ) {
    throw new UpstreamError(
      `mymemory refused the text${Number.isFinite(status) ? ` (${status})` : ""}`,
    );
  }
  const detected =
    typeof data.detectedLanguage === "string" ? data.detectedLanguage.trim().toLowerCase() : "";
  return { text: translated, detected };
}

/// Ask MyMemory for one chunk, in pieces it accepts.
async function myMemoryChunk(
  chunk: string,
  source: string,
  target: string,
): Promise<{ text: string; detected: string }> {
  const pieces = chunkText(chunk, MYMEMORY_CHUNK);
  const parts: string[] = [];
  let detected = "";
  for (const piece of pieces) {
    if (!piece.trim()) {
      continue;
    }
    const answer = await myMemoryPiece(piece, source, target);
    parts.push(answer.text);
    if (!detected && answer.detected) {
      detected = answer.detected;
    }
  }
  const text = parts.join(" ").trim();
  if (!text) {
    throw new UpstreamError("mymemory sent an empty answer");
  }
  return { text, detected };
}

/// Try one chunk with one source language. Each Google endpoint is tried
/// once, because a refusal is usually tied to the endpoint or client;
/// MyMemory answers when all fail.
async function translateChunkFrom(
  chunk: string,
  source: string,
  target: string,
): Promise<{ text: string; detected: string }> {
  if (source !== "auto" && googleLanguage(source) === googleLanguage(target)) {
    return { text: chunk.trim(), detected: source };
  }
  let googleFailure: unknown = null;
  for (let round = 0; round < GOOGLE_ROUNDS; round += 1) {
    if (round > 0) {
      await new Promise((resolve) => setTimeout(resolve, GOOGLE_RETRY_PAUSE_MS));
    }
    for (const endpoint of GOOGLE_ENDPOINTS) {
      try {
        return await googleChunk(chunk, source, target, endpoint);
      } catch (error) {
        if (googleFailure === null) {
          googleFailure = error;
        }
      }
    }
  }
  try {
    return await myMemoryChunk(chunk, source, target);
  } catch (error) {
    throw new UpstreamError(`${reasonOf(googleFailure)}; fallback: ${reasonOf(error)}`);
  }
}

/// Translate one chunk. When a named source fails at every upstream, try once
/// with `auto` as well, so a named source is no weaker than an automatic one.
async function translateChunk(
  chunk: string,
  source: string,
  target: string,
): Promise<{ text: string; detected: string }> {
  if (source === "auto") {
    try {
      return await translateChunkFrom(chunk, "auto", target);
    } catch (error) {
      console.error(`pagefold translate: ${reasonOf(error)}`);
      throw new TranslateRefusal(502, "Translation is not available right now.");
    }
  }
  try {
    return await translateChunkFrom(chunk, source, target);
  } catch (namedFailure) {
    try {
      return await translateChunkFrom(chunk, "auto", target);
    } catch (autoFailure) {
      console.error(
        `pagefold translate: ${reasonOf(namedFailure)}; auto retry: ${reasonOf(autoFailure)}`,
      );
      throw new TranslateRefusal(502, "Translation is not available right now.");
    }
  }
}

/// Translate one text through the free endpoint, chunk by chunk.
export async function translateText(
  text: string,
  source: string,
  target: string,
): Promise<{ text: string; detected: string }> {
  const cleanSource = source === "auto" ? "auto" : googleLanguage(source);
  const cleanTarget = googleLanguage(target);
  source = cleanSource;
  target = cleanTarget;
  const chunks = chunkText(text);
  const parts: string[] = [];
  let detected = "";
  for (const chunk of chunks) {
    const answer = await translateChunk(chunk, source, target);
    if (chunk.trim()) {
      parts.push(answer.text);
    }
    if (!detected && answer.detected) {
      detected = answer.detected;
    }
  }
  return { text: parts.join(" ").trim(), detected };
}

async function cachedTranslation(
  hash: string,
  open: () => Promise<Db>,
): Promise<{ translated: string; detected: string } | null> {
  const memory = translationMemory.get(hash);
  if (memory) {
    return memory;
  }
  try {
    const db = await open();
    const rows = await db.run(null, [
      { text: "select translated, detected from translations where hash = $1", values: [hash] },
    ]);
    const row = rows[0]?.[0];
    if (row && typeof row.translated === "string") {
      const found = {
        translated: row.translated,
        detected: typeof row.detected === "string" ? row.detected : "",
      };
      rememberTranslation(hash, found);
      return found;
    }
  } catch {
    // A cache that cannot be read is not a failed translation.
  }
  return null;
}

function rememberTranslation(hash: string, value: { translated: string; detected: string }): void {
  if (translationMemory.size >= MEMORY_CACHE_SIZE) {
    const oldest = translationMemory.keys().next().value;
    if (typeof oldest === "string") {
      translationMemory.delete(oldest);
    }
  }
  translationMemory.set(hash, value);
}

async function keepTranslation(
  hash: string,
  source: string,
  sourceLang: string,
  target: string,
  translated: string,
  detected: string,
  open: () => Promise<Db>,
): Promise<void> {
  rememberTranslation(hash, { translated, detected });
  try {
    const db = await open();
    const query: Query = {
      text: `insert into translations (hash, source, source_lang, target_lang, translated, detected)
             values ($1, $2, $3, $4, $5, $6)
             on conflict (hash) do update set translated = excluded.translated,
               detected = excluded.detected, made_at = now()`,
      values: [hash, source, sourceLang, target, translated, detected],
    };
    await db.run(null, [query]);
  } catch {
    // A cache that cannot be written is not a failed translation.
  }
}

/// Translate a list of paragraphs for POST /v1/translate.
export async function translateTexts(
  texts: string[],
  source: string,
  target: string,
  open: () => Promise<Db>,
): Promise<{ texts: string[]; detected: string; cached: boolean; hits: number; total: number }> {
  source = source === "auto" ? "auto" : googleLanguage(source);
  target = googleLanguage(target);
  const hashes = await Promise.all(texts.map((text) => translationHash(text, source, target)));
  const kept = await Promise.all(hashes.map((hash) => cachedTranslation(hash, open)));
  const output: string[] = new Array(texts.length);
  const missing: number[] = [];
  let hits = 0;
  let detected = "";
  for (let index = 0; index < texts.length; index += 1) {
    const hit = kept[index];
    if (hit) {
      output[index] = hit.translated;
      hits += 1;
      if (!detected && hit.detected) {
        detected = hit.detected;
      }
    } else {
      missing.push(index);
    }
  }
  // Small paragraphs are sent together in one upstream call. A long
  // paragraph or a failed batch falls back to one paragraph at a time.
  let cursor = 0;
  while (cursor < missing.length) {
    const index = missing[cursor] ?? 0;
    const text = texts[index] ?? "";
    const pieces = chunkText(text);
    if (pieces.length === 1) {
      const batch: { index: number; text: string; piece: string }[] = [
        { index, text, piece: pieces[0] ?? "" },
      ];
      let total = (pieces[0] ?? "").length;
      let next = cursor + 1;
      while (next < missing.length && batch.length < 8) {
        const nextIndex = missing[next] ?? 0;
        const nextText = texts[nextIndex] ?? "";
        const nextPieces = chunkText(nextText);
        if (nextPieces.length !== 1) {
          break;
        }
        const nextPiece = nextPieces[0] ?? "";
        if (total + nextPiece.length > 2500) {
          break;
        }
        batch.push({ index: nextIndex, text: nextText, piece: nextPiece });
        total += nextPiece.length;
        next += 1;
      }
      if (batch.length > 1) {
        let answer: { texts: string[]; detected: string } | null = null;
        try {
          answer = await googleBatchChunk(
            batch.map((item) => item.piece),
            source,
            target,
          );
        } catch {
          answer = null;
        }
        if (answer) {
          for (let item = 0; item < batch.length; item += 1) {
            const entry = batch[item]!;
            const translated = answer.texts[item] ?? "";
            const detectedOne = answer.detected;
            output[entry.index] = translated;
            if (!detected && detectedOne) {
              detected = detectedOne;
            }
            await keepTranslation(
              hashes[entry.index] ?? "",
              entry.text,
              source,
              target,
              translated,
              detectedOne,
              open,
            );
          }
          cursor = next;
          continue;
        }
      }
    }
    const answer = await translateText(text, source, target);
    output[index] = answer.text;
    if (!detected && answer.detected) {
      detected = answer.detected;
    }
    await keepTranslation(
      hashes[index] ?? "",
      text,
      source,
      target,
      answer.text,
      answer.detected,
      open,
    );
    cursor += 1;
  }
  if (!detected) {
    detected = source === "auto" ? "" : source;
  }
  return {
    texts: output,
    detected,
    cached: hits === texts.length,
    hits,
    total: texts.length,
  };
}

export async function handleTranslate(
  request: Request,
  env: TranslateEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "Translation is asked for with POST." }, cors);
  }
  let body: Json;
  try {
    body = (await readBody(request)) as Json;
    // A publisher book can be translated only by its publisher, an admin, a
    // buyer or through its free preview. The full paid text is refused here.
    const bookId = typeof body.book_id === "string" ? body.book_id.trim() : "";
    if (bookId) {
      try {
        const owner = await sessionOwner(request, open);
        const db = await open();
        const rows = await db.run(owner, [
          {
            text: "select pagefold_publisher_access($1) as access",
            values: [bookId],
          },
        ]);
        const access = String(rows[0]?.[0]?.access ?? "missing");
        if (access === "preview" || access === "none") {
          return json(
            403,
            { error: "Buy this book before translating its text.", locked: true },
            cors,
          );
        }
      } catch (error) {
        const failure = asDbError(error);
        if (failure.code !== "42883" && failure.code !== "42P01") {
          throw error;
        }
      }
    }
    const target = languageCode(body.target, "");
    if (!target) {
      throw new TranslateRefusal(400, "Choose a language to translate into.");
    }
    const source = languageCode(body.source, "auto") || "auto";
    if (!Array.isArray(body.texts)) {
      throw new TranslateRefusal(400, "Send a list of texts to translate.");
    }
    const raw = body.texts as unknown[];
    if (raw.length === 0 || raw.length > MAX_TEXTS) {
      throw new TranslateRefusal(400, "Send between one and 200 texts to translate.");
    }
    const texts: string[] = [];
    let totalChars = 0;
    for (const item of raw) {
      if (typeof item !== "string" || !item.trim()) {
        throw new TranslateRefusal(400, "Every text to translate must be a non-empty string.");
      }
      if (item.length > MAX_TEXT) {
        throw new TranslateRefusal(413, "One text is too long to translate.");
      }
      totalChars += item.length;
      texts.push(item);
    }
    if (totalChars > MAX_TOTAL_TEXT) {
      throw new TranslateRefusal(413, "That request carries too much text to translate at once.");
    }
    const allowed = await allowVisitor(
      request,
      env,
      "translate",
      positive(env.TRANSLATE_RATE_PER_MINUTE, 120),
      positive(env.TRANSLATE_RATE_PER_HOUR, 2000),
      open,
    );
    if (!allowed) {
      return json(
        429,
        { error: "You have translated a lot in a short time. Try again in a few minutes." },
        cors,
      );
    }
    if (!(await allowDaily("translate", positive(env.TRANSLATE_DAILY_CAP, 5000), open))) {
      return json(
        429,
        { error: "Translation has reached its limit for today. Try again tomorrow." },
        cors,
      );
    }
    const answer = await translateTexts(texts, source, target, open);
    return json(200, answer, cors);
  } catch (error) {
    if (error instanceof TranslateRefusal) {
      return json(error.status, { error: error.message }, cors);
    }
    console.error("pagefold translate:", error instanceof Error ? error.message : String(error));
    return json(502, { error: "Translation is not available right now." }, cors);
  }
}

// Open Library edition language counts.

/// A short normalized form of a title or author for matching and the cache key.
export function normalizeEditionText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function languagesOfEdition(entry: unknown): string[] {
  if (!entry || typeof entry !== "object") {
    return [];
  }
  const list = (entry as { languages?: unknown }).languages;
  if (!Array.isArray(list)) {
    return [];
  }
  const codes: string[] = [];
  for (const item of list) {
    if (typeof item === "string") {
      codes.push(item.trim().toLowerCase());
    } else if (item && typeof item === "object") {
      const key = (item as { key?: unknown }).key;
      if (typeof key === "string" && key.trim()) {
        codes.push(key.split("/").filter(Boolean).pop()!.toLowerCase());
      }
      const code = (item as { code?: unknown }).code;
      if (typeof code === "string" && code.trim()) {
        codes.push(code.trim().toLowerCase());
      }
    }
  }
  return codes.filter((code) => code.length > 0);
}

async function openLibraryGet(url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          accept: "application/json",
          "user-agent": "Pagefold/1.0 (https://pagefold.app; book edition counts)",
        },
      },
      EDITION_TIMEOUT_MS,
    );
  } catch {
    throw new TranslateRefusal(502, "The edition count is not available right now.");
  }
  if (!response.ok) {
    throw new TranslateRefusal(502, "The edition count is not available right now.");
  }
  try {
    return await response.json();
  } catch {
    throw new TranslateRefusal(502, "The edition count is not available right now.");
  }
}

export function scoreWork(doc: Json, titleKey: string, authorKeys: string[]): number {
  const docTitle = normalizeEditionText(typeof doc.title === "string" ? doc.title : "");
  let score = 0;
  if (docTitle && docTitle === titleKey) {
    score += 4;
  } else if (docTitle && (docTitle.includes(titleKey) || titleKey.includes(docTitle))) {
    score += 2;
  }
  const authors = Array.isArray(doc.author_name)
    ? (doc.author_name as unknown[]).filter((name): name is string => typeof name === "string")
    : [];
  const normalizedAuthors = authors.map(normalizeEditionText);
  if (authorKeys.length > 0 && normalizedAuthors.some((name) => authorKeys.includes(name))) {
    score += 2;
  } else if (
    authorKeys.length > 0 &&
    normalizedAuthors.some((name) =>
      authorKeys.some((asked) => name.includes(asked) || asked.includes(name)),
    )
  ) {
    score += 1;
  }
  return score;
}

async function fetchEditionCount(title: string, author: string): Promise<EditionCount> {
  const titleKey = normalizeEditionText(title);
  const authorKeys = author
    .split(/[,;&]/)
    .map(normalizeEditionText)
    .filter(Boolean);
  const query = [title, author].filter(Boolean).join(" ").trim();
  const searchUrl =
    `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}` +
    `&fields=title,author_name,first_publish_year,edition_count,key&limit=5`;
  const payload = await openLibraryGet(searchUrl);
  const docs =
    payload && typeof payload === "object" && Array.isArray((payload as { docs?: unknown }).docs)
      ? ((payload as { docs: unknown[] }).docs.filter(
          (doc): doc is Json => Boolean(doc) && typeof doc === "object",
        ) as Json[])
      : [];
  const usable = docs.filter(
    (doc) => typeof doc.key === "string" && (doc.key as string).startsWith("/works/"),
  );
  usable.sort((left, right) => scoreWork(right, titleKey, authorKeys) - scoreWork(left, titleKey, authorKeys));
  const chosen = usable[0];
  if (!chosen) {
    return { languages: 0, editions: 0, key: null };
  }
  const workKey = chosen.key as string;
  const editionCount =
    typeof chosen.edition_count === "number" && Number.isFinite(chosen.edition_count)
      ? Math.max(0, Math.trunc(chosen.edition_count))
      : 0;
  const editionsUrl = `https://openlibrary.org${workKey}/editions.json?limit=100`;
  let editionsPayload: unknown;
  try {
    editionsPayload = await openLibraryGet(editionsUrl);
  } catch {
    // The search answer still names the work. Return its edition count with no
    // known languages rather than failing the whole card.
    return { languages: 0, editions: editionCount, key: workKey };
  }
  const entries =
    editionsPayload &&
    typeof editionsPayload === "object" &&
    Array.isArray((editionsPayload as { entries?: unknown }).entries)
      ? ((editionsPayload as { entries: unknown[] }).entries as unknown[])
      : [];
  const languages = new Set<string>();
  for (const entry of entries) {
    for (const code of languagesOfEdition(entry)) {
      languages.add(code);
    }
  }
  return {
    languages: languages.size,
    editions: editionCount || entries.length,
    key: workKey,
  };
}

async function cachedEdition(
  hash: string,
  open: () => Promise<Db>,
): Promise<EditionCount | null> {
  const memory = editionMemory.get(hash);
  if (memory) {
    return memory;
  }
  try {
    const db = await open();
    const rows = await db.run(null, [
      {
        text: "select languages, editions, work_key from edition_counts where hash = $1",
        values: [hash],
      },
    ]);
    const row = rows[0]?.[0];
    if (row) {
      const found: EditionCount = {
        languages: Number(row.languages ?? 0),
        editions: Number(row.editions ?? 0),
        key: typeof row.work_key === "string" ? row.work_key : null,
      };
      editionMemory.set(hash, found);
      return found;
    }
  } catch {
    // A cache that cannot be read is not a failed count.
  }
  return null;
}

async function keepEdition(
  hash: string,
  title: string,
  author: string,
  count: EditionCount,
  open: () => Promise<Db>,
): Promise<void> {
  editionMemory.set(hash, count);
  try {
    const db = await open();
    await db.run(null, [
      {
        text: `insert into edition_counts (hash, title, author, languages, editions, work_key)
               values ($1, $2, $3, $4, $5, $6)
               on conflict (hash) do update set languages = excluded.languages,
                 editions = excluded.editions, work_key = excluded.work_key, made_at = now()`,
        values: [hash, title, author, count.languages, count.editions, count.key],
      },
    ]);
  } catch {
    // A cache that cannot be written is not a failed count.
  }
}

/// Read Open Library's edition language count for GET /v1/editions.
export async function handleEditions(
  request: Request,
  env: TranslateEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "GET") {
    return json(405, { error: "Edition counts are read with GET." }, cors);
  }
  const url = new URL(request.url);
  const title = (url.searchParams.get("title") ?? "").trim();
  const author = (url.searchParams.get("author") ?? "").trim();
  if (!title) {
    return json(400, { error: "A title is needed for the edition count." }, cors);
  }
  try {
    const allowed = await allowVisitor(
      request,
      env,
      "editions",
      positive(env.EDITIONS_RATE_PER_MINUTE, 300),
      positive(env.EDITIONS_RATE_PER_HOUR, 3000),
      open,
    );
    if (!allowed) {
      return json(429, { error: "Too many edition count requests. Try again in a few minutes." }, cors);
    }
    if (!(await allowDaily("editions", positive(env.EDITIONS_DAILY_CAP, 2000), open))) {
      return json(
        429,
        { error: "Edition counts have reached their limit for today. Try again tomorrow." },
        cors,
      );
    }
    const normalizedTitle = normalizeEditionText(title);
    const normalizedAuthor = normalizeEditionText(author);
    const hash = await sha256Hex(`${normalizedTitle}|${normalizedAuthor}`);
    const kept = await cachedEdition(hash, open);
    if (kept) {
      return json(200, { ...kept, cached: true }, cors);
    }
    const count = await fetchEditionCount(title, author);
    await keepEdition(hash, normalizedTitle, normalizedAuthor, count, open);
    return json(200, { ...count, cached: false }, cors);
  } catch (error) {
    if (error instanceof TranslateRefusal) {
      return json(error.status, { error: error.message }, cors);
    }
    console.error("pagefold editions:", asDbError(error).message);
    return json(502, { error: "The edition count is not available right now." }, cors);
  }
}
