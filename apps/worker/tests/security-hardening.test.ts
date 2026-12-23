// Regression tests for the second security review fixes:
// 1. reserved admin emails and an explicit-only admin flag;
// 3. separate code verify buckets, per-IP cap and burning a code after five wrong tries;
// 4. code request email checks and limits; reset request limits;
// 5. contact counters in Postgres with a daily cap;
// 6. password reset answers before the mail provider call;
// 7. store, preview, cover, share and fetch limits, with a fetch byte cap.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import { TOO_MANY, sha256Hex } from "../src/auth.ts";
import type { Db, Query } from "../src/db.ts";
import { handleFileFetch } from "../src/file-fetch.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const appRole = "pagefold_app";

let pg: PGlite;
let db: Db;
let ipCounter = 100;

function nextIp(): string {
  ipCounter += 1;
  return `203.0.113.${String(ipCounter)}`;
}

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
        await database.exec(`set local role ${appRole}`);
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

before(async () => {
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
  ]) {
    await pg.exec(await readFile(join(folder, name), "utf8"));
  }
  await pg.exec(`
    create role ${appRole} nologin;
    grant usage on schema public to ${appRole};
    grant select, insert, update, delete on all tables in schema public to ${appRole};
  `);
  db = pgliteDb(pg);
});

beforeEach(async () => {
  await pg.exec("delete from ai_use; delete from pagefold_fetch_bytes; delete from auth_tries;");
});

after(async () => {
  await pg.close();
});

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
  response: Response;
}

async function call(
  env: ApiEnv,
  path: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    ip?: string;
    headers?: Record<string, string>;
    capture?: Promise<unknown>[];
  } = {},
): Promise<Answer> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.cookie) headers.cookie = options.cookie;
  headers["cf-connecting-ip"] = options.ip ?? nextIp();
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const pending: Promise<unknown>[] = options.capture ?? [];
  const response = await handleApi(
    new Request(`https://shelf.test${path}`, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    env,
    async () => db,
    (promise) => {
      pending.push(promise);
    },
  );
  assert.ok(response, `the service should answer ${path}`);
  const answer = { status: response.status, body: (await response.json()) as Record<string, unknown>, response };
  if (!options.capture) {
    await Promise.allSettled(pending);
  }
  return answer;
}

async function register(email: string, password: string, ip = nextIp()): Promise<void> {
  const made = await call({}, "/v1/auth/register", { body: { age_13: true, email, password }, ip });
  assert.equal(made.status, 200);
}

async function insertCode(email: string, code: string): Promise<void> {
  await pg.query(
    "insert into auth_codes (email, code_hash, expires_at) values ($1, $2, now() + interval '10 minutes')",
    [email, await sha256Hex(`${email}:${code}`)],
  );
}

const mailEnv: ApiEnv = { MAIL_API_KEY: "re_test_key_for_tests", MAIL_FROM: "Pagefold <no-reply@example.com>" };
const realFetch = globalThis.fetch;

function mailStub(): { sent: { to: string; text: string; code: string }[] } {
  const sent: { to: string; text: string; code: string }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://api.resend.com/emails") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { to: string[]; text: string };
      const code = /(\d{6})/.exec(body.text)?.[1] ?? "";
      sent.push({ to: body.to[0] ?? "", text: body.text, code });
      return new Response(JSON.stringify({ id: "test" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  return { sent };
}

// ---- Fix 1: reserved admin emails and explicit admin flag ----

test("both admin emails are reserved and registration creates no account for them", async () => {
  for (const email of ["artemsakhnyuk33@gmail.com", "Artem.Krvna@Gmail.com"]) {
    const normalized = email.toLowerCase();
    const ip = nextIp();
    const made = await call({}, "/v1/auth/register", {
      body: { age_13: true, email, password: "a long reserved password" },
      ip,
    });
    assert.equal(made.status, 200, "the answer looks the same as a normal registration");
    assert.match(String(made.body.message), /account is ready|email is new/i);
    const signed = await call({}, "/v1/auth/login", {
      body: { email: normalized, password: "a long reserved password" },
      ip,
    });
    assert.equal(signed.status, 401, "no account exists for a reserved email");
    const users = await pg.query("select id from pagefold_users where lower(email) = $1", [normalized]);
    const creds = await pg.query("select user_id from auth_credentials where lower(email) = $1", [normalized]);
    assert.equal(users.rows.length, 0);
    assert.equal(creds.rows.length, 0);
  }
});

test("admin is granted only by the explicit is_admin flag, not by email or role", async () => {
  const email = "explicit.admin@example.com";
  const password = "a long explicit password";
  const ip = nextIp();
  await register(email, password, ip);
  const plain = await call({}, "/v1/auth/login", { body: { age_13: true, email, password }, ip });
  assert.equal(plain.status, 200);
  assert.equal((plain.body.user as Record<string, unknown>).is_admin, false);
  assert.equal((plain.body.user as Record<string, unknown>).role, "reader");

  await pg.query("update pagefold_users set is_admin = true where id = (select user_id from auth_credentials where email = $1)", [email]);
  const promoted = await call({}, "/v1/auth/login", { body: { age_13: true, email, password }, ip });
  assert.equal(promoted.status, 200);
  assert.equal((promoted.body.user as Record<string, unknown>).is_admin, true);
  assert.equal((promoted.body.user as Record<string, unknown>).role, "admin");
});

// ---- Fix 3: code verify buckets, per-IP cap, burn after five wrong tries ----

test("password login lockout does not block code verify, which has its own buckets", async () => {
  const email = "separate.buckets@example.com";
  const password = "a long bucket password";
  const ip = nextIp();
  await register(email, password, ip);
  for (let attempt = 0; attempt < 11; attempt += 1) {
    await call({}, "/v1/auth/login", { body: { email, password: "wrong password here" }, ip: nextIp() });
  }
  const blockedLogin = await call({}, "/v1/auth/login", { body: { age_13: true, email, password }, ip: nextIp() });
  assert.equal(blockedLogin.status, 429);
  assert.equal(blockedLogin.body.error, TOO_MANY);

  const code = "123456";
  await insertCode(email, code);
  const viaCode = await call({}, "/v1/auth/code/verify", { body: { email, code }, ip: nextIp() });
  assert.equal(viaCode.status, 200, "the code verify bucket is separate from password login");
});

test("code verify has a per-IP cap", async () => {
  const email = "verify.ip@example.com";
  const code = "654321";
  await register(email, "a long verify ip password");
  await insertCode(email, code);
  const env: ApiEnv = { CODE_VERIFY_PER_HOUR_IP: "2" };
  const ip = nextIp();
  assert.equal((await call(env, "/v1/auth/code/verify", { body: { email, code: "000000" }, ip })).status, 401);
  assert.equal((await call(env, "/v1/auth/code/verify", { body: { email, code: "000000" }, ip })).status, 401);
  const third = await call(env, "/v1/auth/code/verify", { body: { email, code }, ip });
  assert.equal(third.status, 429);
  assert.equal(third.body.error, TOO_MANY);
  assert.equal(
    (await call({}, "/v1/auth/code/verify", { body: { email, code }, ip: nextIp() })).status,
    200,
    "another address is not blocked",
  );
});

test("a login code is burned after five wrong tries", async () => {
  const email = "burn.code@example.com";
  const code = "222333";
  await register(email, "a long burn code password");
  await insertCode(email, code);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const wrong = await call({}, "/v1/auth/code/verify", {
      body: { email, code: "000000" },
      ip: nextIp(),
    });
    assert.equal(wrong.status, 401);
  }
  const row = await pg.query<{ failed_attempts: number; used_at: string | null }>(
    "select failed_attempts, used_at from auth_codes where email = $1 order by created_at desc limit 1",
    [email],
  );
  assert.equal(row.rows[0]?.failed_attempts, 5);
  assert.ok(row.rows[0]?.used_at, "the code is burned after five wrong tries");
  const right = await call({}, "/v1/auth/code/verify", { body: { email, code }, ip: nextIp() });
  assert.equal(right.status, 401, "the right code no longer works after the burn");
});

// ---- Fix 4: code request checks and caps ----

test("code request does not mail unregistered addresses", async () => {
  const { sent } = mailStub();
  try {
    const known = "known.code.mail@example.com";
    const unknown = "unknown.code.mail@example.com";
    await register(known, "a long known password");
    const ip = nextIp();
    const knownAnswer = await call(mailEnv, "/v1/auth/code/request", { body: { email: known }, ip });
    const unknownAnswer = await call(mailEnv, "/v1/auth/code/request", { body: { email: unknown }, ip });
    assert.equal(knownAnswer.status, 200);
    assert.equal(unknownAnswer.status, 200);
    assert.deepEqual(knownAnswer.body, unknownAnswer.body);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.to, known);
    const rows = await pg.query("select 1 from auth_codes where email = $1", [unknown]);
    assert.equal(rows.rows.length, 0, "no code row is made for an unregistered address");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("code request has per-IP and daily caps", async () => {
  mailStub();
  try {
    const email = "code.caps@example.com";
    await register(email, "a long code cap password");
    const ip = nextIp();
    const env: ApiEnv = {
      ...mailEnv,
      CODE_REQUEST_PER_MINUTE: "2",
      CODE_REQUEST_PER_HOUR: "100",
      CODE_REQUEST_DAILY_CAP: "100",
    };
    assert.equal((await call(env, "/v1/auth/code/request", { body: { email }, ip })).status, 200);
    assert.equal((await call(env, "/v1/auth/code/request", { body: { email }, ip })).status, 200);
    const third = await call(env, "/v1/auth/code/request", { body: { email }, ip });
    assert.equal(third.status, 429);
    assert.equal(third.body.error, TOO_MANY);

    const dailyEnv: ApiEnv = {
      ...mailEnv,
      CODE_REQUEST_PER_MINUTE: "100",
      CODE_REQUEST_PER_HOUR: "100",
      CODE_REQUEST_DAILY_CAP: "1",
    };
    await pg.exec("delete from ai_use");
    assert.equal((await call(dailyEnv, "/v1/auth/code/request", { body: { email }, ip: nextIp() })).status, 200);
    const daily = await call(dailyEnv, "/v1/auth/code/request", { body: { email }, ip: nextIp() });
    assert.equal(daily.status, 429);
    assert.match(String(daily.body.error), /today/i);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---- Fix 6 and 4: password reset timing, email check and caps ----

test("password reset request answers before the mail provider call", async () => {
  const email = "reset.timing@example.com";
  const password = "a long reset timing password";
  await register(email, password);
  let release: (() => void) | null = null;
  let providerSettled = false;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://api.resend.com/emails") {
      return await new Promise<Response>((resolve) => {
        release = () => {
          providerSettled = true;
          resolve(
            new Response(JSON.stringify({ id: "test" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        };
      });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  const pending: Promise<unknown>[] = [];
  try {
    const response = await handleApi(
      new Request("https://shelf.test/v1/auth/password/reset/request", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": nextIp() },
        body: JSON.stringify({ email }),
      }),
      mailEnv,
      async () => db,
      (promise) => {
        pending.push(promise);
      },
    );
    assert.ok(response);
    assert.equal(response.status, 200, "the answer does not wait for the provider");
    assert.equal(await response.text().then((text) => text.includes("reset link")), true);
    assert.equal(providerSettled, false, "the provider had not answered when the response arrived");
    for (let attempt = 0; attempt < 100 && !release; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.ok(release, "the mail provider call was started in the background");
    assert.equal(pending.length, 1);
    release();
    await Promise.allSettled(pending);
    assert.equal(providerSettled, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("password reset does not mail unknown addresses and has per-IP and daily caps", async () => {
  const { sent } = mailStub();
  try {
    const known = "reset.caps@example.com";
    await register(known, "a long reset caps password");
    const unknown = "reset.unknown@example.com";
    const ip = nextIp();
    const env: ApiEnv = {
      ...mailEnv,
      RESET_REQUEST_PER_MINUTE: "2",
      RESET_REQUEST_PER_HOUR: "100",
      RESET_REQUEST_DAILY_CAP: "100",
    };
    assert.equal((await call(env, "/v1/auth/password/reset/request", { body: { email: unknown }, ip })).status, 200);
    assert.equal(sent.length, 0, "an unknown address gets no reset mail");
    assert.equal((await call(env, "/v1/auth/password/reset/request", { body: { email: unknown }, ip })).status, 200);
    const third = await call(env, "/v1/auth/password/reset/request", { body: { email: unknown }, ip });
    assert.equal(third.status, 429);
    assert.equal(third.body.error, TOO_MANY);
    assert.equal(sent.length, 0);

    const dailyEnv: ApiEnv = {
      ...mailEnv,
      RESET_REQUEST_PER_MINUTE: "100",
      RESET_REQUEST_PER_HOUR: "100",
      RESET_REQUEST_DAILY_CAP: "1",
    };
    await pg.exec("delete from ai_use");
    assert.equal((await call(dailyEnv, "/v1/auth/password/reset/request", { body: { email: known }, ip: nextIp() })).status, 200);
    const daily = await call(dailyEnv, "/v1/auth/password/reset/request", { body: { email: known }, ip: nextIp() });
    assert.equal(daily.status, 429);
    assert.match(String(daily.body.error), /today/i);
    assert.equal(sent.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---- Fix 5: contact counters in Postgres and daily cap ----

test("contact Telegram counters live in Postgres and share a daily cap", async () => {
  let sent = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://api.telegram.org/")) {
      sent += 1;
      return new Response(JSON.stringify({ ok: true, result: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  try {
    const env: ApiEnv = { TELEGRAM_BOT_TOKEN: "123456:test-token", CONTACT_DAILY_CAP: "1" };
    const body = { name: "Visitor", message: "A message for the daily cap test." };
    const first = await call(env, "/v1/contact/telegram", { body, ip: "198.51.100.201" });
    assert.equal(first.status, 200);
    assert.equal(sent, 1);
    const second = await call(env, "/v1/contact/telegram", { body, ip: "198.51.100.202" });
    assert.equal(second.status, 429);
    assert.match(String(second.body.error), /today/i);
    assert.equal(sent, 1);
    const rows = await pg.query<{ bucket: string; used: number }>(
      "select bucket, used from ai_use where bucket like 'contact:%' order by bucket",
    );
    assert.ok(rows.rows.some((row) => row.bucket === "contact:day" && Number(row.used) >= 1));
    assert.ok(rows.rows.some((row) => row.bucket === "contact:minute:ip:198.51.100.201"));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("contact has a shared per-IP limit in Postgres", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ ok: true, result: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  try {
    const env: ApiEnv = {
      TELEGRAM_BOT_TOKEN: "123456:test-token",
      CONTACT_RATE_PER_MINUTE: "1",
      CONTACT_RATE_PER_HOUR: "100",
      CONTACT_DAILY_CAP: "100",
    };
    const body = { name: "Visitor", message: "A message for the per-IP test." };
    const ip = "198.51.100.211";
    assert.equal((await call(env, "/v1/contact/telegram", { body, ip })).status, 200);
    assert.equal((await call(env, "/v1/contact/telegram", { body, ip })).status, 429);
    assert.equal((await call(env, "/v1/contact/telegram", { body, ip: "198.51.100.212" })).status, 200);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---- Fix 7: store, preview, cover, share limits ----

test("store list, preview, cover and share have shared per-IP and daily limits", async () => {
  const dailyStoreEnv: ApiEnv = { STORE_DAILY_CAP: "1" };
  assert.equal((await call(dailyStoreEnv, "/v1/store/books", { ip: nextIp() })).status, 200);
  const storeBlocked = await call(dailyStoreEnv, "/v1/store/books", { ip: nextIp() });
  assert.equal(storeBlocked.status, 429);

  const dailyPreviewEnv: ApiEnv = { PREVIEW_DAILY_CAP: "1" };
  assert.equal((await call(dailyPreviewEnv, "/v1/store/books/nope/preview", { ip: nextIp() })).status, 404);
  assert.equal((await call(dailyPreviewEnv, "/v1/store/books/nope/preview", { ip: nextIp() })).status, 429);

  const dailyCoverEnv: ApiEnv = { COVER_DAILY_CAP: "1" };
  assert.equal((await call(dailyCoverEnv, "/v1/store/books/nope/cover", { ip: nextIp() })).status, 404);
  assert.equal((await call(dailyCoverEnv, "/v1/store/books/nope/cover", { ip: nextIp() })).status, 429);

  const dailyShareEnv: ApiEnv = { SHARE_DAILY_CAP: "1" };
  assert.equal((await call(dailyShareEnv, "/v1/share/ABC0EF", { ip: nextIp() })).status, 404);
  assert.equal((await call(dailyShareEnv, "/v1/share/ABC0EF", { ip: nextIp() })).status, 429);

  const perIpEnv: ApiEnv = {
    STORE_RATE_PER_MINUTE: "1",
    STORE_RATE_PER_HOUR: "100",
    STORE_DAILY_CAP: "100",
  };
  const ip = nextIp();
  assert.equal((await call(perIpEnv, "/v1/store/books", { ip })).status, 200);
  assert.equal((await call(perIpEnv, "/v1/store/books", { ip })).status, 429);
  assert.equal((await call(perIpEnv, "/v1/store/books", { ip: nextIp() })).status, 200);

  const buckets = await pg.query<{ bucket: string }>(
    "select distinct bucket from ai_use where bucket like 'store:%' or bucket like 'preview:%' or bucket like 'cover:%' or bucket like 'share:%'",
  );
  const names = buckets.rows.map((row) => row.bucket);
  for (const expected of ["store:day", "preview:day", "cover:day", "share:day"]) {
    assert.ok(names.includes(expected), `missing shared bucket ${expected}`);
  }
});

// ---- Fix 7: fetch limits and byte cap ----

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
};

function fetchRequest(ip: string): Request {
  return new Request(
    `https://worker.test/v1/fetch?url=${encodeURIComponent("https://www.gutenberg.org/ebooks/11.epub3.images")}`,
    { headers: { "cf-connecting-ip": ip } },
  );
}

function smallFileFetch(bytes = [1, 2, 3, 4, 5, 6, 7, 8]): typeof fetch {
  return (async () =>
    new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { "content-type": "application/epub+zip" },
    })) as typeof fetch;
}

test("fetch has shared per-IP and daily limits", async () => {
  const dailyEnv: ApiEnv = {
    FILE_DAILY_CAP: "1",
    FILE_RATE_PER_MINUTE: "100",
    FILE_RATE_PER_HOUR: "100",
  };
  const first = await handleFileFetch(
    fetchRequest("198.51.100.221"),
    cors,
    { fetchImpl: smallFileFetch() },
    dailyEnv,
    async () => db,
  );
  assert.equal(first.status, 200);
  const second = await handleFileFetch(
    fetchRequest("198.51.100.222"),
    cors,
    { fetchImpl: smallFileFetch() },
    dailyEnv,
    async () => db,
  );
  assert.equal(second.status, 429);

  await pg.exec("delete from ai_use");
  const perIpEnv: ApiEnv = {
    FILE_DAILY_CAP: "100",
    FILE_RATE_PER_MINUTE: "1",
    FILE_RATE_PER_HOUR: "100",
  };
  const ip = "198.51.100.231";
  assert.equal(
    (await handleFileFetch(fetchRequest(ip), cors, { fetchImpl: smallFileFetch() }, perIpEnv, async () => db)).status,
    200,
  );
  assert.equal(
    (await handleFileFetch(fetchRequest(ip), cors, { fetchImpl: smallFileFetch() }, perIpEnv, async () => db)).status,
    429,
  );
  assert.equal(
    (await handleFileFetch(fetchRequest("198.51.100.232"), cors, { fetchImpl: smallFileFetch() }, perIpEnv, async () => db)).status,
    200,
  );
  const rows = await pg.query<{ bucket: string }>(
    "select distinct bucket from ai_use where bucket like 'file:%'",
  );
  assert.ok(rows.rows.some((row) => row.bucket === "file:day"));
});

test("fetch has a daily byte cap and counts bytes in Postgres", async () => {
  const env: ApiEnv = {
    FILE_DAILY_CAP: "100",
    FILE_RATE_PER_MINUTE: "100",
    FILE_RATE_PER_HOUR: "100",
    FILE_BYTES_PER_DAY: "8",
    FILE_BYTES_DAILY_CAP: "1000",
  };
  const ip = "198.51.100.241";
  const first = await handleFileFetch(fetchRequest(ip), cors, { fetchImpl: smallFileFetch() }, env, async () => db);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("content-length"), "8");
  const second = await handleFileFetch(fetchRequest(ip), cors, { fetchImpl: smallFileFetch() }, env, async () => db);
  assert.equal(second.status, 429);
  assert.match(await second.text(), /byte limit/i);
  const rows = await pg.query<{ bucket: string; bytes: string }>(
    "select bucket, bytes::text as bytes from pagefold_fetch_bytes order by bucket",
  );
  assert.equal(rows.rows.find((row) => row.bucket === "file:day")?.bytes, "8");
  assert.equal(rows.rows.find((row) => row.bucket === `file:visitor:ip:${ip}`)?.bytes, "8");

  // A file larger than the remaining daily budget is refused before it is sent.
  const tinyEnv: ApiEnv = { ...env, FILE_BYTES_PER_DAY: "4" };
  await pg.exec("delete from pagefold_fetch_bytes");
  const tooLarge = await handleFileFetch(
    fetchRequest("198.51.100.242"),
    cors,
    { fetchImpl: smallFileFetch() },
    tinyEnv,
    async () => db,
  );
  assert.equal(tooLarge.status, 413);
});
