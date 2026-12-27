#!/usr/bin/env node
// Write the Linux desktop entry that Tauri puts in the AppImage.
//
// The X-AppImage-Version field must match the app version of each build. The
// release workflow sets that version in tauri.conf.json before the build, so
// the desktop entry is generated from the same file on every build.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tauriDir = resolve(root, "apps/desktop/src-tauri");
const config = JSON.parse(readFileSync(resolve(tauriDir, "tauri.conf.json"), "utf8"));
const template = readFileSync(resolve(tauriDir, "linux/lumcroft.desktop.in"), "utf8");

const version = String(config.version ?? "").trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error(`tauri.conf.json has no valid version: ${JSON.stringify(config.version)}`);
}
if (!template.includes("@VERSION@")) {
  throw new Error("linux/lumcroft.desktop.in has no @VERSION@ placeholder");
}

const output = resolve(tauriDir, "linux/lumcroft.desktop");
writeFileSync(output, template.replaceAll("@VERSION@", version));
console.log(`Wrote ${output} with X-AppImage-Version=${version}.`);
