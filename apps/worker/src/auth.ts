// Own sign in for Pagefold: email and password, a session cookie, and limits.
//
// The password is hashed with PBKDF2-SHA256, 210000 iterations and a random
// 16 byte salt per user. The session token is 32 random bytes in an HttpOnly,
// Secure, SameSite=Lax cookie; only its SHA-256 hash is kept. The emailed
// login code is built too, and stays hidden while mail is not set up.

import { visitorId } from "./client-ip.ts";
import type { ProxyEnv } from "./client-ip.ts";
import type { Db, Query } from "./db.ts";
import { asDbError } from "./db.ts";
import { MAIL_NOT_SET_UP, mailReady, sendEmail } from "./mail.ts";
import type { MailEnv } from "./mail.ts";

/// The values the sign in reads.
export interface AuthEnv extends MailEnv, ProxyEnv {
  /// Origins that may call this service with a cookie, separated by commas.
  PAGEFOLD_ALLOWED_ORIGIN?: string;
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
const GENERIC_CREATE =
  "If that email is new, the account is ready. Sign in with your password.";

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
  const raw = await request.text();
  if (raw.length > 64 * 1024) {
    throw new AuthError("That request is too large.", 413);
  }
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
      return await changePassword(request, cors, open);
    }
    if (path === "/v1/auth/code/request") {
      return await requestCode(request, env, cors, open);
    }
    if (path === "/v1/auth/code/verify") {
      return await verifyCode(request, cors, open);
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

/// Make a session row and answer with the cookie.
async function startSession(db: Db, userId: string, cors: Record<string, string>, email: string): Promise<Response> {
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
  // A new sign in rotates the token: every older session of this account ends
  // here, so a copied old cookie stops working. The session row keeps the role
  // it was made with, and the account row keeps the last sign in time.
  await db.run(userId, [
    { text: "delete from auth_sessions where user_id = $1", values: [userId] },
    {
      text: "insert into auth_sessions (token_hash, user_id, expires_at, is_admin, role) values ($1, $2, $3, $4, $5)",
      values: [hash, userId, expires.toISOString(), admin, role],
    },
    { text: "update pagefold_users set last_sign_in_at = now() where id = auth.user_id()" },
    { text: "delete from auth_sessions where expires_at < now()" },
  ]);
  return json(
    200,
    { ok: true, user: { id: userId, email: shownEmail, is_admin: admin, role }, message: "You are signed in." },
    cors,
    [sessionCookie(token)],
  );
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
  // A new account may be a reader or a publisher. Admin is never accepted
  // from a request: it comes only from the listed admin emails in Postgres.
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
  return startSession(db, String(row.user_id), cors, email);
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
      text: "select (select is_admin from pagefold_users where id = auth.user_id()) as is_admin, role, display_name from pagefold_users where id = auth.user_id()",
    },
  ]);
  const email = String(rows[1]?.[0]?.email ?? "");
  const admin = rows[2]?.[0]?.is_admin === true;
  const role = admin ? "admin" : String(rows[2]?.[0]?.role ?? "reader");
  const displayName = typeof rows[2]?.[0]?.display_name === "string" ? rows[2]?.[0]?.display_name : null;
  return json(200, { signed_in: true, user: { id: owner, email, is_admin: admin, role, display_name: displayName } }, cors);
}

// The emailed login code. Built, and hidden while mail is not set up.

async function requestCode(
  request: Request,
  env: AuthEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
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
    return json(503, { error: MAIL_NOT_SET_UP, mail: "off" }, cors);
  }
  const db = await open();
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  if (!(await countTry(db, `code:email:${email}`, hourStart, 5))) {
    return json(429, { error: TOO_MANY }, cors);
  }
  const digits = crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000;
  const code = String(digits).padStart(6, "0");
  const expires = new Date(Date.now() + 10 * 60 * 1000);
  await db.run(null, [
    {
      text: `insert into auth_codes (email, code_hash, expires_at) values ($1, $2, $3)`,
      values: [email, await sha256Hex(`${email}:${code}`), expires.toISOString()],
    },
    { text: "delete from auth_codes where expires_at < now() - interval '1 day'" },
  ]);
  const sent = await sendEmail(email, "Your Pagefold sign-in code", `Your code is ${code}. It works once, for ten minutes.`, env);
  if (!sent.ok) {
    return json(503, { error: sent.sentence, mail: "off" }, cors);
  }
  return json(200, { ok: true, message: "We sent a six digit code to your email." }, cors);
}

async function verifyCode(
  request: Request,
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
  if (!(await countTry(db, `login:email:${email}`, hourStart, 10))) {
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
  return startSession(db, String(userId), cors, email);
}

/// Change the password of the signed in account. Every other session ends;
/// the session in use stays.
async function changePassword(
  request: Request,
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
  return json(
    200,
    { ok: true, message: "Your password is changed. Every other device is signed out." },
    cors,
  );
}
