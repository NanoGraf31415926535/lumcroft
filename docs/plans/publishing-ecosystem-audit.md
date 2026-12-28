# Lumcroft architecture audit for the publishing ecosystem

Read-only audit of `main` at commit `4549d94` (28 December 2026) before the
overnight mission. It covers the data model, Worker routes, web pages, desktop
app, sign in, publishing, store, shelf, payments, admin and the public API.
No product code or live service was changed. Tests were not run for this
audit; the test inventory below is from the files on disk.

## 1. Summary by slice

| Slice | What exists today | Honest status |
| --- | --- | --- |
| P0 foundation | Own sign in, roles, RLS, account erasure, notifications, mail, API keys, MCP, audit log, Telegram link, terminal sign in, CI and deploy | Strong base. Weak spots: migrations, hardcoded admin emails, whole-shelf writes, client-trusted book text |
| P1 publishing and Author Studio | One hidden `publisher.html` page: upload EPUB/PDF, cover, price (free or 0.99–99.99 GBP), submit, review queue, unpublished, dashboard, monthly statement, share code, admin review | Partial. It is a publisher form, not an Author Studio. No author profile, pen names, series, collections, export, removal request, discounts or samples control |
| P2 revenue and ledger | Stripe one-time Checkout, signed webhook, `pagefold_purchases`, fee capture, Stripe refund, dispute status, manual monthly statement computed in SQL, admin marks payout paid | Partial. The split is computed at read time, not an immutable ledger. No Connect, no real payouts, no simulated environment |
| P3 reader ecosystem | Shelf with books, positions, highlights (char ranges), notes, bookmarks, private ratings, sessions, saved pages, settings, reading stats, daily sync across web/desktop/terminal/Telegram | Partial. Personal shelf is good. No public reviews, no entitlements table, no public author or book pages with server meta beyond `/b/<code>` |
| P4 discovery and AI | Rich store page and book page in the app, bundled public-domain index, Ask AI on a chapter or passage, translation, edition counts, reader talk from Reddit | Partial. No server search, ranking, genre browse or author discovery. AI has no citations to source passages |
| P5 community | Telegram link, contact form, private shelf ratings, Reddit comments shown as external | Missing. No follows, public lists, comments or moderation queue |

## 2. Data model and migrations

Files: `db/migrations/0001_schema.sql` to `0023_api_mcp_hardening.sql`
(23 files). `apps/worker/tools/migrate.mjs` runs every file in name order on
every deploy and relies on SQL being idempotent. There is no migrations
tracking table.

### Existing tables

**Shelf and reader (owner id = `auth.user_id()` in every row):**
`pagefold_users`, `pagefold_shelf_state`, `pagefold_books`,
`pagefold_collections`, `pagefold_positions`, `pagefold_highlights`,
`pagefold_notes`, `pagefold_bookmarks`, `pagefold_ratings`,
`pagefold_reading_sessions`, `pagefold_saved_pages`, `pagefold_settings`,
`pagefold_chosen_copies`, `pagefold_reading_stats`.

**Sign in and account:** `auth_credentials`, `auth_sessions`, `auth_codes`,
`auth_tries`, `auth_password_resets`, `auth_device_codes`.

**Public caches and limits:** `ai_use`, `ai_cache`, `translations`,
`edition_counts`, `book_about`, `reader_talk`, `pagefold_reserved_emails`,
`pagefold_fetch_bytes`.

**Publishing, store and money (0013, 0014, 0016, 0019):**
- `pagefold_publisher_terms` (one row per user; upsert overwrites history)
- `pagefold_publisher_books` (EPUB/PDF stored as base64 `file_data` text in
  the same row, plus `cover_data`, `document_json`, `preview_json`,
  `word_count`, `price_pence`, `status`, Stripe ids, `share_code`)
- `pagefold_purchases` (amount, currency, fee, status `pending/paid/refunded/disputed`,
  Stripe session/intent ids; `book_title` and `publisher_name` snapshots from
  0016; foreign keys set to `on delete set null`)
- `pagefold_publisher_payouts` (one row per publisher and month, `pending` or
  `paid`, reference, paid date; publisher FK `on delete restrict`)
- `pagefold_publisher_events` (`preview` and `view` counts; `user_id` dropped
  in 0019)
- `pagefold_admin_audit`

**Notifications and Telegram:** `pagefold_notifications` (0015, extended in
0017 for the email outbox), `pagefold_telegram_links`,
`pagefold_telegram_link_codes`.

**Public API and MCP (0022, hardened in 0023):** `api_keys`,
`api_usage_daily`, `audit_log` (append-only trigger), `api_idempotency`,
`publish_reviews`.

### RLS and database access

- `apps/worker/src/db.ts` opens one transaction per request and sets
  `request.jwt.claims` to the signed in user id. `db/migrations/0002_rls.sql`
  creates `auth.user_id()` and owner policies for the 12 original shelf
  tables. Later migrations add RLS per new `pagefold_*` table. Auth tables and
  some service tables are intentionally outside owner RLS.
- Most multi-step work is a Postgres function called through the Worker
  (`pagefold_shelf_document`, `pagefold_store_books`, `pagefold_publisher_dashboard`,
  `pagefold_purchase_paid`, `pagefold_admin_review_book`, `pagefold_api_publish`,
  `api_key_authenticate`, and others). This keeps the Worker within the free
  plan CPU limit of 10 ms and is the right pattern to follow.
- Security definer functions check `pagefold_is_admin()` or the caller id
  inside SQL. `pagefold_is_admin` reads `pagefold_users.is_admin`.

### Migration hazards found

1. **Duplicate numeric prefixes.** Both `0017_mail.sql` and
   `0017_spread_default.sql` exist, and both `0022_api_mcp.sql` and
   `0022_device_auth.sql` exist. Order currently depends on alphabetical
   sorting of file names.
2. **No version table.** Every migration re-runs on every deploy. This works
   only because files are written to be idempotent. Any future non-idempotent
   statement (a data fix or a backfill) would run again on each deploy.
3. **Functions are replaced several times across files.** For example
   `pagefold_notification_add` is defined in 0015 and again in 0017,
   `pagefold_admin_review_book` in 0013 and again in 0015,
   `pagefold_shelf_document` in 0003, 0006 and 0010, and
   `pagefold_publisher_events_track` in 0013 and 0019. The last file in
   alphabetical order wins. A reader must know the whole directory to know the
   live function body.
4. **Feature detection in Worker code.** `apps/worker/src/api.ts` erases an
   account by deleting from tables that may not exist yet and catches Postgres
   errors `42P01`, `42883` and `42703` to skip them. Each new table must be
   added to erasure in several places by hand.

## 3. Worker routes and sign in

Dispatcher: `apps/worker/src/api.ts` (`routeApi`). Every route is under
`/v1/` except `/health`, `/mcp` and the page fetch at `/` in `src/index.ts`.
`apps/desktop/public/_worker.js` proxies only `/health` and `/v1/*` from the
site origin to the Worker, rejects `//`, backslashes, encoded slashes and dot
segments, and forwards the client IP with a shared secret.

### Routes that exist

| Area | Routes | File |
| --- | --- | --- |
| Health | `GET /health` | `api.ts` |
| Sign in | `POST /v1/auth/register`, `login`, `logout`, `code/request`, `code/verify`, `password`, `password/reset/request`, `password/reset/confirm`, `device/start`, `device/approve`, `device/token`; `GET /v1/auth/me` | `auth.ts` |
| Account and shelf | `GET/DELETE /v1/me`, `GET/PUT/DELETE /v1/shelf`, `GET/PUT/DELETE /v1/books/:id`, `GET/POST /v1/stats` | `api.ts`, `stats.ts` |
| Notifications | `GET /v1/notifications`, `POST /v1/notifications/:id/read`, `POST /v1/notifications/read-all`, `GET/POST /v1/notifications/preference` | `notifications.ts` |
| Publisher | `GET /v1/publisher/me`, `POST /v1/publisher/terms`, `GET /v1/publisher/dashboard`, `POST /v1/publisher/books`, `GET/PUT/DELETE /v1/publisher/books/:id`, `POST /v1/publisher/books/:id/submit`, `POST /v1/publisher/books/:id/unpublish` | `publisher.ts` |
| Store | `GET /v1/store/books`, `GET /v1/store/books/:id`, `/cover`, `/preview`, `/content`, `/file`, `POST /v1/store/books/:id/checkout`, `POST /v1/store/books/:id/preview-read`, `GET /v1/share/:code`, `POST /v1/stripe/webhook` | `publisher.ts`, `stripe.ts` |
| Admin | `GET /v1/admin/stats`, `GET /v1/admin/users`, `GET /v1/admin/api-keys`, `POST /v1/admin/accounts/:id/api-block|api-unblock`, `GET /v1/admin/publisher/overview`, `POST /v1/admin/publisher/books/:id/approve|reject|stripe`, `GET /v1/admin/purchases`, `POST /v1/admin/purchases/:id/refund`, `POST /v1/admin/payouts`, `GET /v1/admin/audit` | `admin.ts`, `api-keys.ts`, `publisher.ts` |
| API keys | `GET/POST /v1/api-keys`, `POST /v1/api-keys/:id/rotate|revoke|exposed`, `POST /v1/api-keys/revoke-all` | `api-keys.ts` |
| Public API (Bearer `lum_live_...`) | `GET /v1/me`, `GET /v1/shelf`, `POST /v1/shelf/items`, `DELETE /v1/shelf/items/:bookId`, `POST /v1/books/:bookId/publish`, `POST /v1/books/:bookId/unpublish` | `public-api.ts` |
| MCP | `POST /mcp` with five tools: browse shelf, add book, remove book, `publish_book`, `unpublish_book` | `mcp.ts` |
| Telegram | `POST /v1/telegram/session`, `GET/POST/DELETE /v1/telegram/link`, `POST /v1/telegram/link-code` | `telegram.ts` |
| Reader services | `POST /v1/ai`, `/v1/translate`, `GET /v1/editions`, `/v1/about`, `/v1/reader-talk`, `POST /v1/contact/telegram`, `GET /v1/fetch` | `ai.ts`, `translate.ts`, `book-page.ts`, `contact.ts`, `file-fetch.ts` |

### Sign in and roles

- Own email and password sign in with PBKDF2-SHA256 (three stages to fit the
  Workers limit), hashed 30-day session tokens in `auth_sessions`,
  `pagefold_session` cookie (`HttpOnly`, `Secure`, `SameSite=Lax`).
- Role is `reader`, `publisher` or `admin` in `pagefold_users.role`. Sign up
  accepts only `reader` or `publisher`. Admin is derived from two email
  addresses hardcoded in triggers in `0008_admin.sql` and `0013_publisher.sql`.
- `POST /v1/me` does not exist; erasure is `DELETE /v1/me`. It blocks while
  paid sales or a pending payout exist, anonymises the user row, keeps
  purchases and payouts with snapshots, deletes books with no purchase history
  and removes file and cover data from books with history. That behaviour is
  careful and must be preserved.
- API keys have scopes `shelf:read`, `shelf:write`, `books:publish`, expiry,
  rate limits, idempotency keys, usage rows and append-only `audit_log`.
  Free publish through the public API goes live after SQL checks; paid publish
  always creates a `publish_reviews` row. This is different from the publisher
  page, where every submit goes to `pending`.

## 4. Publishing and store today

### What the publisher page does (`apps/worker/src/publisher.ts`, `apps/desktop/src/publisher-main.ts`)

- One HTML page `publisher.html` (1,713 lines of frontend logic in
  `publisher-main.ts`). Signed-out visitors see a public pitch with a worked
  money example and the publisher terms. Publishers see their own books and
  statement. Admins see the review queue, purchases, payouts and audit.
- Terms version `2026-12-16`: one sentence and four short points. It covers
  ownership, permission to sell and deliver, the 50/50 split and removal for
  rights or abuse. It does not spell out that the licence is non-exclusive,
  that copyright stays with the author, export and removal rights, or how
  discounts and samples work. Acceptance overwrites one row.
- Upload (`POST /v1/publisher/books`, JSON body up to 32 MB):
  - The **browser** parses the EPUB/PDF into `document` and sends it with
    `file_base64`. The Worker checks the first bytes (`%PDF-` or ZIP magic),
    checks the size (16 MB file, 1 MB cover, 3 MB document text), sanitises the
    client document and builds the preview (about the first 10 percent or
    first chapter) from that **client supplied text**.
  - The Worker does not parse the EPUB or PDF on the server and does not scan
    it. A malicious or malformed file is stored as sent and later parsed by
    the browser reader or desktop parser.
  - Files and covers are stored as base64 in Postgres columns
    (`pagefold_publisher_books.file_data`, `cover_data`). No object storage.
- Status flow: `draft` → `pending` → `approved` or `rejected`; `approved` →
  `unpublished`; editing title, author, price or file on an approved book sends
  it back to `pending`. Only `draft` and `rejected` can be deleted. An approved
  book can be unpublished but not deleted by the publisher.
- Admin approval calls `pagefold_admin_review_book` and then
  `ensureStripeProduct` for paid books. Stripe product and price are created on
  approval or first checkout, reused on retries, price checked against the
  current `price_pence`, and a new price is made when the amount changes or the
  stored price id is cleared. One book has one price, one currency (GBP) and a
  range of 0.99 to 99.99 or free.
- Preview gating (`pagefold_publisher_access`) is checked on the server: owner,
  admin or paid buyer gets `full`; approved paid book gives any visitor
  `preview`; anything else gives `none`. `/file` and `/content` enforce it.
  Translation (`translate.ts`) also refuses locked book ids.
- Share codes (`0014_share_codes.sql`): one six-character code per approved
  book, `/b/<code>` served by `_worker.js` with server-injected title and
  Open Graph tags, and `GET /v1/share/:code`. This is the only public,
  crawler-friendly book URL today.

### Storefront

- Two catalogues meet in the app: the bundled public-domain index
  (`crates/lumcroft-catalog/data/seed.json`, 1,077 books, copied by
  `apps/desktop/tools/copy-store-index.mjs`) and publisher books fetched from
  `GET /v1/store/books` (`pagefold_store_books()`).
- Ordering is `published_at desc` only. No server search, pagination, genres,
  ranking or recommendation. `categories` and `tags` are text arrays shown as
  facts.
- Store page (`apps/desktop/src/store.ts`) and book page
  (`apps/desktop/src/pages/store-book.ts`, 895 lines) show publisher name,
  price, description, preview, average rating and Reddit talk. There is no
  author page, series, edition list or public review list.
- Ratings shown as "Lumcroft ratings" are aggregates computed in SQL over
  `pagefold_ratings`, which is a private shelf table. Each user's rating and
  private note is stored under a shelf book id string such as
  `store:pub-<book id>.<format>`. That string is joined in several dashboard
  and store functions. There is no moderation on these notes and no public
  review text.

### What the reader library and shelf have

- The shelf is one document (`GET/PUT /v1/shelf`) built by
  `pagefold_shelf_document()` and replaced whole by `pagefold_shelf_replace()`.
  It holds books, collections (personal folders), positions, highlights with
  character ranges, notes, bookmarks, ratings, reading sessions, saved pages
  and settings. Daily stats are in `pagefold_reading_stats`.
- The web, desktop, terminal and Telegram mini app all read and write this one
  document or its single-book routes. A whole-document replace deletes and
  reinserts all shelf rows in one transaction; two devices saving at the same
  time can overwrite each other.
- Books from the store are copied into `pagefold_books` with `from_store`
  data. Paid books become readable through `pagefold_publisher_access`, which
  checks `pagefold_purchases.status = 'paid'` directly. There is no separate
  entitlements table.
- Desktop build (`vite.config.ts` with `index.html`) is the native reader. The
  web build (`vite.web.config.ts`) builds 16 pages: app shell, `signin`,
  `device`, `shelf`, `telegram`, `admin`, `publisher`, `help`, `contact`,
  `privacy`, `terms`, `developer`, `developers`, `download`, `whats-new`,
  `404`. The first load budget is 220 KiB gzipped
  (`apps/desktop/tools/check-web-budget.mjs`). `public/_headers` sets a strict
  CSP listing every allowed connect and image host.
- The desktop app is local-first: Rust crates `lumcroft-core`, `lumcroft-shelf`,
  `lumcroft-account`, `lumcroft-app`, `lumcroft-wasm`, `lumcroft-cli`,
  `lumcroft-catalog`, `lumcroft-store`. Account is optional for local files.

## 5. Payments and money today

All in `apps/worker/src/stripe.ts`, `publisher.ts` and migrations 0013/0016/0019.

- Direct Stripe REST calls from the Worker (no SDK). Secrets
  `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` live in Worker secrets,
  reported only as `set` or `unset` by `/health`. Without them checkout answers
  503 with `PAYMENTS_NOT_SET_UP`. Nothing is simulated.
- Product (`Lumcroft: <title>`, metadata `bookId`, `publisherId`) and one-time
  GBP Price per book. Hosted Checkout Session; a `pagefold_purchases` row is
  created as `pending` before redirect.
- Webhook verifies signature with timestamp tolerance and handles
  `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
  `charge.refunded`, `charge.dispute.created`. `pagefold_purchase_paid`
  records the purchase only from the webhook, takes the fee from the Stripe
  payment intent (`stripeFeeForPaymentIntent`), prevents duplicates through a
  unique partial index on `(book_id, buyer_id) where status = 'paid'`, and
  writes notifications.
- Admin refund route calls `refundStripePayment` when Stripe is configured and
  a payment intent exists, then marks the row `refunded`. If Stripe is not
  configured or the payment intent is empty, it marks the row refunded in the
  database without calling Stripe. That is a gap to close in P2.
- The 50/50 split is **computed when the dashboard is read** in
  `pagefold_publisher_dashboard()`: gross, fees, refunds and disputed amounts
  are summed for the month from `pagefold_purchases`, net = gross − fees −
  refunds, publisher share = `round(net * 0.5)`, Lumcroft share = net minus
  that. There is no per-sale ledger, no immutable rows, no fee line items
  beyond one `stripe_fee_pence` column, and no record of the calculation at
  the time of sale. Re-opening a paid row resets `refunded_at` to null in
  `pagefold_purchase_paid`.
- Payouts are manual: admin calls `POST /v1/admin/payouts` with publisher,
  month, reference and date; `pagefold_admin_mark_payout` stores
  `pending`/`paid` in `pagefold_publisher_payouts`. There is no Stripe Connect,
  no transfer, no KYC, no tax form, no payout minimum or hold. A payout can be
  marked for any month regardless of ledger state.
- Notifications exist for approved, rejected, new sale, refunded, disputed,
  payout recorded (`pagefold_notifications` + email outbox with claim locking
  in `0017_mail.sql`).

## 6. Admin, API, MCP, terminal, Telegram, AI

- **Admin:** `admin.html` (`src/admin-main.ts`) is a stats and account/API key
  page. Moderation, purchases, payouts and audit are rendered inside
  `publisher.html` for admins. Both pages hide themselves with a "Not found"
  view for non-admins; the real guard is on the Worker.
- **Admin security holes to avoid copying:** admin emails are hardcoded in SQL
  triggers; pages are "hidden" URLs; `pagefold_admin_mark_payout` does not
  check ledger consistency.
- **Public API and MCP:** implemented and hardened (`cargo`-independent
  TypeScript, 23 tests in `apps/worker/tests/api-mcp.test.ts`, 14 in
  `security-hardening.test.ts`). Scopes are limited to shelf and publish.
  New ecosystem routes should stay under `/v1/` so the Pages proxy accepts
  them, and should not be added to API keys until a scope exists.
- **Terminal:** `lumcroft-cli` signs in through `/v1/auth/device/*`, keeps
  the token in the system keychain or a 0600 file, and uses `/v1/shelf`.
- **Telegram:** mini app sign in through signed `initData`, account linking
  with one-time codes. It shares the same shelf.
- **AI:** `POST /v1/ai` accepts a task, text and optional context; the client
  sends only the chapter or selected passage the reader provides, not the
  whole book. The Worker calls the AI proxy Worker (`AI_BASE_URL`,
  `AI_SERVICE`), enforces per-visitor and daily limits through `ai_use`, and
  caches answers in `ai_cache` keyed by chapter. There is no retrieval and no
  citation structure back to source blocks. Translation
  (`translate.ts`) can translate a whole chapter (not a whole book) through
  the free Google endpoint with a Postgres cache.

## 7. What is missing per slice (for the mission)

**P0 foundation**
- Versioned migration tracking, unique migration numbering, and a CI check
  that every `pagefold_*` table has RLS.
- Author identity separate from login account: author profiles, pen names,
  slugs, public pages.
- Work and edition model with stable identifiers (today only
  `pagefold_publisher_books.id` and shelf strings like `store:pub-<id>.<format>`).
- Versioned consent records with history (today one overwritten row).
- A single erasure/data-export registry so new tables cannot be missed.
- Route/pages checklist: `_worker.js` proxy allowlist, CSP host list, web
  first-load budget.

**P1 publishing and Author Studio**
- Explicit non-exclusive distribution licence text, copyright notice, export
  and removal rights, acceptance history.
- Author Studio: sections for dashboard, drafts, metadata, covers, pricing,
  pre-publish checks, settings; new server-validated upload pipeline (parse
  the file on the server, generate text and preview on the server, never trust
  the browser document); cover validation beyond MIME type; quarantine and
  safe handling.
- Samples control, discount/sale prices, price history, free/paid rules beyond
  one price.
- Export of a book and metadata (author's own files and JSON), removal request
  flow that keeps paid buyers' access, full account data export.
- Public author pages with server-side meta tags (today only `/b/<code>` gets
  them), and public book pages outside the app shell.
- Reviews management in the studio (what exists now is private star ratings).

**P2 revenue and ledger**
- Immutable double-entry or append-only ledger with sale, processing fee, net,
  author share and Lumcroft share lines; exact example: sale 10.00, processing
  0.40, net 9.60, author 4.80, Lumcroft 4.80. Append-only trigger like
  `audit_log`.
- Idempotent posting from webhook events and admin actions; dispute holds;
  refunds as reversing entries; fee reversal handling; rounding rule.
- Author earnings dashboard driven by ledger balances, statements and
  transactions, not by re-summing mutable rows.
- A provider boundary so payment logic is one interface. A clearly separate
  **simulated environment** that is visibly labelled, is never mixed with live
  totals and never claims real sales.
- Real payouts only through Stripe Connect (needs external account, platform
  approval and author KYC onboarding). Until then, manual payouts recorded as
  ledger entries with references. Connect is the external dependency.

**P3 reader ecosystem**
- Entitlements table decoupled from purchase rows for stable owned access
  (survives unpublish, book removal, refunds with policy).
- Public reviews with verified-purchase flag, author replies, reporting and
  moderation, replacing the private-rating aggregate for public display.
- Public book page with rich metadata, sample, series, author, licence and
  buy/add actions; server-rendered meta.
- Reader data export, granular sync writes to reduce whole-shelf races, and
  library views for purchased vs local books. Existing shelf and reader
  features are kept as they are.

**P4 discovery and AI**
- Server-side discovery search and browse (Postgres full text or trigram),
  fair ranking with no paid placement and a stated rule, independent-author
  sections, series and curated/public lists.
- Reading AI with citations to real passages (chapter/block/char ranges),
  validated against the passages actually sent; still never uploading a whole
  book; privacy and caching rules.

**P5 community**
- Public reader/author profiles, follows, reading lists, comments and reports,
  notification expansion, moderation tools and community rules.

## 8. Duplicated or fragile parts (fix or avoid while building)

1. **Migration file naming and re-runs.** Two `0017` and two `0022` files; no
   tracking table; live functions scattered across redefinitions. New work
   should use new unique numbers from `0024` upward and one owner file per
   area. Do not edit old migrations that production has already run.
2. **Client-trusted book text and preview.** `parseFileAndDocument` in
   `publisher.ts` stores `document_json` and `preview_json` built from
   `body.document` sent by the browser. Extraction is sanitised but not
   verified against the uploaded file. The public preview and paid content
   therefore come from the publisher's browser. Server-side extraction is
   required before samples and paid text can be trusted.
3. **Base64 files in Postgres.** `file_data` and `cover_data` are text columns
   in the hot table. `pagefold_store_books()` returns metadata only, but the
   storefront, checkout and erasure read the same row. Moving files to object
   storage (Cloudflare R2, an external account) is the clean fix; until then
   keep hard size caps and never select `file_data` in list queries.
4. **Derived money instead of a ledger.** Split is recalculated from
   `pagefold_purchases` in `pagefold_publisher_dashboard()`, admin refund can
   mark refunded without Stripe, payout mark ignores balances, and paid row
   re-activation resets refund fields. An append-only ledger is needed before
   claiming an immutable record.
5. **String book keys across tables.** `store:pub-<id>.<format>` joins shelf
   tables (`pagefold_books`, `pagefold_positions`, `pagefold_ratings`) to
   publisher books in SQL. A format change or id change breaks ratings, stats
   and finished-reader counts. A work/edition mapping table is needed.
6. **Whole-document shelf writes.** `pagefold_shelf_replace()` deletes and
   reinserts. Fine for today's shelf, risky once reviews/highlights/collections
   have public or many-writer views. New data must go into its own tables and
   single-row functions; keep the whole-document endpoint for compatibility.
7. **Hardcoded admin emails in SQL.** `pagefold_users_admin_email`,
   `pagefold_credentials_admin_email`, `pagefold_admins` list in `0008` and
   the triggers in `0013`/`0020`. Adding a second admin or a team role needs a
   trigger rewrite. Keep the current rule but plan a role table if more roles
   are added.
8. **Two hidden admin/publisher pages with overlapping work.**
   `admin.html` and `publisher.html` both draw admin chrome; `publisher-main.ts`
   is 1,713 lines with the public pitch, upload form, review queue, refunds,
   payouts, audit and statements. A new `studio.html` should not grow this
   file further; split into modules and keep the existing pages working.
9. **Erasure coupling.** `eraseAccount` in `api.ts` manually deletes from each
   table and skips tables that do not exist; `pagefold_publisher_books` with
   purchase history keeps the row but wipes `file_data`, which removes buyers'
   ability to download what they paid for. New entitlement rules must be
   decided with this behaviour in mind.
10. **Public meta tags only for share codes.** `apps/desktop/public/_worker.js`
    handles `/b/<code>` by fetching `/v1/share/:code` and rewriting the app
    shell's head. Author pages and public book pages will need the same
    pattern (calls to Worker from `_worker.js`) or a separate renderer; CSP
    in `public/_headers` must allow any new host (for example an R2 bucket).
11. **Documentation drift.** `docs/vibe-audit.md` still says Lumcroft sells no
    books; `apps/worker/README.md` says nothing is deployed and lists only the
    old routes; `docs/accounts.md` table list omits newer tables. The mission
    docs should not repeat stale claims.
12. **Test coverage map.** Worker tests (22 files, PGlite) cover shelf, auth,
    security hardening, privacy erasure, publisher (6 tests), API/MCP (23
    tests), share, notifications, mail, Telegram, AI, translate, page fetch.
    Desktop tests (60 files) cover shelf, store, reader, pages and three
    states, but there are no dedicated tests for `publisher-main.ts` or
    `admin-main.ts` behaviour beyond `admin-menu.test.ts`. New studio, ledger,
    author and review flows need their own Worker and page tests.

## 9. Where new work must attach

| New thing | Attach point |
| --- | --- |
| New tables and SQL functions | New `db/migrations/0024_*.sql` and up, one unique prefix per file; `pagefold_*` prefix; RLS on every owner table; security definer functions that check `auth.user_id()` or `pagefold_is_admin()` |
| New HTTP routes | `apps/worker/src/api.ts` dispatcher plus a handler module per area; all paths under `/v1/` (proxy allowlist); reuse `allowVisitor`/`allowDaily` in `limits.ts`, `readTextCapped` and existing `json`/CORS helpers |
| New web pages | `apps/desktop/*.html` added to `vite.web.config.ts` inputs; TypeScript entry under `src/`; CSP and headers in `public/_headers`; server meta via `_worker.js`; stay inside the 220 KiB first-load budget |
| New desktop behaviour | Only if needed in the native reader; keep the local-first shelf contract in `crates/lumcroft-shelf` and account crate |
| Payments | Extend `apps/worker/src/stripe.ts` with a provider interface; new simulator module and routes clearly separated by mode; ledger posted only from signed webhook or explicit simulated action |
| Sign in and roles | `pagefold_users.role` stays; new author identity is a separate table linked to the user id; do not add role checks to request bodies |
| Notifications and email | Use `pagefold_notification_add()` and the existing email outbox; add new kinds only in Worker and templates in `mail.ts` |
| Erasure and export | `eraseAccount` in `api.ts`, plus a new data-export handler; add each new table to both and to `privacy.ts` |
| Tests | PGlite worker tests in `apps/worker/tests/*.test.ts`; page tests in `apps/desktop/tests/*.test.ts`; keep CI jobs (`ci.yml`) green including web budget, site check and secret scan |

## 10. Blockers and prerequisites for the mission

- **Stripe Connect payouts:** require a Stripe Connect platform account,
  approval, and every author completing Stripe onboarding and identity checks.
  Until then, all payouts are manual ledger records and the simulated
  environment is clearly separate. (External account and approval.)
- **Tax and seller-of-record decision:** VAT on ebooks, invoices and DAC7/1099
  reporting depend on where Lumcroft is a trader and whether it sells as
  merchant of record. Needs legal/accounting advice; not solvable in code.
- **File storage:** base64 in Postgres is acceptable only at current limits.
  Cloudflare R2 is the natural target but is an external account that does
  not exist yet.
- **Malware/content scanning:** no scanning service exists. Server-side
  structural validation can be added in code; virus scanning needs an external
  service or must be stated as a known gap.
- **Public legal pages:** `terms.ts` and `privacy.ts` need new text for the
  ecosystem (licence, export/removal, reviews, ledger retention, simulated
  mode disclosure, VAT-inclusive pricing, withdrawal right). A US DMCA agent
  registration is external.
- **No production deploy, no releases, no spending, no secrets, no data
  deletion** in this mission. Everything above can be built and tested with
  PGlite, local tests and the simulator without them.
