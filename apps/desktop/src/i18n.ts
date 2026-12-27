// The one language layer of Lumcroft.
//
// English is the source language. Every visible string in the app is written
// in English in the source and is translated here by the active locale file.
// Only the active language file is fetched on first paint; another language
// is fetched when the reader chooses it. `locales/en.json` is the English
// source catalogue and `locales/<lang>.json` holds the translations.
// `locales/site.json` holds the hand-written translations of the public site
// pages, keyed by language; its entries win over the generated catalogue.
//
// A saved choice lives in `localStorage["pagefold.lang"]` and in the account
// settings. On a signed-in load the account value wins over the local value.

export type LanguageCode =
  | "en"
  | "es"
  | "fr"
  | "de"
  | "it"
  | "pt"
  | "nl"
  | "pl"
  | "ru"
  | "uk"
  | "tr"
  | "ar"
  | "hi"
  | "zh-Hans"
  | "ja"
  | "ko";

export type LanguageDirection = "ltr" | "rtl";

export interface LanguageInfo {
  code: LanguageCode;
  /// The name in the language itself, shown in the picker.
  name: string;
  dir: LanguageDirection;
}

export const LANGUAGES: LanguageInfo[] = [
  { code: "en", name: "English", dir: "ltr" },
  { code: "es", name: "Español", dir: "ltr" },
  { code: "fr", name: "Français", dir: "ltr" },
  { code: "de", name: "Deutsch", dir: "ltr" },
  { code: "it", name: "Italiano", dir: "ltr" },
  { code: "pt", name: "Português", dir: "ltr" },
  { code: "nl", name: "Nederlands", dir: "ltr" },
  { code: "pl", name: "Polski", dir: "ltr" },
  { code: "ru", name: "Русский", dir: "ltr" },
  { code: "uk", name: "Українська", dir: "ltr" },
  { code: "tr", name: "Türkçe", dir: "ltr" },
  { code: "ar", name: "العربية", dir: "rtl" },
  { code: "hi", name: "हिन्दी", dir: "ltr" },
  { code: "zh-Hans", name: "简体中文", dir: "ltr" },
  { code: "ja", name: "日本語", dir: "ltr" },
  { code: "ko", name: "한국어", dir: "ltr" },
];

export const LANGUAGE_STORAGE_KEY = "pagefold.lang";

const SUPPORTED = new Set<string>(LANGUAGES.map((item) => item.code));

const AI_NAMES: Record<LanguageCode, string> = {
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
  it: "Italian",
  pt: "Portuguese",
  nl: "Dutch",
  pl: "Polish",
  ru: "Russian",
  uk: "Ukrainian",
  tr: "Turkish",
  ar: "Arabic",
  hi: "Hindi",
  "zh-Hans": "Chinese",
  ja: "Japanese",
  ko: "Korean",
};

/// The languages the book translator offers. The value is what the AI service
/// receives; the label is English source text that the language layer shows in
/// the current language.
export const AI_LANGUAGES: { value: string; label: string }[] = LANGUAGES.map((item) => ({
  value: AI_NAMES[item.code],
  label: AI_NAMES[item.code],
}));

/// The English name the book translator expects for a display language.
export function aiLanguageName(code: LanguageCode = active): string {
  return AI_NAMES[code];
}

/// The app language code for one AI language name or code.
export function aiLanguageCode(name: string): LanguageCode | null {
  const clean = name.trim().toLowerCase();
  if (!clean) {
    return null;
  }
  for (const item of LANGUAGES) {
    if (item.code.toLowerCase() === clean || AI_NAMES[item.code].toLowerCase() === clean) {
      return item.code;
    }
  }
  return null;
}

/// Map one tag such as `de-DE`, `pt-BR` or `zh-TW` to a supported language.
export function matchLanguageTag(tag: string): LanguageCode | null {
  const clean = tag.trim().replace(/_/g, "-").toLowerCase();
  if (!clean) {
    return null;
  }
  if (clean === "zh" || clean.startsWith("zh-")) {
    return "zh-Hans";
  }
  for (const code of LANGUAGES) {
    if (code.code.toLowerCase() === clean) {
      return code.code;
    }
  }
  const base = clean.split("-")[0] ?? clean;
  if (SUPPORTED.has(base)) {
    return base as LanguageCode;
  }
  return null;
}

/// The first supported language in the browser's ordered language list.
/// Unknown tags are skipped; when none matches, English is the answer.
export function languageFromTags(tags: readonly string[]): LanguageCode {
  for (const tag of tags) {
    const matched = matchLanguageTag(tag);
    if (matched) {
      return matched;
    }
  }
  return "en";
}

/// A valid supported code, or null.
export function validLanguage(value: unknown): LanguageCode | null {
  if (typeof value !== "string") {
    return null;
  }
  const clean = value.trim();
  if (SUPPORTED.has(clean)) {
    return clean as LanguageCode;
  }
  return matchLanguageTag(clean);
}

export function languageInfo(code: LanguageCode): LanguageInfo {
  return LANGUAGES.find((item) => item.code === code) ?? LANGUAGES[0]!;
}

export function systemLanguage(): LanguageCode {
  if (typeof navigator === "undefined") {
    return "en";
  }
  const languages = Array.isArray(navigator.languages) && navigator.languages.length > 0
    ? navigator.languages
    : navigator.language
      ? [navigator.language]
      : [];
  return languageFromTags(languages);
}

/// The saved local choice, or null when there is none or it is not supported.
export function chosenLocalLanguage(): LanguageCode | null {
  try {
    if (typeof localStorage === "undefined") {
      return null;
    }
    return validLanguage(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeLocalLanguage(code: LanguageCode): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, code);
    }
  } catch {
    // A private window can refuse storage; the choice still holds this visit.
  }
}

let active: LanguageCode = "en";
let dictionary: Record<string, string> = {};
let patterns: PatternEntry[] = [];
let literals: Array<[string, string]> = [];
let initialized = false;
let initPromise: Promise<void> | null = null;
let observer: MutationObserver | null = null;
let applying = false;

const cache = new Map<LanguageCode, Record<string, string>>();
const textRecords = new WeakMap<Text, { source: string; applied: string }>();
const attrRecords = new WeakMap<Element, Map<string, { source: string; applied: string }>>();
const listeners = new Set<() => void>();

interface PatternEntry {
  key: string;
  anchored: RegExp;
  global: RegExp;
  replacement: string;
  /// Capture group index -> placeholder number.
  order: number[];
}

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "CODE", "PRE", "TEXTAREA", "SVG"]);
const SKIP_SELECTOR = [
  ".flow",
  ".reader-flow",
  ".reader-text",
  ".book-content",
  ".book-body",
  ".book-text",
  ".preview-title",
  ".preview-author",
  ".preview-cover",
  ".store-card h3",
  ".store-cover",
  ".shelf-book-title",
  ".shelf-book-author",
  ".book-title",
  ".book-author",
  ".book-end-title",
  ".cover-page-title",
  ".continue-card h2",
  ".continue-card .byline",
  ".continue-preview-title",
  ".continue-preview-meta",
  ".details-description:not(.store-book-description)",
  ".details-chosen-copy",
  ".reader-talk-title",
  ".reader-talk-place",
  ".reader-talk-date",
  ".reader-talk-excerpt",
  ".shelf-who",
  ".details-cover",
  ".details-title",
  ".details-author",
  ".demo-book",
  ".demo-chapter",
  ".demo-running",
  ".demo-texts",
  ".demo-text",
  ".demo-measure",
  ".demo-source",
  ".chapter-title",
  ".contents-title",
  ".card-title",
  ".card-author",
  ".cover",
  ".store-author",
  ".highlight-quote",
  ".highlight-note",
  ".highlight-chapter",
  ".note-quote",
  ".bookmark-label",
  "[data-collection-id]",
  ".selection-preview",
  ".selection-quote",
  "[data-i18n-skip]",
  "[translate='no']",
  ".notranslate",
].join(",");

const META_KEYS = new Set(["description", "og:title", "og:description", "twitter:title", "twitter:description"]);
const TRANSLATED_ATTRS = ["title", "aria-label", "placeholder", "alt", "aria-valuetext", "content"];

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compilePattern(key: string, replacement: string): PatternEntry | null {
  const literal = key.replace(/\{\d+\}/g, "");
  if (!/[A-Za-z]{2}/.test(literal) || literal === replacement.replace(/\{\d+\}/g, "")) {
    return null;
  }
  const order: number[] = [];
  let source = "";
  let last = 0;
  const marker = /\{(\d+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(key))) {
    source += escapeRegex(key.slice(last, match.index));
    source += "([\\s\\S]+?)";
    order.push(Number(match[1]));
    last = match.index + match[0].length;
  }
  source += escapeRegex(key.slice(last));
  if (order.length === 0) {
    return null;
  }
  try {
    return {
      key,
      anchored: new RegExp(`^${source}$`),
      global: new RegExp(source, "g"),
      replacement,
      order,
    };
  } catch {
    return null;
  }
}

function fragmentsOf(key: string, value: string): Array<[string, string]> {
  const source = key.split(/\{(\d+)\}/);
  const target = value.split(/\{(\d+)\}/);
  const sourceOrder = source.filter((_, index) => index % 2 === 1).join(",");
  const targetOrder = target.filter((_, index) => index % 2 === 1).join(",");
  if (sourceOrder !== targetOrder) {
    return [];
  }
  const pairs: Array<[string, string]> = [];
  for (let index = 0; index < source.length; index += 2) {
    const from = source[index] ?? "";
    const to = target[index] ?? "";
    if (!from.trim() || !/[A-Za-z]/.test(from) || from === to) {
      continue;
    }
    pairs.push([from, to]);
  }
  return pairs;
}

function buildMatchers(next: Record<string, string>): void {
  patterns = [];
  const lit = new Map<string, string>();
  const fragments = new Map<string, { value: string; keyLength: number }>();
  for (const [key, value] of Object.entries(next)) {
    if (typeof value !== "string" || !value || value === key) {
      continue;
    }
    if (/\{\d+\}/.test(key)) {
      const pattern = compilePattern(key, value);
      const leading = /^\{\d+\}/.test(key);
      const pieces = fragmentsOf(key, value);
      // A leading placeholder pattern would match almost any sentence that
      // contains its fixed words. Use its fixed pieces as phrases instead,
      // and keep the anchored pattern only when the target reorders values.
      if (pattern && !leading) {
        patterns.push(pattern);
      } else if (pattern && leading && pieces.length === 0) {
        patterns.push(pattern);
      }
      for (const [from, to] of pieces) {
        const previous = fragments.get(from);
        if (
          !previous ||
          (previous.value === "" && to !== "") ||
          (to !== "" && key.length < previous.keyLength)
        ) {
          fragments.set(from, { value: to, keyLength: key.length });
        }
      }
    } else if (key.length >= 3 && /[A-Za-z]{2}/.test(key)) {
      lit.set(key, value);
    }
  }
  for (const [from, { value: to }] of fragments) {
    const existing = lit.get(from);
    if (existing === undefined || (existing === "" && to !== "")) {
      lit.set(from, to);
    }
  }
  literals = [...lit.entries()];
  patterns.sort((first, second) => second.key.length - first.key.length);
  literals.sort((first, second) => second[0].length - first[0].length);
}

function fill(template: string, order: number[], groups: string[]): string {
  let out = template;
  order.forEach((slot, index) => {
    out = out.split(`{${slot}}`).join(groups[index] ?? "");
  });
  return out;
}

function boundaryOk(text: string, start: number, end: number): boolean {
  const word = /[\p{L}\p{N}]/u;
  if (start > 0 && word.test(text[start - 1] ?? "") && word.test(text[start] ?? "")) {
    return false;
  }
  if (end < text.length && word.test(text[end - 1] ?? "") && word.test(text[end] ?? "")) {
    return false;
  }
  return true;
}

function translateCore(raw: string, depth = 0): string {
  if (active === "en") {
    return raw;
  }
  const core = raw.replace(/\s+/g, " ").trim();
  if (!core || !/[A-Za-z]/.test(core)) {
    return raw;
  }
  if (Object.prototype.hasOwnProperty.call(dictionary, core)) {
    const value = dictionary[core];
    return typeof value === "string" && value ? value : raw;
  }
  const capture = (value: string, deep = false): string => {
    const trimmed = value.trim();
    if (!trimmed) {
      return value;
    }
    const direct = dictionary[trimmed];
    if (direct) {
      return value.replace(trimmed, direct);
    }
    if (!deep || depth >= 4 || trimmed.length > 500) {
      return value;
    }
    const nested = translateCore(trimmed, depth + 1);
    return nested !== trimmed ? value.replace(trimmed, nested) : value;
  };
  for (const pattern of patterns) {
    const match = pattern.anchored.exec(core);
    if (match) {
      return fill(pattern.replacement, pattern.order, match.slice(1).map((value) => capture(value, true)));
    }
  }
  if (core.length > 500) {
    return raw;
  }
  const matches: Array<{ start: number; end: number; text: string }> = [];
  for (const [key, value] of literals) {
    if (key.length > core.length) {
      continue;
    }
    let from = 0;
    for (;;) {
      const index = core.indexOf(key, from);
      if (index === -1) {
        break;
      }
      if (boundaryOk(core, index, index + key.length)) {
        matches.push({ start: index, end: index + key.length, text: value });
      }
      from = index + Math.max(1, key.length);
    }
  }
  if (matches.length === 0) {
    return raw;
  }
  matches.sort((first, second) => first.start - second.start || second.end - second.start - (first.end - first.start));
  let result = "";
  let cursor = 0;
  for (const item of matches) {
    if (item.start < cursor) {
      continue;
    }
    result += core.slice(cursor, item.start) + item.text;
    cursor = item.end;
  }
  result += core.slice(cursor);
  return result === core ? raw : result;
}

function translateWhole(raw: string): string {
  if (active === "en") {
    return raw;
  }
  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw);
  if (!match) {
    return raw;
  }
  const lead = match[1] ?? "";
  const core = match[2] ?? "";
  const trail = match[3] ?? "";
  if (!core.trim()) {
    return raw;
  }
  const translated = translateCore(core);
  if (translated === core) {
    return raw;
  }
  return `${lead}${translated}${trail}`;
}

function skipped(element: Element | null, forAttribute = false): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const tag = node.tagName.toUpperCase();
    if (SKIP_TAGS.has(tag) && !(forAttribute && tag === "TEXTAREA")) {
      return true;
    }
    if (typeof node.matches === "function" && node.matches(SKIP_SELECTOR)) {
      return true;
    }
  }
  return false;
}

function applyTextNode(node: Text, force = false): void {
  const parent = node.parentElement;
  if (!parent || !parent.isConnected || skipped(parent)) {
    return;
  }
  const raw = node.nodeValue ?? "";
  let record = textRecords.get(node);
  let source: string;
  if (force && record) {
    source = record.source;
  } else if (record && raw === record.applied) {
    return;
  } else {
    source = raw;
  }
  const translated = translateWhole(source);
  if (record) {
    record.source = source;
    record.applied = translated;
  } else {
    record = { source, applied: translated };
    textRecords.set(node, record);
  }
  if (node.nodeValue !== translated) {
    node.nodeValue = translated;
  }
}

function shouldTranslateAttr(element: Element, name: string): boolean {
  if (!TRANSLATED_ATTRS.includes(name)) {
    return false;
  }
  if (name === "content") {
    if (element.tagName.toUpperCase() !== "META") {
      return false;
    }
    const key = element.getAttribute("name") ?? element.getAttribute("property") ?? "";
    if (!META_KEYS.has(key)) {
      return false;
    }
  }
  return true;
}

function applyAttribute(element: Element, name: string, force = false): void {
  if (!element.isConnected || skipped(element, true) || !shouldTranslateAttr(element, name)) {
    return;
  }
  const raw = element.getAttribute(name) ?? "";
  if (!raw) {
    return;
  }
  let records = attrRecords.get(element);
  if (!records) {
    records = new Map();
    attrRecords.set(element, records);
  }
  let record = records.get(name);
  let source: string;
  if (force && record) {
    source = record.source;
  } else if (record && raw === record.applied) {
    return;
  } else {
    source = raw;
  }
  const translated = translateWhole(source);
  if (record) {
    record.source = source;
    record.applied = translated;
  } else {
    record = { source, applied: translated };
    records.set(name, record);
  }
  if (element.getAttribute(name) !== translated) {
    element.setAttribute(name, translated);
  }
}

function translateTree(root: Node, force = false): void {
  if (typeof document === "undefined") {
    return;
  }
  if (root.nodeType === 1 && !(root as Element).isConnected) {
    return;
  }
  if (root.nodeType === 3) {
    applyTextNode(root as Text, force);
    return;
  }
  if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) {
    return;
  }
  const elements: Element[] = [];
  if (root.nodeType === 1) {
    elements.push(root as Element);
  }
  if (typeof (root as ParentNode).querySelectorAll === "function") {
    elements.push(...(root as ParentNode).querySelectorAll("*"));
  }
  for (const element of elements) {
    for (const name of TRANSLATED_ATTRS) {
      if (element.hasAttribute(name)) {
        applyAttribute(element, name, force);
      }
    }
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null = walker.nextNode();
  while (node) {
    applyTextNode(node as Text, force);
    node = walker.nextNode();
  }
}

function retranslateAll(): void {
  if (typeof document === "undefined" || !document.documentElement) {
    return;
  }
  applying = true;
  try {
    translateTree(document.documentElement, true);
  } finally {
    applying = false;
  }
}

function translateDocument(): void {
  if (typeof document === "undefined" || !document.documentElement) {
    return;
  }
  applying = true;
  try {
    translateTree(document.documentElement, false);
  } finally {
    applying = false;
  }
}

function handleMutations(records: MutationRecord[]): void {
  if (active === "en" || applying) {
    return;
  }
  applying = true;
  try {
    for (const record of records) {
      if (record.type === "characterData") {
        applyTextNode(record.target as Text, false);
      } else if (record.type === "attributes" && record.attributeName) {
        applyAttribute(record.target as Element, record.attributeName, false);
      } else if (record.type === "childList") {
        for (const node of record.addedNodes) {
          if (node.nodeType === 3) {
            applyTextNode(node as Text, false);
          } else if (node.nodeType === 1 && (node as Element).isConnected) {
            translateTree(node, false);
          }
        }
      }
    }
  } finally {
    applying = false;
  }
}

function installObserver(): void {
  if (observer || typeof MutationObserver === "undefined" || typeof document === "undefined") {
    return;
  }
  observer = new MutationObserver(handleMutations);
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: TRANSLATED_ATTRS,
  });
}

function applyDocumentLanguage(): void {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = active;
    const info = languageInfo(active);
    document.documentElement.dir = info.dir;
    document.documentElement.dataset.lang = active;
  }
}

let siteStrings: Record<string, Record<string, string>> | null = null;

/// The hand-written site translations, by language. One small file for the
/// public pages, fetched once beside the generated catalogue.
async function loadSiteStrings(): Promise<Record<string, Record<string, string>>> {
  if (siteStrings) {
    return siteStrings;
  }
  if (typeof fetch === "undefined") {
    return {};
  }
  try {
    const response = await fetch("/locales/site.json", {
      headers: { accept: "application/json" },
      cache: "no-cache",
    });
    if (!response.ok) {
      return {};
    }
    const data = (await response.json()) as unknown;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return {};
    }
    const out: Record<string, Record<string, string>> = {};
    for (const [lang, table] of Object.entries(data as Record<string, unknown>)) {
      if (!table || typeof table !== "object" || Array.isArray(table)) {
        continue;
      }
      const values: Record<string, string> = {};
      for (const [key, value] of Object.entries(table as Record<string, unknown>)) {
        if (typeof value === "string" && value) {
          values[key] = value;
        }
      }
      out[lang] = values;
    }
    siteStrings = out;
    return out;
  } catch {
    return {};
  }
}

async function loadLocale(code: LanguageCode): Promise<Record<string, string> | null> {
  const cached = cache.get(code);
  if (cached) {
    return cached;
  }
  if (typeof fetch === "undefined") {
    return null;
  }
  try {
    const response = await fetch(`/locales/${code}.json`, {
      headers: { accept: "application/json" },
      cache: "no-cache",
    });
    if (!response.ok) {
      return null;
    }
    const data = (await response.json()) as unknown;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return null;
    }
    let next: Record<string, string> = {};
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (typeof value === "string") {
        next[key] = value;
      }
    }
    const site = (await loadSiteStrings())[code];
    if (site) {
      next = { ...next, ...site };
    }
    cache.set(code, next);
    return next;
  } catch {
    return null;
  }
}

/// Load and apply the first language. Call this before mounting a page.
export async function initLanguage(): Promise<void> {
  if (typeof document === "undefined") {
    return;
  }
  if (initialized) {
    return initPromise ?? undefined;
  }
  initPromise = (async () => {
    const wanted = chosenLocalLanguage() ?? systemLanguage();
    let code = wanted;
    let next = await loadLocale(code);
    if (!next && code !== "en") {
      next = await loadLocale("en");
      code = "en";
    }
    if (!next) {
      next = {};
      code = "en";
    }
    active = code;
    dictionary = next;
    buildMatchers(dictionary);
    applyDocumentLanguage();
    if (code !== "en") {
      translateDocument();
    }
    installObserver();
    initialized = true;
  })();
  return initPromise;
}

export function currentLanguage(): LanguageCode {
  return active;
}

export function currentDirection(): LanguageDirection {
  return languageInfo(active).dir;
}

export function isRtl(): boolean {
  return currentDirection() === "rtl";
}

/// Change the language in place. The new locale file loads on demand; a failed
/// load leaves the current language and the saved choice untouched.
export async function setLanguage(code: string, options: { persist?: boolean } = {}): Promise<boolean> {
  const target = validLanguage(code);
  if (!target) {
    return false;
  }
  const persist = options.persist !== false;
  if (target === active && cache.has(target)) {
    if (persist) {
      writeLocalLanguage(target);
    }
    return true;
  }
  const next = await loadLocale(target);
  if (!next) {
    return false;
  }
  if (persist) {
    writeLocalLanguage(target);
  }
  active = target;
  dictionary = next;
  buildMatchers(dictionary);
  applyDocumentLanguage();
  if (initialized) {
    retranslateAll();
  } else {
    translateDocument();
  }
  for (const listener of listeners) {
    listener();
  }
  return true;
}

/// The account setting wins over the local choice on a signed-in load.
export async function adoptAccountLanguage(value: unknown): Promise<boolean> {
  const code = validLanguage(value);
  if (!code) {
    return false;
  }
  const ok = await setLanguage(code, { persist: true });
  return ok;
}

/// Hear about a change of the active language.
export function onLanguageChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
