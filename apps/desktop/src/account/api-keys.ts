// API keys: the signed in management calls for Settings, and the admin calls
// for the Admin page. The full key comes back only from create and rotate.

import { API_BASE } from "./browser";

export type ApiKeyStatus = "active" | "expired" | "revoked";

export interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_reason: string | null;
  rotated_at: string | null;
  replaced_by: string | null;
  status: ApiKeyStatus;
}

export interface MadeApiKey {
  key: ApiKeyRow;
  api_key: string;
  warning: string;
  replaced?: {
    id: string;
    expires_at: string | null;
    replaced_by: string | null;
    rotated_at: string | null;
  };
}

export interface AdminApiKey {
  id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  last_used_ip: string | null;
  revoked_at: string | null;
  revoked_reason: string | null;
  status: ApiKeyStatus;
  usage_30d: number;
}

export interface AdminApiAccount {
  id: string;
  email: string;
  display_name: string | null;
  role: string;
  is_admin: boolean;
  api_blocked_at: string | null;
  api_blocked_reason: string | null;
  api_blocked_by: string | null;
  keys: AdminApiKey[];
}

const NOT_REACHED = "Lumcroft cannot be reached. Check your connection and try again.";

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      credentials: "include",
      cache: "no-store",
      ...init,
      headers: {
        accept: "application/json",
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new Error(NOT_REACHED);
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const sentence =
      typeof body?.error === "string" && body.error.trim()
        ? body.error.trim()
        : `The request answered ${String(response.status)}. Try again in a moment.`;
    throw new Error(sentence);
  }
  return (body ?? {}) as T;
}

/// Keys of the signed in account. No full key is ever in this answer.
export async function listApiKeys(): Promise<ApiKeyRow[]> {
  const answer = await request<{ keys?: ApiKeyRow[] }>("/v1/api-keys");
  return Array.isArray(answer.keys) ? answer.keys : [];
}

export async function createApiKey(input: {
  name: string;
  confirmed: true;
  scopes: string[];
  expiry_days?: number;
  expires_at?: string;
}): Promise<MadeApiKey> {
  return request<MadeApiKey>("/v1/api-keys", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function rotateApiKey(
  id: string,
  input: { expiry_days?: number; expires_at?: string },
): Promise<MadeApiKey> {
  return request<MadeApiKey>(`/v1/api-keys/${encodeURIComponent(id)}/rotate`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function revokeApiKey(id: string): Promise<void> {
  await request(`/v1/api-keys/${encodeURIComponent(id)}/revoke`, {
    method: "POST",
    body: "{}",
  });
}

export async function exposeApiKey(id: string): Promise<void> {
  await request(`/v1/api-keys/${encodeURIComponent(id)}/exposed`, {
    method: "POST",
    body: "{}",
  });
}

export async function revokeAllApiKeys(): Promise<number> {
  const answer = await request<{ revoked?: number }>("/v1/api-keys/revoke-all", {
    method: "POST",
    body: "{}",
  });
  return Number(answer.revoked ?? 0);
}

export async function adminApiKeys(): Promise<AdminApiAccount[]> {
  const answer = await request<{ accounts?: AdminApiAccount[] }>("/v1/admin/api-keys");
  return Array.isArray(answer.accounts) ? answer.accounts : [];
}

export async function adminBlockAccount(id: string, reason: string): Promise<void> {
  await request(`/v1/admin/accounts/${encodeURIComponent(id)}/api-block`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export async function adminUnblockAccount(id: string, reason: string): Promise<void> {
  await request(`/v1/admin/accounts/${encodeURIComponent(id)}/api-unblock`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}
