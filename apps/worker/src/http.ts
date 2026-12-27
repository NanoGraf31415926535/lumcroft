// The headers that let the Lumcroft app read an answer, the shared security
// headers, and a capped body reader.
//
// One or more origins may be named, comma separated, such as
// https://lumcroft.pages.dev. Only an exact allowlisted origin gets the CORS
// grant. Any other origin, a missing origin, the opaque `null` origin or an
// empty allowlist gets no Access-Control-Allow-Origin and no
// Access-Control-Allow-Credentials at all, so the browser refuses the answer.
// Credentials are allowed only on a granted origin, because the session cookie
// travels with the call.

const HSTS = "max-age=31536000; includeSubDomains";
const SECURITY_HEADERS: Record<string, string> = {
  "strict-transport-security": HSTS,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
};

function originValue(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return trimmed.toLowerCase();
  }
}

export function corsHeaders(request: Request, allowedOrigin: string): Record<string, string> {
  const askedRaw = (request.headers.get("origin") ?? "").trim();
  const asked = originValue(askedRaw);
  const allowed = allowedOrigin.split(",").map(originValue).filter(Boolean);
  // An empty allowlist fails closed. The opaque "null" origin never passes.
  const origin = asked && askedRaw !== "null" && allowed.includes(asked) ? asked : "";
  const headers: Record<string, string> = {
    ...SECURITY_HEADERS,
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
    "access-control-allow-headers": "accept, authorization, content-type, idempotency-key, mcp-protocol-version, mcp-session-id, x-pagefold-token",
    "access-control-expose-headers": "retry-after, x-ratelimit-limit, x-ratelimit-remaining, x-ratelimit-reset, x-request-id, idempotent-replayed, mcp-session-id",
    "access-control-max-age": "86400",
    vary: "origin",
  };
  if (origin) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-credentials"] = "true";
  }
  return headers;
}

export type CappedTextResult =
  | { ok: true; text: string }
  | { ok: false; status: 413; code: "body_too_large"; detail: string };

/// Read a request body as UTF-8 text, refusing before buffering when the
/// Content-Length header is over the cap or the stream passes it.
export async function readTextCapped(
  request: Request,
  maxBytes: number,
  detail = "The request body is too large.",
): Promise<CappedTextResult> {
  const stated = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(stated) && stated > maxBytes) {
    return { ok: false, status: 413, code: "body_too_large", detail };
  }
  if (!request.body) {
    return { ok: true, text: "" };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // The stream is already closed or gone.
        }
        return { ok: false, status: 413, code: "body_too_large", detail };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 413, code: "body_too_large", detail };
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}
