// P3 reader routes: the live owned library, single-row progress, highlights,
// notes and collections, and the admin gift route.
//
// Every write is scoped to the signed in account in Postgres. Simulated
// entitlements never appear in the owned library and never grant access here.

import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";
import {
  BodyError,
  cleanText,
  databaseStatus,
  json,
  parseRow,
  readObject,
} from "./publisher-core.ts";

function decodePart(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function wholeNumber(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : 0;
}

function realNumber(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : 0;
}

function failureAnswer(error: unknown, cors: Record<string, string>): Response {
  if (error instanceof BodyError) return json(error.status, { error: error.message }, cors);
  const failure = asDbError(error);
  if (failure.code === "28000") return json(401, { error: "Sign in first." }, cors);
  if (failure.code === "42501") return json(403, { error: "Admin only." }, cors);
  if (failure.code === "P0002") {
    return json(404, { error: failure.message || "That record was not found." }, cors);
  }
  if (failure.code === "22023" || failure.code === "22007") {
    return json(400, { error: failure.message }, cors);
  }
  return databaseStatus(error, cors);
}

/// Handle every P3 reader route. Returns null when the path is not one of them.
export async function handleReader(
  request: Request,
  path: string,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response | null> {
  const readerPath = path === "/v1/reader" || path.startsWith("/v1/reader/");
  const giftPath = path === "/v1/admin/gifts";
  if (!readerPath && !giftPath) return null;

  const method = request.method;
  try {
    if (giftPath) {
      if (method !== "POST") return json(405, { error: "A gift is given with POST." }, cors);
      const body = await readObject(request, 16 * 1024);
      const email = cleanText(body.email, 254);
      const bookId = cleanText(body.book_id, 120);
      if (!email || !bookId) return json(400, { error: "Give an email address and a book." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_gift_grant($1, $2) as gift", values: [email, bookId] },
      ]);
      return json(200, { gift: parseRow(rows, 0, "gift") ?? {}, simulated: false }, cors);
    }

    if (path === "/v1/reader/library") {
      if (method !== "GET") return json(405, { error: "The owned library is read with GET." }, cors);
      const rows = await db.run(owner, [{ text: "select pagefold_reader_library() as books" }]);
      return json(200, { books: parseRow(rows, 0, "books") ?? [], environment: "live" }, cors);
    }

    if (path === "/v1/reader/position") {
      if (method !== "POST") return json(405, { error: "A reading position is saved with POST." }, cors);
      const body = await readObject(request, 16 * 1024);
      const book = cleanText(body.book, 500);
      if (!book) return json(400, { error: "Give the book id." }, cors);
      const rows = await db.run(owner, [
        {
          text: "select pagefold_reader_position_save($1, $2, $3, $4) as position",
          values: [book, wholeNumber(body.chapter), wholeNumber(body.block), realNumber(body.percent)],
        },
      ]);
      return json(200, { position: parseRow(rows, 0, "position") ?? {} }, cors);
    }

    if (path === "/v1/reader/highlights") {
      if (method !== "POST") return json(405, { error: "A highlight is saved with POST." }, cors);
      const body = await readObject(request, 64 * 1024);
      const book = cleanText(body.book, 500);
      if (!book) return json(400, { error: "Give the book id." }, cors);
      const rows = await db.run(owner, [
        {
          text: "select pagefold_reader_highlight_save($1, $2, $3, $4, $5, $6, $7, $8) as highlight",
          values: [
            cleanText(body.id, 120),
            book,
            wholeNumber(body.chapter),
            wholeNumber(body.block),
            wholeNumber(body.start),
            wholeNumber(body.end),
            typeof body.text === "string" ? body.text.slice(0, 8000) : "",
            cleanText(body.colour, 40),
          ],
        },
      ]);
      return json(200, { highlight: parseRow(rows, 0, "highlight") ?? {} }, cors);
    }

    const highlightMatch = /^\/v1\/reader\/highlights\/([^/]+)$/.exec(path);
    if (highlightMatch) {
      if (method !== "DELETE") return json(405, { error: "A highlight is removed with DELETE." }, cors);
      const id = decodePart(highlightMatch[1] ?? "");
      if (id === null) return json(400, { error: "That highlight id is not valid." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_reader_highlight_delete($1) as result", values: [id] },
      ]);
      return json(200, { result: parseRow(rows, 0, "result") ?? {} }, cors);
    }

    if (path === "/v1/reader/notes") {
      if (method !== "POST") return json(405, { error: "A note is saved with POST." }, cors);
      const body = await readObject(request, 64 * 1024);
      const book = cleanText(body.book, 500);
      if (!book) return json(400, { error: "Give the book id." }, cors);
      const rows = await db.run(owner, [
        {
          text: "select pagefold_reader_note_save($1, $2, $3, $4, $5, $6, $7, $8) as note",
          values: [
            cleanText(body.id, 120),
            book,
            wholeNumber(body.chapter),
            wholeNumber(body.block),
            wholeNumber(body.start),
            wholeNumber(body.end),
            typeof body.text === "string" ? body.text.slice(0, 16000) : "",
            cleanText(body.highlight, 120),
          ],
        },
      ]);
      return json(200, { note: parseRow(rows, 0, "note") ?? {} }, cors);
    }

    const noteMatch = /^\/v1\/reader\/notes\/([^/]+)$/.exec(path);
    if (noteMatch) {
      if (method !== "DELETE") return json(405, { error: "A note is removed with DELETE." }, cors);
      const id = decodePart(noteMatch[1] ?? "");
      if (id === null) return json(400, { error: "That note id is not valid." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_reader_note_delete($1) as result", values: [id] },
      ]);
      return json(200, { result: parseRow(rows, 0, "result") ?? {} }, cors);
    }

    if (path === "/v1/reader/collections") {
      if (method !== "POST") return json(405, { error: "A collection is saved with POST." }, cors);
      const body = await readObject(request, 16 * 1024);
      const name = cleanText(body.name, 120);
      if (!name) return json(400, { error: "A collection needs a name." }, cors);
      const rows = await db.run(owner, [
        {
          text: "select pagefold_reader_collection_save($1, $2, $3) as collection",
          values: [cleanText(body.id, 120), name, wholeNumber(body.order)],
        },
      ]);
      return json(200, { collection: parseRow(rows, 0, "collection") ?? {} }, cors);
    }

    const collectionMatch = /^\/v1\/reader\/collections\/([^/]+)$/.exec(path);
    if (collectionMatch) {
      if (method !== "DELETE") return json(405, { error: "A collection is removed with DELETE." }, cors);
      const id = decodePart(collectionMatch[1] ?? "");
      if (id === null) return json(400, { error: "That collection id is not valid." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_reader_collection_delete($1) as result", values: [id] },
      ]);
      return json(200, { result: parseRow(rows, 0, "result") ?? {} }, cors);
    }

    const memberMatch = /^\/v1\/reader\/collections\/([^/]+)\/books$/.exec(path);
    if (memberMatch) {
      if (method !== "POST") return json(405, { error: "Collection membership is changed with POST." }, cors);
      const id = decodePart(memberMatch[1] ?? "");
      if (id === null) return json(400, { error: "That collection id is not valid." }, cors);
      const body = await readObject(request, 16 * 1024);
      const book = cleanText(body.book, 500);
      if (!book) return json(400, { error: "Give the book id." }, cors);
      const rows = await db.run(owner, [
        {
          text: "select pagefold_reader_collection_member($1, $2, $3) as membership",
          values: [id, book, body.member !== false],
        },
      ]);
      return json(200, { membership: parseRow(rows, 0, "membership") ?? {} }, cors);
    }

    return json(404, { error: "There is no such reader address." }, cors);
  } catch (error) {
    return failureAnswer(error, cors);
  }
}
