// The CSP of the built web app allows every store download host the page uses.
//
// Standard Ebooks files are fetched straight from the browser, so the host is
// in connect-src. Project Gutenberg and the Internet Archive files go through
// the fetch Worker, so its origin is in connect-src too. The test reads the
// built dist-web/_headers when the web build is present, and otherwise the
// public/_headers that Vite copies into it unchanged.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { needsWorkerBookFetch, workerEndpoint } from "../src/fetch-service.ts";

interface SeedBook {
  source: string;
  download_url: string;
}

const root = fileURLToPath(new URL("..", import.meta.url));
const builtFolder = join(root, "dist-web");
const headersPath = existsSync(builtFolder)
  ? join(builtFolder, "_headers")
  : join(root, "public", "_headers");

function directiveSources(headers: string, name: string): string[] {
  const policy = /^\s*Content-Security-Policy:\s*(.+)$/im.exec(headers)?.[1];
  assert.ok(policy, "the headers file has a Content-Security-Policy");
  const directive = policy
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.split(/\s+/)[0]?.toLowerCase() === name.toLowerCase());
  assert.ok(directive, `the policy has a ${name} directive`);
  return directive
    .split(/\s+/)
    .slice(1)
    .map((value) => value.replace(/\/$/, "").toLowerCase());
}

test("the built CSP allows every store download host the web app fetches directly", () => {
  const headers = readFileSync(headersPath, "utf8");
  const allowed = directiveSources(headers, "connect-src");
  const seed = JSON.parse(
    readFileSync(join(root, "../../crates/pagefold-catalog/data/seed.json"), "utf8"),
  ) as SeedBook[];

  const direct = new Set<string>();
  const throughWorker = new Set<string>();
  for (const book of seed) {
    const url = new URL(book.download_url);
    if (needsWorkerBookFetch(book.download_url)) {
      throughWorker.add(url.hostname);
    } else {
      direct.add(url.origin.toLowerCase());
    }
  }

  assert.deepEqual([...direct].sort(), ["https://standardebooks.org"]);
  assert.deepEqual([...throughWorker].sort(), ["archive.org", "www.gutenberg.org"]);

  for (const origin of direct) {
    assert.ok(
      allowed.includes(origin),
      `connect-src must allow the direct store host ${origin} in ${headersPath}`,
    );
  }
  const workerOrigin = new URL(workerEndpoint()).origin.toLowerCase();
  assert.ok(
    allowed.includes(workerOrigin),
    `connect-src must allow the fetch Worker ${workerOrigin} in ${headersPath}`,
  );
});

test("the built CSP allows the WebAssembly book parser", () => {
  const headers = readFileSync(headersPath, "utf8");
  const script = directiveSources(headers, "script-src");
  assert.ok(
    script.includes("'wasm-unsafe-eval'"),
    `script-src must allow the WebAssembly parser in ${headersPath}`,
  );
});

test("the built CSP allows the browser translation endpoint", () => {
  const headers = readFileSync(headersPath, "utf8");
  const allowed = directiveSources(headers, "connect-src");
  assert.ok(
    allowed.includes("https://clients5.google.com"),
    `connect-src must allow the browser translation endpoint in ${headersPath}`,
  );
});
