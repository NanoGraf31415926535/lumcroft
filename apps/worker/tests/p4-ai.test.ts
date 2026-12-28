// P4 reading AI with citations.
//
// The tests run the real migration (including the citation cache table) and a
// stand-in provider. They check that only selected passages are sent, that an
// invented quotation is dropped, that a locked book is refused, that the cache
// key follows the passages and the question, and that a failed provider falls
// back to the second one or says honestly that none is set up.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { askCacheKey, handleAiAsk, type AiAskEnv } from "../src/ai-ask.ts";
import type { Db, Query } from "../src/db.ts";
import { applyMigrations } from "./schema.ts";

let pg: PGlite;
let db: Db;

function pgliteDb(database: PGlite): Db {
  return {
    async run(owner, queries: Query[]) {
      await database.exec("begin");
      try {
        if (owner !== null) {
          await database.query("select set_config('request.jwt.claims', $1::text, true)", [
            JSON.stringify({ sub: owner }),
          ]);
        }
        const answers: Record<string, unknown>[][] = [];
        for (const query of queries) {
          const answer = await database.query(query.text, (query.values ?? []) as never[]);
          answers.push(answer.rows as Record<string, unknown>[]);
        }
        await database.exec("commit");
        return answers;
      } catch (error) {
        await database.exec("rollback").catch(() => {});
        throw error;
      }
    },
  };
}

interface SeenCall {
  url: string;
  body: {
    messages: { role: string; content: string }[];
    model?: string;
  };
}

const realFetch = globalThis.fetch;
let calls: SeenCall[] = [];
let reply: (url: string, body: SeenCall["body"]) => Response | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function modelJson(answer: string, citations: unknown[]): Response {
  return json({
    choices: [
      {
        message: {
          content: JSON.stringify({ answer, citations }),
        },
      },
    ],
  });
}

before(async () => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://ai.test") || url.startsWith("https://fallback.test")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as SeenCall["body"];
      calls.push({ url, body });
      return reply(url, body);
    }
    return realFetch(input, init);
  }) as typeof fetch;

  pg = await PGlite.create();
  await applyMigrations(pg);
  db = pgliteDb(pg);
});

beforeEach(async () => {
  calls = [];
  reply = () =>
    modelJson("The passages say the answer.", [
      { passage: 0, chapter: 2, block: 3, quote: "very tired of sitting" },
    ]);
  await pg.exec(
    `truncate table pagefold_users, ai_ask_cache, ai_use, ai_cache cascade`,
  );
  await pg.query(
    `insert into pagefold_users (id) values ('reader_1'), ('writer_1'), ('other_1')`,
  );
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, format, file_name, file_size, file_sha256,
        file_data, price_pence, status, validation_status, published_at)
     values
       ('pb_paid', 'writer_1', 'Paid Book', 'P Writer', 'epub', 'paid.epub', 8, 'hash',
        'UEsDBA==', 1000, 'approved', 'passed', now()),
       ('pb_free', 'writer_1', 'Free Book', 'P Writer', 'epub', 'free.epub', 8, 'hash',
        'UEsDBA==', 0, 'approved', 'passed', now())`,
  );
});

after(async () => {
  globalThis.fetch = realFetch;
  await pg.close();
});

function askEnv(extra: Partial<AiAskEnv> = {}): AiAskEnv {
  return {
    AI_BASE_URL: "https://ai.test/",
    AI_MODEL: "ask-model",
    ...extra,
  };
}

const PASSAGES = [
  {
    chapter: 2,
    block: 3,
    start: 100,
    end: 160,
    text: "Alice was beginning to get very tired of sitting by her sister on the bank.",
  },
  {
    chapter: 2,
    block: 4,
    start: 200,
    end: 260,
    text: "Suddenly she came upon a little three-legged table, all made of solid glass.",
  },
];

async function ask(
  body: unknown,
  options: { env?: AiAskEnv; owner?: string | null; cors?: Record<string, string>; ip?: string } = {},
): Promise<Response> {
  const request = new Request("https://shelf.test/v1/ai/ask", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": options.ip ?? "203.0.113.9" },
    body: JSON.stringify(body),
  });
  // A different path answers null and belongs to another part of the Worker.
  if (options.owner === undefined) {
    assert.equal(await handleAiAsk(new Request("https://shelf.test/v1/ai"), "/v1/ai", askEnv(), db, null, {}), null);
  }
  const answer = await handleAiAsk(
    request,
    "/v1/ai/ask",
    options.env ?? askEnv(),
    db,
    options.owner ?? null,
    options.cors ?? {},
  );
  assert.ok(answer, "the ask address belongs to this handler");
  return answer;
}

test("P4 AI: a real quotation is kept with its place, an invented one is dropped", async () => {
  reply = () =>
    modelJson("Alice is tired while sitting with her sister.", [
      // Real words, exact range inside the first passage.
      { passage: 0, quote: "very tired of sitting" },
      // Invented words: not in any sent passage.
      { passage: 0, quote: "down the rabbit hole" },
      // A real quotation from the second passage, credited to the first.
      { passage: 0, quote: "little three-legged table" },
      // A bad passage index.
      { passage: 7, quote: "Alice was beginning" },
    ]);
  const answer = await ask({ question: "How does Alice feel?", passages: PASSAGES });
  assert.equal(answer.status, 200, await answer.clone().text());
  const body = (await answer.json()) as {
    answer: string;
    citations: { chapter: number; block: number; start: number; end: number; quote: string }[];
    dropped: number;
    cached: boolean;
    provider: string;
  };
  assert.equal(body.answer, "Alice is tired while sitting with her sister.");
  assert.equal(body.cached, false);
  assert.equal(body.provider, "primary");
  assert.equal(body.citations.length, 1);
  const citation = body.citations[0]!;
  const offset = PASSAGES[0]!.text.indexOf("very tired of sitting");
  assert.equal(citation.chapter, 2);
  assert.equal(citation.block, 3);
  assert.equal(citation.start, PASSAGES[0]!.start + offset);
  assert.equal(citation.end, citation.start + "very tired of sitting".length);
  assert.equal(citation.quote, "very tired of sitting");
  assert.equal(body.dropped, 3, "the three unreal citations are dropped and counted");
});

test("P4 AI: only the selected passages and the question leave the Worker", async () => {
  const answer = await ask({
    question: "What is on the table?",
    book_title: "Alice",
    full_text: "WHOLE BOOK SECRET ".repeat(500),
    passages: PASSAGES,
  });
  assert.equal(answer.status, 200);
  assert.equal(calls.length, 1);
  const sent = JSON.stringify(calls[0]);
  // The sent passage texts and the question are there.
  assert.ok(sent.includes("very tired of sitting"));
  assert.ok(sent.includes("three-legged table"));
  assert.ok(sent.includes("What is on the table?"));
  // The whole-book field was dropped before the provider was called.
  assert.ok(!sent.includes("WHOLE BOOK SECRET"));
  // The prompt stays small: passages and one question only.
  assert.ok(sent.length < 12_000, `provider payload stayed small (${String(sent.length)})`);

  // Too many passages, an oversized passage and an oversized selection are refused.
  const many = Array.from({ length: 9 }, () => PASSAGES[0]!);
  assert.equal((await ask({ question: "Too many?", passages: many })).status, 400);
  const huge = [{ ...PASSAGES[0]!, text: "a".repeat(2_500) }];
  assert.equal((await ask({ question: "Too big?", passages: huge })).status, 413);
  const wide = Array.from({ length: 8 }, () => ({ ...PASSAGES[0]!, text: "b".repeat(1_900) }));
  assert.equal((await ask({ question: "Too wide?", passages: wide })).status, 413);
  assert.equal((await ask({ question: "", passages: PASSAGES })).status, 400);
  assert.equal((await ask({ question: "No passages?", passages: [] })).status, 400);
  assert.equal(calls.length, 1, "refused asks never reached a provider");
});

test("P4 AI: a locked book is refused, an owner or a free book is allowed", async () => {
  const question = "What happens by the bank?";

  // Paid book, signed-out visitor: refused before any provider call.
  const anonymous = await ask({ book_id: "pb_paid", question, passages: PASSAGES });
  assert.equal(anonymous.status, 403);
  assert.equal(calls.length, 0);

  // Paid book, signed-in reader with no right: refused.
  const locked = await ask({ book_id: "pub-pb_paid", question, passages: PASSAGES }, { owner: "reader_1" });
  assert.equal(locked.status, 403);
  assert.equal(calls.length, 0);

  // A shelf path for the paid book is the same locked book.
  const lockedPath = await ask(
    { book_id: "store:pub-pb_paid.epub", question, passages: PASSAGES },
    { owner: "other_1" },
  );
  assert.equal(lockedPath.status, 403);
  assert.equal(calls.length, 0);

  // The owner of the book is allowed.
  const owner = await ask({ book_id: "pb_paid", question, passages: PASSAGES }, { owner: "writer_1" });
  assert.equal(owner.status, 200, await owner.clone().text());

  // A live gift unlocks the book for another reader.
  await pg.query(
    "select pagefold_entitlement_grant('reader_1', 'pb_paid', 'gift', null, 'live')",
  );
  const gifted = await ask({ book_id: "pb_paid", question, passages: PASSAGES }, { owner: "reader_1" });
  assert.equal(gifted.status, 200, await gifted.clone().text());

  // A free approved book is open to a signed-out reader.
  const free = await ask({ book_id: "pb_free", question, passages: PASSAGES });
  assert.equal(free.status, 200, await free.clone().text());

  // An unknown publisher id is missing; a bundled public-domain id is not locked.
  const missing = await ask({ book_id: "pub-pb_nope", question, passages: PASSAGES });
  assert.equal(missing.status, 404);
  const bundled = await ask({ book_id: "store:pg1342.epub", question, passages: PASSAGES });
  assert.equal(bundled.status, 200, await bundled.clone().text());
});

test("P4 AI: the cache key follows the question, the passages, the ranges and the book", async () => {
  const question = "How does Alice feel?";
  const first = await ask({ book_id: "pb_free", question, passages: PASSAGES });
  assert.equal(first.status, 200);
  assert.equal(((await first.json()) as { cached: boolean }).cached, false);
  assert.equal(calls.length, 1);

  // The same ask is answered from the cache.
  const again = await ask({ book_id: "pb_free", question, passages: PASSAGES });
  const kept = (await again.json()) as { cached: boolean; provider: string; citations: unknown[] };
  assert.equal(kept.cached, true);
  assert.equal(kept.provider, "cache");
  assert.equal(kept.citations.length, 1);
  assert.equal(calls.length, 1, "the provider was not called twice");

  // A changed question makes a new key.
  const otherQuestion = await ask({ book_id: "pb_free", question: "What is on the table?", passages: PASSAGES });
  assert.equal(((await otherQuestion.json()) as { cached: boolean }).cached, false);
  assert.equal(calls.length, 2);

  // A changed passage text makes a new key.
  const changedText = PASSAGES.map((passage, index) =>
    index === 0 ? { ...passage, text: `${passage.text} And then she saw a rabbit.` } : passage,
  );
  const otherText = await ask({ book_id: "pb_free", question, passages: changedText });
  assert.equal(((await otherText.json()) as { cached: boolean }).cached, false);
  assert.equal(calls.length, 3);

  // A changed range with the same text makes a new key.
  const changedRange = PASSAGES.map((passage, index) =>
    index === 1 ? { ...passage, start: passage.start + 1, end: passage.end + 1 } : passage,
  );
  const otherRange = await ask({ book_id: "pb_free", question, passages: changedRange });
  assert.equal(((await otherRange.json()) as { cached: boolean }).cached, false);
  assert.equal(calls.length, 4);

  // A changed edition makes a new key; the helper shows the same rule directly.
  const base = await askCacheKey({ bookId: "pb_free", question, passages: PASSAGES, model: "ask-model" });
  const otherEdition = await askCacheKey({ bookId: "pb_other", question, passages: PASSAGES, model: "ask-model" });
  const otherModel = await askCacheKey({ bookId: "pb_free", question, passages: PASSAGES, model: "other-model" });
  assert.notEqual(base, otherEdition);
  assert.notEqual(base, otherModel);
  assert.match(base, /^[0-9a-f]{64}$/);
});

test("P4 AI: a failed provider falls back, and no provider answers honestly", async () => {
  const question = "How does Alice feel?";
  const both = askEnv({ AI_FALLBACK_URL: "https://fallback.test/", AI_FALLBACK_MODEL: "fallback-model" });

  // Primary returns an error, fallback answers.
  reply = (url) =>
    url.startsWith("https://fallback.test")
      ? modelJson("The fallback answered.", [{ passage: 0, quote: "sitting by her sister" }])
      : json({ error: "overloaded" }, 503);
  const fallen = await ask({ question, passages: PASSAGES }, { env: both });
  assert.equal(fallen.status, 200, await fallen.clone().text());
  const fallenBody = (await fallen.json()) as {
    provider: string;
    answer: string;
    citations: { quote: string }[];
  };
  assert.equal(fallenBody.provider, "fallback");
  assert.equal(fallenBody.answer, "The fallback answered.");
  assert.equal(fallenBody.citations[0]?.quote, "sitting by her sister");
  assert.deepEqual(
    calls.map((call) => call.url),
    ["https://ai.test/", "https://fallback.test/"],
  );
  assert.equal(calls[1]?.body.model, "fallback-model");

  // Primary throws (network failure), fallback answers with another question.
  calls = [];
  reply = () => {
    throw new Error("no route to host");
  };
  const thrown = await ask({ question: "Another question?", passages: PASSAGES }, { env: both });
  assert.equal(thrown.status, 502);
  const thrownBody = (await thrown.json()) as { error: string; tried: string[] };
  assert.equal(thrownBody.error, "The AI helper did not answer. Try again in a moment.");
  assert.deepEqual(thrownBody.tried, ["primary", "fallback"]);

  // Both fail: one plain 502, never a made-up answer.
  calls = [];
  reply = (url) => (url.startsWith("https://ai.test") ? json({ error: "busy" }, 429) : json({ error: "down" }, 500));
  const failed = await ask({ question: "Third question?", passages: PASSAGES }, { env: both });
  assert.equal(failed.status, 502);
  assert.equal(((await failed.json()) as { error: string }).error, "The AI helper did not answer. Try again in a moment.");
  assert.equal(calls.length, 2);

  // No provider at all: honest 503, no provider call and no cache write.
  calls = [];
  const none = await ask(
    { question: "Who is Alice?", passages: PASSAGES },
    { env: {} },
  );
  assert.equal(none.status, 503);
  const noneBody = (await none.json()) as { error: string; configured: boolean };
  assert.equal(noneBody.configured, false);
  assert.match(noneBody.error, /not set up|No AI provider is configured/);
  assert.equal(calls.length, 0);
});

test("P4 AI: ask counts in shared Postgres limits, not one isolate map", async () => {
  reply = () => modelJson("Alice sits by the bank.", [{ passage: 0, quote: "sitting by her sister" }]);
  const tight = askEnv({
    AI_ASK_RATE_PER_MINUTE: "2",
    AI_ASK_RATE_PER_HOUR: "100",
    AI_ASK_DAILY_CAP: "100",
  });
  const ip = "203.0.113.44";
  assert.equal((await ask({ question: "One?", passages: PASSAGES }, { env: tight, ip })).status, 200);
  assert.equal((await ask({ question: "Two?", passages: PASSAGES }, { env: tight, ip })).status, 200);
  const third = await ask({ question: "Three?", passages: PASSAGES }, { env: tight, ip });
  assert.equal(third.status, 429);
  assert.equal(calls.length, 2, "the refused ask never reached a provider");
  const counted = await pg.query<{ total: number }>(
    "select coalesce(sum(used), 0)::int as total from ai_use where bucket like 'ai_ask:minute:%'",
  );
  assert.equal(Number(counted.rows[0]?.total), 2, "the count is kept in the shared table");

  await pg.query("delete from ai_use");
  const daily = askEnv({
    AI_ASK_RATE_PER_MINUTE: "100",
    AI_ASK_RATE_PER_HOUR: "100",
    AI_ASK_DAILY_CAP: "1",
  });
  assert.equal((await ask({ question: "First today?", passages: PASSAGES }, { env: daily })).status, 200);
  const capped = await ask({ question: "Second today?", passages: PASSAGES }, { env: daily });
  assert.equal(capped.status, 429);
  assert.match(((await capped.json()) as { error: string }).error, /limit for today/);
});
