// Legal and privacy audit checks: age at sign-up, full account erasure, and
// account isolation on the user-data routes.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const appRole = "lumcroft_app";

let pg: PGlite;
let db: Db;
let ipCounter = 200;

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
    "0022_api_mcp.sql",
    "0023_api_mcp_hardening.sql",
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
  options: { method?: string; cookie?: string; body?: unknown; ip?: string } = {},
): Promise<Answer> {
  const headers: Record<string, string> = { "cf-connecting-ip": options.ip ?? nextIp() };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.body !== undefined) headers["content-type"] = "application/json";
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
  return { status: response.status, body: (await response.json()) as Record<string, unknown>, response };
}

const env: ApiEnv = {};

async function accountFor(
  email: string,
  password: string,
  role: "reader" | "publisher" = "reader",
): Promise<{ cookie: string; userId: string }> {
  const ip = nextIp();
  const made = await call(env, "/v1/auth/register", {
    body: { age_13: true, email, password, role },
    ip,
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const signed = await call(env, "/v1/auth/login", { body: { email, password }, ip });
  assert.equal(signed.status, 200, JSON.stringify(signed.body));
  const me = await call(env, "/v1/auth/me", { cookie: cookieOf(signed.response), ip });
  assert.equal(me.status, 200);
  return { cookie: cookieOf(signed.response), userId: String((me.body.user as { id: string }).id) };
}

test("age: sign-up needs confirmation that the person is 13 or older", async () => {
  const missing = await call(env, "/v1/auth/register", {
    body: { email: "no-age@example.com", password: "a long age password 42" },
  });
  assert.equal(missing.status, 400);
  assert.match(String(missing.body.error), /13/);
  const young = await call(env, "/v1/auth/register", {
    body: { age_13: false, email: "young@example.com", password: "a long age password 42" },
  });
  assert.equal(young.status, 400);
  const ok = await call(env, "/v1/auth/register", {
    body: { age_13: true, email: "ok-age@example.com", password: "a long age password 42" },
  });
  assert.equal(ok.status, 200);
});

function fullShelf(bookId: string) {
  return {
    schema_version: 3,
    books: [
      {
        id: bookId,
        title: "Private Book",
        author: "A Writer",
        format: "epub",
        location: "/books/private.epub",
        source: "local_file",
        added_at: 1,
        last_read: 2,
        cover_path: null,
        collections: ["private-collection"],
        from_store: null,
      },
    ],
    collections: [{ id: "private-collection", name: "Private shelf", order: 1 }],
    positions: [{ book: bookId, chapter: 1, block: 2, percent: 12.5, updated_at: 3 }],
    highlights: [
      {
        id: "private-highlight",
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
        id: "private-note",
        book: bookId,
        chapter: 1,
        block: 2,
        text: "A private thought.",
        highlight: "private-highlight",
        created_at: 5,
      },
    ],
    bookmarks: [{ id: "private-bookmark", book: bookId, chapter: 1, block: 2, label: "Here" }],
    ratings: [{ book: bookId, stars: 4, note: "Private rating note", updated_at: 6 }],
    sessions: [{ id: "private-session", book: bookId, start: 10, end: 20, pages: 3, words: 900 }],
    saved_pages: [
      {
        id: "private-page",
        url: "https://example.com/private",
        title: "Private Page",
        blocks: [],
        chapters: [],
        saved_at: 7,
        next: null,
      },
    ],
    settings: {
      theme: "paper",
      font: "serif",
      size: 18,
      line_height: 1.5,
      margin: 1,
      layout: "spread",
      extra: { language: "en" },
    },
  };
}

async function count(sql: string, values: unknown[]): Promise<number> {
  const result = await pg.query<{ count: number }>(sql, values);
  return Number(result.rows[0]?.count ?? 0);
}

test("erasure: a reader with data in every table leaves no personal row behind", async () => {
  const reader = await accountFor("erase.reader@example.com", "reader erase password 42");
  const email = "erase.reader@example.com";
  const shelf = await call(env, "/v1/shelf", { method: "PUT", cookie: reader.cookie, body: fullShelf("private-book") });
  assert.equal(shelf.status, 200, JSON.stringify(shelf.body));
  const stats = await call(env, "/v1/stats", {
    cookie: reader.cookie,
    body: { date: "2026-12-23", seconds: 120, pages: 4, books_finished: 1 },
  });
  assert.equal(stats.status, 200, JSON.stringify(stats.body));
  await pg.query(
    "insert into pagefold_chosen_copies (user_id, work_id, book_id, language) values ($1, 'work-1', 'private-book', 'en')",
    [reader.userId],
  );
  await pg.query(
    "insert into auth_codes (email, code_hash, expires_at) values ($1, 'hash-code', now() + interval '10 minutes')",
    [email],
  );
  await pg.query(
    "insert into auth_password_resets (token_hash, email, expires_at) values ('hash-reset', $1, now() + interval '1 hour')",
    [email],
  );
  await pg.query(
    "insert into pagefold_publisher_terms (user_id, version) values ($1, '2026-12-16')",
    [reader.userId],
  );

  const erased = await call(env, "/v1/me", { method: "DELETE", cookie: reader.cookie });
  assert.equal(erased.status, 200, JSON.stringify(erased.body));

  const user = await pg.query<{ email: string | null; display_name: string | null; notify_email: boolean; is_admin: boolean }>(
    "select email, display_name, notify_email, is_admin from pagefold_users where id = $1",
    [reader.userId],
  );
  assert.equal(user.rows[0]?.email, null);
  assert.equal(user.rows[0]?.display_name, null);
  assert.equal(user.rows[0]?.notify_email, false);
  assert.equal(user.rows[0]?.is_admin, false);

  for (const table of [
    "pagefold_shelf_state",
    "pagefold_books",
    "pagefold_collections",
    "pagefold_positions",
    "pagefold_highlights",
    "pagefold_notes",
    "pagefold_bookmarks",
    "pagefold_ratings",
    "pagefold_reading_sessions",
    "pagefold_saved_pages",
    "pagefold_settings",
    "pagefold_chosen_copies",
    "pagefold_reading_stats",
    "pagefold_notifications",
    "pagefold_publisher_terms",
    "auth_sessions",
    "auth_credentials",
  ]) {
    const left = await count(`select count(*)::int as count from ${table} where user_id = $1`, [reader.userId]);
    assert.equal(left, 0, `${table} still holds rows for the erased account`);
  }
  assert.equal(await count("select count(*)::int as count from auth_codes where email = $1", [email]), 0);
  assert.equal(await count("select count(*)::int as count from auth_password_resets where email = $1", [email]), 0);

  // The old cookie stops working.
  const me = await call(env, "/v1/me", { cookie: reader.cookie });
  assert.equal(me.status, 401);
});

test("erasure: a publisher book file and cover are removed, accounting keeps only anonymous records", async () => {
  const publisher = await accountFor("erase.publisher@example.com", "publisher erase password 42", "publisher");
  const buyer = await accountFor("erase.buyer@example.com", "buyer erase password 42");
  await pg.query("update pagefold_users set display_name = $1 where id = $2", ["Erase Press", publisher.userId]);
  const bookId = "pb_erase_publisher_book";
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, format, file_name, file_data, cover_type, cover_data, document_json, preview_json, price_pence, status)
     values ($1, $2, 'Paid Book', 'A Writer', 'epub', 'book.epub', 'UEsDBA==', 'image/png', 'iVBORw0KGgo=', '{"chapters":[]}'::jsonb, '{"chapters":[]}'::jsonb, 499, 'approved')`,
    [bookId, publisher.userId],
  );
  await pg.query(
    `insert into pagefold_publisher_events (book_id, kind) values ($1, 'preview')`,
    [bookId],
  );
  const purchaseId = "pur_erase_publisher_test";
  await pg.query(
    `insert into pagefold_purchases
       (id, book_id, buyer_id, publisher_id, amount_pence, currency, status, paid_at)
     values ($1, $2, $3, $4, 499, 'gbp', 'paid', now())`,
    [purchaseId, bookId, buyer.userId, publisher.userId],
  );
  await pg.query(
    `insert into pagefold_publisher_payouts (publisher_id, month, status, reference, paid_at)
     values ($1, '2026-11', 'paid', 'REF-ERASE', now())`,
    [publisher.userId],
  );

  // Paid sales block erasure until the sale is refunded.
  const blocked = await call(env, "/v1/me", { method: "DELETE", cookie: publisher.cookie });
  assert.equal(blocked.status, 409);

  await pg.query("update pagefold_purchases set status = 'refunded', refunded_at = now() where id = $1", [purchaseId]);
  const erased = await call(env, "/v1/me", { method: "DELETE", cookie: publisher.cookie });
  assert.equal(erased.status, 200, JSON.stringify(erased.body));

  const book = await pg.query<{
    status: string;
    file_data: string;
    cover_data: string | null;
    document_json: unknown;
    preview_json: unknown;
  }>("select status, file_data, cover_data, document_json, preview_json from pagefold_publisher_books where id = $1", [bookId]);
  assert.equal(book.rows.length, 1);
  assert.equal(book.rows[0]?.status, "unpublished");
  assert.equal(book.rows[0]?.file_data, "");
  assert.equal(book.rows[0]?.cover_data, null);
  assert.deepEqual(book.rows[0]?.document_json, {});
  assert.deepEqual(book.rows[0]?.preview_json, {});

  const purchase = await pg.query<{ amount_pence: number; status: string; publisher_name: string }>(
    "select amount_pence, status, publisher_name from pagefold_purchases where id = $1",
    [purchaseId],
  );
  assert.equal(purchase.rows.length, 1);
  assert.equal(Number(purchase.rows[0]?.amount_pence), 499);
  assert.equal(purchase.rows[0]?.status, "refunded");
  assert.equal(purchase.rows[0]?.publisher_name, "Lumcroft publisher");

  const payout = await pg.query<{ count: number }>(
    "select count(*)::int as count from pagefold_publisher_payouts where publisher_id = $1",
    [publisher.userId],
  );
  assert.equal(Number(payout.rows[0]?.count), 1);
  assert.equal(
    await count("select count(*)::int as count from pagefold_publisher_events where book_id = $1", [bookId]),
    0,
  );
  const user = await pg.query<{ email: string | null; display_name: string | null }>(
    "select email, display_name from pagefold_users where id = $1",
    [publisher.userId],
  );
  assert.equal(user.rows[0]?.email, null);
  assert.equal(user.rows[0]?.display_name, null);
});

test("access: signed out and as user A, private routes never return user B's data", async () => {
  const userA = await accountFor("access.a@example.com", "access password A 42", "publisher");
  const userB = await accountFor("access.b@example.com", "access password B 42", "publisher");
  assert.equal((await call(env, "/v1/shelf", { method: "PUT", cookie: userA.cookie, body: fullShelf("book-a") })).status, 200);
  assert.equal((await call(env, "/v1/shelf", { method: "PUT", cookie: userB.cookie, body: fullShelf("book-b") })).status, 200);
  assert.equal(
    (await call(env, "/v1/stats", { cookie: userB.cookie, body: { date: "2026-12-23", seconds: 60, pages: 1 } })).status,
    200,
  );
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, format, file_name, file_data, status)
     values ('pb-b-book', $1, 'B Private Book', 'B Writer', 'epub', 'b.epub', 'UEsDBA==', 'approved')`,
    [userB.userId],
  );
  const notice = await pg.query<{ id: string }>(
    "select id::text as id from pagefold_notifications where user_id = $1 limit 1",
    [userB.userId],
  );
  const noticeId = String(notice.rows[0]?.id ?? "");
  assert.ok(noticeId);

  const signedOut: [string, string][] = [
    ["GET", "/v1/me"],
    ["GET", "/v1/shelf"],
    ["GET", "/v1/stats"],
    ["GET", "/v1/books/book-b"],
    ["DELETE", "/v1/books/book-b"],
    ["GET", "/v1/notifications"],
    ["GET", "/v1/notifications/preference"],
    ["POST", `/v1/notifications/${noticeId}/read`],
    ["GET", "/v1/publisher/me"],
    ["GET", "/v1/publisher/dashboard"],
    ["GET", "/v1/publisher/books/pb-b-book"],
    ["GET", "/v1/admin/stats"],
    ["GET", "/v1/admin/users"],
    ["DELETE", "/v1/me"],
  ];
  for (const [method, path] of signedOut) {
    const answer = await call(env, path, { method });
    assert.equal(answer.status, 401, `${method} ${path} must refuse a signed out caller`);
  }

  assert.equal((await call(env, "/v1/books/book-b", { cookie: userA.cookie })).status, 404);
  assert.equal((await call(env, "/v1/books/book-b?user_id=" + userB.userId, { cookie: userA.cookie })).status, 404);
  assert.equal((await call(env, "/v1/books/book-b", { method: "DELETE", cookie: userA.cookie })).status, 404);
  assert.equal((await call(env, `/v1/notifications/${noticeId}/read`, { method: "POST", cookie: userA.cookie })).status, 404);
  assert.equal((await call(env, "/v1/publisher/books/pb-b-book", { cookie: userA.cookie })).status, 404);
  assert.equal((await call(env, "/v1/admin/stats", { cookie: userA.cookie })).status, 403);
  assert.equal((await call(env, "/v1/admin/users", { cookie: userA.cookie })).status, 403);

  const shelfA = await call(env, "/v1/shelf?user_id=" + userB.userId, { cookie: userA.cookie });
  assert.equal(shelfA.status, 200);
  const booksA = shelfA.body.books as { id: string }[];
  assert.deepEqual(booksA.map((book) => book.id), ["book-a"]);

  const statsA = await call(env, "/v1/stats?user_id=" + userB.userId, { cookie: userA.cookie });
  assert.equal(statsA.status, 200);
  assert.deepEqual(statsA.body.days, []);

  const noticesA = await call(env, "/v1/notifications", { cookie: userA.cookie });
  assert.equal(noticesA.status, 200);
  const listA = noticesA.body.notifications as { user_id?: string }[];
  assert.ok(listA.every((item) => item.user_id === undefined));

  const dashboardA = await call(env, "/v1/publisher/dashboard", { cookie: userA.cookie });
  assert.equal(dashboardA.status, 200);
  assert.ok(!JSON.stringify(dashboardA.body).includes("B Private Book"));
});
