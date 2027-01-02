// Reading stats in Neon (PGlite): daily rows add up per account, validation
// refuses bad entries and another account sees nothing.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const env: ApiEnv = {};
const appRole = "lumcroft_app";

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

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function call(
  path: string,
  options: { method?: string; cookie?: string; body?: unknown; ip?: string } = {},
): Promise<{ status: number; body: Record<string, unknown>; response: Response }> {
  const headers: Record<string, string> = {};
  if (options.cookie) {
    headers.cookie = options.cookie;
  }
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (options.ip) {
    headers["cf-connecting-ip"] = options.ip;
  }
  const response = await handleApi(
    new Request(`https://stats.test${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    env,
    async () => db,
  );
  assert.ok(response, `the service should answer ${path}`);
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    response,
  };
}

async function signIn(email: string, ip: string, password = "a reading stats password"): Promise<string> {
  const made = await call("/v1/auth/register", {
    method: "POST",
    body: { age_13: true, email, password },
    ip: `${ip}.1`,
  });
  assert.equal(made.status, 200);
  const signed = await call("/v1/auth/login", {
    method: "POST",
    body: { age_13: true, email, password },
    ip: `${ip}.2`,
  });
  assert.equal(signed.status, 200);
  return cookieOf(signed.response);
}

test("two sessions on one day add up to one daily row", async () => {
  const cookie = await signIn("stats-one@example.test", "10.2.0");
  const first = await call("/v1/stats", {
    method: "POST",
    cookie,
    body: { date: "2026-12-15", seconds: 65, pages: 3, books_finished: 0 },
  });
  assert.equal(first.status, 200);
  const second = await call("/v1/stats", {
    method: "POST",
    cookie,
    body: { date: "2026-12-15", seconds: 25, pages: 2, books_finished: 1 },
  });
  assert.equal(second.status, 200);
  assert.deepEqual(second.body.day, {
    date: "2026-12-15",
    seconds: 90,
    pages: 5,
    books_finished: 1,
  });

  await call("/v1/stats", {
    method: "POST",
    cookie,
    body: { date: "2026-12-14", seconds: 600, pages: 10 },
  });
  const read = await call("/v1/stats", { cookie });
  assert.equal(read.status, 200);
  assert.deepEqual(read.body.days, [
    { date: "2026-12-14", seconds: 600, pages: 10, books_finished: 0 },
    { date: "2026-12-15", seconds: 90, pages: 5, books_finished: 1 },
  ]);
});

test("stats belong to one account and another account sees none", async () => {
  const mine = await signIn("stats-mine@example.test", "10.2.1");
  const other = await signIn("stats-other@example.test", "10.2.2");
  await call("/v1/stats", {
    method: "POST",
    cookie: mine,
    body: { date: "2026-12-15", seconds: 120, pages: 4 },
  });
  const theirs = await call("/v1/stats", { cookie: other });
  assert.equal(theirs.status, 200);
  assert.deepEqual(theirs.body.days, []);

  const noSignIn = await call("/v1/stats");
  assert.equal(noSignIn.status, 401);
});

test("a bad stats entry is refused with one plain sentence", async () => {
  const cookie = await signIn("stats-bad@example.test", "10.2.3");
  for (const body of [
    { date: "15-12-2026", seconds: 10 },
    { date: "2026-02-30", seconds: 10 },
    { date: "2026-12-15", seconds: 1.5 },
    { date: "2026-12-15", seconds: -1 },
    { date: "2026-12-15", pages: -2 },
    { date: "2026-12-15", books_finished: "one" },
    { date: "2026-12-15", seconds: 0 },
    { date: "2026-12-15", seconds: 24 * 60 * 60 + 1 },
  ]) {
    const answer = await call("/v1/stats", { method: "POST", cookie, body });
    assert.equal(answer.status, 400, JSON.stringify(body));
    assert.equal(typeof answer.body.error, "string");
  }
});

test("the stats table is guarded by row level security", async () => {
  const row = await pg.query(
    `select rowsecurity from pg_tables where schemaname = 'public' and tablename = 'pagefold_reading_stats'`,
  );
  assert.equal((row.rows[0] as { rowsecurity: boolean }).rowsecurity, true);
  const policies = await pg.query(
    `select count(*)::int as count from pg_policies
     where schemaname = 'public' and tablename = 'pagefold_reading_stats'`,
  );
  assert.equal((policies.rows[0] as { count: number }).count, 1);
});
