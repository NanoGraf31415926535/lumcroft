# Lumcroft publishing ecosystem implementation plan

Status: draft for approval. No product code starts until this plan is approved.
Baseline: `main` at `4549d94`, branch `dev/publishing-ecosystem`.
Audit: [publishing-ecosystem-audit.md](publishing-ecosystem-audit.md).

Mission: turn Lumcroft into a universal independent publishing ecosystem for
authors and readers under the rule **"Your story. Your rights. Your readers."**
Authors keep copyright; Lumcroft gets a non-exclusive distribution licence;
basic publishing is free; authors choose free or paid prices, discounts and
samples; discovery is fair to independent authors; net revenue is split 50:50
with an immutable ledger; real payouts only when a provider supports them and
is approved; everything else is clearly simulated and never shown as real
sales.

## 1. Ground rules for all work

1. **Adapt, do not rewrite.** Keep the own sign in, Postgres functions + thin
   Worker pattern, RLS on every `pagefold_*` owner table, PGlite tests, the one
   shelf document, the existing Stripe Checkout flow for paid books, the
   current web pages and the Tauri desktop app.
2. **New migrations start at `0024`**, one unique number per file, never edit
   an old migration that production has run. Every migration must run twice
   without harm (current `npm run migrate` re-runs all files).
3. **Routes live under `/v1/`.** The Pages proxy in `apps/desktop/public/_worker.js`
   accepts only `/health` and `/v1/*`. Every new public route gets a per-visitor
   limit with `allowVisitor` and a daily cap with `allowDaily` from
   `apps/worker/src/limits.ts`.
4. **No trust in the browser for paid content, previews, prices or roles.**
   Price, discount, sample boundary, access level and author role are checked
   in SQL or the Worker.
5. **No secrets in files or logs.** New Worker secrets go in Cloudflare and
   GitHub secrets through the existing deploy workflow pattern. No paid
   accounts, no production deploy, no release in this mission.
6. **Every money row is append-only.** Corrections are new reversing entries,
   never updates or deletes. The same trigger style as `audit_log` (0022)
   protects the ledger.
7. **Every new table is registered once** for erasure (`eraseAccount` in
   `api.ts`), data export, RLS, and privacy text. A test will fail when a new
   `pagefold_*` table has RLS missing.
8. **Simulated money is labelled everywhere** in the API (`environment:
   "simulated"`), in the page text, in notifications and in the database rows
   (separate column and filter). It never appears in live statements, totals
   or public storefront badges.

## 2. Names and concepts used across slices

| Concept | Meaning | Where it lives |
| --- | --- | --- |
| Account | Login, email, password, role (`reader`, `publisher`, `admin`) | `pagefold_users`, `auth_*` (existing) |
| Author profile | Public identity of a publisher account (name, slug, bio, links) | new `pagefold_author_profiles` |
| Pen name | Public writing name under one author profile | new `pagefold_pen_names` |
| Work | The abstract book (title, language, author/pen name) | new `pagefold_works` |
| Edition | One published format/file and listing of a work | new `pagefold_editions`, linked 1:1 to existing `pagefold_publisher_books` during transition |
| Listing | Existing publisher book row used by store and share URLs | `pagefold_publisher_books` (kept; new nullable `work_id`, `edition_id`, `pen_name_id`) |
| Entitlement | A reader's right to read/download an edition | new `pagefold_entitlements` |
| Ledger | Append-only money lines for live and simulated environments | new `pagefold_ledger_entries` etc. (P2) |
| Simulated environment | Local/test sale flow with fake money, explicit label | new `pagefold_sim_*` + routes under `/v1/sim/` (P2) |

A work URL is `/books/<work-slug>`; an author URL is `/authors/<author-slug>`.
Existing `/b/<six-code>` share links and `/v1/store/books/:id` responses keep
working unchanged.

## 3. Slice P0 — Foundation

Goal: make the codebase safe to extend without changing what users see.

### P0.1 Migration and schema guards
- **Tables/migrations:** `0024_foundation_guards.sql` adds no user data; it can
  hold helper functions only if needed. A new `scripts/check-migrations.mjs`
  (or a Worker test) checks: unique numeric prefixes, every `create table` name
  starts with an expected prefix, every `pagefold_*` table has
  `relrowsecurity = true`, and every new `pagefold_*` owner table has an owner
  policy. Optionally add a `schema_migrations` table in `0024` and teach
  `apps/worker/tools/migrate.mjs` to record applied files while still running
  legacy files safely (idempotent SQL means re-running is allowed; recording
  is for visibility and ordering).
- **No database rewrite.** Do not rename old files or collapse duplicate
  definitions in this slice.
- **Routes/pages:** none.
- **Tests:** Worker test that runs all migrations on a clean PGlite database
  twice and asserts RLS flags for every `pagefold_*` table; a small node test
  for the migration naming guard.

### P0.2 Author identity, pen names and consent records
- **Tables/migrations:** `0025_author_identity.sql`
  - `pagefold_author_profiles`: `id text primary key` (`au_...`), `user_id
    text unique references pagefold_users(id) on delete cascade`, `slug text
    unique` (lowercase letters, digits, hyphens, 3–40), `display_name`,
    `bio`, `website_url`, `status` (`active`, `hidden`), timestamps. RLS:
    owner or `pagefold_is_admin()` for write; public read goes through a
    security definer function returning only public columns of active rows.
  - `pagefold_pen_names`: `id text primary key` (`pn_...`), `author_id`
    references author profiles, `name`, `slug unique`, `bio`, `is_default`,
    timestamps.
  - `pagefold_consent_records`: **append-only** (`user_id`, `kind` such as
    `publisher_terms` or `distribution_licence`, `version`, `text_hash`,
    `accepted_at`). Trigger refuses update and delete, like `audit_log`.
  - New terms text constants and versions live in `apps/worker/src/publisher.ts`
    (`TERMS_VERSION` bumped) and the public terms page.
- **Backfill:** one author profile per account that has role `publisher` or
  `admin`, or at least one row in `pagefold_publisher_books`; slug from
  `display_name` or email local part with a numeric suffix on conflict; one
  default pen name with the same name. Insert existing
  `pagefold_publisher_terms` rows into `pagefold_consent_records` as the older
  version so old acceptance history is not lost. Do this inside `0025` with
  `insert ... on conflict do nothing` so re-running is safe.
- **Functions:** `pagefold_author_me()` (profile + pen names + licence state),
  `pagefold_author_profile_save(...)` (validates slug format and reserved
  slugs such as `admin`, `store`, `api`, `new`), `pagefold_pen_name_add/update/delete`,
  `pagefold_author_public(p_slug)` and `pagefold_author_books_public(p_slug)`
  (only `approved` listings, no private data).
- **Routes:** `GET /v1/author/me`, `PUT /v1/author/profile`,
  `GET/POST /v1/author/pen-names`, `PATCH/DELETE /v1/author/pen-names/:id`,
  `GET /v1/authors/:slug` (public), `GET /v1/authors/:slug/books` (public).
  All author routes require a signed-in session whose live role is publisher
  or admin; no API key scope in P0/P1 unless a new scope is added later.
- **Pages:** none yet (Author Studio comes in P1). The existing
  `publisher.html` keeps working; `POST /v1/publisher/terms` now also writes a
  row to `pagefold_consent_records`.
- **Tests:** RLS isolation between two authors; slug conflicts; consent records
  cannot be updated or deleted; public author function hides hidden profiles
  and non-approved books; backfill test on a PGlite database with existing
  publisher rows.

### P0.3 Works and editions
- **Tables/migrations:** `0026_works_editions.sql`
  - `pagefold_works`: `id text primary key` (`wk_...`), `author_id`, `pen_name_id`,
    `slug text unique`, `title`, `language`, `status` (`active`, `hidden`),
    timestamps.
  - `pagefold_editions`: `id text primary key` (`ed_...`), `work_id`,
    `publisher_book_id text unique references pagefold_publisher_books(id) on
    delete set null`, `format`, `edition_name`, `is_primary`, timestamps.
  - Nullable columns `work_id`, `pen_name_id` on `pagefold_publisher_books`
    with indexes. Backfill one work and one edition per existing publisher
    book, defaulting the pen name to the author's default; backfill only where
    `work_id is null`.
  - Shelf mapping helper: `pagefold_edition_shelf_id(publisher_book_id)` and a
    reverse lookup for the existing `store:pub-<id>.<format>` shelf ids, so
    every existing rating, progress and stats query has one place to read the
    key.
- **Functions:** `pagefold_work_ensure(...)` (used when a listing is created
  or updated in P1), public read functions for work + editions.
- **Routes:** none public yet; internal use by P1 store/author endpoints.
- **Tests:** backfill is idempotent; deleting a listing nulls the edition link
  but keeps accounting; store id mapping returns the same string as before.

### P0.4 Security, erasure and delivery checklist
- **Code/docs:**
  - Add a short checklist file for new routes/pages to this folder and link it
    from `docs/web-deploy.md`: route under `/v1/`, limit, RLS, erasure, export,
    CSP host, proxy check, i18n strings in `locales/en.json` and `site.json`.
  - Refactor `eraseAccount` in `apps/worker/src/api.ts` only enough to make the
    table list explicit and testable (no behaviour change), or add a test that
    snapshots the tables it deletes from so a missed new table fails a test.
  - Remove stale claims from `apps/worker/README.md` and `docs/vibe-audit.md`
    only if approved as part of documentation work (optional, no product code).
- **Tests:** a Worker test with a paid purchase and a publisher erasure that
  shows the current documented behaviour; a privacy test that the new P0
  tables are erased when an account is deleted.

**P0 dependencies:** none. **P0 external accounts:** none.
**P0 legal:** privacy policy text for consent records (store licence
acceptance history and lawful basis) is drafted but published only with P1.

## 4. Slice P1 — Publishing and Author Studio

Goal: an author can create a profile and pen name, upload and edit a book with
metadata, cover, price, discounts and sample, accept a clear non-exclusive
licence, export their book and metadata, request removal, and see a proper
Author Studio. Publishing stays free for basic publishing.

### P1.1 Server-side upload and text extraction
- **Why:** today the browser sends `document` and the Worker only checks magic
  bytes (`parseFileAndDocument` in `publisher.ts`). Paid text and samples must
  come from the uploaded file.
- **Tables/migrations:** `0027_upload_safety.sql`
  - Add `validation_status` (`pending`, `passed`, `failed`), `validation_note`,
    `extracted_at`, `sample_percent integer default 10`, `sample_mode`
    (`percent` or `chapter`), `sample_chapter integer` to
    `pagefold_publisher_books`.
  - New `pagefold_book_files`: `book_id`, `storage` (`db_base64` for existing
    rows, `r2` when available), `object_key`, `bytes`, `sha256`, `mime`,
    timestamps. Existing rows are migrated lazily or by copy. List queries
    never select file bytes.
- **Worker:** add a server-side extraction module (EPUB ZIP reader with entry
  count and uncompressed-size caps, XML/text extraction without script
  execution; PDF size/page-cap check, no JS execution) used on upload. Keep
  the existing `sanitizeDocument` shape so the reader and preview renderers
  do not change. Reject: more than 16 MB file, more than 1,500 ZIP entries,
  more than 64 MB uncompressed, encrypted EPUB, SVG cover, mismatched magic
  bytes or extension. Run CPU-heavy work only where the plan allows within
  the Worker limit; if extraction cannot fit the free plan limit, mark the
  book `pending` and defer text generation to an approval step or a queue
  (decide after measuring; do not fake a passing check).
- **Cover:** magic-byte check for JPEG/PNG/WebP in addition to the declared
  MIME type, dimension cap if cheap from headers, no SVG. Keep 1 MB cap.
- **Routes:** existing `POST /v1/publisher/books` and `PUT
  /v1/publisher/books/:id` keep their JSON shape for backwards compatibility
  but ignore `body.document` when the file is present and always generate the
  document and preview on the server. Add `POST /v1/publisher/books/:id/validate`
  for a pre-submit check.
- **Pages:** upload form in the new studio shows server validation results.
- **Tests:** malicious EPUB with too many entries, oversized uncompressed
  content, PDF with bad extension, client-sent fake preview is replaced by
  server preview, sample generation boundaries, existing publisher tests.

### P1.2 Licence, rights, export and removal
- **Tables/migrations:** `0028_publishing_rights.sql`
  - Licence version text in Worker; acceptance stored in
    `pagefold_consent_records` (P0).
  - `pagefold_removal_requests`: `id`, `book_id`, `author_id`, `reason`,
    `status` (`requested`, `completed`, `rejected`), dates, admin note.
    RLS owner/admin. A request marks the listing `removed` (new status added to
    the check constraint) and keeps approved buyers' access while a paid
    entitlement exists; new sales stop at once. Public share links and store
    lists stop showing it.
  - `pagefold_export_log`: optional small audit of export events.
- **Functions:** `pagefold_publisher_terms_accept` becomes v2 (writes consent
  record, keeps updating the convenience row); `pagefold_book_export(p_book_id)`
  returns file bytes (base64) + JSON metadata including licence version,
  creation date and checksum; `pagefold_author_export()` returns all author
  data (profile, pen names, works, listings metadata, consent records, prices)
  without other users' data.
- **Routes:**
  - `POST /v1/publisher/terms` (existing path; accepts licence version v2 and
    returns the full plain-English points).
  - `GET /v1/publisher/books/:id/export` (owner or admin; EPUB/PDF and JSON).
  - `POST /v1/publisher/books/:id/removal` and
    `GET /v1/publisher/removals` for the author; admin
    `POST /v1/admin/removals/:id/complete` (optional; some removals complete
    immediately).
  - `GET /v1/me/export` for the whole account (shelf + author data, JSON zip or
    JSON). This is the GDPR data export.
- **Pages:** studio settings: licence summary, downloads/export buttons,
  removal request form with a plain sentence about what happens to paid
  buyers; public terms page updated; privacy page updated.
- **Tests:** acceptance history appends; export contains every owned file and
  metadata and no other user's rows; removal hides from store, blocks new
  checkout, keeps buyer access; account erasure after removal; rate limits on
export (per account and per day).

### P1.3 Pricing, samples and discounts
- **Tables/migrations:** `0029_pricing_promotions.sql`
  - `pagefold_book_prices`: `id`, `book_id`, `currency` (`gbp` for now),
    `amount_pence` (0 or 99..9999), `kind` (`list`, `sale`), `starts_at`,
    `ends_at` (nullable for list), `created_by`, `created_at`. Exactly one
    active list price and at most one active sale price per book at a time;
    enforce in a function and a partial unique index. Price history is kept.
  - Add `sample_percent`, `sample_mode`, `sample_chapter` (P1.1) to the public
    book payload.
  - Simulated price previews are computed by the same function on the server;
    never trust client amounts.
- **Functions:** `pagefold_book_price_current(book_id, at)` picks the active
  sale price, else list; `pagefold_book_price_set(...)` validates and appends;
  `pagefold_publisher_book_save` wrapper keeps the listing's `price_pence`
  column in sync for existing code and Stripe product creation. Changing price
  on an approved book still sends it back to `pending` (existing rule).
  Stripe price is re-created through `ensureStripeProduct` on approval when
  amount or currency changes (fix the known fragility: clear
  `stripe_price_id` whenever price changes, not only when the file changes).
  Sale prices are implemented in Stripe by creating a price at the sale
  amount with an active-until window or by checking the active price server
  side at checkout time and refusing/using the right price. Choose the server
  check at checkout time with a Stripe price per amount; document it.
- **Routes:** `PUT /v1/publisher/books/:id/pricing` (list price, free/paid,
  sample settings), `POST /v1/publisher/books/:id/discounts` (sale price and
  date range), `DELETE /v1/publisher/books/:id/discounts/:id`. Store responses
  include current price, original price when a sale is active, sale end, and
  sample metadata.
- **Pages:** pricing section in studio: free or paid, amount, sale with start
  and end, end, sample choice (first N percent or chapter N), live preview of
  the reader-facing price. Store and book pages show sale price and "was"
  price. Terms and store copy say prices are in GBP and include applicable
  taxes only once VAT is decided (see legal note).
- **Tests:** validation bounds (0 or 99..9999), one active sale per book,
  expired sale ignored, price change sends book to pending, checkout uses
  server-side active price, Stripe price recreated on amount change, sample
  boundary honours chosen mode and is computed from server-extracted text,
  store response matches listing.

### P1.4 Public author, work and book pages
- **Backend:** public read functions return work, author, pen name, editions,
  price, sample, licence and approved reviews (P3). Server meta for crawlers.
- **Pages/routes:**
  - New HTML entries in `apps/desktop/vite.web.config.ts`: `studio.html`
    (Author Studio), `author.html` (public author page), `book.html` (public
    book/work page) or reuse the app shell routes `/authors/<slug>` and
    `/books/<slug>` with server meta injected in `_worker.js` (same pattern as
    `/b/<code>` fetch to Worker). Prefer the `_worker.js` pattern to keep the
    app shell and the 220 KiB budget; add a small Worker endpoint such as
    `GET /v1/public/meta?path=/books/...` used only by `_worker.js`.
  - `_worker.js` extends `shareCodeOf`-style handling to `/authors/<slug>` and
    `/books/<slug>` with the same security headers as `/b/<code>`.
  - CSP in `apps/desktop/public/_headers`: no new external hosts for these
    pages unless cover hosting moves.
- **Pages content:** author page with pen-name list, bio, link and book list;
  work page with description, author, series (P1.5 if included), licence
  statement, sample reader, price/buy/add actions, reviews (P3).
- **Tests:** meta injection escapes HTML; hidden author returns 404 meta;
  public functions expose only approved listings; page tests for author/book
  pages and sign-in redirect for buy/add.

### P1.5 Series and collections (author side)
- **Tables/migrations:** `0030_series_collections.sql`
  - `pagefold_series`: `id`, `author_id`, `slug` per author, `title`,
    `description`, `status`; `pagefold_series_items`: `series_id`, `work_id`,
    `position`, unique `(series_id, work_id)`.
  - Public curated collections (`pagefold_reading_lists`) are built in P4/P5;
    in P1 only author-created series and a reader-facing series field on work
    pages. Existing personal shelf folders in `pagefold_collections` stay as
    they are and are not reused for public lists.
- **Routes:** `GET/POST/PUT/DELETE /v1/author/series`, `GET /v1/series/:slug`.
- **Pages:** series manager in studio; series list on work and author pages.
- **Tests:** author isolation, ordering, publish visibility rules.

### P1.6 Author Studio
- **Build:** `apps/desktop/studio.html` + `src/studio/` modules (not another
  1,713-line file). Sections: Overview, Books (drafts, pending, approved,
  unpublished, removed), Book editor (metadata, cover, file, pricing, sample),
  Sales (placeholder in P1, live in P2), Stats (existing dashboard numbers),
  Reviews (P3), Settings (author profile, pen names, licence & consent history,
  export data, removal requests, account link). Every section has loading,
  empty, error and retry states like the rest of the site. `locales/en.json`
  and `site.json` strings.
- **Navigation:** for publisher/admin accounts the rail shows Studio instead
  of the old hidden Publisher link; `publisher.html` remains as the public
  "Publish on Lumcroft" page and as the admin review/purchase/payout page for
  now. Add a Studio link from the old page.
- **Desktop app:** none in P1; the Tauri build stays the reader. Studio is
  web-only until Tauri packaging of studio pages is separately approved.
- **Tests:** page tests under `apps/desktop/tests/` for studio render states,
  form validation, role gate; existing `publisher-main` tests stay green.

**P1 dependencies:** P0 (author identity, works/editions, consent). P1.4
entitlements etc (unchanged).

