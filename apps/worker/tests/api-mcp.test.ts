// Public API keys, the /v1 REST endpoints and the /mcp endpoint, tested
// against PGlite with the real migrations. No network and no live database.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import { sha256Hex } from "../src/auth.ts";
import type { Db, Query } from "../src/db.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const appRole = "lumcroft_app";
let pg: PGlite;
let db: Db;
let ipCounter = 10;

const env: ApiEnv = {
  PAGEFOLD_ALLOWED_ORIGIN: "https://lumcroft.test",
  MCP_ALLOWED_ORIGINS: "https://allowed.example",
};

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
  const names = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of names) {
    await pg.exec(await readFile(join(folder, name), "utf8"));
  }
  await pg.exec(`
    create role ${appRole} nologin;
    grant usage on schema public to ${appRole};
    grant select, insert, update, delete on all tables in schema public to ${appRole};
    grant usage, select on all sequences in schema public to ${appRole};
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
  headers: Headers;
  text: string;
  response: Response;
}

async function call(
  path: string,
  options: {
    method?: string;
    cookie?: string;
    bearer?: string;
    body?: unknown;
    rawBody?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<Answer> {
  const headers: Record<string, string> = {
    "cf-connecting-ip": nextIp(),
    ...(options.headers ?? {}),
  };
  if (options.cookie) {
    headers.cookie = options.cookie;
  }
  if (options.bearer) {
    headers.authorization = `Bearer ${options.bearer}`;
  }
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
    headers["content-type"] = headers["content-type"] ?? "application/json";
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers["content-type"] = "application/json";
  }
  const response = await handleApi(
    new Request(`https://api.test${path}`, {
      method: options.method ?? (body === undefined ? "GET" : "POST"),
      headers,
      body,
    }),
    env,
    async () => db,
  );
  assert.ok(response, `the service should answer ${path}`);
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    const value = JSON.parse(text) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      parsed = value as Record<string, unknown>;
    }
  } catch {
    // Empty or non-JSON answer.
  }
  return { status: response.status, body: parsed, headers: response.headers, text, response };
}

interface Account {
  cookie: string;
  userId: string;
  email: string;
  password: string;
  role: string;
}

async function accountFor(
  email: string,
  role: "reader" | "publisher" = "reader",
  admin = false,
): Promise<Account> {
  const password = "a public api test password 42";
  const register = await call("/v1/auth/register", {
    body: { age_13: true, email, password, role },
  });
  assert.equal(register.status, 200);
  if (admin) {
    await pg.query(
      "update pagefold_users set is_admin = true where id = (select user_id from auth_credentials where email = $1)",
      [email],
    );
  }
  const login = await call("/v1/auth/login", { body: { email, password } });
  assert.equal(login.status, 200);
  const me = await call("/v1/auth/me", { cookie: cookieOf(login.response) });
  assert.equal(me.status, 200);
  return {
    cookie: cookieOf(login.response),
    userId: String((me.body.user as { id: string }).id),
    email,
    password,
    role,
  };
}

interface MadeKey {
  id: string;
  full: string;
  prefix: string;
  scopes: string[];
}

async function createKey(
  account: Account,
  input: {
    name?: string;
    scopes?: string[];
    expiry_days?: number;
    expires_at?: string;
    methodName?: string;
  } = {},
): Promise<MadeKey> {
  const answer = await call("/v1/api-keys", {
    method: "POST",
    cookie: account.cookie,
    body: {
      name: input.name ?? "Test key",
      confirmed: true,
      ...(input.scopes ? { scopes: input.scopes } : {}),
      ...(input.expiry_days !== undefined ? { expiry_days: input.expiry_days } : {}),
      ...(input.expires_at !== undefined ? { expires_at: input.expires_at } : {}),
    },
  });
  assert.equal(answer.status, 201, JSON.stringify(answer.body));
  const key = answer.body.key as Record<string, unknown>;
  return {
    id: String(key.id),
    full: String(answer.body.api_key),
    prefix: String(key.key_prefix),
    scopes: (key.scopes as string[]) ?? [],
  };
}

async function insertPublisherBook(
  publisherId: string,
  id: string,
  options: {
    status?: string;
    price?: number;
    title?: string;
    author?: string;
    fileData?: string;
    format?: string;
    document?: Record<string, unknown>;
  } = {},
): Promise<void> {
  const document =
    options.document ??
    ({
      metadata: { title: options.title ?? "A Book", author: options.author ?? "A Writer" },
      chapters: [
        {
          title: "Chapter one",
          blocks: [{ type: "paragraph", content: { text: "Paid words behind the lock.", spans: [] } }],
        },
      ],
    } as Record<string, unknown>);
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, description, language, format, file_name,
        file_size, file_sha256, file_data, document_json, preview_json, word_count,
        price_pence, status, published_at)
     values ($1, $2, $3, $4, '', 'en', $5, 'book.epub', 8, 'hash', $6,
             $7::jsonb, '{}'::jsonb, 100, $8, $9, now())`,
    [
      id,
      publisherId,
      options.title ?? "A Book",
      options.author ?? "A Writer",
      options.format ?? "epub",
      options.fileData ?? "UEsDBA==",
      JSON.stringify(document),
      options.price ?? 0,
      options.status ?? "draft",
    ],
  );
}

function keyOfBody(answer: Answer): Record<string, unknown> {
  return answer.body as Record<string, unknown>;
}

test("a key is shown once, stored only as a hash, and looked up by hash", async () => {
  const account = await accountFor("hash.lookup@example.com");
  const made = await createKey(account, { name: "My laptop" });
  assert.match(made.full, /^lum_live_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
  assert.ok(made.full.startsWith(made.prefix));
  assert.match(made.prefix, /^lum_live_[0-9a-f]{16}_$/);
  assert.deepEqual(made.scopes, ["shelf:read"]);

  const row = await pg.query<{ key_hash: string; key_prefix: string; account_id: string; name: string; expires_at: string | Date }>(
    "select key_hash, key_prefix, account_id, name, expires_at from api_keys where id = $1",
    [made.id],
  );
  assert.equal(row.rows.length, 1);
  assert.equal(row.rows[0]?.key_hash, await sha256Hex(made.full));
  assert.notEqual(row.rows[0]?.key_hash, made.full);
  assert.equal(row.rows[0]?.key_prefix, made.prefix);
  assert.equal(row.rows[0]?.account_id, account.userId);
  assert.equal(row.rows[0]?.name, "My laptop");
  assert.ok(new Date(row.rows[0]!.expires_at).getTime() > Date.now() + 6 * 86_400_000);

  const me = await call("/v1/me", { bearer: made.full });
  assert.equal(me.status, 200);
  assert.equal((me.body.account as { id: string }).id, account.userId);
  assert.equal((me.body.key as { id: string }).id, made.id);
  assert.equal((me.body.key as { prefix: string }).prefix, made.prefix);
  assert.ok(!me.text.includes(made.full));

  const list = await call("/v1/api-keys", { cookie: account.cookie });
  assert.equal(list.status, 200);
  assert.ok(!list.text.includes(made.full));
  assert.ok(!list.text.includes("key_hash"));
  const keys = list.body.keys as Record<string, unknown>[];
  assert.equal(keys.length, 1);
  assert.equal(keys[0]?.id, made.id);
  assert.equal(keys[0]?.status, "active");

  const unknown = `lum_live_${"0".repeat(16)}_${"A".repeat(43)}`;
  const wrong = await call("/v1/me", { bearer: unknown });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get("content-type"), "application/problem+json; charset=utf-8");
  assert.equal(wrong.body.code, "invalid_key");
  assert.equal(typeof wrong.body.request_id, "string");

  const malformed = await call("/v1/me", { bearer: "lum_live_not-a-key" });
  assert.equal(malformed.status, 401);
  assert.equal(malformed.body.code, "invalid_key");
});

test("expiry is required and supports presets, default 7 days and a custom date", async () => {
  const account = await accountFor("expiry.rules@example.com");
  const defaultKey = await createKey(account, { name: "Default" });
  const defaultRow = await pg.query<{ expires_at: string | Date }>(
    "select expires_at from api_keys where id = $1",
    [defaultKey.id],
  );
  const days = (new Date(defaultRow.rows[0]!.expires_at).getTime() - Date.now()) / 86_400_000;
  assert.ok(days > 6.9 && days < 7.1, `default expiry is about 7 days, got ${days}`);

  const oneDay = await createKey(account, { name: "One day", expiry_days: 1 });
  const oneRow = await pg.query<{ expires_at: string | Date }>(
    "select expires_at from api_keys where id = $1",
    [oneDay.id],
  );
  const oneDays = (new Date(oneRow.rows[0]!.expires_at).getTime() - Date.now()) / 86_400_000;
  assert.ok(oneDays > 0.9 && oneDays < 1.1);

  const future = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const custom = await createKey(account, { name: "Custom", expires_at: future });
  const customRow = await pg.query<{ expires_at: string | Date }>(
    "select expires_at from api_keys where id = $1",
    [custom.id],
  );
  const customText = new Date(customRow.rows[0]!.expires_at).toISOString();
  assert.ok(customText.startsWith(future));
  assert.ok(customText.endsWith("23:59:59.999Z"));

  for (const bad of [
    { expiry_days: 2 },
    { expiry_days: 0 },
    { expires_at: "2001-01-01" },
    { expires_at: "tomorrow" },
    { expiry_days: 7, expires_at: future },
  ]) {
    const answer = await call("/v1/api-keys", {
      method: "POST",
      cookie: account.cookie,
      body: { name: "Bad", confirmed: true, ...bad },
    });
    assert.equal(answer.status, 400, JSON.stringify(bad));
  }

  const unconfirmed = await call("/v1/api-keys", {
    method: "POST",
    cookie: account.cookie,
    body: { name: "No confirmation", expiry_days: 7 },
  });
  assert.equal(unconfirmed.status, 400);
  assert.match(String(unconfirmed.body.error), /Confirm/);

  await pg.query(
    "update api_keys set expires_at = now() - interval '1 minute' where id = $1",
    [oneDay.id],
  );
  const expired = await call("/v1/me", { bearer: oneDay.full });
  assert.equal(expired.status, 401);
  assert.equal(expired.body.code, "key_expired");
  assert.equal(expired.headers.get("content-type"), "application/problem+json; charset=utf-8");
  assert.equal(typeof expired.body.request_id, "string");
  const list = await call("/v1/api-keys", { cookie: account.cookie });
  const listed = (list.body.keys as Record<string, unknown>[]).find((key) => key.id === oneDay.id);
  assert.equal(listed?.status, "expired");
});

test("revoke, exposed and revoke-all take effect on the next request", async () => {
  const account = await accountFor("revoke.rules@example.com");
  const first = await createKey(account, { name: "First" });
  const revoked = await call(`/v1/api-keys/${first.id}/revoke`, {
    method: "POST",
    cookie: account.cookie,
    body: { reason: "lost laptop" },
  });
  assert.equal(revoked.status, 200);
  const afterRevoke = await call("/v1/me", { bearer: first.full });
  assert.equal(afterRevoke.status, 401);
  assert.equal(afterRevoke.body.code, "key_revoked");

  const exposed = await createKey(account, { name: "Committed by mistake" });
  const exposedAnswer = await call(`/v1/api-keys/${exposed.id}/exposed`, {
    method: "POST",
    cookie: account.cookie,
    body: {},
  });
  assert.equal(exposedAnswer.status, 200);
  const afterExposed = await call("/v1/me", { bearer: exposed.full });
  assert.equal(afterExposed.status, 401);
  assert.equal(afterExposed.body.code, "key_revoked");
  const exposedRow = await pg.query<{ revoked_reason: string }>(
    "select revoked_reason from api_keys where id = $1",
    [exposed.id],
  );
  assert.equal(exposedRow.rows[0]?.revoked_reason, "exposed");

  const liveOne = await createKey(account, { name: "Live one" });
  const liveTwo = await createKey(account, { name: "Live two" });
  assert.equal((await call("/v1/me", { bearer: liveOne.full })).status, 200);
  const all = await call("/v1/api-keys/revoke-all", {
    method: "POST",
    cookie: account.cookie,
    body: {},
  });
  assert.equal(all.status, 200);
  assert.equal(all.body.revoked, 2);
  assert.equal((await call("/v1/me", { bearer: liveOne.full })).body.code, "key_revoked");
  assert.equal((await call("/v1/me", { bearer: liveTwo.full })).body.code, "key_revoked");
});

test("rotation makes a new key and keeps the old one alive for 24 hours", async () => {
  const account = await accountFor("rotate.rules@example.com");
  const old = await createKey(account, { name: "Rotate me", expiry_days: 90 });
  const rotated = await call(`/v1/api-keys/${old.id}/rotate`, {
    method: "POST",
    cookie: account.cookie,
    body: { expiry_days: 30 },
  });
  assert.equal(rotated.status, 200);
  const newKey = String(rotated.body.api_key);
  const newInfo = rotated.body.key as Record<string, unknown>;
  assert.match(newKey, /^lum_live_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(newKey, old.full);
  assert.equal(newInfo.rotated_from, old.id);
  assert.equal(newInfo.status, "active");

  const rows = await pg.query<{ expires_at: string | Date; replaced_by: string; rotated_at: string | Date }>(
    "select expires_at, replaced_by, rotated_at from api_keys where id = $1",
    [old.id],
  );
  const left = new Date(rows.rows[0]!.expires_at).getTime() - Date.now();
  assert.ok(left > 23 * 3_600_000 && left <= 24 * 3_600_000 + 5000);
  assert.equal(rows.rows[0]?.replaced_by, String(newInfo.id));
  assert.ok(rows.rows[0]?.rotated_at);

  assert.equal((await call("/v1/me", { bearer: old.full })).status, 200);
  assert.equal((await call("/v1/me", { bearer: newKey })).status, 200);

  const revokeOld = await call(`/v1/api-keys/${old.id}/revoke`, {
    method: "POST",
    cookie: account.cookie,
    body: {},
  });
  assert.equal(revokeOld.status, 200);
  const rotateRevoked = await call(`/v1/api-keys/${old.id}/rotate`, {
    method: "POST",
    cookie: account.cookie,
    body: {},
  });
  assert.equal(rotateRevoked.status, 409);
});

test("scopes default to shelf:read and a key cannot exceed its account", async () => {
  const reader = await accountFor("scope.reader@example.com");
  const readerKey = await createKey(reader);
  assert.deepEqual(readerKey.scopes, ["shelf:read"]);

  const askPublisher = await call("/v1/api-keys", {
    method: "POST",
    cookie: reader.cookie,
    body: { name: "Publish?", confirmed: true, scopes: ["books:publish"], expiry_days: 7 },
  });
  assert.equal(askPublisher.status, 403);
  assert.match(String(askPublisher.body.error), /publisher/);

  const badScope = await call("/v1/api-keys", {
    method: "POST",
    cookie: reader.cookie,
    body: { name: "Bad scope", confirmed: true, scopes: ["shelf:admin"], expiry_days: 7 },
  });
  assert.equal(badScope.status, 400);

  const readOnly = await call("/v1/shelf/items", {
    method: "POST",
    bearer: readerKey.full,
    body: { book_id: "pb_whatever" },
  });
  assert.equal(readOnly.status, 403);
  assert.equal(readOnly.body.code, "insufficient_scope");

  const writeKey = await createKey(reader, { name: "Write", scopes: ["shelf:write"] });
  const noRead = await call("/v1/shelf", { bearer: writeKey.full });
  assert.equal(noRead.status, 403);
  assert.equal(noRead.body.code, "insufficient_scope");

  const publisher = await accountFor("scope.publisher@example.com", "publisher");
  const publishKey = await createKey(publisher, {
    name: "Publisher",
    scopes: ["shelf:read", "shelf:write", "books:publish"],
  });
  assert.deepEqual(publishKey.scopes, ["shelf:read", "shelf:write", "books:publish"]);

  // The account is demoted after the key was made. The key cannot do more
  // than the account can now.
  const bookId = "pb_demoted_book";
  await insertPublisherBook(publisher.userId, bookId);
  await pg.query("update pagefold_users set role = 'reader' where id = $1", [publisher.userId]);
  const refused = await call(`/v1/books/${bookId}/publish`, {
    method: "POST",
    bearer: publishKey.full,
    body: { access: "free" },
  });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.code, "publisher_role_required");
  await pg.query("update pagefold_users set role = 'publisher' where id = $1", [publisher.userId]);
});

test("shelf pagination, add, remove and the paid book lock", async () => {
  const reader = await accountFor("shelf.api@example.com");
  const key = await createKey(reader, { scopes: ["shelf:read", "shelf:write"] });

  for (const id of ["shelf-a", "shelf-b", "shelf-c"]) {
    await pg.query(
      "insert into pagefold_books (user_id, id, title, author, format, source, added_at) values ($1, $2, $3, 'Writer', 'epub', 'local_file', 1)",
      [reader.userId, id, `Book ${id}`],
    );
  }
  const first = await call("/v1/shelf?limit=2", { bearer: key.full });
  assert.equal(first.status, 200);
  assert.equal((first.body.data as unknown[]).length, 2);
  assert.equal(first.body.has_more, true);
  assert.equal(typeof first.body.next_cursor, "string");
  const firstIds = (first.body.data as { id: string }[]).map((book) => book.id);
  assert.deepEqual(firstIds, ["shelf-a", "shelf-b"]);

  const second = await call(`/v1/shelf?limit=2&cursor=${encodeURIComponent(String(first.body.next_cursor))}`, {
    bearer: key.full,
  });
  assert.equal(second.status, 200);
  assert.equal((second.body.data as { id: string }[])[0]?.id, "shelf-c");
  assert.equal(second.body.has_more, false);
  assert.equal(second.body.next_cursor, null);

  assert.equal((await call("/v1/shelf?limit=0", { bearer: key.full })).status, 400);
  assert.equal((await call("/v1/shelf?limit=101", { bearer: key.full })).status, 400);
  assert.equal((await call("/v1/shelf?limit=abc", { bearer: key.full })).status, 400);
  const badCursor = await call("/v1/shelf?cursor=not-a-cursor", { bearer: key.full });
  assert.equal(badCursor.status, 400);
  assert.equal(badCursor.body.code, "invalid_cursor");

  const publisher = await accountFor("store.books@example.com", "publisher");
  const freeId = "pb_free_store_book";
  const paidId = "pb_paid_store_book";
  await insertPublisherBook(publisher.userId, freeId, { status: "approved", price: 0 });
  await insertPublisherBook(publisher.userId, paidId, { status: "approved", price: 499 });

  const paidDenied = await call("/v1/shelf/items", {
    method: "POST",
    bearer: key.full,
    body: { book_id: paidId },
  });
  assert.equal(paidDenied.status, 403);
  assert.equal(paidDenied.body.code, "purchase_required");
  const stillNoPaid = await pg.query<{ count: number }>(
    "select count(*)::int as count from pagefold_books where user_id = $1 and id like '%paid%'",
    [reader.userId],
  );
  assert.equal(stillNoPaid.rows[0]?.count, 0);

  const added = await call("/v1/shelf/items", {
    method: "POST",
    bearer: key.full,
    body: { book_id: freeId },
  });
  assert.equal(added.status, 201);
  const addedBook = added.body.book as { id: string; title: string; source: string };
  assert.equal(addedBook.id, `store:pub-${freeId}.epub`);
  assert.equal(addedBook.source, "store");
  const saved = await pg.query<{ chapters: unknown }>(
    "select chapters from pagefold_saved_pages where user_id = $1 and url = $2",
    [reader.userId, addedBook.id],
  );
  assert.equal(saved.rows.length, 1);

  // With a paid purchase, the same paid book can be added.
  await pg.query(
    `insert into pagefold_purchases (id, book_id, buyer_id, publisher_id, amount_pence, status, paid_at)
     values ('pur_test_paid', $1, $2, $3, 499, 'paid', now())`,
    [paidId, reader.userId, publisher.userId],
  );
  const paidAdded = await call("/v1/shelf/items", {
    method: "POST",
    bearer: key.full,
    body: { book_id: paidId },
  });
  assert.equal(paidAdded.status, 201);
  assert.equal((paidAdded.body.book as { id: string }).id, `store:pub-${paidId}.epub`);

  const removed = await call(`/v1/shelf/items/${encodeURIComponent(addedBook.id)}`, {
    method: "DELETE",
    bearer: key.full,
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removed, true);
  const gone = await pg.query<{ count: number }>(
    "select count(*)::int as count from pagefold_books where user_id = $1 and id = $2",
    [reader.userId, addedBook.id],
  );
  assert.equal(gone.rows[0]?.count, 0);
  const pageGone = await pg.query<{ count: number }>(
    "select count(*)::int as count from pagefold_saved_pages where user_id = $1 and url = $2",
    [reader.userId, addedBook.id],
  );
  assert.equal(pageGone.rows[0]?.count, 0);

  const removedAgain = await call(`/v1/shelf/items/${encodeURIComponent(addedBook.id)}`, {
    method: "DELETE",
    bearer: key.full,
  });
  assert.equal(removedAgain.status, 404);
  assert.equal(removedAgain.body.code, "not_found");
});

test("publish state rules, paid review rows, unpublish and audit", async () => {
  const publisher = await accountFor("publish.rules@example.com", "publisher");
  const other = await accountFor("publish.other@example.com", "publisher");
  const key = await createKey(publisher, {
    scopes: ["books:publish"],
    name: "Publishing key",
  });

  const freeId = "pb_publish_free";
  await insertPublisherBook(publisher.userId, freeId);
  const free = await call(`/v1/books/${freeId}/publish`, {
    method: "POST",
    bearer: key.full,
    body: { access: "free" },
  });
  assert.equal(free.status, 200, JSON.stringify(free.body));
  assert.equal(free.body.status, "live");
  assert.equal(free.body.access, "free");
  assert.equal(free.body.price_minor, 0);
  const freeRow = await pg.query<{ status: string; price_pence: number }>(
    "select status, price_pence from pagefold_publisher_books where id = $1",
    [freeId],
  );
  assert.equal(freeRow.rows[0]?.status, "approved");
  assert.equal(freeRow.rows[0]?.price_pence, 0);

  const again = await call(`/v1/books/${freeId}/publish`, {
    method: "POST",
    bearer: key.full,
    body: { access: "free" },
  });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "invalid_book_state");

  const unpaid = await call(`/v1/books/${freeId}/unpublish`, {
    method: "POST",
    bearer: key.full,
    body: {},
  });
  assert.equal(unpaid.status, 200);
  assert.equal(unpaid.body.status, "unpublished");
  const unpaidAgain = await call(`/v1/books/${freeId}/unpublish`, {
    method: "POST",
    bearer: key.full,
    body: {},
  });
  assert.equal(unpaidAgain.status, 409);

  const paidId = "pb_publish_paid";
  await insertPublisherBook(publisher.userId, paidId);
  for (const bad of [
    { access: "paid" },
    { access: "paid", price_minor: 98 },
    { access: "paid", price_minor: 10000 },
    { access: "paid", price_minor: 499.5 },
    { access: "free", price_minor: 499 },
    { access: "gift" },
  ]) {
    const answer = await call(`/v1/books/${paidId}/publish`, {
      method: "POST",
      bearer: key.full,
      body: bad,
    });
    assert.equal(answer.status, 400, JSON.stringify(bad));
    assert.equal(answer.body.code, "validation_error");
  }
  const paid = await call(`/v1/books/${paidId}/publish`, {
    method: "POST",
    bearer: key.full,
    body: { access: "paid", price_minor: 499 },
  });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(paid.body.status, "pending_review");
  assert.equal(paid.body.access, "paid");
  assert.equal(paid.body.price_minor, 499);
  assert.equal(typeof paid.body.review_id, "number");
  const paidRow = await pg.query<{ status: string; price_pence: number }>(
    "select status, price_pence from pagefold_publisher_books where id = $1",
    [paidId],
  );
  assert.equal(paidRow.rows[0]?.status, "pending");
  assert.equal(paidRow.rows[0]?.price_pence, 499);
  const reviews = await pg.query<{ status: string; access: string; price_minor: number; key_id: string }>(
    "select status, access, price_minor, key_id from publish_reviews where id = $1",
    [Number(paid.body.review_id)],
  );
  assert.equal(reviews.rows[0]?.status, "pending");
  assert.equal(reviews.rows[0]?.access, "paid");
  assert.equal(reviews.rows[0]?.price_minor, 499);
  assert.equal(reviews.rows[0]?.key_id, key.id);

  const unpublishedPending = await call(`/v1/books/${paidId}/unpublish`, {
    method: "POST",
    bearer: key.full,
    body: {},
  });
  assert.equal(unpublishedPending.status, 200);
  const reviewAfter = await pg.query<{ status: string }>(
    "select status from publish_reviews where id = $1",
    [Number(paid.body.review_id)],
  );
  assert.equal(reviewAfter.rows[0]?.status, "cancelled");

  const incompleteId = "pb_publish_incomplete";
  await insertPublisherBook(publisher.userId, incompleteId, { title: "", fileData: "" });
  const incomplete = await call(`/v1/books/${incompleteId}/publish`, {
    method: "POST",
    bearer: key.full,
    body: { access: "free" },
  });
  assert.equal(incomplete.status, 422);
  assert.equal(incomplete.body.code, "book_incomplete");

  // Another publisher's book answers 404, not its contents.
  await pg.query("delete from ai_use where bucket = $1", [`api:account:${publisher.userId}:publish:hour`]);
  const otherId = "pb_publish_other";
  await insertPublisherBook(other.userId, otherId);
  const notMine = await call(`/v1/books/${otherId}/publish`, {
    method: "POST",
    bearer: key.full,
    body: { access: "free" },
  });
  assert.equal(notMine.status, 404);
  assert.equal(notMine.body.code, "book_not_found");

  const audits = await pg.query<{ action: string }>(
    "select action from audit_log where target = $1 order by id",
    [freeId],
  );
  assert.deepEqual(audits.rows.map((row) => row.action), ["book_publish", "book_unpublish"]);

  const keyAudits = await pg.query<{ action: string }>(
    "select action from audit_log where target = $1",
    [key.id],
  );
  assert.ok(keyAudits.rows.some((row) => row.action === "key_create"));

  // The audit log refuses every change and delete.
  await assert.rejects(
    pg.query("update audit_log set action = 'tamper' where target = $1", [freeId]),
    /append-only/,
  );
  await assert.rejects(pg.query("delete from audit_log where target = $1", [freeId]), /append-only/);
});

test("Idempotency-Key replays for 24 hours and refuses a body mismatch with 422", async () => {
  const publisher = await accountFor("idem.rules@example.com", "publisher");
  const key = await createKey(publisher, { scopes: ["books:publish"] });
  const bookId = "pb_idem_book";
  await insertPublisherBook(publisher.userId, bookId);

  const first = await call(`/v1/books/${bookId}/publish`, {
    method: "POST",
    bearer: key.full,
    headers: { "idempotency-key": "publish-1" },
    body: { access: "free" },
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.status, "live");
  assert.equal(first.headers.get("idempotent-replayed"), null);

  const replay = await call(`/v1/books/${bookId}/publish`, {
    method: "POST",
    bearer: key.full,
    headers: { "idempotency-key": "publish-1" },
    body: { access: "free" },
  });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body, first.body);
  assert.equal(replay.headers.get("idempotent-replayed"), "true");

  const mismatch = await call(`/v1/books/${bookId}/publish`, {
    method: "POST",
    bearer: key.full,
    headers: { "idempotency-key": "publish-1" },
    body: { access: "paid", price_minor: 499 },
  });
  assert.equal(mismatch.status, 422);
  assert.equal(mismatch.body.code, "idempotency_conflict");

  const audit = await pg.query<{ count: number }>(
    "select count(*)::int as count from audit_log where action = 'book_publish' and target = $1",
    [bookId],
  );
  assert.equal(audit.rows[0]?.count, 1);

  const stored = await pg.query<{ expires_at: string | Date; response_status: number }>(
    "select expires_at, response_status from api_idempotency where key_id = $1 and idem_key = 'publish-1'",
    [key.id],
  );
  assert.equal(stored.rows.length, 1);
  assert.equal(stored.rows[0]?.response_status, 200);
  const hours = (new Date(stored.rows[0]!.expires_at).getTime() - Date.now()) / 3_600_000;
  assert.ok(hours > 23.9 && hours <= 24.01);

  const badHeader = await call(`/v1/books/${bookId}/publish`, {
    method: "POST",
    bearer: key.full,
    headers: { "idempotency-key": "has space" },
    body: { access: "free" },
  });
  assert.equal(badHeader.status, 400);
});

test("rate limits return 429 with Retry-After and X-RateLimit headers", async () => {
  const publisher = await accountFor("rate.rules@example.com", "publisher");
  const key = await createKey(publisher, {
    scopes: ["shelf:read", "books:publish"],
  });
  const minuteStart = Math.floor(Date.now() / 60_000) * 60_000;
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;

  // Per key: 120 requests a minute.
  await pg.query(
    "insert into ai_use (bucket, window_start, used) values ($1, $2, 119) on conflict (bucket, window_start) do update set used = 119",
    [`api:key:${key.id}:minute`, minuteStart],
  );
  const allowed = await call("/v1/me", { bearer: key.full });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("x-ratelimit-limit"), "120");
  assert.equal(allowed.headers.get("x-ratelimit-remaining"), "0");
  const limited = await call("/v1/me", { bearer: key.full });
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, "rate_limited");
  assert.equal(limited.headers.get("x-ratelimit-limit"), "120");
  assert.equal(limited.headers.get("x-ratelimit-remaining"), "0");
  assert.ok(Number(limited.headers.get("retry-after")) >= 1);
  assert.ok(Number(limited.headers.get("x-ratelimit-reset")) > 0);

  // Per key writes: 20 writes a minute.
  await pg.query(
    "delete from ai_use where bucket like $1",
    [`api:key:${key.id}:%`],
  );
  await pg.query(
    "insert into ai_use (bucket, window_start, used) values ($1, $2, 19) on conflict (bucket, window_start) do update set used = 19",
    [`api:key:${key.id}:write:minute`, minuteStart],
  );
  const bookId = "pb_rate_book";
  await insertPublisherBook(publisher.userId, bookId);
  const writeAllowed = await call(`/v1/books/${bookId}/publish`, {
    method: "POST",
    bearer: key.full,
    body: { access: "free" },
  });
  assert.equal(writeAllowed.status, 200);
  const writeLimited = await call("/v1/shelf/items", {
    method: "POST",
    bearer: key.full,
    body: { book_id: "pb_whatever" },
  });
  assert.equal(writeLimited.status, 429);
  assert.equal(writeLimited.headers.get("x-ratelimit-limit"), "20");

  // Per account publish limit: 10 an hour.
  await pg.query("delete from ai_use where bucket like 'api:%'");
  await pg.query(
    "insert into ai_use (bucket, window_start, used) values ($1, $2, 10) on conflict (bucket, window_start) do update set used = 10",
    [`api:account:${publisher.userId}:publish:hour`, hourStart],
  );
  const paidId = "pb_rate_paid";
  await insertPublisherBook(publisher.userId, paidId);
  const publishLimited = await call(`/v1/books/${paidId}/publish`, {
    method: "POST",
    bearer: key.full,
    body: { access: "paid", price_minor: 499 },
  });
  assert.equal(publishLimited.status, 429);
  assert.equal(publishLimited.body.code, "rate_limited");
  assert.ok(Number(publishLimited.headers.get("retry-after")) >= 1);

  // Per account requests: 600 a minute.
  await pg.query("delete from ai_use where bucket like $1", [`api:account:${publisher.userId}:%`]);
  await pg.query(
    "insert into ai_use (bucket, window_start, used) values ($1, $2, 600) on conflict (bucket, window_start) do update set used = 600",
    [`api:account:${publisher.userId}:minute`, minuteStart],
  );
  const accountLimited = await call("/v1/me", { bearer: key.full });
  assert.equal(accountLimited.status, 429);
  assert.equal(accountLimited.headers.get("x-ratelimit-limit"), "600");
  assert.equal((await call("/v1/me", { bearer: key.full })).status, 429);
});

test("admin overview shows key usage; only an admin can block and unblock an account", async () => {
  const admin = await accountFor("api.admin@example.com", "reader", true);
  const user = await accountFor("block.me@example.com");
  const key = await createKey(user, { name: "Blocked candidate" });
  const normal = await accountFor("not.admin@example.com");

  // One real call and one 30-day usage row for the admin view.
  assert.equal((await call("/v1/me", { bearer: key.full })).status, 200);
  await call("/v1/me", { bearer: key.full });

  const denied = await call(`/v1/admin/accounts/${user.userId}/api-block`, {
    method: "POST",
    cookie: normal.cookie,
    body: { reason: "not allowed" },
  });
  assert.equal(denied.status, 403);
  const deniedOverview = await call("/v1/admin/api-keys", { cookie: normal.cookie });
  assert.equal(deniedOverview.status, 403);

  const overview = await call("/v1/admin/api-keys", { cookie: admin.cookie });
  assert.equal(overview.status, 200);
  const accounts = overview.body.accounts as Record<string, unknown>[];
  const listed = accounts.find((account) => account.id === user.userId);
  assert.ok(listed);
  assert.equal(listed?.api_blocked_at, null);
  const listedKeys = listed?.keys as Record<string, unknown>[];
  assert.equal(listedKeys.length, 1);
  assert.equal(listedKeys[0]?.id, key.id);
  assert.equal(listedKeys[0]?.prefix, undefined);
  assert.equal(listedKeys[0]?.key_prefix, key.prefix);
  assert.ok(Number(listedKeys[0]?.usage_30d) >= 2);
  assert.ok(listedKeys[0]?.last_used_at);

  const noReason = await call(`/v1/admin/accounts/${user.userId}/api-block`, {
    method: "POST",
    cookie: admin.cookie,
    body: { reason: "  " },
  });
  assert.equal(noReason.status, 400);

  const blocked = await call(`/v1/admin/accounts/${user.userId}/api-block`, {
    method: "POST",
    cookie: admin.cookie,
    body: { reason: "Repeated abuse <script>" },
  });
  assert.equal(blocked.status, 200);
  assert.equal(blocked.body.api_blocked_reason, "Repeated abuse <script>");
  assert.equal(blocked.body.api_blocked_by, admin.userId);

  const stillKey = await call("/v1/me", { bearer: key.full });
  assert.equal(stillKey.status, 403);
  assert.equal(stillKey.body.code, "account_blocked");
  const blockedMcp = await call("/mcp", {
    method: "POST",
    bearer: key.full,
    headers: { accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  });
  assert.equal(blockedMcp.status, 403);
  assert.equal(blockedMcp.body.code, "account_blocked");

  const unblocked = await call(`/v1/admin/accounts/${user.userId}/api-unblock`, {
    method: "POST",
    cookie: admin.cookie,
    body: { reason: "Mistake cleared" },
  });
  assert.equal(unblocked.status, 200);
  assert.equal((await call("/v1/me", { bearer: key.full })).status, 200);

  const actions = await pg.query<{ action: string }>(
    "select action from audit_log where account_id = $1 and action like 'account_api_%' order by id",
    [user.userId],
  );
  assert.deepEqual(actions.rows.map((row) => row.action), [
    "account_api_block",
    "account_api_unblock",
  ]);

  const cannotBlockAdmin = await call(`/v1/admin/accounts/${admin.userId}/api-block`, {
    method: "POST",
    cookie: admin.cookie,
    body: { reason: "lockout" },
  });
  assert.equal(cannotBlockAdmin.status, 400);
});

async function mcpPost(
  key: string,
  message: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): Promise<Answer> {
  return call("/mcp", {
    method: "POST",
    bearer: key,
    headers: {
      accept: "application/json, text/event-stream",
      ...extraHeaders,
    },
    body: message,
  });
}

function toolNames(answer: Answer): string[] {
  const result = answer.body.result as { tools?: { name: string }[] } | undefined;
  return (result?.tools ?? []).map((tool) => tool.name).sort();
}

function toolResult(answer: Answer): Record<string, unknown> {
  const result = answer.body.result as { content?: { text?: string }[]; isError?: boolean } | undefined;
  const text = result?.content?.[0]?.text ?? "{}";
  return JSON.parse(text) as Record<string, unknown>;
}

test("MCP tools/list is filtered by scopes and each tool works with its scope", async () => {
  const publisher = await accountFor("mcp.tools@example.com", "publisher");
  const reader = await accountFor("mcp.reader@example.com");
  const readKey = await createKey(reader, { scopes: ["shelf:read"], name: "Read only" });
  const writeKey = await createKey(reader, { scopes: ["shelf:write"], name: "Write only" });
  const publishKey = await createKey(publisher, { scopes: ["books:publish"], name: "Publish only" });
  const allKey = await createKey(publisher, {
    scopes: ["shelf:read", "shelf:write", "books:publish"],
    name: "All tools",
  });

  const readList = await mcpPost(readKey.full, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {},
  });
  assert.equal(readList.status, 200);
  assert.deepEqual(toolNames(readList), ["browse_shelf"]);

  const writeList = await mcpPost(writeKey.full, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {},
  });
  assert.equal(writeList.status, 200);
  assert.deepEqual(toolNames(writeList), ["add_book_to_shelf", "remove_book_from_shelf"]);

  const publishList = await mcpPost(publishKey.full, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {},
  });
  assert.equal(publishList.status, 200);
  assert.deepEqual(toolNames(publishList), ["publish_book", "unpublish_book"]);

  const allList = await mcpPost(allKey.full, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {},
  });
  assert.equal(allList.status, 200);
  assert.deepEqual(toolNames(allList), [
    "add_book_to_shelf",
    "browse_shelf",
    "publish_book",
    "remove_book_from_shelf",
    "unpublish_book",
  ]);
  const tools = (allList.body.result as { tools: { name: string; description: string }[] }).tools;
  for (const tool of tools) {
    assert.ok(tool.description.length > 20, `${tool.name} has a clear description`);
  }
  const descriptions = new Map(tools.map((tool) => [tool.name, tool.description.toLowerCase()]));
  assert.match(descriptions.get("browse_shelf") ?? "", /read-only|changes nothing/);
  assert.match(descriptions.get("add_book_to_shelf") ?? "", /writes|changes/);
  assert.match(descriptions.get("remove_book_from_shelf") ?? "", /deletes|removes/);
  assert.match(descriptions.get("publish_book") ?? "", /pending_review|public/);
  assert.match(descriptions.get("unpublish_book") ?? "", /removes|public/);

  // A forbidden known tool is refused with 403, not run.
  const forbidden = await mcpPost(readKey.full, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "publish_book", arguments: { book_id: "pb_x", access: "free" } },
  });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.code, "insufficient_scope");

  // browse_shelf lists the reader's shelf.
  await pg.query(
    "insert into pagefold_books (user_id, id, title, author, format, source, added_at) values ($1, 'mcp-a', 'MCP A', 'Writer', 'epub', 'local_file', 1)",
    [reader.userId],
  );
  const browse = await mcpPost(readKey.full, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "browse_shelf", arguments: { limit: 10 } },
  });
  assert.equal(browse.status, 200);
  const browsed = toolResult(browse);
  assert.equal((browsed.data as { id: string }[])[0]?.id, "mcp-a");
  assert.equal(browsed.has_more, false);

  // add_book_to_shelf and remove_book_from_shelf with a free and a paid book.
  const freeId = "pb_mcp_free";
  const paidId = "pb_mcp_paid";
  await insertPublisherBook(publisher.userId, freeId, { status: "approved", price: 0 });
  await insertPublisherBook(publisher.userId, paidId, { status: "approved", price: 499 });

  const blockedPaid = await mcpPost(writeKey.full, {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "add_book_to_shelf", arguments: { book_id: paidId } },
  });
  assert.equal(blockedPaid.status, 200);
  assert.equal((blockedPaid.body.result as { isError?: boolean }).isError, true);
  assert.equal(toolResult(blockedPaid).error, "purchase_required");

  const added = await mcpPost(writeKey.full, {
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "add_book_to_shelf", arguments: { book_id: freeId } },
  });
  assert.equal(added.status, 200);
  assert.equal((added.body.result as { isError?: boolean }).isError, undefined);
  const addedBook = toolResult(added).book as { id: string };
  assert.equal(addedBook.id, `store:pub-${freeId}.epub`);

  const removed = await mcpPost(writeKey.full, {
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { name: "remove_book_from_shelf", arguments: { book_id: addedBook.id } },
  });
  assert.equal(removed.status, 200);
  assert.equal(toolResult(removed).removed, true);

  // publish_book free and paid, then unpublish_book.
  const freeBook = "pb_mcp_publish_free";
  const paidBook = "pb_mcp_publish_paid";
  await insertPublisherBook(publisher.userId, freeBook);
  await insertPublisherBook(publisher.userId, paidBook);

  const publishedFree = await mcpPost(publishKey.full, {
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name: "publish_book", arguments: { book_id: freeBook, access: "free" } },
  });
  assert.equal(publishedFree.status, 200);
  assert.equal(toolResult(publishedFree).status, "live");

  const publishedPaid = await mcpPost(publishKey.full, {
    jsonrpc: "2.0",
    id: 8,
    method: "tools/call",
    params: {
      name: "publish_book",
      arguments: { book_id: paidBook, access: "paid", price_minor: 499 },
    },
  });
  assert.equal(publishedPaid.status, 200);
  assert.equal(toolResult(publishedPaid).status, "pending_review");
  const reviews = await pg.query<{ count: number }>(
    "select count(*)::int as count from publish_reviews where book_id = $1 and status = 'pending'",
    [paidBook],
  );
  assert.equal(reviews.rows[0]?.count, 1);

  const unpublished = await mcpPost(publishKey.full, {
    jsonrpc: "2.0",
    id: 9,
    method: "tools/call",
    params: { name: "unpublish_book", arguments: { book_id: paidBook } },
  });
  assert.equal(unpublished.status, 200);
  assert.equal(toolResult(unpublished).status, "unpublished");

  // Tool calls honour the same expiry, revocation and block checks.
  await pg.query("update api_keys set expires_at = now() - interval '1 minute' where id = $1", [publishKey.id]);
  const expired = await mcpPost(publishKey.full, {
    jsonrpc: "2.0",
    id: 10,
    method: "tools/list",
    params: {},
  });
  assert.equal(expired.status, 401);
  assert.equal(expired.body.code, "key_expired");

  const usage = await pg.query<{ count: number }>(
    "select coalesce(sum(count), 0)::int as count from api_usage_daily where key_id = $1 and route_group = 'mcp'",
    [allKey.id],
  );
  assert.ok((usage.rows[0]?.count ?? 0) >= 1);
});

test("an MCP batch counts every publish call against the hourly publish limit", async () => {
  const publisher = await accountFor("mcp.batch@example.com", "publisher");
  const key = await createKey(publisher, { scopes: ["books:publish"] });
  const firstBook = "pb_mcp_batch_one";
  const secondBook = "pb_mcp_batch_two";
  await insertPublisherBook(publisher.userId, firstBook);
  await insertPublisherBook(publisher.userId, secondBook);
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  await pg.query(
    "insert into ai_use (bucket, window_start, used) values ($1, $2, 9) on conflict (bucket, window_start) do update set used = 9",
    [`api:account:${publisher.userId}:publish:hour`, hourStart],
  );
  const batch = await call("/mcp", {
    method: "POST",
    bearer: key.full,
    headers: { accept: "application/json, text/event-stream" },
    body: [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "publish_book", arguments: { book_id: firstBook, access: "free" } },
      },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "publish_book", arguments: { book_id: secondBook, access: "free" } },
      },
    ],
  });
  assert.equal(batch.status, 429);
  assert.equal(batch.body.code, "rate_limited");
  const books = await pg.query<{ status: string }>(
    "select status from pagefold_publisher_books where id = any($1::text[]) order by id",
    [[firstBook, secondBook]],
  );
  assert.deepEqual(books.rows.map((row) => row.status), ["draft", "draft"]);
  const audits = await pg.query<{ count: number }>(
    "select count(*)::int as count from audit_log where action = 'book_publish' and target = any($1::text[])",
    [[firstBook, secondBook]],
  );
  assert.equal(audits.rows[0]?.count, 0);
});

test("MCP requires POST, checks Origin and accepts the same key as REST", async () => {
  const account = await accountFor("mcp.origin@example.com");
  const key = await createKey(account, { name: "MCP origin" });

  const get = await call("/mcp", { method: "GET", bearer: key.full });
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");
  const del = await call("/mcp", { method: "DELETE", bearer: key.full });
  assert.equal(del.status, 405);

  const evil = await mcpPost(
    key.full,
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    { origin: "https://evil.example" },
  );
  assert.equal(evil.status, 403);
  assert.equal(evil.body.code, "origin_not_allowed");

  const allowed = await mcpPost(
    key.full,
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    { origin: "https://allowed.example" },
  );
  assert.equal(allowed.status, 200);
  assert.deepEqual(toolNames(allowed), ["browse_shelf"]);

  const site = await mcpPost(
    key.full,
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    { origin: "https://lumcroft.test" },
  );
  assert.equal(site.status, 200);

  const noKey = await call("/mcp", {
    method: "POST",
    headers: { accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  });
  assert.equal(noKey.status, 401);
  assert.equal(noKey.body.code, "invalid_key");

  const malformed = await call("/mcp", {
    method: "POST",
    bearer: "lum_live_0000000000000000_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    headers: { accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  });
  assert.equal(malformed.status, 401);
});
