// Book translation and edition counts, tested against a real Postgres and
// stand-ins for the free Google endpoint and Open Library.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import { chunkText, parseGoogleTranslation, translationHash } from "../src/translate.ts";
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
let googleCalls: string[] = [];
let myMemoryCalls: string[] = [];
let editionCalls: string[] = [];
let googleAnswer: (url: URL) => Response | Promise<Response> = (url) => {
  const q = url.searchParams.get("q") ?? "";
  return json([[["DE:" + q, q, null, null, 10]], null, "en"]);
};
let myMemoryAnswer: (url: URL) => Response | Promise<Response> = (url) => {
  const q = url.searchParams.get("q") ?? "";
  return json({
    responseData: { translatedText: `MM:${q}`, detectedLanguage: "en" },
    responseStatus: 200,
    quotaFinished: false,
  });
};
let searchAnswer: () => Response | Promise<Response> = () =>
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
let editionsAnswer: () => Response | Promise<Response> = () =>
  json({
    entries: [
      { languages: [{ key: "/languages/eng" }] },
      { languages: [{ key: "/languages/ger" }] },
      { languages: [{ key: "/languages/ger" }, { key: "/languages/eng" }] },
    ],
  });

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

before(async () => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (
      url.startsWith("https://translate.googleapis.com/") ||
      url.startsWith("https://translate.google.com/") ||
      url.startsWith("https://clients5.google.com/")
    ) {
      googleCalls.push(url);
      return googleAnswer(new URL(url));
    }
    if (url.startsWith("https://api.mymemory.translated.net/")) {
      myMemoryCalls.push(url);
      return myMemoryAnswer(new URL(url));
    }
    if (url.startsWith("https://openlibrary.org/")) {
      editionCalls.push(url);
      if (url.includes("/search.json")) {
        return searchAnswer();
      }
      if (url.includes("/editions.json")) {
        return editionsAnswer();
      }
    }
    return realFetch(input, init);
  }) as typeof fetch;

  pg = await PGlite.create();
  const files = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) {
    await pg.exec(await readFile(join(folder, name), "utf8"));
  }
  db = pgliteDb(pg);
});

beforeEach(async () => {
  googleCalls = [];
  myMemoryCalls = [];
  editionCalls = [];
  googleAnswer = (url) => {
    const q = url.searchParams.get("q") ?? "";
    return json([[["DE:" + q, q, null, null, 10]], null, "en"]);
  };
  myMemoryAnswer = (url) => {
    const q = url.searchParams.get("q") ?? "";
    return json({
      responseData: { translatedText: `MM:${q}`, detectedLanguage: "en" },
      responseStatus: 200,
      quotaFinished: false,
    });
  };
  await pg.exec("delete from translations; delete from edition_counts; delete from ai_use;");
});

after(async () => {
  globalThis.fetch = realFetch;
  await pg.close();
});

const env = (extra: Partial<ApiEnv> = {}): ApiEnv => ({
  TRANSLATE_RATE_PER_MINUTE: "1000",
  TRANSLATE_RATE_PER_HOUR: "10000",
  EDITIONS_RATE_PER_MINUTE: "1000",
  EDITIONS_RATE_PER_HOUR: "10000",
  ...extra,
});

async function translate(
  body: unknown,
  options: { env?: ApiEnv; ip?: string } = {},
): Promise<Response> {
  const request = new Request("https://shelf.test/v1/translate", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "cf-connecting-ip": options.ip ?? "203.0.113.10",
    },
    body: JSON.stringify(body),
  });
  const answer = await handleApi(request, options.env ?? env(), async () => db);
  assert.ok(answer, "the translate address belongs to the API");
  return answer;
}

async function editions(
  query: string,
  options: { env?: ApiEnv; ip?: string } = {},
): Promise<Response> {
  const request = new Request(`https://shelf.test/v1/editions?${query}`, {
    method: "GET",
    headers: { "cf-connecting-ip": options.ip ?? "203.0.113.11" },
  });
  const answer = await handleApi(request, options.env ?? env(), async () => db);
  assert.ok(answer, "the editions address belongs to the API");
  return answer;
}

test("a paragraph is translated once and the second call is a cache hit", async () => {
  googleAnswer = (url) => {
    const q = url.searchParams.get("q") ?? "";
    return json([[["Hallo ", "Hello "], ["Welt", "world"]], null, "en"]);
  };
  const first = await translate({
    texts: ["Hello world"],
    source: "auto",
    target: "de",
  });
  assert.equal(first.status, 200);
  const firstBody = (await first.json()) as {
    texts: string[];
    detected: string;
    cached: boolean;
    hits: number;
    total: number;
  };
  assert.deepEqual(firstBody.texts, ["Hallo Welt"]);
  assert.equal(firstBody.detected, "en");
  assert.equal(firstBody.cached, false);
  assert.equal(firstBody.hits, 0);
  assert.equal(firstBody.total, 1);
  assert.equal(googleCalls.length, 1);
  const called = new URL(googleCalls[0] ?? "");
  assert.equal(called.searchParams.get("tl"), "de");
  assert.equal(called.searchParams.get("sl"), "auto");
  assert.equal(called.searchParams.get("q"), "Hello world");

  const hash = await translationHash("Hello world", "auto", "de");
  const rows = await pg.query("select source_lang, target_lang, translated, detected from translations where hash = $1", [hash]);
  assert.equal(rows.rows.length, 1);
  assert.equal((rows.rows[0] as { translated: string }).translated, "Hallo Welt");
  assert.equal((rows.rows[0] as { target_lang: string }).target_lang, "de");

  const second = await translate({ texts: ["Hello world"], source: "auto", target: "de" });
  const again = (await second.json()) as { texts: string[]; cached: boolean; hits: number };
  assert.equal(again.cached, true);
  assert.equal(again.hits, 1);
  assert.deepEqual(again.texts, ["Hallo Welt"]);
  assert.equal(googleCalls.length, 1, "the cache answered, the free endpoint was not asked twice");
});

test("a long paragraph is split into chunks of about 1500 characters and joined", async () => {
  googleAnswer = (url) => {
    const q = url.searchParams.get("q") ?? "";
    return json([[["[" + q.toUpperCase() + "]"]], null, "en"]);
  };
  const long = "The house was quiet and the rain went on. ".repeat(120).trim();
  assert.ok(long.length > 3000);
  const chunks = chunkText(long);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 1500, `chunk is ${String(chunk.length)} characters`);
  }
  const answer = await translate({ texts: [long], source: "auto", target: "de" });
  assert.equal(answer.status, 200);
  const body = (await answer.json()) as { texts: string[]; detected: string };
  assert.equal(googleCalls.length, chunks.length);
  assert.equal(body.texts[0], chunks.map((chunk) => `[${chunk.toUpperCase()}]`).join(" "));
  assert.equal(body.detected, "en");
});

test("a request with no texts or a bad language code is refused plainly", async () => {
  const empty = await translate({ texts: [], target: "de" });
  assert.equal(empty.status, 400);
  const noTarget = await translate({ texts: ["Hello"], target: "" });
  assert.equal(noTarget.status, 400);
  const badTarget = await translate({ texts: ["Hello"], target: "not a code!" });
  assert.equal(badTarget.status, 400);
  const noList = await translate({ texts: "Hello", target: "de" });
  assert.equal(noList.status, 400);
  assert.equal(googleCalls.length, 0);
});

test("a refused free endpoint is tried again and then answered", async () => {
  let tries = 0;
  googleAnswer = (url) => {
    tries += 1;
    if (tries === 1) {
      return json({ error: "busy" }, 429);
    }
    const q = url.searchParams.get("q") ?? "";
    return json([[[`DE:${q}`, q]], null, "en"]);
  };
  const answer = await translate({ texts: ["A retried sentence."], target: "de" });
  assert.equal(answer.status, 200);
  const body = (await answer.json()) as { texts: string[] };
  assert.deepEqual(body.texts, ["DE:A retried sentence."]);
  assert.equal(googleCalls.length, 2);
  assert.equal(myMemoryCalls.length, 0);
});

test("when Google refuses, MyMemory answers and the answer is cached", async () => {
  googleAnswer = () => json({ error: "busy" }, 429);
  const first = await translate({ texts: ["A fallback sentence."], target: "de" });
  assert.equal(first.status, 200);
  const body = (await first.json()) as { texts: string[]; cached: boolean; detected: string };
  assert.deepEqual(body.texts, ["MM:A fallback sentence."]);
  assert.equal(body.detected, "en");
  assert.equal(body.cached, false);
  assert.equal(googleCalls.length, 8);
  assert.equal(myMemoryCalls.length, 1);
  assert.ok((myMemoryCalls[0] ?? "").includes("langpair=autodetect%7Cde"));

  const second = await translate({ texts: ["A fallback sentence."], target: "de" });
  const again = (await second.json()) as { texts: string[]; cached: boolean };
  assert.equal(again.cached, true);
  assert.deepEqual(again.texts, ["MM:A fallback sentence."]);
  assert.equal(googleCalls.length, 8, "the second call was answered by the cache");
  assert.equal(myMemoryCalls.length, 1);
});

test("both free endpoints being down gives a plain 502", async () => {
  googleAnswer = () => json({ error: "down" }, 500);
  myMemoryAnswer = () => json({ error: "down" }, 500);
  const answer = await translate({ texts: ["A new unique sentence."], target: "de" });
  assert.equal(answer.status, 502);
  const body = (await answer.json()) as { error: string };
  assert.equal(body.error, "Translation is not available right now.");
  assert.equal(googleCalls.length, 8);
  assert.equal(myMemoryCalls.length, 1);
});

test("M2: a request that carries too much text at once is refused", async () => {
  const answer = await translate({
    texts: Array.from({ length: 7 }, () => "a".repeat(20_000)),
    target: "de",
  });
  assert.equal(answer.status, 413);
  assert.match(((await answer.json()) as { error: string }).error, /too much text/);
  assert.equal(googleCalls.length, 0);
});

test("M2: anonymous translate, editions and about have a shared daily cap", async () => {
  const capped = env({ TRANSLATE_DAILY_CAP: "1", EDITIONS_DAILY_CAP: "1" });
  googleAnswer = () => json([[["eins"]], null, "en"]);
  const first = await translate({ texts: ["One"], target: "de" }, { env: capped, ip: "203.0.113.71" });
  assert.equal(first.status, 200);
  const second = await translate({ texts: ["Two"], target: "de" }, { env: capped, ip: "203.0.113.72" });
  assert.equal(second.status, 429);
  assert.match(((await second.json()) as { error: string }).error, /limit for today/);

  const firstEdition = await editions("title=Daily%20Cap%20Book&author=No%20Author", { env: capped, ip: "203.0.113.73" });
  assert.equal(firstEdition.status, 200);
  const secondEdition = await editions("title=Daily%20Cap%20Book&author=No%20Author", { env: capped, ip: "203.0.113.74" });
  assert.equal(secondEdition.status, 429);
});

test("the per-IP limit answers 429 after the allowed calls", async () => {
  const tight = env({ TRANSLATE_RATE_PER_MINUTE: "1", TRANSLATE_RATE_PER_HOUR: "100" });
  googleAnswer = () => json([[["eins"]], null, "en"]);
  const ip = "203.0.113.55";
  assert.equal((await translate({ texts: ["One"], target: "de" }, { env: tight, ip })).status, 200);
  const second = await translate({ texts: ["Two"], target: "de" }, { env: tight, ip });
  assert.equal(second.status, 429);
  const body = (await second.json()) as { error: string };
  assert.match(body.error, /a lot in a short time/);
});

test("several small paragraphs are translated in one batch request", async () => {
  googleAnswer = (url) => {
    const qs = url.searchParams.getAll("q");
    if (url.pathname.endsWith("/translate_a/t") && qs.length > 1) {
      return json(qs.map((q) => [`B:${q}`, "en"]));
    }
    const q = url.searchParams.get("q") ?? "";
    return json([[[`DE:${q}`, q]], null, "en"]);
  };
  const answer = await translate({
    texts: ["First batch probe.", "Second batch probe.", "Third batch probe."],
    target: "de",
  });
  assert.equal(answer.status, 200);
  const body = (await answer.json()) as { texts: string[] };
  assert.deepEqual(body.texts, [
    "B:First batch probe.",
    "B:Second batch probe.",
    "B:Third batch probe.",
  ]);
  assert.equal(googleCalls.length, 1);
  assert.ok((googleCalls[0] ?? "").startsWith("https://clients5.google.com/translate_a/t"));
});

test("parseGoogleTranslation reads segments and the detected language", () => {
  const answer = parseGoogleTranslation([
    [["Hallo ", "Hello ", null, null, 10], ["Welt", "world", null, null, 10]],
    null,
    "en",
  ]);
  assert.equal(answer.text, "Hallo Welt");
  assert.equal(answer.detected, "en");
});

test("parseGoogleTranslation reads the translate_a/t pair shape", () => {
  const answer = parseGoogleTranslation([["Hallo Welt", "en"]]);
  assert.equal(answer.text, "Hallo Welt");
  assert.equal(answer.detected, "en");
});

test("parseGoogleTranslation reads the flat named-source shape", () => {
  const answer = parseGoogleTranslation(["Hallo Welt"]);
  assert.equal(answer.text, "Hallo Welt");
  assert.equal(answer.detected, "");
  assert.equal(parseGoogleTranslation(["Hallo Welt", "en"]).detected, "en");
});

test("a named source batch reads a flat list of translated strings", async () => {
  googleAnswer = (url) => {
    const qs = url.searchParams.getAll("q");
    if (qs.length > 1) {
      return json(qs.map((q) => `RU:${q}`));
    }
    const q = url.searchParams.get("q") ?? "";
    return json([`RU:${q}`]);
  };
  const answer = await translate({
    texts: ["First named paragraph.", "Second named paragraph."],
    source: "en",
    target: "ru",
  });
  assert.equal(answer.status, 200);
  const body = (await answer.json()) as { texts: string[]; detected: string };
  assert.deepEqual(body.texts, ["RU:First named paragraph.", "RU:Second named paragraph."]);
  assert.equal(body.detected, "en");
  assert.ok(googleCalls.length > 0);
  assert.ok(googleCalls.every((url) => new URL(url).searchParams.get("sl") === "en"));
});

test("a named source retries with auto when every named upstream fails", async () => {
  let namedTries = 0;
  googleAnswer = (url) => {
    if (url.searchParams.get("sl") === "en") {
      namedTries += 1;
      return json({ error: "busy" }, 429);
    }
    const q = url.searchParams.get("q") ?? "";
    return json([[[`AUTO:${q}`, q]], null, "en"]);
  };
  myMemoryAnswer = () => json({ error: "down" }, 500);
  const answer = await translate({
    texts: ["A named fallback sentence."],
    source: "en",
    target: "ru",
  });
  assert.equal(answer.status, 200);
  const body = (await answer.json()) as { texts: string[] };
  assert.deepEqual(body.texts, ["AUTO:A named fallback sentence."]);
  assert.equal(namedTries, 8);
  assert.ok(googleCalls.some((url) => new URL(url).searchParams.get("sl") === "auto"));
});

test("Open Library edition languages are counted once and cached", async () => {
  const first = await editions("title=" + encodeURIComponent("We") + "&author=" + encodeURIComponent("Yevgeny Zamyatin"));
  assert.equal(first.status, 200);
  const firstBody = (await first.json()) as {
    languages: number;
    editions: number;
    key: string | null;
    cached: boolean;
  };
  assert.equal(firstBody.languages, 2, "eng and ger are two languages");
  assert.equal(firstBody.editions, 42);
  assert.equal(firstBody.key, "/works/OL123W");
  assert.equal(firstBody.cached, false);
  assert.equal(editionCalls.length, 2);
  assert.match(editionCalls[0] ?? "", /search\.json\?q=We(?:\+|%20)Yevgeny(?:\+|%20)Zamyatin&fields=title,author_name,first_publish_year,edition_count,key/);
  assert.match(editionCalls[1] ?? "", /openlibrary\.org\/works\/OL123W\/editions\.json/);

  const second = await editions("title=" + encodeURIComponent("We") + "&author=" + encodeURIComponent("Yevgeny Zamyatin"));
  const again = (await second.json()) as { languages: number; cached: boolean };
  assert.equal(again.cached, true);
  assert.equal(again.languages, 2);
  assert.equal(editionCalls.length, 2, "the second look was answered by the cache");
});

test("a missing Open Library work answers zero instead of failing", async () => {
  searchAnswer = () => json({ docs: [] });
  const answer = await editions("title=NoSuchBookAnywhere&author=Nobody");
  assert.equal(answer.status, 200);
  const body = (await answer.json()) as { languages: number; editions: number; key: string | null };
  assert.equal(body.languages, 0);
  assert.equal(body.editions, 0);
  assert.equal(body.key, null);
});

test("Open Library being down gives a plain 502", async () => {
  searchAnswer = () => json({ error: "down" }, 503);
  const answer = await editions("title=AnotherMissingBook&author=Somebody");
  assert.equal(answer.status, 502);
  const body = (await answer.json()) as { error: string };
  assert.equal(body.error, "The edition count is not available right now.");
});

test("a paid publisher book cannot be translated through a raw or shelf id", async () => {
  await pg.query("insert into pagefold_users (id) values ('translate_pub') on conflict do nothing");
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, format, file_name, file_size, file_sha256,
        file_data, price_pence, status, published_at)
     values ('pb_locked', 'translate_pub', 'Locked Book', 'P Writer', 'epub', 'locked.epub', 8, 'hash',
        'UEsDBA==', 1000, 'approved', now())
     on conflict (id) do nothing`,
  );
  for (const bookId of ["pb_locked", "pub-pb_locked", "store:pub-pb_locked.epub"]) {
    const locked = await translate({ book_id: bookId, texts: ["Hello world."], source: "en", target: "fr" });
    assert.equal(locked.status, 403, `${bookId} must be locked`);
    const body = (await locked.json()) as { locked?: boolean };
    assert.equal(body.locked, true);
  }
  const missing = await translate({ book_id: "pub-pb_absent", texts: ["Hello world."], source: "en", target: "fr" });
  assert.equal(missing.status, 404);
  const free = await translate({ book_id: "store:pg1342.epub", texts: ["Hello world."], source: "en", target: "fr" });
  assert.equal(free.status, 200, await free.clone().text());
});
