#!/usr/bin/env node
// List English text that is still written directly in the source and pages.
// Run from the repo root: node scripts/check-english.mjs [--json] [path...]
//
// The language layer turns the visible English source into the active locale.
// This check finds strings that still need to be in the locale catalogue, and
// strings that should stay as they are (book text, brands, codes).

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = process.argv.slice(2);
const asJson = args.includes("--json");
const extra = args.filter((arg) => !arg.startsWith("--"));
const targets = extra.length > 0 ? extra : ["apps/desktop/src", "apps/desktop/*.html", "apps/desktop/dist-web"];

const SKIP_DIR = /(?:^|\/)(?:node_modules|target|test-results|playwright-report)(?:\/|$)/;
const CONTENT_FILES = /(?:^|\/)(?:demo\.ts|site\/demo\.ts|fixtures\/|tests\/)/;
const UI_WORDS = /[A-Za-z]{2,}/;
const SENTENCE = /[A-Za-z]{2,}(?:[\s'-]+[A-Za-z]{1,})+|^[A-Z][a-z]+$/;
const NOT_TEXT = /^(?:https?:|mailto:|tel:|\/|\.|#|data:|rgba?\(|linear-gradient|[a-z0-9_-]+$|[A-Z_]+$)/;

function walk(path, out = []) {
  if (!existsSync(path)) return out;
  const stat = statSync(path);
  if (stat.isFile()) {
    if (/\.(?:ts|js|mjs|html|json)$/.test(path) && !path.endsWith("manual.json")) out.push(path);
    return out;
  }
  for (const entry of readdirSync(path)) {
    const child = join(path, entry);
    if (SKIP_DIR.test(child)) continue;
    walk(child, out);
  }
  return out;
}

function files() {
  const out = [];
  for (const target of targets) {
    const full = resolve(root, target);
    if (existsSync(full)) walk(full, out);
  }
  return out;
}

function isEnglishText(value) {
  const text = value.trim();
  if (text.length < 3 || text.length > 500) return false;
  if (!UI_WORDS.test(text) || NOT_TEXT.test(text)) return false;
  if (/^[a-z0-9_-]+$/.test(text)) return false;
  if (/^(?:\.?[a-z][a-z0-9-]*|--[a-z0-9-]+|#[0-9a-f]{3,8})$/i.test(text)) return false;
  if (/^[A-Z][A-Za-z0-9]*$/.test(text) && text.length < 5) return false;
  return SENTENCE.test(text) || /\b(?:the|and|or|to|of|in|on|for|with|your|you|this|that|is|are|not|add|open|close|save|delete|sign|book|page|read|help|search|store|library|settings)\b/i.test(text);
}

function literalStrings(source) {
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
    while (i < source.length && source[i] !== quote) {
      if (source[i] === "\\") {
        const next = source[i + 1];
        if (next === "n") value += " ";
        else if (next === "t") value += " ";
        else if (next === "u" && /^[0-9a-fA-F]{4}$/.test(source.slice(i + 2, i + 6))) {
          value += String.fromCharCode(parseInt(source.slice(i + 2, i + 6), 16));
          i += 4;
        } else if (next === "x" && /^[0-9a-fA-F]{2}$/.test(source.slice(i + 2, i + 4))) {
          value += String.fromCharCode(parseInt(source.slice(i + 2, i + 4), 16));
          i += 2;
        } else if (next !== undefined) {
          value += next;
        }
        i += 2;
        continue;
      }
      if (quote === "`" && source[i] === "$" && source[i + 1] === "{") {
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
          }
          i += 1;
        }
        value += "{…}";
        continue;
      }
      value += source[i];
      i += 1;
    }
    i += 1;
    if (value.trim()) out.push(value);
  }
  return out;
}

function htmlText(source) {
  const out = [];
  const title = source.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (title?.[1]) out.push(title[1].replace(/<[^>]+>/g, " ").trim());
  for (const match of source.matchAll(/<meta[^>]+(?:name|property)="(?:description|og:title|og:description|twitter:title|twitter:description)"[^>]+content="([^"]+)"/gi)) {
    out.push(match[1]);
  }
  for (const match of source.matchAll(/<(?:h[1-6]|p|li|button|a|label|option|span|div|strong|em)[^>]*>([\s\S]*?)<\/(?:h[1-6]|p|li|button|a|label|option|span|div|strong|em)>/gi)) {
    const text = match[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (text) out.push(text);
  }
  for (const match of source.matchAll(/\b(?:placeholder|aria-label|title|alt)="([^"]+)"/gi)) out.push(match[1]);
  return out;
}

const seen = new Map();
for (const file of files()) {
  const rel = relative(root, file);
  if (CONTENT_FILES.test(rel) || rel.includes("/fixtures/")) continue;
  const source = readFileSync(file, "utf8");
  let values = [];
  if (file.endsWith(".html")) values = htmlText(source);
  else if (file.endsWith(".json")) {
    const data = JSON.parse(source);
    const visit = (value, key = "") => {
      if (typeof value === "string") {
        if (!/^(?:id|page|name|href|url|version|shortcuts|keys|where)$/i.test(key) || /[A-Z][a-z]+ [a-z]/.test(value)) values.push(value);
      } else if (Array.isArray(value)) value.forEach((item) => visit(item, key));
      else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) visit(v, k);
    };
    visit(data);
  } else {
    values = literalStrings(source).filter(isEnglishText);
  }
  for (const raw of values) {
    const value = String(raw).replace(/\s+/g, " ").trim();
    if (!isEnglishText(value)) continue;
    if (!seen.has(value)) seen.set(value, new Set());
    seen.get(value).add(rel);
  }
}

const built = resolve(root, "apps/desktop/dist-web");
const builtFiles = existsSync(built) ? walk(built).filter((file) => /\.(?:html|js)$/.test(file)) : [];
const rows = [...seen.entries()]
  .map(([text, where]) => ({ text, where: [...where].sort() }))
  .sort((a, b) => b.where.length - a.where.length || a.text.localeCompare(b.text));

if (asJson) {
  console.log(JSON.stringify({ count: rows.length, builtFilesScanned: builtFiles.length, strings: rows }, null, 2));
} else {
  console.log(`English source strings: ${rows.length}`);
  console.log(`Built web pages present: ${builtFiles.length > 0 ? builtFiles.length : "no (run a web build first)"}`);
  const byFile = new Map();
  for (const row of rows) {
    for (const file of row.where) byFile.set(file, (byFile.get(file) ?? 0) + 1);
  }
  for (const [file, count] of [...byFile.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`${String(count).padStart(4)}  ${file}`);
  }
}
