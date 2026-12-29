// Shared per-visitor and daily request limits.
//
// The counters live in Postgres (`ai_use`), so every Worker isolate and every
// route share them. A small in-memory count keeps a tight limit in one isolate
// when the database is slow or missing. All public routes use the same kinds
// and the same table.

import { visitorId } from "./client-ip.ts";
import type { ProxyEnv } from "./client-ip.ts";
import type { Db } from "./db.ts";

const DAY_MS = 86_400_000;

export type LimitKind =
  | "translate"
  | "editions"
  | "about"
  | "talk"
  | "page"
  | "code:request"
  | "code:verify"
  | "reset:request"
  | "contact"
  | "store"
  | "preview"
  | "cover"
  | "share"
  | "file"
  | "telegram"
  | "donation"
  | "ai_ask";

/// The environment values the limit routes read. Every value is optional.
export interface LimitEnv extends ProxyEnv {
  CONTACT_DAILY_CAP?: string;
  CODE_REQUEST_PER_MINUTE?: string;
  CODE_REQUEST_PER_HOUR?: string;
  CODE_REQUEST_DAILY_CAP?: string;
  CODE_VERIFY_PER_HOUR_IP?: string;
  RESET_REQUEST_PER_MINUTE?: string;
  RESET_REQUEST_PER_HOUR?: string;
  RESET_REQUEST_DAILY_CAP?: string;
  STORE_RATE_PER_MINUTE?: string;
  STORE_RATE_PER_HOUR?: string;
  STORE_DAILY_CAP?: string;
  PREVIEW_RATE_PER_MINUTE?: string;
  PREVIEW_RATE_PER_HOUR?: string;
  PREVIEW_DAILY_CAP?: string;
  COVER_RATE_PER_MINUTE?: string;
  COVER_RATE_PER_HOUR?: string;
  COVER_DAILY_CAP?: string;
  SHARE_RATE_PER_MINUTE?: string;
  SHARE_RATE_PER_HOUR?: string;
  SHARE_DAILY_CAP?: string;
  FILE_RATE_PER_MINUTE?: string;
  FILE_RATE_PER_HOUR?: string;
  FILE_DAILY_CAP?: string;
  FILE_BYTES_PER_DAY?: string;
  FILE_BYTES_DAILY_CAP?: string;
}

const rateMemory = new Map<
  string,
  { minute: number; minuteUsed: number; hour: number; hourUsed: number }
>();
const dailyMemory = new Map<string, { dayStart: number; used: number }>();

export function positive(value: string | undefined, fallback: number): number {
  const found = Number((value ?? "").trim());
  return Number.isFinite(found) && found > 0 ? Math.floor(found) : fallback;
}

/// Count one request of one visitor in memory and in `ai_use`, then say if it
/// is within the two limits. The database is the shared count between isolates;
/// the memory count keeps a tight limit in one isolate even when the database
/// is slow.
export async function allowVisitor(
  request: Request,
  env: ProxyEnv,
  kind: LimitKind,
  perMinute: number,
  perHour: number,
  open: () => Promise<Db>,
): Promise<boolean> {
  const visitor = visitorId(request, env);
  const now = Date.now();
  const minute = Math.floor(now / 60_000);
  const hour = Math.floor(now / 3_600_000);
  const key = `${kind}:${visitor}`;
  const held = rateMemory.get(key);
  const next =
    held && held.minute === minute && held.hour === hour
      ? { minute, hour, minuteUsed: held.minuteUsed + 1, hourUsed: held.hourUsed + 1 }
      : held && held.hour === hour
        ? {
            minute,
            hour,
            minuteUsed: held.minute === minute ? held.minuteUsed + 1 : 1,
            hourUsed: held.hourUsed + 1,
          }
        : { minute, hour, minuteUsed: 1, hourUsed: 1 };
  rateMemory.set(key, next);
  if (rateMemory.size > 10_000) {
    for (const [entry, value] of rateMemory) {
      if (value.hour !== hour) {
        rateMemory.delete(entry);
      }
    }
  }
  if (next.minuteUsed > perMinute || next.hourUsed > perHour) {
    return false;
  }
  try {
    const db = await open();
    const rows = await db.run(null, [
      {
        text: `insert into ai_use (bucket, window_start, used) values ($1, $2, 1)
               on conflict (bucket, window_start) do update set used = ai_use.used + 1
               returning used`,
        values: [`${kind}:minute:${visitor}`, minute],
      },
      {
        text: `insert into ai_use (bucket, window_start, used) values ($1, $2, 1)
               on conflict (bucket, window_start) do update set used = ai_use.used + 1
               returning used`,
        values: [`${kind}:hour:${visitor}`, hour],
      },
    ]);
    const minuteUsed = Number(rows[0]?.[0]?.used ?? 0);
    const hourUsed = Number(rows[1]?.[0]?.used ?? 0);
    if (minuteUsed > perMinute || hourUsed > perHour) {
      return false;
    }
  } catch {
    // The usage table may not be there yet; the memory count still stands.
  }
  return true;
}

/// Count one request of one kind across every visitor in a UTC day. The
/// database keeps the shared count; memory keeps it when there is no database.
export async function allowDaily(
  kind: LimitKind,
  cap: number,
  open: () => Promise<Db>,
): Promise<boolean> {
  const dayStart = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  const bucket = `${kind}:day`;
  try {
    const db = await open();
    const rows = await db.run(null, [
      {
        text: `insert into ai_use (bucket, window_start, used) values ($1, $2, 1)
               on conflict (bucket, window_start) do update set used = ai_use.used + 1
               returning used`,
        values: [bucket, dayStart],
      },
      {
        text: "delete from ai_use where window_start < $1 and bucket like '%:day'",
        values: [dayStart - 2 * DAY_MS],
      },
    ]);
    return Number(rows[0]?.[0]?.used ?? 0) <= cap;
  } catch {
    const held = dailyMemory.get(bucket);
    const used = held && held.dayStart === dayStart ? held.used + 1 : 1;
    dailyMemory.set(bucket, { dayStart, used });
    return used <= cap;
  }
}
