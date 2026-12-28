// Public API keys, the /v1 REST endpoints and the /mcp endpoint, tested
// against PGlite with the real migrations. No network and no live database.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import { handleApiKeys } from "../src/api-keys.ts";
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
    validation?: "passed" | "pending" | "failed";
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
        price_pence, status, published_at, validation_status)
     values ($1, $2, $3, $4, '', 'en', $5, 'book.epub', 8, 'hash', $6,
             $7::jsonb, '{}'::jsonb, 100, $8, $9, now(), $10)`,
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
      options.validation ?? "passed",
    ],
  );
}

function keyOfBody(answer: Answer): Record<string, unknown> {
  return answer.body as Record<string, unknown>;
}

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
  const browsedBook = (browsed.data as {
    id: string;
    title?: unknown;
    untrusted_fields?: { notice?: string; fields?: { title?: string; author?: string } };
  }[])[0];
  assert.equal(browsedBook?.id, "mcp-a");
  assert.equal(browsed.has_more, false);
  assert.equal(browsedBook?.title, undefined);
  assert.equal(browsedBook?.untrusted_fields?.fields?.title, "MCP A");
  assert.equal(browsedBook?.untrusted_fields?.fields?.author, "Writer");
  assert.match(String(browsedBook?.untrusted_fields?.notice ?? ""), /untrusted/i);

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
  const addedBook = toolResult(added).book as {
    id: string;
    title?: unknown;
    untrusted_fields?: { notice?: string; fields?: { title?: string; author?: string } };
  };
  assert.equal(addedBook.id, `store:pub-${freeId}.epub`);
  assert.equal(addedBook.title, undefined);
  assert.equal(addedBook.untrusted_fields?.fields?.title, "A Book");
  assert.equal(addedBook.untrusted_fields?.fields?.author, "A Writer");
  assert.match(String(addedBook.untrusted_fields?.notice ?? ""), /untrusted/i);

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
  assert.equal(toolResult(publishedFree).status, "pending_review");
  const freeReviews = await pg.query<{ count: number }>(
    "select count(*)::int as count from publish_reviews where book_id = $1 and status = 'pending' and access = 'free'",
    [freeBook],
  );
  assert.equal(freeReviews.rows[0]?.count, 1);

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

test("F1: account erasure revokes keys and rejects erased or credential-less accounts", async () => {
  const account = await accountFor("f1.erased@example.com");
  const key = await createKey(account, { scopes: ["shelf:read"] });
  assert.equal((await call("/v1/me", { bearer: key.full })).status, 200);

  const erased = await call("/v1/me", { method: "DELETE", cookie: account.cookie });
  assert.equal(erased.status, 200);
  const after = await call("/v1/me", { bearer: key.full });
  assert.equal(after.status, 401);
  assert.equal(after.body.code, "invalid_key");

  const rows = await pg.query<{ revoked_at: string | null; revoked_reason: string | null }>(
    "select revoked_at, revoked_reason from api_keys where id = $1",
    [key.id],
  );
  assert.ok(rows.rows[0]?.revoked_at);
  assert.equal(rows.rows[0]?.revoked_reason, "account_erased");
  const tomb = await pg.query<{ account_erased_at: string | null }>(
    "select account_erased_at from pagefold_users where id = $1",
    [account.userId],
  );
  assert.ok(tomb.rows[0]?.account_erased_at);
  const leftovers = await pg.query<{ idem: number; usage: number }>(
    `select (select count(*)::int from api_idempotency where account_id = $1) as idem,
            (select count(*)::int from api_usage_daily where account_id = $1) as usage`,
    [account.userId],
  );
  assert.equal(leftovers.rows[0]?.idem, 0);
  assert.equal(leftovers.rows[0]?.usage, 0);

  const bare = await accountFor("f1.bare@example.com");
  const bareKey = await createKey(bare, { scopes: ["shelf:read"] });
  await pg.query("delete from auth_credentials where user_id = $1", [bare.userId]);
  const bareCall = await call("/v1/me", { bearer: bareKey.full });
  assert.equal(bareCall.status, 401);
  assert.equal(bareCall.body.code, "invalid_key");
});

test("F2: every JSON-RPC message in an MCP batch counts toward limits and blocks of 21 are refused", async () => {
  const reader = await accountFor("f2.batch@example.com");
  const key = await createKey(reader, { scopes: ["shelf:read"] });
  const minuteStart = Math.floor(Date.now() / 60_000) * 60_000;
  await pg.query("delete from ai_use where bucket like 'api:%'");
  const messages = Array.from({ length: 20 }, (_, index) => ({
    jsonrpc: "2.0",
    id: index + 1,
    method: "tools/call",
    params: { name: "browse_shelf", arguments: { limit: 1 } },
  }));
  const batch = await call("/mcp", {
    method: "POST",
    bearer: key.full,
    headers: { accept: "application/json, text/event-stream" },
    body: messages,
  });
  assert.equal(batch.status, 200);
  assert.equal((JSON.parse(batch.text) as unknown[]).length, 20);
  const counts = await pg.query<{ bucket: string; used: number }>(
    "select bucket, used from ai_use where bucket in ($1, $2)",
    [`api:key:${key.id}:minute`, `api:account:${reader.userId}:minute`],
  );
  const byBucket = new Map(counts.rows.map((row) => [row.bucket, Number(row.used)]));
  assert.equal(byBucket.get(`api:key:${key.id}:minute`), 20);
  assert.equal(byBucket.get(`api:account:${reader.userId}:minute`), 20);

  const tooMany = await call("/mcp", {
    method: "POST",
    bearer: key.full,
    headers: { accept: "application/json, text/event-stream" },
    body: [...messages, { jsonrpc: "2.0", id: 21, method: "tools/list", params: {} }],
  });
  assert.equal(tooMany.status, 400);
  assert.equal(tooMany.body.code, "invalid_body");

  await pg.query(
    "insert into ai_use (bucket, window_start, used) values ($1, $2, 115) on conflict (bucket, window_start) do update set used = 115",
    [`api:key:${key.id}:minute`, minuteStart],
  );
  const limited = await call("/mcp", {
    method: "POST",
    bearer: key.full,
    headers: { accept: "application/json, text/event-stream" },
    body: messages,
  });
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, "rate_limited");
});

test("F3: scope and validation rejections do not charge limits or publish quota", async () => {
  const publisher = await accountFor("f3.publisher@example.com", "publisher");
  const readKey = await createKey(publisher, { scopes: ["shelf:read"] });
  const publishKey = await createKey(publisher, { scopes: ["books:publish"] });
  const bookId = "pb_f3_book";
  await insertPublisherBook(publisher.userId, bookId);
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const publishBucket = `api:account:${publisher.userId}:publish:hour`;
  await pg.query("delete from ai_use where bucket like 'api:%'");

  const deniedRest = await call(`/v1/books/${bookId}/publish`, {
    method: "POST",
    bearer: readKey.full,
    body: { access: "free" },
  });
  assert.equal(deniedRest.status, 403);
  assert.equal(deniedRest.body.code, "insufficient_scope");
  const deniedMcp = await mcpPost(readKey.full, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "publish_book", arguments: { book_id: bookId, access: "free" } },
  });
  assert.equal(deniedMcp.status, 403);
  assert.equal(deniedMcp.body.code, "insufficient_scope");
  const afterScope = await pg.query<{ count: number }>(
    "select count(*)::int as count from ai_use where bucket like 'api:%'",
  );
  assert.equal(afterScope.rows[0]?.count, 0);

  const invalidRest = await call(`/v1/books/${bookId}/publish`, {
    method: "POST",
    bearer: publishKey.full,
    body: { access: "paid" },
  });
  assert.equal(invalidRest.status, 400);
  assert.equal(invalidRest.body.code, "validation_error");
  const invalidMcp = await mcpPost(publishKey.full, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "publish_book", arguments: { book_id: bookId, access: "paid" } },
  });
  assert.equal(invalidMcp.status, 200);
  assert.equal((invalidMcp.body.result as { isError?: boolean }).isError, true);
  const afterInvalid = await pg.query<{ used: number }>(
    "select used from ai_use where bucket = $1 and window_start = $2",
    [publishBucket, hourStart],
  );
  assert.equal(afterInvalid.rows.length, 0);

  await pg.query(
    "insert into ai_use (bucket, window_start, used) values ($1, $2, 10) on conflict (bucket, window_start) do update set used = 10",
    [publishBucket, hourStart],
  );
  const deniedAtLimit = await call(`/v1/books/${bookId}/publish`, {
    method: "POST",
    bearer: readKey.full,
    body: { access: "free" },
  });
  assert.equal(deniedAtLimit.status, 403);
  const stillTen = await pg.query<{ used: number }>(
    "select used from ai_use where bucket = $1 and window_start = $2",
    [publishBucket, hourStart],
  );
  assert.equal(stillTen.rows[0]?.used, 10);
});

test("F4: active keys cap at 20, key changes are rate-limited, and a missing account fails closed", async () => {
  const account = await accountFor("f4.keys@example.com");
  const keys: MadeKey[] = [];
  for (let index = 0; index < 20; index += 1) {
    keys.push(await createKey(account, { name: `Cap ${index}` }));
  }
  const over = await call("/v1/api-keys", {
    method: "POST",
    cookie: account.cookie,
    body: { name: "Over", confirmed: true, scopes: ["shelf:read"], expiry_days: 7 },
  });
  assert.equal(over.status, 409);
  assert.match(String(over.body.error), /20 active/);
  const revoked = await call(`/v1/api-keys/${keys[0]!.id}/revoke`, {
    method: "POST",
    cookie: account.cookie,
    body: {},
  });
  assert.equal(revoked.status, 200);
  const made = await createKey(account, { name: "After revoke" });
  assert.ok(made.id);

  const rateAccount = await accountFor("f4.rate@example.com");
  const minuteStart = Math.floor(Date.now() / 60_000) * 60_000;
  await pg.query(
    "insert into ai_use (bucket, window_start, used) values ($1, $2, 30) on conflict (bucket, window_start) do update set used = 30",
    [`api:session:keys:${rateAccount.userId}:minute`, minuteStart],
  );
  const limited = await call("/v1/api-keys", {
    method: "POST",
    cookie: rateAccount.cookie,
    body: { name: "Blocked", confirmed: true, scopes: ["shelf:read"], expiry_days: 7 },
  });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) >= 1);
  assert.equal((await call("/v1/api-keys", { cookie: rateAccount.cookie })).status, 200);

  const ghost = await handleApiKeys(
    new Request("https://api.test/v1/api-keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Ghost", confirmed: true, scopes: ["shelf:read"], expiry_days: 7 }),
    }),
    "/v1/api-keys",
    db,
    "u_missing_guard",
    {},
  );
  assert.equal(ghost?.status, 403);
});

test("F4: idempotency maintenance clears expired rows for all accounts and caps one key", async () => {
  const account = await accountFor("f4.idem@example.com");
  const key = await createKey(account, { scopes: ["shelf:write"] });
  const other = await accountFor("f4.idem.other@example.com");
  const otherKey = await createKey(other, { scopes: ["shelf:write"] });
  await pg.query(
    `insert into api_idempotency
       (account_id, key_id, idem_key, method, path, body_hash, response_status, response_body,
        created_at, updated_at, expires_at)
     values ($1, $2, 'expired-other', 'POST', '/v1/shelf/items', 'h', 404, '{"code":"x"}'::jsonb,
             now() - interval '2 days', now() - interval '2 days', now() - interval '1 day')`,
    [other.userId, otherKey.id],
  );
  await pg.query(
    `insert into api_idempotency
       (account_id, key_id, idem_key, method, path, body_hash, response_status, response_body,
        created_at, updated_at, expires_at)
     select $1, $2, 'old-' || g, 'POST', '/v1/shelf/items', 'h', 404, '{"code":"x"}'::jsonb,
            now() - (g || ' seconds')::interval, now(), now() + interval '1 day'
     from generate_series(1, 205) g`,
    [account.userId, key.id],
  );
  const added = await call("/v1/shelf/items", {
    method: "POST",
    bearer: key.full,
    headers: { "idempotency-key": "fresh-idem" },
    body: { book_id: "pb_missing_for_idem" },
  });
  assert.equal(added.status, 404);
  const expiredGone = await pg.query(
    "select 1 from api_idempotency where key_id = $1 and idem_key = 'expired-other'",
    [otherKey.id],
  );
  assert.equal(expiredGone.rows.length, 0);
  const count = await pg.query<{ count: number }>(
    "select count(*)::int as count from api_idempotency where key_id = $1",
    [key.id],
  );
  assert.equal(count.rows[0]?.count, 200);
  const oldest = await pg.query(
    "select 1 from api_idempotency where key_id = $1 and idem_key = 'old-205'",
    [key.id],
  );
  assert.equal(oldest.rows.length, 0);
  const fresh = await pg.query(
    "select 1 from api_idempotency where key_id = $1 and idem_key = 'fresh-idem'",
    [key.id],
  );
  assert.equal(fresh.rows.length, 1);
});

test("F4: audit prune needs an old cutoff, stays owner-only, and normal deletes stay blocked", async () => {
  const old = await pg.query<{ id: string }>(
    "insert into audit_log (actor_id, account_id, action, target, created_at) values ('a', 'a', 'retention_old', 't', now() - interval '400 days') returning id",
  );
  const recent = await pg.query<{ id: string }>(
    "insert into audit_log (actor_id, account_id, action, target, created_at) values ('a', 'a', 'retention_recent', 't', now()) returning id",
  );
  await assert.rejects(pg.query("select audit_log_prune(now())"), /at least 30 days/);
  await assert.rejects(
    pg.query("delete from audit_log where id = $1", [old.rows[0]!.id]),
    /append-only/,
  );
  await assert.rejects(
    db.run(null, [{ text: "select audit_log_prune(now() - interval '400 days')" }]),
    /permission denied/,
  );
  const removed = await pg.query<{ removed: string | number }>(
    "select audit_log_prune(now() - interval '365 days') as removed",
  );
  assert.ok(Number(removed.rows[0]?.removed) >= 1);
  assert.equal((await pg.query("select 1 from audit_log where id = $1", [old.rows[0]!.id])).rows.length, 0);
  assert.equal(
    (await pg.query("select 1 from audit_log where id = $1", [recent.rows[0]!.id])).rows.length,
    1,
  );
});

test("F5: failed key authentication is limited per IP and answers 429 after 20 failures", async () => {
  const ip = "203.0.113.250";
  const minuteStart = Math.floor(Date.now() / 60_000) * 60_000;
  await pg.query(
    "insert into ai_use (bucket, window_start, used) values ($1, $2, 19) on conflict (bucket, window_start) do update set used = 19",
    [`api:authfail:${ip}:minute`, minuteStart],
  );
  const bad = `lum_live_ffffffffffffffff_${"A".repeat(43)}`;
  const twentieth = await call("/v1/me", { bearer: bad, headers: { "cf-connecting-ip": ip } });
  assert.equal(twentieth.status, 401);
  assert.equal(twentieth.body.code, "invalid_key");
  const used = await pg.query<{ used: number }>(
    "select used from ai_use where bucket = $1 and window_start = $2",
    [`api:authfail:${ip}:minute`, minuteStart],
  );
  assert.equal(used.rows[0]?.used, 20);
  const limited = await call("/v1/me", { bearer: bad, headers: { "cf-connecting-ip": ip } });
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, "rate_limited");
  assert.ok(Number(limited.headers.get("retry-after")) >= 1);
  const malformed = await call("/v1/me", {
    bearer: "lum_live_short",
    headers: { "cf-connecting-ip": ip },
  });
  assert.equal(malformed.status, 429);

  const account = await accountFor("f5.good@example.com");
  const key = await createKey(account, { scopes: ["shelf:read"] });
  assert.equal((await call("/v1/me", { bearer: key.full })).status, 200);
  assert.equal(
    (
      await mcpPost(key.full, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      })
    ).status,
    200,
  );
});

test("F6/F9: API and MCP responses carry security headers and reject oversized bodies early", async () => {
  const account = await accountFor("f6.headers@example.com");
  const key = await createKey(account, { scopes: ["shelf:write"] });
  const rest = await call("/v1/me", { bearer: key.full });
  assert.equal(rest.status, 200);
  const mcp = await mcpPost(key.full, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {},
  });
  assert.equal(mcp.status, 200);
  for (const response of [rest, mcp]) {
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.match(response.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  }

  const bigRest = await call("/v1/shelf/items", {
    method: "POST",
    bearer: key.full,
    rawBody: JSON.stringify({ book_id: "pb_x", pad: "x".repeat(70_000) }),
  });
  assert.equal(bigRest.status, 413);
  assert.equal(bigRest.body.code, "body_too_large");
  const bigMcp = await call("/mcp", {
    method: "POST",
    bearer: key.full,
    headers: { accept: "application/json, text/event-stream" },
    rawBody: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: { pad: "x".repeat(270_000) },
    }),
  });
  assert.equal(bigMcp.status, 413);
  assert.equal(bigMcp.body.code, "body_too_large");
});

test("F7: publish and unpublish SQL fail closed when the account or role is missing", async () => {
  await pg.query("select set_config('request.jwt.claims', $1::text, false)", [
    JSON.stringify({ sub: "u_missing_role_guard" }),
  ]);
  try {
    const pub = await pg.query<{ result: { ok: boolean; code: string } | string }>(
      "select pagefold_api_publish('pb_none', 'free', 0, null, null) as result",
    );
    const pubResult = typeof pub.rows[0]?.result === "string"
      ? (JSON.parse(pub.rows[0].result) as { ok: boolean; code: string })
      : pub.rows[0]?.result;
    assert.equal(pubResult?.ok, false);
    assert.equal(pubResult?.code, "publisher_role_required");
    const unpub = await pg.query<{ result: { ok: boolean; code: string } | string }>(
      "select pagefold_api_unpublish('pb_none', null, null) as result",
    );
    const unpubResult = typeof unpub.rows[0]?.result === "string"
      ? (JSON.parse(unpub.rows[0].result) as { ok: boolean; code: string })
      : unpub.rows[0]?.result;
    assert.equal(unpubResult?.ok, false);
    assert.equal(unpubResult?.code, "publisher_role_required");
  } finally {
    await pg.query("select set_config('request.jwt.claims', '', false)");
  }
});

test("CORS fails closed when allowlist is empty and matches the MCP origin allowlist", async () => {
  const corsHeadersFor = async (envValue: ApiEnv, origin: string) => {
    const response = await handleApi(
      new Request("https://api.test/health", { headers: { origin } }),
      envValue,
      async () => db,
    );
    assert.ok(response);
    return response.headers;
  };
  for (const origin of ["https://evil.example", "https://lumcroft.pages.dev"]) {
    const headers = await corsHeadersFor({}, origin);
    assert.equal(headers.get("access-control-allow-origin"), null);
    assert.equal(headers.get("access-control-allow-credentials"), null);
  }
  const nullOrigin = await corsHeadersFor(env, "null");
  assert.equal(nullOrigin.get("access-control-allow-origin"), null);
  const allowed = await corsHeadersFor(env, "https://lumcroft.test");
  assert.equal(allowed.get("access-control-allow-origin"), "https://lumcroft.test");
  const second = await corsHeadersFor(
    { PAGEFOLD_ALLOWED_ORIGIN: "https://lumcroft.test, https://second.example" },
    "https://second.example",
  );
  assert.equal(second.get("access-control-allow-origin"), "https://second.example");

  const account = await accountFor("cors.mcp@example.com");
  const key = await createKey(account, { scopes: ["shelf:read"] });
  const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
  const mcpAllowed = await mcpPost(key.full, list, { origin: "https://allowed.example" });
  assert.equal(mcpAllowed.status, 200);
  assert.equal(mcpAllowed.headers.get("access-control-allow-origin"), "https://allowed.example");
  assert.equal(mcpAllowed.headers.get("access-control-allow-credentials"), "true");
  const mcpEvil = await mcpPost(key.full, list, { origin: "https://evil.example" });
  assert.equal(mcpEvil.status, 403);
  assert.equal(mcpEvil.headers.get("access-control-allow-origin"), null);
  const mcpSite = await mcpPost(key.full, list, { origin: "https://lumcroft.test" });
  assert.equal(mcpSite.status, 200);
  assert.equal(mcpSite.headers.get("access-control-allow-origin"), "https://lumcroft.test");
  const mcpDefault = await mcpPost(key.full, list, { origin: "https://claude.ai" });
  assert.equal(mcpDefault.status, 200);
  assert.equal(mcpDefault.headers.get("access-control-allow-origin"), "https://claude.ai");
  const preflight = await call("/mcp", {
    method: "OPTIONS",
    headers: {
      origin: "https://allowed.example",
      "access-control-request-method": "POST",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "https://allowed.example");
});


test("an unverified or failed upload cannot be published through the public API", async () => {
  const publisher = await accountFor("publish.unverified@example.com", "publisher");
  const key = await createKey(publisher, { scopes: ["books:publish"], name: "Gate key" });
  const pendingId = "pb_unverified";
  await insertPublisherBook(publisher.userId, pendingId, { validation: "pending" });
  const refused = await call(`/v1/books/${pendingId}/publish`, {
    method: "POST",
    bearer: key.full,
    body: { access: "free" },
  });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.code, "book_not_verified");

  const failedId = "pb_failed_validation";
  await insertPublisherBook(publisher.userId, failedId, { validation: "failed" });
  const failed = await call(`/v1/books/${failedId}/publish`, {
    method: "POST",
    bearer: key.full,
    body: { access: "free" },
  });
  assert.equal(failed.status, 409, JSON.stringify(failed.body));
  assert.equal(failed.body.code, "book_not_verified");
  const untouched = await pg.query<{ status: string }>(
    "select status from pagefold_publisher_books where id = $1",
    [pendingId],
  );
  assert.equal(untouched.rows[0]?.status, "draft");
});
