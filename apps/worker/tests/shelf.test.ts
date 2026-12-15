// The shelf service, tested against a real Postgres.
//
// PGlite is Postgres 17 compiled to WebAssembly. The same migration files that
// a Neon database runs are loaded here, and the same row level security
// policies decide the answers. No live database, no Clerk account and no
// network are needed for this file.

import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import { forgetKeys } from "../src/clerk.ts";
import type { Db, Query } from "../src/db.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const issuer = "https://clerk.test";
const jwksUrl = `${issuer}/.well-known/jwks.json`;
const app = "https://pagefold.test";

const env: ApiEnv = {
  CLERK_ISSUER: issuer,
  CLERK_JWKS_URL: jwksUrl,
  CLERK_AUTHORIZED_PARTIES: app,
};

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwks = {
  keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "test", alg: "RS256", use: "sig" }],
};

let pg: PGlite;
let db: Db;

/// The role the service connects as.
///
/// PGlite makes its default user a superuser, and a superuser is never held by
/// row level security, even with FORCE. A Neon connection is a normal role, so
/// the tests use one too, with the same table grants. Without this the tests
/// would pass with the policies switched off.
const appRole = "pagefold_app";

/// A Db over PGlite. It runs one transaction with the claims of one user, in
/// the same order as the Neon driver: the claims first, then the statements.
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

const realFetch = globalThis.fetch;

before(async () => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === jwksUrl) {
      return new Response(JSON.stringify(jwks), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;

  pg = await PGlite.create();
  for (const name of [
    "0001_schema.sql",
    "0002_rls.sql",
    "0003_shelf.sql",
    "0004_ai.sql",
  ]) {
    await pg.exec(await readFile(join(folder, name), "utf8"));
  }
  // A normal role with the grants a Neon connection has. The migrations are
  // not changed for the tests: this is the connection, not the schema.
  await pg.exec(`
    create role ${appRole} nologin;
    grant usage on schema public to ${appRole};
    grant select, insert, update, delete on all tables in schema public to ${appRole};
  `);
  db = pgliteDb(pg);
});

after(async () => {
  globalThis.fetch = realFetch;
  await pg.close();
});

/// A signed Clerk session token.
function token(
  userId: string,
  options: {
    key?: KeyObject;
    kid?: string;
    exp?: number;
    iss?: string;
    azp?: string;
    sid?: string;
  } = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(
    JSON.stringify({ alg: "RS256", kid: options.kid ?? "test", typ: "JWT" }),
  );
  const body = base64url(
    JSON.stringify({
      sub: userId,
      sid: options.sid ?? `sess_${userId}`,
      iss: options.iss ?? issuer,
      azp: options.azp ?? app,
      iat: now - 5,
      nbf: now - 5,
      exp: options.exp ?? now + 3600,
    }),
  );
  const signature = sign("RSA-SHA256", Buffer.from(`${header}.${body}`), options.key ?? keys.privateKey);
  return `${header}.${body}.${base64url(signature)}`;
}

function base64url(value: string | Buffer): string {
  return Buffer.from(value)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/// One call of the service, as the app makes it.
async function call(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers.authorization = `Bearer ${options.token}`;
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

/// A shelf document in the shape of crates/pagefold-shelf.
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
    highlights: [
      {
        id: "highlight-one",
        book: id,
        chapter: 1,
        block: 2,
        text: "A marked line.",
        colour: "yellow",
        created_at: 4,
      },
    ],
    notes: [
      {
        id: "note-one",
        book: id,
        chapter: 1,
        block: 2,
        text: "A quiet thought.",
        highlight: "highlight-one",
        created_at: 5,
      },
    ],
    bookmarks: [{ id: "bookmark-one", book: id, chapter: 1, block: 2, label: "Here" }],
    ratings: [{ book: id, stars: 3.5, note: "Quiet and strange.", updated_at: 6 }],
    settings: {
      theme: "paper",
      font: "serif",
      size: 20,
      line_height: 1.6,
      margin: 1,
      layout: "single",
      extra: { read_aloud: "on" },
    },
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

// The token checks.

test("a request without a token is refused", async () => {
  const answer = await call("/v1/shelf");
  assert.equal(answer.status, 401);
  assert.match(String(answer.body.error), /Sign in/);
});

test("a token signed with another key is refused", async () => {
  forgetKeys();
  const answer = await call("/v1/shelf", { token: token("user_other_key", { key: otherKeys.privateKey }) });
  assert.equal(answer.status, 401);
});

test("an expired token is refused", async () => {
  const answer = await call("/v1/shelf", {
    token: token("user_expired", { exp: Math.floor(Date.now() / 1000) - 10 }),
  });
  assert.equal(answer.status, 401);
  assert.match(String(answer.body.error), /expired/);
});

test("a token made for another app is refused", async () => {
  const answer = await call("/v1/shelf", {
    token: token("user_other_app", { azp: "https://somebody-else.test" }),
  });
  assert.equal(answer.status, 401);
  assert.match(String(answer.body.error), /another app/);
});

test("a token from another Clerk instance is refused", async () => {
  const answer = await call("/v1/shelf", {
    token: token("user_other_instance", { iss: "https://other.clerk.test" }),
  });
  assert.equal(answer.status, 401);
});

// The shelf.

test("a new user gets an empty shelf with the default settings", async () => {
  const me = await call("/v1/me", { token: token("user_a") });
  assert.equal(me.status, 200);
  assert.equal((me.body.user as { id: string }).id, "user_a");

  const answer = await call("/v1/shelf", { token: token("user_a") });
  assert.equal(answer.status, 200);
  const doc = answer.body as unknown as ReturnType<typeof shelf>;
  assert.deepEqual(doc.books, []);
  assert.deepEqual(doc.collections, []);
  assert.deepEqual(doc.sessions, []);
  assert.equal(doc.settings.theme, "paper");
  assert.equal(doc.settings.font, "serif");
  assert.equal(doc.settings.size, 18);
  assert.equal(doc.settings.layout, "single");
});

test("a saved shelf comes back whole", async () => {
  const mine = shelf("A book");
  const saved = await call("/v1/shelf", {
    method: "PUT",
    token: token("user_a"),
    body: mine,
  });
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

  const answer = await call("/v1/shelf", { token: token("user_a") });
  const doc = answer.body as unknown as ReturnType<typeof shelf>;
  assert.equal(doc.books.length, 1);
  assert.equal(doc.books[0]?.title, "A book");
  assert.deepEqual(doc.books[0]?.collections, ["collection-one"]);
  assert.equal(doc.collections[0]?.name, "Travel");
  assert.equal(doc.positions[0]?.block, 2);
  assert.equal(doc.highlights[0]?.text, "A marked line.");
  assert.equal(doc.notes[0]?.highlight, "highlight-one");
  assert.equal(doc.bookmarks[0]?.label, "Here");
  assert.equal(doc.ratings[0]?.stars, 3.5);
  assert.equal(doc.ratings[0]?.note, "Quiet and strange.");
  assert.equal(doc.settings.size, 20);
  assert.equal(doc.settings.extra.read_aloud, "on");
  assert.equal(doc.saved_pages[0]?.url, "https://example.com/a");
  assert.equal(doc.sessions[0]?.pages, 4);
});

test("a shelf must be a JSON object", async () => {
  const answer = await call("/v1/shelf", { method: "PUT", token: token("user_a"), body: [] });
  assert.equal(answer.status, 400);
  assert.match(String(answer.body.error), /JSON object/);
});

// One book, two people.

test("user B cannot read user A's book by id", async () => {
  const other = await call("/v1/shelf", { token: token("user_b") });
  assert.equal(other.status, 200);
  assert.deepEqual((other.body as unknown as ReturnType<typeof shelf>).books, []);

  const mine = { ...shelf("A book") };
  mine.books = [{ ...mine.books[0]!, id: "shared-id" }];
  const saved = await call("/v1/books/shared-id", {
    method: "PUT",
    token: token("user_a"),
    body: mine.books[0],
  });
  assert.equal(saved.status, 200);

  const asA = await call("/v1/books/shared-id", { token: token("user_a") });
  assert.equal(asA.status, 200);
  const asB = await call("/v1/books/shared-id", { token: token("user_b") });
  assert.equal(asB.status, 404);
  assert.match(String(asB.body.error), /not on your shelf/);
});

test("user B cannot change user A's book, even with the same id", async () => {
  const changed = await call("/v1/books/shared-id", {
    method: "PUT",
    token: token("user_b"),
    body: { id: "shared-id", title: "B book" },
  });
  assert.equal(changed.status, 200);

  const asA = await call("/v1/books/shared-id", { token: token("user_a") });
  assert.equal(asA.status, 200);
  assert.equal((asA.body.book as { title: string }).title, "A book");
  const asB = await call("/v1/books/shared-id", { token: token("user_b") });
  assert.equal((asB.body.book as { title: string }).title, "B book");
});

test("user B cannot delete user A's book", async () => {
  const removed = await call("/v1/books/shared-id", { method: "DELETE", token: token("user_b") });
  assert.equal(removed.status, 200);
  const again = await call("/v1/books/shared-id", { method: "DELETE", token: token("user_b") });
  assert.equal(again.status, 404);

  const asA = await call("/v1/books/shared-id", { token: token("user_a") });
  assert.equal(asA.status, 200);
  assert.equal((asA.body.book as { title: string }).title, "A book");
});

test("Postgres itself refuses a row that names another owner", async () => {
  // Without this check, the endpoint tests above could pass because the
  // service happens to filter, not because the database does.
  await pg.exec("begin");
  try {
    await pg.query("select set_config('request.jwt.claims', $1::text, true)", [
      JSON.stringify({ sub: "user_a" }),
    ]);
    await pg.exec(`set local role ${appRole}`);
    await assert.rejects(
      pg.query("insert into pagefold_books (user_id, id, title) values ('user_b', 'stolen', 'x')"),
      (error: { code?: string }) => error.code === "42501",
    );
  } finally {
    await pg.exec("rollback");
  }

  const seen = await pg.query("select count(*)::int as count from pagefold_books where user_id = 'user_b'");
  assert.equal((seen.rows[0] as { count: number }).count, 0);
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
  const policies = await pg.query(
    `select count(*)::int as count from pg_policies where schemaname = 'public'`,
  );
  assert.equal((policies.rows[0] as { count: number }).count, tables.rows.length);
});

test("erasing the shelf removes only the caller's rows", async () => {
  await call("/v1/shelf", { method: "PUT", token: token("user_b"), body: shelf("B book") });
  const erased = await call("/v1/shelf", { method: "DELETE", token: token("user_b") });
  assert.equal(erased.status, 200);

  const asB = await call("/v1/shelf", { token: token("user_b") });
  assert.deepEqual((asB.body as unknown as ReturnType<typeof shelf>).books, []);
  const asA = await call("/v1/books/shared-id", { token: token("user_a") });
  assert.equal(asA.status, 200);
});

test("the health answer names the database and the sign in", async () => {
  const answer = await call("/health");
  assert.equal(answer.status, 200);
  assert.equal(answer.body.database, "up");
  assert.equal(answer.body.sign_in, "set");
});

test("no account reaches no shelf", async () => {
  for (const [method, path] of [
    ["GET", "/v1/shelf"],
    ["PUT", "/v1/shelf"],
    ["DELETE", "/v1/me"],
  ] as const) {
    const answer = await call(path, { method, body: method === "PUT" ? shelf("Reader") : undefined });
    assert.equal(answer.status, 401, `${method} ${path} without a token`);
  }
});

test("a token from another place is refused", async () => {
  const answer = await call("/v1/shelf", {
    token: token("user_a", { azp: "https://somewhere-else.test" }),
  });
  assert.equal(answer.status, 401);
});

test("delete erases the shelf, and leaves the Clerk user alone without the secret", async () => {
  const reader = token("user_delete");
  await call("/v1/shelf", { method: "PUT", token: reader, body: shelf("Kept", "book-kept") });
  const before = await call("/v1/shelf", { token: reader });
  assert.equal((before.body as { books: unknown[] }).books.length, 1);

  // No CLERK_SECRET_KEY: the rows go, the Clerk user stays, and the answer says so.
  const erased = await call("/v1/me", { method: "DELETE", token: reader });
  assert.equal(erased.status, 200);
  assert.equal(erased.body.clerk_user_deleted, null);
  assert.match(String(erased.body.message), /Clerk/);

  const after = await call("/v1/shelf", { token: reader });
  assert.equal(after.status, 200);
  assert.equal((after.body as { books: unknown[] }).books.length, 0);
});

test("the desktop token handover says what is missing without the secret", async () => {
  const answer = await call("/v1/desktop/token", {
    method: "POST",
    body: { session_id: "sess_123" },
  });
  assert.equal(answer.status, 503);
  assert.match(String(answer.body.error), /CLERK_SECRET_KEY/);
});
