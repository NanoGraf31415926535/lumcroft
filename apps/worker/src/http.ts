// The headers that let the Lumcroft app read an answer.
//
// One origin may be named, such as https://lumcroft.pages.dev. When it is,
// only that exact origin gets the CORS grant. Any other origin, a missing
// origin, or the opaque `null` origin gets no Access-Control-Allow-Origin and
// no Access-Control-Allow-Credentials at all, so the browser refuses the
// answer. With no configured origin, a local build may call from any non-null
// origin; `null` still gets no grant.
//
// Credentials are allowed only on a granted origin, because the session cookie
// travels with the call.

const HSTS = "max-age=31536000; includeSubDomains";

export function corsHeaders(request: Request, allowedOrigin: string): Record<string, string> {
  const asked = (request.headers.get("origin") ?? "").trim();
  const allowed = allowedOrigin.trim();
  const origin = allowed ? (asked === allowed ? asked : "") : asked === "null" ? "" : asked;
  const headers: Record<string, string> = {
    "strict-transport-security": HSTS,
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
