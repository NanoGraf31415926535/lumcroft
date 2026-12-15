#!/usr/bin/env node
// Build the Pagefold locale files with the free Google Translate endpoint.
//
// Usage (from the repo root):
//   node scripts/translate-locales.mjs              fill missing entries for all 15 target languages
//   node scripts/translate-locales.mjs --refresh-en rebuild the source catalogue, then fill missing entries
//   node scripts/translate-locales.mjs --langs de,fr
//   node scripts/translate-locales.mjs --force      translate every entry again (overrides still win)
//
// English is the source. `locales/en.json` maps each English source string to
// itself. `locales/<lang>.json` has the same keys and the translated value.
// `locales/overrides.json` holds hand fixes. It is merged last, so a rerun
// never loses a hand fix. Only missing entries are sent to the service, so a
// rerun after a new string is added costs one or two requests.

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(resolve(fileURLToPath(new URL("..", import.meta.url)), "apps/desktop/package.json"));
const ts = require("typescript");

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const LOCALES = resolve(ROOT, "locales");
const EN_PATH = resolve(LOCALES, "en.json");
const OVERRIDES_PATH = resolve(LOCALES, "overrides.json");
const ENDPOINT = "https://translate.googleapis.com/translate_a/single";
const CHUNK_CHARS = 1500;
const REQUEST_DELAY_MS = 180;

export const LANGUAGES = [
  "en",
  "es",
  "fr",
  "de",
  "it",
  "pt",
  "nl",
  "pl",
  "ru",
  "uk",
  "tr",
  "ar",
  "hi",
  "zh-Hans",
  "ja",
  "ko",
];

// Text that stays as it is in every language: the product name, formats,
// company names and keyboard letters. Values that are only symbols or code
// are never collected.
const KEEP_AS_IS = new Set([
  "Pagefold",
  "GitHub",
  "EPUB",
  "PDF",
  "Markdown",
  "HTML",
  "DOCX",
  "TXT",
  "FB2",
  "MIT",
  "Cmd",
  "Ctrl",
  "Alt",
  "Shift",
  "Tab",
  "Esc",
  "Enter",
  "Space",
  "Formspree",
  "Google",
  "Neon",
  "Cloudflare",
  "Standard Ebooks",
  "Project Gutenberg",
  "Internet Archive",
  "Ebooks libres et gratuits",
  "English",
  "Español",
  "Français",
  "Deutsch",
  "Italiano",
  "Português",
  "Nederlands",
  "Polski",
  "Русский",
  "Українська",
  "Türkçe",
  "العربية",
  "हिन्दी",
  "简体中文",
  "日本語",
  "한국어",
  "LinkedIn",
  "Formspree",
  "Pagefold 0.1.0",
  "Tauri 2",
]);

const CLASS_WORDS = new Set([
  "button",
  "primary",
  "quiet",
  "plain",
  "danger",
  "subtle",
  "mono",
  "wide",
  "inline",
  "tone",
  "button",
  "card",
  "panel",
  "page",
  "row",
  "field",
  "list",
  "grid",
  "bar",
  "menu",
  "icon",
  "text",
  "line",
  "title",
  "note",
  "label",
  "body",
  "head",
  "foot",
  "group",
  "item",
  "link",
  "mark",
  "cover",
  "box",
  "wrap",
  "inner",
  "outer",
  "is",
  "state",
  "empty",
  "open",
  "closed",
  "active",
  "hidden",
  "visible",
  "right",
  "left",
  "center",
  "start",
  "end",
  "top",
  "bottom",
  "small",
  "large",
  "medium",
  "dark",
  "light",
]);

function walk(path, out = []) {
  if (!existsSync(path)) return out;
  const stat = statSync(path);
  if (stat.isFile()) {
    if (/\.(?:ts|js|mjs|html|json|rs)$/.test(path)) out.push(path);
    return out;
  }
  for (const entry of readdirSync(path)) {
    if (entry === "node_modules" || entry === "dist" || entry === "dist-web" || entry === "target" || entry === ".git") {
      continue;
    }
    walk(join(path, entry), out);
  }
  return out;
}

function decodeEscape(text, index) {
  const next = text[index];
  if (next === "n") return [" ", index + 1];
  if (next === "t") return [" ", index + 1];
  if (next === "r") return [" ", index + 1];
  if (next === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(index + 1, index + 5))) {
    return [String.fromCharCode(parseInt(text.slice(index + 1, index + 5), 16)), index + 5];
  }
  if (next === "x" && /^[0-9a-fA-F]{2}$/.test(text.slice(index + 1, index + 3))) {
    return [String.fromCharCode(parseInt(text.slice(index + 1, index + 3), 16)), index + 3];
  }
  if (next === "\n") return [" ", index + 2];
  return [next ?? "", index + 1];
}

/// Every string literal in a TypeScript file, with template holes as {0},
/// {1}, ... so the runtime can match a concrete sentence and put the values
/// back in the right place.
export function literalStrings(source) {
  const out = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    if (ch !== '"' && ch !== "'" && ch !== "`") {
      i += 1;
      continue;
    }
    const quote = ch;
    i += 1;
    let value = "";
    let hole = 0;
    while (i < source.length && source[i] !== quote) {
      if (source[i] === "\\") {
        const [text, next] = decodeEscape(source, i + 1);
        value += text;
        i = next;
        continue;
      }
      if (quote === "`" && source[i] === "$" && source[i + 1] === "{") {
        hole += 1;
        value += `{${hole - 1}}`;
        let depth = 0;
        i += 1;
        while (i < source.length) {
          if (source[i] === "{") depth += 1;
          else if (source[i] === "}") {
            depth -= 1;
            if (depth === 0) {
              i += 1;
              break;
            }
          } else if (source[i] === '"' || source[i] === "'" || source[i] === "`") {
            const inner = source[i];
            i += 1;
            while (i < source.length && source[i] !== inner) {
              if (source[i] === "\\") i += 1;
              i += 1;
            }
          }
          i += 1;
        }
        continue;
      }
      value += source[i];
      i += 1;
    }
    i += 1;
    if (value) out.push(value);
  }
  return out;
}

const LOWER_UNIT_WORDS = new Set([
  "book", "books", "session", "sessions", "call", "calls", "day", "days",
  "account", "accounts", "token", "tokens", "minute", "minutes", "second",
  "seconds", "hour", "hours", "page", "pages", "chapter", "chapters",
  "highlight", "highlights", "note", "notes", "bookmark", "bookmarks",
  "mark", "marks", "word", "words", "author", "authors",
]);

export function isUiText(value) {
  const text = String(value).replace(/\s+/g, " ").trim();
  if (text.length < 2 || text.length > 2000) return false;
  if (!/[A-Za-z]{2}/.test(text) && !LOWER_UNIT_WORDS.has(text) && !/\{\d+\}\s*[A-Za-z]/.test(text) && !/^\d+\s+[A-Za-z]$/.test(text) && !/^\([a-z]{2,}\)$/.test(text)) return false;
  if (LOWER_UNIT_WORDS.has(text)) return true;
  if (/^(?:https?:|mailto:|tel:|\/\/|\/|\.\.?\/|#|data:|blob:|rgba?\(|hsla?\(|var\(|calc\(|translate\(|url\(|@|--)/i.test(text)) return false;
  if (/^(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH|BEGIN|COMMIT)\s/.test(text)) return false;
  if (/^(?:application|text|image|audio|video|multipart)\//i.test(text)) return false;
  if (/(?:^|\s)(?:flex|grid|none|auto|block|inline|hidden|solid|dashed|absolute|relative|fixed|sticky|pointer|capitalize|uppercase|lowercase|left|right|center|both|top|bottom|middle|scroll|wrap|nowrap)(?:\s|$)/.test(text) && /^[a-z0-9\s-]+$/.test(text)) return false;
  if (/^[A-Z0-9_]+$/.test(text)) return false; // codes and acronyms stay as they are
  if (/^[a-z0-9_.-]+$/.test(text) && !text.includes(" ")) return false;
  if (/^[a-z0-9-]+(?:\s+[a-z0-9-]+)*$/.test(text)) {
    const words = text.split(/\s+/);
    if (text.includes("-") || words.every((word) => CLASS_WORDS.has(word))) return false;
  }
  if (/^(?:[a-z]+[A-Z][A-Za-z0-9]*|[A-Za-z0-9]+_[A-Za-z0-9_]+)$/.test(text) && !text.includes(" ")) return false;
  if (/^[a-z]+$/.test(text)) return false;
  const placeholderText = /\{\d+\}/.test(text) && /[A-Za-z]/.test(text);
  const startsLowerWord = /^\d+\s+[a-z]+|^\{\d+\}(?:%|\s+[A-Za-z])/.test(text);
  if (!/[A-Za-z]{2,}\s+[A-Za-z]{2,}|^[A-Z][a-z]+[.!?:]?$/.test(text) && !/[A-Z][a-z]+/.test(text) && !placeholderText && !startsLowerWord && !LOWER_UNIT_WORDS.has(text) && !/^\([a-z]{2,}\)$/.test(text)) return false;
  if (text.includes("=>") || text.includes("function ") || text.includes("const ")) return false;
  if (/<\/?[a-z]|Path=|HttpOnly|SameSite|Max-Age|font-family|^-[a-z]+-system|^~\/|^\$ |https?:\/\//i.test(text)) return false;
  if (/\b(?:return|typeof|querySelector|addEventListener|\.push\(|\.map\(|\.then\(|catch\s*\()/.test(text)) return false;
  if (/^[A-Za-z0-9_-]+=/.test(text)) return false;
  return true;
}

function collectTs(path) {
  const source = readFileSync(path, "utf8");
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out = [];
  const add = (raw) => {
    const text = raw.replace(/\s+/g, " ").trim();
    if (!isUiText(text)) return;
    if (/^\.\.?\//.test(text) || /^\/src\//.test(text)) return;
    if (/^[a-z][a-z0-9-]*\.(?:ts|css|json|mjs|html)$/.test(text)) return;
    if (text.startsWith("__")) return;
    out.push(text);
  };
  const addMarkup = (raw) => {
    const source = String(raw);
    if (!/<[a-z!/][^>]*>/i.test(source)) {
      add(source);
      return;
    }
    for (const match of source.matchAll(/(?:placeholder|aria-label|title|alt)="([^"]+)"/gi)) add(match[1]);
    for (const piece of source.replace(/<[^>]*>/g, "\n").split("\n")) add(piece);
  };
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      // Skip module paths, property names, and literal object keys.
      const parent = node.parent;
      if (
        !(parent && (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isImportSpecifier(parent) || ts.isPropertyAssignment(parent) && parent.name === node || ts.isPropertyAccessExpression(parent) && parent.name === node))
      ) {
        addMarkup(node.text);
      }
    } else if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      node.templateSpans.forEach((span, index) => {
        text += `{${index}}` + span.literal.text;
      });
      addMarkup(text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

function collectHtml(path) {
  const source = readFileSync(path, "utf8");
  const out = [];
  const add = (raw) => {
    const text = String(raw).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (isUiText(text)) out.push(text);
  };
  for (const match of source.matchAll(/<title[^>]*>([\s\S]*?)<\/title>/gi)) add(match[1]);
  for (const match of source.matchAll(/<meta[^>]+(?:name|property)="(?:description|og:title|og:description|twitter:title|twitter:description)"[^>]+content="([^"]+)"/gi)) add(match[1]);
  for (const match of source.matchAll(/<meta[^>]+content="([^"]+)"[^>]+(?:name|property)="(?:description|og:title|og:description|twitter:title|twitter:description)"/gi)) add(match[1]);
  for (const match of source.matchAll(/<(?:h[1-6]|p|li|button|a|label|option|span|div|strong|em)[^>]*>([\s\S]*?)<\/(?:h[1-6]|p|li|button|a|label|option|span|div|strong|em)>/gi)) add(match[1]);
  for (const match of source.matchAll(/\b(?:placeholder|aria-label|title|alt)="([^"]+)"/gi)) add(match[1]);
  return out;
}

function collectManual() {
  const data = JSON.parse(readFileSync(resolve(ROOT, "apps/desktop/src/manual.json"), "utf8"));
  const out = [];
  const skipKeys = new Set(["id", "page", "section", "codes", "sources", "version", "topic"]);
  const visit = (value, key = "") => {
    if (typeof value === "string") {
      if (!skipKeys.has(key)) {
        const text = value.replace(/\s+/g, " ").trim();
        if (isUiText(text)) out.push(text);
      }
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, key);
    } else if (value && typeof value === "object") {
      for (const [nextKey, item] of Object.entries(value)) visit(item, nextKey);
    }
  };
  visit(data);
  return out;
}

function collectJsonFile(path, keys) {
  const data = JSON.parse(readFileSync(path, "utf8"));
  const out = [];
  const visit = (value) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        if (keys.includes(key) && typeof item === "string") {
          const text = item.replace(/\s+/g, " ").trim();
          if (isUiText(text)) out.push(text);
        } else {
          visit(item);
        }
      }
    }
  };
  visit(data);
  return out;
}

/// Collect the English source catalogue from the app source, the static pages,
/// the manual and the theme and font tables.
export function collectEnglish() {
  const found = new Set();
  const skip = /(?:^|\/)(?:tests?|fixtures)(?:\/|$)|(?:^|\/)demo-text\.ts$/;
  const add = (text) => {
    const clean = String(text).replace(/\s+/g, " ").trim();
    if (isUiText(clean)) found.add(clean);
  };
  for (const file of walk(resolve(ROOT, "apps/desktop/src"))) {
    const rel = relative(ROOT, file).replaceAll("\\", "/");
    if (skip.test(rel)) continue;
    if (file.endsWith(".ts")) collectTs(file).forEach(add);
    else if (file.endsWith(".html")) collectHtml(file).forEach(add);
  }
  for (const file of readdirSync(resolve(ROOT, "apps/desktop"))) {
    if (file.endsWith(".html")) collectHtml(resolve(ROOT, "apps/desktop", file)).forEach(add);
  }
  for (const file of walk(resolve(ROOT, "apps/worker/src"))) {
    if (file.endsWith(".ts")) collectTs(file).forEach(add);
  }
  collectManual().forEach(add);
  collectJsonFile(resolve(ROOT, "apps/desktop/src/themes.json"), ["label", "note"]).forEach(add);
  collectJsonFile(resolve(ROOT, "apps/desktop/src/fonts.json"), ["note"]).forEach(add);
  return [...found].sort((a, b) => a.localeCompare(b));
}

export function readOverrides() {
  if (!existsSync(OVERRIDES_PATH)) return {};
  try {
    return JSON.parse(readFileSync(OVERRIDES_PATH, "utf8"));
  } catch {
    return {};
  }
}

function readJson(path) {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

function writeJson(path, data) {
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

// Names and brands stay in Latin script in every language. They travel through
// the machine with a marker and are put back exactly as written.
const PROTECTED_TOKENS = [
  "Ebooks libres et gratuits",
  "Standard Ebooks",
  "Project Gutenberg",
  "Internet Archive",
  "Pagefold",
  "GitHub",
  "Markdown",
  "EPUB",
  "PDF",
  "DOCX",
  "HTML",
  "Tauri 2",
  "Cloudflare",
  "Neon",
  "Formspree",
  "LinkedIn",
];
const BRAND_TOKENS = [
  "Ebooks libres et gratuits",
  "Standard Ebooks",
  "Project Gutenberg",
  "Internet Archive",
  "Pagefold",
  "GitHub",
  "Tauri 2",
  "Cloudflare",
  "Neon",
  "Formspree",
  "LinkedIn",
];
const PROTECT_PATTERN = new RegExp(
  `(${PROTECTED_TOKENS.slice().sort((a, b) => b.length - a.length).map((item) => item.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`,
  "g",
);

function protectText(text) {
  const tokens = [];
  const protectedText = text.replace(PROTECT_PATTERN, (match) => {
    let index = tokens.indexOf(match);
    if (index === -1) {
      index = tokens.length;
      tokens.push(match);
    }
    return `[[[P${index}]]]`;
  });
  return { text: protectedText, tokens };
}

function restoreTokens(text, tokens) {
  let out = text;
  for (let index = 0; index < tokens.length; index += 1) {
    out = out.split(`[[[P${index}]]]`).join(tokens[index]);
  }
  return out;
}

function missingBrand(source, output) {
  return BRAND_TOKENS.some((token) => source.includes(token) && !output.includes(token));
}

async function requestTranslation(text, target) {
  const url = new URL(ENDPOINT);
  url.searchParams.set("client", "gtx");
  url.searchParams.set("sl", "en");
  url.searchParams.set("tl", target);
  url.searchParams.set("dt", "t");
  url.searchParams.set("q", text);
  let wait = 1500;
  for (let attempt = 0; attempt < 7; attempt += 1) {
    let response;
    try {
      response = await fetch(url, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
          Accept: "application/json",
        },
      });
    } catch {
      await sleep(wait);
      wait *= 2;
      continue;
    }
    if (response.status === 429 || response.status >= 500) {
      const retryAfter = Number(response.headers.get("retry-after") ?? "0");
      await sleep(Math.max(wait, retryAfter * 1000));
      wait = Math.min(wait * 2, 30_000);
      continue;
    }
    if (!response.ok) {
      throw new Error(`Translate endpoint answered ${response.status}`);
    }
    const data = await response.json();
    const segments = Array.isArray(data?.[0]) ? data[0] : [];
    return segments.map((segment) => (Array.isArray(segment) && typeof segment[0] === "string" ? segment[0] : "")).join("");
  }
  throw new Error("Translate endpoint stayed rate limited");
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function tidyTranslation(text, source) {
  let out = String(text)
    .replace(/\r/g, "")
    .replace(/｛/g, "{")
    .replace(/｝/g, "}")
    .replace(/\{\s*(\d+)\s*\}/g, "{$1}")
    .replace(/[ \t]+/g, " ")
    .trim();
  // Keep placeholders that the machine may have dropped.
  for (const match of source.matchAll(/\{(\d+)\}/g)) {
    const token = `{${match[1]}}`;
    if (!out.includes(token)) out += ` ${token}`;
  }
  return out;
}

/// Translate a list of texts in chunks of about 1500 characters. One request
/// carries several texts on separate lines; the joined [0] segments are split
/// back into the same number of lines. If the service changes the line count,
/// the chunk is split in half and tried again.
async function translateChunk(texts, target) {
  const protectedItems = texts.map(protectText);
  const protectedTexts = protectedItems.map((item) => item.text);
  const joined = protectedTexts.join("\n");
  const raw = await requestTranslation(joined, target);
  await sleep(REQUEST_DELAY_MS);
  const finish = (line, index) => {
    const out = restoreTokens(tidyTranslation(line, protectedTexts[index] ?? ""), protectedItems[index]?.tokens ?? []);
    if (missingBrand(texts[index] ?? "", out)) {
      // The marker was dropped. The English sentence is better than a
      // translated brand name.
      const fallback = tidyTranslation(texts[index] ?? "", texts[index] ?? "");
      return fallback || texts[index] || "";
    }
    return out;
  };
  if (texts.length === 1) {
    return [finish(raw, 0)];
  }
  const lines = raw.replace(/\r/g, "").split("\n").map((line) => line.trim());
  if (lines.length === texts.length) {
    return lines.map((line, index) => finish(line, index));
  }
  const half = Math.ceil(texts.length / 2);
  const first = await translateChunk(texts.slice(0, half), target);
  const second = await translateChunk(texts.slice(half), target);
  return [...first, ...second];
}

async function translateList(texts, target, label) {
  const chunks = [];
  let current = [];
  let length = 0;
  for (const text of texts) {
    const add = (current.length > 0 ? 1 : 0) + text.length;
    if (current.length > 0 && length + add > CHUNK_CHARS) {
      chunks.push(current);
      current = [];
      length = 0;
    }
    current.push(text);
    length += (current.length > 1 ? 1 : 0) + text.length;
  }
  if (current.length) chunks.push(current);
  const out = [];
  for (let index = 0; index < chunks.length; index += 1) {
    const translated = await translateChunk(chunks[index], target);
    out.push(...translated);
    if ((index + 1) % 5 === 0 || index + 1 === chunks.length) {
      console.error(`${label}: ${index + 1}/${chunks.length} chunks`);
    }
  }
  return out;
}

function overrideFor(overrides, target, source) {
  return overrides[target]?.[source] ?? overrides["*"]?.[source];
}

async function fillLanguage(target, enKeys, overrides, force) {
  const targetPath = resolve(LOCALES, `${target}.json`);
  const existing = readJson(targetPath);
  const output = {};
  const missing = [];
  for (const source of enKeys) {
    const fixed = overrideFor(overrides, target, source);
    if (fixed !== undefined) {
      output[source] = fixed;
    } else if (KEEP_AS_IS.has(source)) {
      output[source] = source;
    } else if (!force && typeof existing[source] === "string" && existing[source].trim() && existing[source] !== source && !missingBrand(source, existing[source])) {
      output[source] = existing[source];
    } else if (!force && typeof existing[source] === "string" && existing[source].trim() && existing[source] !== source && !missingBrand(source, existing[source])) {
      output[source] = existing[source];
    } else {
      missing.push(source);
    }
  }
  if (missing.length > 0) {
    console.error(`${target}: translating ${missing.length} missing strings`);
    const translated = await translateList(missing, target, target);
    missing.forEach((source, index) => {
      output[source] = overrideFor(overrides, target, source) ?? translated[index] ?? source;
    });
  }
  // Keep the same key order as the English source.
  const ordered = {};
  for (const key of enKeys) ordered[key] = output[key] ?? overrideFor(overrides, target, key) ?? key;
  writeJson(targetPath, ordered);
  console.error(`${target}: wrote ${Object.keys(ordered).length} strings`);
}

async function main() {
  const args = process.argv.slice(2);
  const refresh = args.includes("--refresh-en");
  const force = args.includes("--force");
  const langsArg = args.find((arg) => arg.startsWith("--langs="));
  const targets = langsArg
    ? langsArg.slice("--langs=".length).split(",").map((item) => item.trim()).filter((item) => item && item !== "en")
    : LANGUAGES.filter((code) => code !== "en");
  mkdirSync(LOCALES, { recursive: true });

  if (refresh || !existsSync(EN_PATH)) {
    const existing = readJson(EN_PATH);
    const collected = collectEnglish();
    const merged = {};
    for (const key of [...Object.keys(existing), ...collected].filter((item) => isUiText(item)).sort((a, b) => a.localeCompare(b))) {
      merged[key] = key;
    }
    writeJson(EN_PATH, merged);
    console.error(`en: wrote ${Object.keys(merged).length} source strings`);
  }

  const en = readJson(EN_PATH);
  const enKeys = Object.keys(en);
  if (enKeys.length === 0) {
    throw new Error("locales/en.json is empty. Run with --refresh-en.");
  }
  const overrides = readOverrides();
  const selected = targets.filter((code) => LANGUAGES.includes(code));
  if (selected.length === 0) {
    console.error("No target languages selected.");
    return;
  }
  for (const target of selected) {
    await fillLanguage(target, enKeys, overrides, force);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
