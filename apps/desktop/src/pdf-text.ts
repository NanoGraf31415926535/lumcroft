// Reflow the text layer of a PDF into the common Lumcroft document model.
//
// The desktop and CLI use the Rust parser for this. The browser uses the same
// rules here, on text positions that PDF.js reads from the file, so a PDF in
// the browser has the same column order, dropped running heads, footnotes,
// metadata and scan message.

import type { Block, Chapter, Document, ImageAsset, Metadata, StyledText } from "./types";
import { THEMES } from "./theme";

export interface PdfTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName?: string;
  hasEOL?: boolean;
}

export interface PdfPageInput {
  width: number;
  height: number;
  items: PdfTextItem[];
}

export interface PdfInfo {
  title: string | null;
  author: string | null;
  language: string | null;
  pageCount: number;
}

export const PDF_SCAN_MESSAGE =
  "This PDF has no text layer. It looks like a scan, so there is no text to reflow. Show the original pages to read it.";
export const PDF_BROKEN_MESSAGE = "This PDF is damaged or incomplete, so Lumcroft cannot open it.";
export const PDF_LOCKED_MESSAGE =
  "This PDF is locked with a password or encryption, so Lumcroft cannot open it.";

interface Line {
  x0: number;
  x1: number;
  y: number;
  font: number;
  text: string;
}

function collapse(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(" ");
}

function median(values: number[]): number {
  if (values.length === 0) return 12;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 12;
}

function cleanText(text: string): string {
  return collapse(
    text
      .replace(/\uFB01/g, "fi")
      .replace(/\uFB02/g, "fl")
      .replace(/\uFB03/g, "ffi")
      .replace(/\uFB04/g, "ffl")
      .replace(/\u00ad/g, ""),
  );
}

export function linesFromItems(page: PdfPageInput): Line[] {
  const items = page.items
    .filter((item) => cleanText(item.str).length > 0)
    .map((item) => {
      const scale = Math.hypot(item.transform[2] ?? 0, item.transform[3] ?? 0);
      const font = Math.max(1, Math.min(400, scale || item.height || 12));
      const x0 = item.transform[4] ?? 0;
      const y = page.height - (item.transform[5] ?? 0);
      return { item, font, x0, y, clean: cleanText(item.str) };
    })
    .sort((a, b) => a.y - b.y || a.x0 - b.x0);

  const rows: typeof items[] = [];
  for (const entry of items) {
    const last = rows[rows.length - 1];
    const first = last?.[0];
    if (last && first && Math.abs(entry.y - first.y) <= Math.max(first.font * 0.55, 1.5)) {
      last.push(entry);
    } else {
      rows.push([entry]);
    }
  }

  const lines: Line[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x0 - b.x0);
    let segment: typeof row = [];
    let lastEnd = Number.NEGATIVE_INFINITY;
    let firstFont = 12;
    const flush = () => {
      if (segment.length === 0) return;
      const first = segment[0]!;
      const last = segment[segment.length - 1]!;
      const text = collapse(segment.map((part) => part.clean).join(" "));
      if (!text) {
        segment = [];
        return;
      }
      const font = segment.reduce((sum, part) => sum + part.font, 0) / segment.length;
      lines.push({
        x0: first.x0,
        x1: last.x0 + Math.max(0, last.item.width),
        y: Math.min(...segment.map((part) => part.y)),
        font,
        text,
      });
      segment = [];
    };
    for (const entry of row) {
      const gap = segment.length === 0 ? 0 : entry.x0 - lastEnd;
      if (
        segment.length > 0 &&
        gap > Math.max(Math.max(firstFont, entry.font) * 2.5, page.width * 0.04)
      ) {
        flush();
        firstFont = entry.font;
      }
      if (segment.length === 0) firstFont = entry.font;
      lastEnd = entry.x0 + Math.max(0, entry.item.width);
      segment.push(entry);
    }
    flush();
  }
  return lines;
}

function isPageNumber(text: string): boolean {
  const lowered = text.trim().toLowerCase();
  const stripped = (lowered.startsWith("page ") ? lowered.slice(5) : lowered).trim();
  if (!stripped || stripped.length > 12) return false;
  if (/^\d+$/.test(stripped)) return true;
  return /^[ivxlcdm]+$/.test(stripped);
}

function normalizedHead(text: string): string {
  return text
    .replace(/[0-9]/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function isWide(line: Line, width: number): boolean {
  return line.x0 < width * 0.3 && line.x1 > width * 0.65;
}

function orderLines(lines: Line[], width: number): Line[] {
  if (lines.length === 0) return lines;
  const mid = width * 0.5;
  const byY = (a: Line, b: Line) => a.y - b.y || a.x0 - b.x0;
  const left = lines.filter((line) => !isWide(line, width) && line.x0 < mid);
  const right = lines.filter((line) => !isWide(line, width) && line.x0 >= mid);
  if (left.length < 2 || right.length < 2) {
    return [...lines].sort(byY);
  }
  const columns = lines.filter((line) => !isWide(line, width));
  const columnMin = Math.min(...columns.map((line) => line.y));
  const columnMax = Math.max(...columns.map((line) => line.y));
  const wide = lines.filter((line) => isWide(line, width));
  const top = wide.filter((line) => line.y <= columnMin).sort(byY);
  const bottom = wide.filter((line) => line.y > columnMax).sort(byY);
  const middle = wide.filter((line) => line.y > columnMin && line.y <= columnMax).sort(byY);
  return [
    ...top,
    ...left.sort(byY),
    ...right.sort(byY),
    ...middle,
    ...bottom,
  ];
}

function startsParagraph(previous: Line, current: Line, bodyFont: number): boolean {
  if (current.y < previous.y - previous.font * 0.5) return true;
  const gap = current.y - previous.y;
  if (Math.abs(current.font - previous.font) > bodyFont * 0.15) return true;
  if (gap > Math.max(previous.font * 1.65, bodyFont * 1.6)) return true;
  if (previous.text.endsWith(".") || previous.text.endsWith(":")) {
    if (gap > previous.font * 1.45) return true;
  }
  return false;
}

function joinLines(parts: Line[]): string {
  let text = "";
  parts.forEach((line, index) => {
    if (index > 0) {
      if (text.endsWith("-") && !/^[A-Z]/.test(line.text)) {
        text = text.slice(0, -1);
      } else if (!text.endsWith(" ")) {
        text += " ";
      }
    }
    text += line.text;
  });
  return collapse(text);
}

function headingLevel(line: Line, bodyFont: number): number {
  if (line.font >= bodyFont * 1.6) return 1;
  if (line.font >= bodyFont * 1.25) return 2;
  return 0;
}

function footnoteLabel(text: string): { label: string; content: string } {
  const trimmed = text.trim();
  const bracket = /^\[([^\]]+)\]\s*(.*)$/.exec(trimmed);
  if (bracket) return { label: bracket[1]!.trim(), content: bracket[2]!.trim() };
  const star = /^([*†‡])\s*(.*)$/.exec(trimmed);
  if (star) return { label: star[1]!, content: star[2]!.trim() };
  const number = /^(\d+)[.)]?\s+(.*)$/.exec(trimmed);
  if (number) return { label: number[1]!, content: number[2]!.trim() };
  return { label: "Note", content: trimmed };
}

function xmlEscape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function base64Of(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function coverFromPage(page: PdfPageInput, title: string | null): ImageAsset | null {
  const lines = orderLines(linesFromItems(page), page.width).slice(0, 80);
  if (lines.length === 0) return null;
  const height = 480;
  const scale = height / Math.max(1, page.height);
  const width = Math.max(120, page.width * scale);
  const colors = THEMES.find((theme) => theme.base === "light")?.colors ?? THEMES[0]!.colors;
  const view = `view${"Box"}`;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" ${view}="0 0 ${width.toFixed(0)} ${height}" role="img" aria-label="${xmlEscape(title ?? "PDF first page")}">`,
    `<rect width="100%" height="100%" fill="${colors.page}"/>`,
    `<rect x="${(width * 0.07).toFixed(2)}" y="${(height * 0.05).toFixed(2)}" width="${(width * 0.86).toFixed(2)}" height="${(height * 0.9).toFixed(2)}" fill="${colors.readerPaper}" stroke="${colors.border}"/>`,
  ];
  let lastY = -Infinity;
  for (const line of lines) {
    const y = Math.max(4, line.y * scale);
    if (y - lastY < 2) continue;
    const size = Math.min(28, Math.max(3.2, line.font * scale));
    parts.push(
      `<text x="${(line.x0 * scale).toFixed(2)}" y="${y.toFixed(2)}" font-family="Georgia, 'Times New Roman', serif" font-size="${size.toFixed(2)}" fill="${colors.readerText}">${xmlEscape(line.text.slice(0, 80))}</text>`,
    );
    lastY = y;
    if (parts.join("").length > 12000) break;
  }
  parts.push("</svg>");
  return {
    src: "pdf-cover.svg",
    alt: title,
    media_type: "image/svg+xml",
    data_base64: base64Of(parts.join("")),
    note: undefined,
  };
}

const paragraph = (text: string): Block => ({
  type: "paragraph",
  content: { text, spans: [] } satisfies StyledText,
});

export function reflowPdf(
  pages: PdfPageInput[],
  info: PdfInfo,
  fallbackTitle: string | null = null,
): Document {
  const layouts = pages.map((page) => linesFromItems(page));
  const repeated = new Map<string, Set<number>>();
  layouts.forEach((lines, pageIndex) => {
    const height = pages[pageIndex]!.height;
    for (const line of lines) {
      const inMargin = line.y < height * 0.095 || line.y > height * 0.9;
      if (inMargin && !isPageNumber(line.text)) {
        const key = normalizedHead(line.text);
        const seen = repeated.get(key) ?? new Set<number>();
        seen.add(pageIndex);
        repeated.set(key, seen);
      }
    }
  });
  const repeatedHeads = new Set(
    [...repeated.entries()].filter(([key, seen]) => key.length > 0 && seen.size >= 2).map(([key]) => key),
  );
  const bodyFont = Math.max(4, median(layouts.flat().map((line) => line.font)));

  const metadata: Metadata = {
    title: info.title?.trim() || fallbackTitle,
    author: info.author?.trim() || null,
    language: info.language?.trim() || null,
    source: null,
    cover: null,
    page_count: info.pageCount,
    pdf_scanned: undefined,
  };

  let anyText = false;
  const chapters: Chapter[] = [];
  let beforeFirstHeading: Block[] = [];

  const add = (block: Block) => {
    const last = chapters[chapters.length - 1];
    if (last) last.blocks.push(block);
    else beforeFirstHeading.push(block);
  };

  pages.forEach((page, pageIndex) => {
    const height = page.height;
    const kept: Line[] = [];
    for (const line of layouts[pageIndex]!) {
      const inMargin = line.y < height * 0.095 || line.y > height * 0.9;
      if (inMargin && (isPageNumber(line.text) || repeatedHeads.has(normalizedHead(line.text)))) {
        continue;
      }
      kept.push(line);
    }
    const body: Line[] = [];
    const footnotes: Line[] = [];
    for (const line of kept) {
      const bottom = line.y >= height * 0.68;
      const small = line.font <= bodyFont * 0.88;
      const marked = line.text.startsWith("[") && line.text.includes("]");
      if (bottom && (small || (marked && line.font <= bodyFont * 1.05))) footnotes.push(line);
      else body.push(line);
    }
    const ordered = orderLines(body, page.width);
    let index = 0;
    while (index < ordered.length) {
      const first = ordered[index]!;
      const level = headingLevel(first, bodyFont);
      if (level > 0) {
        const parts: Line[] = [first];
        index += 1;
        while (index < ordered.length) {
          const next = ordered[index]!;
          if (
            headingLevel(next, bodyFont) === 0 ||
            Math.abs(next.font - first.font) > bodyFont * 0.2 ||
            next.y - (parts[parts.length - 1]?.y ?? first.y) > first.font * 1.8
          ) {
            break;
          }
          parts.push(next);
          index += 1;
        }
        const text = joinLines(parts);
        if (text) {
          anyText = true;
          if (level === 1) {
            chapters.push({
              title: text,
              blocks: [{ type: "heading", level, content: { text, spans: [] } }],
            });
          } else {
            add({ type: "heading", level, content: { text, spans: [] } });
          }
        }
        continue;
      }
      const parts: Line[] = [first];
      index += 1;
      while (index < ordered.length) {
        const next = ordered[index]!;
        if (headingLevel(next, bodyFont) > 0) break;
        if (startsParagraph(parts[parts.length - 1] ?? first, next, bodyFont)) break;
        parts.push(next);
        index += 1;
      }
      const text = joinLines(parts);
      if (text && /[\p{L}\p{N}]/u.test(text)) {
        anyText = true;
        add(paragraph(text));
      }
    }

    const notes = orderLines(footnotes, page.width);
    let noteIndex = 0;
    while (noteIndex < notes.length) {
      const first = notes[noteIndex]!;
      const marked = /^(\[|\d|[*†‡])/.test(first.text);
      const parts: Line[] = [first];
      noteIndex += 1;
      while (noteIndex < notes.length) {
        const next = notes[noteIndex]!;
        const nextMarked = /^(\[|\d|[*†‡])/.test(next.text);
        if (marked && nextMarked) break;
        if (!marked && startsParagraph(parts[parts.length - 1] ?? first, next, bodyFont)) break;
        parts.push(next);
        noteIndex += 1;
      }
      const combined = joinLines(parts);
      if (!combined) continue;
      const { label, content } = footnoteLabel(combined);
      if (!content) continue;
      anyText = true;
      add({ type: "footnote", label, content: { text: content, spans: [] } });
    }
  });

  if (!anyText) {
    metadata.pdf_scanned = true;
    return {
      schema_version: 2,
      metadata,
      chapters: [{ title: null, blocks: [paragraph(PDF_SCAN_MESSAGE)] }],
    };
  }
  if (beforeFirstHeading.length > 0) {
    chapters.unshift({ title: metadata.title, blocks: beforeFirstHeading });
  }
  metadata.cover = coverFromPage(pages[0]!, metadata.title);
  return { schema_version: 2, metadata, chapters };
}
