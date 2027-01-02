// Own sign in for Lumcroft: email and password, a session cookie, and limits.
//
// The password is hashed with PBKDF2-SHA256, 210000 iterations and a random
// 16 byte salt per user. The session token is 32 random bytes in an HttpOnly,
// Secure, SameSite=Lax cookie; only its SHA-256 hash is kept. The emailed
// login code is built too, and stays hidden while mail is not set up.

import { visitorId } from "./client-ip.ts";
import { readTextCapped } from "./http.ts";
import type { Db, Query } from "./db.ts";
import { allowDaily, allowVisitor, positive } from "./limits.ts";
import type { LimitEnv } from "./limits.ts";
import { asDbError } from "./db.ts";
import {
  CODE_NOT_SET_UP,
  mailReady,
  newSignInEmail,
  passwordChangedEmail,
  passwordResetEmail,
  sendMail,
  signInCodeEmail,
  welcomeEmail,
} from "./mail.ts";
import type { MailEnv } from "./mail.ts";

/// The values the sign in reads.
export interface AuthEnv extends MailEnv, LimitEnv {
  /// Origins that may call this service with a cookie, separated by commas.
  PAGEFOLD_ALLOWED_ORIGIN?: string;
}

/// Run work after the response is sent (a mail provider call, for example).
export type WaitUntil = (promise: Promise<unknown>) => void;

function afterAnswer(work: Promise<unknown>, waitUntil?: WaitUntil): void {
  const safe = work.catch(() => null);
  if (waitUntil) {
    waitUntil(safe);
  } else {
    void safe;
  }
}

/// A refusal with a status and one plain sentence.
export class AuthError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/// The name of the session cookie.
export const SESSION_COOKIE = "pagefold_session";
/// How long one sign in lasts, in seconds.
export const SESSION_SECONDS = 30 * 24 * 60 * 60;
/// PBKDF2 rounds. The brief asks for 210000.
export const ITERATIONS = 210_000;
/// The least length of a password.
export const MIN_PASSWORD = 10;
/// The sentence of every refusal that would tell two people apart.
export const TOO_MANY = "Too many tries. Wait a few minutes and try again.";
export const BAD_SIGN_IN = "That email and password do not match. Try again.";
export const NEED_SIGN_IN = "Sign in to use your shelf.";
export const BAD_DEVICE_CODE = "That code is wrong or has expired. Ask the terminal for a new one.";
const GENERIC_CREATE =
  "If that email is new, the account is ready. Sign in with your password.";
/// How long a terminal sign in code waits for approval, in seconds.
export const DEVICE_CODE_SECONDS = 10 * 60;
/// How often the terminal should ask whether the code was approved, in seconds.
export const DEVICE_POLL_SECONDS = 5;
/// Characters of a user code: no 0, 1, I, L or O, so a code is easy to read.
const USER_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

// Hashing and tokens.

function hex(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }
  return btoa(text);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/// The SHA-256 hash of a text, as hex.
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return hex(digest);
}

/// The most rounds one PBKDF2 call may ask for in the Workers runtime.
export const MAX_ROUNDS = 100_000;

/// Round keys of a password, with one salt and a number of rounds.
///
/// The Workers runtime refuses a single PBKDF2 call above 100000 rounds, so a
/// count such as 210000 runs in stages of at most 100000: each stage feeds the
/// last output back in as the password, with the salt and the stage number.
/// The work is the same PBKDF2-SHA256, the same 210000 rounds in total.
async function rounds(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<Uint8Array> {
  let material: Uint8Array<ArrayBuffer> = new TextEncoder().encode(password);
  let remaining = Math.max(1, iterations);
  let stage = 0;
  let out: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  while (remaining > 0) {
    const count = Math.min(remaining, MAX_ROUNDS);
    const stageSalt = new Uint8Array(new ArrayBuffer(salt.length + 1));
    stageSalt.set(salt, 0);
    stageSalt[salt.length] = stage;
    const key = await crypto.subtle.importKey("raw", material, "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: stageSalt, iterations: count },
      key,
      256,
    );
    out = new Uint8Array(bits);
    material = out;
    remaining -= count;
    stage += 1;
  }
  return out;
}

/// The stored secret of a new password: a fresh 16 byte salt and its hash.
export async function hashPassword(
  password: string,
): Promise<{ hash: string; salt: string; iterations: number }> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await rounds(password, salt, ITERATIONS);
  return { hash: toBase64(key), salt: toBase64(salt), iterations: ITERATIONS };
}

/// Compare two byte strings without stopping at the first difference.
export function sameBytes(first: Uint8Array, second: Uint8Array): boolean {
  if (first.length !== second.length) {
    return false;
  }
  let gap = 0;
  for (let index = 0; index < first.length; index += 1) {
    gap |= (first[index] ?? 0) ^ (second[index] ?? 0);
  }
  return gap === 0;
}

/// Check a password against a stored hash, in constant time.
export async function verifyPassword(
  password: string,
  saltBase64: string,
  hashBase64: string,
  iterations = ITERATIONS,
): Promise<boolean> {
  try {
    const key = await rounds(password, fromBase64(saltBase64), iterations);
    return sameBytes(key, fromBase64(hashBase64));
  } catch {
    return false;
  }
}

/// A new session token and its hash. The token goes in the cookie only.
export async function newSessionToken(): Promise<{ token: string; hash: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return { token, hash: await sha256Hex(token) };
}

/// The hash of a session token, as the table keeps it.
export function hashToken(token: string): Promise<string> {
  return sha256Hex(token);
}

// Cookies.

/// Read the session token from the cookie header, or an empty string.
export function cookieToken(request: Request): string {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at < 0) {
      continue;
    }
    if (part.slice(0, at).trim() === SESSION_COOKIE) {
      return part.slice(at + 1).trim();
    }
  }
  return "";
}

/// Read the session token from an Authorization Bearer header, or an empty string.
export function bearerToken(request: Request): string {
  const header = (request.headers.get("authorization") ?? "").trim();
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1]?.trim() ?? "";
}

/// The session token of a request: the cookie of the web, or the header of the desktop window.
export function sessionToken(request: Request): string {
  return cookieToken(request) || bearerToken(request);
}

/// The cookie that starts a session.
export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${String(SESSION_SECONDS)}`;
}

/// The cookie that clears a session.
export function clearedCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

// Limits. One bucket is one email or one address in one hour.

/// Count one try, and say whether it is still inside the limit.
async function countTry(db: Db, bucket: string, hourStart: number, limit: number): Promise<boolean> {
  try {
    const rows = await db.run(null, [
      {
        text: `insert into auth_tries (bucket, window_start, used) values ($1, $2, 1)
               on conflict (bucket, window_start) do update set used = auth_tries.used + 1
               returning used`,
        values: [bucket, hourStart],
      },
      { text: "delete from auth_tries where window_start < $1", values: [hourStart - 2 * 3_600_000] },
    ]);
    const used = Number(rows[0]?.[0]?.used ?? 0);
    return used <= limit;
  } catch {
    // Without the tables a sign in must still work: the limit is the one thing
    // that waits for the migration.
    return true;
  }
}

// Reading a body and an email.

function normalizeEmail(value: unknown): string {
  return (typeof value === "string" ? value : "").trim().toLowerCase().slice(0, 200);
}

function emailLooksRight(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const body = await readTextCapped(request, 64 * 1024, "That request is too large.");
  if (!body.ok) {
    throw new AuthError("That request is too large.", 413);
  }
  const raw = body.text;
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new AuthError("That request is not one the sign in knows.");
    }
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof AuthError) {
      throw error;
    }
    throw new AuthError("That request is not one the sign in knows.");
  }
}

function json(
  status: number,
  body: unknown,
  cors: Record<string, string>,
  cookies: string[] = [],
): Response {
  const headers = new Headers({
    ...cors,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  for (const cookie of cookies) {
    headers.append("set-cookie", cookie);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

// The routes.

/// Handle one `/v1/auth/...` request, or answer null for another address.
export async function handleAuth(
  request: Request,
  path: string,
  env: AuthEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
  waitUntil?: WaitUntil,
): Promise<Response | null> {
  if (!path.startsWith("/v1/auth/")) {
    return null;
  }
  try {
    if (path === "/v1/auth/register") {
      return await register(request, env, cors, open);
    }
    if (path === "/v1/auth/login") {
      return await login(request, env, cors, open);
    }
    if (path === "/v1/auth/logout") {
      return await logout(request, cors, open);
    }
    if (path === "/v1/auth/me") {
      return await me(request, cors, open);
    }
    if (path === "/v1/auth/password") {
      return await changePassword(request, env, cors, open);
    }
    if (path === "/v1/auth/password/reset/request") {
      return await requestPasswordReset(request, env, cors, open, waitUntil);
    }
    if (path === "/v1/auth/password/reset/confirm") {
      return await confirmPasswordReset(request, env, cors, open);
    }
    if (path === "/v1/auth/code/request") {
      return await requestCode(request, env, cors, open, waitUntil);
    }
    if (path === "/v1/auth/code/verify") {
      return await verifyCode(request, env, cors, open);
    }
    if (path === "/v1/auth/email/verify/request") {
      return await requestVerifyEmail(request, env, cors, open, waitUntil);
    }
    if (path === "/v1/auth/email/verify/confirm") {
      return await confirmVerifyEmail(request, cors, open);
    }
    if (path === "/v1/auth/device/start") {
      return await startDevice(request, env, cors, open);
    }
    if (path === "/v1/auth/device/approve") {
      return await approveDevice(request, env, cors, open);
    }
    if (path === "/v1/auth/device/token") {
      return await deviceToken(request, env, cors, open);
    }
    return json(404, { error: "There is no such sign in address." }, cors);
  } catch (error) {
    if (error instanceof AuthError) {
      return json(error.status, { error: error.message }, cors);
    }
    const failure = asDbError(error);
    if (failure.code === "42P01") {
      return json(503, { error: "The sign in tables are not made yet. Try again in a moment." }, cors);
    }
    console.error("pagefold auth:", failure.code, failure.message);
    return json(500, { error: "The sign in could not answer. Try again in a moment." }, cors);
  }
}

/// Who owns this request, or null. Reads the cookie and the session row.
export async function sessionOwner(request: Request, open: () => Promise<Db>): Promise<string | null> {
  const token = sessionToken(request);
  if (!token) {
    return null;
  }
  try {
    const db = await open();
    const hash = await hashToken(token);
    const rows = await db.run(null, [
      {
        text: "select user_id, expires_at from auth_sessions where token_hash = $1",
        values: [hash],
      },
    ]);
    const row = rows[0]?.[0];
    if (!row) {
      return null;
    }
    const expires = row.expires_at instanceof Date ? row.expires_at.getTime() : Date.parse(String(row.expires_at));
    if (!Number.isFinite(expires) || expires <= Date.now()) {
      await db.run(null, [{ text: "delete from auth_sessions where token_hash = $1", values: [hash] }]);
      return null;
    }
    return String(row.user_id);
  } catch {
    return null;
  }
}

/// The public site origin used in email links. The allowlisted site origin is
/// first; a local Worker or test falls back to the request address.
function siteOrigin(env: AuthEnv, request: Request): string {
  const allowed = (env.PAGEFOLD_ALLOWED_ORIGIN ?? "")
    .split(",")
    .map((item) => item.trim())
    .find((item) => item.length > 0);
  if (allowed) {
    return allowed.replace(/\/+$/, "");
  }
  try {
    return new URL(request.url).origin;
  } catch {
    return "";
  }
}

/// Make a session row and answer its token and account facts.
///
async function createSession(
  db: Db,
  userId: string,
  email: string,
  env: MailEnv,
  how: string,
  rotate: boolean,
): Promise<{ token: string; user: { id: string; email: string; is_admin: boolean; role: string } }> {
  const { token, hash } = await newSessionToken();
  const expires = new Date(Date.now() + SESSION_SECONDS * 1000);
  const account = await db.run(userId, [
    {
      text: `select u.is_admin, u.role, coalesce(nullif(c.email, ''), $1) as email
             from pagefold_users u
             left join auth_credentials c on c.user_id = u.id
             where u.id = auth.user_id()`,
      values: [email],
    },
  ]);
  const admin = account[0]?.[0]?.is_admin === true;
  const role = admin ? "admin" : String(account[0]?.[0]?.role ?? "reader");
  const shownEmail = String(account[0]?.[0]?.email ?? email);
  // A password sign in rotates the token: every older session of this account
  // ends here, so a copied old cookie stops working. A terminal sign in adds a
  // session next to the browser session that approved it, so approving never
  // signs the website out. The session row keeps the role it was made with,
  // and the account row keeps the last sign in time.
  const queries: Query[] = [];
  if (rotate) {
    queries.push({ text: "delete from auth_sessions where user_id = $1", values: [userId] });
  }
  queries.push(
    {
      text: "insert into auth_sessions (token_hash, user_id, expires_at, is_admin, role) values ($1, $2, $3, $4, $5)",
      values: [hash, userId, expires.toISOString(), admin, role],
    },
    { text: "update pagefold_users set last_sign_in_at = now() where id = auth.user_id()" },
    { text: "delete from auth_sessions where expires_at < now()" },
  );
  await db.run(userId, queries);
  if (mailReady(env)) {
    const notice = newSignInEmail(how);
    await sendMail(shownEmail, notice.subject, notice.text, notice.html, env).catch(() => null);
  }
  return { token, user: { id: userId, email: shownEmail, is_admin: admin, role } };
}

/// Make a session row and answer with the cookie.
export async function startSession(
  db: Db,
  userId: string,
  cors: Record<string, string>,
  email: string,
  env: MailEnv = {},
  how = "You signed in with your email and password.",
): Promise<Response> {
  const made = await createSession(db, userId, email, env, how, true);
  return json(
    200,
    { ok: true, user: made.user, message: "You are signed in." },
    cors,
    [sessionCookie(made.token)],
  );
}

/// One readable user code, such as K7RM-X4PQ.
function newUserCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let code = "";
  for (const byte of bytes) {
    code += USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length];
  }
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/// A user code with spaces, dashes and lowercase removed.
function normalizeUserCode(value: unknown): string {
  return (typeof value === "string" ? value : "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 16);
}

/// The hash that keeps a device or user code in the table.
function deviceHash(kind: "device" | "user", value: string): Promise<string> {
  return sha256Hex(`lumcroft-${kind}:${value}`);
}

async function register(
  request: Request,
  env: AuthEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "An account is made with POST." }, cors);
  }
  const body = await readBody(request);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  if (!emailLooksRight(email)) {
    return json(400, { error: "Enter a valid email address." }, cors);
  }
  if (password.length < MIN_PASSWORD) {
    return json(400, { error: "That password is too short. Use at least 10 characters." }, cors);
  }
  if (password.length > 512) {
    return json(400, { error: "That password is too long." }, cors);
  }
  // Lumcroft is for people aged 13 and over. The sign-up form asks the person
  // to confirm their age, and the service refuses a request without it.
  if (body.age_13 !== true) {
    return json(
      400,
      { error: "Lumcroft is for people aged 13 and over. Confirm your age to create an account." },
      cors,
    );
  }
  // A new account may be a reader or a publisher. Admin is never accepted
  // from a request: it comes only from an explicit is_admin flag in Postgres.
  const askedRole = typeof body.role === "string" ? body.role.trim().toLowerCase() : "reader";
  if (askedRole !== "reader" && askedRole !== "publisher") {
    return json(400, { error: "Choose reader or publisher for a new account." }, cors);
  }
  const db = await open();
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  if (!(await countTry(db, `register:${visitorId(request, env)}`, hourStart, 5))) {
    return json(429, { error: TOO_MANY }, cors);
  }
  // The hash work runs before the lookup, so an existing email costs the same
  // time as a new one and the answer never says which emails exist.
  const secret = await hashPassword(password);
  const known = await db.run(null, [
    { text: "select 1 as found from auth_credentials where email = $1", values: [email] },
  ]);
  if (known[0] && known[0].length > 0) {
    // The same answer as a new account: the site never says which emails exist.
    return json(200, { ok: true, message: GENERIC_CREATE }, cors);
  }
  const reserved = await db.run(null, [
    { text: "select pagefold_email_is_reserved($1) as reserved", values: [email] },
  ]);
  if (reserved[0]?.[0]?.reserved === true) {
    // Both admin addresses are reserved: registration can never take them.
    return json(200, { ok: true, message: GENERIC_CREATE }, cors);
  }
  const userId = `u_${hex(crypto.getRandomValues(new Uint8Array(12)))}`;
  const displayName = email.split("@")[0]?.slice(0, 80) ?? "";
  const queries: Query[] = [
    {
      text: "insert into pagefold_users (id, email, role, display_name) values (auth.user_id(), $1, $2, $3)",
      values: [email, askedRole, askedRole === "publisher" ? displayName : null],
    },
    {
      text: `insert into auth_credentials (user_id, email, password_hash, salt, iterations)
             values ($1, $2, $3, $4, $5)
             on conflict (email) do nothing
             returning user_id`,
      values: [userId, email, secret.hash, secret.salt, secret.iterations],
    },
    // The welcome notification of the new account. It is in the same
    // transaction, so a refused sign up leaves no notification behind.
    { text: "select pagefold_notifications_welcome()" },
  ];
  const rows = await db.run(userId, queries);
  if (!rows[1] || rows[1].length === 0) {
    // Another request made the same email between the check and the insert.
    await db.run(userId, [{ text: "delete from pagefold_users where id = auth.user_id()" }]);
    return json(200, { ok: true, message: GENERIC_CREATE }, cors);
  }
  // The welcome email goes only to a brand new account. The answer stays the
  // same whether or not the email was new, so it never says which accounts exist.
  if (mailReady(env)) {
    const welcome = welcomeEmail(email, siteOrigin(env, request));
    await sendMail(email, welcome.subject, welcome.text, welcome.html, env).catch(() => null);
  }
  return json(200, { ok: true, message: GENERIC_CREATE }, cors);
}

/// A dummy check, so an unknown email costs the same time as a known one.
let dummy: { hash: string; salt: string } | null = null;
async function barely(pass: string): Promise<void> {
  if (!dummy) {
    const made = await hashPassword("pagefold-dummy-password");
    dummy = { hash: made.hash, salt: made.salt };
  }
  await verifyPassword(pass, dummy.salt, dummy.hash, ITERATIONS);
}

async function login(
  request: Request,
  env: AuthEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "A sign in is made with POST." }, cors);
  }
  const body = await readBody(request);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) {
    return json(400, { error: "Enter your email and password." }, cors);
  }
  const db = await open();
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const byEmail = await countTry(db, `login:email:${email}`, hourStart, 10);
  const byIp = await countTry(db, `login:${visitorId(request, env)}`, hourStart, 30);
  if (!byEmail || !byIp) {
    return json(429, { error: TOO_MANY }, cors);
  }
  const rows = await db.run(null, [
    {
      text: `select user_id, password_hash, salt, iterations from auth_credentials where email = $1`,
      values: [email],
    },
  ]);
  const row = rows[0]?.[0];
  if (!row) {
    await barely(password);
    return json(401, { error: BAD_SIGN_IN }, cors);
  }
  const good = await verifyPassword(
    password,
    String(row.salt),
    String(row.password_hash),
    Number(row.iterations ?? ITERATIONS),
  );
  if (!good) {
    return json(401, { error: BAD_SIGN_IN }, cors);
  }
  return startSession(
    db,
    String(row.user_id),
    cors,
    email,
    env,
    "You signed in with your email and password.",
  );
}

async function logout(
  request: Request,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "A sign out is made with POST." }, cors);
  }
  const token = sessionToken(request);
  if (token) {
    try {
      const db = await open();
      await db.run(null, [
        { text: "delete from auth_sessions where token_hash = $1", values: [await hashToken(token)] },
      ]);
    } catch {
      // The cookie is cleared anyway, so the browser forgets the session.
    }
  }
  return json(200, { ok: true, message: "You are signed out." }, cors, [clearedCookie()]);
}

async function me(
  request: Request,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "GET") {
    return json(405, { error: "Your account is read with GET." }, cors);
  }
  const owner = await sessionOwner(request, open);
  if (!owner) {
    return json(401, { error: NEED_SIGN_IN }, cors);
  }
  const db = await open();
  const rows = await db.run(owner, [
    { text: "select pagefold_user_ensure() as user" },
    { text: "select email from auth_credentials where user_id = auth.user_id()" },
    {
      text: "select (select is_admin from pagefold_users where id = auth.user_id()) as is_admin, role, display_name, (email_verified_at is not null) as email_verified from pagefold_users where id = auth.user_id()",
    },
  ]);
  const email = String(rows[1]?.[0]?.email ?? "");
  const admin = rows[2]?.[0]?.is_admin === true;
  const role = admin ? "admin" : String(rows[2]?.[0]?.role ?? "reader");
  const displayName = typeof rows[2]?.[0]?.display_name === "string" ? rows[2]?.[0]?.display_name : null;
  const verified = rows[2]?.[0]?.email_verified === true;
  return json(
    200,
    { signed_in: true, user: { id: owner, email, is_admin: admin, role, display_name: displayName, email_verified: verified } },
    cors,
  );
}

// Email verification for accounts that comment in fanbases. A signed in
// account asks for a six digit code at its own address, and confirming the
// code marks the address verified. A one-time email sign in code also proves
// the address, so verifyCode marks it verified too.

async function requestVerifyEmail(
  request: Request,
  env: AuthEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
  waitUntil?: WaitUntil,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "An email check code is asked for with POST." }, cors);
  }
  const owner = await sessionOwner(request, open);
  if (!owner) {
    return json(401, { error: NEED_SIGN_IN }, cors);
  }
  if (!mailReady(env)) {
    return json(503, { error: CODE_NOT_SET_UP, mail: "off" }, cors);
  }
  const db = await open();
  if (
    !(await allowVisitor(
      request,
      env,
      "code:request",
      positive(env.CODE_REQUEST_PER_MINUTE, 5),
      positive(env.CODE_REQUEST_PER_HOUR, 20),
      open,
    ))
  ) {
    return json(429, { error: TOO_MANY }, cors);
  }
  const account = await db.run(null, [
    { text: "select email from auth_credentials where user_id = $1", values: [owner] },
  ]);
  const email = normalizeEmail(account[0]?.[0]?.email);
  if (!emailLooksRight(email)) {
    return json(400, { error: "Your account has no email address to check." }, cors);
  }
  const already = await db.run(null, [
    { text: "select email_verified_at is not null as verified from pagefold_users where id = $1", values: [owner] },
  ]);
  if (already[0]?.[0]?.verified === true) {
    return json(200, { ok: true, verified: true, message: "Your email address is already verified." }, cors);
  }
  const digits = crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000;
  const code = String(digits).padStart(6, "0");
  const expires = new Date(Date.now() + 10 * 60 * 1000);
  await db.run(null, [
    { text: "update auth_codes set used_at = now() where email = $1 and used_at is null", values: [email] },
    {
      text: "insert into auth_codes (email, code_hash, expires_at) values ($1, $2, $3)",
      values: [email, await sha256Hex(`${email}:${code}`), expires.toISOString()],
    },
    { text: "delete from auth_codes where expires_at < now() - interval '1 day'" },
  ]);
  const text = `Your Lumcroft email check code is ${code}. It works for ten minutes. If you did not ask for it, ignore this email.`;
  const html = `<p>Your Lumcroft email check code is <strong>${code}</strong>.</p><p>It works for ten minutes. If you did not ask for it, ignore this email.</p>`;
  const answer = json(200, { ok: true, message: "We sent a six digit code to your email." }, cors);
  afterAnswer(Promise.resolve().then(() => sendMail(email, "Check your Lumcroft email address", text, html, env)), waitUntil);
  return answer;
}

async function confirmVerifyEmail(
  request: Request,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "An email check code is confirmed with POST." }, cors);
  }
  const owner = await sessionOwner(request, open);
  if (!owner) {
    return json(401, { error: NEED_SIGN_IN }, cors);
  }
  const body = await readBody(request);
  const code = String(body.code ?? "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(code)) {
    return json(400, { error: "Enter the six digit code from your email." }, cors);
  }
  const db = await open();
  const account = await db.run(null, [
    { text: "select email from auth_credentials where user_id = $1", values: [owner] },
  ]);
  const email = normalizeEmail(account[0]?.[0]?.email);
  if (!emailLooksRight(email)) {
    return json(400, { error: "Your account has no email address to check." }, cors);
  }
  const rows = await db.run(null, [
    {
      text: `select code_hash from auth_codes
             where email = $1 and used_at is null and expires_at > now()
             order by created_at desc limit 1`,
      values: [email],
    },
  ]);
  const row = rows[0]?.[0];
  const wanted = await sha256Hex(`${email}:${code}`);
  if (!row || String(row.code_hash) !== wanted) {
    if (row) {
      await db.run(null, [
        {
          text: `update auth_codes
                 set failed_attempts = failed_attempts + 1,
                     used_at = case when failed_attempts + 1 >= 5 then now() else used_at end
                 where code_hash = $1 and used_at is null`,
          values: [String(row.code_hash)],
        },
      ]);
    }
    return json(401, { error: "That code is wrong or has expired. Ask for a new one." }, cors);
  }
  await db.run(owner, [
    { text: "update auth_codes set used_at = now() where code_hash = $1", values: [wanted] },
    { text: "update pagefold_users set email_verified_at = coalesce(email_verified_at, now()) where id = auth.user_id()" },
  ]);
  return json(200, { ok: true, verified: true, message: "Your email address is verified." }, cors);
}

// The emailed login code. Built, and hidden while mail is not set up.

async function requestCode(
  request: Request,
  env: AuthEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
  waitUntil?: WaitUntil,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "A code is asked for with POST." }, cors);
  }
  const body = await readBody(request);
  const email = normalizeEmail(body.email);
  if (!emailLooksRight(email)) {
    return json(400, { error: "Enter a valid email address." }, cors);
  }
  if (!mailReady(env)) {
    return json(503, { error: CODE_NOT_SET_UP, mail: "off" }, cors);
  }
  const db = await open();
  if (
    !(await allowVisitor(
      request,
      env,
      "code:request",
      positive(env.CODE_REQUEST_PER_MINUTE, 5),
      positive(env.CODE_REQUEST_PER_HOUR, 20),
      open,
    ))
  ) {
    return json(429, { error: TOO_MANY }, cors);
  }
  if (!(await allowDaily("code:request", positive(env.CODE_REQUEST_DAILY_CAP, 300), open))) {
    return json(429, { error: "Sign-in codes have reached their limit for today. Try again tomorrow." }, cors);
  }
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  if (!(await countTry(db, `code:email:${email}`, hourStart, 5))) {
    return json(429, { error: TOO_MANY }, cors);
  }
  // Do not mail an address without an account. The answer stays the same, so
  // this route never says which emails are registered.
  const known = await db.run(null, [
    { text: "select 1 as found from auth_credentials where email = $1", values: [email] },
  ]);
  if (!known[0] || known[0].length === 0) {
    return json(200, { ok: true, message: "We sent a six digit code to your email." }, cors);
  }
  const digits = crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000;
  const code = String(digits).padStart(6, "0");
  const expires = new Date(Date.now() + 10 * 60 * 1000);
  await db.run(null, [
    { text: "update auth_codes set used_at = now() where email = $1 and used_at is null", values: [email] },
    {
      text: `insert into auth_codes (email, code_hash, expires_at) values ($1, $2, $3)`,
      values: [email, await sha256Hex(`${email}:${code}`), expires.toISOString()],
    },
    { text: "delete from auth_codes where expires_at < now() - interval '1 day'" },
  ]);
  const mail = signInCodeEmail(code);
  const answer = json(200, { ok: true, message: "We sent a six digit code to your email." }, cors);
  afterAnswer(Promise.resolve().then(() => sendMail(email, mail.subject, mail.text, mail.html, env)), waitUntil);
  return answer;
}

async function verifyCode(
  request: Request,
  env: AuthEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "A code is checked with POST." }, cors);
  }
  const body = await readBody(request);
  const email = normalizeEmail(body.email);
  const code = String(body.code ?? "").replace(/\s+/g, "");
  if (!emailLooksRight(email) || !/^\d{6}$/.test(code)) {
    return json(400, { error: "Enter the six digit code and your email." }, cors);
  }
  const db = await open();
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  // Code verify has its own buckets, separate from the password login bucket.
  if (!(await countTry(db, `code:verify:email:${email}`, hourStart, 10))) {
    return json(429, { error: TOO_MANY }, cors);
  }
  const verifyIpCap = positive(env.CODE_VERIFY_PER_HOUR_IP, 30);
  if (!(await countTry(db, `code:verify:ip:${visitorId(request, env)}`, hourStart, verifyIpCap))) {
    return json(429, { error: TOO_MANY }, cors);
  }
  const rows = await db.run(null, [
    {
      text: `select code_hash from auth_codes
             where email = $1 and used_at is null and expires_at > now()
             order by created_at desc limit 1`,
      values: [email],
    },
  ]);
  const row = rows[0]?.[0];
  const wanted = await sha256Hex(`${email}:${code}`);
  if (!row || String(row.code_hash) !== wanted) {
    if (row) {
      // After five wrong tries the code is burned and a new one is needed.
      await db.run(null, [
        {
          text: `update auth_codes
                 set failed_attempts = failed_attempts + 1,
                     used_at = case when failed_attempts + 1 >= 5 then now() else used_at end
                 where code_hash = $1 and used_at is null`,
          values: [String(row.code_hash)],
        },
      ]);
    }
    return json(401, { error: "That code is wrong or has expired. Ask for a new one." }, cors);
  }
  await db.run(null, [
    { text: "update auth_codes set used_at = now() where code_hash = $1", values: [wanted] },
  ]);
  const user = await db.run(null, [
    { text: "select user_id from auth_credentials where email = $1", values: [email] },
  ]);
  const userId = user[0]?.[0]?.user_id;
  if (!userId) {
    // Same sentence as a wrong code, so a code login never says whether the
    // email has an account.
    return json(401, { error: "That code is wrong or has expired. Ask for a new one." }, cors);
  }
  // A one-time email code proves control of the address.
  await db.run(String(userId), [
    { text: "update pagefold_users set email_verified_at = coalesce(email_verified_at, now()) where id = auth.user_id()" },
  ]);
  return startSession(
    db,
    String(userId),
    cors,
    email,
    env,
    "You signed in with a one-time email code.",
  );
}

// Terminal sign in: a short code approved while signed in on the website.

async function startDevice(
  request: Request,
  env: AuthEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "A terminal sign in is asked for with POST." }, cors);
  }
  const body = await readBody(request);
  const db = await open();
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  if (!(await countTry(db, `device:start:${visitorId(request, env)}`, hourStart, 30))) {
    return json(429, { error: TOO_MANY }, cors);
  }
  const client = (typeof body.client === "string" ? body.client : "terminal").trim().slice(0, 80);
  const { token: deviceCode } = await newSessionToken();
  const deviceCodeHash = await deviceHash("device", deviceCode);
  const userCode = newUserCode();
  const userCodeHash = await deviceHash("user", normalizeUserCode(userCode));
  const expires = new Date(Date.now() + DEVICE_CODE_SECONDS * 1000);
  await db.run(null, [
    { text: "delete from auth_device_codes where expires_at < now() - interval '1 day'" },
    {
      text: `insert into auth_device_codes
             (device_code_hash, user_code_hash, client, expires_at)
             values ($1, $2, $3, $4)`,
      values: [deviceCodeHash, userCodeHash, client, expires.toISOString()],
    },
  ]);
  const origin = siteOrigin(env, request);
  const verification = `${origin}/device.html`;
  return json(
    200,
    {
      ok: true,
      device_code: deviceCode,
      user_code: userCode,
      verification_uri: verification,
      verification_uri_complete: `${verification}?code=${encodeURIComponent(userCode)}`,
      expires_in: DEVICE_CODE_SECONDS,
      interval: DEVICE_POLL_SECONDS,
      message: "Open the link and approve this terminal while signed in.",
    },
    cors,
  );
}

async function approveDevice(
  request: Request,
  env: AuthEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "A terminal sign in is approved with POST." }, cors);
  }
  const owner = await sessionOwner(request, open);
  if (!owner) {
    return json(401, { error: NEED_SIGN_IN }, cors);
  }
  const body = await readBody(request);
  const userCode = normalizeUserCode(body.user_code);
  if (userCode.length !== 8) {
    return json(400, { error: "Enter the eight character code shown by the terminal." }, cors);
  }
  const db = await open();
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  if (!(await countTry(db, `device:approve:${owner}`, hourStart, 60))) {
    return json(429, { error: TOO_MANY }, cors);
  }
  const hash = await deviceHash("user", userCode);
  const rows = await db.run(null, [
    {
      text: `select device_code_hash, user_id, approved_at from auth_device_codes
             where user_code_hash = $1 and used_at is null and expires_at > now()
             order by created_at desc limit 1`,
      values: [hash],
    },
  ]);
  const row = rows[0]?.[0];
  if (!row) {
    return json(401, { error: BAD_DEVICE_CODE }, cors);
  }
  if (row.approved_at) {
    if (String(row.user_id ?? "") === owner) {
      return json(200, { ok: true, message: "This terminal is already approved." }, cors);
    }
    return json(401, { error: BAD_DEVICE_CODE }, cors);
  }
  const claimed = await db.run(null, [
    {
      text: `update auth_device_codes
             set approved_at = now(), user_id = $2
             where device_code_hash = $1 and approved_at is null and used_at is null
               and expires_at > now()
             returning device_code_hash`,
      values: [String(row.device_code_hash), owner],
    },
  ]);
  if (!claimed[0] || claimed[0].length === 0) {
    return json(401, { error: BAD_DEVICE_CODE }, cors);
  }
  return json(
    200,
    { ok: true, message: "Terminal approved. You can go back to your terminal." },
    cors,
  );
}

async function deviceToken(
  request: Request,
  env: AuthEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "A terminal sign in is checked with POST." }, cors);
  }
  const body = await readBody(request);
  const deviceCode = typeof body.device_code === "string" ? body.device_code.trim() : "";
  if (!deviceCode) {
    return json(400, { error: BAD_DEVICE_CODE, code: "expired_token" }, cors);
  }
  const db = await open();
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  if (!(await countTry(db, `device:token:${visitorId(request, env)}`, hourStart, 300))) {
    return json(429, { error: TOO_MANY }, cors);
  }
  const hash = await deviceHash("device", deviceCode);
  const rows = await db.run(null, [
    {
      text: `select user_id, approved_at, used_at, expires_at from auth_device_codes
             where device_code_hash = $1`,
      values: [hash],
    },
  ]);
  const row = rows[0]?.[0];
  const expires = row ? Date.parse(String(row.expires_at)) : 0;
  if (!row || row.used_at || !Number.isFinite(expires) || expires <= Date.now()) {
    return json(400, { error: BAD_DEVICE_CODE, code: "expired_token" }, cors);
  }
  if (!row.approved_at) {
    return json(
      200,
      { ok: true, pending: true, interval: DEVICE_POLL_SECONDS, message: "Waiting for approval." },
      cors,
    );
  }
  const claimed = await db.run(null, [
    {
      text: `update auth_device_codes
             set used_at = now()
             where device_code_hash = $1 and used_at is null and approved_at is not null
               and expires_at > now()
             returning user_id`,
      values: [hash],
    },
  ]);
  const userId = claimed[0]?.[0]?.user_id;
  if (typeof userId !== "string" || !userId) {
    return json(400, { error: BAD_DEVICE_CODE, code: "expired_token" }, cors);
  }
  const account = await db.run(null, [
    { text: "select email from auth_credentials where user_id = $1", values: [userId] },
  ]);
  const email = String(account[0]?.[0]?.email ?? "");
  const made = await createSession(
    db,
    userId,
    email,
    env,
    "You signed in from the Lumcroft terminal.",
    false,
  );
  await db.run(null, [
    { text: "delete from auth_device_codes where expires_at < now() - interval '1 day'" },
  ]);
  return json(
    200,
    { ok: true, pending: false, token: made.token, user: made.user, message: "You are signed in." },
    cors,
  );
}

// Password reset by email.

async function requestPasswordReset(
  request: Request,
  env: AuthEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
  waitUntil?: WaitUntil,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "A password reset is asked for with POST." }, cors);
  }
  const body = await readBody(request);
  const email = normalizeEmail(body.email);
  if (!emailLooksRight(email)) {
    return json(400, { error: "Enter a valid email address." }, cors);
  }
  if (!mailReady(env)) {
    return json(503, { error: CODE_NOT_SET_UP, mail: "off" }, cors);
  }
  const db = await open();
  if (
    !(await allowVisitor(
      request,
      env,
      "reset:request",
      positive(env.RESET_REQUEST_PER_MINUTE, 5),
      positive(env.RESET_REQUEST_PER_HOUR, 20),
      open,
    ))
  ) {
    return json(429, { error: TOO_MANY }, cors);
  }
  if (!(await allowDaily("reset:request", positive(env.RESET_REQUEST_DAILY_CAP, 300), open))) {
    return json(429, { error: "Password reset requests have reached their limit for today. Try again tomorrow." }, cors);
  }
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  if (!(await countTry(db, `reset:email:${email}`, hourStart, 5))) {
    return json(429, { error: TOO_MANY }, cors);
  }
  const answer = {
    ok: true,
    message: "If that email has an account, a password reset link is on its way.",
  };
  // Look up the account first. An unknown email gets the same 200 answer and
  // sends nothing, so this route never says which emails are registered.
  const known = await db.run(null, [
    { text: "select user_id from auth_credentials where email = $1", values: [email] },
  ]);
  if (!known[0] || known[0].length === 0) {
    return json(200, answer, cors);
  }
  const { token, hash } = await newSessionToken();
  const minutes = 60;
  const expires = new Date(Date.now() + minutes * 60 * 1000);
  await db.run(null, [
    {
      text: `insert into auth_password_resets (token_hash, email, expires_at) values ($1, $2, $3)`,
      values: [hash, email, expires.toISOString()],
    },
    { text: "delete from auth_password_resets where expires_at < now() - interval '1 day'" },
  ]);
  const link = `${siteOrigin(env, request)}/signin.html?reset=${token}`;
  const mail = passwordResetEmail(link, minutes);
  const response = json(200, answer, cors);
  // Answer first, send the mail in the background, so response time does not
  // tell a caller whether the address has an account or which provider ran.
  afterAnswer(Promise.resolve().then(() => sendMail(email, mail.subject, mail.text, mail.html, env)), waitUntil);
  return response;
}

async function confirmPasswordReset(
  request: Request,
  env: AuthEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "A new password is saved with POST." }, cors);
  }
  const body = await readBody(request);
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const next = typeof body.new_password === "string" ? body.new_password : "";
  if (!token) {
    return json(400, { error: "That reset link is wrong or has expired. Ask for a new one." }, cors);
  }
  if (next.length < MIN_PASSWORD) {
    return json(400, { error: "That password is too short. Use at least 10 characters." }, cors);
  }
  if (next.length > 512) {
    return json(400, { error: "That password is too long." }, cors);
  }
  const db = await open();
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  if (!(await countTry(db, `reset-confirm:${visitorId(request, env)}`, hourStart, 20))) {
    return json(429, { error: TOO_MANY }, cors);
  }
  const tokenHash = await sha256Hex(token);
  const secret = await hashPassword(next);
  // Claim the link in one statement: it must be unused and not expired. A
  // second use finds no row and gets the same answer as a bad link.
  const claimed = await db.run(null, [
    {
      text: `update auth_password_resets
             set used_at = now()
             where token_hash = $1 and used_at is null and expires_at > now()
             returning email`,
      values: [tokenHash],
    },
  ]);
  const email = claimed[0]?.[0]?.email;
  if (typeof email !== "string" || !email) {
    return json(401, { error: "That reset link is wrong or has expired. Ask for a new one." }, cors);
  }
  const changed = await db.run(null, [
    {
      text: `update auth_credentials
             set password_hash = $1, salt = $2, iterations = $3
             where email = $4
             returning user_id`,
      values: [secret.hash, secret.salt, secret.iterations, email],
    },
  ]);
  const userId = changed[0]?.[0]?.user_id;
  if (typeof userId !== "string" || !userId) {
    return json(401, { error: "That reset link is wrong or has expired. Ask for a new one." }, cors);
  }
  await db.run(null, [
    { text: "update auth_password_resets set used_at = now() where email = $1 and used_at is null", values: [email] },
    { text: "delete from auth_sessions where user_id = $1", values: [userId] },
  ]);
  if (mailReady(env)) {
    const notice = passwordChangedEmail(
      "Your Lumcroft password was reset by email. Every device is signed out. Sign in again with the new password.",
    );
    await sendMail(email, notice.subject, notice.text, notice.html, env).catch(() => null);
  }
  return json(
    200,
    { ok: true, message: "Your password is changed. Sign in with your new password." },
    cors,
  );
}

/// Change the password of the signed in account. Every other session ends;
/// the session in use stays.
async function changePassword(
  request: Request,
  env: AuthEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "A password is changed with POST." }, cors);
  }
  const owner = await sessionOwner(request, open);
  if (!owner) {
    return json(401, { error: NEED_SIGN_IN }, cors);
  }
  const body = await readBody(request);
  const current = typeof body.current_password === "string" ? body.current_password : "";
  const next = typeof body.new_password === "string" ? body.new_password : "";
  if (!current) {
    return json(400, { error: "Enter your current password." }, cors);
  }
  if (next.length < MIN_PASSWORD) {
    return json(400, { error: "That password is too short. Use at least 10 characters." }, cors);
  }
  if (next.length > 512) {
    return json(400, { error: "That password is too long." }, cors);
  }
  const db = await open();
  const rows = await db.run(null, [
    {
      text: "select user_id, password_hash, salt, iterations from auth_credentials where user_id = $1",
      values: [owner],
    },
  ]);
  const row = rows[0]?.[0];
  if (!row) {
    return json(401, { error: NEED_SIGN_IN }, cors);
  }
  const good = await verifyPassword(
    current,
    String(row.salt),
    String(row.password_hash),
    Number(row.iterations ?? ITERATIONS),
  );
  if (!good) {
    return json(401, { error: "That password is not right. Try again." }, cors);
  }
  const secret = await hashPassword(next);
  const keep = await hashToken(sessionToken(request));
  await db.run(null, [
    {
      text: `update auth_credentials
             set password_hash = $1, salt = $2, iterations = $3
             where user_id = $4`,
      values: [secret.hash, secret.salt, secret.iterations, owner],
    },
    {
      text: "delete from auth_sessions where user_id = $1 and token_hash <> $2",
      values: [owner, keep],
    },
  ]);
  // The change also ends every password reset link that was still waiting.
  try {
    const account = await db.run(null, [
      { text: "select email from auth_credentials where user_id = $1", values: [owner] },
    ]);
    const email = String(account[0]?.[0]?.email ?? "");
    if (email) {
      await db.run(null, [
        { text: "update auth_password_resets set used_at = now() where email = $1 and used_at is null", values: [email] },
      ]);
      if (mailReady(env)) {
        const notice = passwordChangedEmail(
          "Your Lumcroft password was changed. Every other device is signed out.",
        );
        await sendMail(email, notice.subject, notice.text, notice.html, env).catch(() => null);
      }
    }
  } catch {
    // A missing reset table must not undo a password change.
  }
  return json(
    200,
    { ok: true, message: "Your password is changed. Every other device is signed out." },
    cors,
  );
}
