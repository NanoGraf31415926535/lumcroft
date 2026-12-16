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

async function requestTranslation(
  texts: string[],
  target: string,
  source: string,
): Promise<{ texts: string[]; detected: string }> {
  const controller = new AbortController();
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
  }
}

/// Translate a list of paragraphs into `target`. The local cache answers
/// repeated paragraphs at once; only the missing paragraphs reach the Worker.
export async function translateTexts(
  texts: string[],
  target: string,
  source = "auto",
): Promise<TranslatedTexts> {
  loadLocal();
  const cleanTarget = googleLanguage(target || "en");
  const cleanSource = source.trim() || "auto";
  const answer = new Array<string>(texts.length);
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
    } else if (!missing.includes(clean)) {
      missing.push(clean);
    }
  });

  if (missing.length === 0) {
    return { texts: answer, detected: "", cached: true };
  }

  const fetched = await requestTranslation(missing, cleanTarget, cleanSource);
  const byText = new Map<string, string>();
  missing.forEach((text, index) => {
    const translated = fetched.texts[index] ?? text;
    byText.set(text, translated);
    local.set(cacheKey(cleanSource, cleanTarget, text), translated);
  });
  saveLocal();
  texts.forEach((text, index) => {
    const clean = text.trim();
    if (answer[index] !== undefined) {
      return;
    }
    answer[index] = byText.get(clean) ?? text;
  });
  return {
    texts: answer,
    detected: fetched.detected,
    cached: hits === texts.length,
  };
}
