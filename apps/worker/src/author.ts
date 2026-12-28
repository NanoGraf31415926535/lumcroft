// Author identity, pen names and the public author pages.
//
// Public routes read only approved listings through a security definer
// function. Signed in author routes are for a publisher or admin account; the
// role is read from Postgres inside each SQL function, never from the body.
// No user id is ever taken from the request: auth.user_id() is the session.

import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";
import { readTextCapped } from "./http.ts";

function json(status: number, body: unknown, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function firstRow(rows: Record<string, unknown>[][], key: string): Record<string, unknown> | null {
  const value = rows[0]?.[0]?.[key];
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

async function readObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const read = await readTextCapped(request, 64 * 1024);
    if (!read.ok) return null;
    const parsed = JSON.parse(read.text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function authorError(error: unknown, cors: Record<string, string>): Response {
  const failure = asDbError(error);
  const message = failure.message ?? "";
  if (failure.code === "28000") return json(401, { error: "Sign in to manage your author profile." }, cors);
  if (failure.code === "42P01") {
    return json(503, { error: "The database has no Lumcroft tables yet. Run the migrations." }, cors);
  }
  if (failure.code === "42501") {
    return json(403, { error: message || "This part of Lumcroft is for publishers only." }, cors);
  }
  if (failure.code === "23505") {
    return json(409, { error: message || "That address is already taken." }, cors);
  }
  if (failure.code === "23503") {
    return json(409, { error: message || "That row is still in use." }, cors);
  }
  if (failure.code === "P0002") {
    return json(404, { error: message || "That row was not found." }, cors);
  }
  if (failure.code === "P0001" || failure.code.startsWith("22")) {
    return json(400, { error: message || "That request has a value the database cannot keep." }, cors);
  }
  console.error("lumcroft author error", failure.code, message);
  return json(500, { error: "The author service could not answer. Try again." }, cors);
}

/// Public author profile and approved book list. No sign in is needed.
export async function handleAuthorPublic(
  request: Request,
  path: string,
  open: () => Promise<Db>,
  cors: Record<string, string>,
): Promise<Response | null> {
  const match = /^\/v1\/authors\/([^/]+)(?:\/(books))?$/.exec(path);
  if (!match) return null;
  if (request.method !== "GET") {
    return json(405, { error: "Author pages are read with GET." }, cors);
  }
  let slug = "";
  try {
    slug = decodeURIComponent(match[1] ?? "");
  } catch {
    return json(400, { error: "That author address is not valid." }, cors);
  }
  try {
    const db = await open();
    if (match[2] === "books") {
      const rows = await db.run(null, [
        { text: "select pagefold_author_books_public_list($1) as books", values: [slug] },
      ]);
      const books = rows[0]?.[0]?.books;
      return json(200, { slug, books: Array.isArray(books) ? books : [] }, cors);
    }
    const rows = await db.run(null, [
      { text: "select pagefold_author_public($1) as author", values: [slug] },
    ]);
    const author = firstRow(rows, "author");
    if (!author) return json(404, { error: "No such author." }, cors);
    return json(200, { author }, cors);
  } catch (error) {
    return authorError(error, cors);
  }
}

/// Signed in author routes: profile, pen names and the consent-aware identity.
export async function handleAuthor(
  request: Request,
  path: string,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response | null> {
  try {
    if (path === "/v1/author/me") {
      if (request.method !== "GET") {
        return json(405, { error: "Your author profile is read with GET and saved with PUT /v1/author/profile." }, cors);
      }
      const rows = await db.run(owner, [{ text: "select pagefold_author_me() as author" }]);
      return json(200, { author: firstRow(rows, "author") }, cors);
    }

    if (path === "/v1/author/profile") {
      if (request.method !== "PUT") {
        return json(405, { error: "Save your author profile with PUT." }, cors);
      }
      const body = await readObject(request);
      if (!body) return json(400, { error: "Send a JSON object." }, cors);
      const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
      const rows = await db.run(owner, [
        {
          text: "select pagefold_author_profile_save($1, $2, $3, $4) as author",
          values: [text(body.display_name), text(body.slug), text(body.bio), text(body.website_url)],
        },
      ]);
      return json(200, { author: firstRow(rows, "author") }, cors);
    }

    if (path === "/v1/author/pen-names") {
      if (request.method === "GET") {
        const rows = await db.run(owner, [{ text: "select pagefold_author_me() as author" }]);
        const author = firstRow(rows, "author");
        const penNames = author && Array.isArray(author.pen_names) ? author.pen_names : [];
        return json(200, { pen_names: penNames }, cors);
      }
      if (request.method === "POST") {
        const body = await readObject(request);
        if (!body) return json(400, { error: "Send a JSON object." }, cors);
        const rows = await db.run(owner, [
          {
            text: "select pagefold_pen_name_add($1, $2, $3, $4) as pen_name",
            values: [
              typeof body.name === "string" ? body.name : "",
              typeof body.slug === "string" ? body.slug : "",
              typeof body.bio === "string" ? body.bio : "",
              body.is_default === true,
            ],
          },
        ]);
        return json(201, { pen_name: firstRow(rows, "pen_name") }, cors);
      }
      return json(405, { error: "Pen names are read with GET and added with POST." }, cors);
    }

    const match = /^\/v1\/author\/pen-names\/([^/]+)$/.exec(path);
    if (match) {
      let id = "";
      try {
        id = decodeURIComponent(match[1] ?? "");
      } catch {
        return json(400, { error: "That pen name id is not valid." }, cors);
      }
      if (request.method === "PATCH") {
        const body = await readObject(request);
        if (!body) return json(400, { error: "Send a JSON object." }, cors);
        const nullableText = (value: unknown): string | null => (typeof value === "string" ? value : null);
        const rows = await db.run(owner, [
          {
            text: "select pagefold_pen_name_update($1, $2, $3, $4, $5) as pen_name",
            values: [
              id,
              nullableText(body.name),
              nullableText(body.slug),
              nullableText(body.bio),
              typeof body.is_default === "boolean" ? body.is_default : null,
            ],
          },
        ]);
        return json(200, { pen_name: firstRow(rows, "pen_name") }, cors);
      }
      if (request.method === "DELETE") {
        const rows = await db.run(owner, [
          { text: "select pagefold_pen_name_delete($1) as deleted", values: [id] },
        ]);
        return json(200, { deleted: firstRow(rows, "deleted") ?? { deleted: true, id } }, cors);
      }
      return json(405, { error: "A pen name is changed with PATCH and removed with DELETE." }, cors);
    }

    return null;
  } catch (error) {
    return authorError(error, cors);
  }
}
