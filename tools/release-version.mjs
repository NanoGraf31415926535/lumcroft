#!/usr/bin/env node
// Read or set the Lumcroft desktop version everywhere the build reads it.
//
// Usage:
//   node tools/release-version.mjs next v0.1.0
//   node tools/release-version.mjs set 0.1.1

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function normalizeVersion(value) {
  const match = SEMVER.exec(String(value).trim());
  if (!match) {
    throw new Error(`Not a version: ${value}`);
  }
  return `${match[1]}.${match[2]}.${match[3]}`;
}

export function nextPatch(value) {
  const version = normalizeVersion(value);
  const [major, minor, patch] = version.split(".").map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

function writeJson(file, change) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  change(data);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

function replaceOne(file, pattern, replacement) {
  const before = readFileSync(file, "utf8");
  if (!pattern.test(before)) {
    throw new Error(`Could not find the version in ${file}`);
  }
  const after = before.replace(pattern, replacement);
  writeFileSync(file, after);
}

function setVersion(version, root = process.cwd()) {
  const desktop = resolve(root, "apps/desktop");
  writeJson(resolve(desktop, "package.json"), (data) => {
    data.version = version;
  });
  writeJson(resolve(desktop, "package-lock.json"), (data) => {
    data.version = version;
    if (data.packages && data.packages[""]) {
      data.packages[""].version = version;
    }
  });
  writeJson(resolve(desktop, "src-tauri/tauri.conf.json"), (data) => {
    data.version = version;
  });
  replaceOne(
    resolve(desktop, "src-tauri/Cargo.toml"),
    /(\[package\][\s\S]*?\nversion\s*=\s*")[^"]+(")/,
    `$1${version}$2`,
  );
  replaceOne(
    resolve(desktop, "src-tauri/Cargo.lock"),
    /(\[\[package\]\]\nname = "lumcroft-desktop"\nversion = ")[^"]+(")/,
    `$1${version}$2`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const command = process.argv[2];
  if (command === "next") {
    if (!process.argv[3]) {
      throw new Error("Usage: release-version.mjs next <version>");
    }
    console.log(nextPatch(process.argv[3]));
  } else if (command === "set") {
    if (!process.argv[3]) {
      throw new Error("Usage: release-version.mjs set <version>");
    }
    setVersion(normalizeVersion(process.argv[3]));
    console.log(`Set the desktop version to ${normalizeVersion(process.argv[3])}.`);
  } else {
    throw new Error("Usage: release-version.mjs next <version> | set <version>");
  }
}
