// P4 discovery routes: server side search, the section spots of the home
// storefront and the rich public book page.
//
// Every route is public. Free books and paid book samples are readable with
// no account. The SQL functions read approved stored rows only and never
// return file or cover bytes.

import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";
import { cleanText, databaseStatus, decodePart, json, parseRow } from "./publisher-core.ts";

const SORTS = ["relevance", "newest", "fair", "price_low", "price_high", "title"] as const;

function integerParam(value: string | null, fallback: number): number {
  if (value === null || value.trim() === "") {
    return fallback;
  }
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : Number.NaN;
}

/// Merge live community review ratings over the older shelf rating aggregate
/// for the books in one discovery answer. A book with no visible review keeps
/// its existing numbers, so the store shows review ratings as soon as a book
/// has one and the P4 numbers stay unchanged for books without reviews.
async function withCommunityRatings(
  db: Db,
  answer: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  let ratings: Record<string, { average_rating?: number; rating_count?: number }> = {};
  try {
    const rows = await db.run(null, [{ text: "select pagefold_community_rating_map() as ratings" }]);
    const held = parseRow(rows, 0, "ratings");
    if (held && typeof held === "object" && !Array.isArray(held)) {
      ratings = held as Record<string, { average_rating?: number; rating_count?: number }>;
    }
  } catch {
    return answer;
  }
  const apply = (book: unknown): void => {
    if (!book || typeof book !== "object" || Array.isArray(book)) return;
    const row = book as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id : "";
    const found = id ? ratings[id] : undefined;
    if (found && typeof found.rating_count === "number" && found.rating_count > 0) {
      row.average_rating = found.average_rating ?? 0;
      row.rating_count = found.rating_count;
    }
  };
  if (Array.isArray(answer.books)) answer.books.forEach(apply);
  if (answer.book) apply(answer.book);
  if (answer.sections && typeof answer.sections === "object" && !Array.isArray(answer.sections)) {
    for (const list of Object.values(answer.sections as Record<string, unknown>)) {
      if (Array.isArray(list)) list.forEach(apply);
    }
  }
  return answer;
}

/// Handle `/v1/discover/*`. Returns null when the address is another route.
export async function handleDiscover(
  request: Request,
  path: string,
  _env: unknown,
  open: () => Promise<Db>,
  cors: Record<string, string>,
): Promise<Response | null> {
  if (path !== "/v1/discover" && !path.startsWith("/v1/discover/")) {
    return null;
  }
  if (request.method !== "GET") {
    return json(405, { error: "Discovery is read with GET." }, cors);
  }
  try {
    const db = await open();

    if (path === "/v1/discover/search") {
      const url = new URL(request.url);
      const query = cleanText(url.searchParams.get("q") ?? "", 200);
      const askedSort = cleanText(url.searchParams.get("sort") ?? "", 40).toLowerCase();
      const sort = (SORTS as readonly string[]).includes(askedSort) ? askedSort : "relevance";
      const category = cleanText(url.searchParams.get("category") ?? "", 80) || null;
      const tag = cleanText(url.searchParams.get("tag") ?? "", 80) || null;
      const freeRaw = (url.searchParams.get("free") ?? "").trim().toLowerCase();
      const freeOnly = freeRaw === "1" || freeRaw === "true" || freeRaw === "yes";
      const limit = integerParam(url.searchParams.get("limit"), 20);
      const offset = integerParam(url.searchParams.get("offset"), 0);
      if (!Number.isFinite(limit) || limit < 1 || limit > 50) {
        return json(400, { error: "Give a limit between 1 and 50." }, cors);
      }
      if (!Number.isFinite(offset) || offset < 0) {
        return json(400, { error: "Give an offset of zero or more." }, cors);
      }
      const rows = await db.run(null, [
        {
          text: "select pagefold_discover_search($1, $2, $3, $4, $5, $6, $7) as result",
          values: [query, sort, category, tag, freeOnly, limit, offset],
        },
      ]);
      const answer = (parseRow(rows, 0, "result") as Record<string, unknown> | null) ?? {};
      return json(200, await withCommunityRatings(db, answer), cors);
    }

    if (path === "/v1/discover/home") {
      const rows = await db.run(null, [{ text: "select pagefold_discover_home() as result" }]);
      const answer = (parseRow(rows, 0, "result") as Record<string, unknown> | null) ?? {};
      return json(200, await withCommunityRatings(db, answer), cors);
    }

    const bookMatch = /^\/v1\/discover\/books\/([^/]+)$/.exec(path);
    if (bookMatch) {
      const id = decodePart(bookMatch[1] ?? "");
      if (id === null) {
        return json(400, { error: "That book id is not valid." }, cors);
      }
      if (!id.trim() || id.length > 120) {
        return json(404, { error: "This book is not in the store." }, cors);
      }
      const rows = await db.run(null, [
        { text: "select pagefold_discover_book($1) as book", values: [id] },
      ]);
      const book = parseRow(rows, 0, "book") as Record<string, unknown> | null;
      if (!book) {
        return json(404, { error: "This book is not in the store." }, cors);
      }
      return json(200, await withCommunityRatings(db, { book }), cors);
    }

    return json(404, { error: "There is no such discovery address." }, cors);
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code === "42P01" || failure.code === "42883") {
      return json(503, { error: "Discovery is not ready on this service yet." }, cors);
    }
    return databaseStatus(error, cors);
  }
}
