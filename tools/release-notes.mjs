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
  "- Windows: run the .exe installer. If SmartScreen appears, click More info, then Run anyway. Or download Lumcroft-Windows-X64-portable.zip, unzip it and run Lumcroft.exe without installing.",
  "- Linux: make the AppImage executable and run it, or install the .deb with your package manager.",
  "",
  "The app uses the same Lumcroft account, Worker and shelf as the website.",
  "",
  "The terminal app comes with the desktop app. Installing Lumcroft also installs the `lumcroft` command line tool, and the plain binaries are attached here too (Lumcroft-CLI-macOS-universal, Lumcroft-CLI-Windows-x64.exe, Lumcroft-CLI-Linux-x86_64).",
  "",
  "- macOS: the tool is inside Lumcroft.app at Contents/Resources/lumcroft. Run `ln -sf /Applications/Lumcroft.app/Contents/Resources/lumcroft ~/.local/bin/lumcroft` to put it on your PATH. Then run `lumcroft read book.epub` or `lumcroft shelf list`.",
  "- Windows: the installer puts lumcroft.exe next to Lumcroft and adds its folder to your PATH. Open a new terminal and run `lumcroft read book.epub` or `lumcroft shelf list`.",
  "- Linux: the .deb installs /usr/bin/lumcroft, so run `lumcroft read book.epub` or `lumcroft shelf list`. The AppImage carries it too: run the AppImage with --appimage-extract, then squashfs-root/usr/bin/lumcroft.",
  "",
  "The terminal uses the same signed in Lumcroft account and shelf as the app and the web reader. Sign in in the desktop app once before you use lumcroft.",
  "",
  "The app can update itself from inside the window. The update packages are signed and checked before install.",
].join("\n");
writeFileSync(out, `${meta.notes.trim()}\n\n${footer}\n`);
console.log(`Wrote ${out}.`);
