// Pagefold page fetching, as a Cloudflare Worker.
//
// The app asks this Worker for a page, and gets the same document model that
// the Rust reader makes: metadata and chapters of blocks. The Worker fetches
// one page, keeps the readable part, and returns it as JSON.
//
// The limits match the Rust side: 64 MB for the answer, 8 MB of text for one
// page, a timeout, and a refusal of local and private addresses. A page that
// is refused gets a short plain sentence, so the app can show it as it is.

import { handleApi } from "./api.ts";
import type { ApiEnv } from "./api.ts";
import { neonDb } from "./db.ts";
import { corsHeaders } from "./http.ts";

/// The body of one page may not be larger than this, before reading it.
const MAX_BODY_BYTES = 64 * 1024 * 1024;
/// The text of one document may not be larger than this.
const MAX_TEXT_BYTES = 8 * 1024 * 1024;
/// One request has this long to answer, body included.
const TIMEOUT_MS = 20_000;
/// Most redirects that one request may follow.
const MAX_REDIRECTS = 5;
/// The version of the document model. It is 2 in pagefold-core.
const SCHEMA_VERSION = 2;

/** The values the Worker reads from its environment. */
export interface Env extends ApiEnv {
  /// A shared secret. When it is set, every request must send it in the
  /// `x-pagefold-token` header. Leave it unset when the app has no token.
  PAGEFOLD_FETCH_TOKEN?: string;
}

/// One block of the document model.
type Block =
  | { type: "heading"; level: number; content: StyledText }
  | { type: "paragraph"; content: StyledText }
  | { type: "list"; ordered: boolean; items: StyledText[] }
  | { type: "quote"; content: StyledText }
  | { type: "image"; src: string; alt: string | null; media_type: string | null; note?: string }
  | { type: "divider" };

/// A run of text with its styles. This Worker keeps no styles, so the list is
/// empty, and the reader sets the text as plain words.
interface StyledText {
  text: string;
  spans: never[];
}

interface PageCover {
  src: string;
  alt: string | null;
  media_type: string | null;
}

/// The document that the app opens as a web book.
interface Document {
  schema_version: number;
  metadata: {
    title: string | null;
    author: string | null;
    language: string | null;
    source: { kind: "url"; url: string };
    cover: PageCover | null;
    fetched_at: number;
    read_via: string;
    site?: string;
    published?: string;
  };
  chapters: { title: string | null; blocks: Block[] }[];
  reader_found?: boolean;
  plain?: Block[];
}

/// A refusal with a status and a sentence that a reader can understand.
class Refusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // The shelf service, the account check and the health answer live in
    // api.ts. The rest of this file reads one web page.
    const shelf = await handleApi(request, env, () => neonDb(env.DATABASE_URL ?? ""));
    if (shelf) {
      return shelf;
    }
    const cors = corsHeaders(request, env.PAGEFOLD_ALLOWED_ORIGIN ?? "");
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== "GET") {
      return text(405, "Pagefold fetches pages with GET only.", cors);
    }
    if (!tokenIsRight(request, env)) {
      return text(403, "This fetch service did not accept the request token.", cors);
    }

    const target = request.url;
    const asked = new URL(target).searchParams.get("url");
    if (!asked || !asked.trim()) {
      return text(
        400,
        "Add a page address: /?url=https://example.com/article",
        cors,
      );
    }

    try {
      const start = parseAddress(asked);
      const page = await fetchPage(start);
      const document = buildDocument(page.html, page.url);
      return json(200, document, cors);
    } catch (error) {
      if (error instanceof Refusal) {
        return text(error.status, error.message, cors);
      }
      return text(
        502,
        "The page could not be fetched. Try again, or open the file from your computer.",
        cors,
      );
    }
  },
};

/// True when the request may use this Worker.
function tokenIsRight(request: Request, env: Env): boolean {
  const wanted = (env.PAGEFOLD_FETCH_TOKEN ?? "").trim();
  if (!wanted) {
    return true;
  }
  const given = (request.headers.get("x-pagefold-token") ?? "").trim();
  return given.length > 0 && equal(given, wanted);
}

/// Compare two strings without stopping at the first wrong character.
function equal(first: string, second: string): boolean {
  if (first.length !== second.length) {
    return false;
  }
  let same = 0;
  for (let index = 0; index < first.length; index += 1) {
    same |= first.charCodeAt(index) ^ second.charCodeAt(index);
  }
  return same === 0;
}

function text(status: number, message: string, cors: Record<string, string>): Response {
  return new Response(message, {
    status,
    headers: { ...cors, "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

function json(
  status: number,
  document: Document,
  cors: Record<string, string>,
): Response {
  return new Response(JSON.stringify(document), {
    status,
    headers: {
      ...cors,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

/// Read an address as http or https, with a scheme added when it is missing.
function parseAddress(value: string): URL {
  const trimmed = value.trim();
  const full = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(full);
  } catch {
    throw new Refusal(400, "That is not a web address. Use a full link, such as https://example.com/article.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Refusal(400, "Pagefold fetches only http and https addresses.");
  }
  if (!url.hostname) {
    throw new Refusal(400, "That address has no site name.");
  }
  return url;
}

/// Fetch one page, checking every redirect hop.
async function fetchPage(start: URL): Promise<{ html: string; url: URL }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    let current = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      checkPublic(current);
      const response = await fetch(current.href, {
        redirect: "manual",
        signal: controller.signal,
        // Cloudflare sets the user agent of a Worker request itself.
        headers: { accept: "text/html,application/xhtml+xml" },
      });
      if (isRedirect(response.status)) {
        const location = response.headers.get("location");
        if (!location) {
          throw new Refusal(502, "The site sent a redirect with no address.");
        }
        current = new URL(location, current);
        continue;
      }
      if (!response.ok) {
        throw new Refusal(502, `The site answered ${response.status}, so the page was not read.`);
      }
      const kind = (response.headers.get("content-type") ?? "").toLowerCase();
      if (kind && !kind.includes("text/html") && !kind.includes("application/xhtml+xml")) {
        throw new Refusal(400, "That address is not a web page. Pagefold opens web pages and books.");
      }
      const stated = Number(response.headers.get("content-length") ?? "0");
      if (stated > MAX_BODY_BYTES) {
        throw new Refusal(413, "That page is larger than 64 MB, so it was not read.");
      }
      const bytes = await readCapped(response);
      return { html: decode(bytes, kind), url: current };
    }
    throw new Refusal(502, "That page redirects too many times, so it was not read.");
  } catch (error) {
    if (error instanceof Refusal) {
      throw error;
    }
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Refusal(504, "The site took too long to answer, so the page was not read.");
    }
    throw new Refusal(
      502,
      "The site could not be reached. Check the address, or try again later.",
    );
  } finally {
    clearTimeout(timer);
  }
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/// Read the body, and stop as soon as it passes the cap.
async function readCapped(response: Response): Promise<Uint8Array> {
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_BODY_BYTES) {
      throw new Refusal(413, "That page is larger than 64 MB, so it was not read.");
    }
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }
    received += value.byteLength;
    if (received > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new Refusal(413, "That page is larger than 64 MB, so it was not read.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/// Decode the body with the charset the page names, or with UTF-8.
function decode(bytes: Uint8Array, contentType: string): string {
  const charset = /charset=\s*"?([a-zA-Z0-9_-]+)"?/i.exec(contentType)?.[1]?.toLowerCase();
  if (charset === "iso-8859-1" || charset === "latin1" || charset === "windows-1252") {
    return new TextDecoder("windows-1252").decode(bytes);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/// Refuse an address that is not on the public internet.
///
/// A Worker cannot look up the addresses of a site name before `fetch` runs
/// them, so this checks the name itself and every IP literal. Names that point
/// at the local machine or the local network are refused here.
function checkPublic(url: URL): void {
  const host = url.hostname.trim().replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  const localName =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    host === "metadata" ||
    host === "metadata.google.internal";
  if (localName) {
    throw new Refusal(
      403,
      "That is a name for the local machine or the local network, which Pagefold never opens.",
    );
  }
  if (isIpv4(host) && !publicIpv4(host)) {
    throw new Refusal(
      403,
      "That is a local, private or link local address, which Pagefold never opens.",
    );
  }
  if (host.includes(":") && !publicIpv6(host)) {
    throw new Refusal(
      403,
      "That is a local, private or link local address, which Pagefold never opens.",
    );
  }
}

function isIpv4(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

/// True when a dotted quad is on the public internet.
function publicIpv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part > 255)) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 240) {
    return false;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return false;
  }
  if (a === 169 && b === 254) {
    return false;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return false;
  }
  if (a === 192 && b === 168) {
    return false;
  }
  if (a === 192 && b === 0) {
    return false;
  }
  if (a === 198 && (b === 18 || b === 19)) {
    return false;
  }
  return true;
}

/// True when an IPv6 literal is on the public internet.
function publicIpv6(host: string): boolean {
  const address = host.split("%")[0] ?? host;
  if (address === "::" || address === "::1") {
    return false;
  }
  const first = address.split(":")[0] ?? "";
  // An address that embeds an IPv4 address, such as ::ffff:127.0.0.1.
  const embedded = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (embedded?.[1] && !publicIpv4(embedded[1])) {
    return false;
  }
  const head = Number.parseInt(first || "0", 16);
  if (Number.isNaN(head)) {
    return false;
  }
  if ((head & 0xfe00) === 0xfc00) {
    return false;
  }
  if ((head & 0xffc0) === 0xfe80) {
    return false;
  }
  return true;
}

// The reading of a page. There is no browser and no DOM in a Worker, so the
// page is read as a stream of tags and words, and the blocks are built from
// what a reader would see.

/// Tags whose content is never part of the article.
const SKIPPED = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "canvas",
  "iframe",
  "object",
  "embed",
  "form",
  "button",
  "input",
  "select",
  "option",
  "textarea",
  "nav",
  "aside",
  "footer",
  "menu",
  "dialog",
]);

/// Parts of a page name that mark furniture rather than the article.
const FURNITURE = /(?:^|[-_ ])(?:nav|menu|header|footer|sidebar|share|social|comment|comments|related|promo|advert|ad|ads|cookie|subscribe|newsletter|breadcrumb|pagination|masthead|banner)(?:$|[-_ ])/i;

interface Capture {
  kind: "heading" | "paragraph" | "quote" | "item";
  level: number;
  ordered: boolean;
  lines: string[];
}

/// Build the document from one page of HTML.
function buildDocument(html: string, url: URL): Document {
  const title = cleanText(firstMatch(html, /<title[^>]*>([\s\S]*?)<\/title>/i)) ?? null;
  const siteName = cleanText(
    metaContent(html, "og:site_name") ?? metaContent(html, "application-name"),
  );
  const site = siteName ?? url.hostname.replace(/^www\./, "");
  const namedAuthor = authorFrom(html);
  const author = namedAuthor ?? site;
  const published = cleanText(pageDate(html));
  const language = cleanText(
    /<html[^>]*\slang=["']?([a-zA-Z-]{2,12})/i.exec(html)?.[1] ?? null,
  );
  const headline = cleanText(metaContent(html, "og:title") ?? null) ?? title;

  const body = articleHtml(html);
  const blocks = readBlocks(body, url);
  const readerFound = hasMainText(blocks);
  const plain = readBlocks(bodyHtml(html), url, { keepFurniture: true });
  const cover = coverImageOf(html, url, blocks);

  return {
    schema_version: SCHEMA_VERSION,
    metadata: {
      title: headline ?? url.hostname,
      author,
      language,
      source: { kind: "url", url: url.href },
      cover,
      fetched_at: Math.floor(Date.now() / 1000),
      read_via: "fetch service",
      site,
      ...(published ? { published } : {}),
    },
    chapters: readerFound ? [{ title: headline, blocks }] : [],
    reader_found: readerFound,
    plain,
  };
}

/// A person's name from the page metadata. A link such as Facebook's
/// `article:author` address is not a person, so it is left out.
function authorFrom(html: string): string | null {
  for (const name of [
    "author",
    "article:author",
    "og:article:author",
    "cXenseParse:author",
    "citation_author",
    "parsely-author",
  ]) {
    const value = cleanText(metaContent(html, name));
    if (!value) {
      continue;
    }
    if (/^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/i.test(value)) {
      continue;
    }
    if (/^[^\s]+\.[a-z]{2,}(?:[/?#].*)?$/i.test(value)) {
      continue;
    }
    return value;
  }
  return null;
}

function mediaTypeOfUrl(address: string): string | null {
  const clean = address.split(/[?#]/)[0]?.toLowerCase() ?? "";
  const extension = clean.split(".").pop() ?? "";
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "png") return "image/png";
  if (extension === "gif") return "image/gif";
  if (extension === "webp") return "image/webp";
  if (extension === "svg") return "image/svg+xml";
  if (extension === "bmp") return "image/bmp";
  return null;
}

function resolveImage(raw: string, base: URL): URL | null {
  const source = decodeEntities(raw).trim();
  if (!source || source.startsWith("data:")) {
    return null;
  }
  try {
    const resolved = new URL(source, base);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    return resolved;
  } catch {
    return null;
  }
}

/// A real image from the page: its shared picture first, then the first
/// picture of the article. A page without one gets no cover, and the app
/// draws a designed cover from the title and site.
function coverImageOf(html: string, base: URL, blocks: Block[]): PageCover | null {
  for (const name of [
    "og:image",
    "og:image:secure_url",
    "og:image:url",
    "twitter:image",
    "twitter:image:src",
  ]) {
    const raw = metaContent(html, name);
    if (!raw) {
      continue;
    }
    const resolved = resolveImage(raw, base);
    if (!resolved) {
      continue;
    }
    return {
      src: resolved.href,
      alt: cleanText(metaContent(html, "og:image:alt")),
      media_type: mediaTypeOfUrl(resolved.href),
    };
  }
  for (const block of blocks) {
    if (block.type === "image" && block.src) {
      return { src: block.src, alt: block.alt, media_type: block.media_type };
    }
  }
  return null;
}

/// The published date the page names, in the usual metadata places.
function pageDate(html: string): string | null {
  for (const name of [
    "article:published_time",
    "og:article:published_time",
    "datePublished",
    "pubdate",
    "publish-date",
    "date",
    "DC.date",
    "dcterms.created",
    "govuk:first-published-at",
  ]) {
    const found = cleanText(metaContent(html, name));
    if (found) {
      return found;
    }
  }
  const time = /<time\b[^>]*\bdatetime\s*=\s*["']([^"']+)["']/i.exec(html)?.[1];
  return cleanText(time ?? null);
}

/// True when the extracted blocks hold an article or main page text.
function hasMainText(blocks: Block[]): boolean {
  const words = blocks.map(blockText).join(" ").trim();
  if (words.length >= 200) {
    return true;
  }
  return blocks.some(
    (block) =>
      (block.type === "paragraph" || block.type === "quote") &&
      block.content.text.length >= 50,
  );
}

/// The part of the page that holds the article: article, then main, then body.
function articleHtml(html: string): string {
  const cleaned = cleanHtml(html);
  for (const tag of ["article", "main"]) {
    const open = new RegExp(`<${tag}\\b`, "i").exec(cleaned);
    if (!open) {
      continue;
    }
    const start = open.index;
    const end = cleaned.toLowerCase().lastIndexOf(`</${tag}>`);
    if (end > start) {
      return cleaned.slice(start, end + tag.length + 3);
    }
  }
  return bodyHtml(cleaned);
}

/// The body of the page, with comments and scripts taken out.
function bodyHtml(html: string): string {
  const cleaned = cleanHtml(html);
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(cleaned);
  return body?.[1] ?? cleaned;
}

function cleanHtml(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
}

/// Walk the tags and words, and build the blocks that the reader shows.
function readBlocks(
  html: string,
  base: URL,
  options: { keepFurniture?: boolean } = {},
): Block[] {
  const blocks: Block[] = [];
  const tagPattern = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>/g;
  const lists: ("ul" | "ol")[] = [];
  const ignoredStack: string[] = [];
  // The block that is being read, in a holder so the closures see one value.
  const state: { current: Capture | null } = { current: null };
  let loose = "";
  let skipped = 0;
  let ignored = 0;
  let textBytes = 0;
  let last = 0;

  const flushLoose = () => {
    const words = cleanText(loose);
    loose = "";
    if (!words) {
      return;
    }
    textBytes += words.length;
    if (textBytes > MAX_TEXT_BYTES) {
      return;
    }
    blocks.push({ type: "paragraph", content: { text: words, spans: [] } });
  };

  const finish = () => {
    const capture = state.current;
    if (!capture) {
      return;
    }
    const words = cleanText(capture.lines.join(" "));
    state.current = null;
    if (!words) {
      return;
    }
    textBytes += words.length;
    if (textBytes > MAX_TEXT_BYTES) {
      return;
    }
    const content: StyledText = { text: words, spans: [] };
    if (capture.kind === "heading") {
      blocks.push({ type: "heading", level: capture.level, content });
    } else if (capture.kind === "quote") {
      blocks.push({ type: "quote", content });
    } else if (capture.kind === "item") {
      const previous = blocks[blocks.length - 1];
      if (previous?.type === "list" && previous.ordered === capture.ordered) {
        previous.items.push(content);
      } else {
        blocks.push({ type: "list", ordered: capture.ordered, items: [content] });
      }
    } else {
      blocks.push({ type: "paragraph", content });
    }
  };

  const openBlock = (kind: Capture["kind"], level = 0, ordered = false) => {
    if (state.current) {
      finish();
    } else {
      flushLoose();
    }
    state.current = { kind, level, ordered, lines: [] };
  };

  for (let match = tagPattern.exec(html); match; match = tagPattern.exec(html)) {
    const [whole, rawName, rest] = match;
    const gap = html.slice(last, match.index);
    last = tagPattern.lastIndex;
    if (gap && skipped === 0 && ignored === 0) {
      const words = decodeEntities(gap);
      if (state.current) {
        state.current.lines.push(words);
      } else {
        loose += words;
      }
    }
    if (!rawName) {
      continue;
    }
    const name = rawName.toLowerCase();
    const closing = whole.startsWith("</");
    const attributes = rest ?? "";
    const selfClosing = /\/>$/.test(whole) || isVoid(name);

    // A block of furniture, such as a menu or a share bar, is read as no text
    // at all, so its words never reach the page.
    if (closing && ignoredStack[ignoredStack.length - 1] === name) {
      ignoredStack.pop();
      ignored -= 1;
      continue;
    }
    if (
      !closing &&
      !SKIPPED.has(name) &&
      !selfClosing &&
      !options.keepFurniture &&
      FURNITURE.test(`${attribute(attributes, "class")} ${attribute(attributes, "id")}`)
    ) {
      ignoredStack.push(name);
      ignored += 1;
      continue;
    }

    if (name === "br") {
      if (!closing && skipped === 0 && ignored === 0) {
        if (state.current) {
          state.current.lines.push(" ");
        } else {
          loose += " ";
        }
      }
      continue;
    }

    if (name === "ul" || name === "ol") {
      if (closing) {
        lists.pop();
      } else {
        lists.push(name);
      }
      finish();
      flushLoose();
      continue;
    }

    if (BLOCK_TAGS.has(name)) {
      finish();
      flushLoose();
      continue;
    }

    if (name === "p") {
      if (closing) {
        if (state.current?.kind === "paragraph") {
          finish();
        }
      } else if (skipped === 0 && ignored === 0) {
        openBlock("paragraph");
      }
      continue;
    }

    if (HEADINGS.has(name)) {
      if (closing) {
        if (state.current?.kind === "heading") {
          finish();
        }
      } else if (skipped === 0 && ignored === 0) {
        openBlock("heading", Number(name.slice(1)));
      }
      continue;
    }

    if (name === "blockquote") {
      if (closing) {
        if (state.current?.kind === "quote") {
          finish();
        }
      } else if (skipped === 0 && ignored === 0) {
        openBlock("quote");
      }
      continue;
    }

    if (name === "li") {
      if (closing) {
        if (state.current?.kind === "item") {
          finish();
        }
      } else if (skipped === 0 && ignored === 0) {
        openBlock("item", 0, (lists[lists.length - 1] ?? "ul") === "ol");
      }
      continue;
    }

    if (name === "hr") {
      if (skipped === 0 && ignored === 0) {
        finish();
        flushLoose();
        blocks.push({ type: "divider" });
      }
      continue;
    }

    if (name === "img") {
      if (!closing && skipped === 0 && ignored === 0) {
        const image = imageBlock(attributes, base);
        if (image) {
          finish();
          flushLoose();
          blocks.push(image);
        }
      }
      continue;
    }

    if (SKIPPED.has(name)) {
      if (closing) {
        if (skipped > 0) {
          skipped -= 1;
        }
      } else if (!selfClosing) {
        skipped += 1;
      }
    }
  }

  finish();
  flushLoose();
  return trimBlocks(blocks);
}

/// Tags that hold other blocks. A boundary of one ends the paragraph beside it.
const BLOCK_TAGS = new Set([
  "div",
  "section",
  "article",
  "main",
  "header",
  "figure",
  "figcaption",
  "pre",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
  "dl",
  "dt",
  "dd",
  "details",
  "summary",
]);

/// The tags of a heading, with the level in the name.
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);

/// Tags that never have a closing tag.
function isVoid(name: string): boolean {
  return (
    name === "br" ||
    name === "img" ||
    name === "hr" ||
    name === "meta" ||
    name === "link" ||
    name === "input" ||
    name === "source" ||
    name === "area" ||
    name === "base" ||
    name === "col" ||
    name === "wbr"
  );
}

function attribute(attributes: string, name: string): string {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const found = pattern.exec(attributes);
  return found?.[1] ?? found?.[2] ?? found?.[3] ?? "";
}

/// Keep one blank line between two blocks, and drop a divider at the end.
function trimBlocks(blocks: Block[]): Block[] {
  while (blocks.length > 0 && blocks[blocks.length - 1]?.type === "divider") {
    blocks.pop();
  }
  return blocks;
}

function blockText(block: Block): string {
  if (block.type === "heading" || block.type === "paragraph" || block.type === "quote") {
    return block.content.text;
  }
  if (block.type === "list") {
    return block.items.map((item) => item.text).join(" ");
  }
  if (block.type === "image") {
    return block.alt ?? "";
  }
  return "";
}

/// One image that belongs to the text. Small icons, logos and tracking pixels
/// are left out.
function imageBlock(attributes: string, base: URL): Block | null {
  const raw = attribute(attributes, "src") || attribute(attributes, "data-src");
  if (!raw) {
    return null;
  }
  const source = decodeEntities(raw).trim();
  if (!source || source.startsWith("data:")) {
    return null;
  }
  let resolved: URL;
  try {
    resolved = new URL(source, base);
  } catch {
    return null;
  }
  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
    return null;
  }
  const width = Number.parseInt(attribute(attributes, "width"), 10);
  const height = Number.parseInt(attribute(attributes, "height"), 10);
  if ((Number.isFinite(width) && width > 0 && width <= 40) ||
      (Number.isFinite(height) && height > 0 && height <= 40) ||
      width === 1 || height === 1) {
    return null;
  }
  const href = resolved.href;
  if (/(?:placeholder|spacer|pixel|tracking|1x1|grey-placeholder|logo-wordmark|favicon|sprite|avatar|emoji)/i.test(href) ||
      /\/(?:icons?|logos?|avatars?|sprites?)\//i.test(resolved.pathname)) {
    return null;
  }
  const extension = resolved.pathname.split(".").pop()?.toLowerCase() ?? "";
  const media = extension === "jpg" || extension === "jpeg" ? "image/jpeg"
    : extension === "png" ? "image/png"
    : extension === "gif" ? "image/gif"
    : extension === "webp" ? "image/webp"
    : extension === "svg" ? "image/svg+xml"
    : extension === "bmp" ? "image/bmp"
    : null;
  return {
    type: "image",
    src: href,
    alt: cleanText(attribute(attributes, "alt")),
    media_type: media,
  };
}

/// The text of one piece of HTML, with its entities decoded.
function cleanText(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  const text = decodeEntities(value)
    .replace(/[\s\u00a0]+/g, " ")
    .trim();
  return text.length > 0 ? text : null;
}

export { buildDocument };

function firstMatch(html: string, pattern: RegExp): string | null {
  return pattern.exec(html)?.[1] ?? null;
}

/// The content of one meta tag, by its name or property.
function metaContent(html: string, name: string): string | null {
  const pattern = new RegExp(
    `<meta[^>]+(?:name|property)=["']${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*>`,
    "i",
  );
  const tag = pattern.exec(html)?.[0];
  if (!tag) {
    return null;
  }
  return attribute(tag, "content") || null;
}

/// Decode the entities that a page uses in its text.
function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    const named: Record<string, string> = {
      amp: "&",
      lt: "<",
      gt: ">",
      quot: '"',
      apos: "'",
      nbsp: " ",
      ndash: "\u2013",
      mdash: "\u2014",
      hellip: "\u2026",
      rsquo: "\u2019",
      lsquo: "\u2018",
      rdquo: "\u201d",
      ldquo: "\u201c",
      copy: "\u00a9",
      reg: "\u00ae",
      trade: "\u2122",
    };
    return named[body.toLowerCase()] ?? whole;
  });
}
