// Check the size of the built web app, and fail when the first load grows
// past the stated budget.
//
// First load is the page, its CSS and JavaScript, the manifest and icons, the
// service worker, and the two faces that the first screen can ask for: Inter
// for the shell and Newsreader for a book. The store index and the EPUB parser
// are fetched later, so they are measured but not counted in the budget.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../dist-web/", import.meta.url));

/// 256 KiB gzipped. The worst first load is the largest locale file, because
/// the whole active language loads on first paint. The Funbase pages, author
/// studio and the Terms and Privacy user content sections added 243 UI strings
/// in every language, which took the measured first load from under 220 KiB to
/// about 236 KiB gzip (the Russian catalogue is the largest). 256 KiB keeps
/// about 20 KiB of headroom and still leaves the store index and the EPUB
/// parser on demand. The CI job fails when the first load goes over this.
const BUDGET = 256 * 1024;

function gzipSize(path) {
  return gzipSync(readFileSync(path), { level: 9 }).length;
}

function size(path) {
  const bytes = readFileSync(`${root}${path}`);
  return { raw: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length };
}

const html = readFileSync(`${root}index.html`, "utf8");
const first = new Set(["/index.html", "/manifest.webmanifest", "/icons/icon-192.png", "/sw.js"]);
for (const match of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
  const path = match[1];
  if (path.startsWith("/assets/") || path.endsWith(".css") || path.endsWith(".js")) {
    first.add(path);
  }
}
// The shell sets Inter at once. Newsreader is the default reading face, so the
// first book can ask for it. The other 15 faces wait for a reader to choose.
first.add("/fonts/inter.woff2");
first.add("/fonts/newsreader-400.woff2");
first.add("/fonts/newsreader-500.woff2");

// Only the active language file loads on first paint, so the worst case is
// the largest locale file. The other files wait until the reader picks one.
const localeDir = `${root}locales`;
if (existsSync(localeDir)) {
  let largest = "";
  let largestSize = -1;
  for (const name of readdirSync(localeDir)) {
    if (!name.endsWith(".json") || name === "overrides.json") continue;
    const bytes = gzipSize(`${localeDir}/${name}`);
    if (bytes > largestSize) {
      largestSize = bytes;
      largest = name;
    }
  }
  if (largest) first.add(`/locales/${largest}`);
}
// The hand-written site strings load beside the active catalogue.
if (existsSync(`${localeDir}/site.json`)) {
  first.add("/locales/site.json");
}

let raw = 0;
let gzip = 0;
const lines = [];
for (const path of [...first].sort()) {
  const item = size(path);
  raw += item.raw;
  gzip += item.gzip;
  lines.push([path, item.raw, item.gzip]);
}

const store = size("/store-index.json");
const wasm = size("/wasm/lumcroft_wasm_bg.wasm");
const glue = size("/wasm/lumcroft_wasm.js");

const table = (rows) => {
  for (const [name, rawBytes, gzipBytes] of rows) {
    console.log(
      `${name.padEnd(42)} ${String(rawBytes).padStart(9)} raw ${String(gzipBytes).padStart(8)} gzip`,
    );
  }
};
console.log("First load");
table(lines);
console.log(
  `${"Total".padEnd(42)} ${String(raw).padStart(9)} raw ${String(gzip).padStart(8)} gzip`,
);
console.log(`\nOn demand`);
table([
  ["store-index.json", store.raw, store.gzip],
  ["wasm/lumcroft_wasm_bg.wasm", wasm.raw, wasm.gzip],
  ["wasm/lumcroft_wasm.js", glue.raw, glue.gzip],
]);
console.log(
  `\nBudget: ${BUDGET.toLocaleString("en-US")} bytes gzip. Measured: ${gzip.toLocaleString("en-US")} bytes.`,
);

if (gzip > BUDGET) {
  console.error("The web app first load is over the budget.");
  process.exit(1);
}
if (statSync(`${root}store-index.json`).size < 1 || statSync(`${root}wasm/lumcroft_wasm_bg.wasm`).size < 1) {
  console.error("The store index or the WebAssembly module is missing.");
  process.exit(1);
}
console.log("The web app first load is inside the budget.");
