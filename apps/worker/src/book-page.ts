// The book page: an Open Library description and what readers say.
//
// The browser never calls Open Library or Hacker News. This Worker fetches
// both and keeps the answers in Postgres. A description is fetched once.
// Reader talk is kept per book and language for seven days.
//
// Reddit's JSON search refuses this Worker without an API key, so reader talk
// comes from the free Hacker News search at hn.algolia.com. Every comment
// links to its real source. No review is ever written by Lumcroft.

import type { Db, Query } from "./db.ts";
import {
  allowDaily,
  allowVisitor,
  fetchWithTimeout,
  languageCode,
  normalizeEditionText,
  scoreWork,
  sha256Hex,
  translateTexts,
  TranslateRefusal,
} from "./translate.ts";
import type { TranslateEnv } from "./translate.ts";

type Json = Record<string, unknown>;

export interface AboutAnswer {
  description: string | null;
  key: string | null;
  cached: boolean;
}

export interface ReaderTalkPost {
  title: string;
  subreddit: string;
  score: number;
  excerpt: string;
  date: string;
  url: string;
  translated: boolean;
  source: "reddit" | "hacker-news";
}

export interface ReaderTalkAnswer {
  posts: ReaderTalkPost[];
  source: "reddit" | "hacker-news" | "none";
  translated: boolean;
  cached: boolean;
  fetched_at: number;
  allowed?: boolean;
  book_id?: string;
}

const OPEN_LIBRARY_TIMEOUT_MS = 10_000;
const HACKER_NEWS_TIMEOUT_MS = 10_000;
const TALK_LIMIT = 5;
const TALK_TTL_DAYS = 7;

/// Words that say little on their own. A title match ignores them, so one
/// common word such as "and" cannot make an unrelated comment look related.
const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "of",
  "in",
  "on",
  "to",
  "for",
  "with",
  "at",
  "by",
  "from",
  "as",
  "is",
  "it",
  "its",
  "be",
  "are",
  "was",
  "were",
  "this",
  "that",
  "these",
  "those",
  "his",
  "her",
  "their",
  "your",
  "my",
  "our",
  "not",
  "but",
  "if",
  "then",
  "than",
  "so",
  "into",
  "about",
  "over",
  "under",
  "after",
  "before",
  "between",
  "during",
  "without",
  "within",
  "also",
]);

function json(status: number, body: unknown, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function positive(value: string | undefined, fallback: number): number {
  const found = Number((value ?? "").trim());
  return Number.isFinite(found) && found > 0 ? Math.floor(found) : fallback;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 10)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

/// Plain words from an HTML or Markdown answer. No tag reaches the page.
function cleanText(value: unknown): string {
  if (typeof value !== "string") {
    return "";
  }
  return decodeEntities(value.replace(/<[^>]*>/g, " "))
    .replace(/[ \t\r\n]+/g, " ")
    .trim();
}

/// A title or author with decorative quotes removed, for a search query.
function searchPhrase(value: string): string {
  return value
    .replace(/[“”„«»]/g, " ")
    .replace(/^["'\s]+|["'\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/// The main title without a subtitle after a semicolon or colon, for a search.
function mainTitle(value: string): string {
  const clean = searchPhrase(value);
  const cut = clean.split(/\s*[;:]\s*/)[0]?.trim() ?? "";
  return cut || clean;
}

/// An author name without brackets, roles or dates such as `1797-1851`.
function cleanAuthor(value: string): string {
  return searchPhrase(value)
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b\d{3,4}\s*[-–—]\s*\d{0,4}\b/g, " ")
    .replace(/\b(?:1[0-9]{3}|20[0-9]{2})\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

interface AuthorParts {
  /// The surname in lower case, for matching inside a normalized comment.
  surname: string;
  /// The surname as written, for the search query.
  surnameRaw: string;
}

/// Split "Shelley, Mary Wollstonecraft, 1797-1851" or "Mary Shelley" into a
/// clean surname for the search and for matching.
function authorParts(value: string): AuthorParts {
  const cleaned = cleanAuthor(value);
  if (!cleaned) {
    return { surname: "", surnameRaw: "" };
  }
  const first = cleaned.split(/\s*[;&]\s*/)[0] ?? cleaned;
  const pieces = first
    .split(/\s*,\s*/)
    .map((piece) => piece.trim())
    .filter(Boolean);
  let surnameRaw = "";
  if (pieces.length >= 2 && (pieces[0]?.split(/\s+/).length ?? 0) <= 2) {
    surnameRaw = pieces[0] ?? "";
  } else {
    const words = (pieces[0] ?? "").split(/\s+/).filter(Boolean);
    surnameRaw = words[words.length - 1] ?? "";
  }
  const surname = normalizeEditionText(surnameRaw).split(" ").filter(Boolean).pop() ?? "";
  return { surname, surnameRaw: searchPhrase(surnameRaw) };
}

function descriptionOf(value: unknown): string | null {
  const text =
    typeof value === "string"
      ? value
      : value && typeof value === "object" && typeof (value as { value?: unknown }).value === "string"
        ? ((value as { value: string }).value)
        : "";
  const clean = cleanText(text);
  return clean ? clean.slice(0, 6000) : null;
}

async function openLibraryJson(url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          accept: "application/json",
          "user-agent": "Lumcroft/1.0 (https://pagefold.app; book page)",
        },
      },
      OPEN_LIBRARY_TIMEOUT_MS,
    );
  } catch {
    throw new TranslateRefusal(502, "The book description is not available right now.");
  }
  if (!response.ok) {
    throw new TranslateRefusal(502, "The book description is not available right now.");
  }
  try {
    return await response.json();
  } catch {
    throw new TranslateRefusal(502, "The book description is not available right now.");
  }
}

async function fetchAbout(title: string, author: string): Promise<AboutAnswer> {
  const titleKey = normalizeEditionText(title);
  const authorKeys = author
    .split(/[,;&]/)
    .map(normalizeEditionText)
    .filter(Boolean);
  const query = [searchPhrase(title), searchPhrase(author)].filter(Boolean).join(" ").trim();
  if (!query) {
    return { description: null, key: null, cached: false };
  }
  const searchUrl =
    `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}` +
    `&fields=title,author_name,first_publish_year,edition_count,key&limit=5`;
  const payload = await openLibraryJson(searchUrl);
  const docs =
    payload && typeof payload === "object" && Array.isArray((payload as { docs?: unknown }).docs)
      ? ((payload as { docs: unknown[] }).docs.filter(
          (doc): doc is Json => Boolean(doc) && typeof doc === "object",
        ) as Json[])
      : [];
  const usable = docs.filter(
    (doc) => typeof doc.key === "string" && (doc.key as string).startsWith("/works/"),
  );
  usable.sort(
    (left, right) => scoreWork(right, titleKey, authorKeys) - scoreWork(left, titleKey, authorKeys),
  );
  const chosen = usable[0];
  if (!chosen) {
    return { description: null, key: null, cached: false };
  }
  // The best title match can be a bare edition record. Look at every work in
  // the search answer for a description before saying there is none.
  let key = chosen.key as string;
  let description: string | null = null;
  for (const candidate of usable) {
    const candidateKey = candidate.key as string;
    try {
      const work = await openLibraryJson(`https://openlibrary.org${candidateKey}.json`);
      const found =
        work && typeof work === "object"
          ? descriptionOf((work as { description?: unknown }).description)
          : null;
      if (found) {
        key = candidateKey;
        description = found;
        break;
      }
    } catch {
      // The search answer still names a work. Keep looking for a description.
    }
  }
  return { description, key, cached: false };
}

async function cachedAbout(hash: string, open: () => Promise<Db>): Promise<AboutAnswer | null> {
  try {
    const db = await open();
    const rows = await db.run(null, [
      {
        text: "select description, work_key from book_about where hash = $1",
        values: [hash],
      },
    ]);
    const row = rows[0]?.[0];
    if (!row) {
      return null;
    }
    return {
      description: typeof row.description === "string" ? row.description : null,
      key: typeof row.work_key === "string" ? row.work_key : null,
      cached: true,
    };
  } catch {
    return null;
  }
}

async function keepAbout(
  hash: string,
  title: string,
  author: string,
  answer: AboutAnswer,
  open: () => Promise<Db>,
): Promise<void> {
  try {
    const db = await open();
    const query: Query = {
      text: `insert into book_about (hash, title, author, work_key, description)
             values ($1, $2, $3, $4, $5)
             on conflict (hash) do update set work_key = excluded.work_key,
               description = excluded.description, made_at = now()`,
      values: [hash, title, author, answer.key, answer.description],
    };
    await db.run(null, [query]);
  } catch {
    // A cache that cannot be written is not a failed description.
  }
}

/// Read the Open Library description for GET /v1/about.
export async function handleAbout(
  request: Request,
  env: TranslateEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "GET") {
    return json(405, { error: "A book description is read with GET." }, cors);
  }
  const url = new URL(request.url);
  const title = (url.searchParams.get("title") ?? "").trim();
  const author = (url.searchParams.get("author") ?? "").trim();
  if (!title) {
    return json(400, { error: "A title is needed for the description." }, cors);
  }
  try {
    const allowed = await allowVisitor(
      request,
      env,
      "about",
      positive(env.ABOUT_RATE_PER_MINUTE, 120),
      positive(env.ABOUT_RATE_PER_HOUR, 1200),
      open,
    );
    if (!allowed) {
      return json(429, { error: "Too many book descriptions. Try again in a few minutes." }, cors);
    }
    if (!(await allowDaily("about", positive(env.ABOUT_DAILY_CAP, 800), open))) {
      return json(
        429,
        { error: "Book descriptions have reached their limit for today. Try again tomorrow." },
        cors,
      );
    }
    const hash = await sha256Hex(
      `${normalizeEditionText(title)}|${normalizeEditionText(author)}|3`,
    );
    const kept = await cachedAbout(hash, open);
    if (kept) {
      return json(200, kept, cors);
    }
    const answer = await fetchAbout(title, author);
    await keepAbout(hash, title, author, answer, open);
    return json(200, answer, cors);
  } catch (error) {
    if (error instanceof TranslateRefusal) {
      return json(error.status, { error: error.message }, cors);
    }
    console.error("pagefold about:", error instanceof Error ? error.message : String(error));
    return json(502, { error: "The book description is not available right now." }, cors);
  }
}

// Reader talk.

/// True when the normalized text contains the whole word or phrase.
function hasPhrase(hay: string, phrase: string): boolean {
  return Boolean(phrase) && ` ${hay} `.includes(` ${phrase} `);
}

function titleWords(title: string): string[] {
  const all = normalizeEditionText(mainTitle(title)).split(" ").filter(Boolean);
  const meaningful = all.filter((word) => word.length >= 2 && !STOP_WORDS.has(word));
  return meaningful.length > 0 ? meaningful : all;
}

function bookContext(hay: string): boolean {
  return /\b(book|books|novel|novels|read|reading|author|story|stories|recommend|recommended|classic|fiction|literature|written|writer|ebook|kindle|edition|translation)\b/.test(
    hay,
  );
}

/// True when a comment is about this book, not just one word of its title.
function relevant(hay: string, title: string, author: string, strictAuthor: boolean): boolean {
  const words = titleWords(title);
  if (words.length === 0) {
    return false;
  }
  const parts = authorParts(author);
  const authorHit = parts.surname.length >= 3 && hasPhrase(hay, parts.surname);
  if (words.length >= 2) {
    // A multi-word title needs every meaningful word. Stop words such as
    // "and" or "the" are left out, so one common word is not enough.
    return words.every((word) => hasPhrase(hay, word));
  }
  // One-word titles such as "Emma" or "We" also name other things. Ask for
  // the author when there is one, or for a clear book word when there is not.
  const titleHit = hasPhrase(hay, words[0] ?? "");
  if (!titleHit) {
    return false;
  }
  if (strictAuthor && parts.surname.length >= 3) {
    return authorHit;
  }
  return authorHit || bookContext(hay);
}

function uniquePosts(posts: ReaderTalkPost[]): ReaderTalkPost[] {
  const seen = new Set<string>();
  const kept: ReaderTalkPost[] = [];
  for (const post of posts) {
    if (!post.url || seen.has(post.url)) {
      continue;
    }
    seen.add(post.url);
    kept.push(post);
  }
  return kept;
}

/// The English title and author, used only to find English posts when the
/// reader's language has too few. A failed translation keeps the original.
async function englishQuery(
  title: string,
  author: string,
  open: () => Promise<Db>,
): Promise<{ title: string; author: string }> {
  const texts = [title, author].filter(Boolean);
  if (texts.length === 0) {
    return { title, author };
  }
  try {
    const answer = await translateTexts(texts, "auto", "en", open);
    return {
      title: answer.texts[0]?.trim() || title,
      author: answer.texts[1]?.trim() || author,
    };
  } catch {
    return { title, author };
  }
}

function hackerNewsPost(hit: unknown): { post: ReaderTalkPost; hay: string } | null {
  if (!hit || typeof hit !== "object") {
    return null;
  }
  const row = hit as Json;
  const body = cleanText(row.comment_text);
  const story = cleanText(row.story_title ?? row.title);
  if (!body && !story) {
    return null;
  }
  const objectId = typeof row.objectID === "string" ? row.objectID : "";
  const created = typeof row.created_at === "string" ? new Date(row.created_at) : null;
  const score = Number(row.points ?? row.story_points ?? 0);
  const post: ReaderTalkPost = {
    title: story || "Hacker News comment",
    subreddit: "Hacker News",
    score: Number.isFinite(score) ? Math.max(0, Math.trunc(score)) : 0,
    excerpt: (body || story).slice(0, 260),
    date: created && !Number.isNaN(created.getTime()) ? created.toISOString() : "",
    url: objectId ? `https://news.ycombinator.com/item?id=${objectId}` : "",
    translated: false,
    source: "hacker-news",
  };
  return { post, hay: normalizeEditionText(`${story} ${body}`) };
}

async function hackerNewsSearch(
  query: string,
  title: string,
  author: string,
  strictAuthor: boolean,
): Promise<ReaderTalkPost[]> {
  const url =
    `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}` +
    `&tags=comment&hitsPerPage=25`;
  let response: Response;
  try {
    response = await fetchWithTimeout(
      url,
      { method: "GET", headers: { accept: "application/json" } },
      HACKER_NEWS_TIMEOUT_MS,
    );
  } catch {
    throw new TranslateRefusal(502, "Reader talk is not available right now.");
  }
  if (!response.ok) {
    throw new TranslateRefusal(502, "Reader talk is not available right now.");
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new TranslateRefusal(502, "Reader talk is not available right now.");
  }
  const hits =
    payload && typeof payload === "object" && Array.isArray((payload as { hits?: unknown }).hits)
      ? ((payload as { hits: unknown[] }).hits as unknown[])
      : [];
  const kept: ReaderTalkPost[] = [];
  for (const hit of hits) {
    const mapped = hackerNewsPost(hit);
    if (!mapped || !mapped.post.url) {
      continue;
    }
    if (relevant(mapped.hay, title, author, strictAuthor)) {
      kept.push(mapped.post);
    }
  }
  return uniquePosts(kept).slice(0, TALK_LIMIT);
}

async function fetchHackerNews(title: string, author: string): Promise<ReaderTalkPost[]> {
  const core = searchPhrase(mainTitle(title));
  if (!core) {
    return [];
  }
  const parts = authorParts(author);
  if (parts.surnameRaw) {
    const withAuthor = await hackerNewsSearch(
      `${core} ${parts.surnameRaw}`,
      title,
      author,
      true,
    );
    if (withAuthor.length > 0) {
      return withAuthor;
    }
  }
  return hackerNewsSearch(core, title, author, false);
}

/// Translate the title and excerpt of each post into the reader's language.
/// A post that did not change is not labelled translated.
async function translatePosts(
  posts: ReaderTalkPost[],
  lang: string,
  open: () => Promise<Db>,
): Promise<{ posts: ReaderTalkPost[]; translated: boolean }> {
  if (lang.split("-")[0] === "en" || posts.length === 0) {
    return { posts, translated: false };
  }
  let any = false;
  const next: ReaderTalkPost[] = [];
  let failures = 0;
  for (const post of posts) {
    if (failures >= 2) {
      next.push(post);
      continue;
    }
    try {
      let answer: { texts: string[] };
      try {
        answer = await translateTexts([post.title, post.excerpt], "auto", lang, open);
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 300));
        answer = await translateTexts([post.title, post.excerpt], "auto", lang, open);
      }
      const title = answer.texts[0] ?? post.title;
      const excerpt = answer.texts[1] ?? post.excerpt;
      const changed = title !== post.title || excerpt !== post.excerpt;
      if (changed) {
        any = true;
      }
      next.push({ ...post, title, excerpt, translated: changed });
    } catch {
      failures += 1;
      next.push(post);
    }
  }
  return { posts: next, translated: any };
}

async function fetchTalk(
  title: string,
  author: string,
  lang: string,
  open: () => Promise<Db>,
): Promise<ReaderTalkAnswer> {
  const base = lang.split("-")[0] ?? "en";
  let posts = await fetchHackerNews(title, author);
  if (base !== "en" && posts.length < 3) {
    const english = await englishQuery(title, author, open);
    const more = await fetchHackerNews(english.title, english.author);
    posts = uniquePosts([...posts, ...more]).slice(0, TALK_LIMIT);
  }
  if (posts.length === 0) {
    return {
      posts: [],
      source: "none",
      translated: false,
      cached: false,
      fetched_at: Math.floor(Date.now() / 1000),
    };
  }
  const translated =
    base === "en" ? { posts, translated: false } : await translatePosts(posts, lang, open);
  return {
    posts: translated.posts,
    source: "hacker-news",
    translated: translated.translated,
    cached: false,
    fetched_at: Math.floor(Date.now() / 1000),
  };
}

async function cachedTalk(
  hash: string,
  open: () => Promise<Db>,
): Promise<ReaderTalkAnswer | null> {
  try {
    const db = await open();
    const rows = await db.run(null, [
      {
        text: `select source, posts, translated, extract(epoch from made_at)::bigint as made_at
               from reader_talk
               where hash = $1 and made_at > now() - interval '${TALK_TTL_DAYS} days'`,
        values: [hash],
      },
    ]);
    const row = rows[0]?.[0];
    if (!row) {
      return null;
    }
    const posts = Array.isArray(row.posts) ? (row.posts as ReaderTalkPost[]) : [];
    // An empty answer is not kept. Older rows that still have one are a miss,
    // so the next visit asks again instead of hiding posts for seven days.
    if (posts.length === 0 || row.source === "none") {
      return null;
    }
    return {
      posts,
      source: row.source === "reddit" || row.source === "hacker-news" ? row.source : "none",
      translated: row.translated === true,
      cached: true,
      fetched_at: Number(row.made_at ?? 0),
    };
  } catch {
    return null;
  }
}

async function keepTalk(
  hash: string,
  title: string,
  author: string,
  lang: string,
  answer: ReaderTalkAnswer,
  open: () => Promise<Db>,
): Promise<void> {
  if (answer.posts.length === 0 || answer.source === "none") {
    return;
  }
  try {
    const db = await open();
    const query: Query = {
      text: `insert into reader_talk (hash, title, author, lang, source, posts, translated)
             values ($1, $2, $3, $4, $5, $6::jsonb, $7)
             on conflict (hash) do update set source = excluded.source,
               posts = excluded.posts, translated = excluded.translated, made_at = now()`,
      values: [
        hash,
        title,
        author,
        lang,
        answer.source,
        JSON.stringify(answer.posts),
        answer.translated,
      ],
    };
    await db.run(null, [query]);
  } catch {
    // A cache that cannot be written is not a failed answer.
  }
}

/// Read what readers say for GET /v1/reader-talk.
export async function handleReaderTalk(
  request: Request,
  env: TranslateEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "GET") {
    return json(405, { error: "Reader talk is read with GET." }, cors);
  }
  const url = new URL(request.url);
  const title = (url.searchParams.get("title") ?? "").trim();
  const author = (url.searchParams.get("author") ?? "").trim();
  const bookId = (url.searchParams.get("book_id") ?? "").trim();
  if (!title && !bookId) {
    return json(400, { error: "A title is needed for reader talk." }, cors);
  }
  try {
    const lang = languageCode(url.searchParams.get("lang"), "en") || "en";
    // A publisher book carries its own external feedback consent. When
    // consent is off, no Hacker News lookup is made for that book at all.
    let lookupTitle = title;
    let lookupAuthor = author;
    if (bookId) {
      let policy: { allowed?: boolean; status?: string; title?: string; author?: string } | null = null;
      try {
        const db = await open();
        const rows = await db.run(null, [
          { text: "select pagefold_publisher_talk_policy($1) as policy", values: [bookId] },
        ]);
        const held = rows[0]?.[0]?.policy;
        policy = (typeof held === "string" ? JSON.parse(held) : held) as
          | { allowed?: boolean; status?: string; title?: string; author?: string }
          | null;
      } catch {
        policy = null;
      }
      // Only an approved book with consent on may reach an upstream lookup,
      // and no draft or pending book returns its title or author.
      if (!policy || policy.status !== "approved" || policy.allowed !== true) {
        return json(200, {
          posts: [],
          source: "none",
          translated: false,
          cached: false,
          fetched_at: Math.floor(Date.now() / 1000),
          allowed: false,
        }, cors);
      }
      if (!lookupTitle && typeof policy.title === "string") lookupTitle = policy.title;
      if (!lookupAuthor && typeof policy.author === "string") lookupAuthor = policy.author;
    }
    if (!lookupTitle) {
      return json(400, { error: "A title is needed for reader talk." }, cors);
    }
    const title2 = lookupTitle;
    const author2 = lookupAuthor;
    const allowed = await allowVisitor(
      request,
      env,
      "talk",
      positive(env.TALK_RATE_PER_MINUTE, 60),
      positive(env.TALK_RATE_PER_HOUR, 600),
      open,
    );
    if (!allowed) {
      return json(429, { error: "Too many reader-talk requests. Try again in a few minutes." }, cors);
    }
    if (!(await allowDaily("talk", positive(env.TALK_DAILY_CAP, 400), open))) {
      return json(
        429,
        { error: "Reader talk has reached its limit for today. Try again tomorrow." },
        cors,
      );
    }
    const hash = await sha256Hex(
      `${normalizeEditionText(title2)}|${normalizeEditionText(author2)}|${lang}|5`,
    );
    const kept = await cachedTalk(hash, open);
    if (kept) {
      return json(200, {
        ...kept,
        ...(bookId ? { allowed: true, book_id: bookId } : {}),
      }, cors);
    }
    const answer = await fetchTalk(title2, author2, lang, open);
    const failingTranslation =
      answer.source === "hacker-news" &&
      lang.split("-")[0] !== "en" &&
      !answer.translated;
    if (!failingTranslation && answer.posts.length > 0 && answer.source !== "none") {
      await keepTalk(hash, title2, author2, lang, answer, open);
    }
    return json(200, {
      ...answer,
      ...(bookId ? { allowed: true, book_id: bookId } : {}),
    }, cors);
  } catch (error) {
    if (error instanceof TranslateRefusal) {
      return json(error.status, { error: error.message }, cors);
    }
    console.error("lumcroft reader talk:", error instanceof Error ? error.message : String(error));
    return json(502, { error: "Reader talk is not available right now." }, cors);
  }
}
