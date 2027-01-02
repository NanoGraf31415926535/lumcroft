// The audit checks of piece G13, tested against a real Postgres (PGlite).
//
// B. User isolation: a second user reads, changes or deletes nothing of the first.
// C. Sessions: cookie flags, rotation on a new sign in, sign out, password change.
// D. Email codes: hashed, one use, ten minutes, throttled, and no email oracle.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import { TOO_MANY, hashToken, sha256Hex } from "../src/auth.ts";
import type { Db, Query } from "../src/db.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const appRole = "lumcroft_app";

let pg: PGlite;
let db: Db;
let ipCounter = 10;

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
  } = {},
): Promise<Answer> {
  const headers: Record<string, string> = {};
  if (options.cookie) {
    headers.cookie = options.cookie;
  }
  headers["cf-connecting-ip"] = options.ip ?? "198.51.100.9";
  Object.assign(headers, options.headers ?? {});
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const pendingWork: Promise<unknown>[] = [];
  const response = await handleApi(
    new Request(`https://shelf.test${path}`, {
      method: options.method ?? (options.body === undefined ? "GET" : "POST"),
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    env,
    async () => db,
    (promise) => {
      pendingWork.push(promise);
    },
  );
  assert.ok(response, `the service should answer ${path}`);
  const answer = { status: response.status, body: (await response.json()) as Record<string, unknown>, response };
  // Background mail work is awaited here so the mail stub has seen it.
  await Promise.allSettled(pendingWork);
  return answer;
}

const env: ApiEnv = {};

async function accountFor(email: string, password: string): Promise<{ cookie: string; userId: string }> {
  const ip = nextIp();
  const made = await call(env, "/v1/auth/register", { body: { age_13: true, email, password }, ip });
  assert.equal(made.status, 200);
  const signed = await call(env, "/v1/auth/login", { body: { age_13: true, email, password }, ip });
  assert.equal(signed.status, 200);
  const me = await call(env, "/v1/auth/me", { cookie: cookieOf(signed.response), ip });
  assert.equal(me.status, 200);
  return {
    cookie: cookieOf(signed.response),
    userId: String((me.body.user as { id: string }).id),
  };
}

function shelfWithOneBook(bookId: string, title: string) {
  return {
    schema_version: 3,
    books: [
      {
        id: bookId,
        title,
        author: "A Writer",
        format: "epub",
        location: `/books/${bookId}.epub`,
        source: "local_file",
        added_at: 1,
        last_read: 2,
        cover_path: null,
        collections: ["collection-secret"],
        from_store: null,
      },
    ],
    collections: [{ id: "collection-secret", name: "Secret shelf", order: 1 }],
    positions: [{ book: bookId, chapter: 1, block: 2, percent: 12.5, updated_at: 3 }],
    highlights: [
      {
        id: "highlight-secret",
        book: bookId,
        chapter: 1,
        block: 2,
        text: "A private line.",
        colour: "yellow",
        created_at: 4,
      },
    ],
    notes: [
      {
        id: "note-secret",
        book: bookId,
        chapter: 1,
        block: 2,
        text: "A private thought.",
        highlight: "highlight-secret",
        created_at: 5,
      },
    ],
    bookmarks: [{ id: "bookmark-secret", book: bookId, chapter: 1, block: 2, label: "Here" }],
    ratings: [{ book: bookId, stars: 3.5, note: "Private.", updated_at: 6 }],
    settings: { theme: "paper", font: "serif", size: 20, line_height: 1.6, margin: 1, layout: "single", extra: {} },
    saved_pages: [],
    sessions: [],
  };
}

// ---- B. User isolation ----

test("B: a second user reads, changes or deletes nothing of the first", async () => {
  const alice = await accountFor("alice-g13@example.com", "alice long password");
  const bob = await accountFor("bob-g13@example.com", "bob long password");
  assert.notEqual(alice.userId, bob.userId);

  // Alice has a book, a collection, a highlight, a note, a book mark and a position.
  const saved = await call(env, "/v1/shelf", {
    method: "PUT",
    cookie: alice.cookie,
    body: shelfWithOneBook("book-alice", "Alice's book"),
    ip: nextIp(),
  });
  assert.equal(saved.status, 200);
  const aliceBook = await call(env, "/v1/books/book-alice", { cookie: alice.cookie, ip: nextIp() });
  assert.equal(aliceBook.status, 200);

  // Bob asks for every address there is, with his cookie.
  const bobMe = await call(env, "/v1/me", { cookie: bob.cookie, ip: nextIp() });
  assert.equal(bobMe.status, 200);
  assert.notEqual(valueOf(bobMe.body.user, "id"), alice.userId);

  const bobShelf = await call(env, "/v1/shelf", { cookie: bob.cookie, ip: nextIp() });
  assert.equal(bobShelf.status, 200);
  for (const key of ["books", "collections", "positions", "highlights", "notes", "bookmarks", "ratings"]) {
    assert.deepEqual(bobShelf.body[key], [], `Bob sees no ${key} of Alice`);
  }

  const bobRead = await call(env, "/v1/books/book-alice", { cookie: bob.cookie, ip: nextIp() });
  assert.equal(bobRead.status, 404);
  assert.match(String(bobRead.body.error), /not on your shelf/);

  // A changed id in the URL is just another missing book.
  const bobOther = await call(env, "/v1/books/book-alice-2", { cookie: bob.cookie, ip: nextIp() });
  assert.equal(bobOther.status, 404);

  // Bob writes a book with Alice's id: it is Bob's own book, Alice's is untouched.
  const bobWrite = await call(env, "/v1/books/book-alice", {
    method: "PUT",
    cookie: bob.cookie,
    body: { id: "book-alice", title: "Bob's book", source: "local_file" },
    ip: nextIp(),
  });
  assert.equal(bobWrite.status, 200);
  const aliceStill = await call(env, "/v1/books/book-alice", { cookie: alice.cookie, ip: nextIp() });
  assert.equal(aliceStill.status, 200);
  assert.equal(valueOf(aliceStill.body.book, "title"), "Alice's book");

  // Bob deletes the id: only his copy goes.
  const bobDelete = await call(env, "/v1/books/book-alice", {
    method: "DELETE",
    cookie: bob.cookie,
    ip: nextIp(),
  });
  assert.equal(bobDelete.status, 200);
  const aliceAfter = await call(env, "/v1/books/book-alice", { cookie: alice.cookie, ip: nextIp() });
  assert.equal(aliceAfter.status, 200);

  // Without a cookie every address refuses.
  for (const [method, path] of [
    ["GET", "/v1/me"],
    ["GET", "/v1/shelf"],
    ["GET", "/v1/books/book-alice"],
    ["DELETE", "/v1/me"],
  ] as const) {
    const refused = await call(env, path, { method, ip: nextIp() });
    assert.equal(refused.status, 401, `${method} ${path} without a cookie`);
    assert.equal(refused.body.error, "Sign in to use your shelf.");
  }

  // Bob erases his account: Alice's account and shelf are still there.
  const bobErase = await call(env, "/v1/me", { method: "DELETE", cookie: bob.cookie, ip: nextIp() });
  assert.equal(bobErase.status, 200);
  const aliceAgain = await call(env, "/v1/shelf", { cookie: alice.cookie, ip: nextIp() });
  assert.equal(aliceAgain.status, 200);
  assert.equal((aliceAgain.body.books as { id: string }[])[0]?.id, "book-alice");
  assert.equal((aliceAgain.body.highlights as { id: string }[])[0]?.id, "highlight-secret");
  assert.equal((aliceAgain.body.notes as { id: string }[])[0]?.id, "note-secret");
  assert.equal((aliceAgain.body.collections as { id: string }[])[0]?.id, "collection-secret");

  // The rows in Postgres belong to Alice alone.
  const owned = await pg.query(
    `select
       (select count(*)::int from pagefold_books where user_id = $1) as books,
       (select count(*)::int from pagefold_highlights where user_id = $1) as highlights,
       (select count(*)::int from pagefold_notes where user_id = $1) as notes,
       (select count(*)::int from pagefold_collections where user_id = $1) as collections,
       (select count(*)::int from pagefold_books where user_id = $2) as bob_books`,
    [alice.userId, bob.userId],
  );
  const counts = owned.rows[0] as Record<string, number>;
  assert.equal(counts.books, 1);
  assert.equal(counts.highlights, 1);
  assert.equal(counts.notes, 1);
  assert.equal(counts.collections, 1);
  assert.equal(counts.bob_books, 0);
});

function valueOf(value: unknown, key: string): unknown {
  return value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
}

// ---- C. Sessions ----

test("H1: the proxy client IP keeps a separate rate-limit bucket per visitor", async () => {
  const proxyEnv: ApiEnv = { PAGEFOLD_PROXY_SECRET: "proxy-secret-for-security-test" };
  const proof = "proxy-secret-for-security-test";
  const via = (ip: string) => ({ "x-pagefold-proxy": proof, "x-pagefold-client-ip": ip });

  // Five sign-up tries from one visitor through the proxy fill that bucket.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const made = await call(proxyEnv, "/v1/auth/register", {
      body: { age_13: true, email: `proxied-${String(attempt)}@example.com`, password: "a long proxied password" },
      ip: "10.0.0.1",
      headers: via("203.0.113.201"),
    });
    assert.equal(made.status, 200);
  }
  const sixth = await call(proxyEnv, "/v1/auth/register", {
    body: { age_13: true, email: "proxied-6@example.com", password: "a long proxied password" },
    ip: "10.0.0.1",
    headers: via("203.0.113.201"),
  });
  assert.equal(sixth.status, 429);

  // Another visitor through the same proxy is not blocked.
  const other = await call(proxyEnv, "/v1/auth/register", {
    body: { age_13: true, email: "proxied-other@example.com", password: "a long proxied password" },
    ip: "10.0.0.1",
    headers: via("203.0.113.202"),
  });
  assert.equal(other.status, 200);

  // A forged client IP header without the shared proof cannot pick a bucket.
  const forged = await call(proxyEnv, "/v1/auth/register", {
    body: { age_13: true, email: "proxied-forged@example.com", password: "a long proxied password" },
    ip: "198.51.100.77",
    headers: { "x-pagefold-client-ip": "203.0.113.201" },
  });
  assert.equal(forged.status, 200);
});

test("L2: CORS grants credentials only to the allowlisted origin, and HSTS is set", async () => {
  const corsEnv: ApiEnv = { PAGEFOLD_ALLOWED_ORIGIN: "https://lumcroft.pages.dev" };
  const ask = async (origin?: string) => {
    const headers: Record<string, string> = origin === undefined ? {} : { origin };
    const response = await handleApi(
      new Request("https://shelf.test/health", { headers }),
      corsEnv,
      async () => db,
    );
    assert.ok(response);
    return response;
  };
  const evil = await ask("https://evil.example");
  assert.equal(evil.headers.get("access-control-allow-origin"), null);
  assert.equal(evil.headers.get("access-control-allow-credentials"), null);
  assert.equal(evil.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
  const opaque = await ask("null");
  assert.equal(opaque.headers.get("access-control-allow-origin"), null);
  assert.equal(opaque.headers.get("access-control-allow-credentials"), null);
  const none = await ask();
  assert.equal(none.headers.get("access-control-allow-origin"), null);
  assert.equal(none.headers.get("access-control-allow-credentials"), null);
  const good = await ask("https://lumcroft.pages.dev");
  assert.equal(good.headers.get("access-control-allow-origin"), "https://lumcroft.pages.dev");
  assert.equal(good.headers.get("access-control-allow-credentials"), "true");
});

test("C: the cookie carries HttpOnly, Secure and SameSite=Lax", async () => {
  const ip = nextIp();
  const email = "cookie-g13@example.com";
  const made = await call(env, "/v1/auth/register", { body: { age_13: true, email, password: "a long cookie password" }, ip });
  assert.equal(made.status, 200);
  const signed = await call(env, "/v1/auth/login", { body: { email, password: "a long cookie password" }, ip });
  assert.equal(signed.status, 200);
  const raw = signed.response.headers.get("set-cookie") ?? "";
  assert.match(raw, /^pagefold_session=[A-Za-z0-9_-]{43};/);
  assert.match(raw, /HttpOnly/);
  assert.match(raw, /Secure/);
  assert.match(raw, /SameSite=Lax/);
  assert.match(raw, /Path=\//);
  assert.match(raw, /Max-Age=2592000/);
});

test("C: a new sign in rotates the token and the old token stops working", async () => {
  const ip = nextIp();
  const email = "rotate-g13@example.com";
  const password = "a long rotate password";
  await call(env, "/v1/auth/register", { body: { age_13: true, email, password }, ip });
  const first = await call(env, "/v1/auth/login", { body: { age_13: true, email, password }, ip });
  const firstCookie = cookieOf(first.response);
  const second = await call(env, "/v1/auth/login", { body: { age_13: true, email, password }, ip });
  const secondCookie = cookieOf(second.response);
  assert.notEqual(firstCookie, secondCookie);

  const oldMe = await call(env, "/v1/auth/me", { cookie: firstCookie, ip });
  assert.equal(oldMe.status, 401);
  const newMe = await call(env, "/v1/auth/me", { cookie: secondCookie, ip });
  assert.equal(newMe.status, 200);

  const userId = String((newMe.body.user as { id: string }).id);
  const rows = await pg.query("select count(*)::int as count from auth_sessions where user_id = $1", [userId]);
  assert.equal((rows.rows[0] as { count: number }).count, 1);
});

test("C: sign out deletes the row and clears the cookie", async () => {
  const account = await accountFor("signout-g13@example.com", "a long signout password");
  const out = await call(env, "/v1/auth/logout", { method: "POST", cookie: account.cookie, ip: nextIp() });
  assert.equal(out.status, 200);
  assert.match(out.response.headers.get("set-cookie") ?? "", /Max-Age=0/);
  const rows = await pg.query("select count(*)::int as count from auth_sessions where user_id = $1", [
    account.userId,
  ]);
  assert.equal((rows.rows[0] as { count: number }).count, 0);
  const me = await call(env, "/v1/auth/me", { cookie: account.cookie, ip: nextIp() });
  assert.equal(me.status, 401);
});

test("C: changing the password keeps this session, ends every other one and swaps the password", async () => {
  const email = "password-g13@example.com";
  const oldPassword = "the old long password";
  const newPassword = "the new long password";
  const account = await accountFor(email, oldPassword);
  const ip = nextIp();

  // Another device of the same account.
  const other = "another-device-token-value-for-the-test";
  await pg.query(
    "insert into auth_sessions (token_hash, user_id, expires_at) values ($1, $2, $3)",
    [await hashToken(other), account.userId, new Date(Date.now() + 86_400_000).toISOString()],
  );

  const wrong = await call(env, "/v1/auth/password", {
    method: "POST",
    cookie: account.cookie,
    body: { current_password: "not the password", new_password: newPassword },
    ip,
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.error, "That password is not right. Try again.");

  const short = await call(env, "/v1/auth/password", {
    method: "POST",
    cookie: account.cookie,
    body: { current_password: oldPassword, new_password: "short" },
    ip,
  });
  assert.equal(short.status, 400);
  assert.equal(short.body.error, "That password is too short. Use at least 10 characters.");

  const changed = await call(env, "/v1/auth/password", {
    method: "POST",
    cookie: account.cookie,
    body: { current_password: oldPassword, new_password: newPassword },
    ip,
  });
  assert.equal(changed.status, 200);
  assert.match(String(changed.body.message), /password is changed/);

  // This session still works; the other device is out.
  const here = await call(env, "/v1/auth/me", { cookie: account.cookie, ip });
  assert.equal(here.status, 200);
  const there = await call(env, "/v1/auth/me", {
    cookie: `pagefold_session=${other}`,
    ip,
  });
  assert.equal(there.status, 401);
  const sessions = await pg.query("select count(*)::int as count from auth_sessions where user_id = $1", [
    account.userId,
  ]);
  assert.equal((sessions.rows[0] as { count: number }).count, 1);

  // The old password no longer signs in; the new one does.
  const oldLogin = await call(env, "/v1/auth/login", { body: { email, password: oldPassword }, ip });
  assert.equal(oldLogin.status, 401);
  const newLogin = await call(env, "/v1/auth/login", { body: { email, password: newPassword }, ip });
  assert.equal(newLogin.status, 200);

  // Nobody signed in cannot change a password.
  const anon = await call(env, "/v1/auth/password", {
    method: "POST",
    body: { current_password: newPassword, new_password: "another long password" },
    ip,
  });
  assert.equal(anon.status, 401);
});

// ---- D. Email codes ----

const mailEnv: ApiEnv = { MAIL_API_KEY: "re_test_key_for_tests", MAIL_FROM: "Lumcroft <no-reply@example.com>" };

let sent: { to: string; text: string; code: string }[] = [];
const realFetch = globalThis.fetch;

async function withMailStub(): Promise<void> {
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
  // Notifications left pending by earlier tests are not part of this test.
  await pg.query("update pagefold_notifications set emailed_at = now() where emailed_at is null").catch(() => {});
  sent = [];
}

test("D: the code is sent once, stored hashed, works once and expires in ten minutes", async () => {
  await withMailStub();
  try {
    const email = "code-g13@example.com";
    const ip = nextIp();
    await call(env, "/v1/auth/register", { body: { age_13: true, email, password: "a long code password" }, ip });

    const asked = await call(mailEnv, "/v1/auth/code/request", { body: { email }, ip });
    assert.equal(asked.status, 200);
    assert.equal(asked.body.message, "We sent a six digit code to your email.");
    assert.equal(sent.length, 1);
    const code = sent[0]!.code;
    assert.match(code, /^\d{6}$/);
    assert.match(sent[0]!.text, /ten minutes/);

    // The table keeps the hash only, never the six digits.
    const rows = await pg.query("select code_hash from auth_codes where email = $1 order by created_at desc limit 1", [
      email,
    ]);
    const stored = String((rows.rows[0] as { code_hash: string }).code_hash);
    assert.notEqual(stored, code);
    assert.match(stored, /^[0-9a-f]{64}$/);
    assert.equal(stored, await sha256Hex(`${email}:${code}`));

    // Expiry is ten minutes from now.
    const expiry = await pg.query(
      "select extract(epoch from (expires_at - created_at))::int as seconds from auth_codes where email = $1 order by created_at desc limit 1",
      [email],
    );
    const seconds = (expiry.rows[0] as { seconds: number }).seconds;
    assert.ok(seconds >= 599 && seconds <= 601, `expiry was ${String(seconds)} seconds`);

    // A wrong code is refused with one sentence.
    const wrong = await call(env, "/v1/auth/code/verify", { body: { email, code: "000000" }, ip });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.error, "That code is wrong or has expired. Ask for a new one.");

    // The right code signs in...
    const good = await call(env, "/v1/auth/code/verify", { body: { email, code }, ip });
    assert.equal(good.status, 200);
    const cookie = cookieOf(good.response);
    const me = await call(env, "/v1/auth/me", { cookie, ip });
    assert.equal(me.status, 200);

    // ...and a second use of the same code fails.
    const again = await call(env, "/v1/auth/code/verify", { body: { email, code }, ip: nextIp() });
    assert.equal(again.status, 401);
    assert.equal(again.body.error, "That code is wrong or has expired. Ask for a new one.");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("D: a code that is more than ten minutes old is refused", async () => {
  await withMailStub();
  try {
    const email = "expired-g13@example.com";
    const ip = nextIp();
    await call(env, "/v1/auth/register", { body: { age_13: true, email, password: "a long expired password" }, ip });
    const asked = await call(mailEnv, "/v1/auth/code/request", { body: { email }, ip });
    assert.equal(asked.status, 200);
    const code = sent[0]!.code;
    await pg.query(
      "update auth_codes set created_at = now() - interval '11 minutes', expires_at = now() - interval '1 minute' where email = $1",
      [email],
    );
    const late = await call(env, "/v1/auth/code/verify", { body: { email, code }, ip });
    assert.equal(late.status, 401);
    assert.equal(late.body.error, "That code is wrong or has expired. Ask for a new one.");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("D: the code request and check never say whether the email has an account", async () => {
  await withMailStub();
  try {
    const knownEmail = "known-g13@example.com";
    const unknownEmail = "unknown-g13@example.com";
    const ip = nextIp();
    await call(env, "/v1/auth/register", { body: { age_13: true, email: knownEmail, password: "a long known password" }, ip });

    const known = await call(mailEnv, "/v1/auth/code/request", { body: { email: knownEmail }, ip });
    assert.equal(known.status, 200);
    assert.equal(sent.length, 1, "the registered address gets the code mail");
    const knownCode = sent[0]!.code;
    const unknown = await call(mailEnv, "/v1/auth/code/request", { body: { email: unknownEmail }, ip });
    assert.equal(known.status, unknown.status);
    assert.equal(unknown.status, 200);
    assert.deepEqual(known.body, unknown.body);
    assert.equal(sent.length, 1, "an unregistered address gets no mail");
    const unknownRows = await pg.query("select 1 from auth_codes where email = $1", [unknownEmail]);
    assert.equal(unknownRows.rows.length, 0, "an unregistered address gets no code row");

    // A code for an email with no account gets the same 401 as a wrong code.
    const noAccount = await call(env, "/v1/auth/code/verify", { body: { email: unknownEmail, code: knownCode }, ip });
    assert.equal(noAccount.status, 401);
    assert.equal(noAccount.body.error, "That code is wrong or has expired. Ask for a new one.");
    const badCode = await call(env, "/v1/auth/code/verify", { body: { email: knownEmail, code: "000000" }, ip });
    assert.equal(badCode.status, 401);
    assert.deepEqual(noAccount.body, badCode.body);
    assert.equal(knownCode.length, 6);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("D: code requests are throttled to five an hour for one email", async () => {
  await withMailStub();
  try {
    const email = "throttle-g13@example.com";
    const ip = nextIp();
    let lastStatus = 0;
    let lastBody: Record<string, unknown> = {};
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const answer = await call(mailEnv, "/v1/auth/code/request", { body: { email }, ip });
      lastStatus = answer.status;
      lastBody = answer.body;
    }
    assert.equal(lastStatus, 429);
    assert.equal(lastBody.error, TOO_MANY);
    await withMailStub();
  } finally {
    globalThis.fetch = realFetch;
  }
});
