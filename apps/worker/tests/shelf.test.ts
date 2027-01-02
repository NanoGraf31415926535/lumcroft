// The shelf service, tested against a real Postgres.
//
// PGlite is Postgres 17 compiled to WebAssembly. The same migration files that
// a Neon database runs are loaded here, and the same row level security
// policies decide the answers. No live database and no network are needed.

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

async function call(
  path: string,
  options: { method?: string; cookie?: string; body?: unknown } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (options.cookie) {
    headers.cookie = options.cookie;
  }
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const response = await handleApi(
    new Request(`https://shelf.test${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    env,
    async () => db,
  );
  assert.ok(response, `the service should answer ${path}`);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/// A signed in cookie for one new account.
async function accountFor(email: string): Promise<string> {
  const password = "a shelf test password";
  const made = await handleApi(
    new Request("https://shelf.test/v1/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": `10.0.0.${email.length}` },
      body: JSON.stringify({ age_13: true, email, password }),
    }),
    env,
    async () => db,
  );
  assert.ok(made);
  assert.equal(made.status, 200);
  const signed = await handleApi(
    new Request("https://shelf.test/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": `10.0.1.${email.length}` },
      body: JSON.stringify({ email, password }),
    }),
    env,
    async () => db,
  );
  assert.ok(signed);
  assert.equal(signed.status, 200);
  return (signed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

/// A shelf document in the shape of crates/lumcroft-shelf.
function shelf(title: string, id = "book-one") {
  return {
    schema_version: 3,
    books: [
      {
        id,
        title,
        author: "A Writer",
        format: "epub",
        location: `/books/${id}.epub`,
        source: "local_file",
        added_at: 1,
        last_read: 2,
        cover_path: null,
        collections: ["collection-one"],
        from_store: null,
      },
    ],
    collections: [{ id: "collection-one", name: "Travel", order: 1 }],
    positions: [{ book: id, chapter: 1, block: 2, percent: 12.5, updated_at: 3 }],
    highlights: [{ id: "highlight-one", book: id, chapter: 1, block: 2, start: 4, end: 17, text: "A marked line.", colour: "yellow", created_at: 4 }],
    notes: [{ id: "note-one", book: id, chapter: 1, block: 2, start: 4, end: 17, text: "A quiet thought.", highlight: "highlight-one", created_at: 5 }],
    bookmarks: [{ id: "bookmark-one", book: id, chapter: 1, block: 2, label: "Here" }],
    ratings: [{ book: id, stars: 3.5, note: "Quiet and strange.", updated_at: 6 }],
    settings: { theme: "paper", font: "serif", size: 20, line_height: 1.6, margin: 1, layout: "single", extra: { read_aloud: "on" } },
    saved_pages: [
      {
        id: "page-one",
        url: "https://example.com/a",
        title: "A page",
        blocks: [{ type: "paragraph", content: { text: "Kept words.", spans: [] } }],
        chapters: [],
        saved_at: 7,
        next: null,
      },
    ],
    sessions: [{ id: "session-one", book: id, start: 10, end: 70, pages: 4, words: 900 }],
  };
}

let cookieA = "";
let cookieB = "";

test("a request without a session is refused", async () => {
  const answer = await call("/v1/shelf");
  assert.equal(answer.status, 401);
  assert.match(String(answer.body.error), /Sign in/);
});

test("a new user gets an empty shelf with the default settings", async () => {
  cookieA = await accountFor("alice@example.com");
  const me = await call("/v1/me", { cookie: cookieA });
  assert.equal(me.status, 200);
  assert.match(String((me.body.user as { id: string }).id), /^u_/);

  const answer = await call("/v1/shelf", { cookie: cookieA });
  assert.equal(answer.status, 200);
  const doc = answer.body as unknown as ReturnType<typeof shelf>;
  assert.deepEqual(doc.books, []);
  assert.deepEqual(doc.collections, []);
  assert.deepEqual(doc.sessions, []);
  assert.equal(doc.settings.theme, "paper");
  assert.equal(doc.settings.font, "serif");
  assert.equal(doc.settings.size, 18);
  assert.equal(doc.settings.layout, "spread");
});

test("a saved shelf comes back whole", async () => {
  const mine = shelf("A book");
  const saved = await call("/v1/shelf", { method: "PUT", cookie: cookieA, body: mine });
  assert.equal(saved.status, 200);
  const counts = saved.body.counts as Record<string, number>;
  assert.equal(counts.books, 1);
  assert.equal(counts.positions, 1);
  assert.equal(counts.highlights, 1);
  assert.equal(counts.notes, 1);
  assert.equal(counts.bookmarks, 1);
  assert.equal(counts.ratings, 1);
  assert.equal(counts.sessions, 1);
  assert.equal(counts.saved_pages, 1);
  assert.equal(counts.collections, 1);

  const answer = await call("/v1/shelf", { cookie: cookieA });
  const doc = answer.body as unknown as ReturnType<typeof shelf>;
  assert.equal(doc.books.length, 1);
  assert.equal(doc.books[0]?.title, "A book");
  assert.deepEqual(doc.books[0]?.collections, ["collection-one"]);
  assert.equal(doc.collections[0]?.name, "Travel");
  assert.equal(doc.positions[0]?.block, 2);
  assert.equal(doc.highlights[0]?.text, "A marked line.");
  assert.equal(doc.highlights[0]?.start, 4);
  assert.equal(doc.highlights[0]?.end, 17);
  assert.equal(doc.notes[0]?.highlight, "highlight-one");
  assert.equal(doc.notes[0]?.start, 4);
  assert.equal(doc.notes[0]?.end, 17);
  assert.equal(doc.bookmarks[0]?.label, "Here");
  assert.equal(doc.ratings[0]?.stars, 3.5);
  assert.equal(doc.ratings[0]?.note, "Quiet and strange.");
  assert.equal(doc.settings.size, 20);
  assert.equal(doc.settings.extra.read_aloud, "on");
  assert.equal(doc.saved_pages[0]?.url, "https://example.com/a");
  assert.equal(doc.sessions[0]?.pages, 4);
});

test("a shelf must be a JSON object", async () => {
  const answer = await call("/v1/shelf", { method: "PUT", cookie: cookieA, body: [] });
  assert.equal(answer.status, 400);
  assert.match(String(answer.body.error), /JSON object/);
});

test("user B cannot read user A's book by id", async () => {
  cookieB = await accountFor("bob@example.com");
  const other = await call("/v1/shelf", { cookie: cookieB });
  assert.equal(other.status, 200);
  assert.deepEqual((other.body as unknown as ReturnType<typeof shelf>).books, []);

  const mine = { ...shelf("A book") };
  mine.books = [{ ...mine.books[0]!, id: "shared-id" }];
  const saved = await call("/v1/books/shared-id", { method: "PUT", cookie: cookieA, body: mine.books[0] });
  assert.equal(saved.status, 200);

  const asA = await call("/v1/books/shared-id", { cookie: cookieA });
  assert.equal(asA.status, 200);
  const asB = await call("/v1/books/shared-id", { cookie: cookieB });
  assert.equal(asB.status, 404);
  assert.match(String(asB.body.error), /not on your shelf/);
});

test("user B cannot change user A's book, even with the same id", async () => {
  const changed = await call("/v1/books/shared-id", {
    method: "PUT",
    cookie: cookieB,
    body: { id: "shared-id", title: "B book" },
  });
  assert.equal(changed.status, 200);

  const asA = await call("/v1/books/shared-id", { cookie: cookieA });
  assert.equal(asA.status, 200);
  assert.equal((asA.body.book as { title: string }).title, "A book");
  const asB = await call("/v1/books/shared-id", { cookie: cookieB });
  assert.equal((asB.body.book as { title: string }).title, "B book");
});

test("Postgres itself refuses a row that names another owner", async () => {
  await pg.exec("begin");
  try {
    await pg.query("select set_config('request.jwt.claims', $1::text, true)", [
      JSON.stringify({ sub: "u_someone" }),
    ]);
    await pg.exec(`set local role ${appRole}`);
    await assert.rejects(
      pg.query("insert into pagefold_users (id) values ('u_other')"),
      (error: { code?: string }) => error.code === "42501",
    );
  } finally {
    await pg.exec("rollback");
  }
});

test("every shelf table is guarded by row level security", async () => {
  const tables = await pg.query(
    `select tablename, rowsecurity from pg_tables
     where schemaname = 'public' and tablename like 'pagefold_%'
     order by tablename`,
  );
  assert.ok(tables.rows.length >= 12, `found ${tables.rows.length} tables`);
  for (const row of tables.rows as { tablename: string; rowsecurity: boolean }[]) {
    assert.equal(row.rowsecurity, true, `${row.tablename} has no row level security`);
  }
  const missing = await pg.query(
    `select t.tablename from pg_tables t
     where t.schemaname = 'public' and t.tablename like 'pagefold_%'
       and not exists (
         select 1 from pg_policies p
         where p.schemaname = 'public' and p.tablename = t.tablename
       )
     order by t.tablename`,
  );
  assert.deepEqual(missing.rows, []);
});

test("erasing the shelf removes only the caller's rows", async () => {
  await call("/v1/shelf", { method: "PUT", cookie: cookieB, body: shelf("B book") });
  const erased = await call("/v1/shelf", { method: "DELETE", cookie: cookieB });
  assert.equal(erased.status, 200);

  const asB = await call("/v1/shelf", { cookie: cookieB });
  assert.deepEqual((asB.body as unknown as ReturnType<typeof shelf>).books, []);
  const asA = await call("/v1/books/shared-id", { cookie: cookieA });
  assert.equal(asA.status, 200);
});

test("the health answer names the database and the sign in", async () => {
  const answer = await call("/health");
  assert.equal(answer.status, 200);
  assert.equal(answer.body.database, "up");
  assert.equal(answer.body.sign_in, "set");
  assert.equal(answer.body.mail, "off");
});

test("no account reaches no shelf", async () => {
  for (const [method, path] of [
    ["GET", "/v1/shelf"],
    ["PUT", "/v1/shelf"],
    ["DELETE", "/v1/me"],
  ] as const) {
    const answer = await call(path, { method, body: method === "PUT" ? shelf("Reader") : undefined });
    assert.equal(answer.status, 401, `${method} ${path} without a session`);
  }
});
