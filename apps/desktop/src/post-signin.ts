// Where a visitor goes after signing in, and the safe way back to a page.
//
// Every sign in path lands in the signed in app shell, on the library page by
// default. A link may ask to return to an app route, such as a public share
// book `/b/<CODE>`, with `?next=`. The legacy shelf and sign in pages are never
// a return target, and neither is another site.

/// The app page a reader sees after signing in.
export const APP_LIBRARY_PATH = "/?page=library";

const APP_ORIGIN = "https://pagefold-23p.pages.dev";

/// A same site path that is safe to return to, or null.
export function safeNextPath(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const value = raw.trim();
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(value, APP_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== APP_ORIGIN) {
    return null;
  }
  const path = url.pathname.toLowerCase();
  if (
    path === "/shelf.html" ||
    path === "/shelf" ||
    path === "/signin.html" ||
    path === "/signin"
  ) {
    return null;
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

/// The destination of the sign in page, read from its `next` parameter.
export function postSignInTarget(search: string): string {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return safeNextPath(params.get("next")) ?? APP_LIBRARY_PATH;
}

/// A link to the sign in page, with an optional create mode and return path.
export function signInHref(options: { create?: boolean; next?: string } = {}): string {
  const params = new URLSearchParams();
  if (options.create) {
    params.set("create", "1");
  }
  const next = safeNextPath(options.next);
  if (next) {
    params.set("next", next);
  }
  const query = params.toString();
  return query ? `/signin.html?${query}` : "/signin.html";
}
