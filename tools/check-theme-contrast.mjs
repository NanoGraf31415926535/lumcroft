// Check every theme in docs/themes.csv for readable contrast.
//
// Body text must reach 4.5:1 on its background. Borders and focus rings must
// reach 3:1. The check reads the CSV that the app loads, so the table and the
// app can never drift apart. Exit code 1 when any pair fails.

import { readFileSync } from "node:fs";

const csv = readFileSync("docs/themes.csv", "utf8").trim().split("\n");
const header = csv[0].split(",");
const names = header.slice(1);
const table = new Map();
for (const line of csv.slice(1)) {
  const cells = line.split(",");
  table.set(cells[0], cells.slice(1));
}
function theme(name) {
  const values = {};
  for (const [token, row] of table) {
    values[token] = row[names.indexOf(name)];
  }
  return values;
}

function channels(value) {
  const clean = value.trim().replace("#", "");
  const size = clean.length === 3 ? 1 : 2;
  return [0, 1, 2].map((index) => Number.parseInt(clean.slice(index * size, index * size + size) || "0", 16));
}
function luminance(value) {
  const parts = channels(value).map((channel) => {
    const ratio = channel / 255;
    return ratio <= 0.03928 ? ratio / 12.92 : Math.pow((ratio + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2];
}
function contrast(first, second) {
  const a = luminance(first);
  const b = luminance(second);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

const TEXT = [
  ["text", ["page", "surface", "raised", "card", "row", "dialog", "rail", "header", "button"]],
  ["buttonText", ["button"]],
  ["selectionText", ["selection"]],
  ["muted", ["page", "surface"]],
  ["readerText", ["readerPaper"]],
  ["onAccent", ["accent"]],
  ["danger", ["page", "surface"]],
  ["warning", ["page", "surface"]],
  ["success", ["page", "surface"]],
  ["info", ["page", "surface"]],
];
const EDGE = [
  ["accent", ["page", "surface"]],
  ["border", ["page", "surface", "raised", "card", "dialog"]],
  ["readerBorder", ["readerPaper"]],
  ["focus", ["page", "surface", "card", "raised", "dialog", "button"]],
];

let fail = 0;
let checks = 0;
let lowestText = { ratio: 99, where: "" };
let lowestEdge = { ratio: 99, where: "" };
for (const name of names) {
  const colors = theme(name);
  for (const [ink, papers] of TEXT) {
    for (const paper of papers) {
      checks += 1;
      const ratio = contrast(colors[ink], colors[paper]);
      if (ratio < lowestText.ratio) lowestText = { ratio, where: `${name} ${ink}/${paper}` };
      if (ratio < 4.5) {
        console.log(`FAIL ${name}: ${ink} on ${paper} is ${ratio.toFixed(2)}, needs 4.5`);
        fail += 1;
      }
    }
  }
  for (const [ink, papers] of EDGE) {
    const need = ink === "accent" ? 3 : 3;
    for (const paper of papers) {
      checks += 1;
      const ratio = contrast(colors[ink], colors[paper]);
      if (ratio < lowestEdge.ratio) lowestEdge = { ratio, where: `${name} ${ink}/${paper}` };
      if (ratio < need) {
        console.log(`FAIL ${name}: ${ink} on ${paper} is ${ratio.toFixed(2)}, needs 3`);
        fail += 1;
      }
    }
  }
}
console.log(
  `Checked ${String(names.length)} themes, ${String(checks)} pairs. Lowest body text: ${lowestText.ratio.toFixed(2)} (${lowestText.where}). Lowest border or focus: ${lowestEdge.ratio.toFixed(2)} (${lowestEdge.where}).`,
);
if (fail > 0) {
  console.log(`Theme contrast check failed: ${String(fail)} pair(s) below the line.`);
  process.exit(1);
}
console.log("Theme contrast check passed: every theme meets 4.5:1 for text and 3:1 for borders and focus.");
