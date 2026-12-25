#!/usr/bin/env node
// Write the GitHub release body from the commit notes and the install notes.

import { readFileSync, writeFileSync } from "node:fs";

function arg(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? "" : (process.argv[index + 1] ?? "");
}

const metaPath = arg("--meta");
const out = arg("--out");
if (!metaPath || !out) {
  throw new Error("Usage: release-notes.mjs --meta <file> --out <file>");
}
const meta = JSON.parse(readFileSync(metaPath, "utf8"));
const footer = [
  "Lumcroft desktop apps for macOS, Windows and Linux.",
  "",
  "These installers are unsigned free downloads. No Apple, Microsoft or Google developer certificate was used, and there is no app store listing.",
  "",
  "- macOS: open the .dmg, drag Lumcroft to Applications, then right-click the app and choose Open the first time.",
  "- Windows: run the .exe. If SmartScreen appears, click More info, then Run anyway.",
  "- Linux: make the AppImage executable and run it, or install the .deb with your package manager.",
  "",
  "The app uses the same Lumcroft account, Worker and shelf as the website.",
  "",
  "The app can update itself from inside the window. The update packages are signed and checked before install.",
].join("\n");
writeFileSync(out, `${meta.notes.trim()}\n\n${footer}\n`);
console.log(`Wrote ${out}.`);
