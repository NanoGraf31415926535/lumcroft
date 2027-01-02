// The AI helper, tested against a real Postgres and a stand-in AI service.
//
// The database is PGlite with the same migrations a Neon database runs, so the
// rate limit and the cache are the real SQL. The AI service is a function in
// this file, so every answer shape, every error and every timeout can be
// checked without a network or a key.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import { bullets, splitParts } from "../src/ai.ts";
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
/// The answers the stand-in AI service gives, and the calls it saw.
let calls: {
  url: string;
  body: { messages: { role: string; content: string }[]; model?: string };
  headers: Record<string, string>;
}[] = [];
let reply: (body: unknown) => Response | Promise<Response> = () => json({ text: "- one\n- two\n- three" });

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

before(async () => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://ai.test")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages: { role: string; content: string }[];
        model?: string;
      };
      calls.push({ url, body, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      return reply(body);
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
  reply = () => json({ text: "- one\n- two\n- three" });
  await pg.exec("delete from ai_use; delete from ai_cache;");
});

after(async () => {
  globalThis.fetch = realFetch;
  await pg.close();
});

const env = (extra: Partial<ApiEnv> = {}): ApiEnv => ({
  AI_BASE_URL: "https://ai.test/",
  AI_MODEL: "test-model",
  AI_RATE_PER_HOUR: "40",
  AI_RATE_PER_MINUTE: "6",
  ...extra,
});

async function ask(
  body: unknown,
  options: { env?: ApiEnv; ip?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "cf-connecting-ip": options.ip ?? "203.0.113.7",
    ...(options.headers ?? {}),
  };
  const request = new Request("https://shelf.test/v1/ai", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const answer = await handleApi(request, options.env ?? env(), async () => db);
  assert.ok(answer, "the AI address belongs to the API");
  return answer;
}

test("a chapter is summed up in three bullets, and the answer is cached", async () => {
  const chapter = "Alice was beginning to get very tired of sitting by her sister. ".repeat(20);
  const first = await ask({ task: "summarise", book: "Alice", chapterTitle: "Down the rabbit hole", text: chapter });
  assert.equal(first.status, 200);
  const body = (await first.json()) as { text: string; cached: boolean };
  assert.equal(body.cached, false);
  assert.equal(body.text, "- one\n- two\n- three");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.body.model, "test-model");
  assert.match(calls[0]?.body.messages[0]?.content ?? "", /three short bullets/);

  const second = await ask({ task: "summarise", book: "Alice", chapterTitle: "Down the rabbit hole", text: chapter });
  const again = (await second.json()) as { text: string; cached: boolean };
  assert.equal(again.cached, true);
  assert.equal(calls.length, 1, "the cache answered, the service was not asked twice");
});

test("the AI proxy receives the shared secret and the visitor key", async () => {
  reply = () => json({ text: "One sentence." });
  const answer = await ask(
    { task: "explain", text: "The wind rose." },
    { env: env({ AI_PROXY_SECRET: "shared-secret-for-tests" }), ip: "203.0.113.77" },
  );
  assert.equal(answer.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.headers.authorization, "Bearer shared-secret-for-tests");
  assert.ok(calls[0]?.headers["x-pagefold-client-ip"], "the proxy gets a visitor key for its per-IP limit");
});

test("a long chapter is cut into parts and every part is read", async () => {
  const long = "The house was quiet and the rain went on. ".repeat(400);
  reply = () => json({ text: "A note about this part." });
  const answer = await ask({ task: "recap", book: "A book", chapterTitle: "Three", text: long });
  assert.equal(answer.status, 200);
  // Every part is a note, and the last call turns the notes into the recap.
  assert.ok(calls.length > 2, `expected several calls, saw ${String(calls.length)}`);
  const last = calls[calls.length - 1];
  assert.match(last?.body.messages[0]?.content ?? "", /what has happened so far/);
});

test("the limit answers a plain sentence, and the next question is allowed later", async () => {
  const tight = env({ AI_RATE_PER_MINUTE: "2", AI_RATE_PER_HOUR: "100" });
  reply = () => json({ text: "One sentence." });
  assert.equal((await ask({ task: "explain", text: "The wind rose." }, { env: tight })).status, 200);
  assert.equal((await ask({ task: "explain", text: "The wind rose." }, { env: tight })).status, 200);
  const third = await ask({ task: "explain", text: "The wind rose." }, { env: tight });
  assert.equal(third.status, 429);
  const body = (await third.json()) as { error: string };
  assert.equal(body.error, "You have asked the AI a lot in a short time. Try again in a few minutes.");
});

test("H1: the proxy client address gives each visitor a separate AI counter", async () => {
  const proxied = env({
    PAGEFOLD_PROXY_SECRET: "proxy-secret-for-ai-test",
    AI_RATE_PER_MINUTE: "2",
    AI_RATE_PER_HOUR: "100",
  });
  const via = (ip: string) => ({
    "x-pagefold-proxy": "proxy-secret-for-ai-test",
    "x-pagefold-client-ip": ip,
  });
  reply = () => json({ text: "One sentence." });
  assert.equal((await ask({ task: "explain", text: "One." }, { env: proxied, ip: "10.0.0.9", headers: via("203.0.113.31") })).status, 200);
  assert.equal((await ask({ task: "explain", text: "Two." }, { env: proxied, ip: "10.0.0.9", headers: via("203.0.113.31") })).status, 200);
  const third = await ask({ task: "explain", text: "Three." }, { env: proxied, ip: "10.0.0.9", headers: via("203.0.113.31") });
  assert.equal(third.status, 429);

  const other = await ask({ task: "explain", text: "Four." }, { env: proxied, ip: "10.0.0.9", headers: via("203.0.113.32") });
  assert.equal(other.status, 200, "another proxied visitor is not blocked");

  // A forged client IP header without the proof is ignored; the real address counts.
  const forged = await ask(
    { task: "explain", text: "Five." },
    { env: proxied, ip: "203.0.113.33", headers: { "x-pagefold-client-ip": "203.0.113.31" } },
  );
  assert.equal(forged.status, 200);
});

test("an AI service that is down gives one plain sentence", async () => {
  reply = () => json({ error: "overloaded" }, 503);
  const down = await ask({ task: "explain", text: "The wind rose." });
  assert.equal(down.status, 502);
  const body = (await down.json()) as { error: string };
  assert.equal(body.error, "The AI helper answered with an error. Try again in a moment.");

  reply = () => {
    throw new Error("no route to host");
  };
  const unreachable = await ask({ task: "explain", text: "The wind rose." });
  assert.equal(unreachable.status, 502);
  assert.match(((await unreachable.json()) as { error: string }).error, /could not be reached/);
});

test("a find names a chapter of the book and the words to look for", async () => {
  reply = () => json({ text: "{\"chapter\": 2, \"quote\": \"the grin stayed behind\"}" });
  const answer = await ask({
    task: "find",
    query: "where the cat disappears",
    chapters: [
      { number: 1, title: "Down the rabbit hole", excerpt: "Alice was tired." },
      { number: 2, title: "The pool of tears", excerpt: "The cat smiled." },
    ],
  });
  assert.equal(answer.status, 200);
  const body = (await answer.json()) as { chapter: number; quote: string };
  assert.equal(body.chapter, 2);
  assert.equal(body.quote, "the grin stayed behind");
});

test("a find that names a chapter not in the book is refused", async () => {
  reply = () => json({ text: "{\"chapter\": 9, \"quote\": \"somewhere\"}" });
  const answer = await ask({
    task: "find",
    query: "the cat",
    chapters: [{ number: 1, title: "Down the rabbit hole", excerpt: "Alice was tired." }],
  });
  assert.equal(answer.status, 502);
  assert.match(((await answer.json()) as { error: string }).error, /not in this book/);
});

test("an unknown task and an empty text say what to do", async () => {
  assert.equal((await ask({ task: "write my essay" })).status, 400);
  assert.equal((await ask({ task: "explain", text: "   " })).status, 400);
  assert.equal((await ask({ task: "translate", text: "Hello", language: "" })).status, 400);
});

test("without an address the helper says it is not set up", async () => {
  const answer = await ask({ task: "explain", text: "Hello." }, { env: env({ AI_BASE_URL: "" }) });
  assert.equal(answer.status, 503);
  assert.match(((await answer.json()) as { error: string }).error, /not set up/);
});

test("a chapter is cut at a paragraph, never in the middle of a word", () => {
  const paragraph = "A short sentence about the river. ";
  const parts = splitParts(paragraph.repeat(200), 500);
  assert.ok(parts.length > 2);
  for (const part of parts) {
    assert.ok(part.length <= 500, "no part is over the size");
    assert.ok(!part.startsWith(" "));
    assert.ok(part.endsWith("."), "a part ends on a sentence");
  }
});

test("three bullets come out of any shape the model writes", () => {
  assert.equal(bullets("1. One\n2. Two\n3. Three\n4. Four"), "- One\n- Two\n- Three");
  assert.equal(bullets("- A\n* B\n• C"), "- A\n- B\n- C");
  assert.throws(() => bullets("   "), /no words/);
});

test("G: an empty model answer or a rate answer gets one more try, then works", async () => {
  let tries = 0;
  reply = () => {
    tries += 1;
    return tries === 1
      ? json({ error: "Empty response from model" })
      : json({ text: "The second try worked." });
  };
  const answer = await ask({ task: "explain", text: "The wind rose." });
  assert.equal(answer.status, 200);
  assert.equal(((await answer.json()) as { text: string }).text, "The second try worked.");
  assert.equal(calls.length, 2, "the model was asked exactly twice");

  calls = [];
  tries = 0;
  reply = () => {
    tries += 1;
    return tries === 1 ? json({ error: "rate limit reached" }, 429) : json({ text: "The second try worked." });
  };
  const again = await ask({ task: "explain", text: "The rain fell." });
  assert.equal(again.status, 200);
  assert.equal(calls.length, 2);

  // Two bad answers in a row still give one plain sentence, not a stack trace.
  calls = [];
  reply = () => json({ error: "Empty response from model" });
  const twice = await ask({ task: "explain", text: "The sun set." });
  assert.equal(twice.status, 502);
  assert.equal(calls.length, 2, "the retry happens once, not for ever");
  assert.equal(
    ((await twice.json()) as { error: string }).error,
    "The AI helper answered with no words. Try again in a moment.",
  );
});

test("G: the hard daily cap counts every visitor together in Postgres", async () => {
  const capped = env({ AI_DAILY_CAP: "2", AI_RATE_PER_MINUTE: "100", AI_RATE_PER_HOUR: "100" });
  reply = () => json({ text: "One sentence." });
  const first = await ask({ task: "explain", text: "The first wind rose." }, { env: capped, ip: "203.0.113.21" });
  assert.equal(first.status, 200);
  const second = await ask({ task: "explain", text: "The second wind rose." }, { env: capped, ip: "203.0.113.22" });
  assert.equal(second.status, 200);
  // Another visitor, a fresh minute and hour: the daily cap still stops the third.
  const third = await ask({ task: "explain", text: "The third wind rose." }, { env: capped, ip: "203.0.113.23" });
  assert.equal(third.status, 429);
  assert.equal(
    ((await third.json()) as { error: string }).error,
    "The AI helper has reached its limit for today. Try again tomorrow.",
  );
  const day = await pg.query("select used from ai_use where bucket = 'day'");
  assert.equal(Number(day.rows[0]?.used), 3);
});

test("AI use keeps one daily row per task with calls and tokens for the stats", async () => {
  reply = () => json({ text: "- one\n- two\n- three", usage: { total_tokens: 321 } });
  const first = await ask({
    task: "summarise",
    book: "The Wind",
    chapterTitle: "One",
    text: "The wind rose over the empty field and the trees bent together.",
  });
  assert.equal(first.status, 200);
  const rows = await pg.query<{ bucket: string; used: number; task: string; tokens: string }>(
    "select bucket, used, task, tokens from ai_use where bucket = 'task:summarise'",
  );
  assert.equal(rows.rows.length, 1);
  assert.equal(Number(rows.rows[0]?.used), 1);
  assert.equal(rows.rows[0]?.task, "summarise");
  assert.equal(Number(rows.rows[0]?.tokens), 321, "the service's own usage is kept");

  // The proxy answers words only, so the tokens are estimated from the text.
  calls = [];
  reply = () => json({ text: "A short answer." });
  const second = await ask({ task: "explain", text: "The rain fell on the quiet street." });
  assert.equal(second.status, 200);
  const fallback = await pg.query<{ used: number; tokens: string }>(
    "select used, tokens from ai_use where bucket = 'task:explain'",
  );
  assert.equal(Number(fallback.rows[0]?.used), 1);
  const chars =
    calls[0]!.body.messages.reduce((total, message) => total + message.content.length, 0) +
    "A short answer.".length;
  assert.equal(Number(fallback.rows[0]?.tokens), Math.ceil(chars / 4));

  const sum = await pg.query<{ used: number; tokens: string }>(
    "select sum(used)::int as used, sum(tokens)::bigint as tokens from ai_use where bucket like 'task:%'",
  );
  assert.equal(Number(sum.rows[0]?.used), 2);
  assert.equal(Number(sum.rows[0]?.tokens), 321 + Math.ceil(chars / 4));
});

test("a refused task payload does not spend the visitor or daily AI quota", async () => {
  const tight = env({ AI_DAILY_CAP: "1", AI_RATE_PER_MINUTE: "100", AI_RATE_PER_HOUR: "100" });
  reply = () => json({ text: "One sentence." });
  const empty = await ask({ task: "explain", text: "   " }, { env: tight, ip: "203.0.113.24" });
  assert.equal(empty.status, 400);
  const emptyChapter = await ask({ task: "summarise", text: "  " }, { env: tight, ip: "203.0.113.24" });
  assert.equal(emptyChapter.status, 400);
  assert.equal(calls.length, 0);

  // The one allowed question for the day is still there for a valid request.
  const valid = await ask({ task: "explain", text: "The wind rose." }, { env: tight, ip: "203.0.113.24" });
  assert.equal(valid.status, 200);
  assert.equal(calls.length, 1);
  const next = await ask({ task: "explain", text: "The rain fell." }, { env: tight, ip: "203.0.113.25" });
  assert.equal(next.status, 429);
});

test("a chunked AI body over the cap is refused before it is read whole", async () => {
  const chunk = new TextEncoder().encode("x".repeat(65_536));
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let index = 0; index < 40; index += 1) controller.enqueue(chunk);
      controller.close();
    },
  });
  const request = new Request("https://shelf.test/v1/ai", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.26" },
    body,
    duplex: "half",
  } as RequestInit);
  const answer = await handleApi(request, env(), async () => db);
  assert.equal(answer?.status, 413);
  assert.equal(calls.length, 0);
});
