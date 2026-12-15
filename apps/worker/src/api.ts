// The Pagefold shelf service.
//
// Every request here belongs to one Clerk user, and that user is the only owner
// of every row it touches. The service never takes a user id from the caller:
// it comes from the signed Clerk session token, and Postgres enforces it with
// row level security.
//
// The work happens in Postgres, not in the Worker. A shelf is built by one
// query and replaced by one query, so a request stays well under the 10 ms of
// CPU that the free Worker plan allows.

import { handleAi } from "./ai.ts";
import type { AiEnv } from "./ai.ts";
import { AuthError, clerkConfig, verifySessionToken } from "./clerk.ts";
import { asDbError } from "./db.ts";
import type { Db, Query } from "./db.ts";
import { corsHeaders } from "./http.ts";

/// The values this service reads from its environment. The database address and
/// the Clerk secret stay here: neither is ever sent to a browser.
export interface ApiEnv extends AiEnv {
  /// The Neon Postgres address. A Worker secret.
  DATABASE_URL?: string;
  /// The Clerk instance address, such as https://your-app.clerk.accounts.dev.
  CLERK_ISSUER?: string;
  /// The JWKS address, when it is not the one Clerk publishes by default.
  CLERK_JWKS_URL?: string;
  /// Origins that may use a session token, separated by commas.
  CLERK_AUTHORIZED_PARTIES?: string;
  /// The Clerk secret key. It is only used to delete a Clerk user and to mint
  /// a short token for the desktop app. Without it those two answers say so.
  CLERK_SECRET_KEY?: string;
  /// The one origin that may call this service.
  PAGEFOLD_ALLOWED_ORIGIN?: string;
}

/// The largest shelf document this service accepts, in bytes.
const MAX_SHELF_BYTES = 8 * 1024 * 1024;

/// A shelf request, or null when the address belongs to another part of the
/// Worker, such as a page fetch.
export async function handleApi(
  request: Request,
  env: ApiEnv,
  open: () => Promise<Db>,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path !== "/health" && !path.startsWith("/v1/")) {
    return null;
  }
  const cors = corsHeaders(request, env.PAGEFOLD_ALLOWED_ORIGIN ?? "");
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  try {
    if (path === "/health") {
      return await health(env, open, cors);
    }
    // The AI helper has no account of its own: every visitor is counted by
    // address, so a reader who has not signed in can still ask.
    if (path === "/v1/ai") {
      return await handleAi(request, env, cors, open);
    }
    // The desktop hands in a session id, not a token: it has none yet. Clerk
    // and the secret key decide whether that session is real.
    if (path === "/v1/desktop/token" && request.method === "POST") {
      return await desktopToken(request, env, cors);
    }
    const owner = await signIn(request, env);
    const db = await open();
    if (path === "/v1/me") {
      if (request.method === "GET") {
        return await me(db, owner, cors);
      }
      if (request.method === "DELETE") {
        return await eraseAccount(env, db, owner, cors);
      }
      return json(405, { error: "Your account is read with GET and erased with DELETE." }, cors);
    }
    if (path === "/v1/shelf") {
      return await shelf(request, db, owner, cors);
    }
    const book = /^\/v1\/books\/([^/]+)$/.exec(path);
    if (book) {
      return await bookById(request, db, owner, decodeURIComponent(book[1] ?? ""), cors);
    }
    return json(404, { error: "There is no such Pagefold service address." }, cors);
  } catch (error) {
    if (error instanceof AuthError) {
      return json(error.status, { error: error.message }, cors);
    }
    return databaseError(error, cors);
  }
}

/// A plain answer about the service, its database and its sign in, for a check
/// by hand. It names no address and no secret.
async function health(
  env: ApiEnv,
  open: () => Promise<Db>,
  cors: Record<string, string>,
): Promise<Response> {
  let database = "up";
  try {
    const db = await open();
    await db.run(null, [{ text: "select 1 as ok" }]);
  } catch (error) {
    database = "down";
    console.error("pagefold health:", asDbError(error).message);
  }
  return json(
    200,
    {
      ok: true,
      service: "pagefold",
      version: 1,
      database,
      sign_in: clerkConfig(env) ? "set" : "missing",
    },
    cors,
  );
}

/// Who the caller is, and the row that makes them an owner.
async function me(db: Db, owner: string, cors: Record<string, string>): Promise<Response> {
  const rows = await db.run(owner, [{ text: "select pagefold_user_ensure() as user" }]);
  return json(200, { user: value(rows, 0, "user") }, cors);
}

/// Erase the caller's shelf, and the Clerk user when the secret key is set.
///
/// A Clerk user lives in Clerk, not in Postgres. Without the secret key this
/// service cannot delete it, and it says so instead of pretending.
async function eraseAccount(
  env: ApiEnv,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response> {
  const rows = await db.run(owner, [
    { text: "select pagefold_shelf_erase() as removed" },
    { text: "delete from pagefold_users where id = auth.user_id() returning id" },
  ]);
  const removed = value(rows, 0, "removed");
  const secret = (env.CLERK_SECRET_KEY ?? "").trim();
  if (!secret) {
    return json(
      200,
      {
        shelf_erased: true,
        removed,
        clerk_user_deleted: null,
        message:
          "Your shelf is erased. Your Clerk account still exists. Delete it in the Clerk dashboard, or set CLERK_SECRET_KEY on the Worker.",
      },
      cors,
    );
  }
  const answer = await fetch(`https://api.clerk.com/v1/users/${encodeURIComponent(owner)}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${secret}` },
  });
  const deleted = answer.ok;
  return json(
    200,
    {
      shelf_erased: true,
      removed,
      clerk_user_deleted: deleted,
      message: deleted
        ? "Your shelf and your Clerk account are erased."
        : "Your shelf is erased. Clerk did not delete the account; try again later.",
    },
    cors,
  );
}

/// A short Clerk session token for the desktop app.
///
/// The desktop keeps the Clerk session id in the OS keychain, never a token.
/// Minting a token from it needs the secret key, so without that key the
/// desktop says the session cannot be renewed.
async function desktopToken(
  request: Request,
  env: ApiEnv,
  cors: Record<string, string>,
): Promise<Response> {
  const secret = (env.CLERK_SECRET_KEY ?? "").trim();
  if (!secret) {
    return json(
      503,
      { error: "The desktop app cannot renew its sign in. Set CLERK_SECRET_KEY on the Worker." },
      cors,
    );
  }
  const body = (await readJson(request)) as { session_id?: unknown };
  const session = typeof body.session_id === "string" ? body.session_id.trim() : "";
  if (!session) {
    return json(400, { error: "A session id is needed." }, cors);
  }
  const answer = await fetch(
    `https://api.clerk.com/v1/sessions/${encodeURIComponent(session)}/tokens`,
    { method: "POST", headers: { authorization: `Bearer ${secret}` } },
  );
  if (!answer.ok) {
    return json(401, { error: "That sign in is no longer valid. Sign in again." }, cors);
  }
  const held = (await answer.json()) as { jwt?: unknown };
  const token = typeof held.jwt === "string" ? held.jwt : "";
  if (!token) {
    return json(502, { error: "Clerk did not answer with a token. Try again." }, cors);
  }
  // The identity is the one Clerk put in the token, not something the caller
  // says. A token without a subject is no token at all.
  const user = subjectOf(token);
  if (!user) {
    return json(502, { error: "Clerk did not answer with a token. Try again." }, cors);
  }
  return json(200, { token, user }, cors);
}

/// The `sub` of a JWT, read without checking it: Clerk made it, and the shelf
/// service checks every request again.
function subjectOf(token: string): string {
  const part = token.split(".")[1];
  if (!part) {
    return "";
  }
  try {
    const body = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as {
      sub?: unknown;
    };
    return typeof body.sub === "string" ? body.sub : "";
  } catch {
    return "";
  }
}

/// The shelf of the caller: read, replace or erase.
async function shelf(
  request: Request,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response> {
  if (request.method === "GET") {
    const rows = await db.run(owner, [{ text: "select pagefold_shelf_document() as shelf" }]);
    return json(200, value(rows, 0, "shelf"), cors);
  }
  if (request.method === "DELETE") {
    const rows = await db.run(owner, [{ text: "select pagefold_shelf_erase() as removed" }]);
    return json(200, { removed: value(rows, 0, "removed") }, cors);
  }
  if (request.method !== "PUT") {
    return json(405, { error: "The shelf is read with GET, replaced with PUT and erased with DELETE." }, cors);
  }
  const document = await readJson(request);
  const rows = await db.run(owner, [
    {
      text: "select pagefold_shelf_replace($1::jsonb) as counts",
      values: [JSON.stringify(document)],
    },
  ]);
  return json(200, { saved: true, counts: value(rows, 0, "counts") }, cors);
}

/// One book of the caller, by its id.
async function bookById(
  request: Request,
  db: Db,
  owner: string,
  id: string,
  cors: Record<string, string>,
): Promise<Response> {
  if (!id.trim()) {
    return json(400, { error: "A book needs an id." }, cors);
  }
  if (request.method === "GET") {
    const rows = await db.run(owner, [
      {
        text: `select pagefold_book_json(b) as book from pagefold_books b
               where b.id = $1`,
        values: [id],
      },
    ]);
    const book = value(rows, 0, "book");
    if (book === null || book === undefined) {
      return json(404, { error: "That book is not on your shelf." }, cors);
    }
    return json(200, { book }, cors);
  }
  if (request.method === "DELETE") {
    const rows = await db.run(owner, [
      { text: "delete from pagefold_books where id = $1 returning id", values: [id] },
    ]);
    if (rows[0]?.length === 0) {
      return json(404, { error: "That book is not on your shelf." }, cors);
    }
    return json(200, { removed: id }, cors);
  }
  if (request.method !== "PUT") {
    return json(405, { error: "A book is read with GET, kept with PUT and removed with DELETE." }, cors);
  }
  const body = await readJson(request);
  const found = body as Record<string, unknown>;
  const title = typeof found.title === "string" ? found.title.trim() : "";
  if (!title) {
    return json(400, { error: "A book needs a title." }, cors);
  }
  const source = typeof found.source === "string" ? found.source : "local_file";
  if (!["local_file", "store", "saved_page"].includes(source)) {
    return json(400, { error: "A book source is local_file, store or saved_page." }, cors);
  }
  const collections = Array.isArray(found.collections)
    ? found.collections.filter((value) => typeof value === "string")
    : [];
  // The owner row comes first: a book needs an owner, always.
  const ensure: Query = {
    text: `insert into pagefold_users (id) values (auth.user_id())
           on conflict (id) do nothing`,
  };
  const query: Query = {
    text: `insert into pagefold_books as b (
             user_id, id, title, author, format, location, source, added_at,
             last_read, cover_path, collections, from_store
           ) values (
             auth.user_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9,
             array(select jsonb_array_elements_text($10::jsonb)), $11::jsonb
           )
           on conflict (user_id, id) do update set
             title = excluded.title, author = excluded.author, format = excluded.format,
             location = excluded.location, source = excluded.source,
             added_at = excluded.added_at, last_read = excluded.last_read,
             cover_path = excluded.cover_path, collections = excluded.collections,
             from_store = excluded.from_store, updated_at = now()
           returning pagefold_book_json(b) as book`,
    values: [
      id,
      title,
      text(found.author),
      text(found.format),
      text(found.location),
      source,
      whole(found.added_at),
      found.last_read === null || found.last_read === undefined ? null : whole(found.last_read),
      found.cover_path === null || found.cover_path === undefined ? null : text(found.cover_path),
      JSON.stringify(collections),
      JSON.stringify(found.from_store ?? null),
    ],
  };
  const rows = await db.run(owner, [ensure, query]);
  return json(200, { book: value(rows, 1, "book") }, cors);
}

/// The Clerk user id behind the request, or an AuthError.
async function signIn(request: Request, env: ApiEnv): Promise<string> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!token) {
    throw new AuthError("Sign in to use your shelf.");
  }
  const config = clerkConfig(env);
  if (!config) {
    throw new AuthError(
      "Sign in is not set up on this service. Set CLERK_ISSUER and CLERK_JWKS_URL on the Worker.",
      503,
    );
  }
  const claims = await verifySessionToken(token, config);
  return claims.sub;
}

/// Read a JSON object body, and refuse one that is too large.
async function readJson(request: Request): Promise<unknown> {
  const stated = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(stated) && stated > MAX_SHELF_BYTES) {
    throw new AuthError("That shelf is larger than 8 MB, so it was not saved.", 413);
  }
  const body = await request.text();
  if (body.length > MAX_SHELF_BYTES) {
    throw new AuthError("That shelf is larger than 8 MB, so it was not saved.", 413);
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new AuthError("That request is not JSON.", 400);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new AuthError("That request must be a JSON object.", 400);
  }
  return value;
}

/// One value of the first row, or null when there is no row.
function value(rows: Record<string, unknown>[][], index: number, name: string): unknown {
  const row = rows[index]?.[0];
  const held = row?.[name];
  if (typeof held === "string") {
    try {
      return JSON.parse(held);
    } catch {
      return held;
    }
  }
  return held ?? null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function whole(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
}

function json(
  status: number,
  body: unknown,
  cors: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

/// Turn a database refusal into a short sentence and the right status.
function databaseError(error: unknown, cors: Record<string, string>): Response {
  const failure = asDbError(error);
  const message = failure.message ?? "";
  if (failure.code === "42P01") {
    return json(
      503,
      { error: "The database has no Pagefold tables yet. Run the migrations in db/migrations." },
      cors,
    );
  }
  if (failure.code === "28000") {
    return json(401, { error: "Sign in to use your shelf." }, cors);
  }
  if (failure.code === "42501") {
    return json(403, { error: "That row belongs to another account." }, cors);
  }
  if (failure.code === "23503") {
    return json(400, { error: "That book is not on the shelf." }, cors);
  }
  if (failure.code === "23505") {
    return json(409, { error: "That row already exists." }, cors);
  }
  if (failure.code.startsWith("22") || failure.code === "P0001") {
    return json(400, { error: "That request has a value the database cannot keep." }, cors);
  }
  console.error("pagefold shelf database error", failure.code, message);
  return json(500, { error: "The shelf database answered with an error. Try again." }, cors);
}
