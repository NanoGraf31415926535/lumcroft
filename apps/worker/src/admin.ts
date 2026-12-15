// The admin endpoints of the shelf service.
//
// The role is read from the caller's pagefold_users row in Postgres on every
// request. Nothing in the request body, header or browser says who is admin.
// The aggregate functions in Postgres check the same row again.

import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";

const ADMIN_ONLY = "This part of Pagefold is for admins only.";

/// True only when the database row of the signed in account says admin.
export async function isAdmin(db: Db, owner: string): Promise<boolean> {
  const rows = await db.run(owner, [
    { text: "select is_admin from pagefold_users where id = auth.user_id()" },
  ]);
  return rows[0]?.[0]?.is_admin === true;
}

/// Handle one `/v1/admin/...` request for an already signed in account.
export async function handleAdmin(
  request: Request,
  path: string,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response> {
  if (request.method !== "GET") {
    return json(405, { error: "Admin numbers are read with GET." }, cors);
  }
  if (!(await isAdmin(db, owner))) {
    return json(403, { error: ADMIN_ONLY }, cors);
  }
  try {
    if (path === "/v1/admin/stats") {
      const url = new URL(request.url);
      const from = (url.searchParams.get("from") ?? "").trim();
      const to = (url.searchParams.get("to") ?? "").trim();
      if (!from && !to) {
        const rows = await db.run(owner, [
          { text: "select pagefold_admin_stats(null::date, null::date) as stats" },
        ]);
        return json(200, parsed(rows, "stats"), cors);
      }
      if (!from || !to) {
        return json(400, { error: "Give both from and to dates, such as 2026-12-01 and 2026-12-15." }, cors);
      }
      const first = validDay(from);
      const last = validDay(to);
      if (first > last) {
        return json(400, { error: "The from date must not be after the to date." }, cors);
      }
      const rows = await db.run(owner, [
        {
          text: "select pagefold_admin_stats($1::date, $2::date) as stats",
          values: [first, last],
        },
      ]);
      return json(200, parsed(rows, "stats"), cors);
    }
    if (path === "/v1/admin/users") {
      const rows = await db.run(owner, [
        { text: "select pagefold_admin_users() as accounts" },
      ]);
      return json(200, parsed(rows, "accounts"), cors);
    }
    return json(404, { error: "There is no such admin address." }, cors);
  } catch (error) {
    if (error instanceof DateError) {
      return json(400, { error: "Give real dates such as 2026-12-01 and 2026-12-15." }, cors);
    }
    const failure = asDbError(error);
    if (failure.code === "42501") {
      return json(403, { error: ADMIN_ONLY }, cors);
    }
    if (failure.code === "28000") {
      return json(401, { error: "Sign in to use your shelf." }, cors);
    }
    if (failure.code === "22007") {
      return json(400, { error: "Give a real date range." }, cors);
    }
    throw error;
  }
}

/// A real date in YYYY-MM-DD form.
function validDay(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    throw new DateError();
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
    throw new DateError();
  }
  return value;
}

class DateError extends Error {
  constructor() {
    super("bad date");
  }
}

function parsed(rows: Record<string, unknown>[][], field: string): unknown {
  const held = rows[0]?.[0]?.[field];
  if (typeof held === "string") {
    try {
      return JSON.parse(held);
    } catch {
      return held;
    }
  }
  return held ?? null;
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
