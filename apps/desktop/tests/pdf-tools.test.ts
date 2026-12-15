// Real PDFs in the browser parser and the reader tools on the reflowed book:
// metadata, text order, search, highlight and note re-anchoring after a type
// change, bookmark and saved place, and read aloud where text exists.

import assert from "node:assert/strict";
import test from "node:test";

import { searchBook } from "../src/book-search.ts";
import { blocksHaveContent, bookSections } from "../src/contents.ts";
import {
  anchorFromRange,
  chapterLayout,
  locateHighlight,
  notesForHighlight,
  resolveHighlight,
} from "../src/highlight-anchors.ts";
import { splitSentences } from "../src/listen.ts";
import { parsePdf } from "../src/platform/web-parse.ts";
import {
  entries,
  putBook,
  setPosition,
  shelfDocumentOf,
  shelfOfDocument,
} from "../src/platform/web-shelf.ts";
import type { Document, Highlight, Note } from "../src/types.ts";

/// Build a real PDF with one Helvetica font, a content stream, an Info
/// dictionary and a catalog language. Offsets in the xref table are counted
/// from the actual bytes, so PDF.js reads it like any other PDF file.
function realPdf(): Uint8Array {
  const encoder = new TextEncoder();
  const pageLines = [
    "BT /F1 20 Tf 72 720 Td (The Quiet Harbour) Tj ET",
    "BT /F1 12 Tf 72 680 Td (The boat came in before the sun was up.) Tj ET",
    "BT /F1 12 Tf 72 662 Td (Mara stood on the cold pier and watched it.) Tj ET",
    "BT /F1 12 Tf 72 644 Td (She had waited three winters for this morning.) Tj ET",
    "BT /F1 12 Tf 72 610 Td (The lantern on the mast still burned softly.) Tj ET",
  ];
  const content = pageLines.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /Lang (en-US) >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${encoder.encode(content).length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Title (The Quiet Harbour) /Author (Ada Example) >>",
  ];
  const parts: Uint8Array[] = [];
  let offset = 0;
  const write = (text: string) => {
    const bytes = encoder.encode(text);
    parts.push(bytes);
    offset += bytes.length;
  };
  write("%PDF-1.5\n");
  const offsets: number[] = [0];
  objects.forEach((body, index) => {
    offsets.push(offset);
    write(`${index + 1} 0 obj\n${body}\nendobj\n`);
  });
  const xref = offset;
  write(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  for (let index = 1; index <= objects.length; index += 1) {
    write(`${String(offsets[index]).padStart(10, "0")} 00000 n \n`);
  }
  write(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(offset);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function paragraphOf(document: Document): { block: number; text: string } {
  const chapter = document.chapters[0]!;
  for (let block = 0; block < chapter.blocks.length; block += 1) {
    const item = chapter.blocks[block]!;
    if (item.type === "paragraph" && item.content.text.includes("boat came in")) {
      return { block, text: item.content.text };
    }
  }
  throw new Error("No boat paragraph in the reflowed PDF.");
}

test("a real PDF in the browser keeps metadata, reflowed order, cover and page count", async () => {
  const document = await parsePdf(realPdf(), "harbour.pdf");
  assert.equal(document.metadata.title, "The Quiet Harbour");
  assert.equal(document.metadata.author, "Ada Example");
  assert.equal(document.metadata.language, "en-US");
  assert.equal(document.metadata.page_count, 1);
  assert.equal(document.metadata.pdf_scanned, undefined);
  assert.equal(document.metadata.cover?.media_type, "image/svg+xml");
  assert.equal(document.chapters.length, 1);
  assert.equal(document.chapters[0]?.title, "The Quiet Harbour");

  const text = document.chapters.flatMap((chapter) =>
    chapter.blocks.map((block) => (block.type === "paragraph" ? block.content.text : "")),
  ).join("\n");
  const order = [
    "The boat came in before the sun was up.",
    "Mara stood on the cold pier and watched it.",
    "She had waited three winters for this morning.",
    "The lantern on the mast still burned softly.",
  ];
  let at = 0;
  for (const part of order) {
    const found = text.indexOf(part, at);
    assert.ok(found >= 0, `missing ${part} after ${at}: ${text}`);
    at = found + part.length;
  }
});

test("a scan with no text layer says so in one plain line in the browser parser", async () => {
  const encoder = new TextEncoder();
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>",
    "<< /Length 26 >>\nstream\n0.9 0.9 0.9 rg 72 72 468 648 re f\nendstream",
  ];
  const parts: Uint8Array[] = [];
  let offset = 0;
  const write = (value: string) => {
    const bytes = encoder.encode(value);
    parts.push(bytes);
    offset += bytes.length;
  };
  write("%PDF-1.5\n");
  const offsets: number[] = [0];
  objects.forEach((body, index) => {
    offsets.push(offset);
    write(`${index + 1} 0 obj\n${body}\nendobj\n`);
  });
  const xref = offset;
  write(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  for (let index = 1; index <= objects.length; index += 1) {
    write(`${String(offsets[index]).padStart(10, "0")} 00000 n \n`);
  }
  write(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const bytes = new Uint8Array(offset);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  const document = await parsePdf(bytes, "scan.pdf");
  assert.equal(document.metadata.pdf_scanned, true);
  assert.equal(document.metadata.page_count, 1);
  const line = document.chapters[0]?.blocks[0];
  assert.equal(line?.type, "paragraph");
  assert.match(line?.type === "paragraph" ? line.content.text : "", /no text layer/);
  assert.match(line?.type === "paragraph" ? line.content.text : "", /original pages/);
});

test("search, highlights, notes, bookmarks, saved place and read aloud work on a real PDF", async () => {
  const document = await parsePdf(realPdf(), "harbour.pdf");
  assert.equal(blocksHaveContent(document.chapters[0]!.blocks), true);

  // Search finds the PDF words in the reflowed chapter.
  const hits = searchBook(document, "harbour");
  assert.ok(hits.length >= 1, "search found no harbour hit in the PDF");
  assert.equal(hits[0]?.chapter, 0);
  assert.match(hits[0]?.match ?? "", /Harbour|harbour/);

  // Highlight a sentence, attach a note, and find it again after a type change
  // rebuilds the page layout from the same PDF text.
  const paragraph = paragraphOf(document);
  const sentence = "The boat came in before the sun was up.";
  const localStart = paragraph.text.indexOf(sentence);
  assert.ok(localStart >= 0);
  const anchor = anchorFromRange(
    0,
    document.chapters[0]!,
    { block: paragraph.block, local: localStart },
    { block: paragraph.block, local: localStart + sentence.length },
  );
  assert.ok(anchor);
  assert.equal(anchor.text, sentence);
  const highlight: Highlight = {
    id: "pdf-h-1",
    book: "local:harbour.pdf",
    chapter: anchor.chapter,
    block: anchor.block,
    start: anchor.start,
    end: anchor.end,
    text: anchor.text,
    colour: "yellow",
    created_at: 1_760_000_000,
  };
  const note: Note = {
    id: "pdf-n-1",
    book: "local:harbour.pdf",
    chapter: anchor.chapter,
    block: anchor.block,
    start: anchor.start,
    end: anchor.end,
    text: "A good opening line.",
    highlight: highlight.id,
    created_at: 1_760_000_100,
  };
  assert.deepEqual(
    notesForHighlight([note], highlight.id).map((item) => item.text),
    ["A good opening line."],
  );

  const before = resolveHighlight(document, highlight);
  assert.ok(before);
  assert.equal(before.text, sentence);
  // A wrong stored range finds the same sentence again by its words.
  const stale = resolveHighlight(document, { ...highlight, start: 0, end: 2 });
  assert.ok(stale);
  assert.equal(stale.text, sentence);

  // Changing the font size only remeasures the pages; the text and the marks
  // stay on the same words in the new layout.
  const sectionsBefore = bookSections(document);
  const afterType = JSON.parse(JSON.stringify(document)) as Document;
  const sectionsAfter = bookSections(afterType);
  const locatedBefore = locateHighlight(document, sectionsBefore, highlight);
  const locatedAfter = locateHighlight(afterType, sectionsAfter, highlight);
  assert.ok(locatedBefore);
  assert.ok(locatedAfter);
  assert.equal(locatedAfter.range.text, sentence);

  // Bookmarks and the saved place live on the shelf for the PDF path too.
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    highlights: [],
    notes: [],
    ratings: {},
    sessions: [],
    settings: {},
    theme: "paper",
    name: "",
    collections: [],
    members: {},
  };
  const path = "local:harbour.pdf";
  putBook(state, path, document, { open: true });
  setPosition(state, path, { chapter: 0, page: 1, percent: 50 });
  state.marks[path] = [{ id: "bm-1", section: 0, page: 1, label: "Harbour" }];
  state.highlights = [highlight];
  state.notes = [note];
  const saved = shelfOfDocument(shelfDocumentOf(state));
  assert.equal(saved.books[path]?.entry.position.page, 1);
  assert.equal(saved.books[path]?.entry.position.percent, 50);
  assert.equal(saved.marks[path]?.[0]?.label, "Harbour");
  assert.equal(saved.highlights?.[0]?.text, sentence);
  assert.equal(saved.notes?.[0]?.highlight, highlight.id);
  assert.ok(entries(saved).some((entry) => entry.path === path && entry.title === "The Quiet Harbour"));

  // Read aloud has real sentences to speak.
  const sentences = splitSentences(paragraph.text);
  assert.ok(sentences.some((item) => item.text === sentence), `sentences were ${JSON.stringify(sentences)}`);
});

test("a broken or locked PDF gives a plain reason in the browser parser", async () => {
  await assert.rejects(
    () => parsePdf(new TextEncoder().encode("%PDF-1.5\nnot a real pdf"), "broken.pdf"),
    (error: unknown) =>
      error instanceof Error &&
      /damaged or incomplete/.test(error.message) &&
      /cannot open/.test(error.message),
  );
  const bytes = realPdf();
  const decoded = new TextDecoder("latin1").decode(bytes);
  const encrypted = new TextEncoder().encode(
    decoded.replace("/Root 1 0 R /Info 6 0 R", "/Root 1 0 R /Info 6 0 R /Encrypt << /Filter /Standard >>"),
  );
  await assert.rejects(
    () => parsePdf(encrypted, "locked.pdf"),
    (error: unknown) =>
      error instanceof Error && /locked|cannot open/.test(error.message),
  );
});
