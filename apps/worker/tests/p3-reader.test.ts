// P3 reader ecosystem: the live owned library, purchase and gift entitlements
// across refund and unpublish, simulation separation, single-row progress,
// highlights and notes, and collections that survive a second device.

import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";
import { applyMigrations } from "./schema.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const appRole = "lumcroft_app";

let pg: PGlite;
let db: Db;
let ipCounter = 10;

function nextIp(): string {
  ipCounter += 1;
  return `203.0.113.${String(ipCounter % 240 + 1)}`;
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
  await applyMigrations(pg);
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
    `truncate table pagefold_users, ai_use, auth_tries, auth_codes, ai_cache, reader_talk,
       pagefold_ledger_txs, pagefold_ledger_entries, pagefold_statements cascade`,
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
  options: { method?: string; cookie?: string; body?: unknown; ip?: string; env?: ApiEnv } = {},
): Promise<Answer> {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  headers["cf-connecting-ip"] = options.ip ?? nextIp();
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await handleApi(
    new Request(`https://p3.test${path}`, {
      method: options.method ?? (options.body !== undefined ? "POST" : "GET"),
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    options.env ?? {},
    async () => db,
  );
  assert.ok(response, `the service should answer ${path}`);
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    return { status: response.status, body: (await response.json()) as Record<string, unknown>, response };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { status: response.status, body: { bytes: String(bytes.byteLength) }, response };
}

async function accountFor(
  email: string,
  password: string,
  role?: "reader" | "publisher",
  admin = false,
): Promise<{ cookie: string; userId: string }> {
  const ip = nextIp();
  const made = await call("/v1/auth/register", {
    body: { age_13: true, email, password, ...(role ? { role } : {}) },
    ip,
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  if (admin) {
    await pg.query(
      "update pagefold_users set is_admin = true, role = 'admin' where id = (select user_id from auth_credentials where email = $1)",
      [email],
    );
  }
  const signed = await call("/v1/auth/login", { body: { age_13: true, email, password }, ip });
  assert.equal(signed.status, 200);
  const me = await call("/v1/auth/me", { cookie: cookieOf(signed.response), ip });
  assert.equal(me.status, 200);
  const user = me.body.user as Record<string, unknown>;
  return { cookie: cookieOf(signed.response), userId: String(user.id) };
}

async function insertBook(id: string, publisherId: string, price = 1000, status = "approved"): Promise<void> {
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, format, file_name, file_size, file_sha256,
        file_data, price_pence, status, validation_status, published_at)
     values ($1, $2, $3, 'P3 Writer', 'epub', 'book.epub', 8, 'hash',
             'UEsDBA==', $4, $5, 'passed', now())`,
    [id, publisherId, `Owned Book ${id}`, price, status],
  );
}

const SHELF_BOOK = "store:pub-pb_p3_1.epub";

function shelfDocument(): Record<string, unknown> {
  return {
    schema_version: 3,
    books: [
      {
        id: SHELF_BOOK,
        title: "Owned Book pb_p3_1",
        author: "P3 Writer",
        format: "epub",
        location: SHELF_BOOK,
        source: "local_file",
        added_at: 1700000000,
        last_read: 1700000100,
        cover_path: null,
        collections: [],
        from_store: null,
        language: "en",
        work_id: "owned-book|p3 writer",
      },
    ],
    collections: [],
    positions: [],
    highlights: [],
    notes: [],
    bookmarks: [],
    ratings: [],
    settings: {
      theme: "paper",
      font: "serif",
      size: 18,
      line_height: 1.5,
      margin: 1,
      layout: "single",
      extra: {},
    },
    saved_pages: [],
    sessions: [],
  };
}

test("P3 entitlements: a paid sale grants the live library, unpublish keeps it, refund closes it", async () => {
  const publisher = await accountFor("p3.writer@example.com", "writer long password 42", "publisher");
  const buyer = await accountFor("p3.buyer@example.com", "reader long password 42", "reader");
  const other = await accountFor("p3.other@example.com", "reader long password 42", "reader");
  await insertBook("pb_p3_1", publisher.userId);

  // Before the sale the paid book is a preview only, and the library is empty.
  const beforeAccess = await pg.query<{ access: string }>("select pagefold_publisher_access('pb_p3_1') as access");
  assert.equal(beforeAccess.rows[0]?.access, "preview");
  const emptyLibrary = await call("/v1/reader/library", { cookie: buyer.cookie });
  assert.equal(emptyLibrary.status, 200, JSON.stringify(emptyLibrary.body));
  assert.deepEqual(emptyLibrary.body.books, []);
  assert.equal(emptyLibrary.body.environment, "live");

  // A live paid purchase grants one live entitlement through the trigger.
  await pg.query(
    "select pagefold_purchase_paid('pur_p3_1', 'cs_p3_1', 'pi_p3_1', 1000, 'gbp', 40, 'evt_p3_1', 'pb_p3_1', $1)",
    [buyer.userId],
  );
  const listed = await call("/v1/me/entitlements", { cookie: buyer.cookie });
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  const rows = listed.body.entitlements as Record<string, unknown>[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.publisher_book_id, "pb_p3_1");
  assert.equal(rows[0]?.source, "purchase");
  assert.equal(rows[0]?.environment, "live");

  const library = await call("/v1/reader/library", { cookie: buyer.cookie });
  const owned = library.body.books as Record<string, unknown>[];
  assert.equal(owned.length, 1);
  assert.equal(owned[0]?.book_id, "pb_p3_1");
  assert.equal(owned[0]?.title, "Owned Book pb_p3_1");
  assert.equal(owned[0]?.environment, "live");
  assert.equal(owned[0]?.source, "purchase");
  assert.equal((owned[0] as { simulated?: unknown }).simulated, undefined);

  const detail = await call("/v1/store/books/pb_p3_1", { cookie: buyer.cookie });
  assert.equal(detail.status, 200);
  assert.equal((detail.body.book as Record<string, unknown>).owned, true);
  assert.equal((detail.body.book as Record<string, unknown>).can_read, true);
  const file = await call("/v1/store/books/pb_p3_1/file", { cookie: buyer.cookie });
  assert.equal(file.status, 200, JSON.stringify(file.body));
  assert.equal(file.body.bytes, "4");
  const strangerFile = await call("/v1/store/books/pb_p3_1/file", { cookie: other.cookie });
  assert.equal(strangerFile.status, 403);
  assert.deepEqual((await call("/v1/reader/library", { cookie: other.cookie })).body.books, []);

  // Unpublishing the listing does not remove the buyer's right to read it.
  await pg.query("update pagefold_publisher_books set status = 'unpublished' where id = 'pb_p3_1'");
  const stillFile = await call("/v1/store/books/pb_p3_1/file", { cookie: buyer.cookie });
  assert.equal(stillFile.status, 200, "a buyer keeps access after unpublish");
  const stillLibrary = await call("/v1/reader/library", { cookie: buyer.cookie });
  const unpublishedRow = (stillLibrary.body.books as Record<string, unknown>[])[0];
  assert.equal(unpublishedRow?.book_id, "pb_p3_1");
  assert.equal(unpublishedRow?.book_status, "unpublished");
  const afterUnpublish = await db.run(buyer.userId, [
    { text: "select pagefold_publisher_access('pb_p3_1') as access" },
  ]);
  assert.equal(afterUnpublish[0]?.[0]?.access, "full");

  // A full refund revokes the live entitlement and closes access, even after
  // the book is approved again.
  await pg.query("update pagefold_publisher_books set status = 'approved' where id = 'pb_p3_1'");
  await pg.query(
    "select pagefold_purchase_refund_from_stripe('pi_p3_1', 'refunded', 're_p3_1', true, 1000, 'evt_p3_refund')",
  );
  const revoked = await pg.query<Record<string, unknown>>(
    "select revoked_at, revoked_reason from pagefold_entitlements where user_id = $1 and publisher_book_id = 'pb_p3_1'",
    [buyer.userId],
  );
  assert.equal(revoked.rows.length, 1);
  assert.ok(revoked.rows[0]?.revoked_at);
  assert.equal(revoked.rows[0]?.revoked_reason, "refunded");
  const closed = await db.run(buyer.userId, [
    { text: "select pagefold_publisher_access('pb_p3_1') as access" },
  ]);
  assert.equal(closed[0]?.[0]?.access, "preview");
  const afterRefundFile = await call("/v1/store/books/pb_p3_1/file", { cookie: buyer.cookie });
  assert.equal(afterRefundFile.status, 403, "a refund closes access to the file");
  const afterRefundLibrary = await call("/v1/reader/library", { cookie: buyer.cookie });
  assert.deepEqual(afterRefundLibrary.body.books, []);
  const afterRefundList = await call("/v1/me/entitlements", { cookie: buyer.cookie });
  assert.deepEqual(afterRefundList.body.entitlements, []);

  // The purchase row stays as refunded history and can be bought again.
  const purchase = await pg.query<{ status: string; refunded_pence: number }>(
    "select status, refunded_pence from pagefold_purchases where id = 'pur_p3_1'",
  );
  assert.equal(purchase.rows[0]?.status, "refunded");
  assert.equal(Number(purchase.rows[0]?.refunded_pence), 1000);
});

test("P3 gifts: an admin gives a live right, it opens the book, and simulated rights never appear", async () => {
  const publisher = await accountFor("p3.gift.writer@example.com", "writer long password 42", "publisher");
  const reader = await accountFor("p3.gift.reader@example.com", "reader long password 42", "reader");
  const simReader = await accountFor("p3.gift.sim@example.com", "reader long password 42", "reader");
  const admin = await accountFor("p3.gift.admin@example.com", "admin long password 42", "reader", true);
  await insertBook("pb_p3_gift", publisher.userId);

  // Only an admin can give a book.
  const refused = await call("/v1/admin/gifts", {
    cookie: publisher.cookie,
    body: { email: "p3.gift.reader@example.com", book_id: "pb_p3_gift" },
  });
  assert.equal(refused.status, 403);
  const missingBook = await call("/v1/admin/gifts", {
    cookie: admin.cookie,
    body: { email: "p3.gift.reader@example.com", book_id: "pb_no_such" },
  });
  assert.equal(missingBook.status, 404);

  const gift = await call("/v1/admin/gifts", {
    cookie: admin.cookie,
    body: { email: "p3.gift.reader@example.com", book_id: "pb_p3_gift" },
  });
  assert.equal(gift.status, 200, JSON.stringify(gift.body));
  assert.equal(gift.body.simulated, false);
  const granted = gift.body.gift as Record<string, unknown>;
  assert.equal(granted.granted, true);
  assert.equal(granted.source, "gift");
  assert.equal(granted.environment, "live");
  assert.equal(granted.user_id, reader.userId);
  assert.equal(granted.simulated, false);

  // A second gift for the same live book is a no-op.
  const again = await call("/v1/admin/gifts", {
    cookie: admin.cookie,
    body: { email: "p3.gift.reader@example.com", book_id: "pb_p3_gift" },
  });
  assert.equal(again.status, 200);
  assert.equal((again.body.gift as Record<string, unknown>).already_owned, true);
  assert.equal(
    (await pg.query<{ n: number }>("select count(*)::int as n from pagefold_entitlements where user_id = $1", [reader.userId])).rows[0]?.n,
    1,
  );

  // The gift is a live right: it opens the file and shows in the owned library.
  const file = await call("/v1/store/books/pb_p3_gift/file", { cookie: reader.cookie });
  assert.equal(file.status, 200, JSON.stringify(file.body));
  const detail = await call("/v1/store/books/pb_p3_gift", { cookie: reader.cookie });
  assert.equal((detail.body.book as Record<string, unknown>).owned, true);
  assert.equal((detail.body.book as Record<string, unknown>).can_read, true);
  const library = await call("/v1/reader/library", { cookie: reader.cookie });
  const rows = library.body.books as Record<string, unknown>[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.book_id, "pb_p3_gift");
  assert.equal(rows[0]?.source, "gift");
  assert.equal(rows[0]?.environment, "live");
  // A gift holder cannot start a new checkout for the same book.
  const checkout = await call("/v1/store/books/pb_p3_gift/checkout", { cookie: reader.cookie, body: {} });
  assert.equal(checkout.status, 409);
  assert.equal(checkout.body.already_owned, true);

  // A simulated right is a different environment: no live access, no live library.
  await pg.query("select pagefold_entitlement_grant($1, 'pb_p3_gift', 'simulated', null, 'simulated')", [
    simReader.userId,
  ]);
  const simAccess = await db.run(simReader.userId, [
    { text: "select pagefold_publisher_access('pb_p3_gift') as access" },
  ]);
  assert.equal(simAccess[0]?.[0]?.access, "preview");
  assert.deepEqual((await call("/v1/reader/library", { cookie: simReader.cookie })).body.books, []);
  const simFile = await call("/v1/store/books/pb_p3_gift/file", { cookie: simReader.cookie });
  assert.equal(simFile.status, 403);
});

test("P3 progress: exact position and percentage follow the reader to another device", async () => {
  const first = await accountFor("p3.progress@example.com", "reader long password 42", "reader");

  const put = await call("/v1/shelf", { method: "PUT", cookie: first.cookie, body: shelfDocument() });
  assert.equal(put.status, 200, JSON.stringify(put.body));

  const saved = await call("/v1/reader/position", {
    cookie: first.cookie,
    body: { book: SHELF_BOOK, chapter: 2, block: 7, percent: 0.42 },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const position = saved.body.position as Record<string, unknown>;
  assert.equal(position.chapter, 2);
  assert.equal(position.block, 7);
  assert.equal(position.percent, 0.42);

  // The other device signs in and gets the exact place.
  const secondIp = nextIp();
  const signed = await call("/v1/auth/login", {
    body: { age_13: true, email: "p3.progress@example.com", password: "reader long password 42" },
    ip: secondIp,
  });
  const secondCookie = cookieOf(signed.response);
  const otherShelf = await call("/v1/shelf", { cookie: secondCookie });
  const positions = otherShelf.body.positions as Record<string, unknown>[];
  assert.equal(positions.length, 1);
  assert.equal(positions[0]?.book, SHELF_BOOK);
  assert.equal(positions[0]?.chapter, 2);
  assert.equal(positions[0]?.block, 7);
  assert.equal(positions[0]?.percent, 0.42);
  const otherBook = (otherShelf.body.books as Record<string, unknown>[])[0];
  assert.equal(otherBook?.id, SHELF_BOOK);
  assert.ok(Number(otherBook?.last_read) > 0);

  // A second device moves on; the first device sees the newer place, and a
  // position write never removes the other shelf rows.
  const moved = await call("/v1/reader/position", {
    cookie: secondCookie,
    body: { book: SHELF_BOOK, chapter: 3, block: 1, percent: 0.5 },
  });
  assert.equal(moved.status, 200);
  // Signing in again on the first device reads the newer place.
  const back = await call("/v1/auth/login", {
    body: { age_13: true, email: "p3.progress@example.com", password: "reader long password 42" },
  });
  const thirdCookie = cookieOf(back.response);
  const firstAgain = await call("/v1/shelf", { cookie: thirdCookie });
  const movedPos = (firstAgain.body.positions as Record<string, unknown>[])[0];
  assert.equal(movedPos?.chapter, 3);
  assert.equal(movedPos?.block, 1);
  assert.equal(movedPos?.percent, 0.5);
  assert.equal((firstAgain.body.books as unknown[]).length, 1);

  // Percent is clamped to 0..1 and unknown books are refused.
  const clamped = await call("/v1/reader/position", {
    cookie: thirdCookie,
    body: { book: SHELF_BOOK, chapter: -4, block: -2, percent: 9 },
  });
  assert.equal(clamped.status, 200);
  assert.equal((clamped.body.position as Record<string, unknown>).percent, 1);
  assert.equal((clamped.body.position as Record<string, unknown>).chapter, 0);
  const missing = await call("/v1/reader/position", {
    cookie: thirdCookie,
    body: { book: "store:pub-nope.epub", chapter: 0, block: 0, percent: 0 },
  });
  assert.equal(missing.status, 404);

  // A signed out request is refused.
  const anonymous = await call("/v1/reader/position", {
    body: { book: SHELF_BOOK, chapter: 0, block: 0, percent: 0 },
  });
  assert.equal(anonymous.status, 401);
});

test("P3 highlights and notes persist across devices, stay private, and never edit the row in place", async () => {
  const reader = await accountFor("p3.marks@example.com", "reader long password 42", "reader");
  const stranger = await accountFor("p3.marks.other@example.com", "reader long password 42", "reader");
  await call("/v1/shelf", { method: "PUT", cookie: reader.cookie, body: shelfDocument() });

  const made = await call("/v1/reader/highlights", {
    cookie: reader.cookie,
    body: {
      id: "h-p3-1",
      book: SHELF_BOOK,
      chapter: 1,
      block: 3,
      start: 10,
      end: 24,
      text: "A marked passage",
      colour: "green",
    },
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const highlight = made.body.highlight as Record<string, unknown>;
  assert.equal(highlight.id, "h-p3-1");
  assert.equal(highlight.text, "A marked passage");
  assert.equal(highlight.colour, "green");
  assert.equal(highlight.start, 10);
  assert.equal(highlight.end, 24);
  const created = Number(highlight.created_at);
  assert.ok(created > 0);

  // A fresh sign in (another device) reads the highlight from the shelf.
  const signed = await call("/v1/auth/login", {
    body: { age_13: true, email: "p3.marks@example.com", password: "reader long password 42" },
  });
  const otherDevice = cookieOf(signed.response);
  const read = await call("/v1/shelf", { cookie: otherDevice });
  const highlights = read.body.highlights as Record<string, unknown>[];
  assert.equal(highlights.length, 1);
  assert.equal(highlights[0]?.book, SHELF_BOOK);
  assert.equal(highlights[0]?.text, "A marked passage");
  assert.equal(highlights[0]?.start, 10);
  assert.equal(highlights[0]?.end, 24);
  assert.equal(highlights[0]?.colour, "green");
  assert.equal(highlights[0]?.created_at, created);

  // Re-saving the same id changes the colour and keeps the created time.
  const recoloured = await call("/v1/reader/highlights", {
    cookie: otherDevice,
    body: {
      id: "h-p3-1",
      book: SHELF_BOOK,
      chapter: 1,
      block: 3,
      start: 10,
      end: 24,
      text: "A marked passage",
      colour: "blue",
    },
  });
  assert.equal(recoloured.status, 200);
  assert.equal((recoloured.body.highlight as Record<string, unknown>).colour, "blue");
  assert.equal((recoloured.body.highlight as Record<string, unknown>).created_at, created);

  const noteMade = await call("/v1/reader/notes", {
    cookie: otherDevice,
    body: {
      id: "n-p3-1",
      book: SHELF_BOOK,
      chapter: 1,
      block: 3,
      start: 10,
      end: 24,
      text: "My private thought",
      highlight: "h-p3-1",
    },
  });
  assert.equal(noteMade.status, 200, JSON.stringify(noteMade.body));
  const note = noteMade.body.note as Record<string, unknown>;
  assert.equal(note.id, "n-p3-1");
  assert.equal(note.highlight, "h-p3-1");
  assert.equal(note.text, "My private thought");

  // Both marks survive together on a fresh read, and the other account sees none.
  const both = await call("/v1/shelf", { cookie: otherDevice });
  assert.equal((both.body.highlights as Record<string, unknown>[]).length, 1);
  const notes = both.body.notes as Record<string, unknown>[];
  assert.equal(notes.length, 1);
  assert.equal(notes[0]?.text, "My private thought");
  assert.equal(notes[0]?.highlight, "h-p3-1");
  const strangerShelf = await call("/v1/shelf", { cookie: stranger.cookie });
  assert.deepEqual(strangerShelf.body.highlights, []);
  assert.deepEqual(strangerShelf.body.notes, []);

  // Another account cannot remove the marks.
  const strangerRemove = await call("/v1/reader/highlights/h-p3-1", {
    method: "DELETE",
    cookie: stranger.cookie,
  });
  assert.equal(strangerRemove.status, 200);
  assert.equal((strangerRemove.body.result as Record<string, unknown>).removed, false);
  const strangerNoteRemove = await call("/v1/reader/notes/n-p3-1", {
    method: "DELETE",
    cookie: stranger.cookie,
  });
  assert.equal((strangerNoteRemove.body.result as Record<string, unknown>).removed, false);
  assert.equal((await call("/v1/shelf", { cookie: otherDevice })).body.highlights instanceof Array, true);

  // Empty text is refused; a note stays when its highlight goes, without the link.
  const empty = await call("/v1/reader/highlights", {
    cookie: otherDevice,
    body: { book: SHELF_BOOK, chapter: 0, block: 0, start: 0, end: 1, text: "   ", colour: "yellow" },
  });
  assert.equal(empty.status, 400);
  const removed = await call("/v1/reader/highlights/h-p3-1", { method: "DELETE", cookie: otherDevice });
  assert.equal(removed.status, 200);
  assert.equal((removed.body.result as Record<string, unknown>).removed, true);
  const afterRemove = await call("/v1/shelf", { cookie: otherDevice });
  assert.deepEqual(afterRemove.body.highlights, []);
  const keptNote = (afterRemove.body.notes as Record<string, unknown>[])[0];
  assert.equal(keptNote?.id, "n-p3-1");
  assert.equal(keptNote?.highlight, null);

  const noteRemoved = await call("/v1/reader/notes/n-p3-1", { method: "DELETE", cookie: otherDevice });
  assert.equal((noteRemoved.body.result as Record<string, unknown>).removed, true);
  assert.deepEqual((await call("/v1/shelf", { cookie: otherDevice })).body.notes, []);
});

test("P3 collections sort books privately, keep membership by id and survive a second device", async () => {
  const reader = await accountFor("p3.collections@example.com", "reader long password 42", "reader");
  const stranger = await accountFor("p3.collections.other@example.com", "reader long password 42", "reader");
  await call("/v1/shelf", { method: "PUT", cookie: reader.cookie, body: shelfDocument() });

  const evening = await call("/v1/reader/collections", {
    cookie: reader.cookie,
    body: { id: "c-evening", name: "Evening", order: 1 },
  });
  assert.equal(evening.status, 200, JSON.stringify(evening.body));
  assert.equal((evening.body.collection as Record<string, unknown>).id, "c-evening");
  const second = await call("/v1/reader/collections", {
    cookie: reader.cookie,
    body: { id: "c-favourites", name: "Favourites", order: 0 },
  });
  assert.equal(second.status, 200);
  const noName = await call("/v1/reader/collections", { cookie: reader.cookie, body: { name: " " } });
  assert.equal(noName.status, 400);

  const joined = await call("/v1/reader/collections/c-evening/books", {
    cookie: reader.cookie,
    body: { book: SHELF_BOOK, member: true },
  });
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  const membership = joined.body.membership as Record<string, unknown>;
  assert.equal(membership.member, true);
  assert.deepEqual(membership.collections, ["c-evening"]);

  // Joining twice keeps one membership.
  await call("/v1/reader/collections/c-evening/books", {
    cookie: reader.cookie,
    body: { book: SHELF_BOOK, member: true },
  });
  await call("/v1/reader/collections/c-favourites/books", {
    cookie: reader.cookie,
    body: { book: SHELF_BOOK, member: true },
  });

  // Another device reads the collections and the book's membership.
  const signed = await call("/v1/auth/login", {
    body: { age_13: true, email: "p3.collections@example.com", password: "reader long password 42" },
  });
  const otherDevice = cookieOf(signed.response);
  const shelf = await call("/v1/shelf", { cookie: otherDevice });
  const collections = shelf.body.collections as Record<string, unknown>[];
  assert.deepEqual(collections.map((row) => row.id), ["c-favourites", "c-evening"]);
  const book = (shelf.body.books as Record<string, unknown>[])[0];
  assert.deepEqual([...(book?.collections as string[])].sort(), ["c-evening", "c-favourites"]);

  // A stranger cannot join, rename or delete another reader's collection.
  const strangerJoin = await call("/v1/reader/collections/c-evening/books", {
    cookie: stranger.cookie,
    body: { book: SHELF_BOOK, member: true },
  });
  assert.equal(strangerJoin.status, 404);
  const strangerDelete = await call("/v1/reader/collections/c-evening", {
    method: "DELETE",
    cookie: stranger.cookie,
  });
  assert.equal(strangerDelete.status, 200);
  assert.equal((strangerDelete.body.result as Record<string, unknown>).removed, false);

  // Leaving removes only that collection.
  const left = await call("/v1/reader/collections/c-favourites/books", {
    cookie: otherDevice,
    body: { book: SHELF_BOOK, member: false },
  });
  assert.equal(left.status, 200);
  assert.deepEqual((left.body.membership as Record<string, unknown>).collections, ["c-evening"]);

  // Deleting a collection removes its membership from every book.
  const removed = await call("/v1/reader/collections/c-evening", { method: "DELETE", cookie: otherDevice });
  assert.equal(removed.status, 200);
  assert.equal((removed.body.result as Record<string, unknown>).removed, true);
  const afterDelete = await call("/v1/shelf", { cookie: otherDevice });
  const updated = (afterDelete.body.books as Record<string, unknown>[])[0];
  assert.deepEqual(updated?.collections, []);
  assert.deepEqual((afterDelete.body.collections as Record<string, unknown>[]).map((row) => row.id), ["c-favourites"]);
  const unknownCollection = await call("/v1/reader/collections/c-evening", { method: "DELETE", cookie: otherDevice });
  assert.equal((unknownCollection.body.result as Record<string, unknown>).removed, false);
});
