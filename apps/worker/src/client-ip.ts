// The client address behind a request, for rate limits.
//
// Requests that come through the Pages proxy carry the real client address in
// a header that only the proxy can stamp. The proxy proves itself with the
// shared PAGEFOLD_PROXY_SECRET, and it replaces any incoming copy of both
// headers, so a caller cannot choose another visitor's bucket. Direct Worker
// callers are counted by the address Cloudflare sets on every request.

/// The shared secret between the Pages proxy and this Worker.
export interface ProxyEnv {
  PAGEFOLD_PROXY_SECRET?: string;
}

const ADDRESS = /^[0-9a-fA-F:.]+$/;

/// True when a value looks like an IPv4 or IPv6 address.
function validAddress(value: string): boolean {
  if (!value || value.length > 64 || !ADDRESS.test(value)) {
    return false;
  }
  return value.includes(".") || value.includes(":");
}

/// Compare two secrets without stopping at the first difference.
function sameSecret(first: string, second: string): boolean {
  if (first.length !== second.length) {
    return false;
  }
  let gap = 0;
  for (let index = 0; index < first.length; index += 1) {
    gap |= first.charCodeAt(index) ^ second.charCodeAt(index);
  }
  return gap === 0;
}

/// The client address of a request, or an empty string when there is none.
export function clientAddress(request: Request, env: ProxyEnv): string {
  const secret = (env.PAGEFOLD_PROXY_SECRET ?? "").trim();
  const proof = (request.headers.get("x-pagefold-proxy") ?? "").trim();
  const passed = (request.headers.get("x-pagefold-client-ip") ?? "").trim();
  if (secret && proof && sameSecret(proof, secret) && validAddress(passed)) {
    return passed.toLowerCase();
  }
  const direct = (request.headers.get("cf-connecting-ip") ?? "").trim();
  if (validAddress(direct)) {
    return direct.toLowerCase();
  }
  if (!secret) {
    const forward = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() ?? "";
    if (validAddress(forward)) {
      return forward.toLowerCase();
    }
  }
  return "";
}

/// The rate-limit visitor key: one bucket per address. When no address can be
/// trusted, each request gets its own bucket, so visitors never share one.
export function visitorId(request: Request, env: ProxyEnv): string {
  const address = clientAddress(request, env);
  if (address) {
    return `ip:${address}`;
  }
  return `unidentified:${crypto.randomUUID()}`;
}
