// The in-app notifications of one signed in account.
//
// Every request here is already signed in: the caller comes from the session
// cookie or the Bearer token, and the Postgres functions read the same owner
// from auth.user_id(). A notification id that belongs to another account
// answers the same 404 as an id that does not exist, so one account can never
// read or change another account's list.

import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";

const NOT_FOUND = "That notification was not found.";

/// Handle one `/v1/notifications...` request for a signed in account, or
/// answer null for another address.
export async function handleNotifications(
  request: Request,
  path: string,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response | null> {
  if (path !== "/v1/notifications" && !path.startsWith("/v1/notifications/")) {
    return null;
  }
  try {
    if (path === "/v1/notifications") {
      if (request.method !== "GET") {
        return json(405, { error: "Notifications are read with GET." }, cors);
      }
      const rows = await db.run(owner, [
        { text: "select pagefold_notifications_list() as list" },
      ]);
      return json(200, parsed(rows, "list"), cors);
    }
    if (path === "/v1/notifications/read-all") {
      if (request.method !== "POST") {
        return json(405, { error: "All notifications are marked read with POST." }, cors);
      }
      const rows = await db.run(owner, [
        { text: "select pagefold_notifications_read_all() as result" },
      ]);
      return json(200, parsed(rows, "result"), cors);
    }
    const mark = /^\/v1\/notifications\/([^/]+)\/read$/.exec(path);
    if (mark) {
      if (request.method !== "POST") {
        return json(405, { error: "A notification is marked read with POST." }, cors);
      }
      let id = "";
      try {
        id = decodeURIComponent(mark[1] ?? "");
      } catch {
        return json(404, { error: NOT_FOUND }, cors);
      }
      if (!/^[0-9]{1,18}$/.test(id)) {
        return json(404, { error: NOT_FOUND }, cors);
      }
      const rows = await db.run(owner, [
        {
          text: "select pagefold_notification_read($1) as result",
          values: [id],
        },
      ]);
      const result = parsed(rows, "result") as { updated?: unknown; unread?: unknown } | null;
      if (!result || Number(result.updated ?? 0) <= 0) {
        return json(404, { error: NOT_FOUND }, cors);
      }
      return json(200, result, cors);
    }
    return json(404, { error: "There is no such notification address." }, cors);
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code === "28000") {
      return json(401, { error: "Sign in to read your notifications." }, cors);
    }
    if (failure.code === "42P01" || failure.code === "42883") {
      return json(503, { error: "The notification tables are not made yet. Try again in a moment." }, cors);
    }
    console.error("pagefold notifications:", failure.code, failure.message);
    return json(500, { error: "Your notifications could not be answered. Try again in a moment." }, cors);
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
