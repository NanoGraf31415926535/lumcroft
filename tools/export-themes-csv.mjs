// Export the theme tokens to a CSV reference table, or check that the
// committed CSV matches `apps/desktop/src/themes.json`.
//
// Usage:
//   node tools/export-themes-csv.mjs          write docs/themes.csv
//   node tools/export-themes-csv.mjs --check  fail when docs/themes.csv is stale

import { readFileSync, writeFileSync } from "node:fs";

const source = "apps/desktop/src/themes.json";
const target = "docs/themes.csv";

const data = JSON.parse(readFileSync(source, "utf8"));
const themes = Object.values(data.themes);
const tokens = Object.keys(themes[0].colors);

const lines = [];
lines.push(["token", ...themes.map((theme) => theme.name)].join(","));
for (const token of tokens) {
  lines.push([token, ...themes.map((theme) => theme.colors[token])].join(","));
}
for (let index = 0; index < 5; index += 1) {
  lines.push([`highlight${index + 1}`, ...themes.map((theme) => theme.highlights[index] ?? "")].join(","));
}
const csv = `${lines.join("\n")}\n`;

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(target, "utf8");
  } catch {
    current = "";
  }
  if (current !== csv) {
    console.log(`docs/themes.csv is out of date. Run: node tools/export-themes-csv.mjs`);
    process.exit(1);
  }
  console.log(`Themes CSV is current: ${String(themes.length)} themes, ${String(tokens.length + 5)} rows.`);
} else {
  writeFileSync(target, csv);
  console.log(`Wrote ${target}: ${String(themes.length)} themes, ${String(tokens.length + 5)} rows.`);
}
