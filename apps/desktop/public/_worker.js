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
const AUTHOR_PATH = /^\/authors\/([^/]+)\/?$/;
const BOOK_PATH = /^\/books\/([^/]+)\/?$/;
const FUNBASE_PATH = /^\/f\/([^/]+)\/?$/;

// The same security headers the Pages project sends from _headers. Share pages
// are built here by the worker, so they carry the headers themselves.
const SECURITY_CSP =
  "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self' https://formspree.io; script-src 'self' 'wasm-unsafe-eval' https://www.googletagmanager.com https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: https://www.google-analytics.com https://www.googletagmanager.com; font-src 'self'; connect-src 'self' https://standardebooks.org https://pagefold-fetch.artemsakhnyuk33.workers.dev https://clients5.google.com https://www.google-analytics.com https://region1.google-analytics.com https://www.googletagmanager.com https://formspree.io https://api.dictionaryapi.dev; frame-src https://challenges.cloudflare.com; manifest-src 'self'; worker-src 'self' blob:; upgrade-insecure-requests";
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "content-security-policy": SECURITY_CSP,
  "strict-transport-security": "max-age=31536000; includeSubDomains",
};

function refuse(status, message, extraHeaders = {}) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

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
  return author ? `${title} by ${author} on Lumcroft.` : `${title} on Lumcroft.`;
}

function shareMeta(book, code, origin) {
  const title = plainText(book.title, 200) || "Book";
  const author = plainText(book.author, 200) || "Lumcroft publisher";
  const description = shareDescription(book);
  const cover = book.cover_url
    ? absoluteUrl(book.cover_url, origin)
    : new URL("/social.png", origin).toString();
  const canonical = `${origin}/b/${code}`;
  const tags = [
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta property="og:site_name" content="Lumcroft" />`,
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
  const title = "Book not found - Lumcroft";
  const description =
    "This share link does not point to a published book. Check the code or visit the Lumcroft store.";
  const canonical = `${url.origin}/b/${code}`;
  const image = new URL("/social.png", url.origin).toString();
  const tags = [
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<meta name="robots" content="noindex" />`,
    `<meta property="og:site_name" content="Lumcroft" />`,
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
        ...SECURITY_HEADERS,
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-robots-tag": "noindex",
      },
    });
  }
  const meta = shareMeta(book, code, url.origin);
  const body = withHead(template, meta.title, meta.tags);
  return new Response(isHead ? null : body, {
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=0, must-revalidate",
    },
  });
}

function slugOfPath(pathname, pattern) {
  const match = pattern.exec(pathname);
  if (!match) {
    return null;
  }
  try {
    const slug = decodeURIComponent(match[1] ?? "").trim().toLowerCase();
    return /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(slug) && !slug.includes("--") ? slug : "";
  } catch {
    return "";
  }
}

async function fetchJson(url) {
  try {
    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (!response.ok) {
      return null;
    }
    return await response.json();
  } catch {
    return null;
  }
}

function genericNotFoundMeta(url, kind, slug) {
  const isAuthor = kind === "author";
  const isFanbase = kind === "fanbase";
  const title = isFanbase
    ? "Fanbase not found - Lumcroft"
    : isAuthor
      ? "Author not found - Lumcroft"
      : "Book not found - Lumcroft";
  const description = isFanbase
    ? "This fanbase does not exist, or the author has not opened one yet."
    : isAuthor
      ? "This author page does not exist, or the author has hidden their page."
      : "This book is not published in the Lumcroft store. Check the address or browse the store.";
  const canonical = `${url.origin}/${isFanbase ? "f" : isAuthor ? "authors" : "books"}/${encodeURIComponent(slug)}`;
  const image = new URL("/social.png", url.origin).toString();
  const tags = [
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<meta name="robots" content="noindex" />`,
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta property="og:site_name" content="Lumcroft" />`,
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

function authorMeta(author, books, slug, origin) {
  const name = plainText(author.display_name, 120) || "Author";
  const title = `${name} - Lumcroft`;
  const bio = plainText(author.bio, 240);
  const count = Array.isArray(books) ? books.length : 0;
  const description = bio || `${name} on Lumcroft. ${count === 1 ? "One published book." : `${String(count)} published books.`}`;
  const firstCover = Array.isArray(books) ? books.find((book) => book && book.cover_url) : null;
  const image = firstCover ? absoluteUrl(firstCover.cover_url, origin) : new URL("/social.png", origin).toString();
  const canonical = `${origin}/authors/${encodeURIComponent(slug)}`;
  const tags = [
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta property="og:site_name" content="Lumcroft" />`,
    `<meta property="og:type" content="profile" />`,
    `<meta property="og:title" content="${escapeHtml(name)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    `<meta property="og:image:alt" content="${escapeHtml(`Books by ${name}`)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(name)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
  ];
  return { title, tags };
}

function fanbaseMeta(fanbase, author, origin) {
  const slug = plainText(fanbase.slug, 80);
  const name = plainText(fanbase.name, 120) || "Fanbase";
  const authorName = author ? plainText(author.display_name, 120) : "";
  const description =
    plainText(fanbase.description, 240) ||
    `${name} is an author fanbase on Lumcroft.${authorName ? ` Posts by ${authorName}.` : ""}`;
  const canonical = `${origin}/f/${encodeURIComponent(slug)}`;
  const image = new URL("/social.png", origin).toString();
  const tags = [
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta property="og:site_name" content="Lumcroft" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escapeHtml(name)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="twitter:title" content="${escapeHtml(name)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
  ];
  return { title: `${name} - Lumcroft`, tags };
}

function bookPageMeta(book, slug, origin) {
  const title = plainText(book.title, 200) || "Book";
  const author = plainText(book.author, 200) || "Lumcroft author";
  const description = shareDescription(book);
  const cover = book.cover_url
    ? absoluteUrl(book.cover_url, origin)
    : new URL("/social.png", origin).toString();
  const canonical = `${origin}/books/${encodeURIComponent(slug)}`;
  const tags = [
    `<meta name="description" content="${escapeHtml(description)}" />`,
    `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta property="og:site_name" content="Lumcroft" />`,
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
  return { title: `${title} by ${author} - Lumcroft`, tags };
}

async function assetTemplate(url, env, path) {
  try {
    const response = await env.ASSETS.fetch(
      new Request(new URL(path, url).toString(), {
        method: "GET",
        headers: { accept: "text/html" },
      }),
    );
    if (response && response.ok) {
      return await response.text();
    }
  } catch {
    // fall through to the plain shell
  }
  return '<!doctype html><html lang="en"><head><meta charset="utf-8" /></head><body><div id="app"></div></body></html>';
}

async function servePublicMeta(request, env, url, kind, slug) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { allow: "GET, HEAD" },
    });
  }
  const isHead = request.method === "HEAD";
  const template = await assetTemplate(
    url,
    env,
    kind === "author" ? "/author.html" : kind === "fanbase" ? "/funbase.html" : "/book.html",
  );
  let meta = null;
  if (slug) {
    const encoded = encodeURIComponent(slug);
    if (kind === "fanbase") {
      const fanbaseData = await fetchJson(`${WORKER}/v1/funbase/public/${encoded}`);
      const fanbase = fanbaseData && fanbaseData.fanbase && typeof fanbaseData.fanbase === "object" ? fanbaseData.fanbase : null;
      const author = fanbaseData && fanbaseData.author && typeof fanbaseData.author === "object" ? fanbaseData.author : null;
      if (fanbase) {
        meta = fanbaseMeta(fanbase, author, url.origin);
      }
    } else if (kind === "author") {
      const authorData = await fetchJson(`${WORKER}/v1/authors/${encoded}`);
      const author = authorData && authorData.author && typeof authorData.author === "object" ? authorData.author : null;
      if (author) {
        const booksData = await fetchJson(`${WORKER}/v1/authors/${encoded}/books`);
        const books = booksData && Array.isArray(booksData.books) ? booksData.books : [];
        meta = authorMeta(author, books, slug, url.origin);
      }
    } else {
      const bookData = await fetchJson(`${WORKER}/v1/books/${encoded}`);
      const book = bookData && bookData.book && typeof bookData.book === "object" ? bookData.book : null;
      if (book) {
        meta = bookPageMeta(book, slug, url.origin);
      }
    }
  }
  if (!meta) {
    const missing = genericNotFoundMeta(url, kind, slug || "unknown");
    const body = withHead(template, missing.title, missing.tags);
    return new Response(isHead ? null : body, {
      status: 404,
      headers: {
        ...SECURITY_HEADERS,
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-robots-tag": "noindex",
      },
    });
  }
  const body = withHead(template, meta.title, meta.tags);
  return new Response(isHead ? null : body, {
    status: 200,
    headers: {
      ...SECURITY_HEADERS,
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=0, must-revalidate",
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
    const authorSlug = slugOfPath(url.pathname, AUTHOR_PATH);
    if (authorSlug !== null) {
      return servePublicMeta(request, env, url, "author", authorSlug);
    }
    const bookSlug = slugOfPath(url.pathname, BOOK_PATH);
    if (bookSlug !== null) {
      return servePublicMeta(request, env, url, "book", bookSlug);
    }
    const fanbaseSlug = slugOfPath(url.pathname, FUNBASE_PATH);
    if (fanbaseSlug !== null) {
      return servePublicMeta(request, env, url, "fanbase", fanbaseSlug);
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
        return refuse(403, "This page cannot reach the shelf.");
      }
      // The target is a fixed Worker origin. Only real service paths are
      // accepted, and the path is checked before it is joined to the origin,
      // so `/api//other.example/...` can never become another host.
      const raw = url.pathname.slice(4);
      if (
        raw.includes("\\") ||
        raw.includes("//") ||
        /%2f|%5c/i.test(raw) ||
        raw.split("/").some((part) => part === "." || part === "..") ||
        (raw !== "/health" && !raw.startsWith("/v1/"))
      ) {
        return refuse(404, "There is no such Lumcroft service address.");
      }
      const base = new URL(WORKER);
      let target;
      try {
        target = new URL(raw, base);
      } catch {
        return refuse(404, "There is no such Lumcroft service address.");
      }
      if (
        target.origin !== base.origin ||
        (target.pathname !== "/health" && !target.pathname.startsWith("/v1/"))
      ) {
        return refuse(404, "There is no such Lumcroft service address.");
      }
      target.search = url.search;
      const headers = new Headers(request.headers);
      headers.delete("host");
      // The Worker sees this site as the origin, whatever domain the Pages
      // project answers on.
      headers.set("origin", url.origin);
      // Pass the real client address to the Worker with a shared proof. Remove
      // any incoming copies first so a caller cannot choose another visitor's
      // rate-limit bucket.
      headers.delete("x-pagefold-client-ip");
      headers.delete("x-pagefold-proxy");
      const secret =
        typeof env?.PAGEFOLD_PROXY_SECRET === "string" ? env.PAGEFOLD_PROXY_SECRET.trim() : "";
      const clientIp = (request.headers.get("cf-connecting-ip") ?? "").trim();
      if (secret) {
        headers.set("x-pagefold-proxy", secret);
        if (clientIp) {
          headers.set("x-pagefold-client-ip", clientIp);
        }
      }
      const hasBody = request.method !== "GET" && request.method !== "HEAD";
      try {
        return await fetch(target.toString(), {
          method: request.method,
          headers,
          body: hasBody ? request.body : undefined,
          redirect: "manual",
        });
      } catch {
        return refuse(502, "Lumcroft cannot be reached. Try again in a moment.");
      }
    }
    return env.ASSETS.fetch(request);
  },
};
