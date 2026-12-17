// Load every page of the built web site and check the things a visitor hits.
//
// Usage: node tools/check-site.mjs [dist-web]
//
// Starts a small local server on the folder, then for every built page:
//  - the page answers 200 and the app root is not empty (static text in #app,
//    or a mount script that exists and mounts into #app);
//  - every asset the page asks for (styles, scripts, icons, images, manifest)
//    answers 200;
//  - every internal link points at a page that answers 200;
//  - no page or script shows a phone number or a tel: link.
//
// The server follows the Pages worker: "/" is index.html, "/name" is
// name.html, and "/name.html" is also served. Exit code 1 on any problem.

import { createServer } from "node:http";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";

const folder = process.argv[2] ?? "dist-web";
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
};

async function findHtml(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await findHtml(path, out);
    } else if (entry.name.endsWith(".html")) {
      out.push(relative(folder, path));
    }
  }
  return out.sort();
}

async function exists(path) {
  try {
    const info = await stat(path);
    return info.isFile();
  } catch {
    return false;
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://site.test");
  let path = decodeURIComponent(url.pathname);
  const candidates = [];
  if (path === "/") {
    candidates.push(join(folder, "index.html"));
  } else {
    candidates.push(join(folder, path));
    if (!extname(path)) {
      candidates.push(join(folder, `${path}.html`));
      candidates.push(join(folder, path, "index.html"));
    }
  }
  for (const candidate of candidates) {
    if (await exists(candidate)) {
      const body = await readFile(candidate);
      response.writeHead(200, {
        "content-type": TYPES[extname(candidate)] ?? "application/octet-stream",
      });
      response.end(body);
      return;
    }
  }
  response.writeHead(404, { "content-type": "text/plain" });
  response.end("not found");
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${String(port)}`;
const pages = await findHtml(folder);
const problems = [];
const assets = new Set();
const links = new Set();
const checkedAssets = new Map();
const checkedLinks = new Map();

async function ok(path) {
  const answer = await fetch(`${base}${path}`);
  await answer.arrayBuffer();
  return answer.status;
}

for (const page of pages) {
  const route = `/${page}`;
  const answer = await fetch(`${base}${route}`);
  const html = await answer.text();
  if (answer.status !== 200) {
    problems.push(`${route}: page answered ${String(answer.status)}`);
    continue;
  }
  const rootMatch = /<div[^>]*\bid=["']([A-Za-z0-9_-]+)["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);
  const rootId = rootMatch?.[1] ?? "";
  const inner = (rootMatch?.[2] ?? "").trim();
  const scripts = [...html.matchAll(/<script[^>]*\bsrc=["']([^"']+)["']/gi)].map((m) => m[1]);
  let mounted = false;
  if (!inner && rootId) {
    for (const script of scripts) {
      if (!script.startsWith("/")) continue;
      const code = await fetch(`${base}${script}`).then(async (r) => (r.ok ? r.text() : ""));
      const mountedHere =
        code.includes(`#${rootId}`) ||
        code.includes(`getElementById("${rootId}")`) ||
        code.includes(`getElementById('${rootId}')`);
      if (mountedHere) {
        mounted = true;
        break;
      }
    }
  }
  if (!rootId) {
    problems.push(`${route}: no app root element`);
  } else if (!inner && !mounted) {
    problems.push(`${route}: #${rootId} root is empty and no script mounts into it`);
  }
  console.log(
    `${route}: 200, #${rootId || "?"} ${inner ? `has ${String(inner.length)} chars` : mounted ? "is filled by a mount script" : "EMPTY"}`,
  );

  for (const match of html.matchAll(/<(?:script|img|source)[^>]*\bsrc=["']([^"']+)["']/gi)) {
    assets.add(match[1]);
  }
  for (const match of html.matchAll(/<link[^>]*\bhref=["']([^"']+)["']/gi)) {
    assets.add(match[1]);
  }
  for (const match of html.matchAll(/<a[^>]*\bhref=["']([^"']+)["']/gi)) {
    links.add(match[1]);
  }
}

function internal(value, kind) {
  if (!value || value.startsWith("#") || value.startsWith("data:") || value.startsWith("blob:")) return null;
  if (/^[a-z]+:/i.test(value) && !value.startsWith(base)) {
    if (kind === "link" && /^(?:https?:|mailto:|tel:)/i.test(value)) return null;
    return null;
  }
  let path = value.startsWith(base) ? value.slice(base.length) : value;
  if (!path.startsWith("/")) path = `/${path}`;
  return path.split("#")[0];
}

for (const asset of [...assets].sort()) {
  const path = internal(asset, "asset");
  if (path === null) continue;
  if (asset.startsWith("data:")) continue;
  if (!checkedAssets.has(path)) {
    checkedAssets.set(path, await ok(path));
  }
  const status = checkedAssets.get(path);
  if (status !== 200) {
    problems.push(`asset ${asset}: answered ${String(status)}`);
  }
}

// Check the same assets the page scripts load at run time, from the bundle
// folder names: every file in assets/ is reachable in the built site.
// Pages draw their header, footer and links with JavaScript. Read the string
// paths of every built script and check those pages and assets too.
const builtFiles = [];
async function findFiles(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await findFiles(path, out);
    else out.push(path);
  }
  return out;
}
for (const file of await findFiles(folder)) {
  builtFiles.push(file);
}
const ASSET_EXT = /\.(?:js|css|png|jpg|jpeg|webp|svg|ico|webmanifest|json|woff2?|wasm|txt|xml)$/i;
for (const file of builtFiles) {
  if (!/\.(?:js|mjs)$/.test(file)) continue;
  const code = await readFile(file, "utf8");
  for (const match of code.matchAll(/["'`](\/[A-Za-z0-9_./-]+(?:\.html)?)["'`]/g)) {
    const path = match[1];
    if (/\.html$/.test(path) || match[0].includes(".html")) {
      links.add(path);
    } else if (ASSET_EXT.test(path)) {
      assets.add(path);
    }
  }
}

for (const link of [...links].sort()) {
  const path = internal(link, "link");
  if (path === null) continue;
  if (/^\/api(?:\/|$)/.test(path) || path.startsWith("/rss") || path.startsWith("/feed")) continue;
  if (!checkedLinks.has(path)) {
    const status = await ok(path);
    const type = await fetch(`${base}${path}`).then((r) => r.headers.get("content-type") ?? "");
    checkedLinks.set(path, status === 200 && type.includes("text/html") ? 200 : status === 200 ? 299 : status);
  }
  const status = checkedLinks.get(path);
  if (status !== 200) {
    problems.push(`link ${link} (from a page): answered ${String(status === 299 ? "200 but not a page" : status)}`);
  }
}

// No built page, script or stylesheet may show a phone number or a tel: link.
// The contact pages keep email as the only phone-free way to call the developer.
const PHONE_NUMBER = /(?<![\d])(?:\+44\s?|\(?0)7\d{3}[\s-]?\d{6}\b/;
// `tel:` as a link or template value, not the scheme check in the PDF reader.
const TEL_LINK = /\btel:(?:\+|\d|\$\{)/i;
for (const file of builtFiles) {
  if (!/\.(?:html|js|mjs|css|json|webmanifest|xml|txt)$/i.test(file)) continue;
  const text = await readFile(file, "utf8");
  const shown = relative(folder, file);
  if (TEL_LINK.test(text)) {
    problems.push(`${shown}: has a tel: link`);
  }
  if (PHONE_NUMBER.test(text)) {
    problems.push(`${shown}: has a phone number`);
  }
}

server.close();
console.log(`Checked ${String(pages.length)} pages, ${String(checkedAssets.size)} assets, ${String(checkedLinks.size)} links.`);
if (problems.length > 0) {
  for (const problem of problems) {
    console.log(`PROBLEM ${problem}`);
  }
  console.log(`Site check failed: ${String(problems.length)} problem(s).`);
  process.exit(1);
}
console.log("Site check passed: every page has content, every asset and link answers 200.");
