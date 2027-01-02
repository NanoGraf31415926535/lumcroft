// The book page: Open Library descriptions and reader talk, tested against a
// real Postgres and stand-ins for Open Library, Hacker News and the free
// translation endpoint.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";
import { normalizeEditionText, sha256Hex } from "../src/translate.ts";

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
let hackerNewsAnswer: (url: URL) => Response | Promise<Response> = () => json({ hits: [] });
let googleAnswer: (url: URL) => Response | Promise<Response> = (url) =>
  json([[[`DE:${url.searchParams.get("q") ?? ""}`, url.searchParams.get("q") ?? ""]], null, "en"]);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function hnHit(
  id: string,
  story: string,
  body: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    objectID: id,
    story_title: story,
    comment_text: body,
    created_at: "2020-01-01T00:00:00Z",
    points: null,
    ...extra,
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
    if (url.startsWith("https://hn.algolia.com/")) {
      return hackerNewsAnswer(new URL(url));
    }
    if (
      url.startsWith("https://translate.googleapis.com/") ||
      url.startsWith("https://translate.google.com/") ||
      url.startsWith("https://clients5.google.com/")
    ) {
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
    "0012_clear_empty_reader_talk.sql",
    "0013_publisher.sql",
    "0014_share_codes.sql",
    "0015_notifications.sql",
    "0016_accounting.sql",
    "0017_mail.sql",
    "0018_security_hardening.sql",
    "0019_account_erasure_and_cleanup.sql",
    "0020_brand_name.sql",
    "0021_telegram.sql",
    "0022_api_mcp.sql",
    "0023_api_mcp_hardening.sql",
    "0024_schema_migrations.sql",
    "0025_author_identity.sql",
    "0026_works_editions.sql",
    "0027_ledger_foundation.sql",
    "0028_entitlements_foundation.sql",
    "0029_upload_verification.sql",
    "0030_publishing_rights.sql",
    "0031_pricing.sql",
    "0032_series_export_public.sql",
    "0033_publish_review.sql",
    "0034_simulated_payments.sql",
    "0035_statements_payouts.sql",
    "0036_reader_library.sql",
    "0037_discovery.sql",
    "0038_ai_citations.sql",
    "0039_community.sql",
    "0040_comments.sql",
    "0041_author_posts.sql",
    "0042_hardening.sql",
    "0043_donations.sql",
    "0044_funbase.sql",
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

test("M2: anonymous descriptions and reader talk have a shared daily cap", async () => {
  const capped = env({ ABOUT_DAILY_CAP: "1", TALK_DAILY_CAP: "1" });
  hackerNewsAnswer = () => json({ hits: [] });
  const aboutOne = await get("/v1/about?title=We&author=Yevgeny%20Zamyatin", {
    env: capped,
    ip: "203.0.113.81",
  });
  assert.equal(aboutOne.status, 200);
  const aboutTwo = await get("/v1/about?title=We&author=Yevgeny%20Zamyatin", {
    env: capped,
    ip: "203.0.113.82",
  });
  assert.equal(aboutTwo.status, 429);
  assert.match(((await aboutTwo.json()) as { error: string }).error, /limit for today/);

  const talkOne = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en", {
    env: capped,
    ip: "203.0.113.83",
  });
  assert.equal(talkOne.status, 200);
  const talkTwo = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en", {
    env: capped,
    ip: "203.0.113.84",
  });
  assert.equal(talkTwo.status, 429);
});

test("Hacker News comments map their fields and are kept per book and language for seven days", async () => {
  hackerNewsAnswer = (url) => {
    const query = url.searchParams.get("query") ?? "";
    if (query === "We Zamyatin") {
      return json({
        hits: [
          hnHit(
            "a1",
            "We by Zamyatin is a warning",
            "<p>It&#39;s a strange &amp; strong book.</p>",
          ),
          hnHit("a2", "Reading We for the first time", "Zamyatin's glass city is unforgettable."),
          hnHit("a3", "Zamyatin's We and 1984", "Orwell knew this book."),
        ],
      });
    }
    return json({ hits: [] });
  };
  const first = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  assert.equal(first.status, 200);
  const body = (await first.json()) as {
    posts: { title: string; subreddit: string; score: number; url: string; excerpt: string; date: string; source: string }[];
    source: string;
    cached: boolean;
  };
  assert.equal(body.source, "hacker-news");
  assert.equal(body.cached, false);
  assert.equal(body.posts.length, 3);
  assert.equal(body.posts[0]?.subreddit, "Hacker News");
  assert.equal(body.posts[0]?.score, 0);
  assert.equal(body.posts[0]?.excerpt, "It's a strange & strong book.");
  assert.equal(body.posts[0]?.date, "2020-01-01T00:00:00.000Z");
  assert.equal(body.posts[0]?.source, "hacker-news");
  assert.match(body.posts[0]?.url ?? "", /news\.ycombinator\.com\/item\?id=a1/);
  assert.ok(
    calls.some((url) => url.includes("hn.algolia.com") && url.includes("query=We%20Zamyatin")),
    "the query uses the main title and the clean surname",
  );
  assert.equal(calls.filter((url) => url.includes("reddit.com")).length, 0, "no blocked Reddit call");

  const second = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  const again = (await second.json()) as { cached: boolean; posts: unknown[]; source: string };
  assert.equal(again.cached, true);
  assert.equal(again.source, "hacker-news");
  assert.equal(again.posts.length, 3);
  assert.equal(calls.filter((url) => url.includes("hn.algolia.com")).length, 1);
});

test("a subtitle and dated author find related comments and drop unrelated ones", async () => {
  hackerNewsAnswer = (url) => {
    const query = url.searchParams.get("query") ?? "";
    if (query === "Frankenstein Shelley") {
      return json({
        hits: [
          hnHit(
            "f1",
            "Emacs users are like Terry Pratchett’s Igors",
            "Dr. Frankenstein's assistant is mentioned in the film, not in the novel.",
          ),
          hnHit(
            "f2",
            "Ask HN: Which books did you read at least twice?",
            "Frankenstein; or, The Modern Prometheus by Mary Shelley is one of them.",
          ),
        ],
      });
    }
    return json({ hits: [] });
  };
  const answer = await get(
    "/v1/reader-talk?title=Frankenstein%3B%20or%2C%20The%20modern%20Prometheus&author=Shelley%2C%20Mary%20Wollstonecraft%2C%201797-1851&lang=en",
  );
  const body = (await answer.json()) as {
    source: string;
    posts: { title: string; excerpt: string }[];
  };
  assert.equal(body.source, "hacker-news");
  assert.equal(body.posts.length, 1, "the comment without Mary Shelley is not about this book");
  assert.match(body.posts[0]?.excerpt ?? "", /Mary Shelley/);
  const queries = calls
    .filter((url) => url.includes("hn.algolia.com"))
    .map((url) => new URL(url).searchParams.get("query"));
  assert.deepEqual(queries, ["Frankenstein Shelley"]);
  assert.equal(calls.some((url) => url.includes("1797") || url.includes("Prometheus")), false);
});

test("one common word of a multi-word title does not make a comment related", async () => {
  hackerNewsAnswer = (url) => {
    const query = url.searchParams.get("query") ?? "";
    if (query === "Pride and Prejudice Austen") {
      return json({
        hits: [
          hnHit("p1", "Ask HN: cats and dogs", "A post about cats and dogs."),
          hnHit("p2", "Pride parade photos", "A post about pride in sport."),
          hnHit(
            "p3",
            "Ask HN: which book changed your mind?",
            "Pride and Prejudice by Jane Austen is still my favourite.",
          ),
        ],
      });
    }
    return json({ hits: [] });
  };
  const answer = await get(
    "/v1/reader-talk?title=Pride%20and%20Prejudice&author=Jane%20Austen&lang=en",
  );
  const body = (await answer.json()) as { source: string; posts: { url: string }[] };
  assert.equal(body.source, "hacker-news");
  assert.equal(body.posts.length, 1);
  assert.match(body.posts[0]?.url ?? "", /item\?id=p3/);
});

test("a one-word title needs the author, not another thing with the same name", async () => {
  hackerNewsAnswer = (url) => {
    const query = url.searchParams.get("query") ?? "";
    if (query === "Emma Austen") {
      return json({
        hits: [
          hnHit("e1", "How I Gave Up Alternating Current", "The Emma Mearsk is a container ship."),
          hnHit("e2", "Ask HN: which book are you reading?", "Currently Emma, by Jane Austen."),
        ],
      });
    }
    return json({ hits: [] });
  };
  const answer = await get("/v1/reader-talk?title=Emma&author=Austen%2C%20Jane%2C%201775-1817&lang=en");
  const body = (await answer.json()) as { source: string; posts: { url: string }[] };
  assert.equal(body.source, "hacker-news");
  assert.equal(body.posts.length, 1);
  assert.match(body.posts[0]?.url ?? "", /item\?id=e2/);
});

test("few posts in another language are translated and labelled", async () => {
  hackerNewsAnswer = (url) => {
    const query = url.searchParams.get("query") ?? "";
    if (query === "We Zamyatin") {
      return json({
        hits: [hnHit("1", "We by Zamyatin", "A strong book about a glass state.")],
      });
    }
    return json({ hits: [] });
  };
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

test("no posts gives a plain empty answer and is not kept", async () => {
  hackerNewsAnswer = () => json({ hits: [] });
  const answer = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  const body = (await answer.json()) as { source: string; posts: unknown[]; cached: boolean };
  assert.equal(body.source, "none");
  assert.deepEqual(body.posts, []);
  assert.equal(body.cached, false);
  const rows = await pg.query("select count(*)::int as count from reader_talk");
  assert.equal(rows.rows[0]?.count, 0, "an empty answer is not written to the cache");

  hackerNewsAnswer = (url) =>
    (url.searchParams.get("query") ?? "") === "We Zamyatin"
      ? json({
          hits: [hnHit("77", "Reading We by Zamyatin", "A strong book about a glass state.")],
        })
      : json({ hits: [] });
  const second = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  const again = (await second.json()) as { source: string; posts: unknown[]; cached: boolean };
  assert.equal(again.source, "hacker-news");
  assert.equal(again.posts.length, 1);
  assert.equal(again.cached, false, "the earlier empty look did not hide the real posts");
});

test("a provider failure gives a clear error and is not cached", async () => {
  hackerNewsAnswer = () => json({ error: "down" }, 503);
  const failed = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  assert.equal(failed.status, 502);
  const body = (await failed.json()) as { error: string };
  assert.equal(body.error, "Reader talk is not available right now.");
  const rows = await pg.query("select count(*)::int as count from reader_talk");
  assert.equal(rows.rows[0]?.count, 0, "a failed lookup is not written to the cache");

  hackerNewsAnswer = () => {
    throw new Error("upstream timeout");
  };
  const timedOut = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  assert.equal(timedOut.status, 502);
  assert.equal(
    ((await timedOut.json()) as { error: string }).error,
    "Reader talk is not available right now.",
  );
});

test("an old empty reader-talk row is a miss and the cleanup migration removes it", async () => {
  hackerNewsAnswer = (url) =>
    (url.searchParams.get("query") ?? "") === "We Zamyatin"
      ? json({
          hits: [hnHit("88", "We by Zamyatin", "A book about a glass city.")],
        })
      : json({ hits: [] });
  const hash = await sha256Hex(
    `${normalizeEditionText("We")}|${normalizeEditionText("Yevgeny Zamyatin")}|en|5`,
  );
  await pg.query(
    "insert into reader_talk (hash, title, author, lang, source, posts, translated) values ($1, $2, $3, $4, 'none', '[]'::jsonb, false)",
    [hash, "We", "Yevgeny Zamyatin", "en"],
  );
  const answer = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  const body = (await answer.json()) as { source: string; posts: unknown[]; cached: boolean };
  assert.equal(body.source, "hacker-news");
  assert.equal(body.posts.length, 1);
  assert.equal(body.cached, false, "an empty row is not served");

  await pg.query(
    "insert into reader_talk (hash, title, author, lang, source, posts, translated) values ($1, $2, $3, $4, 'none', '[]'::jsonb, false) on conflict (hash) do update set source = 'none', posts = '[]'::jsonb",
    ["poisoned-row", "We", "", "en"],
  );
  await pg.exec(await readFile(join(folder, "0012_clear_empty_reader_talk.sql"), "utf8"));
  const left = await pg.query("select count(*)::int as count from reader_talk where source = 'none' or posts = '[]'::jsonb");
  assert.equal(left.rows[0]?.count, 0, "the cleanup migration removes cached empty rows");
});

test("a wrong author falls back to the title alone and finds posts", async () => {
  hackerNewsAnswer = (url) => {
    const query = url.searchParams.get("query") ?? "";
    if (query === "We") {
      return json({
        hits: [hnHit("99", "Reading We by Zamyatin", "This book is a classic.")],
      });
    }
    return json({ hits: [] });
  };
  const answer = await get("/v1/reader-talk?title=We&author=Wrong%20Author&lang=en");
  const body = (await answer.json()) as { source: string; posts: unknown[] };
  assert.equal(body.source, "hacker-news");
  assert.equal(body.posts.length, 1);
  const queries = calls
    .filter((url) => url.includes("hn.algolia.com"))
    .map((url) => new URL(url).searchParams.get("query"));
  assert.deepEqual(queries, ["We Author", "We"]);
});

test("a book with no author finds posts by its title", async () => {
  hackerNewsAnswer = (url) => {
    const query = url.searchParams.get("query") ?? "";
    if (query === "Frankenstein") {
      return json({
        hits: [hnHit("100", "Frankenstein is still fresh", "A book worth reading.")],
      });
    }
    return json({ hits: [] });
  };
  const answer = await get("/v1/reader-talk?title=Frankenstein&author=&lang=en");
  const body = (await answer.json()) as { source: string; posts: unknown[]; cached: boolean };
  assert.equal(body.source, "hacker-news");
  assert.equal(body.posts.length, 1);
  assert.equal(body.cached, false);
  const queries = calls
    .filter((url) => url.includes("hn.algolia.com"))
    .map((url) => new URL(url).searchParams.get("query"));
  assert.deepEqual(queries, ["Frankenstein"]);
});

test("decorative quotes in the title do not stop the search", async () => {
  hackerNewsAnswer = (url) => {
    const query = url.searchParams.get("query") ?? "";
    if (query === "We Lindbergh") {
      return json({
        hits: [
          hnHit(
            "101",
            "Lindbergh and his book We",
            "Charles A. Lindbergh wrote a book called We.",
          ),
        ],
      });
    }
    return json({ hits: [] });
  };
  const answer = await get(
    "/v1/reader-talk?title=%E2%80%9CWe%E2%80%9D&author=Charles%20A.%20Lindbergh&lang=en",
  );
  const body = (await answer.json()) as { source: string; posts: unknown[] };
  assert.equal(body.source, "hacker-news");
  assert.equal(body.posts.length, 1);
});

test("a reader-talk row older than seven days is fetched again", async () => {
  hackerNewsAnswer = (url) =>
    (url.searchParams.get("query") ?? "") === "We Zamyatin"
      ? json({
          hits: [
            hnHit("a1", "We by Zamyatin", "A strong book."),
            hnHit("a2", "We by Zamyatin again", "A glass city."),
            hnHit("a3", "Zamyatin's We", "A warning."),
          ],
        })
      : json({ hits: [] });
  await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  await pg.exec("update reader_talk set made_at = now() - interval '8 days'");
  const before = calls.filter((url) => url.includes("hn.algolia.com")).length;
  const answer = await get("/v1/reader-talk?title=We&author=Yevgeny%20Zamyatin&lang=en");
  const body = (await answer.json()) as { cached: boolean };
  assert.equal(body.cached, false);
  assert.ok(calls.filter((url) => url.includes("hn.algolia.com")).length > before);
});
