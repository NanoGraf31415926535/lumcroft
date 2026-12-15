// A small dictionary for one selected word or short phrase.
//
// It uses dictionaryapi.dev, a free source with no key and no account. Answers
// are kept in localStorage, so a word that was looked up once opens at once and
// still opens when the source cannot be reached. Every failure is one plain
// sentence; copying the word is always a separate choice.

export interface DictionarySense {
  partOfSpeech: string;
  definition: string;
}

export interface DictionaryEntry {
  term: string;
  pronunciation: string;
  senses: DictionarySense[];
}

export type DictionaryResult =
  | { ok: true; entry: DictionaryEntry; cached: boolean }
  | { ok: false; message: string };

interface ApiDefinition {
  definition?: unknown;
}

interface ApiMeaning {
  partOfSpeech?: unknown;
  definitions?: unknown;
}

interface ApiEntry {
  word?: unknown;
  phonetic?: unknown;
  phonetics?: unknown;
  meanings?: unknown;
}

const CACHE_KEY = "pagefold.dictionary.v1";
const ENDPOINT = "https://api.dictionaryapi.dev/api/v2/entries/en/";
const REACH_MESSAGE =
  "The dictionary cannot be reached right now. Check your connection, or copy the word.";

function cleanLine(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/// Remove edge quotes and punctuation, and a trailing possessive, so a word
/// taken from a sentence can still be found by the source.
export function cleanDictionaryTerm(value: string): string {
  let text = value.trim().replace(/\s+/g, " ");
  let previous = "";
  while (text !== previous) {
    previous = text;
    text = text
      .replace(/^[\s"'“”‘’.,;:!?()[\]{}]+/, "")
      .replace(/[\s"'“”‘’.,;:!?()[\]{}]+$/, "")
      .replace(/['’]s$/i, "");
  }
  return text.trim();
}

/// Read the source's answer into the first two senses.
export function parseDictionary(payload: unknown, term: string): DictionaryEntry | null {
  if (!Array.isArray(payload)) {
    return null;
  }
  let word = term.trim();
  let pronunciation = "";
  const senses: DictionarySense[] = [];
  for (const raw of payload as ApiEntry[]) {
    if (!raw || typeof raw !== "object") {
      continue;
    }
    const listed = cleanLine(raw.word);
    if (listed) {
      word = listed;
    }
    if (!pronunciation) {
      pronunciation = cleanLine(raw.phonetic);
    }
    if (!pronunciation && Array.isArray(raw.phonetics)) {
      for (const phonetic of raw.phonetics as { text?: unknown }[]) {
        const text = cleanLine(phonetic?.text);
        if (text) {
          pronunciation = text;
          break;
        }
      }
    }
    if (!Array.isArray(raw.meanings)) {
      continue;
    }
    for (const meaning of raw.meanings as ApiMeaning[]) {
      if (senses.length >= 2) {
        break;
      }
      const part = cleanLine(meaning?.partOfSpeech);
      if (!Array.isArray(meaning?.definitions)) {
        continue;
      }
      for (const definition of meaning.definitions as ApiDefinition[]) {
        if (senses.length >= 2) {
          break;
        }
        const text = cleanLine(definition?.definition);
        if (text) {
          senses.push({ partOfSpeech: part, definition: text });
        }
      }
    }
    if (senses.length >= 2) {
      break;
    }
  }
  if (senses.length === 0) {
    return null;
  }
  return { term: word, pronunciation, senses };
}

interface StoredCache {
  [term: string]: DictionaryEntry;
}

export interface DictionaryOptions {
  fetchImpl?: typeof fetch;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  timeoutMs?: number;
}

function defaultStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/// A dictionary with a local cache and plain words for every failure.
export class DictionaryClient {
  private readonly memory = new Map<string, DictionaryEntry>();
  private readonly fetchImpl?: typeof fetch;
  private readonly storage: Pick<Storage, "getItem" | "setItem"> | null;
  private readonly timeoutMs: number;
  private loaded = false;

  constructor(options: DictionaryOptions = {}) {
    this.fetchImpl = options.fetchImpl;
    this.storage = options.storage === undefined ? defaultStorage() : options.storage;
    this.timeoutMs = options.timeoutMs ?? 8000;
  }

  private key(term: string): string {
    return cleanDictionaryTerm(term).toLowerCase();
  }

  private readStorage(): void {
    if (this.loaded) {
      return;
    }
    this.loaded = true;
    try {
      const raw = this.storage?.getItem(CACHE_KEY);
      if (!raw) {
        return;
      }
      const parsed = JSON.parse(raw) as StoredCache;
      if (!parsed || typeof parsed !== "object") {
        return;
      }
      for (const [key, entry] of Object.entries(parsed)) {
        if (
          entry &&
          typeof entry === "object" &&
          Array.isArray(entry.senses) &&
          entry.senses.length > 0
        ) {
          this.memory.set(key, entry);
        }
      }
    } catch {
      // A cache that cannot be read is simply empty.
    }
  }

  private writeStorage(): void {
    try {
      const out: StoredCache = {};
      for (const [key, entry] of this.memory) {
        out[key] = entry;
      }
      this.storage?.setItem(CACHE_KEY, JSON.stringify(out));
    } catch {
      // A full or closed store keeps the answer for this visit only.
    }
  }

  cached(term: string): DictionaryEntry | null {
    this.readStorage();
    return this.memory.get(this.key(term)) ?? null;
  }

  async lookup(term: string): Promise<DictionaryResult> {
    const query = term.trim().replace(/\s+/g, " ");
    if (!query) {
      return { ok: false, message: "Select a word to look up." };
    }
    this.readStorage();
    const key = this.key(query);
    const kept = this.memory.get(key);
    if (kept) {
      return { ok: true, entry: kept, cached: true };
    }
    const fetcher = this.fetchImpl ?? globalThis.fetch?.bind(globalThis);
    if (!fetcher) {
      return {
        ok: false,
        message: "The dictionary is not available here. Copy still works.",
      };
    }
    const clean = cleanDictionaryTerm(query);
    const candidates: string[] = [];
    for (const candidate of [query, query.toLowerCase(), clean.toLowerCase()]) {
      if (candidate && !candidates.includes(candidate)) {
        candidates.push(candidate);
      }
    }
    const controller =
      typeof AbortController === "function" ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;
    try {
      for (const candidate of candidates) {
        const response = await fetcher(`${ENDPOINT}${encodeURIComponent(candidate)}`, {
          headers: { accept: "application/json" },
          signal: controller?.signal,
        });
        const text = await response.text().catch(() => "");
        const trimmed = text.trim();
        const type = response.headers.get("content-type") ?? "";
        // A block page or a proxy notice is HTML, not an answer about the word.
        if (/text\/html/i.test(type) || trimmed.startsWith("<")) {
          return { ok: false, message: REACH_MESSAGE };
        }
        if (response.status === 404) {
          continue;
        }
        if (!response.ok) {
          return {
            ok: false,
            message: "The dictionary is having trouble right now. Copy still works.",
          };
        }
        let payload: unknown;
        try {
          payload = JSON.parse(text);
        } catch {
          return { ok: false, message: REACH_MESSAGE };
        }
        const entry = parseDictionary(payload, candidate);
        if (!entry) {
          return {
            ok: false,
            message: `The dictionary had no senses for “${query}”. Copy still works.`,
          };
        }
        this.memory.set(key, entry);
        this.writeStorage();
        return { ok: true, entry, cached: false };
      }
      return {
        ok: false,
        message: `No dictionary entry was found for “${query}”. Check the spelling, or copy the word.`,
      };
    } catch {
      return { ok: false, message: REACH_MESSAGE };
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }
}
