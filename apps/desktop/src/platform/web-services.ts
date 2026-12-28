// JSON calls from the web shell to the Worker: stats, notifications and the
// single-row reader routes. Every call sends the session cookie.

import type {
  AppNotification,
  NotificationList,
  NotificationReadResult,
} from "../types";

async function serviceCall(
  path: string,
  init: RequestInit,
  unreachable: string,
): Promise<Record<string, unknown>> {
  const headers = new Headers(init.headers);
  if (init.body) {
    headers.set("content-type", "application/json");
  }
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { ...init, headers, credentials: "include" });
  } catch {
    throw new Error(unreachable);
  }
  if (response.status === 401) {
    throw new Error("Your sign in has ended. Sign in again.");
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(
      typeof body.error === "string"
        ? body.error
        : `The service answered ${response.status}.`,
    );
  }
  return body;
}

/// One call to a single-row `/v1/reader/*` route.
export async function readerRequest(
  path: string,
  init: RequestInit = {},
): Promise<Record<string, unknown>> {
  return serviceCall(
    path,
    init,
    "Your reading cannot be reached. Check your connection and try again.",
  );
}

export async function webStatsRequest(
  path: string,
  init: RequestInit = {},
): Promise<Record<string, unknown>> {
  return serviceCall(
    path,
    init,
    "The stats service cannot be reached. Check your connection and try again.",
  );
}

export async function webNotificationsRequest(
  path: string,
  init: RequestInit = {},
): Promise<Record<string, unknown>> {
  return serviceCall(
    path,
    init,
    "Your notifications cannot be reached. Check your connection and try again.",
  );
}

function notificationOf(value: unknown): AppNotification | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const held = value as Record<string, unknown>;
  const id = typeof held.id === "string" ? held.id : typeof held.id === "number" ? String(held.id) : "";
  if (!id) {
    return null;
  }
  return {
    id,
    kind: typeof held.kind === "string" ? held.kind : "update",
    tone: held.tone === "negative" ? "negative" : "positive",
    title: typeof held.title === "string" ? held.title : "Update",
    body: typeof held.body === "string" ? held.body : "",
    link: typeof held.link === "string" && held.link ? held.link : null,
    read: held.read === true,
    read_at: typeof held.read_at === "string" ? held.read_at : null,
    created_at: typeof held.created_at === "string" ? held.created_at : "",
  };
}

export function notificationListOf(body: Record<string, unknown>): NotificationList {
  const rows = Array.isArray(body.notifications) ? body.notifications : [];
  const notifications = rows.map(notificationOf).filter((item): item is AppNotification => item !== null);
  const unread = typeof body.unread === "number" ? body.unread : notifications.filter((item) => !item.read).length;
  return { unread, notifications };
}

export function notificationResultOf(body: Record<string, unknown>): NotificationReadResult {
  return {
    updated: typeof body.updated === "number" ? body.updated : 0,
    unread: typeof body.unread === "number" ? body.unread : 0,
  };
}
