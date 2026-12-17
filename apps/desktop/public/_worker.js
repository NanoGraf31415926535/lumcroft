// The Pages worker (advanced mode).
//
// Static files stay in Cloudflare Pages. Anything under `/api/...` goes to the
// shelf Worker on the same path without `/api`, so the page talks to its own
// origin and the session cookie is first party. Cookie in, Set-Cookie back.
//
// `/b/<CODE>` is the public share link. The worker asks the shelf Worker for
// the published book, then puts the book's title, Open Graph and Twitter tags
// into the app HTML so link previews show the book. Unknown or unpublished
// codes get the app HTML with a 404 and noindex.

const WORKER = "https://pagefold-fetch.artemsakhnyuk33.workers.dev";
const SHARE_CODE = /^[A-HJ-KM-NP-Z2-9]{6}$/;
const SHARE_PATH = /^\/b(?:\/([^/]*))?\/?$/;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function shareCodeOf(pathname) {
  const match = SHARE_PATH.exec(pathname);
  if (!match) {
    return null;
  }
  try {
    return decodeURIComponent(match[1] ?? "").trim().toUpperCase();
  } catch {
    return "";
  }
}

function plainText(value, max) {
  if (typeof value !== "string") {
    return "";
  }
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length <= max) {
    return text;
  }
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function absoluteUrl(value, origin) {
  try {
    return new URL(value, origin).toString();
  } catch {
    return new URL("/social.png", origin).toString();
  }
}

function shareDescription(book) {
  const description = plainText(book.description, 240);
  if (description) {
    return description;
  }
  const title = plainText(book.title, 120) || "A book";
  const author = plainText(book.author, 120);
  return author ? `${title} by ${author} on Pagefold.` : `${title} on Pagefold.`;
}

function shareMeta(book, code, origin) {
  const title = plainText(book.title, 200) || "Book";
  const author = plainText(book.author, 200) || "Pagefold publisher";
  const description = shareDescription(book);
  const cover = book.cover_url
    ? absoluteUrl(book.cover_url, origin)
    : new URL("/social.png", origin).toString();
  const canonical = `${origin}/b/${code}`;
  const tags = [
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta property="og:site_name" content="Pagefold" />`,
    `<meta property="og:type" content="book" />`,
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    `<meta property="og:image" content="${escapeHtml(cover)}" />`,
    `<meta property="og:image:alt" content="${escapeHtml(`Cover of ${title}`)}" />`,
    `<meta property="book:author" content="${escapeHtml(author)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(cover)}" />`,
  ];
  return { title, tags };
}

function notFoundMeta(url, code) {
  const title = "Book not found - Pagefold";
  const description =
    "This share link does not point to a published book. Check the code or visit the Pagefold store.";
  const canonical = `${url.origin}/b/${code}`;
  const image = new URL("/social.png", url.origin).toString();
  const tags = [
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<meta name="robots" content="noindex" />`,
    `<meta property="og:site_name" content="Pagefold" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="twitter:title" content="${escapeHtml(title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
  ];
  return { title, tags };
}

function withHead(html, title, tags) {
  let out = String(html ?? "");
  // Remove the app's default title and preview tags before adding the book's.
  out = out.replace(/<title[^>]*>[\s\S]*?<\/title>/i, "");
  out = out.replace(
    /<meta\s+(?:property|name)="(?:og:[^"]+|twitter:[^"]+|description|robots)"[^>]*>\s*/gi,
    "",
  );
  out = out.replace(/<link\s+rel="canonical"[^>]*>\s*/gi, "");
  const titleTag = `<title>${escapeHtml(title)}</title>`;
  if (/<head[^>]*>/i.test(out)) {
    out = out.replace(/<head[^>]*>/i, (match) => `${match}\n    ${titleTag}`);
  } else {
    out = `${titleTag}\n${out}`;
  }
  const block = tags.join("\n    ");
  if (/<\/head>/i.test(out)) {
    out = out.replace(/<\/head>/i, `    ${block}\n  </head>`);
  } else {
    out = `${block}\n${out}`;
  }
  return out;
}

async function fetchShareBook(code) {
  try {
    const response = await fetch(`${WORKER}/v1/share/${encodeURIComponent(code)}`, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      return null;
    }
    const data = await response.json();
    return data && data.book && typeof data.book === "object" ? data.book : null;
  } catch {
    return null;
  }
}

async function serveShare(request, env, url, code) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { allow: "GET, HEAD" },
    });
  }
  const isHead = request.method === "HEAD";
  let template = "";
  try {
    const response = await env.ASSETS.fetch(
      new Request(new URL("/index.html", url).toString(), {
        method: "GET",
        headers: { accept: "text/html" },
      }),
    );
    if (response && response.ok) {
      template = await response.text();
    }
  } catch {
    template = "";
  }
  if (!template) {
    template = '<!doctype html><html lang="en"><head><meta charset="utf-8" /></head><body><div id="app"></div></body></html>';
  }
  const book = code && SHARE_CODE.test(code) ? await fetchShareBook(code) : null;
  if (!book) {
    const meta = notFoundMeta(url, code);
    const body = withHead(template, meta.title, meta.tags);
    return new Response(isHead ? null : body, {
      status: 404,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex",
      },
    });
  }
  const meta = shareMeta(book, code, url.origin);
  const body = withHead(template, meta.title, meta.tags);
  return new Response(isHead ? null : body, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=0, must-revalidate",
      "x-content-type-options": "nosniff",
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const shareCode = shareCodeOf(url.pathname);
    if (shareCode !== null) {
      return serveShare(request, env, url, shareCode);
    }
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
