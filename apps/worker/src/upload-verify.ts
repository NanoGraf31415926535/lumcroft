// Server-side checks for an uploaded book file.
//
// The browser does not decide what text a book contains. An EPUB is opened
// here: the ZIP directory is checked for encryption, unsafe paths, entry count
// and decompression bombs, then the OPF spine is followed and the XHTML
// chapters are turned into the same small reader document the store already
// uses. A PDF is checked for its header, end marker, encryption and page cap;
// PDF text extraction stays in the reader, so a PDF starts as pending and is
// confirmed by admin review. A cover image is checked by magic bytes in
// publisher.ts before it is stored.

const MAX_ZIP_ENTRIES = 2000;
const MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 200;
const MAX_PDF_PAGES = 5000;
const MAX_CHAPTERS = 2000;
const MAX_DOCUMENT_CHARS = 2_500_000;

export interface VerifyMeta {
  title: string;
  author: string;
  language: string;
}

export interface FileMetadata {
  title?: string;
  author?: string;
  language?: string;
}

export type EpubResult =
  | {
      ok: true;
      document: Record<string, unknown>;
      note: string;
      sampleChapter: string | null;
      metadata: FileMetadata;
    }
  | { ok: false; note: string };

export type PdfResult =
  | { ok: true; pages: number; note: string; metadata: FileMetadata }
  | { ok: false; note: string };

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

const textEncoder = new TextDecoder("utf-8");
const latin1 = new TextDecoder("latin1");

function u16(bytes: Uint8Array, at: number): number {
  return bytes[at]! | (bytes[at + 1]! << 8);
}

function u32(bytes: Uint8Array, at: number): number {
  return (
    (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0
  );
}

function normalizePath(raw: string): string | null {
  if (!raw || raw.includes("\0") || raw.includes("\\") || raw.startsWith("/")) return null;
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (part === "" || part === "." || part === "..") {
      if (part === "..") return null;
      continue;
    }
    parts.push(part);
  }
  if (parts.length === 0) return null;
  return parts.join("/");
}

function readZipDirectory(bytes: Uint8Array): ZipEntry[] | { error: string } {
  if (bytes.length < 22) return { error: "The EPUB file is too short or damaged." };
  let eocd = -1;
  const lowest = Math.max(0, bytes.length - 65557);
  for (let at = bytes.length - 22; at >= lowest; at -= 1) {
    if (u32(bytes, at) === 0x06054b50) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) return { error: "The EPUB file is not a valid ZIP container." };
  const disk = u16(bytes, eocd + 4);
  const cdDisk = u16(bytes, eocd + 6);
  const entryCount = u16(bytes, eocd + 10);
  const cdSize = u32(bytes, eocd + 12);
  const cdOffset = u32(bytes, eocd + 16);
  if (disk !== 0 || cdDisk !== 0) return { error: "Multi-part EPUB files are not supported." };
  if (entryCount === 0) return { error: "The EPUB file is empty." };
  if (entryCount === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    return { error: "This EPUB uses ZIP64 and is too large to accept." };
  }
  if (entryCount > MAX_ZIP_ENTRIES) {
    return { error: `The EPUB has too many files (limit ${String(MAX_ZIP_ENTRIES)}).` };
  }
  if (cdOffset + cdSize > bytes.length) return { error: "The EPUB file is damaged." };

  const entries: ZipEntry[] = [];
  let totalUncompressed = 0;
  let at = cdOffset;
  for (let count = 0; count < entryCount; count += 1) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) {
      return { error: "The EPUB ZIP directory is damaged." };
    }
    const flags = u16(bytes, at + 8);
    const method = u16(bytes, at + 10);
    const compressedSize = u32(bytes, at + 20);
    const uncompressedSize = u32(bytes, at + 24);
    const nameLen = u16(bytes, at + 28);
    const extraLen = u16(bytes, at + 30);
    const commentLen = u16(bytes, at + 32);
    const localOffset = u32(bytes, at + 42);
    if (at + 46 + nameLen + extraLen + commentLen > bytes.length) {
      return { error: "The EPUB ZIP directory is damaged." };
    }
    const rawName = textEncoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const next = at + 46 + nameLen + extraLen + commentLen;
    at = next;
    if ((flags & 0x1) !== 0 || (flags & 0x40) !== 0) {
      return { error: "Encrypted EPUB files cannot be published." };
    }
    const normalized = normalizePath(rawName);
    if (normalized === null) {
      return { error: "The EPUB contains an unsafe file path." };
    }
    if (method !== 0 && method !== 8) {
      return { error: "The EPUB uses an unsupported compression method." };
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      return { error: "This EPUB uses ZIP64 and is too large to accept." };
    }
    if (uncompressedSize > MAX_ENTRY_BYTES) {
      return { error: "One file in the EPUB is larger than the 32 MB limit." };
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_UNCOMPRESSED_BYTES) {
      return { error: "The EPUB text would expand beyond the 64 MB limit." };
    }
    if (uncompressedSize > 0 && compressedSize === 0) {
      return { error: "The EPUB file is damaged." };
    }
    if (uncompressedSize > 1024 * 1024 && uncompressedSize / Math.max(1, compressedSize) > MAX_COMPRESSION_RATIO) {
      return { error: "The EPUB has a compression ratio that looks like a zip bomb." };
    }
    if (localOffset + 30 > bytes.length || u32(bytes, localOffset) !== 0x04034b50) {
      return { error: "The EPUB ZIP entry is damaged." };
    }
    const localNameLen = u16(bytes, localOffset + 26);
    const localExtraLen = u16(bytes, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > bytes.length) {
      return { error: "The EPUB ZIP entry is damaged." };
    }
    entries.push({
      name: rawName.endsWith("/") ? rawName : normalized,
      method,
      compressedSize,
      uncompressedSize,
      localOffset,
    });
  }
  return entries;
}

async function inflateRaw(data: Uint8Array, cap: number): Promise<Uint8Array> {
  const stream = new Blob([data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw new Error("too-large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readZipEntry(bytes: Uint8Array, entry: ZipEntry): Promise<Uint8Array> {
  const localNameLen = u16(bytes, entry.localOffset + 26);
  const localExtraLen = u16(bytes, entry.localOffset + 28);
  const dataStart = entry.localOffset + 30 + localNameLen + localExtraLen;
  const data = bytes.subarray(dataStart, dataStart + entry.compressedSize);
  let out: Uint8Array;
  if (entry.method === 0) {
    out = data;
  } else {
    out = await inflateRaw(data, Math.min(entry.uncompressedSize + 1, MAX_ENTRY_BYTES));
  }
  if (out.byteLength !== entry.uncompressedSize) {
    throw new Error("size-mismatch");
  }
  return out;
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    switch (body.toLowerCase()) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return '"';
      case "apos": return "'";
      case "nbsp": return " ";
      case "mdash": return "—";
      case "ndash": return "–";
      case "hellip": return "…";
      case "rsquo": return "’";
      case "lsquo": return "‘";
      case "ldquo": return "“";
      case "rdquo": return "”";
      default: return whole;
    }
  });
}

function plainText(html: string): string {
  const stripped = html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ");
  return decodeEntities(stripped).replace(/\s+/g, " ").trim();
}

function htmlToBlocks(html: string): unknown[] {
  const body = /<body\b[^>]*>([\s\S]*)<\/body\s*>/i.exec(html)?.[1] ?? html;
  const clean = body.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  const blocks: unknown[] = [];
  const pattern = /<(h[1-6]|p|blockquote|li|pre)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(clean)) !== null) {
    const tag = (match[1] ?? "p").toLowerCase();
    const text = plainText(match[2] ?? "");
    if (!text) continue;
    const styled = { text, spans: [] };
    if (tag.startsWith("h") && tag.length === 2) {
      const level = Number(tag[1]);
      blocks.push({ type: "heading", level: Number.isFinite(level) ? level : 2, content: styled });
    } else if (tag === "blockquote") {
      blocks.push({ type: "quote", content: styled });
    } else {
      blocks.push({ type: "paragraph", content: styled });
    }
  }
  if (blocks.length === 0) {
    const text = plainText(clean);
    if (text) blocks.push({ type: "paragraph", content: { text, spans: [] } });
  }
  return blocks;
}

function wordsInText(value: unknown): number {
  return typeof value === "string" ? value.split(/\s+/).filter(Boolean).length : 0;
}

function countWordsIn(blocks: unknown[]): number {
  let words = 0;
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const row = block as Record<string, unknown>;
    const content = row.content as { text?: unknown } | undefined;
    const type = typeof row.type === "string" ? row.type : "";
    if (type === "list" && Array.isArray(row.items)) {
      for (const item of row.items) {
        const text = (item as { text?: unknown } | null)?.text;
        words += wordsInText(text);
      }
    } else if (type === "code") {
      words += wordsInText(row.text);
    } else if (type === "table") {
      const header = Array.isArray(row.header) ? row.header : [];
      const rows = Array.isArray(row.rows) ? row.rows : [];
      for (const cell of header) {
        words += wordsInText((cell as { text?: unknown } | null)?.text);
      }
      for (const line of rows) {
        if (!Array.isArray(line)) continue;
        for (const cell of line) {
          words += wordsInText((cell as { text?: unknown } | null)?.text);
        }
      }
    } else {
      words += wordsInText(content?.text);
    }
  }
  return words;
}

function resolveHref(baseDir: string, href: string): string | null {
  let decoded = href;
  try {
    decoded = decodeURIComponent(href);
  } catch {
    decoded = href;
  }
  const combined = baseDir ? `${baseDir}/${decoded}` : decoded;
  return normalizePath(combined);
}

function dirOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

function firstMatch(source: string, pattern: RegExp): string | null {
  const match = pattern.exec(source);
  return match?.[1] ? decodeEntities(match[1]).replace(/\s+/g, " ").trim() || null : null;
}

/// Title, author and language carried by the EPUB package document.
function opfMetadata(xml: string): FileMetadata {
  const tag = (name: string): string => {
    const pattern = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?${name}\\s*>`, "i");
    const found = pattern.exec(xml)?.[1];
    if (!found) return "";
    return plainText(found).slice(0, 200);
  };
  const title = tag("title");
  const author = tag("creator");
  const language = tag("language").toLowerCase();
  const out: FileMetadata = {};
  if (title) out.title = title;
  if (author) out.author = author;
  if (/^[a-z]{2,8}(-[a-z0-9]{2,8}){0,2}$/.test(language)) out.language = language;
  return out;
}

export async function extractEpub(bytes: Uint8Array, meta: VerifyMeta): Promise<EpubResult> {
  const directory = readZipDirectory(bytes);
  if (!Array.isArray(directory)) return { ok: false, note: directory.error };
  const byName = new Map<string, ZipEntry>();
  for (const entry of directory) {
    if (!entry.name.endsWith("/")) byName.set(entry.name, entry);
  }
  const readText = async (entry: ZipEntry): Promise<string> => {
    const data = await readZipEntry(bytes, entry);
    return textEncoder.decode(data);
  };

  // DRM check: font obfuscation is allowed, encryption of text files is not.
  const encryption = byName.get("META-INF/encryption.xml");
  if (encryption) {
    const xml = await readText(encryption);
    if (/<(?:\w+:)?EncryptedData\b/i.test(xml)) {
      const uris = [...xml.matchAll(/URI\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1] ?? "");
      const algorithms = [...xml.matchAll(/Algorithm\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1] ?? "");
      const fontAlgorithms = new Set([
        "http://www.idpf.org/2008/embedding",
        "http://ns.adobe.com/pdf/enc#RC",
      ]);
      const textEncrypted = uris.some((uri) => /\.(x?html?|opf|ncx)(?:[?#]|$)/i.test(uri));
      const otherAlgorithm = algorithms.some((algorithm) => !fontAlgorithms.has(algorithm));
      if (textEncrypted || otherAlgorithm) {
        return { ok: false, note: "This EPUB is encrypted with DRM and cannot be published." };
      }
    }
  }

  let opfPath: string | null = null;
  const container = byName.get("META-INF/container.xml");
  if (container) {
    const xml = await readText(container);
    const rootfile = /<(?:\w+:)?rootfile\b[^>]*full-path\s*=\s*["']([^"']+)["']/i.exec(xml);
    if (rootfile?.[1]) opfPath = normalizePath(rootfile[1]);
  }
  if (!opfPath) {
    const candidate = [...byName.keys()].find((name) => name.toLowerCase().endsWith(".opf"));
    if (candidate) opfPath = candidate;
  }
  if (!opfPath || !byName.has(opfPath)) {
    return { ok: false, note: "The EPUB has no package document (OPF)." };
  }
  const opf = await readText(byName.get(opfPath)!);
  const fileMeta = opfMetadata(opf);
  const baseDir = dirOf(opfPath);

  const manifest = new Map<string, { path: string | null; mediaType: string }>();
  for (const item of opf.matchAll(/<(?:\w+:)?item\b[^>]*>/gi)) {
    const tag = item[0];
    const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const mediaType = (/\bmedia-type\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1] ?? "").toLowerCase();
    if (id && href) manifest.set(id, { path: resolveHref(baseDir, href), mediaType });
  }
  const isHtml = (item: { path: string | null; mediaType: string }): boolean =>
    item.mediaType === "application/xhtml+xml" ||
    item.mediaType === "text/html" ||
    (!item.mediaType && !!item.path && /\.(x?html?|htm)$/i.test(item.path));

  const spineIds: string[] = [];
  for (const ref of opf.matchAll(/<(?:\w+:)?itemref\b[^>]*>/gi)) {
    const idref = /\bidref\s*=\s*["']([^"']+)["']/i.exec(ref[0])?.[1];
    if (idref) spineIds.push(idref);
  }
  let docs: { id: string; path: string }[] = [];
  if (spineIds.length > 0) {
    for (const id of spineIds) {
      const item = manifest.get(id);
      if (item && isHtml(item) && item.path) docs.push({ id, path: item.path });
    }
  }
  if (docs.length === 0) {
    docs = [...manifest.entries()]
      .filter(([, item]) => isHtml(item) && item.path)
      .map(([id, item]) => ({ id, path: item.path as string }));
  }
  if (docs.length === 0) {
    docs = [...byName.keys()]
      .filter((name) => /\.(x?html?|htm)$/i.test(name))
      .sort()
      .map((path) => ({ id: path, path }));
  }
  if (docs.length === 0) {
    return { ok: false, note: "The EPUB has no readable chapters." };
  }

  const chapters: { title: string | null; blocks: unknown[] }[] = [];
  let chars = 0;
  for (const doc of docs.slice(0, MAX_CHAPTERS)) {
    const entry = byName.get(doc.path);
    if (!entry) continue;
    let html: string;
    try {
      html = await readText(entry);
    } catch {
      return { ok: false, note: "The EPUB contains a chapter that could not be read." };
    }
    const blocks = htmlToBlocks(html);
    if (blocks.length === 0) continue;
    const docTitle = firstMatch(html, /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
    const firstHeading = blocks.find(
      (block) => (block as { type?: string }).type === "heading",
    ) as { content?: { text?: string } } | undefined;
    const title = firstHeading?.content?.text ?? docTitle ?? null;
    chapters.push({ title, blocks });
    for (const block of blocks) {
      const content = (block as { content?: { text?: string } }).content;
      chars += content?.text?.length ?? 0;
    }
    if (chars >= MAX_DOCUMENT_CHARS) break;
  }
  const totalWords = chapters.reduce((sum, chapter) => sum + countWordsIn(chapter.blocks), 0);
  if (chapters.length === 0 || totalWords <= 0) {
    return { ok: false, note: "The EPUB has no readable text. A scanned or image-only file cannot be published." };
  }
  const document = {
    schema_version: 2,
    metadata: {
      title: fileMeta.title ?? meta.title,
      author: fileMeta.author ?? meta.author,
      language: fileMeta.language ?? meta.language,
      source: { kind: "path", path: "pagefold:publisher" },
      cover: null,
    },
    chapters,
  };
  return {
    ok: true,
    document,
    note: "EPUB structure checked and text extracted on the server.",
    sampleChapter: chapters.find((chapter) => chapter.title)?.title ?? null,
    metadata: fileMeta,
  };
}

/// Title and author from the PDF Info dictionary when a simple string is
/// present. A PDF may carry none; the uploader's values are used then.
function pdfInfoString(text: string, key: "Title" | "Author"): string {
  const at = new RegExp(`/${key}\\s*[<(]`).exec(text);
  if (!at || at.index === undefined) return "";
  const pattern = new RegExp(`^/${key}\\s*(?:\\(((?:\\\\[\\s\\S]|[^\\\\)])*)\\)|<([0-9A-Fa-f\\s]+)>)`);
  const match = pattern.exec(text.slice(at.index));
  if (!match) return "";
  const literal = match[1];
  if (literal !== undefined) {
    const value = literal
      .replace(/\\([nrtbf()\\])/g, (_, code: string) =>
        code === "n" ? "\n" : code === "r" ? "\r" : code === "t" ? "\t" : code === "b" ? "\b" : code === "f" ? "\f" : code,
      )
      .replace(/\\\r?\n/g, "");
    return value.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  }
  const hex = (match[2] ?? "").replace(/\s+/g, "");
  if (!hex) return "";
  const clean = hex.length % 2 === 0 ? hex : `${hex}0`;
  const raw = new Uint8Array(clean.length / 2);
  for (let index = 0; index < raw.length; index += 1) {
    raw[index] = Number.parseInt(clean.slice(index * 2, index * 2 + 2), 16);
  }
  const decoded = raw[0] === 0xfe && raw[1] === 0xff
    ? new TextDecoder("utf-16be").decode(raw.subarray(2))
    : textEncoder.decode(raw);
  return decoded.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
}

function pdfMetadata(text: string): FileMetadata {
  const title = pdfInfoString(text, "Title");
  const author = pdfInfoString(text, "Author");
  const out: FileMetadata = {};
  if (title) out.title = title;
  if (author) out.author = author;
  return out;
}

export function checkPdf(bytes: Uint8Array): PdfResult {
  const tail = latin1.decode(bytes.subarray(Math.max(0, bytes.length - 2048)));
  if (bytes.length < 8) return { ok: false, note: "The PDF file is too short or damaged." };
  const head = latin1.decode(bytes.subarray(0, Math.min(bytes.length, 1024)));
  if (!head.includes("%PDF-")) {
    return { ok: false, note: "The file is not a PDF." };
  }
  if (!tail.includes("%%EOF")) {
    return { ok: false, note: "The PDF is incomplete or damaged." };
  }
  const all = latin1.decode(bytes);
  if (/(^|[^A-Za-z])\/Encrypt\b/.test(all)) {
    return { ok: false, note: "Encrypted PDF files cannot be published." };
  }
  let pages = 0;
  for (const match of all.matchAll(/\/Type\s*\/Pages?\b/g)) {
    if (match[0].includes("Pages")) continue;
    pages += 1;
  }
  for (const match of all.matchAll(/\/Count\s+(\d+)/g)) {
    const count = Number(match[1]);
    if (Number.isFinite(count) && count > pages) pages = count;
  }
  if (pages > MAX_PDF_PAGES) {
    return { ok: false, note: `The PDF has more than ${String(MAX_PDF_PAGES)} pages.` };
  }
  return {
    ok: true,
    pages,
    note: "PDF structure checked on the server; text is confirmed at admin review.",
    metadata: pdfMetadata(all),
  };
}
