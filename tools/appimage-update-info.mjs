#!/usr/bin/env node
// Embed AppImage update information and write the matching .zsync file.
//
// Usage:
//   node tools/appimage-update-info.mjs embed <AppImage> --owner OWNER --repo REPO --tag TAG
//   node tools/appimage-update-info.mjs print <AppImage>
//
// An AppImage type 2 runtime reserves a 1 KiB .upd_info ELF section for the
// update information string. Tauri's bundler leaves it zeroed, so we fill it
// here and make the .zsync file from the patched image.

import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, writeSync } from "node:fs";
import { basename, resolve } from "node:path";

function argValue(args, name) {
  const index = args.indexOf(name);
  if (index === -1 || index + 1 >= args.length) {
    throw new Error(`Missing ${name}`);
  }
  return args[index + 1];
}

function updInfoSection(appimage) {
  const out = execFileSync("objdump", ["-h", appimage], { encoding: "utf8" });
  for (const line of out.split(/\r?\n/)) {
    const match = /^\s*\d+\s+\.upd_info\s+([0-9a-fA-F]+)\s+[0-9a-fA-F]+\s+[0-9a-fA-F]+\s+([0-9a-fA-F]+)\s+/.exec(line);
    if (match) {
      const size = Number.parseInt(match[1], 16);
      const offset = Number.parseInt(match[2], 16);
      if (size > 0) {
        return { size, offset };
      }
    }
  }
  throw new Error(`No .upd_info section in ${appimage}; is it an AppImage type 2 runtime?`);
}

function readUpdateInformation(appimage) {
  const { size, offset } = updInfoSection(appimage);
  const buffer = Buffer.alloc(size);
  const fd = openSync(appimage, "r");
  try {
    readSync(fd, buffer, 0, size, offset);
  } finally {
    closeSync(fd);
  }
  const end = buffer.indexOf(0);
  return buffer.subarray(0, end === -1 ? size : end).toString("utf8");
}

function writeUpdateInformation(appimage, updateInformation) {
  const { size, offset } = updInfoSection(appimage);
  if (Buffer.byteLength(updateInformation) >= size) {
    throw new Error(`Update information (${Buffer.byteLength(updateInformation)} bytes) does not fit in the ${size}-byte .upd_info section`);
  }
  const buffer = Buffer.alloc(size);
  buffer.write(updateInformation, "utf8");
  const fd = openSync(appimage, "r+");
  try {
    writeSync(fd, buffer, 0, size, offset);
  } finally {
    closeSync(fd);
  }
  const readBack = readUpdateInformation(appimage);
  if (readBack !== updateInformation) {
    throw new Error(`Verification failed: .upd_info holds ${JSON.stringify(readBack)}, expected ${JSON.stringify(updateInformation)}`);
  }
}

const [command, appimageArg, ...rest] = process.argv.slice(2);
if (!command || !appimageArg) {
  throw new Error("Usage: appimage-update-info.mjs embed <AppImage> --owner OWNER --repo REPO --tag TAG | print <AppImage>");
}
const appimage = resolve(appimageArg);
if (!existsSync(appimage)) {
  throw new Error(`No such AppImage: ${appimage}`);
}

if (command === "print") {
  process.stdout.write(`${readUpdateInformation(appimage)}\n`);
} else if (command === "embed") {
  const owner = argValue(rest, "--owner");
  const repo = argValue(rest, "--repo");
  const tag = argValue(rest, "--tag");
  const asset = basename(appimage);
  const updateInformation = `gh-releases-zsync|${owner}|${repo}|latest|${asset}.zsync`;
  writeUpdateInformation(appimage, updateInformation);
  console.log(`Embedded update information: ${updateInformation}`);

  const url = `https://github.com/${owner}/${repo}/releases/download/${tag}/${asset}`;
  const zsyncPath = `${appimage}.zsync`;
  execFileSync("zsyncmake", ["-u", url, "-o", zsyncPath, appimage], { stdio: "inherit" });
  const header = readFileSync(zsyncPath, "utf8");
  if (!header.includes(`Filename: ${asset}`)) {
    throw new Error(`${zsyncPath} does not name ${asset}`);
  }
  console.log(`Wrote ${zsyncPath}`);
} else {
  throw new Error(`Unknown command: ${command}`);
}
