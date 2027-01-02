// The sign in, tested against a real Postgres (PGlite).
//
// Covers the password hash, the token hash, the limits and the whole
// register, sign in, me, sign out and delete flow.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import {
  BAD_SIGN_IN,
  ITERATIONS,
  SESSION_COOKIE,
  TOO_MANY,
  hashPassword,
  hashToken,
  newSessionToken,
  sameBytes,
  sha256Hex,
  verifyPassword,
} from "../src/auth.ts";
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
  const line = response.headers.get("set-cookie") ?? "";
  return line.split(";")[0] ?? "";
}

async function call(
  path: string,
  options: { method?: string; cookie?: string; token?: string; body?: unknown; ip?: string } = {},
): Promise<{ status: number; body: Record<string, unknown>; response: Response }> {
  const headers: Record<string, string> = {};
  if (options.cookie) {
    headers.cookie = options.cookie;
  }
  if (options.token) {
    headers.authorization = `Bearer ${options.token}`;
  }
  if (options.ip) {
    headers["cf-connecting-ip"] = options.ip;
  }
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const response = await handleApi(
    new Request(`https://shelf.test${path}`, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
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

async function newAccount(email: string, password: string, ip: string): Promise<Response> {
  const made = await call("/v1/auth/register", { body: { age_13: true, email, password }, ip });
  assert.equal(made.status, 200);
  const signed = await call("/v1/auth/login", { body: { age_13: true, email, password }, ip });
  assert.equal(signed.status, 200);
  return signed.response;
}

// Hashing.

test("a password hash verifies its own password and nothing else", async () => {
  const first = await hashPassword("a long enough password");
  assert.equal(first.iterations, ITERATIONS);
  assert.equal(await verifyPassword("a long enough password", first.salt, first.hash), true);
  assert.equal(await verifyPassword("a long enough passwore", first.salt, first.hash), false);
});

test("two hashes of one password carry two salts", async () => {
  const first = await hashPassword("another long password");
  const second = await hashPassword("another long password");
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.hash, second.hash);
  assert.equal(first.salt.length > 0 && first.hash.length > 0, true);
});

test("the same bytes compare true, and a changed byte compares false", () => {
  assert.equal(sameBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3])), true);
  assert.equal(sameBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4])), false);
  assert.equal(sameBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3])), false);
});

// Tokens.

test("a session token is 32 random bytes and only its hash is kept", async () => {
  const first = await newSessionToken();
  const second = await newSessionToken();
  assert.notEqual(first.token, second.token);
  assert.equal(first.token.length, 43);
  assert.equal(first.hash, await hashToken(first.token));
  assert.equal(first.hash, await sha256Hex(first.token));
  assert.notEqual(first.hash, first.token);
});

// The flow.

test("register, sign in, me, sign out: the old cookie stops working", async () => {
  const created = await call("/v1/auth/register", {
    body: { age_13: true, email: "Reader@Example.com", password: "correct horse battery" },
    ip: "198.51.100.1",
  });
  assert.equal(created.status, 200);
  assert.match(String(created.body.message), /account is ready/);

  const signed = await call("/v1/auth/login", {
    body: { email: "reader@example.com", password: "correct horse battery" },
    ip: "198.51.100.1",
  });
  assert.equal(signed.status, 200);
  const raw = signed.response.headers.get("set-cookie") ?? "";
  assert.match(raw, /HttpOnly/);
  assert.match(raw, /Secure/);
  assert.match(raw, /SameSite=Lax/);
  assert.match(raw, /Max-Age=2592000/);
  const cookie = cookieOf(signed.response);

  const me = await call("/v1/auth/me", { cookie });
  assert.equal(me.status, 200);
  assert.equal(me.body.signed_in, true);
  assert.equal((me.body.user as { email: string }).email, "reader@example.com");

  const shelf = await call("/v1/shelf", { cookie });
  assert.equal(shelf.status, 200);

  const out = await call("/v1/auth/logout", { method: "POST", cookie });
  assert.equal(out.status, 200);
  assert.match(out.response.headers.get("set-cookie") ?? "", /Max-Age=0/);

  const again = await call("/v1/auth/me", { cookie });
  assert.equal(again.status, 401);
  assert.match(String(again.body.error), /Sign in/);
  const closed = await call("/v1/shelf", { cookie });
  assert.equal(closed.status, 401);
});

test("the desktop window uses its stored token as a Bearer header and signs out on the server", async () => {
  const signed = await newAccount("window@example.com", "the window password", "198.51.100.40");
  const raw = signed.headers.get("set-cookie") ?? "";
  const token = /pagefold_session=([^;]+)/.exec(raw)?.[1] ?? "";
  assert.ok(token.length > 20, "the sign in starts a session token");

  const me = await call("/v1/auth/me", { token });
  assert.equal(me.status, 200);
  assert.equal(me.body.signed_in, true);
  assert.equal((me.body.user as { email: string }).email, "window@example.com");

  const shelf = await call("/v1/shelf", { token });
  assert.equal(shelf.status, 200);

  const out = await call("/v1/auth/logout", { method: "POST", token });
  assert.equal(out.status, 200);
  const after = await call("/v1/auth/me", { token });
  assert.equal(after.status, 401);
  const closed = await call("/v1/shelf", { token });
  assert.equal(closed.status, 401);
});

test("a wrong password gets one plain sentence", async () => {
  await newAccount("wrong@example.com", "the right password", "198.51.100.2");
  const bad = await call("/v1/auth/login", {
    body: { email: "wrong@example.com", password: "the wrong password" },
    ip: "198.51.100.2",
  });
  assert.equal(bad.status, 401);
  assert.equal(bad.body.error, BAD_SIGN_IN);
});

test("an unknown email gives the same answer as a wrong password", async () => {
  const unknown = await call("/v1/auth/login", {
    body: { email: "nobody@example.com", password: "the wrong password" },
    ip: "198.51.100.3",
  });
  assert.equal(unknown.status, 401);
  assert.equal(unknown.body.error, BAD_SIGN_IN);
});

test("creating the same email twice gives the same answer", async () => {
  const first = await call("/v1/auth/register", {
    body: { age_13: true, email: "same@example.com", password: "a long password one" },
    ip: "198.51.100.4",
  });
  const second = await call("/v1/auth/register", {
    body: { age_13: true, email: "same@example.com", password: "a long password two" },
    ip: "198.51.100.5",
  });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(first.body.message, second.body.message);
  // The first password still works, so the second account creation changed nothing.
  const signed = await call("/v1/auth/login", {
    body: { email: "same@example.com", password: "a long password one" },
    ip: "198.51.100.4",
  });
  assert.equal(signed.status, 200);
});

test("a short password gets one plain sentence", async () => {
  const short = await call("/v1/auth/register", {
    body: { age_13: true, email: "short@example.com", password: "ninechars" },
    ip: "198.51.100.6",
  });
  assert.equal(short.status, 400);
  assert.equal(short.body.error, "That password is too short. Use at least 10 characters.");
});

test("the eleventh sign in attempt of one email in an hour is refused", async () => {
  await newAccount("limit@example.com", "the limit password", "198.51.100.7");
  let last = 0;
  let sentence = "";
  for (let attempt = 0; attempt < 11; attempt += 1) {
    const answer = await call("/v1/auth/login", {
      body: { email: "limit@example.com", password: "bad password here" },
      ip: `198.51.100.${String(8 + attempt)}`,
    });
    last = answer.status;
    sentence = String(answer.body.error);
  }
  assert.equal(sentence, TOO_MANY);
  assert.ok(last === 429, `expected 429, got ${String(last)}`);
});

test("the sixth account creation from one address in an hour is refused", async () => {
  let last = 0;
  let sentence = "";
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const answer = await call("/v1/auth/register", {
      body: { age_13: true, email: `many${String(attempt)}@example.com`, password: "a long password here" },
      ip: "203.0.113.9",
    });
    last = answer.status;
    sentence = String(answer.body.error);
  }
  assert.equal(last, 429);
  assert.equal(sentence, TOO_MANY);
});

test("a session cookie of another shape is refused", async () => {
  const answer = await call("/v1/auth/me", { cookie: `${SESSION_COOKIE}=not-a-real-token` });
  assert.equal(answer.status, 401);
});

test("the mail code path answers one plain sentence while mail is not set up", async () => {
  const asked = await call("/v1/auth/code/request", {
    body: { email: "code@example.com" },
    ip: "198.51.100.20",
  });
  assert.equal(asked.status, 503);
  assert.match(String(asked.body.error), /Mail is not set up yet/);
  assert.equal(asked.body.mail, "off");
});

test("a terminal code signs the terminal in without signing the website out", async () => {
  const signed = await newAccount("terminal@example.com", "the terminal password", "198.51.100.40");
  const cookie = cookieOf(signed);
  const started = await call("/v1/auth/device/start", {
    body: { client: "lumcroft-cli" },
    ip: "198.51.100.41",
  });
  assert.equal(started.status, 200);
  const userCode = String(started.body.user_code);
  const deviceCode = String(started.body.device_code);
  assert.match(userCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(typeof started.body.verification_uri, "string");
  assert.ok(!String(started.body.verification_uri_complete).includes(deviceCode), "the page link never carries the device secret");

  const pending = await call("/v1/auth/device/token", {
    body: { device_code: deviceCode },
    ip: "198.51.100.42",
  });
  assert.equal(pending.status, 200);
  assert.equal(pending.body.pending, true);

  const signedOut = await call("/v1/auth/device/approve", {
    body: { user_code: userCode },
    ip: "198.51.100.43",
  });
  assert.equal(signedOut.status, 401);

  const wrong = await call("/v1/auth/device/approve", {
    cookie,
    body: { user_code: "AAAA-BBBB" },
    ip: "198.51.100.44",
  });
  assert.equal(wrong.status, 401);

  const approved = await call("/v1/auth/device/approve", {
    cookie,
    body: { user_code: userCode.toLowerCase() },
    ip: "198.51.100.45",
  });
  assert.equal(approved.status, 200);

  const done = await call("/v1/auth/device/token", {
    body: { device_code: deviceCode },
    ip: "198.51.100.46",
  });
  assert.equal(done.status, 200);
  const token = String(done.body.token);
  assert.ok(token.length > 20);
  const user = done.body.user as { id?: string; email?: string };
  assert.equal(user.email, "terminal@example.com");

  const me = await call("/v1/auth/me", { token });
  assert.equal(me.status, 200);
  assert.equal((me.body.user as { email?: string }).email, "terminal@example.com");
  const still = await call("/v1/auth/me", { cookie });
  assert.equal(still.status, 200, "the website session that approved the terminal is still signed in");
  const shelf = await call("/v1/shelf", { token });
  assert.equal(shelf.status, 200);

  const again = await call("/v1/auth/device/token", {
    body: { device_code: deviceCode },
    ip: "198.51.100.47",
  });
  assert.equal(again.status, 400);
  assert.match(String(again.body.error), /wrong or has expired/);
});

test("an expired or wrong terminal code is refused", async () => {
  const signed = await newAccount("terminal-expired@example.com", "the terminal password", "198.51.100.50");
  const cookie = cookieOf(signed);
  const started = await call("/v1/auth/device/start", {
    body: { client: "lumcroft-cli" },
    ip: "198.51.100.51",
  });
  assert.equal(started.status, 200);
  const deviceCode = String(started.body.device_code);
  const userCode = String(started.body.user_code);
  await call("/v1/auth/device/approve", {
    cookie,
    body: { user_code: userCode },
    ip: "198.51.100.52",
  });
  await pg.query("update auth_device_codes set expires_at = now() - interval '1 minute'");
  const expired = await call("/v1/auth/device/token", {
    body: { device_code: deviceCode },
    ip: "198.51.100.53",
  });
  assert.equal(expired.status, 400);
  assert.match(String(expired.body.error), /wrong or has expired/);
  const bogus = await call("/v1/auth/device/token", {
    body: { device_code: "not-a-real-device-code" },
    ip: "198.51.100.54",
  });
  assert.equal(bogus.status, 400);
});

test("an account and its shelf are erased with the session", async () => {
  const signed = await newAccount("erase@example.com", "the erase password", "198.51.100.30");
  const cookie = cookieOf(signed);
  const saved = await call("/v1/shelf", {
    method: "PUT",
    cookie,
    body: {
      schema_version: 3,
      books: [{ id: "b1", title: "Kept", author: null, format: "epub", location: "b1", source: "local_file", added_at: 1, last_read: null, cover_path: null, collections: [], from_store: null }],
      collections: [],
      positions: [],
      highlights: [],
      notes: [],
      bookmarks: [],
      ratings: [],
      sessions: [],
      saved_pages: [],
    },
  });
  assert.equal(saved.status, 200);

  const erased = await call("/v1/me", { method: "DELETE", cookie });
  assert.equal(erased.status, 200);
  assert.match(String(erased.body.message), /erased/);
  assert.match(erased.response.headers.get("set-cookie") ?? "", /Max-Age=0/);

  const afterCookie = await call("/v1/shelf", { cookie });
  assert.equal(afterCookie.status, 401);
  const signIn = await call("/v1/auth/login", {
    body: { email: "erase@example.com", password: "the erase password" },
    ip: "198.51.100.31",
  });
  assert.equal(signIn.status, 401);
});
