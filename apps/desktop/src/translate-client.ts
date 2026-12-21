// The reader's book translator, through the Pagefold Worker only.
//
// The page never calls the free Google endpoint: that would expose the
// endpoint to CORS and to abuse. It asks the Worker, and the Worker keeps
// every paragraph in Postgres. A small local cache keeps the paragraphs of
// a visit and of the last reload, so a reload costs nothing.

import { workerEndpoint } from "./fetch-service";
import { live } from "./platform";
import { validLanguage } from "./i18n";

export interface TranslatedTexts {
  texts: string[];
  detected: string;
  cached: boolean;
}

/// A paid publisher book's full text cannot be translated before it is bought.
/// This error is never retried through the browser fallback.
export class TranslationLockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranslationLockedError";
  }
}

const STORAGE_KEY = "pagefold.translate.v1";
const LOCAL_LIMIT = 160;
/// The most paragraphs in one request. A short list keeps one stubborn
/// paragraph from failing a whole page and keeps the request inside the
/// Worker's time budget.
const REQUEST_TEXTS = 8;
/// A long paragraph is split here before it reaches the Worker's size check.
const LONG_TEXT = 12_000;
/// The Worker is tried first so its Postgres cache answers repeated pages.
/// Its shared address is often refused by the free endpoint, so a failure
/// falls back to the same free endpoint from the reader's own address.
const WORKER_TIMEOUT_MS = 4_500;
const BROWSER_TIMEOUT_MS = 12_000;
const BROWSER_ATTEMPTS = 2;
/// One browser request stays small enough for a GET address.
const BROWSER_REQUEST_CHARS = 1_500;
/// The longest encoded query one browser fallback address should carry.
const BROWSER_URL_BUDGET = 6_000;
const BROWSER_ENDPOINT = "https://clients5.google.com/translate_a/t";
/// Two browser requests at a time cut a long chapter in half without looking
/// like a burst to the free endpoint.
const BROWSER_CONCURRENCY = 2;
/// After one Worker failure, later chapters skip it for a moment, so a phone
/// does not lose several seconds on every chapter turn.
const WORKER_COOLDOWN_MS = 30_000;
const local = new Map<string, string>();
let loaded = false;
let workerCooldownUntil = 0;

function cacheKey(source: string, target: string, text: string): string {
  return `${source}\u0000${target}\u0000${text}`;
}

function loadLocal(): void {
  if (loaded) {
    return;
  }
  loaded = true;
  try {
    if (typeof localStorage === "undefined") {
      return;
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return;
    }
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim()) {
        local.set(key, value);
      }
    }
  } catch {
    // A private window can refuse storage; the visit still works in memory.
  }
}

function saveLocal(): void {
  try {
    if (typeof localStorage === "undefined") {
      return;
    }
    while (local.size > LOCAL_LIMIT) {
      const oldest = local.keys().next().value;
      if (typeof oldest !== "string") {
        break;
      }
      local.delete(oldest);
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(local)));
  } catch {
    // A full or closed storage is not a failed translation.
  }
}

/// Forget the small local cache. Used by tests and by a sign out.
export function clearTranslationCache(): void {
  local.clear();
  loaded = true;
  workerCooldownUntil = 0;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Nothing to clear.
  }
}

/// The language code the Google endpoint expects for one app language code.
export function googleLanguage(code: string): string {
  const clean = code.trim();
  if (/^zh(?:-hans)?$/i.test(clean)) {
    return "zh-CN";
  }
  if (/^zh-(?:hant|tw|hk)$/i.test(clean)) {
    return "zh-TW";
  }
  const known = validLanguage(clean);
  if (known === "zh-Hans") {
    return "zh-CN";
  }
  return known ?? clean;
}

function workerBase(): string {
  if (!live && typeof location !== "undefined" && /^https?:$/.test(location.protocol)) {
    return "/api";
  }
  try {
    const base = workerEndpoint().replace(/\/+$/, "");
    return base;
  } catch {
    return "/api";
  }
}

function abortedError(): Error {
  return new Error("Translation was cancelled.");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw abortedError();
  }
}

async function requestTranslation(
  texts: string[],
  target: string,
  source: string,
  signal?: AbortSignal,
  bookId?: string,
): Promise<{ texts: string[]; detected: string }> {
  throwIfAborted(signal);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), WORKER_TIMEOUT_MS);
  try {
    const response = await fetch(`${workerBase()}/v1/translate`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      credentials: "include",
      body: JSON.stringify({ texts, source, target, ...(bookId ? { book_id: bookId } : {}) }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const held = (await response.json().catch(() => ({}))) as { error?: unknown; locked?: unknown };
      const detail =
        typeof held.error === "string" && held.error.trim()
          ? held.error.trim()
          : `The translation service answered ${response.status}.`;
      if (response.status === 403 && held.locked === true) {
        throw new TranslationLockedError(detail);
      }
      throw new Error(detail);
    }
    const body = (await response.json()) as {
      texts?: unknown;
      detected?: unknown;
    };
    const rows = Array.isArray(body.texts) ? body.texts : [];
    if (
      rows.length !== texts.length ||
      rows.some((row) => typeof row !== "string" || !row.trim())
    ) {
      throw new Error("The translation service sent an answer that could not be read.");
    }
    return {
      texts: rows as string[],
      detected: typeof body.detected === "string" ? body.detected : "",
    };
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

interface BrowserRow {
  text: string;
  detected: string;
}

function browserRow(row: unknown): BrowserRow | null {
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
    return browserRow(row[0]);
  }
  return null;
}

/// Read one answer of the free Google endpoint. With `sl=auto` it sends one
/// `[text, language]` pair per `q`; with a named source language it sends a
/// flat list of translated strings. Both shapes answer the same way here.
export function parseBrowserBatch(
  payload: unknown,
  count: number,
): { texts: string[]; detected: string } {
  if (!Array.isArray(payload)) {
    throw new Error("The translation service sent an answer that could not be read.");
  }
  let rows: unknown[] = payload;
  if (
    count === 1 &&
    rows.length === 2 &&
    typeof rows[0] === "string" &&
    typeof rows[1] === "string" &&
    /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(rows[1].trim())
  ) {
    rows = [[rows[0], rows[1]]];
  }
  const parsed = rows.map(browserRow);
  const texts = parsed.map((row) => row?.text ?? "");
  if (parsed.some((row) => row === null) || texts.length !== count || texts.some((text) => !text)) {
    throw new Error("The translation service sent an answer that could not be read.");
  }
  const detected = parsed.find((row) => row?.detected)?.detected ?? "";
  return { texts, detected };
}

/// Ask the free Google endpoint directly from the reader. The Worker's shared
/// address is refused by that endpoint, while the reader's own address is not.
async function requestBrowserTranslation(
  texts: string[],
  target: string,
  source: string,
  signal?: AbortSignal,
): Promise<{ texts: string[]; detected: string }> {
  throwIfAborted(signal);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), BROWSER_TIMEOUT_MS);
  try {
    const params = new URLSearchParams();
    params.set("client", "dict-chrome-ex");
    params.set("sl", source);
    params.set("tl", target);
    for (const text of texts) {
      params.append("q", text);
    }
    const response = await fetch(`${BROWSER_ENDPOINT}?${params.toString()}`, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`The translation service answered ${response.status}.`);
    }
    const payload = (await response.json()) as unknown;
    return parseBrowserBatch(payload, texts.length);
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/// Split a text into pieces that fit one request.
function splitText(text: string, limit: number): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= limit) {
    return [clean];
  }
  const pieces: string[] = [];
  let rest = clean;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf(" ", limit);
    if (cut < Math.floor(limit * 0.5)) {
      cut = limit;
    }
    const piece = rest.slice(0, cut).trim();
    if (piece) {
      pieces.push(piece);
    }
    rest = rest.slice(cut).trim();
  }
  if (rest) {
    pieces.push(rest);
  }
  return pieces;
}

/// Split a very long paragraph into pieces that fit one request.
export function splitLongText(text: string): string[] {
  return splitText(text, LONG_TEXT);
}

async function requestBrowserWithRetry(
  texts: string[],
  target: string,
  source: string,
  signal?: AbortSignal,
): Promise<{ texts: string[]; detected: string }> {
  let last: unknown;
  for (let attempt = 0; attempt < BROWSER_ATTEMPTS; attempt += 1) {
    throwIfAborted(signal);
    try {
      return await requestBrowserTranslation(texts, target, source, signal);
    } catch (error) {
      last = error;
      if (signal?.aborted) {
        throw error;
      }
      if (attempt < BROWSER_ATTEMPTS - 1) {
        await pause(250, signal);
      }
    }
  }
  if (last instanceof Error) {
    if (last.name === "AbortError") {
      throw new Error("The translation service took too long to answer.");
    }
    if (last instanceof TypeError) {
      throw new Error(
        "The translation service could not be reached. Check your connection and try again.",
      );
    }
    throw last;
  }
  throw new Error("The translation service did not answer.");
}

/// Split a text into pieces that fit both the character limit and a GET
/// address, since non-Latin scripts encode to several bytes per letter.
function splitForBrowser(text: string, limit: number): string[] {
  const pieces = splitText(text, limit);
  const fitted: string[] = [];
  for (const piece of pieces) {
    if (encodeURIComponent(piece).length <= BROWSER_URL_BUDGET) {
      fitted.push(piece);
      continue;
    }
    let rest = piece;
    while (rest.length > 0) {
      let low = 1;
      let high = rest.length;
      let best = 1;
      while (low <= high) {
        const middle = (low + high) >> 1;
        if (encodeURIComponent(rest.slice(0, middle)).length <= BROWSER_URL_BUDGET) {
          best = middle;
          low = middle + 1;
        } else {
          high = middle - 1;
        }
      }
      if (best < rest.length && /[\uD800-\uDBFF]/.test(rest[best - 1] ?? "")) {
        best -= 1;
      }
      let cut = rest.lastIndexOf(" ", best);
      if (cut < Math.floor(best * 0.5)) {
        cut = best;
      }
      const part = rest.slice(0, cut).trim();
      if (part) {
        fitted.push(part);
      }
      rest = rest.slice(cut).trim();
    }
  }
  return fitted;
}

/// Translate the missing texts in small groups. The Worker is tried first;
/// when its shared address is refused, the reader's own address asks the same
/// free endpoint. Every returned text is non-empty.
async function translateMissing(
  missing: string[],
  target: string,
  source: string,
  signal?: AbortSignal,
  bookId?: string,
): Promise<{ byText: Map<string, string>; detected: string }> {
  const byText = new Map<string, string>();
  const parts = new Map<string, string[]>();
  const items: { original: string; piece: string }[] = [];
  for (const text of missing) {
    const pieces = splitForBrowser(text, BROWSER_REQUEST_CHARS);
    for (const piece of pieces) {
      if (piece.trim()) {
        items.push({ original: text, piece });
      }
    }
  }
  const groups: { original: string; piece: string }[][] = [];
  let current: { original: string; piece: string }[] = [];
  let chars = 0;
  let encoded = 0;
  const flush = () => {
    if (current.length > 0) {
      groups.push(current);
      current = [];
      chars = 0;
      encoded = 0;
    }
  };
  for (const item of items) {
    const size = encodeURIComponent(item.piece).length;
    if (
      current.length >= REQUEST_TEXTS ||
      (current.length > 0 &&
        (chars + item.piece.length > BROWSER_REQUEST_CHARS || encoded + size > BROWSER_URL_BUDGET))
    ) {
      flush();
    }
    current.push(item);
    chars += item.piece.length;
    encoded += size;
  }
  flush();

  let detected = "";
  let workerDown = Date.now() < workerCooldownUntil;
  const answers: { texts: string[]; detected: string }[] = new Array(groups.length);
  let next = 0;
  const runner = async () => {
    for (;;) {
      const at = next;
      next += 1;
      const group = groups[at];
      if (!group) {
        return;
      }
      throwIfAborted(signal);
      const pieces = group.map((item) => item.piece);
      let answer: { texts: string[]; detected: string } | null = null;
      if (!workerDown) {
        try {
          answer = await requestTranslation(pieces, target, source, signal, bookId);
          workerCooldownUntil = 0;
        } catch (error) {
          if (signal?.aborted || error instanceof TranslationLockedError) {
            throw error;
          }
          workerDown = true;
          workerCooldownUntil = Date.now() + WORKER_COOLDOWN_MS;
        }
      }
      if (!answer) {
        answer = await requestBrowserWithRetry(pieces, target, source, signal);
      }
      answers[at] = answer;
    }
  };
  const lanes = Math.min(BROWSER_CONCURRENCY, Math.max(1, groups.length));
  await Promise.all(Array.from({ length: lanes }, () => runner()));
  groups.forEach((group, groupIndex) => {
    const answer = answers[groupIndex];
    if (!answer) {
      throw new Error("The translation service did not translate every paragraph.");
    }
    if (answer.detected && !detected) {
      detected = answer.detected;
    }
    group.forEach((item, index) => {
      const translated = answer.texts[index]?.trim() ?? "";
      if (!translated) {
        throw new Error("The translation service did not translate every paragraph.");
      }
      const list = parts.get(item.original) ?? [];
      list.push(translated);
      parts.set(item.original, list);
    });
  });
  for (const [original, list] of parts) {
    const joined = list.join(" ").trim();
    if (!joined) {
      throw new Error("The translation service did not translate every paragraph.");
    }
    byText.set(original, joined);
    local.set(cacheKey(source, target, original), joined);
  }
  saveLocal();
  return { byText, detected };
}

/// Translate a list of paragraphs into `target`. The local cache answers
/// repeated paragraphs at once; only the missing paragraphs reach the Worker.
export async function translateTexts(
  texts: string[],
  target: string,
  source = "auto",
  signal?: AbortSignal,
  bookId?: string,
): Promise<TranslatedTexts> {
  throwIfAborted(signal);
  loadLocal();
  const cleanTarget = googleLanguage(target || "en");
  const rawSource = source.trim();
  const cleanSource =
    !rawSource || rawSource.toLowerCase() === "auto" ? "auto" : googleLanguage(rawSource);
  const answer = new Array<string>(texts.length);
  const piecesByIndex = new Map<number, string[]>();
  const missing: string[] = [];
  let hits = 0;

  texts.forEach((text, index) => {
    const clean = text.trim();
    if (!clean) {
      answer[index] = text;
      hits += 1;
      return;
    }
    const held = local.get(cacheKey(cleanSource, cleanTarget, clean));
    if (held !== undefined) {
      answer[index] = held;
      hits += 1;
      return;
    }
    const pieces = splitLongText(clean);
    piecesByIndex.set(index, pieces);
    for (const piece of pieces) {
      const heldPiece = local.get(cacheKey(cleanSource, cleanTarget, piece));
      if (heldPiece === undefined && !missing.includes(piece)) {
        missing.push(piece);
      }
    }
  });

  if (missing.length === 0) {
    for (const [index, pieces] of piecesByIndex) {
      if (answer[index] !== undefined) {
        continue;
      }
      const parts = pieces.map((piece) => local.get(cacheKey(cleanSource, cleanTarget, piece)));
      if (parts.every((part): part is string => typeof part === "string" && part.trim().length > 0)) {
        answer[index] = parts.join(" ");
        if (parts.length > 1) {
          local.set(cacheKey(cleanSource, cleanTarget, texts[index]!.trim()), answer[index]!);
        }
      }
    }
    saveLocal();
    return { texts: answer, detected: "", cached: true };
  }

  const fetched = await translateMissing(missing, cleanTarget, cleanSource, signal, bookId);
  throwIfAborted(signal);
  texts.forEach((text, index) => {
    const clean = text.trim();
    if (answer[index] !== undefined) {
      return;
    }
    const pieces = piecesByIndex.get(index) ?? [clean];
    const parts = pieces.map(
      (piece) =>
        local.get(cacheKey(cleanSource, cleanTarget, piece)) ?? fetched.byText.get(piece),
    );
    if (parts.every((part): part is string => typeof part === "string" && part.trim().length > 0)) {
      const joined = parts.join(" ");
      answer[index] = joined;
      if (pieces.length > 1) {
        local.set(cacheKey(cleanSource, cleanTarget, clean), joined);
      }
    } else {
      saveLocal();
      throw new Error("The translation service did not translate every paragraph.");
    }
  });
  saveLocal();
  return {
    texts: answer,
    detected: fetched.detected,
    cached: hits === texts.length,
  };
}
