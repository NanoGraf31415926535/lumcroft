// The Telegram mini app door, for the shelf bot @lumcroft_shelf_bot.
//
// Telegram gives the mini app a signed `initData` string. This service checks
// the signature with the shelf bot token (HMAC-SHA256 with the WebAppData key),
// accepts only a fresh `auth_date`, and then finds the Lumcroft account linked
// to that Telegram user. A linked user gets the same opaque session cookie as
// the website: a random token whose SHA-256 hash alone is kept in
// `auth_sessions`.
//
// Only TELEGRAM_SHELF_BOT_TOKEN signs the mini app in. TELEGRAM_BOT_TOKEN
// belongs to the contact bot @artems_ai_assistent_bot and is never used here,
// so a signature made for the contact bot is refused.
//
// Linking uses a one-time eight character code from the website settings page.
// The code is stored hashed, expires after ten minutes and works once. A
// Telegram account is linked to one Lumcroft account at a time, and an account
// holds one Telegram link. Unlinking deletes the link at once.

import { AuthError, sessionOwner, sha256Hex, startSession } from "./auth.ts";
import type { WaitUntil } from "./auth.ts";
import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";
import { allowVisitor, positive } from "./limits.ts";
import type { LimitEnv } from "./limits.ts";
import type { MailEnv } from "./mail.ts";

/// The shelf bot the mini app belongs to. The Worker only builds its t.me link.
export const TELEGRAM_BOT_USERNAME = "lumcroft_shelf_bot";
/// The letters and digits of a link code. Look-alike letters are left out, in
/// the same way as the share codes of the store.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const CODE_PATTERN = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;
/// A link code lives for ten minutes.
export const CODE_TTL_SECONDS = 10 * 60;
/// One account may ask for this many codes in an hour.
const CODES_PER_HOUR = 5;
/// The oldest `auth_date` that is accepted, in seconds. A copied initData
/// string stops working after one hour.
export const INIT_DATA_MAX_AGE_SECONDS = 60 * 60;
/// The most clock difference allowed between Telegram and this Worker.
const CLOCK_SKEW_SECONDS = 5 * 60;
const MAX_INIT_DATA = 8 * 1024;
const MAX_BODY_BYTES = 16 * 1024;
/// Most sign in calls one visitor may make in a minute and in an hour.
const DEFAULT_RATE_PER_MINUTE = 30;
const DEFAULT_RATE_PER_HOUR = 300;

export interface TelegramEnv extends LimitEnv, MailEnv {
  /// The shelf bot token. A Worker secret. Without it the mini app sign in
  /// stays off; the contact bot token is a different secret and is not read here.
  TELEGRAM_SHELF_BOT_TOKEN?: string;
  /// Most Telegram sign in calls one visitor may make in a minute. Default 30.
  TELEGRAM_RATE_PER_MINUTE?: string;
  /// Most Telegram sign in calls one visitor may make in an hour. Default 300.
  TELEGRAM_RATE_PER_HOUR?: string;
}

/// True when the shelf bot token is set on the Worker.
export function shelfBotConfigured(env: { TELEGRAM_SHELF_BOT_TOKEN?: string }): boolean {
  return Boolean((env.TELEGRAM_SHELF_BOT_TOKEN ?? "").trim());
}

/// The Telegram person behind a verified initData string.
export interface TelegramPerson {
  id: string;
  username: string | null;
  name: string | null;
}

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

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(value.length / 2));
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

/// Compare two strings without stopping at the first wrong character.
function sameText(first: string, second: string): boolean {
  if (first.length !== second.length) {
    return false;
  }
  let gap = 0;
  for (let index = 0; index < first.length; index += 1) {
    gap |= first.charCodeAt(index) ^ second.charCodeAt(index);
  }
  return gap === 0;
}

async function hmacSha256(key: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const keyBytes = new Uint8Array(key);
  const messageBytes = new Uint8Array(message);
  const imported = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, messageBytes));
}

/// Check a Telegram WebApp initData string with the shelf bot token.
///
/// Returns the Telegram person when the hash is right and auth_date is fresh,
/// or null when the data is forged, damaged or too old. The check follows
/// https://core.telegram.org/bots/webapps: every received field except `hash`,
/// sorted by key as `key=value`, joined by line feeds, signed with the key
/// HMAC-SHA256("WebAppData", botToken). Bot API 8.0 adds a `signature` field;
/// Telegram includes it in this hash, and this check does the same.
export async function verifyInitData(
  initData: string,
  botToken: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<TelegramPerson | null> {
  const token = botToken.trim();
  if (!token || typeof initData !== "string") {
    return null;
  }
  const raw = initData.trim();
  if (!raw || raw.length > MAX_INIT_DATA) {
    return null;
  }
  const params = new URLSearchParams(raw);
  const fields: [string, string][] = [];
  const seen = new Set<string>();
  for (const [key, value] of params.entries()) {
    // A repeated field would let two strings share one signature.
    if (seen.has(key)) {
      return null;
    }
    seen.add(key);
    fields.push([key, value]);
  }
  const received = params.get("hash") ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(received)) {
    return null;
  }
  const check = fields
    .filter(([key]) => key !== "hash")
    .sort(([first], [second]) => (first < second ? -1 : first > second ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const encoder = new TextEncoder();
  const secret = await hmacSha256(encoder.encode("WebAppData"), encoder.encode(token));
  const expected = hex(await hmacSha256(secret, encoder.encode(check)));
  if (!sameText(expected, received.toLowerCase())) {
    return null;
  }
  const authDateText = params.get("auth_date") ?? "";
  if (!/^\d+$/.test(authDateText)) {
    return null;
  }
  const authDate = Number(authDateText);
  if (!Number.isFinite(authDate)) {
    return null;
  }
  if (authDate > nowSeconds + CLOCK_SKEW_SECONDS) {
    return null;
  }
  if (nowSeconds - authDate > INIT_DATA_MAX_AGE_SECONDS) {
    return null;
  }
  let person: unknown;
  try {
    person = JSON.parse(params.get("user") ?? "");
  } catch {
    return null;
  }
  if (!person || typeof person !== "object") {
    return null;
  }
  const row = person as Record<string, unknown>;
  const id =
    typeof row.id === "number" && Number.isSafeInteger(row.id) && row.id > 0
      ? String(row.id)
      : typeof row.id === "string" && /^\d{1,20}$/.test(row.id)
        ? row.id
        : "";
  if (!id) {
    return null;
  }
  const username = typeof row.username === "string" && row.username.trim() ? row.username.trim().slice(0, 64) : null;
  const first = typeof row.first_name === "string" ? row.first_name.trim() : "";
  const last = typeof row.last_name === "string" ? row.last_name.trim() : "";
  const name = `${first} ${last}`.trim().slice(0, 120) || null;
  return { id, username, name };
}

/// Read one JSON object from the request, with a size cap.
async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const stated = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(stated) && stated > MAX_BODY_BYTES) {
    return null;
  }
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return null;
  }
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/// New link code text and its stored hash.
async function newLinkCode(): Promise<{ code: string; hash: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  let code = "";
  for (const byte of bytes) {
    code += CODE_ALPHABET.charAt(byte % CODE_ALPHABET.length);
  }
  return { code, hash: await sha256Hex(code) };
}

function normalizeCode(value: unknown): string {
  return (typeof value === "string" ? value : "")
    .toUpperCase()
    .replace(/[\s-]+/g, "")
    .slice(0, 32);
}

function emailOf(rows: Record<string, unknown>[][], index: number): string {
  const held = rows[index]?.[0]?.email;
  return typeof held === "string" ? held : "";
}

/// Handle one `/v1/telegram/...` request, or answer null for another address.
export async function handleTelegram(
  request: Request,
  path: string,
  env: TelegramEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
  _waitUntil?: WaitUntil,
): Promise<Response | null> {
  if (path !== "/v1/telegram/session" && path !== "/v1/telegram/link" && path !== "/v1/telegram/link-code") {
    return path.startsWith("/v1/telegram/") ? json(404, { error: "There is no such Telegram address." }, cors) : null;
  }
  if (path === "/v1/telegram/session") {
    // Without the shelf bot token no signature can be checked, so no session
    // can start. The website link routes below need only the account session.
    if (!shelfBotConfigured(env)) {
      return json(503, { error: "The Telegram mini app is not set up yet. Try again later." }, cors);
    }
    return await telegramSession(request, env, cors, open);
  }
  const db = await open();
  if (path === "/v1/telegram/link-code") {
    return await telegramLinkCode(request, db, cors);
  }
  return await telegramLink(request, db, cors, open);
}

/// Sign in with the signed Telegram initData. When the body also holds a link
/// code, the Telegram account is linked to the account that owns the code.
async function telegramSession(
  request: Request,
  env: TelegramEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "A Telegram sign in is sent with POST." }, cors);
  }
  const allowed = await allowVisitor(
    request,
    env,
    "telegram",
    positive(env.TELEGRAM_RATE_PER_MINUTE, DEFAULT_RATE_PER_MINUTE),
    positive(env.TELEGRAM_RATE_PER_HOUR, DEFAULT_RATE_PER_HOUR),
    open,
  );
  if (!allowed) {
    return json(429, { error: "Too many tries. Wait a few minutes and try again." }, cors);
  }
  const body = await readBody(request);
  if (!body) {
    return json(400, { error: "The Telegram sign in could not be read. Open the mini app again." }, cors);
  }
  // The shelf bot token only. The contact bot token never signs in the mini app.
  const token = (env.TELEGRAM_SHELF_BOT_TOKEN ?? "").trim();
  const person = await verifyInitData(typeof body.init_data === "string" ? body.init_data : "", token);
  if (!person) {
    return json(
      401,
      { error: "Telegram could not confirm who you are. Close the mini app and open it again.", verified: false },
      cors,
    );
  }
  const code = normalizeCode(body.code);
  const db = await open();
  if (code) {
    await linkWithCode(db, person, code);
  }
  const found = await db.run(null, [
    {
      // No join to pagefold_users: that table is behind row level security,
      // and this lookup runs before a session exists.
      text: `select l.user_id, coalesce(nullif(c.email, ''), '') as email
             from pagefold_telegram_links l
             left join auth_credentials c on c.user_id = l.user_id
             where l.telegram_user_id = $1`,
      values: [person.id],
    },
  ]);
  const row = found[0]?.[0];
  if (!row || typeof row.user_id !== "string") {
    return json(
      401,
      {
        error:
          "This Telegram account is not linked to a Lumcroft account yet. Open Lumcroft settings on the website and get a link code.",
        verified: true,
        linked: false,
      },
      cors,
    );
  }
  await db.run(null, [
    {
      text: `update pagefold_telegram_links
             set last_used_at = now(),
                 telegram_username = coalesce($2, telegram_username),
                 telegram_name = coalesce($3, telegram_name)
             where telegram_user_id = $1`,
      values: [person.id, person.username, person.name],
    },
  ]);
  return await startSession(
    db,
    String(row.user_id),
    cors,
    emailOf(found, 0),
    env,
    code ? "You linked Telegram and signed in with it." : "You signed in with Telegram.",
  );
}

/// Link the Telegram person to the account that owns the code.
async function linkWithCode(db: Db, person: TelegramPerson, code: string): Promise<void> {
  if (!CODE_PATTERN.test(code)) {
    throw new AuthError("That link code is not valid. Check the code and try again.", 400);
  }
  const hash = await sha256Hex(code);
  const used = await db.run(null, [
    {
      text: `select user_id from pagefold_telegram_link_codes
             where code_hash = $1 and used_at is null and expires_at > now()`,
      values: [hash],
    },
  ]);
  const ownerId = used[0]?.[0]?.user_id;
  if (typeof ownerId !== "string" || !ownerId) {
    throw new AuthError("That link code is not valid or has expired. Get a new code on Lumcroft settings.", 400);
  }
  // One Telegram account belongs to one Lumcroft account. Linking it to a
  // second account needs an unlink first, so a copied code cannot take over a
  // Telegram account.
  const current = await db.run(null, [
    { text: "select user_id from pagefold_telegram_links where telegram_user_id = $1", values: [person.id] },
  ]);
  const currentOwner = current[0]?.[0]?.user_id;
  if (typeof currentOwner === "string" && currentOwner !== ownerId) {
    throw new AuthError(
      "This Telegram account is linked to another Lumcroft account. Unlink it first.",
      409,
    );
  }
  try {
    const rows = await db.run(null, [
      {
        text: `update pagefold_telegram_link_codes
               set used_at = now()
               where code_hash = $1 and used_at is null and expires_at > now()
               returning user_id`,
        values: [hash],
      },
      {
        // A new Telegram account replaces the old link of the same Lumcroft
        // account; the unique user_id rule keeps one link per account.
        text: `insert into pagefold_telegram_links
                 (telegram_user_id, user_id, telegram_username, telegram_name, linked_at, last_used_at)
               values ($1, $2, $3, $4, now(), now())
               on conflict (user_id) do update set
                 telegram_user_id = excluded.telegram_user_id,
                 telegram_username = excluded.telegram_username,
                 telegram_name = excluded.telegram_name,
                 linked_at = now(),
                 last_used_at = now()`,
        values: [person.id, ownerId, person.username, person.name],
      },
    ]);
    const claimed = rows[0]?.[0]?.user_id;
    if (typeof claimed !== "string" || claimed !== ownerId) {
      throw new AuthError("That link code is not valid or has expired. Get a new code on Lumcroft settings.", 400);
    }
  } catch (error) {
    if (error instanceof AuthError) {
      throw error;
    }
    const failure = asDbError(error);
    if (failure.code === "23505") {
      throw new AuthError(
        "This Telegram account is linked to another Lumcroft account. Unlink it first.",
        409,
      );
    }
    throw error;
  }
}

/// GET /v1/telegram/link: the link of the signed in account.
/// DELETE /v1/telegram/link: remove the link at once.
async function telegramLink(
  request: Request,
  db: Db,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  const owner = await sessionOwner(request, open);
  if (!owner) {
    throw new AuthError("Sign in to use your account.", 401);
  }
  if (request.method === "GET") {
    const rows = await db.run(owner, [
      {
        text: `select telegram_username, telegram_name, linked_at
               from pagefold_telegram_links where user_id = auth.user_id()`,
      },
    ]);
    const row = rows[0]?.[0];
    return json(
      200,
      {
        linked: Boolean(row),
        username: typeof row?.telegram_username === "string" ? row.telegram_username : null,
        name: typeof row?.telegram_name === "string" ? row.telegram_name : null,
        linked_at: row?.linked_at ? String(row.linked_at) : null,
        bot: TELEGRAM_BOT_USERNAME,
      },
      cors,
    );
  }
  if (request.method === "DELETE") {
    const rows = await db.run(owner, [
      { text: "delete from pagefold_telegram_links where user_id = auth.user_id() returning telegram_user_id" },
    ]);
    return json(200, { unlinked: (rows[0]?.length ?? 0) > 0, linked: false }, cors);
  }
  return json(405, { error: "The Telegram link is read with GET and removed with DELETE." }, cors);
}

/// POST /v1/telegram/link-code: make a one-time code for the signed in account.
async function telegramLinkCode(
  request: Request,
  db: Db,
  cors: Record<string, string>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "A link code is made with POST." }, cors);
  }
  const owner = await sessionOwner(request, async () => db);
  if (!owner) {
    throw new AuthError("Sign in to use your account.", 401);
  }
  const recent = await db.run(owner, [
    {
      text: `select count(*)::int as used from pagefold_telegram_link_codes
             where user_id = auth.user_id() and created_at > now() - interval '1 hour'`,
    },
  ]);
  if (Number(recent[0]?.[0]?.used ?? 0) >= CODES_PER_HOUR) {
    return json(429, { error: "Too many link codes. Wait an hour and try again." }, cors);
  }
  const { code, hash } = await newLinkCode();
  const expires = new Date(Date.now() + CODE_TTL_SECONDS * 1000).toISOString();
  await db.run(owner, [
    {
      text: "delete from pagefold_telegram_link_codes where expires_at < now() or (used_at is not null and created_at < now() - interval '1 day')",
    },
    {
      text: "insert into pagefold_telegram_link_codes (code_hash, user_id, expires_at) values ($1, auth.user_id(), $2)",
      values: [hash, expires],
    },
  ]);
  return json(
    200,
    {
      code,
      expires_in_seconds: CODE_TTL_SECONDS,
      start_url: `https://t.me/${TELEGRAM_BOT_USERNAME}?startapp=${code}`,
      bot_url: `https://t.me/${TELEGRAM_BOT_USERNAME}`,
    },
    cors,
  );
}
