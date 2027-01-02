// P0 foundation: author identity, pen names, consent records, works and
// editions, ledger and money rules, entitlements, erasure coverage and the
// server-side upload verification gate.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";
import { epubBase64, makeEpub, makeZip } from "./epub.ts";
import { applyMigrations, migrationFiles, migrationsFolder } from "./schema.ts";

const appRole = "lumcroft_app";
let pg: PGlite;
let db: Db;
let ipCounter = 10;

function nextIp(): string {
  ipCounter += 1;
  return `203.0.113.${String(ipCounter % 250)}`;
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
  await pg.exec(`
    truncate table pagefold_users, pagefold_publisher_books, pagefold_ledger_txs,
      pagefold_ledger_entries, pagefold_consent_records, pagefold_author_profiles,
      pagefold_works, pagefold_editions, pagefold_entitlements, pagefold_book_files,
      ai_use, auth_tries, auth_codes, ai_cache, reader_talk cascade
  `);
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
    new Request(`https://p0.test${path}`, {
      method: options.method ?? (options.body !== undefined ? "POST" : "GET"),
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    options.env ?? {},
    async () => db,
  );
  assert.ok(response, `the service should answer ${path}`);
  const body = (await response.json()) as Record<string, unknown>;
  return { status: response.status, body, response };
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
      "update pagefold_users set is_admin = true where id = (select user_id from auth_credentials where email = $1)",
      [email],
    );
  }
  const signed = await call("/v1/auth/login", { body: { age_13: true, email, password }, ip });
  assert.equal(signed.status, 200);
  const me = await call("/v1/auth/me", { cookie: cookieOf(signed.response), ip });
  assert.equal(me.status, 200);
  return { cookie: cookieOf(signed.response), userId: String((me.body.user as Record<string, unknown>).id) };
}

const PDF_BASE64 = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n").toString("base64");

function makeDocument(prefix: string) {
  return {
    schema_version: 2,
    metadata: { title: prefix, author: "Test Author", language: "en" },
    chapters: [
      {
        title: "Chapter 1",
        blocks: [
          {
            type: "paragraph",
            content: {
              text: Array.from(
                { length: 20 },
                (_, i) => `${prefix} client text sentence number ${String(i)} with plain words.`,
              ).join(" "),
              spans: [],
            },
          },
        ],
      },
    ],
  };
}

function bookBody(overrides: Record<string, unknown> = {}) {
  return {
    title: "The Foundation Book",
    author: "A. Writer",
    description: "A short book for testing.",
    language: "en",
    categories: ["Fiction"],
    tags: ["tests"],
    is_free: true,
    price_pence: 0,
    feedback_consent_reddit: false,
    file_name: "book.pdf",
    file_base64: PDF_BASE64,
    document: makeDocument("foundation"),
    ...overrides,
  };
}

async function insertListing(
  id: string,
  publisherId: string,
  options: { status?: string; price?: number } = {},
): Promise<void> {
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, description, language, format, file_name,
        file_size, file_sha256, file_data, document_json, preview_json, word_count,
        price_pence, status, validation_status, published_at)
     values ($1, $2, $3, 'A. Writer', 'A listing.', 'en', 'epub', 'book.epub', 8, 'hash',
             'UEsDBA==', $4::jsonb, '{}'::jsonb, 10, $5, $6, 'passed', now())`,
    [id, publisherId, `Book ${id}`, JSON.stringify(makeDocument("listing")), options.price ?? 0, options.status ?? "approved"],
  );
}

test("author identity: profile, pen names, public pages, consent records and RLS", async () => {
  const pub = await accountFor("author.one@example.com", "author long password 42", "publisher");
  const pubTwo = await accountFor("author.two@example.com", "author long password 43", "publisher");
  const reader = await accountFor("author.reader@example.com", "reader long password 42", "reader");

  const readerMe = await call("/v1/author/me", { cookie: reader.cookie });
  assert.equal(readerMe.status, 403);

  const me = await call("/v1/author/me", { cookie: pub.cookie });
  assert.equal(me.status, 200, JSON.stringify(me.body));
  const author = me.body.author as Record<string, unknown>;
  const profile = author.profile as Record<string, unknown>;
  assert.ok(typeof profile.slug === "string" && String(profile.slug).length >= 3);
  const penNames = author.pen_names as Record<string, unknown>[];
  assert.equal(penNames.length, 1);
  assert.equal(penNames[0]?.is_default, true);
  const defaultPenId = String(penNames[0]?.id);

  const saved = await call("/v1/author/profile", {
    method: "PUT",
    cookie: pub.cookie,
    body: {
      display_name: "Inkwell Press",
      slug: "inkwell-press",
      bio: "Writes quiet books.",
      website_url: "https://inkwell.example",
    },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const savedProfile = (saved.body.author as Record<string, unknown>).profile as Record<string, unknown>;
  assert.equal(savedProfile.slug, "inkwell-press");
  assert.equal(savedProfile.bio, "Writes quiet books.");

  const reserved = await call("/v1/author/profile", {
    method: "PUT",
    cookie: pub.cookie,
    body: { display_name: "Inkwell Press", slug: "admin", bio: "", website_url: "" },
  });
  assert.equal(reserved.status, 400);

  const badUrl = await call("/v1/author/profile", {
    method: "PUT",
    cookie: pub.cookie,
    body: { display_name: "Inkwell Press", slug: "inkwell-press", bio: "", website_url: "javascript:alert(1)" },
  });
  assert.equal(badUrl.status, 400);

  const taken = await call("/v1/author/profile", {
    method: "PUT",
    cookie: pubTwo.cookie,
    body: { display_name: "Other Press", slug: "inkwell-press", bio: "", website_url: "" },
  });
  assert.equal(taken.status, 409);
  const secondProfile = await call("/v1/author/profile", {
    method: "PUT",
    cookie: pubTwo.cookie,
    body: { display_name: "Other Press", slug: "other-press", bio: "", website_url: "" },
  });
  assert.equal(secondProfile.status, 200);

  const added = await call("/v1/author/pen-names", {
    cookie: pub.cookie,
    body: { name: "Second Quill", slug: "second-quill", bio: "A pen name." },
  });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const addedPen = added.body.pen_name as Record<string, unknown>;
  assert.equal(addedPen.is_default, false);
  const secondPenId = String(addedPen.id);

  const clash = await call("/v1/author/pen-names", {
    cookie: pub.cookie,
    body: { name: "Clash", slug: "second-quill" },
  });
  assert.equal(clash.status, 409);

  const list = await call("/v1/author/pen-names", { cookie: pub.cookie });
  assert.equal((list.body.pen_names as unknown[]).length, 2);

  const patched = await call(`/v1/author/pen-names/${secondPenId}`, {
    method: "PATCH",
    cookie: pub.cookie,
    body: { name: "Renamed Quill", bio: "Changed." },
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.equal((patched.body.pen_name as Record<string, unknown>).name, "Renamed Quill");

  const deleteDefault = await call(`/v1/author/pen-names/${defaultPenId}`, {
    method: "DELETE",
    cookie: pub.cookie,
  });
  assert.equal(deleteDefault.status, 400);

  const deleted = await call(`/v1/author/pen-names/${secondPenId}`, {
    method: "DELETE",
    cookie: pub.cookie,
  });
  assert.equal(deleted.status, 200);

  // Terms acceptance appends one consent record per version, not per click.
  const terms = await call("/v1/publisher/terms", {
    cookie: pub.cookie,
    body: { version: "2026-12-16", display_name: "Inkwell Press" },
  });
  assert.equal(terms.status, 200, JSON.stringify(terms.body));
  await call("/v1/publisher/terms", {
    cookie: pub.cookie,
    body: { version: "2026-12-16", display_name: "Inkwell Press" },
  });
  const consent = await pg.query<{ kind: string; version: string; text_hash: string }>(
    "select kind, version, text_hash from pagefold_consent_records where user_id = $1",
    [pub.userId],
  );
  assert.equal(consent.rows.length, 1);
  assert.equal(consent.rows[0]?.kind, "publisher_terms");
  assert.equal(consent.rows[0]?.version, "2026-12-16");
  assert.match(consent.rows[0]?.text_hash ?? "", /^[0-9a-f]{32}$/);

  await assert.rejects(
    pg.query("update pagefold_consent_records set version = 'tampered' where user_id = $1", [pub.userId]),
    /append-only/,
  );
  await assert.rejects(
    pg.query("delete from pagefold_consent_records where user_id = $1", [pub.userId]),
    /append-only/,
  );

  // Public pages show the profile and only approved listings with public columns.
  await insertListing("pb_public_ok", pub.userId, { status: "approved" });
  await insertListing("pb_public_draft", pub.userId, { status: "draft" });
  const publicProfile = await call("/v1/authors/inkwell-press");
  assert.equal(publicProfile.status, 200, JSON.stringify(publicProfile.body));
  assert.equal((publicProfile.body.author as Record<string, unknown>).display_name, "Inkwell Press");
  const publicBooks = await call("/v1/authors/inkwell-press/books");
  assert.equal(publicBooks.status, 200);
  const books = publicBooks.body.books as Record<string, unknown>[];
  assert.equal(books.length, 1);
  assert.equal(books[0]?.id, "pb_public_ok");
  assert.equal("file_data" in (books[0] ?? {}), false);
  assert.equal("document_json" in (books[0] ?? {}), false);
  assert.equal((await call("/v1/authors/no-such-author")).status, 404);

  // RLS: one author never reads another author's profile, and no claims sees none.
  const own = await db.run(pub.userId, [{ text: "select count(*)::int as n from pagefold_author_profiles" }]);
  assert.equal(own[0]?.[0]?.n, 1);
  const other = await db.run(pubTwo.userId, [{ text: "select count(*)::int as n from pagefold_author_profiles where user_id = $1", values: [pub.userId] }]);
  assert.equal(other[0]?.[0]?.n, 0);
  const anon = await db.run(null, [{ text: "select count(*)::int as n from pagefold_author_profiles" }]);
  assert.equal(anon[0]?.[0]?.n, 0);
  const otherPens = await db.run(pubTwo.userId, [{ text: "select count(*)::int as n from pagefold_pen_names" }]);
  assert.equal(otherPens[0]?.[0]?.n, 1);
});

test("works, editions, entitlement backfill and upload metadata backfill run from files", async () => {
  const local = await PGlite.create();
  try {
    const files = await migrationFiles();
    const upTo = async (max: string) => {
      for (const name of files) {
        if (name.slice(0, 4) > max) break;
        await local.exec(await readFile(join(migrationsFolder, name), "utf8"));
      }
    };
    await upTo("0025");
    await local.query("insert into pagefold_users (id, email, role) values ('u_backfill_pub', 'backfill@example.com', 'publisher'), ('u_backfill_reader', 'backfill.reader@example.com', 'reader')");
    await local.query(
      `insert into pagefold_publisher_books
         (id, publisher_id, title, author, format, file_name, file_size, file_sha256, file_data,
          document_json, price_pence, status)
       values ('pb_backfill', 'u_backfill_pub', 'Old Book', 'Old Author', 'epub', 'old.epub', 8,
               'hash', 'UEsDBA==', '{"chapters":[]}'::jsonb, 499, 'approved')`,
    );
    await local.query(
      "insert into pagefold_publisher_terms (user_id, version, accepted_at) values ('u_backfill_pub', '2026-12-16', now())",
    );
    await local.query(
      `insert into pagefold_purchases
         (id, book_id, buyer_id, publisher_id, amount_pence, status, paid_at)
       values ('pur_backfill', 'pb_backfill', 'u_backfill_reader', 'u_backfill_pub', 499, 'paid', now())`,
    );

    const authorFile = await readFile(join(migrationsFolder, "0026_works_editions.sql"), "utf8");
    const ledgerFile = await readFile(join(migrationsFolder, "0027_ledger_foundation.sql"), "utf8");
    const entitlementFile = await readFile(join(migrationsFolder, "0028_entitlements_foundation.sql"), "utf8");
    const uploadFile = await readFile(join(migrationsFolder, "0029_upload_verification.sql"), "utf8");

    await local.exec(authorFile);
    await local.exec(authorFile);
    const work = await local.query<{ id: string; title: string; pen_name_id: string | null }>(
      "select w.id, w.title, b.pen_name_id from pagefold_works w join pagefold_publisher_books b on b.work_id = w.id where b.id = 'pb_backfill'",
    );
    assert.equal(work.rows.length, 1);
    assert.equal(work.rows[0]?.title, "Old Book");
    assert.ok(work.rows[0]?.pen_name_id);
    const edition = await local.query<{ id: string }>(
      "select id from pagefold_editions where publisher_book_id = 'pb_backfill' and work_id = $1",
      [work.rows[0]?.id],
    );
    assert.equal(edition.rows.length, 1);
    assert.equal((await local.query<{ n: number }>("select count(*)::int as n from pagefold_works")).rows[0]?.n, 1);
    assert.equal((await local.query<{ n: number }>("select count(*)::int as n from pagefold_editions")).rows[0]?.n, 1);

    const shelfId = await local.query<{ id: string | null }>(
      "select pagefold_edition_shelf_id('pb_backfill') as id",
    );
    assert.equal(shelfId.rows[0]?.id, "store:pub-pb_backfill.epub");
    const reverse = await local.query<{ id: string | null }>(
      "select pagefold_shelf_id_publisher_book_id('store:pub-pb_backfill.epub') as id",
    );
    assert.equal(reverse.rows[0]?.id, "pb_backfill");
    assert.equal(
      (await local.query<{ id: string | null }>("select pagefold_shelf_id_publisher_book_id('store:other.epub') as id")).rows[0]?.id,
      null,
    );

    await local.exec(ledgerFile);
    await local.exec(entitlementFile);
    await local.exec(entitlementFile);
    const entitlements = await local.query<{ id: string; edition_id: string | null; source: string; environment: string }>(
      "select id, edition_id, source, environment from pagefold_entitlements where user_id = 'u_backfill_reader'",
    );
    assert.equal(entitlements.rows.length, 1);
    assert.equal(entitlements.rows[0]?.edition_id, edition.rows[0]?.id);
    assert.equal(entitlements.rows[0]?.source, "purchase");
    assert.equal(entitlements.rows[0]?.environment, "live");

    await local.exec(uploadFile);
    const book = await local.query<{ validation_status: string; sample_mode: string }>(
      "select validation_status, sample_mode from pagefold_publisher_books where id = 'pb_backfill'",
    );
    assert.equal(book.rows[0]?.validation_status, "pending");
    assert.equal(book.rows[0]?.sample_mode, "legacy");
    const file = await local.query<{ mime: string; object_key: string }>(
      "select mime, object_key from pagefold_book_files where book_id = 'pb_backfill'",
    );
    assert.equal(file.rows.length, 1);
    assert.equal(file.rows[0]?.mime, "application/epub+zip");
  } finally {
    await local.close();
  }
});

test("ledger: split rounding, idempotent posting, append-only and environment separation", async () => {
  const split = async (net: number) =>
    (await pg.query<{ s: { author: number; platform: number } }>("select pagefold_split_net($1) as s", [net])).rows[0]?.s;
  assert.deepEqual(await split(960), { author: 480, platform: 480, net: 960 });
  assert.deepEqual(await split(961), { author: 480, platform: 481, net: 961 });
  await assert.rejects(pg.query("select pagefold_split_net(-1)"), /negative/);

  const posted = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_sale('simulated', 'ext_sale_1', 'pur_sale_1', null, 'u_ledger_author', 'gbp', 1000, 40, 'test sale') as r",
  );
  const first = posted.rows[0]?.r;
  assert.equal(first?.posted, true);
  assert.equal(first?.net_pence, 960);
  assert.equal(first?.author_share_pence, 480);
  assert.equal(first?.platform_share_pence, 480);
  const txId = String(first?.tx_id);

  const balances = await pg.query<{ account: string; total: number }>(
    "select account, sum(amount_pence)::int as total from pagefold_ledger_entries where tx_id = $1 group by account order by account",
    [txId],
  );
  assert.deepEqual(
    Object.fromEntries(balances.rows.map((row) => [row.account, row.total])),
    { author: 480, platform: 480, processing: 40 },
  );

  const repeat = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_sale('simulated', 'ext_sale_1', 'pur_sale_1', null, 'u_ledger_author', 'gbp', 1000, 40, 'again') as r",
  );
  assert.equal(repeat.rows[0]?.r?.posted, false);
  assert.equal(repeat.rows[0]?.r?.tx_id, txId);
  assert.equal((await pg.query<{ n: number }>("select count(*)::int as n from pagefold_ledger_txs where external_id = 'ext_sale_1'")).rows[0]?.n, 1);
  const entryCount = (await pg.query<{ n: number }>("select count(*)::int as n from pagefold_ledger_entries where tx_id = $1", [txId])).rows[0]?.n;

  // Same external id in the live environment is a separate transaction.
  const live = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_sale('live', 'ext_sale_1', 'pur_sale_1', null, 'u_ledger_author', 'gbp', 1000, 40, 'live sale') as r",
  );
  assert.equal(live.rows[0]?.r?.posted, true);
  assert.notEqual(live.rows[0]?.r?.tx_id, txId);
  assert.equal((await pg.query<{ n: number }>("select count(*)::int as n from pagefold_ledger_entries where tx_id = $1", [txId])).rows[0]?.n, entryCount);

  await assert.rejects(
    pg.query("select pagefold_ledger_post_sale('simulated', 'ext_bad', null, null, 'u', 'gbp', 100, 101)"),
    /processing fee/,
  );
  await assert.rejects(
    pg.query("select pagefold_ledger_post_sale('sandbox', 'ext_bad', null, null, 'u', 'gbp', 100, 10)"),
    /environment/,
  );
  await assert.rejects(
    pg.query("select pagefold_ledger_post_sale('live', 'ext_bad', null, null, 'u', 'GBP', 100, 10)"),
    /currency/,
  );

  await assert.rejects(pg.query("update pagefold_ledger_txs set memo = 'edit' where id = $1", [txId]), /append-only/);
  await assert.rejects(pg.query("delete from pagefold_ledger_txs where id = $1", [txId]), /append-only/);
  await assert.rejects(pg.query("update pagefold_ledger_entries set amount_pence = 1 where tx_id = $1", [txId]), /append-only/);
  await assert.rejects(pg.query("delete from pagefold_ledger_entries where tx_id = $1", [txId]), /append-only/);

  // RLS: the author reads only their own transactions; an admin reads all.
  await pg.query(
    `insert into pagefold_users (id, email, role, is_admin) values
       ('u_ledger_author', 'ledger.author@example.com', 'publisher', false),
       ('u_ledger_other', 'ledger.other@example.com', 'publisher', false),
       ('u_ledger_admin', 'ledger.admin@example.com', 'reader', true)`,
  );
  const own = await db.run("u_ledger_author", [{ text: "select count(*)::int as n from pagefold_ledger_txs" }]);
  assert.equal(own[0]?.[0]?.n, 2);
  const stranger = await db.run("u_ledger_other", [{ text: "select count(*)::int as n from pagefold_ledger_txs" }]);
  assert.equal(stranger[0]?.[0]?.n, 0);
  const admin = await db.run("u_ledger_admin", [{ text: "select count(*)::int as n from pagefold_ledger_txs" }]);
  assert.equal(admin[0]?.[0]?.n, 2);
});

test("entitlements survive unpublish, are unique per active key, and list for the buyer", async () => {
  const pub = await accountFor("ent.pub@example.com", "publisher long password 42", "publisher");
  const buyer = await accountFor("ent.buyer@example.com", "buyer long password 42", "reader");
  const other = await accountFor("ent.other@example.com", "other long password 42", "reader");
  await insertListing("pb_ent", pub.userId, { status: "approved", price: 499 });

  const granted = await pg.query<{ g: Record<string, unknown> }>(
    "select pagefold_entitlement_grant($1, $2, 'purchase', null, 'live') as g",
    [buyer.userId, "pb_ent"],
  );
  assert.equal(granted.rows[0]?.g?.granted, true);
  const again = await pg.query<{ g: Record<string, unknown> }>(
    "select pagefold_entitlement_grant($1, $2, 'purchase', null, 'live') as g",
    [buyer.userId, "pb_ent"],
  );
  assert.equal(again.rows[0]?.g?.granted, false);
  assert.equal((await pg.query<{ n: number }>("select count(*)::int as n from pagefold_entitlements where user_id = $1", [buyer.userId])).rows[0]?.n, 1);

  const accessAs = async (userId: string) =>
    (await db.run(userId, [{ text: "select pagefold_publisher_access($1) as access", values: ["pb_ent"] }]))[0]?.[0]?.access;
  assert.equal(await accessAs(buyer.userId), "full");
  assert.equal(await accessAs(other.userId), "preview");

  await pg.query("update pagefold_publisher_books set status = 'unpublished' where id = 'pb_ent'");
  assert.equal(await accessAs(buyer.userId), "full");
  assert.equal(await accessAs(other.userId), "none");

  // A simulated right never grants live access.
  await pg.query("select pagefold_entitlement_grant($1, $2, 'simulated', null, 'simulated')", [other.userId, "pb_ent"]);
  assert.equal(await accessAs(other.userId), "none");

  const listed = await call("/v1/me/entitlements", { cookie: buyer.cookie });
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  const rows = listed.body.entitlements as Record<string, unknown>[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.publisher_book_id, "pb_ent");
  assert.equal(rows[0]?.book_status, "unpublished");
  assert.equal(rows[0]?.title, "Book pb_ent");

  const own = await db.run(buyer.userId, [{ text: "select count(*)::int as n from pagefold_entitlements" }]);
  assert.equal(own[0]?.[0]?.n, 1);
  const stranger = await db.run(other.userId, [{ text: "select count(*)::int as n from pagefold_entitlements where user_id = $1", values: [buyer.userId] }]);
  assert.equal(stranger[0]?.[0]?.n, 0);
});

test("erasure covers every P0 table and keeps only append-only records", async () => {
  const pub = await accountFor("erase.author@example.com", "erase long password 42", "publisher");
  const terms = await call("/v1/publisher/terms", {
    cookie: pub.cookie,
    body: { version: "2026-12-16", display_name: "Erase Author" },
  });
  assert.equal(terms.status, 200);
  const me = await call("/v1/author/me", { cookie: pub.cookie });
  const authorId = String(((me.body.author as Record<string, unknown>).profile as Record<string, unknown>).id);
  const penId = String((((me.body.author as Record<string, unknown>).pen_names as Record<string, unknown>[])[0] ?? {}).id);
  await insertListing("pb_erase", pub.userId, { status: "approved", price: 499 });
  await pg.query(
    `insert into pagefold_works (id, author_id, pen_name_id, slug, title)
     values ('wk_erase', $1, $2, 'erase-work', 'Erase Work')`,
    [authorId, penId],
  );
  await pg.query("update pagefold_publisher_books set work_id = 'wk_erase', pen_name_id = $1 where id = 'pb_erase'", [penId]);
  await pg.query(
    "insert into pagefold_editions (id, work_id, publisher_book_id, format) values ('ed_erase', 'wk_erase', 'pb_erase', 'epub')",
  );
  await pg.query("select pagefold_entitlement_grant($1, 'pb_erase', 'gift', null, 'live')", [pub.userId]);
  await pg.query(
    "select pagefold_ledger_post_sale('simulated', 'ext_erase', null, 'pb_erase', $1, 'gbp', 1000, 40)",
    [pub.userId],
  );
  await pg.query("insert into pagefold_book_files (book_id, storage, object_key, bytes, sha256, mime) values ('pb_erase', 'db_inline', 'pb_erase/book.epub', 8, 'hash', 'application/epub+zip')");

  // Snapshot of P0 tables from the migration files, so a missed table fails.
  const p0Tables = new Set<string>();
  for (const name of await migrationFiles()) {
    if (Number(name.slice(0, 4)) < 24) continue;
    const sql = await readFile(join(migrationsFolder, name), "utf8");
    for (const match of sql.matchAll(/create table if not exists (pagefold_[a-z_]+)/g)) {
      if (match[1]) p0Tables.add(match[1]);
    }
  }
  const expected = [
    "pagefold_author_profiles",
    "pagefold_pen_names",
    "pagefold_consent_records",
    "pagefold_editions",
    "pagefold_ledger_txs",
    "pagefold_ledger_entries",
    "pagefold_entitlements",
    "pagefold_book_files",
    "pagefold_removal_requests",
    "pagefold_book_prices",
    "pagefold_series",
    "pagefold_series_items",
    "pagefold_works",
    "pagefold_statements",
    // P5 community tables (migrations 0039 to 0041).
    "pagefold_community_consents",
    "pagefold_reader_profiles",
    "pagefold_follows",
    "pagefold_reading_lists",
    "pagefold_reading_list_items",
    "pagefold_book_clubs",
    "pagefold_book_club_members",
    "pagefold_reviews",
    "pagefold_review_comments",
    "pagefold_community_reports",
    "pagefold_community_blocks",
    "pagefold_author_posts",
    // Funbase tables (migration 0043).
    "pagefold_fanbases",
    "pagefold_fanbase_members",
    "pagefold_fanbase_posts",
    "pagefold_fanbase_comments",
    "pagefold_fanbase_comment_reactions",
    "pagefold_fanbase_reports",
    "pagefold_fanbase_bans",
    "pagefold_fanbase_locks",
  ];
  assert.deepEqual([...p0Tables].sort(), [...expected].sort());

  const before = {} as Record<string, number>;
  for (const table of expected) {
    before[table] = (await pg.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]?.n ?? 0;
  }
  assert.ok((before.pagefold_consent_records ?? 0) >= 1);
  assert.ok((before.pagefold_ledger_txs ?? 0) >= 1);
  assert.ok((before.pagefold_ledger_entries ?? 0) >= 1);
  assert.ok((before.pagefold_book_files ?? 0) >= 1);

  const erased = await call("/v1/me", { method: "DELETE", cookie: pub.cookie });
  assert.equal(erased.status, 200, JSON.stringify(erased.body));

  // Append-only records stay under the anonymous tombstone id.
  const retained = new Set([
    "pagefold_consent_records",
    "pagefold_ledger_txs",
    "pagefold_ledger_entries",
    "pagefold_statements",
  ]);
  for (const table of expected) {
    const count = (await pg.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]?.n ?? 0;
    if (retained.has(table)) {
      assert.equal(count, before[table], `${table} is retained`);
    } else {
      assert.equal(count, 0, `${table} is erased`);
    }
  }
  const user = await pg.query<{ email: string | null; display_name: string | null; account_erased_at: string | null }>(
    "select email, display_name, account_erased_at from pagefold_users where id = $1",
    [pub.userId],
  );
  assert.equal(user.rows[0]?.email, null);
  assert.equal(user.rows[0]?.display_name, null);
  assert.ok(user.rows[0]?.account_erased_at);
});

test("upload gate: server text wins, bad files are refused, and pending or failed books cannot pass review", async () => {
  const pub = await accountFor("upload.pub@example.com", "upload long password 42", "publisher");
  const admin = await accountFor("upload.admin@example.com", "upload admin password 42", "reader", true);
  assert.equal(
    (await call("/v1/publisher/terms", {
      cookie: pub.cookie,
      body: { version: "2026-12-16", display_name: "Upload Press" },
    })).status,
    200,
  );

  // A valid EPUB: the client document is ignored and the server extraction wins.
  const evilDoc = {
    schema_version: 2,
    metadata: { title: "Evil", author: "Evil", language: "en" },
    chapters: [{ title: "Evil", blocks: [{ type: "paragraph", content: { text: "CLIENT INJECTED TEXT", spans: [] } }] }],
  };
  const epub = epubBase64([
    {
      title: "Server Chapter",
      paragraphs: [
        "Server extracted paragraph with enough words for a preview and a word count.",
        "Second server paragraph that the browser never supplied.",
      ],
    },
  ]);
  const uploaded = await call("/v1/publisher/books", {
    cookie: pub.cookie,
    body: bookBody({ title: "Server Book", file_name: "server.epub", file_base64: epub, document: evilDoc }),
  });
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
  const serverBook = uploaded.body.book as Record<string, unknown>;
  assert.equal(serverBook.validation_status, "passed");
  const serverId = String(serverBook.id);
  const stored = await pg.query<{ document_json: unknown; preview_json: unknown; word_count: number; validation_note: string; sample_mode: string; sample_chapter: string }>(
    "select document_json, preview_json, word_count, validation_note, sample_mode, sample_chapter from pagefold_publisher_books where id = $1",
    [serverId],
  );
  const storedText = JSON.stringify(stored.rows[0]?.document_json);
  assert.match(storedText, /Server extracted paragraph/);
  assert.doesNotMatch(storedText, /CLIENT INJECTED/);
  assert.doesNotMatch(JSON.stringify(stored.rows[0]?.preview_json), /CLIENT INJECTED/);
  assert.ok((stored.rows[0]?.word_count ?? 0) > 0);
  assert.equal(stored.rows[0]?.sample_mode, "server_extract");
  assert.equal(stored.rows[0]?.sample_chapter, "Server Chapter");
  const fileRow = await pg.query<{ mime: string; sha256: string }>(
    "select mime, sha256 from pagefold_book_files where book_id = $1",
    [serverId],
  );
  assert.equal(fileRow.rows.length, 1);
  assert.equal(fileRow.rows[0]?.mime, "application/epub+zip");
  assert.match(fileRow.rows[0]?.sha256 ?? "", /^[0-9a-f]{64}$/);

  // A zip bomb (declared size over the cap) is refused before any row is written.
  const bomb = makeZip([{ name: "OEBPS/big.xhtml", data: new Uint8Array(16) }]);
  const bombView = new DataView(bomb.buffer);
  let eocd = bomb.length - 22;
  while (eocd >= 0 && bombView.getUint32(eocd, true) !== 0x06054b50) eocd -= 1;
  const cdOffset = bombView.getUint32(eocd + 16, true);
  const localOffset = bombView.getUint32(cdOffset + 42, true);
  bombView.setUint32(cdOffset + 24, 50 * 1024 * 1024, true);
  bombView.setUint32(localOffset + 22, 50 * 1024 * 1024, true);
  const bombUpload = await call("/v1/publisher/books", {
    cookie: pub.cookie,
    body: bookBody({
      title: "Bomb",
      file_name: "bomb.epub",
      file_base64: Buffer.from(bomb).toString("base64"),
      document: makeDocument("bomb"),
    }),
  });
  assert.equal(bombUpload.status, 400, JSON.stringify(bombUpload.body));
  assert.match(String(bombUpload.body.error), /32 MB|zip bomb|EPUB/i);

  // An encrypted EPUB (zip general purpose bit 0) is refused.
  const encrypted = makeEpub([{ title: "Locked", paragraphs: ["Locked words in a chapter."] }]);
  const encView = new DataView(encrypted.buffer);
  let encEocd = encrypted.length - 22;
  while (encEocd >= 0 && encView.getUint32(encEocd, true) !== 0x06054b50) encEocd -= 1;
  const encCd = encView.getUint32(encEocd + 16, true);
  encView.setUint16(encCd + 8, encView.getUint16(encCd + 8, true) | 1, true);
  const encUpload = await call("/v1/publisher/books", {
    cookie: pub.cookie,
    body: bookBody({
      title: "Locked",
      file_name: "locked.epub",
      file_base64: Buffer.from(encrypted).toString("base64"),
      document: makeDocument("locked"),
    }),
  });
  assert.equal(encUpload.status, 400, JSON.stringify(encUpload.body));
  assert.match(String(encUpload.body.error), /Encrypted EPUB/);

  // A cover whose bytes do not match its declared type is refused.
  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const badCover = await call("/v1/publisher/books", {
    cookie: pub.cookie,
    body: bookBody({
      title: "Bad Cover",
      cover: { type: "image/png", data_base64: jpegBytes.toString("base64") },
    }),
  });
  assert.equal(badCover.status, 400, JSON.stringify(badCover.body));
  assert.match(String(badCover.body.error), /does not match its file type/);

  // An encrypted PDF is refused; a plain PDF is accepted as pending.
  const encryptedPdf = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Encrypt 2 0 R >>\nendobj\n%%EOF\n").toString("base64");
  const badPdf = await call("/v1/publisher/books", {
    cookie: pub.cookie,
    body: bookBody({ title: "Locked PDF", file_base64: encryptedPdf }),
  });
  assert.equal(badPdf.status, 400, JSON.stringify(badPdf.body));
  assert.match(String(badPdf.body.error), /Encrypted PDF/);

  const pendingPdf = await call("/v1/publisher/books", {
    cookie: pub.cookie,
    body: bookBody({ title: "Pending PDF" }),
  });
  assert.equal(pendingPdf.status, 201, JSON.stringify(pendingPdf.body));
  const pendingBook = pendingPdf.body.book as Record<string, unknown>;
  assert.equal(pendingBook.validation_status, "pending");
  const pendingId = String(pendingBook.id);
  await call(`/v1/publisher/books/${pendingId}/submit`, { cookie: pub.cookie, body: {} });
  const approved = await call(`/v1/admin/publisher/books/${pendingId}/approve`, {
    cookie: admin.cookie,
    body: {},
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const passed = await pg.query<{ validation_status: string; sample_mode: string; validation_note: string }>(
    "select validation_status, sample_mode, validation_note from pagefold_publisher_books where id = $1",
    [pendingId],
  );
  assert.equal(passed.rows[0]?.validation_status, "passed");
  assert.equal(passed.rows[0]?.sample_mode, "admin_review");
  assert.match(passed.rows[0]?.validation_note ?? "", /admin approval/);

  // A row that failed validation is refused at approval.
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, format, file_name, file_data, price_pence, status, validation_status)
     values ('pb_failed', $1, 'Failed Book', 'A. Writer', 'pdf', 'failed.pdf', 'x', 0, 'pending', 'failed')`,
    [pub.userId],
  );
  const refused = await call("/v1/admin/publisher/books/pb_failed/approve", {
    cookie: admin.cookie,
    body: {},
  });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.match(String(refused.body.error), /validation/);
  const still = await pg.query<{ status: string; validation_status: string }>(
    "select status, validation_status from pagefold_publisher_books where id = 'pb_failed'",
  );
  assert.equal(still.rows[0]?.status, "pending");
  assert.equal(still.rows[0]?.validation_status, "failed");
});
