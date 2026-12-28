// The public REST API under /v1 for API keys, and the service functions that
// MCP tools share. Every operation is scoped to the key's account and to the
// scopes of that key.

import {
  ACCOUNT_PER_MINUTE,
  IDEMPOTENCY_PER_KEY,
  KEY_PER_MINUTE,
  KEY_WRITES_PER_MINUTE,
  PUBLISH_PER_HOUR,
  allowApiRequest,
  apiJson,
  apiKeyToken,
  authFailure,
  authenticateApiKey,
  cleanId,
  hasScope,
  newRequestId,
  problem,
  recordUsage,
} from "./api-auth.ts";
import type { ApiAccessEnv, KeyAuth } from "./api-auth.ts";
import { sha256Hex } from "./auth.ts";
import { corsHeaders, readTextCapped } from "./http.ts";
import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";

export interface PublicApiEnv extends ApiAccessEnv {
  PAGEFOLD_ALLOWED_ORIGIN?: string;
}

export interface ServiceError {
  ok: false;
  status: number;
  code: string;
  title: string;
  detail: string;
}

export interface ShelfListOk {
  ok: true;
  data: Record<string, unknown>[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface PublishOk {
  ok: true;
  book_id: string;
  status: "live" | "pending_review";
  access: "free" | "paid";
  price_minor: number;
  review_id?: number;
}

export interface UnpublishOk {
  ok: true;
  book_id: string;
  status: "unpublished";
}

function parseJsonValue(value: unknown): unknown {
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

function encodeCursor(id: string): string {
  const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, id }));
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeCursor(value: string): string | null {
  if (!value || value.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { v?: unknown; id?: unknown };
    if (parsed.v !== 1 || typeof parsed.id !== "string" || !parsed.id) {
      return null;
    }
    return parsed.id;
  } catch {
    return null;
  }
}

/// Turn a store book id into the publisher book id used by the store tables.
export function normalizeStoreBookId(raw: string): string {
  let id = raw.trim();
  if (id.startsWith("store:pub-")) {
    id = id.slice("store:pub-".length);
    id = id.replace(/\.(?:epub|pdf)$/i, "");
  } else if (id.startsWith("pub-")) {
    id = id.slice(4);
  }
  return id;
}

export async function listShelfItems(
  db: Db,
  owner: string,
  limit: number,
  cursor: string | null,
): Promise<ShelfListOk | ServiceError> {
  let after: string | null = null;
  if (cursor !== null) {
    after = decodeCursor(cursor);
    if (after === null) {
      return {
        ok: false,
        status: 400,
        code: "invalid_cursor",
        title: "Invalid cursor",
        detail: "The cursor is not one that this endpoint gave out.",
      };
    }
  }
  const rows = await db.run(owner, [
    {
      text: `select pagefold_book_json(b) as book
             from pagefold_books b
             where b.user_id = auth.user_id()
               and ($2::text is null or b.id > $2)
             order by b.id asc
             limit $1`,
      values: [limit + 1, after],
    },
  ]);
  const all = (rows[0] ?? []).map((row) => parseJsonValue(row.book) as Record<string, unknown>);
  const hasMore = all.length > limit;
  const items = hasMore ? all.slice(0, limit) : all;
  const last = items[items.length - 1];
  const nextCursor = hasMore && last && typeof last.id === "string" ? encodeCursor(last.id) : null;
  return { ok: true, data: items, has_more: hasMore, next_cursor: nextCursor };
}

export async function addShelfItem(
  db: Db,
  owner: string,
  rawBookId: string,
): Promise<{ ok: true; book: Record<string, unknown> } | ServiceError> {
  const bookId = normalizeStoreBookId(rawBookId);
  if (!bookId || bookId.length > 200 || /[\u0000-\u001f\u007f]/.test(bookId)) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      title: "Invalid book id",
      detail: "Give a valid book_id of an approved store book.",
    };
  }
  const rows = await db.run(owner, [
    { text: "select pagefold_api_shelf_add($1) as result", values: [bookId] },
  ]);
  const result = parseJsonValue(rows[0]?.[0]?.result) as Record<string, unknown> | null;
  if (!result || result.ok !== true) {
    const code = String(result?.code ?? "failed");
    if (code === "book_not_found") {
      return {
        ok: false,
        status: 404,
        code: "book_not_found",
        title: "Book not found",
        detail: "There is no approved book with that id.",
      };
    }
    if (code === "purchase_required") {
      return {
        ok: false,
        status: 403,
        code: "purchase_required",
        title: "Purchase required",
        detail: "Buy this paid book before adding its content to your shelf.",
      };
    }
    return {
      ok: false,
      status: 400,
      code: "book_not_added",
      title: "Book not added",
      detail: "The book could not be added to the shelf.",
    };
  }
  return { ok: true, book: result.book as Record<string, unknown> };
}

export async function removeShelfItem(
  db: Db,
  owner: string,
  bookId: string,
): Promise<{ ok: true; removed: string } | ServiceError> {
  const rows = await db.run(owner, [
    {
      text: `with removed as (
               delete from pagefold_books
               where user_id = auth.user_id() and id = $1
               returning id
             ),
             pages as (
               delete from pagefold_saved_pages
               where user_id = auth.user_id()
                 and (url = $1 or id = 'page-' || $1)
                 and exists (select 1 from removed)
               returning id
             )
             select (select count(*)::int from removed) as removed`,
      values: [bookId],
    },
  ]);
  const removed = Number(rows[0]?.[0]?.removed ?? 0);
  if (removed === 0) {
    return {
      ok: false,
      status: 404,
      code: "not_found",
      title: "Book not on shelf",
      detail: "That book is not on this account's shelf.",
    };
  }
  return { ok: true, removed: bookId };
}

export interface PublishInput {
  access: "free" | "paid";
  price_minor?: number;
}

export function parsePublishInput(
  body: Record<string, unknown>,
): { ok: true; input: PublishInput } | ServiceError {
  const access = body.access;
  if (access !== "free" && access !== "paid") {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      title: "Invalid access",
      detail: "access must be free or paid.",
    };
  }
  if (access === "free") {
    if (body.price_minor !== undefined && body.price_minor !== null && body.price_minor !== 0) {
      return {
        ok: false,
        status: 400,
        code: "validation_error",
        title: "Invalid price",
        detail: "A free book must not have a positive price_minor.",
      };
    }
    return { ok: true, input: { access: "free", price_minor: 0 } };
  }
  const price = body.price_minor;
  if (
    typeof price !== "number" ||
    !Number.isInteger(price) ||
    price < 99 ||
    price > 9999
  ) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      title: "Invalid price",
      detail: "price_minor must be a whole number from 99 to 9999.",
    };
  }
  return { ok: true, input: { access: "paid", price_minor: price } };
}

function publishError(code: string): ServiceError {
  if (code === "book_not_found") {
    return {
      ok: false,
      status: 404,
      code,
      title: "Book not found",
      detail: "That book is not yours or does not exist.",
    };
  }
  if (code === "invalid_book_state") {
    return {
      ok: false,
      status: 409,
      code,
      title: "Book state conflict",
      detail: "Only a draft, rejected or unpublished book can be published.",
    };
  }
  if (code === "book_incomplete") {
    return {
      ok: false,
      status: 422,
      code,
      title: "Book incomplete",
      detail: "The book needs a title, an author, a format and a file before it can be published.",
    };
  }
  if (code === "publisher_role_required") {
    return {
      ok: false,
      status: 403,
      code,
      title: "Publisher role required",
      detail: "Only a publisher or admin account can publish books.",
    };
  }
  if (code === "book_not_verified") {
    return {
      ok: false,
      status: 409,
      code,
      title: "Book not verified",
      detail: "The uploaded file must pass server validation before the book can be published.",
    };
  }
  return {
    ok: false,
    status: 400,
    code: "validation_error",
    title: "Invalid publish request",
    detail: "The publish request could not be accepted.",
  };
}

export async function publishBook(
  db: Db,
  owner: string,
  keyId: string | null,
  bookId: string,
  input: PublishInput,
  requestId: string,
): Promise<PublishOk | ServiceError> {
  // An unverified or failed upload cannot go live through the API. A
  // database without migration 0029 has no validation column and skips this
  // check, so older tests remain valid.
  try {
    const check = await db.run(owner, [
      {
        text: "select validation_status from pagefold_publisher_books where id = $1",
        values: [bookId],
      },
    ]);
    const status = check[0]?.[0]?.validation_status;
    if (typeof status === "string" && status !== "passed") {
      return publishError("book_not_verified");
    }
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code !== "42703" && failure.code !== "42P01") {
      throw error;
    }
  }
  const rows = await db.run(owner, [
    {
      text: "select pagefold_api_publish($1, $2, $3, $4, $5) as result",
      values: [bookId, input.access, input.price_minor ?? 0, keyId, requestId],
    },
  ]);
  const result = parseJsonValue(rows[0]?.[0]?.result) as Record<string, unknown> | null;
  if (!result || result.ok !== true) {
    return publishError(String(result?.code ?? "validation_error"));
  }
  return {
    ok: true,
    book_id: String(result.book_id),
    status: result.status === "pending_review" ? "pending_review" : "live",
    access: result.access === "paid" ? "paid" : "free",
    price_minor: Number(result.price_minor ?? 0),
    ...(result.review_id !== undefined && result.review_id !== null
      ? { review_id: Number(result.review_id) }
      : {}),
  };
}

export async function unpublishBook(
  db: Db,
  owner: string,
  keyId: string | null,
  bookId: string,
  requestId: string,
): Promise<UnpublishOk | ServiceError> {
  const rows = await db.run(owner, [
    {
      text: "select pagefold_api_unpublish($1, $2, $3) as result",
      values: [bookId, keyId, requestId],
    },
  ]);
  const result = parseJsonValue(rows[0]?.[0]?.result) as Record<string, unknown> | null;
  if (!result || result.ok !== true) {
    const code = String(result?.code ?? "validation_error");
    if (code === "book_not_found") {
      return {
        ok: false,
        status: 404,
        code,
        title: "Book not found",
        detail: "That book is not yours or does not exist.",
      };
    }
    if (code === "invalid_book_state") {
      return {
        ok: false,
        status: 409,
        code,
        title: "Book state conflict",
        detail: "Only a published or pending book can be unpublished.",
      };
    }
    if (code === "publisher_role_required") {
      return {
        ok: false,
        status: 403,
        code,
        title: "Publisher role required",
        detail: "Only a publisher or admin account can unpublish books.",
      };
    }
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      title: "Invalid unpublish request",
      detail: "The unpublish request could not be accepted.",
    };
  }
  return { ok: true, book_id: String(result.book_id), status: "unpublished" };
}

function routeGroupOf(method: string, path: string): string {
  if (path === "/v1/me") {
    return "me";
  }
  if (path === "/v1/shelf") {
    return method === "GET" ? "shelf_read" : "shelf_write";
  }
  if (path === "/v1/shelf/items" || path.startsWith("/v1/shelf/items/")) {
    return "shelf_write";
  }
  if (/^\/v1\/books\/[^/]+\/(?:publish|unpublish)$/.test(path)) {
    return "publish";
  }
  return "other";
}

interface ParsedRoute {
  kind: "me" | "shelf" | "shelf_add" | "shelf_remove" | "publish" | "unpublish" | "unknown";
  methodOk: boolean;
  allow?: string;
  bookId?: string;
  scope?: "shelf:read" | "shelf:write" | "books:publish";
}

function parseRoute(method: string, path: string): ParsedRoute {
  if (path === "/v1/me") {
    return { kind: "me", methodOk: method === "GET", allow: "GET" };
  }
  if (path === "/v1/shelf") {
    return { kind: "shelf", methodOk: method === "GET", allow: "GET", scope: "shelf:read" };
  }
  if (path === "/v1/shelf/items") {
    return { kind: "shelf_add", methodOk: method === "POST", allow: "POST", scope: "shelf:write" };
  }
  const remove = /^\/v1\/shelf\/items\/([^/]+)$/.exec(path);
  if (remove) {
    let id: string | null = null;
    try {
      id = cleanId(decodeURIComponent(remove[1] ?? ""));
    } catch {
      id = null;
    }
    return {
      kind: "shelf_remove",
      methodOk: method === "DELETE",
      allow: "DELETE",
      scope: "shelf:write",
      bookId: id ?? "",
    };
  }
  const publish = /^\/v1\/books\/([^/]+)\/(publish|unpublish)$/.exec(path);
  if (publish) {
    let id: string | null = null;
    try {
      id = cleanId(decodeURIComponent(publish[1] ?? ""));
    } catch {
      id = null;
    }
    const action = publish[2] === "publish" ? "publish" : "unpublish";
    return {
      kind: action,
      methodOk: method === "POST",
      allow: "POST",
      scope: "books:publish",
      bookId: id ?? "",
    };
  }
  return { kind: "unknown", methodOk: false };
}

interface IdemClaim {
  kind: "proceed" | "replay" | "conflict" | "in_progress";
  status?: number;
  body?: Record<string, unknown>;
}

async function beginIdempotency(
  db: Db,
  auth: KeyAuth,
  key: string,
  method: string,
  path: string,
  bodyHash: string,
): Promise<IdemClaim> {
  const accountId = auth.account_id ?? "";
  const keyId = auth.key_id ?? "";
  await db.run(accountId, [
    {
      text: "select api_idempotency_maintenance($1, $2)",
      values: [keyId, IDEMPOTENCY_PER_KEY - 1],
    },
  ]);
  const claimed = await db.run(accountId, [
    {
      text: `insert into api_idempotency
               (account_id, key_id, idem_key, method, path, body_hash, expires_at)
             values ($1, $2, $3, $4, $5, $6, now() + interval '24 hours')
             on conflict (key_id, idem_key) do nothing
             returning idem_key`,
      values: [accountId, keyId, key, method, path, bodyHash],
    },
  ]);
  if ((claimed[0] ?? []).length > 0) {
    return { kind: "proceed" };
  }
  const existing = await db.run(accountId, [
    {
      text: `select method, path, body_hash, response_status, response_body,
                    (response_status is null and created_at < now() - interval '1 minute') as stale
             from api_idempotency where key_id = $1 and idem_key = $2`,
      values: [keyId, key],
    },
  ]);
  const row = existing[0]?.[0];
  if (!row) {
    return { kind: "in_progress" };
  }
  if (
    String(row.method) !== method ||
    String(row.path) !== path ||
    String(row.body_hash) !== bodyHash
  ) {
    return { kind: "conflict" };
  }
  if (row.response_status !== null && row.response_status !== undefined) {
    const body = parseJsonValue(row.response_body);
    return {
      kind: "replay",
      status: Number(row.response_status),
      body:
        body && typeof body === "object" && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : {},
    };
  }
  if (row.stale === true) {
    const reclaimed = await db.run(accountId, [
      {
        text: `update api_idempotency
               set created_at = now(), updated_at = now(),
                   expires_at = now() + interval '24 hours',
                   method = $3, path = $4, body_hash = $5,
                   response_status = null, response_body = null
               where key_id = $1 and idem_key = $2 and response_status is null
               returning idem_key`,
        values: [keyId, key, method, path, bodyHash],
      },
    ]);
    if ((reclaimed[0] ?? []).length > 0) {
      return { kind: "proceed" };
    }
  }
  return { kind: "in_progress" };
}

async function finishIdempotency(
  db: Db,
  auth: KeyAuth,
  key: string,
  status: number,
  body: Record<string, unknown>,
): Promise<void> {
  await db.run(auth.account_id ?? "", [
    {
      text: `update api_idempotency
             set response_status = $3, response_body = $4::jsonb,
                 updated_at = now(), expires_at = now() + interval '24 hours'
             where key_id = $1 and idem_key = $2`,
      values: [auth.key_id ?? "", key, status, JSON.stringify(body)],
    },
  ]);
}

async function dropIdempotency(db: Db, auth: KeyAuth, key: string): Promise<void> {
  try {
    await db.run(auth.account_id ?? "", [
      {
        text: "delete from api_idempotency where key_id = $1 and idem_key = $2 and response_status is null",
        values: [auth.key_id ?? "", key],
      },
    ]);
  } catch {
    // The request already failed; a stale claim expires on its own.
  }
}

/// Handle one request that carries a `lum_live_...` Bearer key.
export async function handlePublicApi(
  request: Request,
  env: PublicApiEnv,
  open: () => Promise<Db>,
): Promise<Response> {
  const requestId = newRequestId();
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const cors = corsHeaders(request, env.PAGEFOLD_ALLOWED_ORIGIN ?? "");
  const method = request.method.toUpperCase();

  let db: Db;
  let auth: KeyAuth;
  try {
    db = await open();
    auth = await authenticateApiKey(request, open, env);
  } catch (error) {
    const failure = asDbError(error);
    console.error("lumcroft api auth:", failure.code, failure.message);
    return problem(
      500,
      "server_error",
      "Server error",
      "The API could not check the key right now. Try again.",
      requestId,
      cors,
    );
  }

  if (!auth.ok) {
    const failure = authFailure(auth);
    if (auth.key_id && auth.account_id) {
      await recordUsage(db, auth, routeGroupOf(method, path), failure.status);
    }
    return problem(
      failure.status,
      failure.code,
      failure.title,
      failure.detail,
      requestId,
      cors,
      failure.status === 429 && auth.retry_after
        ? { headers: { "retry-after": String(auth.retry_after) } }
        : {},
    );
  }

  const group = routeGroupOf(method, path);
  let response: Response;
  try {
    response = await runAuthenticated(request, path, method, url, env, db, auth, cors, requestId);
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code === "42501") {
      response = problem(
        403,
        "forbidden",
        "Forbidden",
        "That row belongs to another account.",
        requestId,
        cors,
      );
    } else if (failure.code === "28000") {
      response = problem(
        401,
        "invalid_key",
        "Invalid API key",
        "The API key is missing, malformed or not known.",
        requestId,
        cors,
      );
    } else {
      console.error("lumcroft public api:", failure.code, failure.message);
      response = problem(
        500,
        "server_error",
        "Server error",
        "The API could not complete the request. Try again.",
        requestId,
        cors,
      );
    }
  }
  await recordUsage(db, auth, group, response.status);
  return response;
}

async function runAuthenticated(
  request: Request,
  path: string,
  method: string,
  url: URL,
  _env: PublicApiEnv,
  db: Db,
  auth: KeyAuth,
  cors: Record<string, string>,
  requestId: string,
): Promise<Response> {
  const route = parseRoute(method, path);
  const isWrite = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  let rateHeaders: Record<string, string> = {};
  const error = (
    status: number,
    code: string,
    title: string,
    detail: string,
    extra: Record<string, string> = {},
  ): Response =>
    problem(status, code, title, detail, requestId, cors, {
      headers: { ...rateHeaders, ...extra },
    });
  const ok = (status: number, body: Record<string, unknown>, extra: Record<string, string> = {}): Response =>
    apiJson(status, body, cors, requestId, { ...rateHeaders, ...extra });
  const charge = async (publish: boolean): Promise<Response | null> => {
    const rate = await allowApiRequest(db, auth, { write: isWrite, publish });
    rateHeaders = rate.headers;
    if (!rate.allowed) {
      return error(
        429,
        "rate_limited",
        "Too many requests",
        `Rate limit reached. Try again in ${rate.retryAfter} seconds.`,
      );
    }
    return null;
  };

  if (route.kind === "unknown") {
    return error(404, "not_found", "Not found", "There is no such API address.");
  }
  if (!route.methodOk) {
    return error(
      405,
      "method_not_allowed",
      "Method not allowed",
      "This endpoint does not accept that method.",
      route.allow ? { allow: route.allow } : {},
    );
  }
  if (route.scope && !hasScope(auth, route.scope)) {
    return error(
      403,
      "insufficient_scope",
      "Forbidden",
      `This API key does not have the ${route.scope} scope.`,
    );
  }

  if (route.kind === "me") {
    const stop = await charge(false);
    if (stop) {
      return stop;
    }
    return ok(200, {
      account: {
        id: auth.account?.id ?? auth.account_id ?? "",
        email: auth.account?.email ?? null,
        display_name: auth.account?.display_name ?? null,
        role: auth.account?.role ?? "reader",
      },
      key: {
        id: auth.key?.id ?? auth.key_id ?? "",
        name: auth.key?.name ?? "",
        prefix: auth.key?.key_prefix ?? "",
        scopes: auth.key?.scopes ?? [],
        created_at: auth.key?.created_at ?? null,
        expires_at: auth.key?.expires_at ?? null,
      },
    });
  }

  if (route.kind === "shelf") {
    const limitRaw = url.searchParams.get("limit");
    let limit = 20;
    if (limitRaw !== null) {
      if (!/^\d{1,3}$/.test(limitRaw)) {
        return error(400, "validation_error", "Invalid limit", "limit must be a whole number from 1 to 100.");
      }
      limit = Number(limitRaw);
      if (limit < 1 || limit > 100) {
        return error(400, "validation_error", "Invalid limit", "limit must be a whole number from 1 to 100.");
      }
    }
    const stop = await charge(false);
    if (stop) {
      return stop;
    }
    const cursor = url.searchParams.get("cursor");
    const listed = await listShelfItems(db, auth.account_id ?? "", limit, cursor);
    if (!listed.ok) {
      return error(listed.status, listed.code, listed.title, listed.detail);
    }
    return ok(200, {
      data: listed.data,
      has_more: listed.has_more,
      next_cursor: listed.next_cursor,
    });
  }

  if (route.kind === "shelf_remove") {
    if (!route.bookId) {
      return error(400, "validation_error", "Invalid book id", "Give a valid book id in the path.");
    }
    const stop = await charge(false);
    if (stop) {
      return stop;
    }
    const removed = await removeShelfItem(db, auth.account_id ?? "", route.bookId);
    if (!removed.ok) {
      return error(removed.status, removed.code, removed.title, removed.detail);
    }
    return ok(200, { removed: true, book_id: removed.removed });
  }

  // Every POST supports an Idempotency-Key for 24 hours.
  const read = await readTextCapped(request, 64 * 1024);
  if (!read.ok) {
    return problem(read.status, read.code, "Body too large", read.detail, requestId, cors);
  }
  const rawBody = read.text;
  const idemHeader = request.headers.get("idempotency-key");
  let idemKey: string | null = null;
  if (idemHeader !== null) {
    const trimmed = idemHeader.trim();
    if (!trimmed || trimmed.length > 255 || !/^[\x21-\x7e]+$/.test(trimmed)) {
      return error(
        400,
        "validation_error",
        "Invalid Idempotency-Key",
        "Idempotency-Key must be 1 to 255 visible ASCII characters.",
      );
    }
    idemKey = trimmed;
  }
  let body: Record<string, unknown> = {};
  if (rawBody.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return error(400, "invalid_json", "Invalid JSON", "The request body is not valid JSON.");
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return error(400, "invalid_body", "Invalid body", "The request body must be a JSON object.");
    }
    body = parsed as Record<string, unknown>;
  }

  // Validate the route arguments before any rate bucket is charged, so a
  // scope or validation rejection never spends publish quota.
  let chargePublish = false;
  if (route.kind === "shelf_add" && !cleanId(body.book_id)) {
    return error(
      400,
      "validation_error",
      "Invalid book id",
      "Give book_id as the id of an approved store book.",
    );
  }
  if (route.kind === "publish") {
    if (!route.bookId) {
      return error(400, "validation_error", "Invalid book id", "Give a valid book id in the path.");
    }
    const parsed = parsePublishInput(body);
    if (!parsed.ok) {
      return error(parsed.status, parsed.code, parsed.title, parsed.detail);
    }
    const role = auth.account?.role;
    if (role !== "publisher" && role !== "admin") {
      return error(
        403,
        "publisher_role_required",
        "Publisher role required",
        "Only a publisher or admin account can publish books.",
      );
    }
    chargePublish = true;
  }
  if (route.kind === "unpublish") {
    if (!route.bookId) {
      return error(400, "validation_error", "Invalid book id", "Give a valid book id in the path.");
    }
    const role = auth.account?.role;
    if (role !== "publisher" && role !== "admin") {
      return error(
        403,
        "publisher_role_required",
        "Publisher role required",
        "Only a publisher or admin account can unpublish books.",
      );
    }
  }
  const stop = await charge(chargePublish);
  if (stop) {
    return stop;
  }

  if (idemKey !== null) {
    const bodyHash = await sha256Hex(rawBody);
    const claim = await beginIdempotency(
      db,
      auth,
      idemKey,
      method,
      path,
      bodyHash,
    );
    if (claim.kind === "conflict") {
      return error(
        422,
        "idempotency_conflict",
        "Idempotency key conflict",
        "This Idempotency-Key was already used with a different request body.",
      );
    }
    if (claim.kind === "in_progress") {
      return error(
        409,
        "idempotency_in_progress",
        "Request in progress",
        "Another request with this Idempotency-Key is still running. Try again in a moment.",
        { "retry-after": "1" },
      );
    }
    if (claim.kind === "replay") {
      return ok(claim.status ?? 200, claim.body ?? {}, { "idempotent-replayed": "true" });
    }
    try {
      const done = await performPost(
        route,
        db,
        auth,
        body,
        cors,
        requestId,
        rateHeaders,
        error,
        ok,
      );
      if (done.body) {
        await finishIdempotency(db, auth, idemKey, done.status, done.body);
      }
      return done.response;
    } catch (thrown) {
      await dropIdempotency(db, auth, idemKey);
      throw thrown;
    }
  }

  const done = await performPost(
    route,
    db,
    auth,
    body,
    cors,
    requestId,
    rateHeaders,
    error,
    ok,
  );
  return done.response;
}

async function performPost(
  route: ParsedRoute,
  db: Db,
  auth: KeyAuth,
  body: Record<string, unknown>,
  _cors: Record<string, string>,
  requestId: string,
  _rateHeaders: Record<string, string>,
  error: (
    status: number,
    code: string,
    title: string,
    detail: string,
    extra?: Record<string, string>,
  ) => Response,
  ok: (status: number, body: Record<string, unknown>, extra?: Record<string, string>) => Response,
): Promise<{ response: Response; status: number; body: Record<string, unknown> | null }> {
  if (route.kind === "shelf_add") {
    const rawId = body.book_id;
    const bookId = cleanId(rawId);
    if (!bookId) {
      const response = error(
        400,
        "validation_error",
        "Invalid book id",
        "Give book_id as the id of an approved store book.",
      );
      return { response, status: response.status, body: await bodyOf(response) };
    }
    const added = await addShelfItem(db, auth.account_id ?? "", bookId);
    if (!added.ok) {
      const response = error(added.status, added.code, added.title, added.detail);
      return { response, status: response.status, body: await bodyOf(response) };
    }
    const response = ok(201, { added: true, book: added.book });
    return { response, status: 201, body: { added: true, book: added.book } };
  }

  if (route.kind === "publish") {
    if (!route.bookId) {
      const response = error(400, "validation_error", "Invalid book id", "Give a valid book id in the path.");
      return { response, status: response.status, body: await bodyOf(response) };
    }
    const parsed = parsePublishInput(body);
    if (!parsed.ok) {
      const response = error(parsed.status, parsed.code, parsed.title, parsed.detail);
      return { response, status: response.status, body: await bodyOf(response) };
    }
    const published = await publishBook(
      db,
      auth.account_id ?? "",
      auth.key_id ?? null,
      route.bookId ?? "",
      parsed.input,
      requestId,
    );
    if (!published.ok) {
      const response = error(published.status, published.code, published.title, published.detail);
      return { response, status: response.status, body: await bodyOf(response) };
    }
    const answer: Record<string, unknown> = {
      book_id: published.book_id,
      status: published.status,
      access: published.access,
      price_minor: published.price_minor,
    };
    if (published.review_id !== undefined) {
      answer.review_id = published.review_id;
    }
    const response = ok(200, answer);
    return { response, status: 200, body: answer };
  }

  if (route.kind === "unpublish") {
    if (!route.bookId) {
      const response = error(400, "validation_error", "Invalid book id", "Give a valid book id in the path.");
      return { response, status: response.status, body: await bodyOf(response) };
    }
    const unpublished = await unpublishBook(
      db,
      auth.account_id ?? "",
      auth.key_id ?? null,
      route.bookId ?? "",
      requestId,
    );
    if (!unpublished.ok) {
      const response = error(unpublished.status, unpublished.code, unpublished.title, unpublished.detail);
      return { response, status: response.status, body: await bodyOf(response) };
    }
    const answer = { book_id: unpublished.book_id, status: "unpublished" };
    const response = ok(200, answer);
    return { response, status: 200, body: answer };
  }

  const response = error(404, "not_found", "Not found", "There is no such API address.");
  return { response, status: 404, body: await bodyOf(response) };
}

async function bodyOf(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const clone = response.clone();
    const value = (await clone.json()) as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export {
  ACCOUNT_PER_MINUTE,
  KEY_PER_MINUTE,
  KEY_WRITES_PER_MINUTE,
  PUBLISH_PER_HOUR,
  apiKeyToken,
};
