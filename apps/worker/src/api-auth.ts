// Shared pieces of the public API and MCP access layer: key format, hashing,
// key authentication, rate limits, usage rows and audit writes.
//
// A key is `lum_live_<key id>_<secret>`. Only its SHA-256 hash is kept. The
// full key is made once, returned once, and never written to the database or
// to a log.

import { sha256Hex } from "./auth.ts";
import { clientAddress } from "./client-ip.ts";
import type { ProxyEnv } from "./client-ip.ts";
import type { Db, Query } from "./db.ts";
import { readTextCapped } from "./http.ts";

export const API_KEY_PREFIX = "lum_live_";
export const API_SCOPES = ["shelf:read", "shelf:write", "books:publish"] as const;
export type ApiScope = (typeof API_SCOPES)[number];
export const EXPIRY_PRESETS = [1, 7, 30, 90, 365] as const;
export const DEFAULT_EXPIRY_DAYS = 7;
export const KEY_PER_MINUTE = 120;
export const KEY_WRITES_PER_MINUTE = 20;
export const ACCOUNT_PER_MINUTE = 600;
export const PUBLISH_PER_HOUR = 10;
export const KEY_MANAGE_PER_MINUTE = 30;
export const MAX_ACTIVE_KEYS = 20;
export const AUTH_FAIL_PER_MINUTE = 20;
export const IDEMPOTENCY_PER_KEY = 200;
export const IDEMPOTENCY_HOURS = 24;

export interface ApiAccessEnv extends ProxyEnv {
  PAGEFOLD_ALLOWED_ORIGIN?: string;
  MCP_ALLOWED_ORIGINS?: string;
}

export interface KeyAccount {
  id: string;
  email: string | null;
  display_name: string | null;
  role: "reader" | "publisher" | "admin";
  is_admin: boolean;
}

export interface KeyInfo {
  id: string;
  name: string;
  key_prefix: string;
  scopes: ApiScope[];
  created_at?: string;
  created_by?: string;
  expires_at: string;
  last_used_at?: string | null;
  last_used_ip?: string | null;
  rotated_at?: string | null;
  replaced_by?: string | null;
  revoked_at?: string | null;
  revoked_reason?: string | null;
}

export interface KeyAuth {
  ok: boolean;
  code?: string | null;
  key_id?: string;
  account_id?: string;
  key?: KeyInfo;
  account?: KeyAccount;
  retry_after?: number;
  reset?: number;
}

export interface ProblemOptions {
  headers?: Record<string, string>;
}

const BASE64URL =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function base64url(bytes: Uint8Array): string {
  let out = "";
  let index = 0;
  while (index < bytes.length) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1] ?? 0;
    const third = bytes[index + 2] ?? 0;
    out += BASE64URL[first >> 2] ?? "";
    out += BASE64URL[((first & 0x03) << 4) | (second >> 4)] ?? "";
    if (index + 1 < bytes.length) {
      out += BASE64URL[((second & 0x0f) << 2) | (third >> 6)] ?? "";
    }
    if (index + 2 < bytes.length) {
      out += BASE64URL[third & 0x3f] ?? "";
    }
    index += 3;
  }
  return out;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/// Make one key id, secret and full key. The id is 16 lowercase hex letters.
export function makeApiKey(): {
  id: string;
  secret: string;
  key: string;
  prefix: string;
  hash: Promise<string>;
} {
  const id = hex(crypto.getRandomValues(new Uint8Array(8)));
  const secret = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const prefix = `${API_KEY_PREFIX}${id}_`;
  const key = `${prefix}${secret}`;
  return { id, secret, key, prefix, hash: sha256Hex(key) };
}

/// True when a text has the exact shape of a Lumcroft key. It does not prove
/// that the key exists or is active.
export function keyShapeOk(value: string): boolean {
  return /^lum_live_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/.test(value);
}

/// The API key in the Authorization header, or null when the header is not a
/// Lumcroft API key. Session bearer tokens are left for the session routes.
export function apiKeyToken(request: Request): string | null {
  const header = (request.headers.get("authorization") ?? "").trim();
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const token = match?.[1]?.trim() ?? "";
  return token.startsWith(API_KEY_PREFIX) ? token : null;
}

export function isApiKeyRequest(request: Request): boolean {
  return apiKeyToken(request) !== null;
}

/// A new request id for errors and audit rows.
export function newRequestId(): string {
  return `req_${hex(crypto.getRandomValues(new Uint8Array(8)))}`;
}

/// Clean a short text input: no control characters, trimmed and capped.
export function cleanInput(value: unknown, max: number): string {
  if (typeof value !== "string") {
    return "";
  }
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/// Clean an id from a path or body. Returns null when it is empty or has a
/// control character.
export function cleanId(value: unknown, max = 200): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const raw = value.trim();
  if (!raw || raw.length > max) {
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(raw)) {
    return null;
  }
  return raw;
}

/// Keep only known scopes, in a stable order and without duplicates.
export function cleanScopes(value: unknown, fallback: ApiScope[] = ["shelf:read"]): ApiScope[] | null {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (!Array.isArray(value)) {
    return null;
  }
  const found = new Set<ApiScope>();
  for (const item of value) {
    if (typeof item !== "string") {
      return null;
    }
    if (!(API_SCOPES as readonly string[]).includes(item)) {
      return null;
    }
    found.add(item as ApiScope);
  }
  if (found.size === 0) {
    return null;
  }
  return API_SCOPES.filter((scope) => found.has(scope));
}

export function hasScope(auth: KeyAuth, scope: ApiScope): boolean {
  return Array.isArray(auth.key?.scopes) && auth.key.scopes.includes(scope);
}

/// One JSON response with the request id.
export function apiJson(
  status: number,
  body: unknown,
  cors: Record<string, string>,
  requestId: string,
  extra: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      ...extra,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-request-id": requestId,
    },
  });
}

/// One RFC 9457 problem answer with a stable code and the request id.
export function problem(
  status: number,
  code: string,
  title: string,
  detail: string,
  requestId: string,
  cors: Record<string, string>,
  options: ProblemOptions = {},
): Response {
  const headers: Record<string, string> = {
    ...cors,
    ...(options.headers ?? {}),
    "content-type": "application/problem+json; charset=utf-8",
    "cache-control": "no-store",
    "x-request-id": requestId,
  };
  if (status === 401 && !headers["www-authenticate"]) {
    headers["www-authenticate"] = "Bearer";
  }
  return new Response(
    JSON.stringify({
      type: "about:blank",
      title,
      status,
      detail,
      code,
      request_id: requestId,
    }),
    { status, headers },
  );
}

/// Read the key JSON returned by api_key_authenticate.
function parseKeyAuth(value: unknown): KeyAuth {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as KeyAuth;
    } catch {
      return { ok: false, code: "invalid_key" };
    }
  }
  if (value && typeof value === "object") {
    return value as KeyAuth;
  }
  return { ok: false, code: "invalid_key" };
}

/// Look up a key by its hash and check expiry, revocation, account block and
/// erased or credential-less accounts. The same SQL call applies the IP-based
/// invalid-attempt limit, so a flood stops before the hash lookup.
export async function authenticateApiKey(
  request: Request,
  open: () => Promise<Db>,
  env: ApiAccessEnv,
): Promise<KeyAuth> {
  const token = apiKeyToken(request);
  const hash = token !== null && keyShapeOk(token) ? await sha256Hex(token) : null;
  const db = await open();
  const rows = await db.run(null, [
    {
      text: "select api_key_authenticate($1, $2) as auth",
      values: [hash, clientAddress(request, env)],
    },
  ]);
  return parseKeyAuth(rows[0]?.[0]?.auth);
}

/// The status and code for a failed key check.
export function authFailure(auth: KeyAuth): {
  status: number;
  code: string;
  title: string;
  detail: string;
} {
  if (auth.code === "rate_limited") {
    const wait = Math.max(1, Math.ceil(Number(auth.retry_after ?? 60)));
    return {
      status: 429,
      code: "rate_limited",
      title: "Too many requests",
      detail: `Too many invalid API key attempts. Try again in ${wait} seconds.`,
    };
  }
  if (auth.code === "key_expired") {
    return {
      status: 401,
      code: "key_expired",
      title: "API key expired",
      detail: "This API key has expired. Create a new key in Settings.",
    };
  }
  if (auth.code === "key_revoked") {
    return {
      status: 401,
      code: "key_revoked",
      title: "API key revoked",
      detail: "This API key was revoked. Create a new key in Settings.",
    };
  }
  if (auth.code === "account_blocked") {
    return {
      status: 403,
      code: "account_blocked",
      title: "Account API access blocked",
      detail: "API access for this account is blocked.",
    };
  }
  return {
    status: 401,
    code: "invalid_key",
    title: "Invalid API key",
    detail: "The API key is missing, malformed or not known.",
  };
}

export interface RateResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  reset: number;
  retryAfter: number;
  headers: Record<string, string>;
}

interface RateCounter {
  bucket: string;
  windowStart: number;
  limit: number;
  resetMs: number;
  add?: number;
}

function rateHeaders(limit: number, remaining: number, reset: number, retryAfter?: number): Record<string, string> {
  const headers: Record<string, string> = {
    "x-ratelimit-limit": String(limit),
    "x-ratelimit-remaining": String(Math.max(0, remaining)),
    "x-ratelimit-reset": String(reset),
  };
  if (retryAfter !== undefined) {
    headers["retry-after"] = String(Math.max(1, retryAfter));
  }
  return headers;
}

/// Count one request in the per-key, per-write, per-account and publish
/// limits. The counters live in ai_use so every isolate shares them.
export async function allowApiRequest(
  db: Db,
  auth: KeyAuth,
  options: {
    write: boolean;
    publish: boolean;
    writes?: number;
    publishes?: number;
    requests?: number;
  },
): Promise<RateResult> {
  const now = Date.now();
  const minuteStart = Math.floor(now / 60_000) * 60_000;
  const minuteReset = minuteStart + 60_000;
  const hourStart = Math.floor(now / 3_600_000) * 3_600_000;
  const hourReset = hourStart + 3_600_000;
  const keyId = auth.key_id ?? "";
  const accountId = auth.account_id ?? "";
  const requestCount = Math.max(1, Math.floor(options.requests ?? 1));
  const counters: RateCounter[] = [
    {
      bucket: `api:key:${keyId}:minute`,
      windowStart: minuteStart,
      limit: KEY_PER_MINUTE,
      resetMs: minuteReset,
      add: requestCount,
    },
    {
      bucket: `api:account:${accountId}:minute`,
      windowStart: minuteStart,
      limit: ACCOUNT_PER_MINUTE,
      resetMs: minuteReset,
      add: requestCount,
    },
  ];
  const writeCount = Math.max(1, Math.floor(options.writes ?? 1));
  const publishCount = Math.max(1, Math.floor(options.publishes ?? 1));
  if (options.write) {
    counters.push({
      bucket: `api:key:${keyId}:write:minute`,
      windowStart: minuteStart,
      limit: KEY_WRITES_PER_MINUTE,
      resetMs: minuteReset,
      add: writeCount,
    });
  }
  if (options.publish) {
    counters.push({
      bucket: `api:account:${accountId}:publish:hour`,
      windowStart: hourStart,
      limit: PUBLISH_PER_HOUR,
      resetMs: hourReset,
      add: publishCount,
    });
  }

  const queries: Query[] = counters.map((counter) => ({
    text: `insert into ai_use (bucket, window_start, used) values ($1, $2, $3)
           on conflict (bucket, window_start) do update set used = ai_use.used + $3
           returning used`,
    values: [counter.bucket, counter.windowStart, counter.add ?? 1],
  }));
  // Keep the shared counter table tidy without touching rows of the AI helper.
  queries.push({
    text: "delete from ai_use where bucket like 'api:%' and window_start < $1",
    values: [now - 2 * 86_400_000],
  });
  const rows = await db.run(null, queries);

  let failed: { counter: RateCounter; used: number } | null = null;
  let keyMinuteUsed = 0;
  for (let index = 0; index < counters.length; index += 1) {
    const counter = counters[index]!;
    const used = Number(rows[index]?.[0]?.used ?? 0);
    if (counter.bucket.endsWith(":minute") && counter.limit === KEY_PER_MINUTE) {
      keyMinuteUsed = used;
    }
    if (used > counter.limit) {
      if (!failed || counter.resetMs > failed.counter.resetMs) {
        failed = { counter, used };
      }
    }
  }
  if (failed) {
    const retryAfter = Math.max(1, Math.ceil((failed.counter.resetMs - now) / 1000));
    const reset = Math.floor(failed.counter.resetMs / 1000);
    return {
      allowed: false,
      limit: failed.counter.limit,
      remaining: 0,
      reset,
      retryAfter,
      headers: rateHeaders(failed.counter.limit, 0, reset, retryAfter),
    };
  }
  const reset = Math.floor(minuteReset / 1000);
  return {
    allowed: true,
    limit: KEY_PER_MINUTE,
    remaining: Math.max(0, KEY_PER_MINUTE - keyMinuteUsed),
    reset,
    retryAfter: 0,
    headers: rateHeaders(KEY_PER_MINUTE, Math.max(0, KEY_PER_MINUTE - keyMinuteUsed), reset),
  };
}

/// Count one signed-in key-management change for one account in a minute.
export async function allowKeyManagement(db: Db, owner: string): Promise<RateResult> {
  const now = Date.now();
  const minuteStart = Math.floor(now / 60_000) * 60_000;
  const minuteReset = minuteStart + 60_000;
  const reset = Math.floor(minuteReset / 1000);
  const bucket = `api:session:keys:${owner}:minute`;
  const rows = await db.run(null, [
    {
      text: `insert into ai_use (bucket, window_start, used) values ($1, $2, 1)
             on conflict (bucket, window_start) do update set used = ai_use.used + 1
             returning used`,
      values: [bucket, minuteStart],
    },
    {
      text: "delete from ai_use where bucket like 'api:%' and window_start < $1",
      values: [now - 2 * 86_400_000],
    },
  ]);
  const used = Number(rows[0]?.[0]?.used ?? 0);
  if (used > KEY_MANAGE_PER_MINUTE) {
    const retryAfter = Math.max(1, Math.ceil((minuteReset - now) / 1000));
    return {
      allowed: false,
      limit: KEY_MANAGE_PER_MINUTE,
      remaining: 0,
      reset,
      retryAfter,
      headers: rateHeaders(KEY_MANAGE_PER_MINUTE, 0, reset, retryAfter),
    };
  }
  const remaining = Math.max(0, KEY_MANAGE_PER_MINUTE - used);
  return {
    allowed: true,
    limit: KEY_MANAGE_PER_MINUTE,
    remaining,
    reset,
    retryAfter: 0,
    headers: rateHeaders(KEY_MANAGE_PER_MINUTE, remaining, reset),
  };
}

/// Add one daily usage row for a key and route group.
export async function recordUsage(
  db: Db,
  auth: KeyAuth,
  routeGroup: string,
  status: number,
): Promise<void> {
  if (!auth.key_id || !auth.account_id) {
    return;
  }
  const statusClass = `${Math.floor(status / 100)}xx`;
  try {
    await db.run(auth.account_id, [
      {
        text: `insert into api_usage_daily
                 (account_id, key_id, day, route_group, status_class, count)
               values ($1, $2, (now() at time zone 'UTC')::date, $3, $4, 1)
               on conflict (account_id, key_id, day, route_group, status_class)
               do update set count = api_usage_daily.count + 1`,
        values: [auth.account_id, auth.key_id, routeGroup.slice(0, 40), statusClass],
      },
    ]);
  } catch (error) {
    // A usage row must never hide the real answer. The message names no key.
    const message = error instanceof Error ? error.message : "usage write failed";
    console.error("lumcroft api usage:", message);
  }
}

/// Write one append-only audit record.
export async function writeAudit(
  db: Db,
  input: {
    actorId: string;
    accountId: string;
    action: string;
    target: string;
    detail?: Record<string, unknown>;
    requestId?: string;
  },
): Promise<void> {
  await db.run(null, [
    {
      text: "select audit_log_write($1, $2, $3, $4, $5::jsonb, $6) as id",
      values: [
        input.actorId,
        input.accountId,
        input.action,
        input.target,
        JSON.stringify(input.detail ?? {}),
        input.requestId ?? null,
      ],
    },
  ]);
}

/// Parse a JSON object body from a request and refuse a bad or oversized one.
export async function readJsonObject(
  request: Request,
  maxBytes = 64 * 1024,
): Promise<{ ok: true; body: Record<string, unknown>; raw: string } | { ok: false; status: number; code: string; detail: string }> {
  const read = await readTextCapped(request, maxBytes);
  if (!read.ok) {
    return { ok: false, status: read.status, code: read.code, detail: read.detail };
  }
  const raw = read.text;
  if (!raw.trim()) {
    return { ok: true, body: {}, raw };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, code: "invalid_json", detail: "The request body is not valid JSON." };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: 400, code: "invalid_body", detail: "The request body must be a JSON object." };
  }
  return { ok: true, body: parsed as Record<string, unknown>, raw };
}

/// Parse an expiry from presets (1, 7, 30, 90, 365) or a custom date/time.
export function parseExpiry(
  input: { expiry_days?: unknown; expires_at?: unknown },
  now = Date.now(),
): { ok: true; expiresAt: Date } | { ok: false; detail: string } {
  const hasDays = input.expiry_days !== undefined && input.expiry_days !== null;
  const hasDate = input.expires_at !== undefined && input.expires_at !== null;
  if (hasDays && hasDate) {
    return { ok: false, detail: "Give either expiry_days or expires_at, not both." };
  }
  if (hasDays) {
    const days = Number(input.expiry_days);
    if (!Number.isInteger(days) || !(EXPIRY_PRESETS as readonly number[]).includes(days)) {
      return { ok: false, detail: "expiry_days must be 1, 7, 30, 90 or 365." };
    }
    return { ok: true, expiresAt: new Date(now + days * 86_400_000) };
  }
  if (hasDate) {
    if (typeof input.expires_at !== "string") {
      return { ok: false, detail: "expires_at must be an ISO date or date-time." };
    }
    const raw = input.expires_at.trim();
    if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(raw)) {
      return { ok: false, detail: "expires_at must be a date such as 2026-12-31 or an ISO date-time." };
    }
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
    const parsed = new Date(dateOnly ? `${raw}T23:59:59.999Z` : raw.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(raw) ? raw : `${raw}Z`);
    if (!Number.isFinite(parsed.getTime())) {
      return { ok: false, detail: "expires_at is not a real date." };
    }
    if (parsed.getTime() <= now) {
      return { ok: false, detail: "expires_at must be in the future." };
    }
    if (parsed.getTime() > now + 3650 * 86_400_000) {
      return { ok: false, detail: "expires_at is too far in the future." };
    }
    return { ok: true, expiresAt: parsed };
  }
  return { ok: true, expiresAt: new Date(now + DEFAULT_EXPIRY_DAYS * 86_400_000) };
}
