// The book page: Open Library descriptions and reader talk, tested against a
// real Postgres and stand-ins for Open Library, Reddit, Hacker News and the
// free translation endpoint.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");

let pg: PGlite;
let db: Db;

function pgliteDb(database: PGlite): Db {
  return {
    async run(_owner, queries: Query[]) {
      const answers: Record<string, unknown>[][] = [];
      for (const query of queries) {
        const answer = await database.query(query.text, (query.values ?? []) as never[]);
        answers.push(answer.rows as Record<string, unknown>[]);
      }
      return answers;
    },
  };
}

const realFetch = globalThis.fetch;
let calls: string[] = [];
let openLibrarySearch: () => Response | Promise<Response> = () =>
  json({
    docs: [
      {
        title: "We",
        author_name: ["Yevgeny Zamyatin"],
        first_publish_year: 1924,
        edition_count: 42,
        key: "/works/OL123W",
      },
    ],
  });
let openLibraryWork: () => Response | Promise<Response> = () =>
  json({ title: "We", description: "A future state made of glass." });
let redditAnswer: (url: URL) => Response | Promise<Response> = () => json({ data: { children: [] } });
let hackerNewsAnswer: () => Response | Promise<Response> = () => json({ hits: [] });
let googleAnswer: (url: URL) => Response | Promise<Response> = (url) =>
  json([[[`DE:${url.searchParams.get("q") ?? ""}`, url.searchParams.get("q") ?? ""]], null, "en"]);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function redditChild(id: string, title: string, subreddit: string, body: string): unknown {
  return {
    data: {
      id,
      title,
      subreddit,
      selftext: body,
      score: 12,
      created_utc: 1700000000,
      permalink: `/r/${subreddit}/comments/${id}/post/`,
    },
  };
}

before(async () => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    if (url.startsWith("https://openlibrary.org/search.json")) {
      return openLibrarySearch();
    }
    if (url.startsWith("https://openlibrary.org/works/")) {
      return openLibraryWork();
    }
    if (url.startsWith("https://www.reddit.com/")) {
      return redditAnswer(new URL(url));
    }
    if (url.startsWith("https://hn.algolia.com/")) {
      return hackerNewsAnswer();
    }
    if (url.startsWith("https://translate.googleapis.com/")) {
      return googleAnswer(new URL(url));
    }
    return realFetch(input, init);
  }) as typeof fetch;

  pg = await PGlite.create();
  for (const name of [
    "0001_schema.sql",
    "0002_rls.sql",
    "0003_shelf.sql",
    "0004_ai.sql",
    "0005_auth.sql",
    "0006_highlight_ranges.sql",
    "0007_reading_stats.sql",
    "0008_admin.sql",
    "0009_translate.sql",
    "0010_chosen_copy.sql",
    "0011_book_page.sql",
  ]) {
    await pg.exec(await readFile(join(folder, name), "utf8"));
  }
  db = pgliteDb(pg);
});

beforeEach(async () => {
  calls = [];
  openLibrarySearch = () =>
    json({
      docs: [
        {
          title: "We",
          author_name: ["Yevgeny Zamyatin"],
          first_publish_year: 1924,
          edition_count: 42,
          key: "/works/OL123W",
        },
      ],
    });
  openLibraryWork = () => json({ title: "We", description: "A future state made of glass." });
  redditAnswer = () => json({ data: { children: [] } });
  hackerNewsAnswer = () => json({ hits: [] });
  googleAnswer = (url) =>
    json([[[`DE:${url.searchParams.get("q") ?? ""}`, url.searchParams.get("q") ?? ""]], null, "en"]);
  await pg.exec("delete from book_about; delete from reader_talk; delete from translations; delete from ai_use;");
});

after(async () => {
  globalThis.fetch = realFetch;
  await pg.close();
});

const env = (extra: Partial<ApiEnv> = {}): ApiEnv => ({
  ABOUT_RATE_PER_MINUTE: "1000",
  ABOUT_RATE_PER_HOUR: "10000",
  TALK_RATE_PER_MINUTE: "1000",
  TALK_RATE_PER_HOUR: "10000",
  TRANSLATE_RATE_PER_MINUTE: "1000",
  TRANSLATE_RATE_PER_HOUR: "10000",
  ...extra,
});

async function get(path: string, options: { env?: ApiEnv; ip?: string } = {}): Promise<Response> {
  const request = new Request(`https://shelf.test${path}`, {
    method: "GET",
    headers: { "cf-connecting-ip": options.ip ?? "203.0.113.20" },
  });
  const answer = await handleApi(request, options.env ?? env(), async () => db);
  assert.ok(answer, "the book page address belongs to the API");
  return answer;
}

test("an Open Library description is fetched once and kept", async () => {
  const first = await get("/v1/about?title=We&author=Yevgeny%20Zamyatin");
  assert.equal(first.status, 200);
  const body = (await first.json()) as { description: string; key: string; cached: boolean };
  assert.equal(body.description, "A future state made of glass.");
  assert.equal(body.key, "/works/OL123W");
  assert.equal(body.cached, false);
  assert.equal(calls.filter((url) => url.includes("/search.json")).length, 1);
  assert.equal(calls.filter((url) => url.includes("/works/OL123W.json")).length, 1);

  const second = await get("/v1/about?title=We&author=Yevgeny%20Zamyatin");
  const again = (await second.json()) as { description: string; cached: boolean };
  assert.equal(again.description, "A future state made of glass.");
  assert.equal(again.cached, true);
  assert.equal(calls.filter((url) => url.includes("/search.json")).length, 1);
});

test("a work with no description says so and is still cached", async () => {
  openLibraryWork = () => json({ title: "We" });
  const first = await get("/v1/about?title=We&author=Yevgeny%20Zamyatin");
  const body = (await first.json()) as { description: string | null; cached: boolean };
  assert.equal(body.description, null);
  assert.equal(body.cached, false);
  const second = await get("/v1/about?title=We&author=Yevgeny%20Zamyatin");
  const again = (await second.json()) as { description: string | null; cached: boolean };
  assert.equal(again.description, null);
  assert.equal(again.cached, true);
});

test("Reddit posts are kept per book and language for seven days", async () => {
  redditAnswer = (url) => {
    if (url.pathname.includes("/r/books/")) {
      return json({
        data: {
          children: [
            redditChild("a1", "We by Zamyatin is a warning", "books", "It is a strange and strong book."),
            redditChild("a2", "Reading We for the first time", "books", "The glass city is unforgettable."),
            redditChild("a3", "Zamyatin's We and 1984", "books", "Orwell knew this book."),
          ],
        },
      });
    }
    return json({ data: { children: [] } });
  };
  const first = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  assert.equal(first.status, 200);
  const body = (await first.json()) as {
    posts: { title: string; subreddit: string; score: number; url: string }[];
    source: string;
    cached: boolean;
  };
  assert.equal(body.source, "reddit");
  assert.equal(body.cached, false);
  assert.equal(body.posts.length, 3);
  assert.equal(body.posts[0]?.subreddit, "books");
  assert.equal(body.posts[0]?.score, 12);
  assert.match(body.posts[0]?.url ?? "", /reddit\.com\/r\/books/);

  const second = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  const again = (await second.json()) as { cached: boolean; posts: unknown[] };
  assert.equal(again.cached, true);
  assert.equal(again.posts.length, 3);
  assert.ok(calls.filter((url) => url.includes("reddit.com")).length >= 1);
});

test("the language subreddits are asked first", async () => {
  redditAnswer = (url) => {
    if (url.pathname.includes("/r/buecher/")) {
      return json({
        data: {
          children: [
            redditChild("d1", "Wir von Samjatin", "buecher", "Ein starkes Buch."),
            redditChild("d2", "Wir gelesen", "buecher", "Die gläserne Stadt bleibt."),
            redditChild("d3", "Samjatin Wir", "buecher", "Sehr zu empfehlen."),
          ],
        },
      });
    }
    return json({ data: { children: [] } });
  };
  const answer = await get("/v1/reader-talk?title=Wir&author=Jewgenij%20Samjatin&lang=de");
  const body = (await answer.json()) as { source: string; posts: unknown[] };
  assert.equal(body.source, "reddit");
  assert.equal(body.posts.length, 3);
  assert.ok(calls.some((url) => url.includes("/r/buecher/search.json")));
});

test("a Reddit refusal falls back to real Hacker News comments", async () => {
  redditAnswer = () => json({ error: "blocked" }, 403);
  hackerNewsAnswer = () =>
    json({
      hits: [
        {
          objectID: "9601673",
          story_title: "Why are there few courses in Soviet literature?",
          comment_text: "Evgeny Zamyatin, We was in our school program.",
          created_at: "2015-05-25T20:46:07Z",
          points: null,
        },
        {
          objectID: "9347879",
          story_title: "Ask HN: Which book are you reading?",
          comment_text: "You may also like Yevgeny Zamyatin's We.",
          created_at: "2015-04-09T14:45:41Z",
          points: null,
        },
      ],
    });
  const answer = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  const body = (await answer.json()) as {
    source: string;
    posts: { title: string; subreddit: string; excerpt: string; url: string; score: number }[];
  };
  assert.equal(body.source, "hacker-news");
  assert.equal(body.posts.length, 2);
  assert.equal(body.posts[0]?.subreddit, "Hacker News");
  assert.match(body.posts[0]?.excerpt ?? "", /Zamyatin/);
  assert.match(body.posts[0]?.url ?? "", /news\.ycombinator\.com\/item\?id=9601673/);
  assert.equal(body.posts[0]?.score, 0);
});

test("few posts in another language are translated and labelled", async () => {
  redditAnswer = () => json({ error: "blocked" }, 403);
  hackerNewsAnswer = () =>
    json({
      hits: [
        {
          objectID: "1",
          story_title: "We by Zamyatin",
          comment_text: "A strong book about a glass state.",
          created_at: "2020-01-01T00:00:00Z",
        },
      ],
    });
  googleAnswer = (url) => {
    const q = url.searchParams.get("q") ?? "";
    if (url.searchParams.get("tl") === "en") {
      const english = q === "Wir" ? "We" : q === "Jewgenij Samjatin" ? "Yevgeny Zamyatin" : q;
      return json([[[english, q]], null, "de"]);
    }
    return json([[[`DE:${q}`, q]], null, "en"]);
  };
  const answer = await get("/v1/reader-talk?title=Wir&author=Jewgenij%20Samjatin&lang=de");
  const body = (await answer.json()) as {
    source: string;
    translated: boolean;
    posts: { title: string; excerpt: string; translated: boolean }[];
  };
  assert.equal(body.source, "hacker-news");
  assert.equal(body.translated, true);
  assert.equal(body.posts[0]?.translated, true);
  assert.match(body.posts[0]?.title ?? "", /^DE:/);
  assert.match(body.posts[0]?.excerpt ?? "", /^DE:/);
});

test("no posts gives a plain empty answer", async () => {
  redditAnswer = () => json({ error: "blocked" }, 403);
  hackerNewsAnswer = () => json({ hits: [] });
  const answer = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  const body = (await answer.json()) as { source: string; posts: unknown[] };
  assert.equal(body.source, "none");
  assert.deepEqual(body.posts, []);
});

test("a reader-talk row older than seven days is fetched again", async () => {
  redditAnswer = (url) =>
    url.pathname.includes("/r/books/")
      ? json({
          data: {
            children: [
              redditChild("a1", "We by Zamyatin", "books", "A strong book."),
              redditChild("a2", "We again", "books", "A glass city."),
              redditChild("a3", "Zamyatin", "books", "A warning."),
            ],
          },
        })
      : json({ data: { children: [] } });
  await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  await pg.exec("update reader_talk set made_at = now() - interval '8 days'");
  const before = calls.filter((url) => url.includes("reddit.com")).length;
  const answer = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  const body = (await answer.json()) as { cached: boolean };
  assert.equal(body.cached, false);
  assert.ok(calls.filter((url) => url.includes("reddit.com")).length > before);
});
