#!/usr/bin/env node
// Build the Tauri updater manifest from the signed release files.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const MACOS_FILE = "Lumcroft-macOS-universal.app.tar.gz";
const WINDOWS_FILE = "Lumcroft-Windows-x64-setup.exe";
const LINUX_FILE = "Lumcroft-Linux-x86_64.AppImage";

function arg(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? "" : (process.argv[index + 1] ?? "");
}

function readSignature(assets, file) {
  const path = resolve(assets, `${file}.sig`);
  if (!existsSync(path)) {
    throw new Error(`Missing updater signature: ${path}`);
  }
  const signature = readFileSync(path, "utf8").trim();
  if (!signature) {
    throw new Error(`Empty updater signature: ${path}`);
  }
  return signature;
}

export function buildManifest({ version, notes, baseUrl, assets, pubDate = new Date().toISOString() }) {
  const mac = readSignature(assets, MACOS_FILE);
  const win = readSignature(assets, WINDOWS_FILE);
  const linux = readSignature(assets, LINUX_FILE);
  const base = baseUrl.replace(/\/$/, "");
  return {
    version,
    notes,
    pub_date: pubDate,
    platforms: {
      "darwin-aarch64": {
        signature: mac,
        url: `${base}/${MACOS_FILE}`,
      },
      "darwin-x86_64": {
        signature: mac,
        url: `${base}/${MACOS_FILE}`,
      },
      "linux-x86_64": {
        signature: linux,
        url: `${base}/${LINUX_FILE}`,
      },
      "windows-x86_64": {
        signature: win,
        url: `${base}/${WINDOWS_FILE}`,
      },
    },
  };
}

if (process.argv[1] && import.meta.url.endsWith("/latest-json.mjs")) {
  const metaPath = arg("--meta");
  const assets = arg("--assets");
  const baseUrl = arg("--base-url");
  const out = arg("--out") || resolve(assets, "latest.json");
  if (!metaPath || !assets || !baseUrl) {
    throw new Error("Usage: latest-json.mjs --meta <file> --assets <dir> --base-url <url> [--out <file>]");
  }
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  const manifest = buildManifest({
    version: meta.version,
    notes: meta.notes,
    baseUrl,
    assets,
  });
  writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Wrote ${out} for ${manifest.version}.`);
}
