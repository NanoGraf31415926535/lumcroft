# Pagefold page fetching Worker

This Worker fetches one web page and returns it as the document that Pagefold
opens. It is the browser side of the reader that the desktop app already has:
the same limits, the same blocks, and no browser window of its own.

Nothing is deployed. The app has no address of a deployed Worker in it, so the
Read link feature says plainly that page fetching is not set up in this build.

## What it does

- Reads `GET /?url=https://example.com/article`, or a bare site name, which is
  read as `https://`.
- Refuses anything that is not http or https.
- Refuses the local machine and the local network: `localhost`, names ending in
  `.localhost`, `.local`, `.internal`, `.home.arpa`, and the address ranges
  0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16,
  172.16.0.0/12, 192.0.0.0/24, 192.168.0.0/16, 198.18.0.0/15, 240.0.0.0/4,
  ::1, fc00::/7 and fe80::/10, including an IPv4 address inside an IPv6 one.
- Follows at most 5 redirects, and checks every hop with the same rules.
- Keeps at most 64 MB of the answer, 8 MB of text, and 20 seconds of waiting.
- Reads the article in one pass: title, headings, paragraphs, lists, quotes and
  dividers. Menus, share bars, comment sections, related links, cookie banners
  and other furniture are left out. There are no images and no styling; the
  blocks carry plain words.
- Returns JSON in the document model of `pagefold-core`: `schema_version`,
  `metadata` and `chapters`.
- Returns a short plain sentence with status 400, 403, 413, 502 or 504 when a
  page cannot be read. The app shows that sentence as it is.

## Answer shape

```json
{
  "schema_version": 2,
  "metadata": {
    "title": "The article title",
    "author": "example.com",
    "language": "en",
    "source": { "kind": "url", "url": "https://example.com/article" },
    "cover": null,
    "fetched_at": 1767225600,
    "read_via": "fetch service"
  },
  "chapters": [
    {
      "title": "The article title",
      "blocks": [
        { "type": "heading", "level": 1, "content": { "text": "The article title", "spans": [] } },
        { "type": "paragraph", "content": { "text": "The first words.", "spans": [] } }
      ]
    }
  ]
}
```

## Limits and one thing it cannot do

A Worker has no DNS lookup before `fetch`, so a site name is checked by its
name and its IP literal only. A name that resolves to a private address is not
caught here. Run this Worker only for pages a reader asked for, and do not make
it open to the public web.

The free plan gives 100,000 requests a day, 10 ms of CPU for each request,
128 MB of memory, 50 subrequests and a 64 MiB bundle. A page fetch uses almost
no CPU, because the waiting is network time, not CPU time.

## Local development

From `apps/worker`:

```sh
npm install
npx wrangler dev
```

The Worker then answers at `http://127.0.0.1:8787`. A local check:

```sh
curl "http://127.0.0.1:8787/?url=https://example.com/article"
```

A type check of the source, with the TypeScript of the desktop app:

```sh
apps/desktop/node_modules/.bin/tsc --noEmit -p apps/worker
```

## Deploy

From `apps/worker`:

```sh
npx wrangler login
npx wrangler deploy
```

`wrangler deploy` prints the address, such as
`https://pagefold-fetch.<your-name>.workers.dev`. Put that address in the web
build as `VITE_PAGEFOLD_FETCH_URL`, with no trailing slash:

```sh
VITE_PAGEFOLD_FETCH_URL=https://pagefold-fetch.<your-name>.workers.dev npm run build:web
```

There is no route and no custom domain in `wrangler.toml`, so the Worker is
reached by that address only.

## The shared secret

The token is optional. When `PAGEFOLD_FETCH_TOKEN` is set, every request must
send it in the `x-pagefold-token` header, and a request without it gets 403.

```sh
npx wrangler secret put PAGEFOLD_FETCH_TOKEN
```

The web build does not send this header today, so leave the token unset unless
you add the header to `apps/desktop/src/platform/web-api.ts` at the same time.

To allow only the app origin to call the Worker, set a plain value in
`wrangler.toml`:

```toml
[vars]
PAGEFOLD_ALLOWED_ORIGIN = "https://pagefold.pages.dev"
```

Without it, any origin may call the Worker.

## What the app does when no address is set

`VITE_PAGEFOLD_FETCH_URL` empty means the Read link feature is off. The reader
says: "Page fetching is not set up in this build. Open a book from the Store or
from a file. The deploy notes in docs/web-deploy.md show how to add the fetch
service." Books, the store, the file picker and read aloud do not use this
Worker, so the rest of the app works without it.
