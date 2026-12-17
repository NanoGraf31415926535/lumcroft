// The book page: an Open Library description and what readers say.
//
// The browser never calls Open Library or Reddit. This Worker fetches both and
// keeps the answers in Postgres. A description is fetched once. Reader talk is
// kept per book and language for seven days.
//
// Reddit blocks many cloud addresses. When it refuses this Worker, the same
// route asks Hacker News for real comments and says so in the answer. No review
// is ever written by Pagefold.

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
const REDDIT_TIMEOUT_MS = 10_000;
const HACKER_NEWS_TIMEOUT_MS = 10_000;
const TALK_LIMIT = 5;
const TALK_TTL_DAYS = 7;
const REDDIT_UA = "Pagefold/1.0 (https://pagefold.app; reader talk; rights@pagefold.app)";

/// The subreddits of each language, tried before the global search.
const SUBREDDITS: Record<string, string[]> = {
  en: ["books", "suggestmeabook"],
  de: ["buecher", "de"],
  ar: ["books", "arabicbooks"],
  fr: ["livres", "france"],
  es: ["libros", "es"],
  it: ["libri", "italy"],
  pt: ["livros", "portugal"],
  nl: ["boeken", "thenetherlands"],
  ru: ["books", "russia"],
  uk: ["books", "ukraine"],
  pl: ["ksiazki", "polska"],
  tr: ["kitaplar", "turkey"],
  ja: ["books", "japan"],
  ko: ["books", "korea"],
  hi: ["books", "india"],
  "zh-hans": ["books", "china"],
};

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

/// An author name without middle initials such as `A.`, which trip a search.
function authorSearchPhrase(value: string): string {
  return searchPhrase(value)
    .replace(/\b[A-Za-z]\./g, " ")
    .replace(/\s+/g, " ")
    .trim();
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
          "user-agent": "Pagefold/1.0 (https://pagefold.app; book page)",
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

function relevant(post: ReaderTalkPost, title: string, author: string): boolean {
  const hay = normalizeEditionText(`${post.title} ${post.excerpt}`);
  const titleKey = normalizeEditionText(title);
  const authorKey = normalizeEditionText(author);
  const authorTokens = authorKey.split(" ").filter((word) => word.length >= 4);
  if (authorKey && (hay.includes(authorKey) || authorTokens.some((word) => hay.includes(word)))) {
    return true;
  }
  const words = titleKey.split(" ").filter((word) => word.length > 2);
  if (titleKey.includes(" ") && words.length >= 2) {
    // A long title must match all its meaningful words. One common word such
    // as "arms" alone is not enough to call a comment about the book.
    if (hay.includes(titleKey) || words.every((word) => hay.includes(word))) {
      return true;
    }
  } else if (titleKey && !titleKey.includes(" ") && titleKey.length > 3) {
    if (hay.includes(titleKey)) {
      return true;
    }
  }
  if (titleKey && titleKey.length <= 3) {
    // "We" is also an ordinary pronoun. Ask for the whole word near a book
    // word, so a post about something else does not slip in.
    const escaped = titleKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const word = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`);
    return (
      word.test(hay) &&
      /\b(book|books|novel|by|read|reading|recommend|author|buch|buecher|gelesen|roman|libro|livre|libros|книга|كتاب|قراءة)\b/.test(
        hay,
      )
    );
  }
  return words.some((word) => hay.includes(word));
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

function redditPost(child: unknown): ReaderTalkPost | null {
  if (!child || typeof child !== "object") {
    return null;
  }
  const data = (child as { data?: unknown }).data;
  if (!data || typeof data !== "object") {
    return null;
  }
  const row = data as Json;
  const title = cleanText(row.title);
  const body = cleanText(row.selftext);
  if (!title) {
    return null;
  }
  const permalink = typeof row.permalink === "string" ? row.permalink : "";
  const url = permalink
    ? `https://www.reddit.com${permalink.startsWith("/") ? "" : "/"}${permalink}`
    : typeof row.url === "string"
      ? row.url
      : "";
  const created = Number(row.created_utc);
  return {
    title,
    subreddit: typeof row.subreddit === "string" ? row.subreddit : "reddit",
    score: Number.isFinite(Number(row.score)) ? Math.trunc(Number(row.score)) : 0,
    excerpt: (body || title).slice(0, 260),
    date: Number.isFinite(created) && created > 0 ? new Date(created * 1000).toISOString() : "",
    url,
    translated: false,
    source: "reddit",
  };
}

async function redditSearch(query: string, subreddit?: string): Promise<ReaderTalkPost[]> {
  const base = subreddit
    ? `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/search.json?restrict_sr=1&`
    : "https://www.reddit.com/search.json?";
  const url =
    `${base}q=${encodeURIComponent(query)}&limit=25&sort=relevance&t=all`;
  let response: Response;
  try {
    response = await fetchWithTimeout(
      url,
      {
        method: "GET",
        headers: {
          accept: "application/json",
          "user-agent": REDDIT_UA,
        },
      },
      REDDIT_TIMEOUT_MS,
    );
  } catch {
    return [];
  }
  if (!response.ok) {
    return [];
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return [];
  }
  const children =
    payload &&
    typeof payload === "object" &&
    (payload as { data?: unknown }).data &&
    typeof (payload as { data: unknown }).data === "object" &&
    Array.isArray(((payload as { data: { children?: unknown } }).data).children)
      ? (((payload as { data: { children: unknown[] } }).data).children as unknown[])
      : [];
  return children
    .map(redditPost)
    .filter((post): post is ReaderTalkPost => post !== null);
}

async function fetchReddit(
  title: string,
  author: string,
  lang: string,
  globalOnly = false,
): Promise<ReaderTalkPost[]> {
  const query = [searchPhrase(title), authorSearchPhrase(author)].filter(Boolean).join(" ").trim();
  if (!query) {
    return [];
  }
  const base = lang.split("-")[0] ?? "en";
  const subs = SUBREDDITS[lang] ?? SUBREDDITS[base] ?? [];
  const found: ReaderTalkPost[] = [];
  if (!globalOnly) {
    for (const subreddit of subs.slice(0, 2)) {
      found.push(...(await redditSearch(query, subreddit)));
      if (found.length >= 6) {
        break;
      }
    }
  }
  if (globalOnly || found.length < 3) {
    found.push(...(await redditSearch(query)));
  }
  return uniquePosts(found.filter((post) => relevant(post, title, author))).slice(0, TALK_LIMIT);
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

function hackerNewsPost(hit: unknown): ReaderTalkPost | null {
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
  return {
    title: story || "Hacker News comment",
    subreddit: "Hacker News",
    score: Number.isFinite(score) ? Math.max(0, Math.trunc(score)) : 0,
    excerpt: (body || story).slice(0, 260),
    date: created && !Number.isNaN(created.getTime()) ? created.toISOString() : "",
    url: objectId ? `https://news.ycombinator.com/item?id=${objectId}` : "",
    translated: false,
    source: "hacker-news",
  };
}

async function fetchHackerNews(title: string, author: string): Promise<ReaderTalkPost[]> {
  const query = [searchPhrase(title), authorSearchPhrase(author)].filter(Boolean).join(" ").trim();
  if (!query) {
    return [];
  }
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
    return [];
  }
  if (!response.ok) {
    return [];
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return [];
  }
  const hits =
    payload && typeof payload === "object" && Array.isArray((payload as { hits?: unknown }).hits)
      ? ((payload as { hits: unknown[] }).hits as unknown[])
      : [];
  return uniquePosts(
    hits
      .map(hackerNewsPost)
      .filter((post): post is ReaderTalkPost => post !== null)
      .filter((post) => relevant(post, title, author)),
  ).slice(0, TALK_LIMIT);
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
  let reddit = await fetchReddit(title, author, lang);
  let english = { title, author };
  // An author in another form can hide a book. Ask by its title alone when
  // the title with the author finds nothing.
  if (reddit.length === 0 && authorSearchPhrase(author)) {
    reddit = await fetchReddit(title, "", lang);
  }
  if (base !== "en" && reddit.length < 3) {
    english = await englishQuery(title, author, open);
    const more = await fetchReddit(english.title, english.author, lang, true);
    reddit = uniquePosts([...reddit, ...more]).slice(0, TALK_LIMIT);
    if (reddit.length === 0 && searchPhrase(english.title)) {
      const byTitle = await fetchReddit(english.title, "", lang, true);
      reddit = uniquePosts([...reddit, ...byTitle]).slice(0, TALK_LIMIT);
    }
  }
  if (reddit.length > 0) {
    const translated =
      base === "en"
        ? { posts: reddit, translated: false }
        : await translatePosts(reddit, lang, open);
    return {
      posts: translated.posts,
      source: "reddit",
      translated: translated.translated,
      cached: false,
      fetched_at: Math.floor(Date.now() / 1000),
    };
  }
  let hackerNews = await fetchHackerNews(title, author);
  if (hackerNews.length === 0 && authorSearchPhrase(author)) {
    hackerNews = await fetchHackerNews(title, "");
  }
  if (base !== "en" && hackerNews.length < 3) {
    hackerNews = uniquePosts([
      ...hackerNews,
      ...(await fetchHackerNews(english.title, english.author)),
    ]).slice(0, TALK_LIMIT);
  }
  if (base !== "en" && hackerNews.length < 3 && english.author) {
    hackerNews = uniquePosts([
      ...hackerNews,
      ...(await fetchHackerNews("", english.author)),
    ]).slice(0, TALK_LIMIT);
  }
  if (base !== "en" && hackerNews.length < 3 && searchPhrase(english.title).length >= 2) {
    hackerNews = uniquePosts([
      ...hackerNews,
      ...(await fetchHackerNews(english.title, "")),
    ]).slice(0, TALK_LIMIT);
  }
  if (hackerNews.length > 0) {
    const translated = await translatePosts(hackerNews, lang, open);
    return {
      posts: translated.posts,
      source: "hacker-news",
      translated: translated.translated,
      cached: false,
      fetched_at: Math.floor(Date.now() / 1000),
    };
  }
  return {
    posts: [],
    source: "none",
    translated: false,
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
    // A publisher book carries its own Reddit consent. When consent is off,
    // no Reddit or Hacker News lookup is made for that book at all.
    let lookupTitle = title;
    let lookupAuthor = author;
    let consentAllowed: boolean | null = null;
    if (bookId) {
      try {
        const db = await open();
        const rows = await db.run(null, [
          { text: "select pagefold_publisher_talk_policy($1) as policy", values: [bookId] },
        ]);
        const held = rows[0]?.[0]?.policy;
        const policy = (typeof held === "string" ? JSON.parse(held) : held) as
          | { allowed?: boolean; title?: string; author?: string }
          | null;
        if (policy && typeof policy === "object") {
          consentAllowed = policy.allowed === true;
          if (!lookupTitle && typeof policy.title === "string") lookupTitle = policy.title;
          if (!lookupAuthor && typeof policy.author === "string") lookupAuthor = policy.author;
          if (!consentAllowed) {
            return json(200, {
              posts: [],
              source: "none",
              translated: false,
              cached: false,
              fetched_at: Math.floor(Date.now() / 1000),
              allowed: false,
              book_id: bookId,
            }, cors);
          }
        }
      } catch {
        // Without the policy row, fall through to the normal lookup.
      }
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
      `${normalizeEditionText(title2)}|${normalizeEditionText(author2)}|${lang}|4`,
    );
    const kept = await cachedTalk(hash, open);
    if (kept) {
      return json(200, {
        ...kept,
        ...(bookId ? { allowed: consentAllowed !== false, book_id: bookId } : {}),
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
      ...(bookId ? { allowed: consentAllowed !== false, book_id: bookId } : {}),
    }, cors);
  } catch (error) {
    if (error instanceof TranslateRefusal) {
      return json(error.status, { error: error.message }, cors);
    }
    console.error("pagefold reader talk:", error instanceof Error ? error.message : String(error));
    return json(502, { error: "Reader talk is not available right now." }, cors);
  }
}
