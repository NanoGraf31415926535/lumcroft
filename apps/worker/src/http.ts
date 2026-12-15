// The headers that let the Pagefold app read an answer.
//
// One origin may be named, such as https://pagefold-23p.pages.dev. When it is, any
// other origin gets `null` and the browser refuses the answer. With no name,
// any origin may call, which is how a local build works.
//
// Credentials are allowed, because the session cookie travels with the call.

export function corsHeaders(request: Request, allowedOrigin: string): Record<string, string> {
  const asked = request.headers.get("origin") ?? "";
  const allowed = allowedOrigin.trim();
  const origin = allowed && asked !== allowed ? "null" : asked || "*";
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
    "access-control-allow-headers": "accept, authorization, content-type, x-pagefold-token",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}
