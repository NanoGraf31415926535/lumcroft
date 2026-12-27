// API key management for the signed in account, and the admin controls.
//
// These routes use the website/app session, never an API key. Every row is
// scoped to the session owner by the SQL query and by row level security.
// The full key leaves the Worker only in the create and rotate answers.

import { isAdmin } from "./admin.ts";
import {
  API_SCOPES,
  DEFAULT_EXPIRY_DAYS,
  MAX_ACTIVE_KEYS,
  allowKeyManagement,
  cleanInput,
  cleanScopes,
  makeApiKey,
  newRequestId,
  parseExpiry,
  readJsonObject,
  writeAudit,
} from "./api-auth.ts";
import type { ApiScope } from "./api-auth.ts";
import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";

const MAX_NAME = 80;
const MAX_REASON = 500;

interface AccountState {
  role: string;
  is_admin: boolean;
  api_blocked_at: string | null;
}

function json(
  status: number,
  body: unknown,
  cors: Record<string, string>,
  extra: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      ...extra,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function parseJsonValue(value: unknown): unknown {
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

function rowOf(rows: Record<string, unknown>[][], index = 0): Record<string, unknown> | null {
  return rows[index]?.[0] ?? null;
}

/// The account role and API block state of the signed in owner.
async function accountState(db: Db, owner: string): Promise<AccountState | null> {
  const rows = await db.run(owner, [
    {
      text: `select case when is_admin then 'admin' else coalesce(role, 'reader') end as role,
                    is_admin, api_blocked_at
             from pagefold_users where id = auth.user_id()`,
    },
  ]);
  const row = rowOf(rows);
  if (!row) {
    return null;
  }
  return {
    role: String(row.role ?? "reader"),
    is_admin: row.is_admin === true,
    api_blocked_at: typeof row.api_blocked_at === "string" ? row.api_blocked_at : null,
  };
}

async function activeKeyCount(db: Db, owner: string): Promise<number> {
  const rows = await db.run(owner, [
    {
      text: `select count(*)::int as count
             from api_keys
             where account_id = auth.user_id()
               and revoked_at is null
               and expires_at > now()`,
    },
  ]);
  return Number(rows[0]?.[0]?.count ?? 0);
}

async function listKeys(db: Db, owner: string): Promise<Record<string, unknown>[]> {
  const rows = await db.run(owner, [
    {
      text: `select id, name, key_prefix, scopes, created_at, created_by, expires_at,
                    last_used_at, last_used_ip, revoked_at, revoked_reason,
                    rotated_at, replaced_by,
                    case
                      when revoked_at is not null then 'revoked'
                      when expires_at <= now() then 'expired'
                      else 'active'
                    end as status
             from api_keys
             where account_id = auth.user_id()
             order by created_at desc, id desc`,
    },
  ]);
  return rows[0] ?? [];
}

async function createKey(
  request: Request,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "Create an API key with POST." }, cors);
  }
  const read = await readJsonObject(request);
  if (!read.ok) {
    return json(read.status, { error: read.detail }, cors);
  }
  const body = read.body;
  const name = cleanInput(body.name, MAX_NAME);
  if (!name) {
    return json(400, { error: "Give the key a name." }, cors);
  }
  if (body.confirmed !== true) {
    return json(
      400,
      {
        error:
          "Confirm that you will keep this key private. The full key is shown once and cannot be recovered.",
      },
      cors,
    );
  }
  const scopes = cleanScopes(body.scopes, ["shelf:read"]);
  if (!scopes) {
    return json(
      400,
      { error: "Choose scopes from shelf:read, shelf:write and books:publish." },
      cors,
    );
  }
  const expiry = parseExpiry(body);
  if (!expiry.ok) {
    return json(400, { error: expiry.detail }, cors);
  }
  const state = await accountState(db, owner);
  if (!state) {
    return json(403, { error: "Your account is not ready for API keys. Sign in again." }, cors);
  }
  if (state.api_blocked_at) {
    return json(403, { error: "API access for this account is blocked." }, cors);
  }
  if (
    scopes.includes("books:publish") &&
    state.role !== "publisher" &&
    state.role !== "admin"
  ) {
    return json(
      403,
      { error: "Only a publisher or admin account can create a key with books:publish." },
      cors,
    );
  }
  if ((await activeKeyCount(db, owner)) >= MAX_ACTIVE_KEYS) {
    return json(
      409,
      { error: `This account already has ${MAX_ACTIVE_KEYS} active API keys. Revoke one before creating another.` },
      cors,
    );
  }

  const made = makeApiKey();
  const hash = await made.hash;
  const expiresAt = expiry.expiresAt.toISOString();
  const detail = {
    name,
    prefix: made.prefix,
    scopes,
    expires_at: expiresAt,
  };
  const rows = await db.run(owner, [
    {
      text: `insert into api_keys
               (id, account_id, name, key_prefix, key_hash, scopes, created_by, expires_at)
             values (
               $1, auth.user_id(), $2, $3, $4,
               array(select jsonb_array_elements_text($5::jsonb)),
               auth.user_id(), $6::timestamptz
             )
             returning id, name, key_prefix, scopes, created_at, created_by, expires_at`,
      values: [made.id, name, made.prefix, hash, JSON.stringify(scopes), expiresAt],
    },
    {
      text: "select audit_log_write(auth.user_id(), auth.user_id(), 'key_create', $1, $2::jsonb, null) as id",
      values: [made.id, JSON.stringify(detail)],
    },
  ]);
  const key = rowOf(rows);
  return json(
    201,
    {
      key: { ...(key ?? {}), status: "active" },
      api_key: made.key,
      warning:
        "Copy this key now. It is shown once. Lumcroft keeps only its hash and cannot show it again.",
    },
    cors,
  );
}

async function rotateKey(
  request: Request,
  db: Db,
  owner: string,
  keyId: string,
  cors: Record<string, string>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "Rotate an API key with POST." }, cors);
  }
  const read = await readJsonObject(request);
  if (!read.ok) {
    return json(read.status, { error: read.detail }, cors);
  }
  const expiry = parseExpiry(read.body);
  if (!expiry.ok) {
    return json(400, { error: expiry.detail }, cors);
  }
  const oldRows = await db.run(owner, [
    {
      text: `select id, name, scopes, expires_at, revoked_at
             from api_keys where id = $1 and account_id = auth.user_id()`,
      values: [keyId],
    },
  ]);
  const old = rowOf(oldRows);
  if (!old) {
    return json(404, { error: "That API key is not in your account." }, cors);
  }
  if (old.revoked_at !== null && old.revoked_at !== undefined) {
    return json(409, { error: "A revoked API key cannot be rotated." }, cors);
  }
  const oldScopes = (Array.isArray(old.scopes) ? old.scopes : []).map(String) as ApiScope[];
  const state = await accountState(db, owner);
  if (!state) {
    return json(403, { error: "Your account is not ready for API keys. Sign in again." }, cors);
  }
  if (state.api_blocked_at) {
    return json(403, { error: "API access for this account is blocked." }, cors);
  }
  if (
    oldScopes.includes("books:publish") &&
    state.role !== "publisher" &&
    state.role !== "admin"
  ) {
    return json(
      403,
      { error: "Only a publisher or admin account can rotate a key with books:publish." },
      cors,
    );
  }
  if ((await activeKeyCount(db, owner)) >= MAX_ACTIVE_KEYS) {
    return json(
      409,
      { error: `This account already has ${MAX_ACTIVE_KEYS} active API keys. Revoke one before rotating one.` },
      cors,
    );
  }

  const made = makeApiKey();
  const hash = await made.hash;
  const expiresAt = expiry.expiresAt.toISOString();
  const rows = await db.run(owner, [
    {
      text: `with old as (
               update api_keys
               set expires_at = least(expires_at, now() + interval '24 hours'),
                   rotated_at = now(),
                   replaced_by = $1
               where id = $2 and account_id = auth.user_id() and revoked_at is null
               returning id, name, scopes
             )
             insert into api_keys
               (id, account_id, name, key_prefix, key_hash, scopes, created_by, expires_at, rotated_from)
             select $1, auth.user_id(), old.name, $3, $4, old.scopes, auth.user_id(),
                    $5::timestamptz, old.id
             from old
             returning id, name, key_prefix, scopes, created_at, created_by, expires_at, rotated_from`,
      values: [made.id, keyId, made.prefix, hash, expiresAt],
    },
  ]);
  const created = rowOf(rows);
  if (!created) {
    return json(409, { error: "The API key changed while it was rotating. Reload and try again." }, cors);
  }
  await writeAudit(db, {
    actorId: owner,
    accountId: owner,
    action: "key_rotate",
    target: made.id,
    detail: {
      replaced_key_id: keyId,
      name: String(created.name ?? ""),
      prefix: made.prefix,
      scopes: oldScopes,
      old_expires_at: String(old.expires_at ?? ""),
      old_ends_by: new Date(Date.now() + 86_400_000).toISOString(),
      expires_at: expiresAt,
    },
  });
  const oldNow = await db.run(owner, [
    { text: "select expires_at, replaced_by, rotated_at from api_keys where id = $1 and account_id = auth.user_id()", values: [keyId] },
  ]);
  return json(
    200,
    {
      key: { ...(created ?? {}), status: "active" },
      api_key: made.key,
      replaced: {
        id: keyId,
        expires_at: rowOf(oldNow)?.expires_at ?? null,
        replaced_by: rowOf(oldNow)?.replaced_by ?? made.id,
        rotated_at: rowOf(oldNow)?.rotated_at ?? null,
      },
      warning:
        "Copy this key now. It is shown once. The old key keeps working for up to 24 hours.",
    },
    cors,
  );
}

async function revokeKey(
  db: Db,
  owner: string,
  keyId: string,
  reason: "revoked" | "exposed",
  cors: Record<string, string>,
): Promise<Response> {
  const existing = await db.run(owner, [
    { text: "select id, revoked_at, revoked_reason from api_keys where id = $1 and account_id = auth.user_id()", values: [keyId] },
  ]);
  const row = rowOf(existing);
  if (!row) {
    return json(404, { error: "That API key is not in your account." }, cors);
  }
  if (row.revoked_at !== null && row.revoked_at !== undefined) {
    return json(200, { key: { id: keyId, revoked_at: row.revoked_at, revoked_reason: row.revoked_reason, status: "revoked" } }, cors);
  }
  const rows = await db.run(owner, [
    {
      text: `update api_keys
             set revoked_at = now(), revoked_reason = $2
             where id = $1 and account_id = auth.user_id() and revoked_at is null
             returning id, name, key_prefix, scopes, created_at, expires_at,
                       last_used_at, last_used_ip, revoked_at, revoked_reason`,
      values: [keyId, reason],
    },
    {
      text: "select audit_log_write(auth.user_id(), auth.user_id(), 'key_revoke', $1, $2::jsonb, null) as id",
      values: [keyId, JSON.stringify({ reason })],
    },
  ]);
  return json(200, { key: { ...(rowOf(rows) ?? {}), status: "revoked" } }, cors);
}

async function revokeAll(db: Db, owner: string, cors: Record<string, string>): Promise<Response> {
  const rows = await db.run(owner, [
    {
      text: `update api_keys
             set revoked_at = now(), revoked_reason = 'revoke_all'
             where account_id = auth.user_id() and revoked_at is null
             returning id`,
    },
  ]);
  const ids = (rows[0] ?? []).map((row) => String(row.id));
  if (ids.length > 0) {
    await db.run(owner, [
      {
        text: `select audit_log_write(auth.user_id(), auth.user_id(), 'key_revoke', x.id,
                   '{"reason":"revoke_all"}'::jsonb, null)
               from jsonb_array_elements_text($1::jsonb) as x(id)`,
        values: [JSON.stringify(ids)],
      },
    ]);
  }
  return json(200, { revoked: ids.length, ids }, cors);
}

/// Handle one `/v1/api-keys...` request for an already signed in account.
export async function handleApiKeys(
  request: Request,
  path: string,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response | null> {
  if (path !== "/v1/api-keys" && !path.startsWith("/v1/api-keys/")) {
    return null;
  }
  const limitWrites = async (): Promise<Response | null> => {
    const rate = await allowKeyManagement(db, owner);
    if (rate.allowed) {
      return null;
    }
    return json(
      429,
      { error: `Too many API key changes. Try again in ${rate.retryAfter} seconds.` },
      cors,
      rate.headers,
    );
  };
  try {
    if (path === "/v1/api-keys") {
      if (request.method === "GET") {
        const keys = await listKeys(db, owner);
        return json(200, { keys }, cors);
      }
      if (request.method === "POST") {
        const limited = await limitWrites();
        if (limited) {
          return limited;
        }
        return await createKey(request, db, owner, cors);
      }
      return json(405, { error: "Read API keys with GET and create one with POST." }, cors);
    }
    if (path === "/v1/api-keys/revoke-all") {
      if (request.method !== "POST") {
        return json(405, { error: "Revoke all API keys with POST." }, cors);
      }
      const limited = await limitWrites();
      if (limited) {
        return limited;
      }
      return await revokeAll(db, owner, cors);
    }
    const match = /^\/v1\/api-keys\/([^/]+?)(?:\/(rotate|revoke|exposed))?$/.exec(path);
    if (!match) {
      return json(404, { error: "There is no such API key address." }, cors);
    }
    let id = "";
    try {
      id = decodeURIComponent(match[1] ?? "");
    } catch {
      return json(400, { error: "That API key id is not valid." }, cors);
    }
    if (!/^[0-9a-f]{16}$/.test(id)) {
      return json(400, { error: "That API key id is not valid." }, cors);
    }
    const action = match[2] ?? "";
    if (action === "rotate") {
      if (request.method === "POST") {
        const limited = await limitWrites();
        if (limited) {
          return limited;
        }
      }
      return await rotateKey(request, db, owner, id, cors);
    }
    if (action === "revoke" || action === "exposed") {
      if (request.method !== "POST") {
        return json(405, { error: "Revoke an API key with POST." }, cors);
      }
      const limited = await limitWrites();
      if (limited) {
        return limited;
      }
      return await revokeKey(db, owner, id, action === "exposed" ? "exposed" : "revoked", cors);
    }
    return json(405, { error: "Use POST for a key action." }, cors);
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code === "42501") {
      return json(403, { error: "That API key belongs to another account." }, cors);
    }
    if (failure.code === "28000") {
      return json(401, { error: "Sign in to manage API keys." }, cors);
    }
    throw error;
  }
}

/// Admin view of all accounts and their API keys with 30-day usage, and the
/// block/unblock controls. Only the existing admin flag passes.
export async function handleAdminApiKeys(
  request: Request,
  path: string,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response | null> {
  if (path !== "/v1/admin/api-keys" && !path.startsWith("/v1/admin/accounts/")) {
    return null;
  }
  if (!(await isAdmin(db, owner))) {
    return json(403, { error: "This part of Lumcroft is for admins only." }, cors);
  }
  try {
    if (path === "/v1/admin/api-keys") {
      if (request.method !== "GET") {
        return json(405, { error: "Admin API key numbers are read with GET." }, cors);
      }
      const rows = await db.run(owner, [
        { text: "select api_admin_keys_overview() as overview" },
      ]);
      const overview = parseJsonValue(rows[0]?.[0]?.overview) as { accounts?: unknown[] } | null;
      return json(200, { accounts: overview?.accounts ?? [] }, cors);
    }
    const match = /^\/v1\/admin\/accounts\/([^/]+)\/(api-block|api-unblock)$/.exec(path);
    if (!match) {
      return json(404, { error: "There is no such admin address." }, cors);
    }
    if (request.method !== "POST") {
      return json(405, { error: "Block or unblock an account with POST." }, cors);
    }
    let accountId = "";
    try {
      accountId = decodeURIComponent(match[1] ?? "");
    } catch {
      return json(400, { error: "That account id is not valid." }, cors);
    }
    if (!accountId || accountId.length > 120 || /[\u0000-\u001f\u007f]/.test(accountId)) {
      return json(400, { error: "That account id is not valid." }, cors);
    }
    const read = await readJsonObject(request);
    if (!read.ok) {
      return json(read.status, { error: read.detail }, cors);
    }
    const reason = cleanInput(read.body.reason, MAX_REASON);
    if (!reason) {
      return json(400, { error: "Give a reason for this change." }, cors);
    }
    const action = match[2] === "api-block" ? "api_admin_block_account" : "api_admin_unblock_account";
    const rows = await db.run(owner, [
      {
        text: `select ${action}($1, $2, $3) as result`,
        values: [accountId, reason, newRequestId()],
      },
    ]);
    const result = parseJsonValue(rows[0]?.[0]?.result) as Record<string, unknown> | null;
    if (!result || result.ok !== true) {
      const code = String(result?.code ?? "failed");
      if (code === "account_not_found") {
        return json(404, { error: "That account was not found." }, cors);
      }
      if (code === "cannot_block_admin") {
        return json(400, { error: "An admin account cannot be blocked." }, cors);
      }
      if (code === "invalid_reason") {
        return json(400, { error: "Give a reason for this change." }, cors);
      }
      return json(400, { error: "The account could not be changed." }, cors);
    }
    return json(200, result, cors);
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code === "42501") {
      return json(403, { error: "This part of Lumcroft is for admins only." }, cors);
    }
    throw error;
  }
}

export { API_SCOPES, DEFAULT_EXPIRY_DAYS };
