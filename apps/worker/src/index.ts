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
import { allowDaily, allowVisitor } from "./translate.ts";

/// The body of one page may not be larger than this, before reading it.
const MAX_BODY_BYTES = 64 * 1024 * 1024;
/// The text of one document may not be larger than this.
const MAX_TEXT_BYTES = 8 * 1024 * 1024;
/// One request has this long to answer, body included.
const TIMEOUT_MS = 20_000;
/// Most redirects that one request may follow.
const MAX_REDIRECTS = 5;
/// Most results one search answer shows.
const MAX_SEARCH_RESULTS = 10;
/// The version of the document model. It is 2 in pagefold-core.
const SCHEMA_VERSION = 2;

/** The values the Worker reads from its environment. */
export interface Env extends ApiEnv {
  /// A shared secret. When it is set, every request must send it in the
  /// `x-pagefold-token` header. Leave it unset when the app has no token.
  PAGEFOLD_FETCH_TOKEN?: string;
  /// Most page fetches one visitor may make in a minute. Default 30.
  PAGE_RATE_PER_MINUTE?: string;
  /// Most page fetches one visitor may make in an hour. Default 300.
  PAGE_RATE_PER_HOUR?: string;
  /// Most page fetches every visitor together may make in a day. Default 3000.
  PAGE_DAILY_CAP?: string;
}

function positive(value: string | undefined, fallback: number): number {
  const found = Number((value ?? "").trim());
  return Number.isFinite(found) && found > 0 ? Math.floor(found) : fallback;
}

/// One block of the document model.
type Block =
  | { type: "heading"; level: number; content: StyledText }
  | { type: "paragraph"; content: StyledText }
  | { type: "list"; ordered: boolean; items: StyledText[] }
  | { type: "quote"; content: StyledText }
  | { type: "image"; src: string; alt: string | null; media_type: string | null; note?: string }
  | { type: "divider" };

interface TextSpan {
  start: number;
  end: number;
  style: { kind: "link"; href: string };
}

/// A run of text with its styles. Most blocks are plain words; search results
/// keep a link on their titles so a reader can tap them.
interface StyledText {
  text: string;
  spans: TextSpan[];
}

/// One result of a web search, ready to draw as a linked title and snippet.
interface SearchResult {
  title: string;
  url: string;
  snippet: string | null;
}

/// A browser-like user agent and headers. Many sites refuse the default
/// Worker agent with 403, 419 or 429; they answer a normal browser request.
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const PAGE_HEADERS: Record<string, string> = {
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  "user-agent": BROWSER_USER_AGENT,
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "upgrade-insecure-requests": "1",
};
const SEARCH_HEADERS: Record<string, string> = {
  ...PAGE_HEADERS,
  accept: "application/rss+xml,application/xml,text/xml;q=0.9,text/html;q=0.8,*/*;q=0.5",
};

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

interface RequestContext {
  waitUntil(promise: Promise<unknown>): void;
}

export default {
  async fetch(request: Request, env: Env, ctx?: RequestContext): Promise<Response> {
    // The shelf service, the account check and the health answer live in
    // api.ts. The rest of this file reads one web page.
    const openDb = () => neonDb(env.DATABASE_URL ?? "");
    const shelf = await handleApi(request, env, openDb, ctx ? (promise) => ctx.waitUntil(promise) : undefined);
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

    const allowed = await allowVisitor(
      request,
      env,
      "page",
      positive(env.PAGE_RATE_PER_MINUTE, 30),
      positive(env.PAGE_RATE_PER_HOUR, 300),
      openDb,
    );
    if (!allowed) {
      return text(429, "Too many page fetches. Try again in a few minutes.", cors);
    }
    if (!(await allowDaily("page", positive(env.PAGE_DAILY_CAP, 3000), openDb))) {
      return text(429, "Page fetching has reached its limit for today. Try again tomorrow.", cors);
    }

    try {
      const start = parseAddress(asked);
      const query = searchQueryOf(start);
      if (query !== null) {
        const document = await fetchSearchDocument(query, start);
        return json(200, document, cors);
      }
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
        headers: PAGE_HEADERS,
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
        if ([401, 402, 403, 418, 419, 451].includes(response.status)) {
          throw new Refusal(
            502,
            "This site does not allow Pagefold to read its pages. Try again later.",
          );
        }
        if (response.status === 429 || response.status === 503) {
          throw new Refusal(
            502,
            "This site is busy or limiting page reads right now. Try again in a moment.",
          );
        }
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
      const html = decode(bytes, kind);
      if (looksLikeChallenge(html)) {
        throw new Refusal(
          502,
          "This site blocked the page reader, so the page was not opened. Try again later.",
        );
      }
      if (looksLikeAppShell(html)) {
        throw new Refusal(
          502,
          "This page needs JavaScript or a sign in to show its text, so it was not opened here. Try again later.",
        );
      }
      return { html, url: current };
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

/// True when a site answered with a bot check instead of its page.
function looksLikeChallenge(html: string): boolean {
  const head = html.slice(0, 30_000).toLowerCase();
  return (
    head.includes("cf-chl") ||
    head.includes("enable javascript and cookies to continue") ||
    head.includes("our systems have detected unusual traffic") ||
    head.includes("verify you are human") ||
    head.includes("prove your humanity") ||
    head.includes("blocked by network security") ||
    head.includes("checking your browser") ||
    head.includes("security verification") ||
    head.includes("anomaly-modal") ||
    /<title>\s*(?:just a moment|attention required|access denied|are you a robot|captcha|prove your humanity|human verification|security check)\b/.test(head)
  );
}

/// True when a page is only an app or sign-in shell with no text until
/// JavaScript runs. Such a page is not a short article, and reading its
/// buttons aloud would be worse than a clear fallback.
function looksLikeAppShell(html: string): boolean {
  const cleaned = cleanHtml(html);
  const noscript = [...html.matchAll(/<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi)]
    .map((match) => match[1] ?? "")
    .join(" ");
  const text = cleanText(
    `${cleaned.replace(/<[^>]+>/g, " ")} ${noscript.replace(/<[^>]+>/g, " ")}`,
  )?.toLowerCase() ?? "";
  if (text.length < 1500) {
    if (/(?:enable|requires|need|turn on)[^.]{0,40}javascript|javascript is (?:not available|required|disabled)/i.test(text)) {
      return true;
    }
  }
  return (
    text.includes("happening now.") &&
    (text.includes("continue with phone") ||
      text.includes("sign in to x") ||
      text.includes("log in to x"))
  );
}

/// The search words of a search engine address, or null when the address is
/// an ordinary page. DuckDuckGo builds its results with JavaScript, so every
/// DuckDuckGo search is answered from a server rendered result list instead.
function searchQueryOf(url: URL): string | null {
  const host = url.hostname.trim().toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  const q = (url.searchParams.get("q") ?? "").trim();
  if (
    host === "duckduckgo.com" ||
    host === "html.duckduckgo.com" ||
    host === "lite.duckduckgo.com" ||
    host === "duck.com"
  ) {
    return q || null;
  }
  if (host === "bing.com" && /^\/search\/?$/.test(url.pathname)) {
    return q || null;
  }
  if ((host === "google.com" || host.endsWith(".google.com")) && url.pathname === "/search") {
    return q || null;
  }
  if (host === "search.yahoo.com" && url.pathname.startsWith("/search")) {
    return (url.searchParams.get("p") ?? "").trim() || null;
  }
  if (host === "search.brave.com" && url.pathname === "/search") {
    return q || null;
  }
  if ((host === "startpage.com" || host.endsWith(".startpage.com")) && url.pathname.startsWith("/sp/search")) {
    return (url.searchParams.get("query") ?? "").trim() || null;
  }
  if (host === "mojeek.com" && url.pathname === "/search") {
    return q || null;
  }
  if ((host === "ecosia.org" || host.endsWith(".ecosia.org")) && url.pathname === "/search") {
    return q || null;
  }
  return null;
}

/// Words that carry no meaning of their own in a search query. A result does
/// not have to hold them, and the words that are left make the query stricter.
const SEARCH_STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "of", "to", "in", "on", "at", "for", "with",
  "from", "by", "about", "as", "is", "are", "was", "were", "be", "been", "being",
  "do", "does", "did", "how", "what", "when", "where", "who", "why", "which", "this",
  "that", "these", "those", "it", "its", "i", "you", "your", "my", "me", "we", "our",
  "can", "could", "should", "would", "will", "just", "best", "good", "top", "latest",
  "new", "more", "most",
]);

/// The meaningful words of a query, in the order the reader typed them.
function searchKeyTerms(query: string): string[] {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const word of words) {
    if (word.length < 2 || SEARCH_STOP_WORDS.has(word) || seen.has(word)) {
      continue;
    }
    seen.add(word);
    terms.push(word);
  }
  return terms;
}

/// The forms of one query word that count as a match. A search engine may
/// add a plural or an ending, and the reader may leave out an apostrophe.
function termForms(term: string): Set<string> {
  const forms = new Set<string>([term]);
  for (const ending of ["s", "es", "ed", "d", "ing", "er", "ers"]) {
    forms.add(`${term}${ending}`);
  }
  if (term.endsWith("s") && term.length > 3) {
    forms.add(term.slice(0, -1));
  }
  if (term.endsWith("y") && term.length > 2) {
    forms.add(`${term.slice(0, -1)}ies`);
  }
  return forms;
}

function resultWords(result: SearchResult): string[] {
  const text = `${result.title} ${result.snippet ?? ""} ${result.url}`.toLowerCase();
  return text.match(/[\p{L}\p{N}]+/gu) ?? [];
}

/// Words that show a result is about cooking. A query such as "how to cook a
/// cookie" also matches browser cookie notices, because both hold "cook" and
/// "cookie"; the cooking word keeps those notices out.
const COOKING_HINTS = new Set([
  "recipe", "recipes", "bake", "bakes", "baked", "baking", "cooks", "cooked", "cooking",
  "cookbook", "cookbooks", "ingredient", "ingredients", "dough", "oven", "dessert",
  "desserts", "sugar", "butter", "flour", "biscuit", "biscuits", "chocolate", "vanilla",
]);

/// True when a result is a tag listing rather than a page about one subject.
function looksLikeTagPage(url: string, title: string): boolean {
  const lowerUrl = url.toLowerCase();
  const lowerTitle = title.toLowerCase();
  return (
    /\/tags?\//.test(lowerUrl) ||
    /[?&]tag=/.test(lowerUrl) ||
    lowerTitle.startsWith("articles tagged") ||
    lowerTitle.startsWith("tag:")
  );
}

/// Keep only results that hold every meaningful word of the query. A search
/// engine that is rate limited or confused can answer with an unrelated page
/// list; those results fail this check and never reach the reader. Each kept
/// result has a readable title, a short snippet and a working link.
function relevantResults(results: SearchResult[], terms: string[]): SearchResult[] {
  const wanted = terms.map(termForms);
  const cookingQuery =
    terms.includes("cook") &&
    terms.some((term) => term === "cookie" || term === "cookies" || term === "biscuit" || term === "biscuits");
  const seen = new Set<string>();
  const kept: SearchResult[] = [];
  for (const result of results) {
    const url = result.url.trim();
    if (!/^https?:\/\//i.test(url)) {
      continue;
    }
    const title = cleanText(result.title);
    const snippet = cleanText(result.snippet);
    if (!title || !snippet || looksLikeTagPage(url, title)) {
      continue;
    }
    const words = resultWords(result);
    if (wanted.length > 0) {
      if (!wanted.every((forms) => words.some((word) => forms.has(word)))) {
        continue;
      }
    }
    if (cookingQuery && !words.some((word) => COOKING_HINTS.has(word))) {
      continue;
    }
    const key = url.replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    kept.push({ title, url, snippet });
  }
  return kept;
}

/// The same query with the last meaningful word quoted and moved to the front.
/// Bing sometimes drops a less common word, such as "cookie", from a long
/// query; quoting that word brings back the results about it.
function quotedQuery(query: string, terms: string[]): string | null {
  const last = terms[terms.length - 1];
  if (!last) {
    return null;
  }
  const words = query.trim().split(/\s+/);
  let removed = false;
  const rest: string[] = [];
  for (let index = words.length - 1; index >= 0; index -= 1) {
    const word = words[index] ?? "";
    const parts: string[] = word.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const found = parts.includes(last);
    if (!removed && found) {
      removed = true;
      continue;
    }
    rest.unshift(word);
  }
  if (!removed) {
    return null;
  }
  return `"${last}" ${rest.join(" ")}`.trim();
}

/// Run one extra search source. Its failure leaves the other sources in place.
async function searchSource<T>(run: () => Promise<T>, fallback: T, signal: AbortSignal): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    return fallback;
  }
}

/// The Bing RSS answer, with the HTML answer as the fallback.
async function fetchBingResults(query: string, signal: AbortSignal): Promise<SearchResult[]> {
  const rssUrl = `https://www.bing.com/search?format=rss&count=20&q=${encodeURIComponent(query)}`;
  const rss = await fetch(rssUrl, { signal, redirect: "follow", headers: SEARCH_HEADERS });
  if (rss.ok) {
    const kind = (rss.headers.get("content-type") ?? "").toLowerCase();
    const results = parseRssResults(decode(await readCapped(rss), kind));
    if (results.length > 0) {
      return results;
    }
  }
  const htmlUrl = `https://www.bing.com/search?q=${encodeURIComponent(query)}&count=20`;
  const page = await fetch(htmlUrl, { signal, redirect: "follow", headers: PAGE_HEADERS });
  if (!page.ok) {
    return [];
  }
  const kind = (page.headers.get("content-type") ?? "").toLowerCase();
  return parseBingHtml(decode(await readCapped(page), kind));
}

/// Read the answer of the Mwmbl open search index.
function parseMwmblResults(text: string): SearchResult[] {
  const payload = JSON.parse(text) as unknown;
  if (!Array.isArray(payload)) {
    return [];
  }
  const results: SearchResult[] = [];
  for (const item of payload) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const row = item as Record<string, unknown>;
    const title = Array.isArray(row.title)
      ? row.title.map((part) => (part && typeof part === "object" && typeof (part as { value?: unknown }).value === "string" ? (part as { value: string }).value : "")).join("")
      : "";
    const snippet = Array.isArray(row.extract)
      ? row.extract.map((part) => (part && typeof part === "object" && typeof (part as { value?: unknown }).value === "string" ? (part as { value: string }).value : "")).join("")
      : "";
    const url = typeof row.url === "string" ? row.url : "";
    if (url) {
      results.push({ title, url, snippet: snippet || null });
    }
  }
  return results;
}

async function fetchMwmblResults(query: string, signal: AbortSignal): Promise<SearchResult[]> {
  const url = `https://api.mwmbl.org/api/v1/search/?s=${encodeURIComponent(query)}`;
  const response = await fetch(url, {
    signal,
    headers: { accept: "application/json", "user-agent": BROWSER_USER_AGENT },
  });
  if (!response.ok) {
    return [];
  }
  const kind = (response.headers.get("content-type") ?? "").toLowerCase();
  return parseMwmblResults(decode(await readCapped(response), kind));
}

/// Read the answer of Wikipedia's search API.
function parseWikipediaResults(text: string): SearchResult[] {
  const payload = JSON.parse(text) as {
    query?: { search?: Array<{ title?: unknown; snippet?: unknown }> };
  };
  const rows = payload.query?.search;
  if (!Array.isArray(rows)) {
    return [];
  }
  const results: SearchResult[] = [];
  for (const row of rows) {
    const title = typeof row.title === "string" ? row.title : "";
    const snippet = typeof row.snippet === "string" ? htmlToPlain(row.snippet) : null;
    if (!title) {
      continue;
    }
    results.push({
      title,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`,
      snippet,
    });
  }
  return results;
}

async function fetchWikipediaResults(query: string, signal: AbortSignal): Promise<SearchResult[]> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=10&origin=*`;
  const response = await fetch(url, {
    signal,
    headers: { accept: "application/json", "user-agent": BROWSER_USER_AGENT },
  });
  if (!response.ok) {
    return [];
  }
  const kind = (response.headers.get("content-type") ?? "").toLowerCase();
  return parseWikipediaResults(decode(await readCapped(response), kind));
}

/// Read a server rendered search result list. Bing is the first source. A
/// second source and Wikipedia cover the times when Bing is rate limited or
/// drops a word from the query. Every result must hold the query words.
async function fetchSearchDocument(query: string, source: URL): Promise<Document> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const signal = controller.signal;
  try {
    const terms = searchKeyTerms(query);
    const pool: SearchResult[] = [];
    const seen = new Set<string>();
    const add = (items: SearchResult[]) => {
      for (const item of items) {
        const key = item.url.replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        pool.push(item);
      }
    };

    const bing = relevantResults(
      await searchSource(() => fetchBingResults(query, signal), [] as SearchResult[], signal),
      terms,
    );
    if (terms.length === 0 ? bing.length > 0 : bing.length >= 4) {
      return searchDocument(query, source, bing.slice(0, MAX_SEARCH_RESULTS));
    }
    add(bing);

    const quoted = terms.length >= 2 ? quotedQuery(query, terms) : null;
    if (quoted && quoted.toLowerCase() !== query.trim().toLowerCase()) {
      const more = relevantResults(
        await searchSource(() => fetchBingResults(quoted, signal), [] as SearchResult[], signal),
        terms,
      );
      add(more);
    }

    let mwmbl = relevantResults(
      await searchSource(() => fetchMwmblResults(query, signal), [] as SearchResult[], signal),
      terms,
    );
    const words = terms.join(" ");
    if (mwmbl.length < 3 && words && words.toLowerCase() !== query.trim().toLowerCase()) {
      const more = relevantResults(
        await searchSource(() => fetchMwmblResults(words, signal), [] as SearchResult[], signal),
        terms,
      );
      if (more.length > mwmbl.length) {
        mwmbl = more;
      }
    }
    if (mwmbl.length >= 3 || (pool.length === 0 && mwmbl.length > 0)) {
      add(mwmbl);
    }

    if (pool.length < 8) {
      let wiki = relevantResults(
        await searchSource(() => fetchWikipediaResults(query, signal), [] as SearchResult[], signal),
        terms,
      );
      if (wiki.length < 2 && words && words.toLowerCase() !== query.trim().toLowerCase()) {
        const more = relevantResults(
          await searchSource(() => fetchWikipediaResults(words, signal), [] as SearchResult[], signal),
          terms,
        );
        if (more.length > wiki.length) {
          wiki = more;
        }
      }
      if (wiki.length >= 2 || (pool.length === 0 && wiki.length > 0)) {
        add(wiki);
      }
    }

    if (pool.length === 0) {
      throw new Refusal(
        502,
        "The search did not return any results. Check the connection and try again.",
      );
    }
    return searchDocument(query, source, pool.slice(0, MAX_SEARCH_RESULTS));
  } catch (error) {
    if (error instanceof Refusal) {
      throw error;
    }
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Refusal(504, "The search took too long to answer. Try again in a moment.");
    }
    throw new Refusal(502, "The search could not be reached. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
}

/// Keep a snippet short enough for one calm result card.
function shortSnippet(value: string | null): string | null {
  if (!value) {
    return null;
  }
  if (value.length <= 240) {
    return value;
  }
  const cut = value.slice(0, 237);
  const space = cut.lastIndexOf(" ");
  return `${(space > 160 ? cut.slice(0, space) : cut).trim()}...`;
}

/// Build the reader document for one search result page.
function searchDocument(query: string, source: URL, results: SearchResult[]): Document {
  const encoder = new TextEncoder();
  const blocks: Block[] = [];
  for (const result of results) {
    const title = cleanText(result.title);
    if (!title || !/^https?:\/\//i.test(result.url)) {
      continue;
    }
    blocks.push({
      type: "heading",
      level: 2,
      content: {
        text: title,
        spans: [
          {
            start: 0,
            end: encoder.encode(title).length,
            style: { kind: "link", href: result.url },
          },
        ],
      },
    });
    const snippet = shortSnippet(cleanText(result.snippet));
    if (snippet) {
      blocks.push({ type: "paragraph", content: { text: snippet, spans: [] } });
    }
  }
  if (blocks.length === 0) {
    throw new Refusal(502, "The search did not return any results. Try different words.");
  }
  const site = source.hostname.replace(/^www\./, "");
  const headline = `Search results for ${query}`;
  return {
    schema_version: SCHEMA_VERSION,
    metadata: {
      title: headline,
      author: site,
      language: null,
      source: { kind: "url", url: source.href },
      cover: null,
      fetched_at: Math.floor(Date.now() / 1000),
      read_via: "search service",
      site,
    },
    chapters: [{ title: headline, blocks }],
    reader_found: true,
    plain: blocks,
  };
}

function xmlValue(body: string, tag: string): string {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(body);
  if (!match) {
    return "";
  }
  return (match[1] ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function xmlPlain(value: string): string | null {
  const raw = value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  const text = decodeEntities(raw)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+|\u00a0+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
  return text.length > 0 ? text : null;
}

/// Read the results in Bing's RSS answer.
function parseRssResults(xml: string): SearchResult[] {
  const results: SearchResult[] = [];
  for (const match of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const body = match[1] ?? "";
    const url = bingDestination((cleanText(xmlValue(body, "link")) ?? "").trim());
    if (!/^https?:\/\//i.test(url)) {
      continue;
    }
    const title = cleanText(xmlValue(body, "title")) ?? url;
    const snippet = xmlPlain(xmlValue(body, "description"));
    results.push({ title, url, snippet });
  }
  return results;
}

/// Turn the Bing click address into the page address it points at.
function bingDestination(raw: string): string {
  const href = decodeEntities(raw);
  try {
    const url = new URL(href);
    if (!/(?:^|\.)bing\.com$/i.test(url.hostname) || !url.pathname.startsWith("/ck/")) {
      return href;
    }
    const target = url.searchParams.get("u") ?? "";
    if (!target.startsWith("a1")) {
      return href;
    }
    let encoded = target.slice(2).replace(/-/g, "+").replace(/_/g, "/");
    while (encoded.length % 4 !== 0) {
      encoded += "=";
    }
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    const decoded = new TextDecoder().decode(bytes).trim();
    return /^https?:\/\//i.test(decoded) ? decoded : href;
  } catch {
    return href;
  }
}

/// Read the results in Bing's HTML answer as the fallback.
function parseBingHtml(html: string): SearchResult[] {
  const snippets = [...html.matchAll(/<p\b[^>]*class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/gi)].map(
    (match) => htmlToPlain(match[1] ?? ""),
  );
  const results: SearchResult[] = [];
  const pattern = /<h2\b[^>]*>[\s\S]*?<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h2>/gi;
  for (const match of html.matchAll(pattern)) {
    const url = bingDestination(match[1] ?? "");
    if (!/^https?:\/\//i.test(url)) {
      continue;
    }
    const title = htmlToPlain(match[2] ?? "") ?? url;
    results.push({ title, url, snippet: snippets[results.length] ?? null });
  }
  return results;
}

function htmlToPlain(value: string): string | null {
  return cleanText(value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " "));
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

export {
  buildDocument,
  parseBingHtml,
  parseMwmblResults,
  parseRssResults,
  parseWikipediaResults,
  relevantResults,
  searchKeyTerms,
  searchQueryOf,
};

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
