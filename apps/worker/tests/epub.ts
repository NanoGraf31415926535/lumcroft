// Small valid EPUB builder for upload validation tests (stored ZIP entries).

export interface TestChapter {
  title: string;
  paragraphs: string[];
}

export interface TestEpubOptions {
  entries?: { name: string; data: Uint8Array }[];
  spineChapters?: TestChapter[];
  encryptionXml?: string;
  title?: string;
  author?: string;
  language?: string;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function makeZip(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);
    const local = new Uint8Array(30 + name.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);
    local.set(data, 30 + name.length);
    locals.push(local);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);
  const out = new Uint8Array(offset + centralSize + eocd.length);
  let at = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function makeEpub(chapters: TestChapter[], options: TestEpubOptions = {}): Uint8Array {
  const encoder = new TextEncoder();
  const list = options.spineChapters ?? chapters;
  const entries: { name: string; data: Uint8Array }[] = [];
  entries.push({
    name: "mimetype",
    data: encoder.encode("application/epub+zip"),
  });
  entries.push({
    name: "META-INF/container.xml",
    data: encoder.encode(
      `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    ),
  });
  if (options.encryptionXml) {
    entries.push({ name: "META-INF/encryption.xml", data: encoder.encode(options.encryptionXml) });
  }
  const items: string[] = [];
  const refs: string[] = [];
  list.forEach((chapter, index) => {
    const id = `ch${String(index + 1)}`;
    const file = `chapter${String(index + 1)}.xhtml`;
    items.push(`<item id="${id}" href="${file}" media-type="application/xhtml+xml"/>`);
    refs.push(`<itemref idref="${id}"/>`);
    const body = chapter.paragraphs.map((text) => `<p>${escapeXml(text)}</p>`).join("");
    entries.push({
      name: `OEBPS/${file}`,
      data: encoder.encode(
        `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${escapeXml(chapter.title)}</title></head><body><h1>${escapeXml(chapter.title)}</h1>${body}</body></html>`,
      ),
    });
  });
  const meta: string[] = [];
  if (options.title) meta.push(`<dc:title>${escapeXml(options.title)}</dc:title>`);
  if (options.author) meta.push(`<dc:creator>${escapeXml(options.author)}</dc:creator>`);
  if (options.language) meta.push(`<dc:language>${escapeXml(options.language)}</dc:language>`);
  entries.push({
    name: "OEBPS/content.opf",
    data: encoder.encode(
      `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${meta.join("")}</metadata><manifest>${items.join("")}</manifest><spine>${refs.join("")}</spine></package>`,
    ),
  });
  for (const extra of options.entries ?? []) entries.push(extra);
  return makeZip(entries);
}

export function epubBase64(chapters: TestChapter[], options: TestEpubOptions = {}): string {
  return Buffer.from(makeEpub(chapters, options)).toString("base64");
}
