// Reading stats per account, one row for each local day.
//
// A reader turns pages and reads while the reader window is open and focused.
// The browser or the desktop window adds each stretch to the day's row with an
// upsert, so Neon keeps one daily row per account: date, seconds, pages and
// books finished.

import { AuthError } from "./auth.ts";
import type { Db } from "./db.ts";

/// One daily row of reading stats.
export interface StatsDay {
  date: string;
  seconds: number;
  pages: number;
  books_finished: number;
}

const MAX_STATS_BYTES = 8 * 1024;
const MAX_DAY_SECONDS = 24 * 60 * 60;
const MAX_DAY_PAGES = 1_000_000;
const MAX_DAY_BOOKS = 10_000;

/// Read or add the reading stats of the caller.
export async function handleStats(
  request: Request,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response> {
  if (request.method === "GET") {
    const rows = await db.run(owner, [
      {
        text: `select day::text as date, seconds, pages, books_finished
               from pagefold_reading_stats
               where user_id = auth.user_id()
               order by day`,
      },
    ]);
    const days = (rows[0] ?? []).map((row) => ({
      date: String(row.date),
      seconds: wholeNumber(row.seconds),
      pages: wholeNumber(row.pages),
      books_finished: wholeNumber(row.books_finished),
    }));
    return statsJson(200, { days }, cors);
  }
  if (request.method === "DELETE") {
    const rows = await db.run(owner, [
      {
        text: "delete from pagefold_reading_stats where user_id = auth.user_id() returning day",
      },
    ]);
    return statsJson(200, { removed: rows[0]?.length ?? 0 }, cors);
  }
  if (request.method !== "POST") {
    return statsJson(405, { error: "Stats are read with GET and added with POST." }, cors);
  }
  const body = await readStatsJson(request);
  const date = validDay(body.date);
  const seconds = counted(body.seconds, "Seconds", MAX_DAY_SECONDS);
  const pages = counted(body.pages, "Pages", MAX_DAY_PAGES);
  const books = counted(body.books_finished, "Books finished", MAX_DAY_BOOKS);
  if (seconds + pages + books <= 0) {
    throw new AuthError("Add a positive number of seconds, pages or books.", 400);
  }
  const rows = await db.run(owner, [
    {
      text: `insert into pagefold_users (id) values (auth.user_id())
             on conflict (id) do nothing`,
    },
    {
      text: `insert into pagefold_reading_stats as s
               (user_id, day, seconds, pages, books_finished)
             values (auth.user_id(), $1::date, $2, $3, $4)
             on conflict (user_id, day) do update set
               seconds = s.seconds + excluded.seconds,
               pages = s.pages + excluded.pages,
               books_finished = s.books_finished + excluded.books_finished,
               updated_at = now()
             returning jsonb_build_object(
               'date', s.day::text,
               'seconds', s.seconds,
               'pages', s.pages,
               'books_finished', s.books_finished
             ) as day`,
      values: [date, seconds, pages, books],
    },
  ]);
  const held = rows[1]?.[0]?.day;
  const day = typeof held === "string" ? JSON.parse(held) : held;
  return statsJson(200, { day }, cors);
}

async function readStatsJson(request: Request): Promise<Record<string, unknown>> {
  const stated = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(stated) && stated > MAX_STATS_BYTES) {
    throw new AuthError("That stats entry is too large.", 413);
  }
  const text = await request.text();
  if (text.length > MAX_STATS_BYTES) {
    throw new AuthError("That stats entry is too large.", 413);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new AuthError("That stats entry is not JSON.", 400);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new AuthError("That stats entry must be a JSON object.", 400);
  }
  return value as Record<string, unknown>;
}

/// A real local date in YYYY-MM-DD form.
function validDay(value: unknown): string {
  const date = typeof value === "string" ? value.trim() : "";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) {
    throw new AuthError("A stats entry needs a date such as 2026-12-15.", 400);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new AuthError("A stats entry needs a real date such as 2026-12-15.", 400);
  }
  return date;
}

/// A whole, nonnegative count within a sane daily limit.
function counted(value: unknown, name: string, max: number): number {
  if (value === undefined || value === null) {
    return 0;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new AuthError(`${name} must be a whole number.`, 400);
  }
  if (value < 0) {
    throw new AuthError(`${name} cannot be negative.`, 400);
  }
  if (value > max) {
    throw new AuthError(`${name} is larger than one day can hold.`, 400);
  }
  return value;
}

function wholeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

function statsJson(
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
