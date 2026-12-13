// Fetch the fonts that Pagefold ships and write the one font list.
//
// Run from the repo root:
//
//   node tools/fetch-fonts.mjs
//
// Every face is free to ship under the SIL Open Font Licence 1.1, except where
// the list says otherwise. The files are the Latin subset, because a book in
// the languages Pagefold reads needs Latin letters, accents and punctuation.
// The size of each file is printed, so a face that is too big is easy to see.
//
// The script writes:
//   apps/desktop/public/fonts/<id>.woff2      the font files
//   apps/desktop/public/fonts/LICENCES.md     the licence of each face
//   apps/desktop/src/fonts.json               the one list the app reads

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fontDir = join(root, "apps/desktop/public/fonts");
const listPath = join(root, "apps/desktop/src/fonts.json");

const BROWSER =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

/// Every face of the reader. `google` is the family name at Google Fonts.
/// `file` is the name of the face at the source, for a face that is not there.
const FACES = [
  {
    id: "literata",
    name: "Literata",
    google: "Literata",
    kind: "serif",
    note: "Made for reading a book on a screen.",
  },
  {
    id: "source-serif",
    name: "Source Serif",
    google: "Source Serif 4",
    kind: "serif",
    note: "A calm serif for long reading.",
  },
  {
    id: "eb-garamond",
    name: "EB Garamond",
    google: "EB Garamond",
    kind: "serif",
    note: "An old book face with a light touch.",
  },
  {
    id: "crimson",
    name: "Crimson",
    google: "Crimson Pro",
    kind: "serif",
    note: "A small serif that fits many words on a line.",
  },
  {
    id: "libre-baskerville",
    name: "Libre Baskerville",
    google: "Libre Baskerville",
    kind: "serif",
    note: "Wide letterforms, easy at a distance.",
  },
  {
    id: "lora",
    name: "Lora",
    google: "Lora",
    kind: "serif",
    note: "A brushed serif with strong stems.",
  },
  {
    id: "gentium",
    name: "Gentium",
    google: "Gentium Book Plus",
    kind: "serif",
    note: "A book face made for many languages.",
  },
  {
    id: "bitter",
    name: "Bitter",
    google: "Bitter",
    kind: "slab",
    note: "A slab serif with a steady foot.",
  },
  {
    id: "inter",
    name: "Inter",
    google: "Inter",
    kind: "sans",
    note: "A neutral sans for the screen.",
  },
  {
    id: "plex-sans",
    name: "IBM Plex Sans",
    google: "IBM Plex Sans",
    kind: "sans",
    note: "A humanist sans with a wide stance.",
  },
  {
    id: "public-sans",
    name: "Public Sans",
    google: "Public Sans",
    kind: "sans",
    note: "A plain sans with open shapes.",
  },
  {
    id: "work-sans",
    name: "Work Sans",
    google: "Work Sans",
    kind: "sans",
    note: "A quiet sans that holds a long line.",
  },
  {
    id: "jetbrains-mono",
    name: "JetBrains Mono",
    google: "JetBrains Mono",
    kind: "mono",
    note: "A mono for code inside a book.",
  },
  {
    id: "plex-mono",
    name: "IBM Plex Mono",
    google: "IBM Plex Mono",
    kind: "mono",
    note: "A mono with a book manner.",
  },
  {
    id: "atkinson",
    name: "Atkinson Hyperlegible",
    google: "Atkinson Hyperlegible",
    kind: "sans",
    note: "For readers who find small text hard.",
  },
  {
    id: "opendyslexic",
    name: "OpenDyslexic",
    kind: "sans",
    note: "For readers with dyslexia.",
  },
];

/// The Latin block of a Google Fonts style sheet, with the weight it covers.
function latinBlocks(css) {
  const blocks = [];
  const pattern = /@font-face\s*{([^}]+)}/g;
  let match;
  while ((match = pattern.exec(css)) !== null) {
    const body = match[1];
    const weight = /font-weight:\s*([^;]+);/.exec(body)?.[1]?.trim() ?? "";
    const url = /url\(([^)]+)\)/.exec(body)?.[1]?.trim() ?? "";
    const range = /unicode-range:\s*([^;]+);/.exec(body)?.[1]?.trim() ?? "";
    if (url) {
      blocks.push({ weight, url, range });
    }
  }
  return blocks.filter((block) => block.range.includes("U+0000-00FF"));
}

async function get(url) {
  const response = await fetch(url, { headers: { "User-Agent": BROWSER } });
  if (!response.ok) {
    throw new Error(`${response.status} for ${url}`);
  }
  return response;
}

async function googleFace(face) {
  const family = face.google.replace(/ /g, "+");
  let css = null;
  for (const spec of ["wght@400..700", "wght@400;700"]) {
    const url = `https://fonts.googleapis.com/css2?family=${family}:${spec}&display=swap`;
    const response = await fetch(url, { headers: { "User-Agent": BROWSER } });
    if (response.ok) {
      css = await response.text();
      break;
    }
  }
  if (!css) {
    throw new Error(`no style sheet for ${face.name}`);
  }
  const blocks = latinBlocks(css);
  if (blocks.length === 0) {
    throw new Error(`no Latin block for ${face.name}`);
  }
  const urls = [...new Set(blocks.map((block) => block.url))];
  const weightText = blocks.map((block) => block.weight).join(" ");
  const variable = urls.length === 1 && /\d\s+\d/.test(weightText);
  const range = variable
    ? weightText
    : [...new Set(blocks.map((block) => block.weight))].join(" ");
  const files = [];
  if (variable) {
    const name = `${face.id}.woff2`;
    await download(urls[0], name);
    files.push({ file: name, weight: range });
  } else {
    for (const block of blocks) {
      const name = `${face.id}-${block.weight.replace(/\s+/g, "-")}.woff2`;
      if (!files.some((found) => found.file === name)) {
        await download(block.url, name);
        files.push({ file: name, weight: block.weight });
      }
    }
  }
  const weights = files
    .flatMap((file) => file.weight.split(" ").map(Number))
    .filter((value) => Number.isFinite(value));
  return {
    id: face.id,
    name: face.name,
    kind: face.kind,
    note: face.note,
    licence: "OFL-1.1",
    weight: [Math.min(...weights), Math.max(...weights)],
    files,
    unicodeRange: blocks[0].range,
  };
}

async function download(url, name) {
  const response = await get(url);
  const bytes = new Uint8Array(await response.arrayBuffer());
  await writeFile(join(fontDir, name), bytes);
  console.log(`  ${name} ${Math.round(bytes.length / 1024)} KB`);
}

async function openDyslexic() {
  const base =
    "https://cdn.jsdelivr.net/gh/antijingoist/opendyslexic@master/compiled/OpenDyslexic-Regular.woff2";
  const name = "opendyslexic.woff2";
  await download(base, name);
  return {
    id: "opendyslexic",
    name: "OpenDyslexic",
    kind: "sans",
    note: "For readers with dyslexia.",
    licence: "OFL-1.1",
    weight: [400, 400],
    files: [{ file: name, weight: "400" }],
    unicodeRange:
      "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+20AC, U+2122, U+FEFF, U+FFFD",
  };
}

async function licenceOf(face) {
  if (face.id === "opendyslexic") {
    const response = await get(
      "https://cdn.jsdelivr.net/gh/antijingoist/opendyslexic@master/OFL.txt",
    ).catch(() => null);
    const text = response ? await response.text() : "";
    const line = /Copyright[^\n]+/i.exec(text)?.[0] ?? "Copyright the OpenDyslexic authors.";
    return line.trim();
  }
  const folder = face.google.toLowerCase().replace(/[^a-z0-9]/g, "");
  const response = await get(
    `https://raw.githubusercontent.com/google/fonts/main/ofl/${folder}/OFL.txt`,
  );
  const text = await response.text();
  const line = /Copyright[^\n]+/i.exec(text)?.[0] ?? "Copyright the authors.";
  return line.trim();
}

await mkdir(fontDir, { recursive: true });
const fonts = [];
for (const face of FACES) {
  console.log(face.name);
  if (face.id === "opendyslexic") {
    fonts.push(await openDyslexic());
    continue;
  }
  fonts.push(await googleFace(face));
}

const licences = [];
for (const face of FACES) {
  const line = await licenceOf(face);
  licences.push(
    `- ${face.name} (${face.kind}): SIL Open Font Licence 1.1 (OFL-1.1). ${line}\n  Source: ${
      face.google ? `https://fonts.google.com/specimen/${face.google.replace(/ /g, "+")}` : "https://github.com/antijingoist/opendyslexic"
    }`,
  );
}

const list = {
  version: 1,
  default: "literata",
  fonts,
};
await writeFile(listPath, `${JSON.stringify(list, null, 2)}\n`);
await writeFile(
  join(fontDir, "LICENCES.md"),
  `# Font licences\n\nEvery face below is free to ship under the SIL Open Font Licence 1.1 (OFL-1.1).\nThe licence ids are the ones of the SPDX list, so a face is easy to check.\nThe full text is in \`OFL-1.1.txt\` next to this file.\n\n${licences.join("\n")}\n\n## The subset\n\nEach file is the Latin subset of the face: Latin letters, accents and the\npunctuation a book uses (quotes, dashes, ellipsis). A letter that is not in the\nfile falls back to the next face in the stack.\n`,
);
console.log(`\n${fonts.length} faces, written to apps/desktop/src/fonts.json`);
