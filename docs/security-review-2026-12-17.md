# Pagefold security review — 17 December 2026

**Scope.** Live site `https://pagefold-23p.pages.dev`, Worker `https://pagefold-fetch.artemsakhnyuk33.workers.dev`, the code on `main` at `4de30e9` (Pages worker, shelf Worker, desktop web app, migrations; the three store-copy commits after `568eb7f` do not touch the Worker, Pages worker or migrations) and Pagefold's own Neon data reached through the API. No Cloudflare, Neon, Stripe, GitHub or third-party platforms were attacked. No product code was changed.

**Method.** Black-box probing of the live service with `curl`, plus source review to confirm causes. Test accounts were created under `buffy.sec.*@example.com`, two test books were uploaded, and all test accounts and books were erased at the end (see the last section). Only my own accounts and the existing free live book were touched. No real payment was made and no large floods, uploads or emails were sent.

## Top 5

1. **Critical — `/api//<host>/...` turns the Pages proxy into an open proxy and forwards the Pagefold session cookie and `Authorization` header to any host.** A link to `/api//attacker.example/` sends the victim's `pagefold_session` cookie to the attacker. Fix first.
2. **High — The website path loses the client IP, so every website visitor shares one rate-limit bucket.** Any anonymous visitor can block all website signups for an hour with 5 requests, block all website logins with 30 failed logins, and block AI for all web users with 6 requests a minute. Direct Worker calls get a separate per-IP allowance, so the attacker can keep using the service.
3. **Medium — The `/b/<code>` share page is missing CSP, X-Frame-Options, Referrer-Policy and Permissions-Policy.** The full app shell can be framed (clickjacking) and has no CSP defence in depth. No XSS was found in the share metadata.
4. **Medium — Anonymous `/v1/translate`, `/v1/about`, `/v1/reader-talk` and `/v1/editions` calls spend third-party quota and grow Postgres caches with no account and no daily cap.** A direct Worker caller gets 2,000 translate requests an hour, each up to 2 MB of text.
5. **Medium — Account erasure cascades delete purchase and payout records.** A buyer deleting their account removes the publisher's sales history; a publisher deleting theirs removes paid books from buyers without refund records.

---

## Findings, ordered by severity

### Critical

#### C1. `/api//<host>/...` open proxy with cookie and Authorization forwarding

- **Where:** `apps/desktop/public/_worker.js` lines 232–270, especially 249–256.
- **How found:** Read the Pages worker proxy; noticed `new URL(path, WORKER)` with a path taken from the URL after `/api`; probed with an echo service and fake credentials.
- **Evidence:**

  Request (fake values only; no real session was sent to any third party):

  ```http
  GET /api//httpbin.org/headers HTTP/2
  Host: pagefold-23p.pages.dev
  Cookie: pagefold_session=PROOF-NOT-A-REAL-SESSION
  Authorization: Bearer PROOF-NOT-REAL-TOKEN
  ```

  Response body from `httpbin.org/headers` (excerpt):

  ```json
  {
    "headers": {
      "Authorization": "Bearer PROOF-NOT-REAL-TOKEN",
      "Cookie": "pagefold_session=PROOF-NOT-A-REAL-SESSION",
      "Host": "httpbin.org",
      "Origin": "https://pagefold-23p.pages.dev"
    }
  }
  ```

  Other probes:
  - `GET https://pagefold-23p.pages.dev/api//pagefold-23p.pages.dev/robots.txt` → 200, robots file returned.
  - `GET https://pagefold-23p.pages.dev/api//pagefold-fetch.artemsakhnyuk33.workers.dev/health` → 200, the Worker's health JSON returned.
  - `GET https://pagefold-23p.pages.dev/api//169.254.169.254/latest/meta-data/` → 403 (`error code: 1003`, Cloudflare refused the internal target). Internal metadata was not reached.
  - `GET /api//example.invalid/x` → 530.

- **Cause:** At lines 249–250, `url.pathname.slice(4)` for `/api//httpbin.org/headers` is `//httpbin.org/headers`. `new URL("//httpbin.org/headers", "https://pagefold-fetch...")` treats `//…` as a protocol-relative host, so the target becomes `https://httpbin.org/headers`. Lines 252–256 copy all request headers with `new Headers(request.headers)`, delete only `host`, and overwrite `Origin`; `Cookie` and `Authorization` are forwarded verbatim. The `Origin` check at lines 236–247 passes for top-level navigations because they send no `Origin` header.
- **Attacker gain:** Send a victim `https://pagefold-23p.pages.dev/api//attacker.example/`. A top-level GET navigation sends the `SameSite=Lax` session cookie, the Pagefold Pages worker forwards it to the attacker's host, and the attacker gets a valid 30-day `pagefold_session` token. The same path leaks a bearer token from API clients that send `Authorization` to the site proxy. It is also a general open proxy that returns arbitrary third-party content under the Pagefold domain (phishing, abuse of Cloudflare's egress IPs) for any method or body.
- **Suggested fix:** Never resolve a user-controlled path against `WORKER`. Allowlist exact API path prefixes (for example `/v1/...` routes the Worker actually serves) and build the target by appending the validated path to the fixed Worker origin; reject `//`, backslashes, encoded slashes and anything else; assert `target.origin === new URL(WORKER).origin` before fetching. Add a test that `/api//evil.example/x` is refused.

### High

#### H1. Client IP is lost through `/api`; all website visitors share one rate-limit bucket, allowing site-wide lockouts and limit bypass through the direct Worker

- **Where:** `apps/desktop/public/_worker.js` lines 249–256 (and the comment at 254–255); `apps/worker/src/auth.ts` lines 200–228, 419, 480–484, 614; `apps/worker/src/ai.ts` lines 123, 190–224, 296–305; `apps/worker/src/translate.ts` lines 142–151, 163–209, 902–908, 1149–1155; `apps/worker/src/book-page.ts` lines 289–295, 805–811; limits also in `apps/worker/wrangler.toml` (`AI_RATE_PER_MINUTE = 6`, `AI_RATE_PER_HOUR = 40`).
- **How found:** Noticed that AI requests via `/api` and direct Worker requests had separate counters, then tested registration, login and AI through both paths and checked the visitor-key fallbacks in code.
- **Evidence:**

  **Registration lockout** (fresh UTC hour, 01:08):
  - Five `POST https://pagefold-23p.pages.dev/api/v1/auth/register` requests with an existing own email and a valid password format → `200 {"ok":true,"message":"If that email is new, the account is ready. Sign in with your password."}` each.
  - Sixth request → `429 {"error":"Too many tries. Wait a few minutes and try again."}`
  - A request with `X-Forwarded-For: 203.0.113.99` → also `429`.
  - Direct `POST https://pagefold-fetch.artemsakhnyuk33.workers.dev/v1/auth/register` in the same minute → `200 {"ok":true,...}`.
  - The register limit is 5/hour per IP and is counted before the email lookup (`auth.ts` lines 419–426), so the counter was 5 from the website path alone.

  **Login lockout** (same UTC hour, 10 earlier failed website logins plus 20 at 01:09):
  - 30 failed `POST …/api/v1/auth/login` requests across three nonexistent emails (10 each) all returned `401 {"error":"That email and password do not match. Try again."}`.
  - The next website login for a fourth email → `429 {"error":"Too many tries. Wait a few minutes and try again."}`.
  - Direct `POST https://pagefold-fetch.artemsakhnyuk33.workers.dev/v1/auth/login` for a fifth email → `401` (its own per-IP bucket).
  - Limits: 10/hour per email and 30/hour per IP (`auth.ts` lines 480–484).

  **AI lockout** (01:07:02 UTC):
  - Six `POST https://pagefold-23p.pages.dev/api/v1/ai` with `{"task":"explain","text":""}` → `400 {"error":"Select some words first."}`; the seventh → `429 {"error":"You have asked the AI a lot in a short time. Try again in a few minutes."}`.
  - Requests with `X-Forwarded-For: 203.0.113.7` and `203.0.113.8` → still `429`.
  - Direct `POST https://pagefold-fetch.artemsakhnyuk33.workers.dev/v1/ai` in the same minute → `400` (fresh bucket).
  - The empty-text requests still count because `withinLimit` runs at `ai.ts` line 123 before the task text is checked.

  **Why it is shared:** When the Pages worker fetches the Worker, the Worker does not receive the client's IP headers. `auth.ts` `visitorOf` falls back to the literal `"unknown"` (lines 200–205), and `ai.ts`/`translate.ts` fall back to `site:<Origin>` (ai.ts 296–305, translate.ts 142–151). `_worker.js` overwrites `Origin` to `https://pagefold-23p.pages.dev` at line 256. So every request through the website uses `register:ip:unknown`, `login:ip:unknown`, and `site:https://pagefold-23p.pages.dev` (and `translate:…site:…`, etc.), while direct Worker callers get `ip:<client>`. The comment at `_worker.js` lines 254–255 says "keeps one rate limit bucket per site", which matches this behaviour.

- **Attacker gain:** No account is needed.
  - 5 signup attempts through the site block **all** website signups until the hour changes.
  - 30 failed logins through the site block **all** website logins (even valid ones) until the hour changes.
  - 6 empty AI requests per minute block AI for every website visitor for the rest of the minute; 40 requests (7 minutes at 6/min) block it for the rest of the hour. The global daily AI cap is 300 (`ai.ts` 197).
  - 120 requests per minute or 2,000 per hour block website translation for everyone; reader-talk (60/min, 600/hour), book descriptions (120/min, 1,200/hour) and edition counts (300/min, 3,000/hour) have the same shared-bucket problem.
  - The same person can avoid the lockout by calling the Worker directly, which gets a separate per-IP bucket. Normal website users cannot.

  During a public testing campaign this is likely to cause false "site is broken" reports and disputes from testers, and it is a cheap way to deny sign-in and AI for everyone.
- **Suggested fix:** Pass the real client IP from the Pages worker to the Worker in a header that clients cannot forge (delete any incoming copy of that header in `_worker.js`, then set it from the incoming `cf-connecting-ip`, and protect it with a shared secret known only to the Pages worker and the Worker), or serve the API on the Worker's own same-site hostname so the browser talks to it directly. Use `ip:<real IP>` as the visitor key; never use `site:<Origin>` for per-visitor limits and never put all visitors in `"unknown"`. Keep the site-wide daily cost caps separate from per-visitor limits. Add tests that two different client IPs get independent counters through `/api` and that the website and direct paths use the same per-IP key.

### Medium

#### M1. Share page `/b/<code>` is missing CSP, X-Frame-Options, Referrer-Policy and Permissions-Policy

- **Where:** `apps/desktop/public/_worker.js` lines 163–212 (`serveShare`; response headers at 193–200 and 205–211 contain only `content-type`, `cache-control`, `x-content-type-options`). The main pages get headers from `apps/desktop/public/_headers` lines 13–16.
- **How found:** Compared response headers of `/b/DNJPCS` and `/` with `curl -sSI`.
- **Evidence:**
  - `HEAD https://pagefold-23p.pages.dev/b/DNJPCS` → `200`, headers: `content-type: text/html; charset=utf-8`, `cache-control: public, max-age=0, must-revalidate`, `x-content-type-options: nosniff`. No CSP, no `X-Frame-Options`, no `Referrer-Policy`, no `Permissions-Policy`, no HSTS. The 404 share response is the same (plus `x-robots-tag`).
  - `HEAD https://pagefold-23p.pages.dev/` → CSP with `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`.
- **Attacker gain:** The full app HTML at the share link can be framed by any site (clickjacking of reader/sign-in UI). Missing CSP removes defence-in-depth for any future HTML injection. No XSS was found now: the share metadata is escaped with `escapeHtml`, and the app renders book titles with `textContent`.
- **Suggested fix:** Send the same headers as `_headers` on both share responses in `_worker.js` (CSP with `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`), or route share pages through a place where Pages applies `_headers`.

#### M2. Anonymous translation, book description, reader-talk and edition calls can burn third-party quota and fill Postgres caches without an account

- **Where:** `apps/worker/src/translate.ts` lines 92–93 (200 texts, 20,000 characters each), 213–221 (2 MB body), 697–718 (`keepTranslation` writes every new translation to `translations` with no cleanup), 723–840, 902–908 (translate 120/min, 2,000/hour), 1149–1155 (editions 300/min, 3,000/hour); `apps/worker/src/book-page.ts` lines 289–295 (book description 120/min, 1,200/hour) and 805–811 (reader-talk 60/min, 600/hour).
- **How found:** Source review, plus small live requests showing anonymous cache writes.
- **Evidence:**
  - `POST https://pagefold-fetch.artemsakhnyuk33.workers.dev/v1/translate` with `{"texts":["Hello world"],"source":"en","target":"fr"}` → `200 {"texts":["Bonjour le monde"],"detected":"en","cached":false,"hits":0,"total":1}`; the identical second call → `"cached":true,"hits":1`. No account was used.
  - `GET …/v1/about?title=We&author=Zamyatin` returned a description and `"cached":true` on the second call; `GET …/v1/editions` did the same with `"cached":true`.
  - These endpoints are unauthenticated (`api.ts` lines 70–83) and write `translations`, `book_about`, `reader_talk` and `edition_counts`. No rows are deleted, and there is no daily cap (unlike AI's 300/day global cap).
  - Through the direct Worker the per-IP allowance is 120 translate calls/minute and 2,000/hour; each request may carry up to 2 MB of JSON (up to 200 texts × 20,000 characters). Through `/api`, the same calls also hit the shared site bucket described in H1.
  - I did not stress-test this (no floods or large payloads); the limit figures are from code and the small calls above.
- **Attacker gain:** An unauthenticated script can use the direct Worker to make thousands of Google/MyMemory/Open Library/Wikipedia lookups per hour and create persistent Postgres rows, with no account and no daily spend ceiling. That burns upstream quota and Neon storage/IO. Via the site path, 120 requests a minute from one person also blocks translation for all web users (H1).
- **Suggested fix:** Require an account or add a global daily cap for anonymous translation/about/talk/editions; reduce the per-request total size; add TTL/size cleanup or a row cap for the caches; key per-visitor limits by the real IP (H1); add an overall spend circuit breaker.

#### M3. Account erasure cascades delete purchase records, sales history and paid books

- **Where:** `db/migrations/0013_publisher.sql` lines 134–136 (`pagefold_publisher_books.publisher_id` → `pagefold_users` on delete cascade), 175–179 (`pagefold_purchases` book, buyer and publisher FKs all `on delete cascade`), 203–207 (`pagefold_publisher_payouts.publisher_id` cascade), 216–219 (`pagefold_publisher_events.book_id` cascade); `apps/worker/src/api.ts` lines 201–220 (`eraseAccount` deletes the `pagefold_users` row at line 210).
- **How found:** Followed the `DELETE /v1/me` path into the schema. Live: erasing four own test accounts returned `200 {"shelf_erased":true,...}` and their test books disappeared via cascade (verified by 404s). No real payment was made, so the paid-purchase impact is from the schema and erasure code.
- **Attacker gain / impact:**
  - A **buyer** erasing their account deletes their paid `pagefold_purchases` rows. The publisher's past sales statements and the admin's purchase/refund history lose those sales, while Stripe still holds the money. This can be done after reading the book.
  - A **publisher** erasing their account deletes all their books; `pagefold_purchases.book_id` then cascades and deletes every purchase of those books. Buyers lose access to paid books without a refund, and nothing remains to show what was sold. Pending payout rows are deleted too.
  - A pending or unpublished book cannot be deleted through the book API (only draft/rejected, `publisher.ts` line 1154) but vanishes on account erasure.
- **Suggested fix:** Do not cascade financial records. Keep purchases and payouts as durable records with snapshots of title, amount, currency and publisher; use soft delete/disable for accounts and books or `on delete set null` on the FKs. Block publisher erasure while paid sales exist until settled/refunded, and keep a minimal accounting record for buyer erasure. Add an erasure test with a paid purchase.

### Low

#### L1. No HSTS header on the site or the Worker

- **Where:** `apps/desktop/public/_headers` (no `Strict-Transport-Security`) and Worker responses.
- **Evidence:** `HEAD https://pagefold-23p.pages.dev/` and `HEAD https://pagefold-fetch.artemsakhnyuk33.workers.dev/health` return no `Strict-Transport-Security` header.
- **Gain:** Low for the current `pages.dev`/`workers.dev` names, which may already be HSTS-preloaded; it matters for future custom domains. Fix: add `Strict-Transport-Security: max-age=31536000; includeSubDomains` to both.

#### L2. CORS returns `*` or `null` together with credentials

- **Where:** `apps/worker/src/http.ts` lines 9–18.
- **Evidence:** `GET /health` with `Origin: https://evil.example` → `access-control-allow-origin: null` and `access-control-allow-credentials: true`; a request with no `Origin` → `access-control-allow-origin: *` and credentials true; the allowed site origin is echoed normally.
- **Gain:** None found in current browsers: credentialed `*` is rejected, and `Origin: null` only comes from sandboxed contexts where the SameSite=Lax cookie is not sent on cross-site subresource requests. Fix: when the `Origin` is missing or not the allowlisted origin, do not send `Access-Control-Allow-Origin` or `Access-Control-Allow-Credentials` at all.

#### L3. Registration timing reveals whether an email exists (weak)

- **Where:** `apps/worker/src/auth.ts` lines 419–431: an existing email returns the generic 200 before `hashPassword`, while a new email runs the PBKDF2 hash.
- **Evidence:** Live registration timing: existing email ~0.336 s vs new email ~0.394 s. The responses are identical; the gap is small and noise-sensitive. Login timing was matched (~0.91 s vs ~0.93 s) and error texts are identical.
- **Gain:** A weak email-existence oracle; no password or private data. Fix: run the same hashing work on the existing-email path (or always hash before the lookup).

#### L4. Page fetch `/` has no rate limit or account requirement

- **Where:** `apps/worker/src/index.ts` lines 84–121 (route), 177–235 (`parseAddress`, `fetchPage`), 302+ (`checkPublic`). It is unauthenticated when `PAGEFOLD_FETCH_TOKEN` is unset (it returned 200 without a token), and there is no `allowVisitor`-style limit on this route.
- **Evidence:** `GET https://pagefold-fetch.artemsakhnyuk33.workers.dev/?url=https://pagefold-23p.pages.dev/help` → 200 parsed document. SSRF checks held: `127.0.0.1`, `localhost`, `169.254.169.254`, `[::1]`, `0x7f000001`, `2130706433`, `10.0.0.1`, `0`, `0177.0.0.1`, `file://` were refused (400/403); `127.0.0.1.nip.io`, `localtest.me` and `127.0.0.1.sslip.io` failed upstream (502/530); `[::ffff:127.0.0.1]` and `[::ffff:169.254.169.254]` failed upstream (502/403). `/v1/fetch` refused private/file URLs and `gutenberg.org.evil.example` (400) and allowed `https://www.gutenberg.org/` (200).
- **Gain:** Anonymous use of the Worker as an HTML fetch and text-extraction service (CPU, fetch time, Cloudflare egress), bounded to HTML, 20 s timeout, 64 MB response and 8 MB text. Fix: add a per-visitor and global limit on `/`, and consider requiring the app's token or site Origin for web calls.

#### L5. Malformed percent-encoding in a store book id returns 500

- **Where:** `apps/worker/src/publisher.ts` line 713 (`decodeURIComponent` on the matched id); the `URIError` is caught by the generic database error handler in `api.ts`.
- **Evidence:** `GET https://pagefold-23p.pages.dev/api/v1/store/books/%E0%A4%A` → `500 {"error":"The shelf database answered with an error. Try again."}`. A SQL-injection-style id (`%27%20OR%201%3D1--`) → 404.
- **Gain:** None beyond log noise and a confusing status. Fix: catch decoding errors and return 400 or 404.

---

## What could not be tested, and why

- **Approved paid books end to end.** I did not use or try to obtain admin access, so my test paid book could not be approved and left `pending`. I did not complete any real payment (per the rules). Gating for pending and draft books was tested live (outsider gets 404 on meta, preview, cover, content, file; owner gets 200; a non-buyer gets 403 when translating a locked book). The approved-paid branch was checked by code (`pagefold_publisher_access`, migration 0013 lines 421–451): owner, admin or paid buyer gets `full`, any other visitor gets `preview` for an approved paid book and `full` for an approved free book. The Stripe Checkout success page and real webhook happy path were not exercised.
- **Emailed sign-in code and password reset.** Mail is off: `/health` returns `"mail":"off"` and the code request returns 503. Brute force against the six-digit code, expiry and single-use behaviour were reviewed in code only (code is stored hashed, expires in 10 minutes, and verification shares `login:email` 10/hour; `auth.ts` line 614). No password reset route was found.
- **Hostile EPUB/PDF, zip-slip, XXE and reader parser exploits.** The server only checks the first bytes (`%PDF-` or ZIP magic) and stores the uploaded bytes; it does not parse the file. Client-side parsing happens in the browser reader on approved books, and I could not get a hostile test book approved. The existing `docs/security.md` covers the desktop parser review. Uploads with forged `status:"approved"` and `role:"admin"` fields were rejected (stored as draft; fields ignored).
- **Admin routes with an admin session and the admin UI.** Not tested with admin credentials (none used); unauthenticated access to `/v1/admin/*` returned 401 and reader/publisher sessions returned 403.
- **A second client IP.** I could not test from another network. The shared website bucket is shown by the fallback keys in code, the ignored `X-Forwarded-For` header through `/api`, and the separate direct-Worker bucket.
- **Stripe replay / amount mismatch with a real signed event.** Only forged webhooks were tested (rejected 400 with "The Stripe signature is not valid.", no purchase recorded). No Stripe platform testing and no real payments.
- **Volume abuse of translate/about/editions caches.** Not run, to avoid filling the database or flooding third-party services; the limits and cache writes above are from code plus one small live call each.
- **Cloudflare, Neon, GitHub, Stripe platforms and other users' data** were not targeted. No other user's information was read; the earlier test accounts were not touched.

## Checks that passed

- **Access control and IDOR:** Unauthenticated `/v1/me`, `/v1/shelf`, `/v1/stats`, `/v1/admin/*`, `/v1/publisher/*`, `/v1/books/x` and `/v1/nope`, and POSTs to checkout, publisher and admin routes → 401. Reader and publisher sessions on admin routes → 403; reader on publisher routes → 403; a publisher passing another publisher's `publisher_id` → 403. Pending and draft test books never appeared in the store list; an outsider got 404 on their store meta, preview, cover, content and file; the owner got 200; the other publisher got 404/409. Registration with `role:"admin"` → 400. Uploads with forged `status` were stored as draft.
- **Paid gating (tested for pending/locked and by code):** `translate` with a locked book id → 403 "Buy this book before translating its text." The reader-talk lookup for an unpublished book did not return its title in the response (200 with `allowed:true` and posts only; the ID is random and unguessable).
- **Auth and sessions:** Cookie is `HttpOnly; Secure; SameSite=Lax; Path=/` (30 days); only the SHA-256 hash of the session token is stored; a second login revokes the first session; logout revokes the session and the old cookie returns 401. Wrong password and unknown email both return 401 with identical text (~0.91 s vs ~0.93 s). Registering an existing email returns the same generic 200 as a new one. The sign-up rate limit stopped the 6th attempt in the test. Session cookie does not use the `__Host-` prefix (low hardening note; not the main issue).
- **Share codes:** Lowercase codes work; wrong, 5,000-character, SQL-injected and XSS-style codes all return 404 with no book data. Share metadata is escaped and titles are set as text.
- **Injection and errors:** SQL-injection-style book id → 404; error bodies are generic and contain no stack traces; `/health` shows only flags (`database:"up"`, `sign_in:"set"`, `mail:"off"`, `stripe_key:"set"`, `stripe_webhook:"set"`), no keys or addresses.
- **Stripe webhook:** Forged signatures, with and without a signature header, direct and through `/api` → 400 "The Stripe signature is not valid."; no purchase was recorded.
- **Headers and static files:** The main site sends CSP (including `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` and `X-Content-Type-Options`. `/.git`, `/.env`, `/package.json`, `/wrangler.toml`, `/db/...` and `/src/main.ts` return 404. The deployed JS bundle has no source map and no keys or Stripe/DB strings (manual scan). Pages path tricks (`/admin.html/` → 404; `/admin`, `/./admin.html`, `//admin.html` → app shell only; `/admin%2ehtml` → 308) do not bypass API auth, and `.html` pages keep CSP.
- **SSRF:** The page-fetch and `/v1/fetch` checks described in L4 held.

## Test accounts and cleanup

- Created four test accounts under `buffy.sec.*@example.com` (two publishers, one reader, one timing account) and uploaded two test books (one pending paid book with a small cover and a minimal valid EPUB, one free draft), plus exercised sign-in, uploads, gating probes and forged webhooks.
- Erased all four accounts with `DELETE /v1/me` (200 each); both test books disappeared through the cascade. Verified:
  - Sign-in with each erased account → 401.
  - Store list contains only the live book `Buffy Live Free Book` (`pb_11635b37e20210075698d31c`).
  - `GET /v1/store/books/<test paid id>` and `<test free id>` → 404.
  - `GET /v1/share/DNJPCS` and the live book meta → 200; the live book was not changed.
- Removed the temporary test files created during the tests. No product code or live data was modified, and no other user's account was accessed.
