// Secret scan for the web bundle and the source tree.
//
// Usage: node tools/scan-secrets.mjs [path ...]
// With no path it scans the repo files that ship: .env.example, the workflows,
// the sources, the static folder and the HTML pages. It skips tests and docs,
// where example keys and the audit notes themselves live.
//
// Exit code 0 when nothing looks like a real key, 1 when a match is found.

import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, basename } from "node:path";

const root = process.cwd();

const DEFAULT_TARGETS = [
  ".env.example",
  ".github/workflows",
  "apps/worker/src",
  "apps/worker/wrangler.toml",
  "apps/desktop/src",
  "apps/desktop/public",
  "apps/desktop/tools",
  "apps/desktop/index.html",
  "apps/desktop/web.html",
  "apps/desktop/signin.html",
  "apps/desktop/shelf.html",
  "apps/desktop/help.html",
  "apps/desktop/contact.html",
  "apps/desktop/privacy.html",
  "apps/desktop/developer.html",
  "apps/desktop/developers.html",
  "apps/desktop/admin.html",
  "apps/desktop/404.html",
  "db",
];

const SKIP_DIRS = new Set([
  "node_modules",
  "target",
  "dist",
  "dist-web",
  ".git",
  "tests",
  "__tests__",
  "test",
]);
const SKIP_FILES = [/^package-lock\.json$/, /^Cargo\.lock$/, /\.test\.[cm]?[jt]sx?$/, /\.map$/];
const TEXT_EXT = /\.(?:[cm]?[jt]sx?|json|toml|html|css|sql|md|txt|yml|yaml|example|env|sh|rs)$|(?:^|\/)\.env\.example$/;

/// Shapes of real keys. Names only; no key ever sits in this file.
const KEY_PATTERNS = [
  ["openai/anthropic style key", /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/g],
  ["Stripe secret key", /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g],
  ["Stripe publishable live key", /\bpk_live_[A-Za-z0-9]{10,}/g],
  ["Groq key", /\bgsk_[A-Za-z0-9]{20,}/g],
  ["Resend key", /\bre_(?:live_)?[A-Za-z0-9]{24,}/g],
  ["SendGrid key", /\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g],
  ["GitHub token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g],
  ["GitHub fine grained token", /\bgithub_pat_[A-Za-z0-9_]{30,}/g],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/g],
  ["private key block", /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g],
  ["Cloudflare token", /\b(?:cfut|cfat|cfau)_[A-Za-z0-9_-]{20,}/g],
  ["Bearer literal", /["']Bearer\s+[A-Za-z0-9._~+/-]{20,}["']/g],
];

/// Shannon entropy of one token, in bits per letter.
function entropy(text) {
  const counts = new Map();
  for (const letter of text) {
    counts.set(letter, (counts.get(letter) ?? 0) + 1);
  }
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / text.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

const SAFE_LONG_PREFIXES = [
  "data:",
  "https://",
  "http://",
  "sha256-",
  "sha384-",
  "sha512-",
  "pagefold_session=",
];

// The base64 alphabet is a public constant in PDF.js and in many decoders.
// It has every character class of a random token, so match it exactly.
const SAFE_TOKENS = new Set([
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
]);

/// Long tokens that look random: mixed case and digits, high entropy, and not
/// a hash, a path, a URL or the known plain words of the app.
function looksRandom(token) {
  if (token.length < 40 || token.length > 200) return false;
  if (SAFE_TOKENS.has(token)) return false;
  if (SAFE_LONG_PREFIXES.some((prefix) => token.startsWith(prefix))) return false;
  if (/^[0-9a-fA-F]+$/.test(token)) return false;
  if (/^[A-Za-z]+$/.test(token) || /^[0-9]+$/.test(token)) return false;
  if (/^[\d_-]+$/.test(token)) return false;
  if (!/[a-z]/.test(token) || !/[A-Z]/.test(token) || !/[0-9]/.test(token)) return false;
  if (/^[A-Za-z0-9_-]+\.(?:js|css|html|png|svg|woff2?|wasm)$/.test(token)) return false;
  // Paths, slugs and URLs are not keys: a random key has no separators.
  if (/[/.\-:]/.test(token)) return false;
  return entropy(token) >= 4.7;
}

async function walk(path, files, top = false) {
  let info;
  try {
    info = await stat(path);
  } catch {
    return;
  }
  if (info.isDirectory()) {
    const name = basename(path);
    if (!top && SKIP_DIRS.has(name)) return;
    const entries = await readdir(path);
    for (const entry of entries.sort()) {
      await walk(join(path, entry), files);
    }
    return;
  }
  if (SKIP_FILES.some((rx) => rx.test(basename(path)))) return;
  if (!TEXT_EXT.test(path)) return;
  files.push(path);
}

async function scanFile(path, findings) {
  const text = await readFile(path, "utf8");
  if (text.includes("\u0000")) return;
  const lines = text.split("\n");
  // Long random strings are checked on the whole words of the file.
  const tokens = text.match(/[A-Za-z0-9_+/=-]{40,}/g) ?? [];
  const random = [...new Set(tokens)].filter(looksRandom);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    for (const [label, rx] of KEY_PATTERNS) {
      rx.lastIndex = 0;
      let match;
      while ((match = rx.exec(line)) !== null) {
        // A placeholder made of dots or x's is not a key.
        if (/^(?:x+|X+|\*+|\.+)+$/.test(match[0].slice(-8))) continue;
        findings.push(`${relative(root, path)}:${String(index + 1)} ${label}`);
      }
    }
    for (const token of random) {
      if (line.includes(token)) {
        findings.push(
          `${relative(root, path)}:${String(index + 1)} long random string (${String(token.length)} chars)`,
        );
      }
    }
  }
}

const targets = process.argv.slice(2);
const inputs = targets.length > 0 ? targets : DEFAULT_TARGETS;
const files = [];
for (const input of inputs) {
  await walk(input, files, true);
}
const findings = [];
for (const file of files) {
  await scanFile(file, findings);
}
if (findings.length > 0) {
  for (const line of findings) {
    console.log(`FOUND ${line}`);
  }
  console.log(`Secret scan failed: ${String(findings.length)} finding(s) in ${String(files.length)} files.`);
  process.exit(1);
}
console.log(`Secret scan passed: ${String(files.length)} files, no key or long random string found.`);
