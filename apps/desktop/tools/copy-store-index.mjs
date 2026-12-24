// Put the bundled store index where the web build can fetch it.
//
// The index is the same 539 KiB file that the desktop app carries. The web app
// asks for it only when the Store page opens, so it never joins the first load.
// The file is copied at build time and is not kept in git.

import { copyFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL("..", import.meta.url));
const source = new URL("../../../crates/lumcroft-catalog/data/seed.json", import.meta.url);
const target = new URL("../public/store-index.json", import.meta.url);

copyFileSync(fileURLToPath(source), fileURLToPath(target));
const size = statSync(fileURLToPath(target)).size;
console.log(`Store index: ${size.toLocaleString("en-US")} bytes at public/store-index.json`);
console.log(`From: ${here}`);
