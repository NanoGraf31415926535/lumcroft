// The Pages worker (advanced mode).
//
// Static files stay in Cloudflare Pages. Anything under `/api/...` goes to the
// shelf Worker on the same path without `/api`, so the page talks to its own
// origin and the session cookie is first party. Cookie in, Set-Cookie back.

const WORKER = "https://pagefold-fetch.artemsakhnyuk33.workers.dev";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Pages answers 308 when a page is asked for at its .html address. Serve
    // the page itself there, so /signin.html and /shelf.html are 200 HTML.
    if (
      (request.method === "GET" || request.method === "HEAD") &&
      url.pathname.endsWith(".html") &&
      url.pathname !== "/404.html"
    ) {
      const inner = new URL(url.toString());
      inner.pathname = url.pathname.slice(0, -5) || "/";
      return env.ASSETS.fetch(new Request(inner.toString(), request));
    }
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      // Only this site may call the shelf through this proxy. A browser on
      // another origin sends its own Origin and is refused before the cookie
      // ever reaches the Worker.
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin) {
        return new Response(
          JSON.stringify({ error: "This page cannot reach the shelf." }),
          {
            status: 403,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "no-store",
            },
          },
        );
      }
      const path = url.pathname.slice(4) || "/";
      const target = new URL(path, WORKER);
      target.search = url.search;
      const headers = new Headers(request.headers);
      headers.delete("host");
      // The Worker sees this site as the origin, whatever domain the Pages
      // project answers on, and keeps one rate limit bucket per site.
      headers.set("origin", url.origin);
      const hasBody = request.method !== "GET" && request.method !== "HEAD";
      try {
        return await fetch(target.toString(), {
          method: request.method,
          headers,
          body: hasBody ? request.body : undefined,
          redirect: "manual",
        });
      } catch {
        return new Response(
          JSON.stringify({ error: "Pagefold cannot be reached. Try again in a moment." }),
          {
            status: 502,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "no-store",
            },
          },
        );
      }
    }
    return env.ASSETS.fetch(request);
  },
};
