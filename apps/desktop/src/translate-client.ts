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

const STORAGE_KEY = "pagefold.translate.v1";
const LOCAL_LIMIT = 160;
/// The most paragraphs in one request. A short list keeps one stubborn
/// paragraph from failing a whole page and keeps the request inside the
/// Worker's time budget.
const REQUEST_TEXTS = 8;
/// A long paragraph is split here before it reaches the Worker's size check.
const LONG_TEXT = 12_000;
const ATTEMPTS = 2;
const local = new Map<string, string>();
let loaded = false;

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
      if (typeof value === "string") {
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
): Promise<{ texts: string[]; detected: string }> {
  throwIfAborted(signal);
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(`${workerBase()}/v1/translate`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      credentials: "include",
      body: JSON.stringify({ texts, source, target }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`The translation service answered ${response.status}.`);
    }
    const body = (await response.json()) as {
      texts?: unknown;
      detected?: unknown;
    };
    const rows = Array.isArray(body.texts) ? body.texts : [];
    if (rows.length !== texts.length || rows.some((row) => typeof row !== "string")) {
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

/// Split a very long paragraph into pieces that fit one request.
export function splitLongText(text: string): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= LONG_TEXT) {
    return [clean];
  }
  const pieces: string[] = [];
  let rest = clean;
  while (rest.length > LONG_TEXT) {
    let cut = rest.lastIndexOf(" ", LONG_TEXT);
    if (cut < Math.floor(LONG_TEXT * 0.5)) {
      cut = LONG_TEXT;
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

async function requestWithRetry(
  texts: string[],
  target: string,
  source: string,
  signal?: AbortSignal,
): Promise<{ texts: string[]; detected: string }> {
  let last: unknown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    throwIfAborted(signal);
    try {
      return await requestTranslation(texts, target, source, signal);
    } catch (error) {
      last = error;
      if (signal?.aborted) {
        throw error;
      }
      if (attempt < ATTEMPTS - 1) {
        await pause(300, signal);
      }
    }
  }
  throw last instanceof Error
    ? last
    : new Error("The translation service did not answer.");
}

/// Translate the missing texts in small groups. If one group fails, each
/// paragraph in it gets its own retry, so one bad paragraph cannot block the
/// rest of the page. Every returned text is non-empty.
async function translateMissing(
  missing: string[],
  target: string,
  source: string,
  signal?: AbortSignal,
): Promise<{ byText: Map<string, string>; detected: string }> {
  const byText = new Map<string, string>();
  let detected = "";
  let firstError: unknown = null;
  for (let start = 0; start < missing.length; start += REQUEST_TEXTS) {
    throwIfAborted(signal);
    const chunk = missing.slice(start, start + REQUEST_TEXTS);
    let values: string[] | null = null;
    try {
      const answer = await requestWithRetry(chunk, target, source, signal);
      if (answer.detected && !detected) {
        detected = answer.detected;
      }
      if (
        answer.texts.length === chunk.length &&
        answer.texts.every((value) => typeof value === "string" && value.trim())
      ) {
        values = answer.texts;
      }
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      firstError = error;
    }
    if (values) {
      chunk.forEach((text, index) => {
        const translated = values![index]!;
        byText.set(text, translated);
        local.set(cacheKey(source, target, text), translated);
      });
      continue;
    }
    // Retry one paragraph at a time in order, so a refused page never turns
    // into a burst of parallel requests.
    const results: (string | null)[] = [];
    for (const text of chunk) {
      throwIfAborted(signal);
      let last: unknown = firstError;
      let translatedFound: string | null = null;
      for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
        throwIfAborted(signal);
        try {
          const one = await requestTranslation([text], target, source, signal);
          if (one.detected && !detected) {
            detected = one.detected;
          }
          const translated = one.texts[0];
          if (typeof translated === "string" && translated.trim()) {
            translatedFound = translated;
            break;
          }
        } catch (error) {
          last = error;
          if (signal?.aborted) {
            throw error;
          }
          if (attempt < ATTEMPTS - 1) {
            await pause(250, signal);
          }
        }
      }
      if (translatedFound === null && firstError === null) {
        firstError = last;
      }
      results.push(translatedFound);
    }
    throwIfAborted(signal);
    let complete = true;
    chunk.forEach((text, index) => {
      const translated = results[index];
      if (typeof translated === "string" && translated.trim()) {
        byText.set(text, translated);
        local.set(cacheKey(source, target, text), translated);
      } else {
        complete = false;
      }
    });
    if (!complete) {
      saveLocal();
      throw firstError instanceof Error
        ? firstError
        : new Error("One paragraph could not be translated.");
    }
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
): Promise<TranslatedTexts> {
  throwIfAborted(signal);
  loadLocal();
  const cleanTarget = googleLanguage(target || "en");
  const cleanSource = source.trim() || "auto";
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

  const fetched = await translateMissing(missing, cleanTarget, cleanSource, signal);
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
