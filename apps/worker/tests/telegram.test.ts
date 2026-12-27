// The Telegram mini app door: initData signature checks, one-time link codes,
// the linked session and its shelf, paid book gating, and unlinking.
//
// The database is PGlite with every migration the deployed Worker runs. The
// initData strings are built here the way Telegram builds them, with test bot
// tokens for the shelf bot and the contact bot; no live bot and no network are
// needed.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const appRole = "lumcroft_app";
// The shelf bot @lumcroft_shelf_bot signs the mini app in.
const SHELF_BOT_TOKEN = "9207385927:TEST-SHELF-BOT-TOKEN-FOR-UNIT-TESTS";
// The contact bot @artems_ai_assistent_bot sends contact form messages only.
const CONTACT_BOT_TOKEN = "8857616749:TEST-CONTACT-BOT-TOKEN-FOR-UNIT-TESTS";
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
];

let pg: PGlite;
let db: Db;
let ipCounter = 30;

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
    "truncate table pagefold_users, ai_use, auth_tries, auth_codes, ai_cache, reader_talk cascade",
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
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    ip?: string;
    env?: ApiEnv;
  } = {},
): Promise<Answer> {
  const headers: Record<string, string> = { "cf-connecting-ip": options.ip ?? nextIp() };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await handleApi(
    new Request(`https://telegram.test${path}`, {
      method: options.method ?? (options.body !== undefined ? "POST" : "GET"),
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    options.env ?? env,
    async () => db,
  );
  assert.ok(response, `the service should answer ${path}`);
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return { status: response.status, body: (await response.json()) as Record<string, unknown>, response };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    body: { bytes: String(bytes.byteLength), first: Array.from(bytes.slice(0, 5)).join(",") },
    response,
  };
}

const env: ApiEnv = { TELEGRAM_SHELF_BOT_TOKEN: SHELF_BOT_TOKEN, TELEGRAM_BOT_TOKEN: CONTACT_BOT_TOKEN };

async function login(email: string, password: string): Promise<string> {
  const signed = await call("/v1/auth/login", { body: { email, password } });
  assert.equal(signed.status, 200, JSON.stringify(signed.body));
  return cookieOf(signed.response);
}

async function accountFor(email: string, password: string): Promise<{ cookie: string; userId: string }> {
  const ip = nextIp();
  const made = await call("/v1/auth/register", {
    body: { age_13: true, email, password },
    ip,
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const signed = await call("/v1/auth/login", { body: { email, password }, ip });
  assert.equal(signed.status, 200, JSON.stringify(signed.body));
  const me = await call("/v1/auth/me", { cookie: cookieOf(signed.response), ip });
  assert.equal(me.status, 200);
  return { cookie: cookieOf(signed.response), userId: String((me.body.user as { id: string }).id) };
}

/// Build a Telegram WebApp initData string with a real HMAC for the token.
function initDataFor(
  user: { id: number; username?: string; first_name?: string; last_name?: string },
  options: { token?: string; authDate?: number; tamper?: (params: URLSearchParams) => void } = {},
): string {
  const params = new URLSearchParams();
  params.set("query_id", "AAHdF6IQAAAAAN0XohDhrOrc");
  params.set("user", JSON.stringify(user));
  params.set("auth_date", String(options.authDate ?? Math.floor(Date.now() / 1000)));
  params.set("signature", "c2lnbmF0dXJlLXRlc3Q");
  const check = [...params.entries()]
    .sort(([first], [second]) => (first < second ? -1 : first > second ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(options.token ?? SHELF_BOT_TOKEN).digest();
  const hash = createHmac("sha256", secret).update(check).digest("hex");
  params.set("hash", hash);
  options.tamper?.(params);
  return params.toString();
}

async function linkCodeFor(cookie: string): Promise<string> {
  const made = await call("/v1/telegram/link-code", { method: "POST", cookie, body: {} });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const code = String(made.body.code ?? "");
  assert.match(code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
  // The links carry the shelf bot, never the contact bot.
  assert.equal(made.body.start_url, `https://t.me/lumcroft_shelf_bot?startapp=${code}`);
  assert.equal(made.body.bot_url, "https://t.me/lumcroft_shelf_bot");
  return code;
}

function shelfWith(bookId: string, title: string, extra: Record<string, unknown> = {}) {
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
        collections: [],
        from_store: null,
        ...extra,
      },
    ],
    collections: [],
    positions: [],
    highlights: [],
    notes: [],
    bookmarks: [],
    ratings: [],
    sessions: [],
    saved_pages: [],
    settings: {
      theme: "leather",
      font: "serif",
      size: 18,
      line_height: 1.5,
      margin: 1,
      layout: "spread",
      extra: {},
    },
  };
}

test("signature: forged, wrongly keyed and stale initData are refused with no cookie", async () => {
  const account = await accountFor("tg.sig@example.com", "telegram password 42");
  const code = await linkCodeFor(account.cookie);
  const user = { id: 9001, username: "tg_sig", first_name: "Ada" };

  // A hash made for one user, with the user id changed afterwards.
  const tampered = initDataFor(user, {
    tamper: (params) => params.set("user", JSON.stringify({ ...user, id: 9002 })),
  });
  const wrongKey = initDataFor(user, { token: "987654321:ANOTHER-BOT-TOKEN" });
  // Signed with the contact bot token, which is set on the Worker too.
  const oldBotKey = initDataFor(user, { token: CONTACT_BOT_TOKEN });
  const stale = initDataFor(user, { authDate: Math.floor(Date.now() / 1000) - 2 * 60 * 60 });
  const future = initDataFor(user, { authDate: Math.floor(Date.now() / 1000) + 30 * 60 });

  for (const init_data of [tampered, wrongKey, oldBotKey, stale, future, "user=%7B%7D&auth_date=1", ""]) {
    const refused = await call("/v1/telegram/session", {
      body: { init_data, code },
    });
    assert.equal(refused.status, 401, `bad initData must be refused: ${init_data.slice(0, 60)}`);
    assert.equal(refused.body.verified, false);
    assert.equal(refused.response.headers.get("set-cookie"), null, "a refused sign in sets no cookie");
  }

  // No link was made by the refused calls.
  const link = await call("/v1/telegram/link", { cookie: account.cookie });
  assert.equal(link.status, 200);
  assert.equal(link.body.linked, false);
});

test("link: a one-time code links Telegram, signs in, and the shelf is the user's own", async () => {
  const first = await accountFor("tg.first@example.com", "telegram password 42");
  const second = await accountFor("tg.second@example.com", "telegram password 43");
  const saved = await call("/v1/shelf", {
    method: "PUT",
    cookie: first.cookie,
    body: shelfWith("book-first", "First Reader's Book"),
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const savedOther = await call("/v1/shelf", {
    method: "PUT",
    cookie: second.cookie,
    body: shelfWith("book-second", "Second Reader's Book"),
  });
  assert.equal(savedOther.status, 200, JSON.stringify(savedOther.body));

  const code = await linkCodeFor(first.cookie);
  // Only the hash of the code is stored.
  const stored = await pg.query<{ code_hash: string }>("select code_hash from pagefold_telegram_link_codes");
  assert.equal(stored.rows.length, 1);
  assert.notEqual(stored.rows[0]?.code_hash, code);
  assert.match(String(stored.rows[0]?.code_hash), /^[0-9a-f]{64}$/);

  const tgUser = { id: 7001, username: "first_tg", first_name: "First" };
  const linked = await call("/v1/telegram/session", {
    body: { init_data: initDataFor(tgUser), code },
  });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  const setCookie = linked.response.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Lax/);
  const tgCookie = cookieOf(linked.response);
  assert.ok(tgCookie.length > 20);

  // The session belongs to the first account, and its shelf holds only its books.
  const me = await call("/v1/auth/me", { cookie: tgCookie });
  assert.equal(me.status, 200);
  assert.equal((me.body.user as { id: string }).id, first.userId);
  assert.equal((me.body.user as { email: string }).email, "tg.first@example.com");
  const shelf = await call("/v1/shelf", { cookie: tgCookie });
  assert.equal(shelf.status, 200);
  const books = shelf.body.books as { id: string }[];
  assert.deepEqual(books.map((book) => book.id), ["book-first"]);

  // The code works once.
  const reused = await call("/v1/telegram/session", {
    body: { init_data: initDataFor({ id: 7002 }), code },
  });
  assert.equal(reused.status, 400);
  assert.equal(reused.response.headers.get("set-cookie"), null);
  const wrong = await call("/v1/telegram/session", {
    body: { init_data: initDataFor({ id: 7002 }), code: "ZZZZZZZZ" },
  });
  assert.equal(wrong.status, 400);

  // Opening the mini app again signs in with initData alone.
  const again = await call("/v1/telegram/session", {
    body: { init_data: initDataFor(tgUser) },
  });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  const againShelf = await call("/v1/shelf", { cookie: cookieOf(again.response) });
  assert.deepEqual((againShelf.body.books as { id: string }[]).map((book) => book.id), ["book-first"]);
  // A new sign in rotates the session token, as on the website: the previous
  // Telegram session and the website session that made the code both stop.
  const oldAfter = await call("/v1/shelf", { cookie: tgCookie });
  assert.equal(oldAfter.status, 401);
  const websiteAfter = await call("/v1/shelf", { cookie: first.cookie });
  assert.equal(websiteAfter.status, 401);
  const firstFresh = await login("tg.first@example.com", "telegram password 42");

  // A Telegram account that was never linked gets no session.
  const stranger = await call("/v1/telegram/session", {
    body: { init_data: initDataFor({ id: 7003 }) },
  });
  assert.equal(stranger.status, 401);
  assert.equal(stranger.body.verified, true);
  assert.equal(stranger.body.linked, false);
  assert.equal(stranger.response.headers.get("set-cookie"), null);

  // A Telegram account linked to one Lumcroft account cannot take a code for
  // another one; the linked owner is told the same and keeps its link.
  const secondCode = await linkCodeFor(second.cookie);
  const conflict = await call("/v1/telegram/session", {
    body: { init_data: initDataFor(tgUser), code: secondCode },
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.response.headers.get("set-cookie"), null);
  const still = await call("/v1/telegram/link", { cookie: second.cookie });
  assert.equal(still.body.linked, false);
  const owner = await call("/v1/telegram/link", { cookie: firstFresh });
  assert.equal(owner.body.linked, true);
  assert.equal(owner.body.username, "first_tg");
  assert.equal(owner.body.name, "First");

  // An expired code is refused.
  const secondCode2 = await linkCodeFor(second.cookie);
  await pg.query("update pagefold_telegram_link_codes set expires_at = now() - interval '1 minute' where used_at is null");
  const expired = await call("/v1/telegram/session", {
    body: { init_data: initDataFor({ id: 7004 }), code: secondCode2 },
  });
  assert.equal(expired.status, 400);
  assert.equal(expired.response.headers.get("set-cookie"), null);
});

test("paid book: a Telegram session without purchase gets no file and no full text", async () => {
  const publisher = await accountFor("tg.publisher@example.com", "publisher password 42");
  const buyer = await accountFor("tg.buyer@example.com", "buyer password 42");
  const other = await accountFor("tg.other@example.com", "other password 42");
  const bookId = "pb_tg_paid_book";
  const secret = "PAID-SECRET-SENTENCE-FOR-TELEGRAM-TEST";
  const document = {
    schema_version: 2,
    metadata: { title: "Paid Book", author: "A Writer", language: "en" },
    chapters: [
      {
        title: "Chapter 1",
        blocks: [
          { type: "heading", level: 2, content: { text: "Chapter 1", spans: [] } },
          { type: "paragraph", content: { text: secret, spans: [] } },
        ],
      },
    ],
  };
  const preview = {
    chapters: [{ title: "Preview", blocks: [{ type: "paragraph", content: { text: "A short free preview.", spans: [] } }] }],
    words: 4,
    total_words: 100,
    percent: 4,
  };
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, format, file_name, file_data, cover_type, cover_data, document_json, preview_json, price_pence, status)
     values ($1, $2, 'Paid Book', 'A Writer', 'epub', 'book.epub', 'UEsDBA==', 'image/png', 'iVBORw0KGgo=', $3::jsonb, $4::jsonb, 499, 'approved')`,
    [bookId, publisher.userId, JSON.stringify(document), JSON.stringify(preview)],
  );

  const code = await linkCodeFor(buyer.cookie);
  const linked = await call("/v1/telegram/session", {
    body: { init_data: initDataFor({ id: 8001, username: "buyer_tg" }), code },
  });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  const tgCookie = cookieOf(linked.response);

  // The shelf can name the store book, but the shelf answer carries no text of it.
  const saved = await call("/v1/shelf", {
    method: "PUT",
    cookie: tgCookie,
    body: shelfWith(bookId, "Paid Book", {
      source: "store",
      location: `store:pub-${bookId}.epub`,
      from_store: { id: `pub-${bookId}`, source: "publisher" },
    }),
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const shelf = await call("/v1/shelf", { cookie: tgCookie });
  assert.equal(shelf.status, 200);
  assert.equal(JSON.stringify(shelf.body).includes(secret), false);

  // No purchase: no file, preview-only content, and the detail says not owned.
  const lockedFile = await call(`/v1/store/books/${bookId}/file`, { cookie: tgCookie });
  assert.equal(lockedFile.status, 403);
  assert.equal(lockedFile.body.locked, true);
  assert.equal(lockedFile.body.bytes, undefined);
  const lockedContent = await call(`/v1/store/books/${bookId}/content`, { cookie: tgCookie });
  assert.equal(lockedContent.status, 200);
  assert.equal(lockedContent.body.full, false);
  assert.equal(lockedContent.body.document, undefined);
  assert.equal(JSON.stringify(lockedContent.body).includes(secret), false);
  const detail = await call(`/v1/store/books/${bookId}`, { cookie: tgCookie });
  assert.equal(detail.status, 200);
  assert.equal((detail.body.book as Record<string, unknown>).owned, false);
  assert.equal((detail.body.book as Record<string, unknown>).can_read, false);

  // After a paid purchase the same session reads the full text and the file.
  await pg.query(
    `insert into pagefold_purchases
       (id, book_id, buyer_id, publisher_id, amount_pence, currency, status, paid_at)
     values ('pur_tg_paid_test', $1, $2, $3, 499, 'gbp', 'paid', now())`,
    [bookId, buyer.userId, publisher.userId],
  );
  const boughtContent = await call(`/v1/store/books/${bookId}/content`, { cookie: tgCookie });
  assert.equal(boughtContent.status, 200);
  assert.equal(boughtContent.body.full, true);
  assert.ok(boughtContent.body.document);
  const boughtFile = await call(`/v1/store/books/${bookId}/file`, { cookie: tgCookie });
  assert.equal(boughtFile.status, 200);

  // Another Telegram session still has no access.
  const otherCode = await linkCodeFor(other.cookie);
  const otherLinked = await call("/v1/telegram/session", {
    body: { init_data: initDataFor({ id: 8002, username: "other_tg" }), code: otherCode },
  });
  assert.equal(otherLinked.status, 200);
  const otherFile = await call(`/v1/store/books/${bookId}/file`, {
    cookie: cookieOf(otherLinked.response),
  });
  assert.equal(otherFile.status, 403);
});

test("unlink: DELETE removes the link and the Telegram sign in stops", async () => {
  const account = await accountFor("tg.unlink@example.com", "telegram password 44");
  const tgUser = { id: 8101, username: "unlink_me" };
  const code = await linkCodeFor(account.cookie);
  const linked = await call("/v1/telegram/session", { body: { init_data: initDataFor(tgUser), code } });
  assert.equal(linked.status, 200);

  // The website session removes the link.
  // The link sign in rotated the session, as every sign in does, so the old
  // website cookie is gone. Sign in again on the website to manage the link.
  assert.equal((await call("/v1/auth/me", { cookie: account.cookie })).status, 401);
  const site = await login("tg.unlink@example.com", "telegram password 44");
  const removed = await call("/v1/telegram/link", { method: "DELETE", cookie: site });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.unlinked, true);
  assert.equal(removed.body.linked, false);
  const status = await call("/v1/telegram/link", { cookie: site });
  assert.equal(status.body.linked, false);

  // The Telegram sign in no longer works.
  const after = await call("/v1/telegram/session", { body: { init_data: initDataFor(tgUser) } });
  assert.equal(after.status, 401);
  assert.equal(after.body.linked, false);
  assert.equal(after.response.headers.get("set-cookie"), null);

  // Link again and remove it from the mini app session.
  const site2 = await login("tg.unlink@example.com", "telegram password 44");
  const code2 = await linkCodeFor(site2);
  const linked2 = await call("/v1/telegram/session", { body: { init_data: initDataFor(tgUser), code: code2 } });
  assert.equal(linked2.status, 200);
  const removedByTg = await call("/v1/telegram/link", {
    method: "DELETE",
    cookie: cookieOf(linked2.response),
  });
  assert.equal(removedByTg.status, 200);
  assert.equal(removedByTg.body.unlinked, true);

  // Without a session the link routes answer 401.
  const signedOut = await call("/v1/telegram/link");
  assert.equal(signedOut.status, 401);
  const signedOutDelete = await call("/v1/telegram/link", { method: "DELETE" });
  assert.equal(signedOutDelete.status, 401);
});

test("link-code: needs a signed-in account, is capped, and erasure removes the link", async () => {
  const signedOut = await call("/v1/telegram/link-code", { method: "POST", body: {} });
  assert.equal(signedOut.status, 401);

  const account = await accountFor("tg.erase@example.com", "telegram password 45");
  for (let index = 0; index < 5; index += 1) {
    const made = await call("/v1/telegram/link-code", { method: "POST", cookie: account.cookie, body: {} });
    assert.equal(made.status, 200);
  }
  const capped = await call("/v1/telegram/link-code", { method: "POST", cookie: account.cookie, body: {} });
  assert.equal(capped.status, 429);

  // Link the second account, then erase it: both Telegram rows go.
  const second = await accountFor("tg.erase.three@example.com", "telegram password 47");
  const code = await linkCodeFor(second.cookie);
  const linked = await call("/v1/telegram/session", {
    body: { init_data: initDataFor({ id: 8201 }), code },
  });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  const erased = await call("/v1/me", { method: "DELETE", cookie: cookieOf(linked.response) });
  assert.equal(erased.status, 200, JSON.stringify(erased.body));
  const left = await pg.query<{ count: number }>(
    "select (select count(*) from pagefold_telegram_links where user_id = $1)::int as links, (select count(*) from pagefold_telegram_link_codes where user_id = $1)::int as codes",
    [second.userId],
  );
  assert.equal(left.rows[0]?.links, 0);
  assert.equal(left.rows[0]?.codes, 0);
});

test("bots: the session check needs the shelf bot token, and contact messages keep the contact bot", async () => {
  const account = await accountFor("tg.bots@example.com", "telegram password 46");
  const code = await linkCodeFor(account.cookie);
  const user = { id: 8301, username: "bots_tg" };

  // A signature made with the contact bot token is refused, even though that
  // token is set on the Worker.
  const signedByContact = initDataFor(user, { token: CONTACT_BOT_TOKEN });
  const refused = await call("/v1/telegram/session", { body: { init_data: signedByContact, code } });
  assert.equal(refused.status, 401);
  assert.equal(refused.body.verified, false);
  assert.equal(refused.response.headers.get("set-cookie"), null);

  // Without the shelf bot token the session route is off: 503 and no cookie,
  // even with a valid shelf signature and the contact token still set.
  const contactOnly: ApiEnv = { TELEGRAM_BOT_TOKEN: CONTACT_BOT_TOKEN };
  const off = await call("/v1/telegram/session", {
    body: { init_data: initDataFor(user), code },
    env: contactOnly,
  });
  assert.equal(off.status, 503);
  assert.equal(off.response.headers.get("set-cookie"), null);
  const noTokens = await call("/v1/telegram/session", {
    body: { init_data: initDataFor(user), code },
    env: {},
  });
  assert.equal(noTokens.status, 503);
  assert.equal(noTokens.response.headers.get("set-cookie"), null);

  // The shelf token links and signs in, and the status names the shelf bot.
  const linked = await call("/v1/telegram/session", { body: { init_data: initDataFor(user), code } });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  const status = await call("/v1/telegram/link", { cookie: cookieOf(linked.response) });
  assert.equal(status.body.linked, true);
  assert.equal(status.body.bot, "lumcroft_shelf_bot");

  // Health tells the two bots apart.
  const health = await call("/health");
  assert.equal(health.body.telegram, "set");
  assert.equal(health.body.telegram_shelf, "set");
  const healthContactOnly = await call("/health", { env: contactOnly });
  assert.equal(healthContactOnly.body.telegram, "set");
  assert.equal(healthContactOnly.body.telegram_shelf, "unset");

  // The contact form still sends through the contact bot token.
  const sent: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    sent.push(String(input));
    return Response.json({ ok: true, result: { message_id: 1 } });
  }) as typeof fetch;
  try {
    const message = await call("/v1/contact/telegram", {
      body: { name: "Ada", email: "ada@example.com", message: "Hello from the contact form." },
    });
    assert.equal(message.status, 200, JSON.stringify(message.body));
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0], `https://api.telegram.org/bot${CONTACT_BOT_TOKEN}/sendMessage`);
  assert.ok(!sent.some((url) => url.includes(SHELF_BOT_TOKEN)));
});
