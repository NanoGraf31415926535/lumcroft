// The in-app notifications of one signed in account.
//
// Every request here is already signed in: the caller comes from the session
// cookie or the Bearer token, and the Postgres functions read the same owner
// from auth.user_id(). A notification id that belongs to another account
// answers the same 404 as an id that does not exist, so one account can never
// read or change another account's list.

import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";
import { readTextCapped } from "./http.ts";
import { mailReady, notificationEmail, sendMail } from "./mail.ts";
import type { MailEnv } from "./mail.ts";

const NOT_FOUND = "That notification was not found.";

/// The values notification email delivery reads.
export interface NotificationMailEnv extends MailEnv {
  PAGEFOLD_ALLOWED_ORIGIN?: string;
}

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
    if (path === "/v1/notifications/preference") {
      if (request.method === "GET") {
        const rows = await db.run(owner, [
          { text: "select pagefold_notification_email_get() as preference" },
        ]);
        return json(200, parsed(rows, "preference"), cors);
      }
      if (request.method !== "POST") {
        return json(405, { error: "The email preference is read with GET and saved with POST." }, cors);
      }
      const read = await readTextCapped(request, 8 * 1024, "That request is too large.");
      let body: Record<string, unknown> | null = null;
      if (read.ok) {
        try {
          const parsed = JSON.parse(read.text) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            body = parsed as Record<string, unknown>;
          }
        } catch {
          body = null;
        }
      }
      if (!body || typeof body.email !== "boolean") {
        return json(400, { error: "Choose whether notification emails are on or off." }, cors);
      }
      const rows = await db.run(owner, [
        {
          text: "select pagefold_notification_email_set($1) as preference",
          values: [body.email],
        },
      ]);
      return json(200, parsed(rows, "preference"), cors);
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

/// The public site origin used in notification email links.
export function notificationSiteOrigin(
  env: NotificationMailEnv,
  requestUrl: string,
): string {
  const allowed = (env.PAGEFOLD_ALLOWED_ORIGIN ?? "")
    .split(",")
    .map((item) => item.trim())
    .find((item) => item.length > 0);
  if (allowed) {
    return allowed.replace(/\/+$/, "");
  }
  try {
    return new URL(requestUrl).origin;
  } catch {
    return "https://lumcroft.pages.dev";
  }
}

/// Send the emails for notifications that wait for one. The claim marks each
/// row before the mail goes out, so retries and concurrent requests never send
/// the same notification twice. Accounts with the email preference off are
/// claimed and dropped without a send.
export async function dispatchNotificationEmails(
  env: NotificationMailEnv,
  open: () => Promise<Db>,
  requestUrl: string,
): Promise<void> {
  if (!mailReady(env)) {
    return;
  }
  const base = notificationSiteOrigin(env, requestUrl);
  const notificationsUrl = `${base}/?page=notifications`;
  const db = await open();
  for (let round = 0; round < 5; round += 1) {
    const rows = await db.run(null, [
      { text: "select pagefold_notification_email_claim(20) as claimed" },
    ]);
    const claimed = parsed(rows, "claimed");
    if (!Array.isArray(claimed) || claimed.length === 0) {
      return;
    }
    for (const item of claimed) {
      const row = (item ?? {}) as Record<string, unknown>;
      const email = typeof row.email === "string" ? row.email.trim() : "";
      if (!email) {
        continue;
      }
      const title = typeof row.title === "string" && row.title.trim() ? row.title : "Lumcroft update";
      const body = typeof row.body === "string" ? row.body : "";
      const rawLink = typeof row.link === "string" && row.link.startsWith("/") ? row.link : "";
      const link = rawLink ? `${base}${rawLink}` : notificationsUrl;
      const mail = notificationEmail(title, body, link, notificationsUrl);
      await sendMail(email, mail.subject, mail.text, mail.html, env).catch(() => null);
    }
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
