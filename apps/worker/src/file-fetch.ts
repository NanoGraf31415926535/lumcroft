// Book file downloads for the browser: Project Gutenberg and Internet Archive.
//
// Those sites do not send the CORS headers a page needs, so the browser asks
// this Worker for the bytes. The Worker takes only an https URL on a short
// allowlist of book sites, follows redirects only to the same allowlist, caps
// the size, stops after a timeout and answers with the real content type.

import { visitorId } from "./client-ip.ts";
import type { Db } from "./db.ts";
import { allowDaily, allowVisitor, positive } from "./limits.ts";
import type { LimitEnv } from "./limits.ts";

/// The largest book file this Worker returns, in bytes.
export const MAX_BOOK_BYTES = 64 * 1024 * 1024;
const DAY_MS = 86_400_000;
/// How long one book download may take, tail included.
export const FILE_TIMEOUT_MS = 30_000;
/// How many redirects one download may follow.
export const MAX_FILE_REDIRECTS = 5;

/// The domains the browser may download books from.
export const BOOK_DOMAINS = ["gutenberg.org", "gutenberg.net.au", "archive.org"];

/// A refusal with a status and a plain sentence.
export class FileFetchError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface FileFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
}

/// True when a host is one of the book sites or a download host under it.
export function allowedBookHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  return BOOK_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/// The URL to read, when it is an https address on the allowlist.
export function allowedBookUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") {
    return null;
  }
  if (url.username || url.password) {
    return null;
  }
  if (url.port && url.port !== "443") {
    return null;
  }
  if (!allowedBookHost(url.hostname)) {
    return null;
  }
  return url;
}

/// The content type of a book file, preferring the real type the site sent
/// and falling back to the ending of the final address.
export function bookContentType(
  finalUrl: URL,
  upstream: string | null,
  disposition: string | null = null,
): string {
  const stated = (upstream ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const generic =
    !stated ||
    stated === "application/octet-stream" ||
    stated === "binary/octet-stream" ||
    stated === "text/plain";
  if (!generic) {
    return stated;
  }
  const name = `${safeDecode(finalUrl.pathname)} ${disposition ?? ""}`;
  if (/\.epub(?:$|[?#\s])/i.test(name)) {
    return "application/epub+zip";
  }
  if (/\.pdf(?:$|[?#\s])/i.test(name)) {
    return "application/pdf";
  }
  return stated || "application/octet-stream";
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new FileFetchError(413, "That book is too large to download in the browser.");
    }
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new FileFetchError(413, "That book is too large to download in the browser.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/// Download one allowed book file, checking every redirect hop.
export async function fetchBookFile(
  raw: string,
  options: FileFetchOptions = {},
  signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; contentType: string; url: string }> {
  const start = allowedBookUrl(raw);
  if (!start) {
    throw new FileFetchError(
      400,
      "The fetch service downloads only https book files from Project Gutenberg or the Internet Archive.",
    );
  }
  const maxBytes = options.maxBytes ?? MAX_BOOK_BYTES;
  const timeoutMs = options.timeoutMs ?? FILE_TIMEOUT_MS;
  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  }
  let current = start;
  try {
    for (let hop = 0; hop <= MAX_FILE_REDIRECTS; hop += 1) {
      const response = await doFetch(current.href, {
        method: "GET",
        redirect: "manual",
        headers: {
          accept: "application/epub+zip,application/pdf,application/octet-stream,*/*;q=0.8",
        },
        signal: controller.signal,
      });
      if (isRedirect(response.status)) {
        const location = response.headers.get("location");
        await response.body?.cancel().catch(() => undefined);
        if (!location) {
          throw new FileFetchError(502, "The book source sent a redirect with no address.");
        }
        if (hop === MAX_FILE_REDIRECTS) {
          throw new FileFetchError(502, "The book source redirects too many times, so it was not read.");
        }
        const next = allowedBookUrl(new URL(location, current).href);
        if (!next) {
          throw new FileFetchError(
            400,
            "The book source redirected to an address outside the Project Gutenberg and Internet Archive sites.",
          );
        }
        current = next;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new FileFetchError(
          502,
          `The book source answered ${response.status}. Try again, or open the file from your computer.`,
        );
      }
      const stated = Number(response.headers.get("content-length") ?? "0");
      if (Number.isFinite(stated) && stated > maxBytes) {
        await response.body?.cancel().catch(() => undefined);
        throw new FileFetchError(413, "That book is too large to download in the browser.");
      }
      const bytes = await readCapped(response, maxBytes);
      if (bytes.byteLength === 0) {
        throw new FileFetchError(502, "The book source sent an empty file.");
      }
      if (bytes.byteLength > maxBytes) {
        throw new FileFetchError(413, "That book is too large to download in the browser.");
      }
      return {
        bytes,
        contentType: bookContentType(
          current,
          response.headers.get("content-type"),
          response.headers.get("content-disposition"),
        ),
        url: current.href,
      };
    }
    throw new FileFetchError(502, "The book source redirects too many times, so it was not read.");
  } catch (error) {
    if (error instanceof FileFetchError) {
      throw error;
    }
    if (controller.signal.aborted) {
      throw new FileFetchError(504, "The book source took too long to answer, so the file was not read.");
    }
    throw new FileFetchError(
      502,
      "The book source could not be reached. Check your connection and try again.",
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

async function remainingBytes(
  visitor: string,
  env: LimitEnv,
  open: () => Promise<Db>,
): Promise<number | null> {
  try {
    const db = await open();
    const dayStart = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    const rows = await db.run(null, [
      {
        text: "select bytes from pagefold_fetch_bytes where bucket = $1 and window_start = $2",
        values: [`file:visitor:${visitor}`, dayStart],
      },
      {
        text: "select bytes from pagefold_fetch_bytes where bucket = $1 and window_start = $2",
        values: ["file:day", dayStart],
      },
    ]);
    const visitorUsed = Number(rows[0]?.[0]?.bytes ?? 0);
    const globalUsed = Number(rows[1]?.[0]?.bytes ?? 0);
    const visitorCap = positive(env.FILE_BYTES_PER_DAY, 256 * 1024 * 1024);
    const globalCap = positive(env.FILE_BYTES_DAILY_CAP, 4 * 1024 * 1024 * 1024);
    return Math.min(visitorCap - visitorUsed, globalCap - globalUsed);
  } catch {
    return null;
  }
}

async function chargeBytes(
  visitor: string,
  bytes: number,
  open: () => Promise<Db>,
): Promise<void> {
  if (bytes <= 0) {
    return;
  }
  try {
    const db = await open();
    const dayStart = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    await db.run(null, [
      {
        text: `insert into pagefold_fetch_bytes (bucket, window_start, bytes) values ($1, $2, $3)
               on conflict (bucket, window_start) do update set bytes = pagefold_fetch_bytes.bytes + excluded.bytes`,
        values: [`file:visitor:${visitor}`, dayStart, bytes],
      },
      {
        text: `insert into pagefold_fetch_bytes (bucket, window_start, bytes) values ($1, $2, $3)
               on conflict (bucket, window_start) do update set bytes = pagefold_fetch_bytes.bytes + excluded.bytes`,
        values: ["file:day", dayStart, bytes],
      },
      {
        text: "delete from pagefold_fetch_bytes where window_start < $1",
        values: [dayStart - 2 * DAY_MS],
      },
    ]);
  } catch {
    // Byte accounting waits for its table; the request is not failed for it.
  }
}

/// The `/v1/fetch` route: return one allowed book file with CORS headers.
export async function handleFileFetch(
  request: Request,
  cors: Record<string, string>,
  options: FileFetchOptions = {},
  env: LimitEnv = {},
  open?: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "GET") {
    return fileText(405, "Book files are downloaded with GET.", cors);
  }
  const asked = new URL(request.url).searchParams.get("url") ?? "";
  if (!asked.trim()) {
    return fileText(400, "Add a book address: /v1/fetch?url=https://www.gutenberg.org/...", cors);
  }
  const dbOpen = open ?? (async () => {
    throw new Error("No database for the book download limits.");
  });
  if (
    !(await allowVisitor(
      request,
      env,
      "file",
      positive(env.FILE_RATE_PER_MINUTE, 30),
      positive(env.FILE_RATE_PER_HOUR, 300),
      dbOpen,
    ))
  ) {
    return fileText(429, "Too many book downloads. Try again in a few minutes.", cors);
  }
  if (!(await allowDaily("file", positive(env.FILE_DAILY_CAP, 1000), dbOpen))) {
    return fileText(429, "Book downloads have reached their limit for today. Try again tomorrow.", cors);
  }
  const visitor = visitorId(request, env);
  const remaining = await remainingBytes(visitor, env, dbOpen);
  if (remaining !== null && remaining <= 0) {
    return fileText(429, "Book downloads have reached their byte limit for today. Try again tomorrow.", cors);
  }
  const bounded: FileFetchOptions =
    remaining === null
      ? options
      : { ...options, maxBytes: Math.min(options.maxBytes ?? MAX_BOOK_BYTES, remaining) };
  try {
    const file = await fetchBookFile(asked, bounded, request.signal);
    if (remaining !== null) {
      await chargeBytes(visitor, file.bytes.byteLength, dbOpen);
    }
    const body = new ArrayBuffer(file.bytes.byteLength);
    new Uint8Array(body).set(file.bytes);
    return new Response(body, {
      status: 200,
      headers: {
        ...cors,
        "content-type": file.contentType,
        "content-length": String(file.bytes.byteLength),
        "cache-control": "public, max-age=3600",
      },
    });
  } catch (error) {
    if (error instanceof FileFetchError) {
      return fileText(error.status, error.message, cors);
    }
    return fileText(502, "The book source could not be reached. Try again in a moment.", cors);
  }
}

function fileText(status: number, message: string, cors: Record<string, string>): Response {
  return new Response(message, {
    status,
    headers: {
      ...cors,
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
