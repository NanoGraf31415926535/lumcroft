// The admin role, the admin endpoints and the developer stats, tested against
// a real Postgres (PGlite) with the same migrations the deployed Worker runs.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const appRole = "lumcroft_app";
const migrations = [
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
];

let pg: PGlite;
let db: Db;
let ipCounter = 10;
const env: ApiEnv = {};

function nextIp(): string {
  ipCounter += 1;
  return `198.51.100.${String(ipCounter)}`;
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
  for (const name of migrations) {
    await pg.exec(await readFile(join(folder, name), "utf8"));
  }
  await pg.exec(`
    create role ${appRole} nologin;
    grant usage on schema public to ${appRole};
    grant select, insert, update, delete on all tables in schema public to ${appRole};
  `);
  db = pgliteDb(pg);
});

after(async () => {
  await pg.close();
});

beforeEach(async () => {
  await pg.exec(
    "truncate table pagefold_users, ai_use, auth_tries, auth_codes, ai_cache cascade",
  );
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
  path: string,
  options: { method?: string; cookie?: string; body?: unknown; ip?: string } = {},
): Promise<Answer> {
  const headers: Record<string, string> = {};
  if (options.cookie) {
    headers.cookie = options.cookie;
  }
  headers["cf-connecting-ip"] = options.ip ?? nextIp();
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const response = await handleApi(
    new Request(`https://admin.test${path}`, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    env,
    async () => db,
  );
  assert.ok(response, `the service should answer ${path}`);
  return { status: response.status, body: (await response.json()) as Record<string, unknown>, response };
}

async function accountFor(
  email: string,
  password: string,
  admin = false,
): Promise<{ cookie: string; userId: string; login: Record<string, unknown> }> {
  const ip = nextIp();
  const made = await call("/v1/auth/register", { body: { age_13: true, email, password }, ip });
  assert.equal(made.status, 200);
  if (admin) {
    await pg.query(
      "update pagefold_users set is_admin = true where id = (select user_id from auth_credentials where email = $1)",
      [email],
    );
  }
  const signed = await call("/v1/auth/login", { body: { age_13: true, email, password }, ip });
  assert.equal(signed.status, 200);
  const me = await call("/v1/auth/me", { cookie: cookieOf(signed.response), ip });
  assert.equal(me.status, 200);
  return {
    cookie: cookieOf(signed.response),
    userId: String((me.body.user as { id: string }).id),
    login: signed.body,
  };
}

function utcToday(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function daysAgo(days: number): Date {
  return new Date(utcToday().getTime() - days * 86_400_000);
}

function dayString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function epochSeconds(date: Date, hour = 12): number {
  return Math.floor(date.getTime() / 1000) + hour * 3600;
}

test("admin emails are reserved and admin comes only from an explicit is_admin flag", async () => {
  const local = await PGlite.create();
  try {
    for (const name of migrations) {
      await local.exec(await readFile(join(folder, name), "utf8"));
    }
    // The old email-to-admin triggers are gone: no reserved email can be used.
    await assert.rejects(
      local.query("insert into pagefold_users (id, email) values ('u_later', 'Artem.Krvna@Gmail.COM')"),
      /reserved/,
      "a reserved admin email cannot be inserted",
    );
    await assert.rejects(
      local.query("insert into pagefold_users (id, email) values ('u_owner', 'artemsakhnyuk33@gmail.com')"),
      /reserved/,
    );
    await local.query("insert into pagefold_users (id, email) values ('u_plain', 'plain@example.com')");
    await assert.rejects(
      local.query(
        "insert into auth_credentials (user_id, email, password_hash, salt) values ('u_plain', 'artem.krvna@gmail.com', 'hash', 'salt')",
      ),
      /reserved/,
      "a reserved admin email cannot be a credential",
    );

    // A role alone never grants admin; only is_admin = true does.
    await local.query(
      "insert into pagefold_users (id, email, role) values ('u_role', 'role@example.com', 'admin')",
    );
    const roleOnly = await local.query<{ is_admin: boolean; role: string }>(
      "select is_admin, role from pagefold_users where id = 'u_role'",
    );
    assert.equal(roleOnly.rows[0]?.is_admin, false);
    assert.equal(roleOnly.rows[0]?.role, "reader");

    await local.query("update pagefold_users set is_admin = true where id = 'u_role'");
    const promoted = await local.query<{ is_admin: boolean; role: string }>(
      "select is_admin, role from pagefold_users where id = 'u_role'",
    );
    assert.equal(promoted.rows[0]?.is_admin, true);
    assert.equal(promoted.rows[0]?.role, "admin");
  } finally {
    await local.close();
  }
});

test("the admin endpoints refuse signed out and normal callers, and answer an admin", async () => {
  const admin = await accountFor("site.admin@example.com", "admin long password 42", true);
  const normal = await accountFor("buffy.test.0915@example.com", "test-password-0915");

  assert.equal((admin.login.user as { is_admin: boolean }).is_admin, true);
  assert.equal((normal.login.user as { is_admin: boolean }).is_admin, false);
  const adminMe = await call("/v1/auth/me", { cookie: admin.cookie });
  assert.equal((adminMe.body.user as { is_admin: boolean }).is_admin, true);
  const normalMe = await call("/v1/auth/me", { cookie: normal.cookie });
  assert.equal((normalMe.body.user as { is_admin: boolean }).is_admin, false);

  const sessions = await pg.query<{ is_admin: boolean }>(
    "select is_admin from auth_sessions where user_id = $1",
    [admin.userId],
  );
  assert.equal(sessions.rows[0]?.is_admin, true, "the admin session carries the role");

  for (const path of ["/v1/admin/stats", "/v1/admin/users"]) {
    const signedOut = await call(path);
    assert.equal(signedOut.status, 401, `${path} must refuse a signed out caller`);
    const refused = await call(path, { cookie: normal.cookie });
    assert.equal(refused.status, 403, `${path} must refuse a normal account`);
  }
  const withFlag = await call("/v1/admin/stats?is_admin=true", { cookie: normal.cookie });
  assert.equal(withFlag.status, 403, "a browser flag cannot make an admin");

  const stats = await call("/v1/admin/stats", { cookie: admin.cookie });
  assert.equal(stats.status, 200);
  assert.equal((stats.body.accounts as { total: number }).total, 2);
  const users = await call("/v1/admin/users", { cookie: admin.cookie });
  assert.equal(users.status, 200);
  assert.equal(users.body.total, 2);
  const listed = users.body.users as { email: string; is_admin: boolean }[];
  assert.equal(listed.find((user) => user.email === "site.admin@example.com")?.is_admin, true);
  assert.equal(listed.find((user) => user.email === "buffy.test.0915@example.com")?.is_admin, false);

  const today = utcToday();
  const from = dayString(daysAgo(6));
  const to = dayString(today);
  const ranged = await call(`/v1/admin/stats?from=${from}&to=${to}`, { cookie: admin.cookie });
  assert.equal(ranged.status, 200);
  assert.deepEqual(ranged.body.range, { from, to, all_time: false });

  const backwards = await call(`/v1/admin/stats?from=${to}&to=${from}`, { cookie: admin.cookie });
  assert.equal(backwards.status, 400);
  const bad = await call("/v1/admin/stats?from=yesterday&to=today", { cookie: admin.cookie });
  assert.equal(bad.status, 400);
  const half = await call(`/v1/admin/stats?from=${from}`, { cookie: admin.cookie });
  assert.equal(half.status, 400);
});

test("the stats come from real rows for a range and for all time", async () => {
  const admin = await accountFor("site.admin@example.com", "admin long password 42", true);
  const readerOne = await accountFor("reader.one@example.com", "reader long password 42");
  const readerTwo = await accountFor("reader.two@example.com", "reader long password 43");

  const today = utcToday();
  const todayText = dayString(today);
  const from = dayString(daysAgo(6));

  await pg.query(
    "update pagefold_users set created_at = $1, last_sign_in_at = $2 where id = $3",
    [today.toISOString(), today.toISOString(), admin.userId],
  );
  await pg.query(
    "update pagefold_users set created_at = $1, last_sign_in_at = $2 where id = $3",
    [daysAgo(2).toISOString(), daysAgo(1).toISOString(), readerOne.userId],
  );
  await pg.query(
    "update pagefold_users set created_at = $1, last_sign_in_at = $2 where id = $3",
    [daysAgo(20).toISOString(), daysAgo(20).toISOString(), readerTwo.userId],
  );

  const books: [string, string, string, number][] = [
    [admin.userId, "b1", "store", epochSeconds(today)],
    [readerOne.userId, "b2", "local_file", epochSeconds(daysAgo(1))],
    [readerTwo.userId, "b3", "saved_page", epochSeconds(daysAgo(20))],
    [readerOne.userId, "b4", "store", epochSeconds(daysAgo(20))],
  ];
  for (const [owner, id, source, added] of books) {
    await pg.query(
      "insert into pagefold_books (user_id, id, title, source, added_at) values ($1, $2, $3, $4, $5)",
      [owner, id, `Book ${id}`, source, added],
    );
  }

  const dayMs = (date: Date): number => Math.floor(date.getTime() / 86_400_000) * 86_400_000;
  await pg.query(
    `insert into ai_use (bucket, window_start, used, task, tokens) values
       ('task:summarise', $1, 2, 'summarise', 100),
       ('task:explain', $2, 1, 'explain', 50),
       ('task:translate', $3, 5, 'translate', 500),
       ('day', $1, 99, '', 0)`,
    [dayMs(today), dayMs(daysAgo(1)), dayMs(daysAgo(20))],
  );

  const sessions: [string, string, string, number, number][] = [
    [readerOne.userId, "s1", "b2", epochSeconds(today, 9), 600],
    [readerOne.userId, "s2", "b2", epochSeconds(daysAgo(1), 9), 300],
    [readerTwo.userId, "s3", "b3", epochSeconds(today, 10), 1200],
    [readerTwo.userId, "s4", "b3", epochSeconds(daysAgo(3), 10), 300],
  ];
  for (const [owner, id, book, start, seconds] of sessions) {
    await pg.query(
      `insert into pagefold_reading_sessions
         (user_id, id, book_id, started_at, ended_at, pages, words)
       values ($1, $2, $3, $4, $5, 1, 200)`,
      [owner, id, book, start, start + seconds],
    );
  }

  const ranged = await call(`/v1/admin/stats?from=${from}&to=${todayText}`, { cookie: admin.cookie });
  assert.equal(ranged.status, 200);
  const stats = ranged.body as unknown as {
    range: { from: string; to: string; all_time: boolean };
    accounts: { total: number; signed_in: number };
    signups: { total: number; days: { date: string; count: number }[] };
    books: { total: number; added: number; store_added: number; sources: { source: string; count: number }[] };
    ai: { calls: number; tokens: number; tasks: { task: string; calls: number; tokens: number }[] };
    reading: {
      minutes: number;
      minutes_per_day: number;
      average_minutes_per_active_reader: number;
      active_readers: number;
    };
    streaks: { email: string; days: number }[];
  };

  assert.deepEqual(stats.range, { from, to: todayText, all_time: false });
  assert.equal(stats.accounts.total, 3);
  assert.equal(stats.accounts.signed_in, 2, "only sign ins inside the range count");
  assert.equal(stats.signups.total, 2);
  assert.equal(stats.signups.days.length, 7, "one bar for every day of the range");
  assert.equal(stats.signups.days.find((day) => day.date === todayText)?.count, 1);
  assert.equal(stats.signups.days.find((day) => day.date === dayString(daysAgo(2)))?.count, 1);
  assert.equal(stats.signups.days.find((day) => day.date === dayString(daysAgo(3)))?.count, 0);

  assert.equal(stats.books.total, 4);
  assert.equal(stats.books.added, 2);
  assert.equal(stats.books.store_added, 1);
  const sources = new Map(stats.books.sources.map((source) => [source.source, source.count]));
  assert.equal(sources.get("store"), 1);
  assert.equal(sources.get("local_file"), 1);
  assert.equal(sources.get("saved_page"), 0);

  assert.equal(stats.ai.calls, 3);
  assert.equal(stats.ai.tokens, 150);
  const tasks = new Map(stats.ai.tasks.map((task) => [task.task, task]));
  assert.equal(stats.ai.tasks.length, 5);
  assert.deepEqual(tasks.get("summarise"), { task: "summarise", calls: 2, tokens: 100 });
  assert.deepEqual(tasks.get("explain"), { task: "explain", calls: 1, tokens: 50 });
  assert.deepEqual(tasks.get("translate"), { task: "translate", calls: 0, tokens: 0 });
  assert.deepEqual(tasks.get("find"), { task: "find", calls: 0, tokens: 0 });
  assert.deepEqual(tasks.get("recap"), { task: "recap", calls: 0, tokens: 0 });

  assert.equal(stats.reading.minutes, 40);
  assert.equal(stats.reading.minutes_per_day, 5.7);
  assert.equal(stats.reading.average_minutes_per_active_reader, 20);
  assert.equal(stats.reading.active_readers, 2);
  assert.equal(stats.streaks.length, 2);
  assert.equal(stats.streaks[0]?.email, "reader.one@example.com");
  assert.equal(stats.streaks[0]?.days, 2);
  assert.equal(stats.streaks[1]?.email, "reader.two@example.com");
  assert.equal(stats.streaks[1]?.days, 1);

  const all = await call("/v1/admin/stats", { cookie: admin.cookie });
  assert.equal(all.status, 200);
  const whole = all.body as unknown as {
    range: { all_time: boolean };
    accounts: { total: number; signed_in: number };
    signups: { total: number; days: { date: string; count: number }[] };
    books: { total: number; added: number; store_added: number };
    ai: { calls: number; tokens: number };
    reading: { minutes: number; active_readers: number };
  };
  assert.equal(whole.range.all_time, true);
  assert.equal(whole.accounts.total, 3);
  assert.equal(whole.accounts.signed_in, 3);
  assert.equal(whole.signups.total, 3);
  assert.ok(whole.signups.days.length >= 21, "all time starts at the first account");
  assert.equal(whole.books.total, 4);
  assert.equal(whole.books.added, 4);
  assert.equal(whole.books.store_added, 2);
  assert.equal(whole.ai.calls, 8);
  assert.equal(whole.ai.tokens, 650);
  assert.equal(whole.reading.minutes, 40);
  assert.equal(whole.reading.active_readers, 2);
});

test("empty tables answer real empty values, not invented rows", async () => {
  const admin = await accountFor("site.admin@example.com", "admin long password 42", true);
  const answer = await call("/v1/admin/stats", { cookie: admin.cookie });
  assert.equal(answer.status, 200);
  const stats = answer.body as unknown as {
    accounts: { total: number };
    books: { total: number; added: number; store_added: number; sources: { count: number }[] };
    ai: { calls: number; tokens: number; tasks: { calls: number }[] };
    reading: { minutes: number; active_readers: number };
    streaks: unknown[];
  };
  assert.equal(stats.accounts.total, 1);
  assert.equal(stats.books.total, 0);
  assert.equal(stats.books.added, 0);
  assert.equal(stats.books.store_added, 0);
  assert.ok(stats.books.sources.every((source) => source.count === 0));
  assert.equal(stats.ai.calls, 0);
  assert.equal(stats.ai.tokens, 0);
  assert.ok(stats.ai.tasks.every((task) => task.calls === 0));
  assert.equal(stats.reading.minutes, 0);
  assert.equal(stats.reading.active_readers, 0);
  assert.deepEqual(stats.streaks, []);
});
