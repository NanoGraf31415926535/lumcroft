# Lumcroft publishing ecosystem implementation plan

Status: approved. Baseline: `main` at `4549d94`, branch
`dev/publishing-ecosystem`. Audit: [publishing-ecosystem-audit.md](publishing-ecosystem-audit.md).

Mission: a universal independent publishing ecosystem under **"Your story. Your
rights. Your readers."** Authors keep copyright. Lumcroft gets a non-exclusive
distribution licence. Basic publishing is free. Authors choose free or paid
prices, discounts and samples. Discovery is fair to independent authors. Net
revenue is split 50:50 with an immutable ledger. Real payouts happen only when
a payment provider supports them and is approved. Other money paths are clearly
simulated and never shown as real sales.

## 1. Ground rules

1. **Adapt, do not rewrite.** Keep own sign in, Postgres functions + thin
   Worker, RLS on every `pagefold_*` owner table, PGlite tests, the shelf
   document, Stripe Checkout for paid books, current pages and the Tauri app.
2. **New migrations start at `0024`**, unique numbers, never edit SQL that
   production has run. Every migration runs twice without harm.
3. **Routes live under `/v1/`.** The Pages proxy accepts only `/health` and
   `/v1/*`. Every new public route gets `allowVisitor` and `allowDaily` limits.
4. **No trust in the browser** for paid content, previews, prices, discounts,
   samples or roles. Check them in SQL or the Worker.
5. **No secrets in files or logs.** No paid accounts, no production deploy, no
   release in this mission.
6. **Money rows are append-only.** Corrections are new reversing entries.
7. **Every new table is registered once** for RLS, erasure, export and privacy
   text. A test fails when a new `pagefold_*` table lacks RLS.
8. **Simulated money is labelled everywhere** in API, UI, notifications and
   rows. It never mixes with live totals or the public storefront.

## 2. Names

| Concept | Meaning | Where |
| --- | --- | --- |
| Account | Login, email, role (`reader`, `publisher`, `admin`) | `pagefold_users`, `auth_*` |
| Author profile | Public identity of a publishing account | `pagefold_author_profiles` |
| Pen name | Public writing name under one author profile | `pagefold_pen_names` |
| Work | Abstract book (title, language, author/pen name) | `pagefold_works` |
| Edition | One published format/listing of a work | `pagefold_editions` linked to `pagefold_publisher_books` |
| Listing | Existing publisher book row used by store and share URLs | `pagefold_publisher_books` |
| Entitlement | Reader's right to read/download an edition | `pagefold_entitlements` |
| Ledger | Append-only money lines for `live` and `simulated` | `pagefold_ledger_txs`, `pagefold_ledger_entries` |
| Simulated environment | Local/test sale flow with fake money, labelled | `environment='simulated'`, `/v1/sim/*` |

Work URL `/books/<work-slug>`; author URL `/authors/<author-slug>`. Existing
`/b/<six-code>` and `/v1/store/books/:id` responses keep working.

## 3. Slice P0 — Foundation

Goal: make the codebase safe to extend without changing user behaviour.

### P0.1 Migration hygiene
- `schema_migrations` table records each applied file once. `apps/worker/tools/migrate.mjs`
  creates it, skips already-recorded files, runs each new file in a transaction,
  records it, and still allows legacy idempotent re-runs for untracked
  databases. Resolve duplicate prefixes: merge `0017_spread_default.sql` into
  `0017_mail.sql`, merge `0022_device_auth.sql` into `0022_api_mcp.sql`, so
  0001–0023 are unique. Remove duplicate function definitions from old files so
  each live SQL function has one definition in one file (latest definition
  stays, earlier copies and the triggers that needed them move to the file
  where the function is finally defined). Add a check test for unique prefixes,
  a clean run, a second no-op run, and that every `pagefold_*` table has RLS.
- Verify the resulting schema against live Neon **read-only** (tables, RLS
  flags, function presence, applied-file check) without deleting data.

### P0.2 Author identity, pen names and consent records
- `0025_author_identity.sql`: `pagefold_author_profiles` (`id`, `user_id`
  unique, `slug` unique, `display_name`, `bio`, `website_url`, `status`),
  `pagefold_pen_names` (`id`, `author_id`, `name`, `slug`, `bio`, `is_default`),
  append-only `pagefold_consent_records` (`user_id`, `kind`, `version`,
  `text_hash`, `accepted_at`) with an update/delete-refusing trigger.
- Backfill one profile + default pen name per publisher/admin account or
  account with a publisher book; copy existing `pagefold_publisher_terms`
  rows into consent records; all idempotent.
- Functions: `pagefold_author_me()`, `pagefold_author_profile_save()`,
  pen-name add/update/delete, public `pagefold_author_public(slug)` and
  `pagefold_author_books_public(slug)` (only approved listings, public columns).
- Routes: `GET /v1/author/me`, `PUT /v1/author/profile`,
  `GET/POST /v1/author/pen-names`, `PATCH/DELETE /v1/author/pen-names/:id`,
  public `GET /v1/authors/:slug`, `GET /v1/authors/:slug/books`. Signed-in
  publisher or admin only (live role from Postgres). `POST /v1/publisher/terms`
  also appends a consent record. No new pages in P0.

### P0.3 Works and editions
- `0026_works_editions.sql`: `pagefold_works` (`id`, `author_id`,
  `pen_name_id`, `slug` unique, `title`, `language`, `status`),
  `pagefold_editions` (`id`, `work_id`, `publisher_book_id` unique, `format`,
  `edition_name`, `is_primary`), nullable `work_id`/`pen_name_id` on
  `pagefold_publisher_books`, backfill one work + edition per listing where
  missing.
- Helper `pagefold_edition_shelf_id(publisher_book_id)` returns the existing
  `store:pub-<id>.<format>` key so rating/progress/stats SQL has one place to
  read it; reverse lookup helper too.

### P0.4 Security, erasure and checklist
- A checklist file for new routes/pages linked from `docs/web-deploy.md`:
  route under `/v1/`, limit, RLS, erasure, export, CSP host, proxy check, i18n.
- Make erasure cover every P0 table (author profiles, pen names, consent
  records, works, editions, entitlements, ledger rules) and add a test that
  snapshots the table list so a missed table fails.
- Keep existing security behaviour and tests.

### P0.5 Shared ledger, money types, entitlements and upload gate
(shared foundations moved into P0 so later slices build on them)
- `0027_ledger_foundation.sql`:
  - Money type: a `pagefold_money` domain over `integer` with a check
    (`>= 0` where non-negative) or documented `*_pence integer` convention plus
    helper functions for formatting/rounding. Currency `char(3)` default `gbp`.
    Environment type `pagefold_money_env` as `text` check `live|simulated`.
  - `pagefold_ledger_txs` (`id text`, `environment`, `kind`, `external_id`,
    `purchase_id`, `book_id`, `author_id`, `currency`, `gross_pence`,
    `processing_pence`, `refund_pence`, `net_pence`, `author_share_pence`,
    `platform_share_pence`, `memo`, `created_at`); unique
    `(environment, kind, external_id)` where `external_id` is present.
  - `pagefold_ledger_entries` (`id bigserial`, `tx_id`, `account`
    `author|platform|processing|buyer_refund`, `owner_id`, `amount_pence`
    signed, `currency`, `line_kind`, `created_at`); append-only trigger
    refusing update/delete.
  - Split helper `pagefold_split_net(net_pence)` returns author/platform with
    rounding rule: author = floor(net/2), platform = remainder. Example 1000
    sale, 40 processing → net 960 → 480/480; 961 → 480/481. Posting function
    `pagefold_ledger_post_sale(...)` writes sale, processing fee, author share
    and platform share lines idempotently. Wiring into webhook remains P2;
    manual/simulated posting tests in P0.
- `0028_entitlements_foundation.sql`: `pagefold_entitlements` (`id`,
  `user_id`, `edition_id`, `publisher_book_id`, `source`
  `purchase|free_claim|simulated|gift`, `purchase_id`, `environment`,
  `granted_at`, `revoked_at`, `revoked_reason`), unique active per user,
  edition and environment; backfill from paid purchases; RLS owner/admin;
  `pagefold_entitlement_list()`. Access function `pagefold_publisher_access()`
  keeps its contract and additionally treats a live entitlement as `full`, so
  unpublish/removal does not remove a buyer's right. Route
  `GET /v1/me/entitlements`.
- **Upload gate in P0** (moved from P1): `0029_upload_verification.sql` adds
  `validation_status` (`pending|passed|failed`), `validation_note`,
  `extracted_at`, `sample_percent`, `sample_mode`, `sample_chapter` to
  `pagefold_publisher_books` and `pagefold_book_files` (`book_id`, `storage`,
  `object_key`, `bytes`, `sha256`, `mime`). Server-side validation module
  replaces trust in client `document`: EPUB ZIP caps (entries, uncompressed
  size, encryption), PDF checks, cover magic bytes; server builds preview and
  text from the uploaded file. Books uploaded while unverified stay blocked
  from approval (`validation_status='passed'` required) so paid content and
  previews cannot come from a client-supplied document. Existing rows are
  marked `pending` until verified lazily by admin approval; no data is
  destroyed.
- Tests: money rounding example, ledger append-only, idempotent posting,
  environment separation, entitlement survives unpublish, RLS isolation,
  upload validation rejects zip bombs/bad types and ignores client document.

**P0 external accounts:** none. **P0 legal:** consent record retention and
privacy text are drafted but public page updates come with P1. **P0 blockers:**
live Neon read access needs `DATABASE_URL` as a Freebuff project secret; Stripe
Connect, VAT/seller-of-record, DMCA agent and malware scanning remain external
and are not needed for P0.

## 4. Slice P1 — Publishing and Author Studio

Goal: author profile, pen names, upload, metadata, cover, pricing, discounts,
samples, clear non-exclusive licence, export, removal request and Author
Studio. Basic publishing is free.

- **P1.1 Style and Studio pages:** `studio.html` + `src/studio/` modules.
  Sections: Overview, Books (drafts, pending, approved, unpublished, removed),
  editor (metadata, cover, file, pricing, sample), Sales placeholder, Stats,
  Reviews placeholder, Settings (profile, pen names, licence & consent
  history, export, removal). Loading/empty/error/retry states; i18n strings.
  `publisher.html` stays the public pitch and admin review page with a Studio
  link. Studio is web-only; Tauri stays the reader.
- **P1.2 Licence, export and removal:** licence v2 text (copyright retained,
  non-exclusive distribution licence, free basic publishing, export and
  removal rights, buyers keep paid access); consent history; removal request
  hides listing, stops sales, keeps paid entitlements; author book export and
  `GET /v1/me/export`. Routes: `GET /v1/publisher/books/:id/export`,
  `POST /v1/publisher/books/:id/removal`, `GET /v1/me/export`. Tables
  `pagefold_removal_requests` (migration `0030_publishing_rights.sql`).
- **P1.3 Pricing, samples and discounts** (`0031_pricing.sql`):
  `pagefold_book_prices` (list/sale rows with dates and history, bounds 0 or
  99–9999 pence, one active list and one active sale per book), server
  `pagefold_book_price_current()`, `PUT /v1/publisher/books/:id/pricing`,
  `POST/DELETE /v1/publisher/books/:id/discounts`; store shows sale and was
  price, sample metadata from server text; Stripe price recreated on price
  change.
- **P1.4 Public pages and series:** `/authors/<slug>`, `/books/<slug>` with
  server meta via `_worker.js` like `/b/<code>`; series tables
  `pagefold_series` + items (`0032_series.sql`), routes
  `GET/POST/PUT/DELETE /v1/author/series`, `GET /v1/series/:slug`.
- **P1.5 Reviews management placeholder** (public reviews in P3).
- **Tests:** studio page states, licence consent append, export ownership
  isolation, removal keeps buyer access, pricing validation and pending rule,
  sale window, server sample, public pages meta escaping, series order.
- **Dependencies:** P0. **External:** R2 optional; virus scanning not available.
- **Legal:** publish updated terms/licence/privacy pages (draft approved by
  owner first), copyright complaint path, moderation of paid books stays.

## 5. Slice P2 — Revenue and immutable ledger

Goal: every sale, fee, refund, dispute and payout is an append-only ledger
entry; split recorded at sale time; earnings dashboard reads the ledger; a
clearly separate simulated environment; real payouts wait for Stripe Connect.

- **P2.1 Live ledger posting:** wire `pagefold_purchase_paid`, refunds,
  disputes (`charge.dispute.closed` webhook added), fee adjustments into the
  P0 ledger functions with Stripe event idempotency; admin live refund must
  call Stripe and refuse when Stripe is unset; never edit ledger rows.
- **P2.2 Simulated environment** (`0033_simulated_payments.sql`): `environment`
  on purchases and partial unique indexes per environment; `PAYMENTS_MODE`
  (`live|simulated`, unset keeps today's behaviour); `/v1/sim/checkout/...`,
  complete, refund, summary only in simulated mode; persistent "Simulated — no
  real money" label; live sums exclude simulated rows. Never on by default.
- **P2.3 Statements, earnings and payouts** (`0034_statements_payouts.sql`):
  `pagefold_statements` closed month snapshots (immutable after close),
  payout ledger entries; `GET /v1/publisher/earnings`,
  `/earnings/transactions`, `/statements`, admin `POST
  /v1/admin/statements/close`, upgraded `POST /v1/admin/payouts` (manual, live
  only, no amount above payable balance). Studio Sales section; admin ledger
  view. Real Stripe Connect behind a provider interface, not built until
  approved.
- **Tests:** 10.00 example (gross 1000, processing 40, net 960, 480/480),
  odd penny rule, duplicate webhook idempotency, refund reversal, dispute
  hold/close, statement immutability, payout cap, environment separation,
  simulated checkout never calls Stripe.
- **Dependencies:** P0 ledger/entitlements, P1 pricing. **External:** Stripe
  Connect platform approval + author KYC; simulated mode replaces unapproved
  paths. **Legal:** VAT/seller of record, 14-day withdrawal consent at
  checkout, refunds, DAC7/1099, ledger retention after erasure, simulated
  disclosure. Blockers: Connect approval, tax/legal advice.

## 6. Slice P3 — Reader ecosystem

- **Entitlements UI and export:** owned library view, `GET /v1/me/entitlements`
  used by Library, reader export of highlights/notes.
- **Public reviews** (`0035_reviews.sql`): `pagefold_reviews` (one per user per
  work, stars, title, body, status, verified purchase from live entitlement),
  `pagefold_review_reports`, `pagefold_review_replies`; public read functions
  with public display names; routes `/v1/reviews/books/:bookId`, own
  CRUD, report, author reply, admin moderation. Public aggregates stop using
  private `pagefold_ratings`.
- **Granular sync** (`0036_reader_sync.sql`): single-row functions for
  position/highlight/note/book updates via `/v1/reader/...` additive to
  `/v1/shelf`; stale whole-doc save protection; desktop/terminal unchanged.
- **Rich public book page:** `/books/<slug>` with licence line, author, series,
  sample, reviews, buy/add; `/b/<code>` keeps working.
- **Tests:** verified badge, one review per user, hidden review absent from
  public list, report limits, RLS, concurrent progress writes, shelf
  compatibility regression, page tests.
- **Dependencies:** P0, P1, P2. **External:** none. **Legal:** UGC moderation,
  public name choice, GDPR export/erasure of reviews, age 13+.

## 7. Slice P4 — Discovery and AI

- **Discovery** (`0037_discovery.sql`): Postgres full-text + trigram index on
  works; `pagefold_reading_lists` + items (editorial lists labelled); routes
  `GET /v1/discover/search`, `/v1/discover/home`, `/v1/reading-lists/:slug`;
  ranking rule published: relevance first, new independent authors get fair
  rotation, top-rated needs minimum verified reviews, no paid placement.
  Discover page, filters, pagination, series/author pages.
- **Reading AI with citations** (`0038_ai_citations.sql`): `POST /v1/ai`
  extended task or `/v1/ai/ask`; only selected passages + question leave the
  client, never a whole book; server validates returned quotes/citations
  against sent passage ranges (chapter/block/char); cache keyed by edition +
  passage hash; locked books refused; panel shows citation jumps.
- **Tests:** search fairness invariants, hidden books excluded, payload spy
  shows only passage text, invented citation dropped, locked book refused,
  cache key changes, existing AI tests green.
- **Dependencies:** P1, P3. **External:** none new (AI proxy exists).
  **Legal:** AI provider disclosure, no long copyrighted reproductions,
  ranked discovery explanation.

## 8. Slice P5 — Community

- `0039_community.sql` (`pagefold_reader_profiles`, `pagefold_follows`,
  public reading lists ownership), `0040_comments.sql` (`pagefold_comments`,
  reports, blocks), `0041_author_posts.sql`; routes under `/v1/community/*`;
  public reader profile, follow, reading lists, comments, report/block,
  admin moderation queue using `pagefold_admin_audit`; notifications through
  existing outbox.
- **Tests:** privacy defaults (lists private until shared), follow/comment
  rate limits, XSS escaping, block hides content, RLS, audit trail.
- **Dependencies:** P3, P4. **External:** manual moderation only.
  **Legal:** DSA/Wikimedia-like notice-and-action and Online Safety Act review
  before wide comments, community guidelines, data retention, copyright
  complaints extend to UGC.

## 9. Cross-slice risks

| Risk | Mitigation |
| --- | --- |
| Migrations re-run / duplicate prefix | P0.1 version table, unique numbers, single function location, guard tests |
| Client-supplied text and preview | P0.5 server extraction; approval blocked until `validation_status='passed'` |
| Base64 files in Postgres | Caps, no bytes in list queries, R2 optional migration |
| Mutable money | P0 ledger schema append-only; P2 wiring and reversals |
| DB-only refund | P2 refuses live refund without Stripe transaction |
| Whole-shelf lost updates | P3 granular functions + stale-save check |
| Public meta pages and CSP | `_worker.js` pattern, CSP updates, page tests |
| UGC XSS | `textContent` only, CSP unchanged, page tests |
| Moderation load | Pre-review paid books, report queue, fast hide, audit |
| Simulated/live confusion | Separate column/routes, persistent label, tests |
| Web 220 KiB first-load budget | Separate entries, lazy modules, existing CI check |
| Docs drift | Update README/worker README/privacy/terms per slice |

## 10. External accounts, approvals and simulation

| Item | External? | If not available |
| --- | --- | --- |
| Stripe live Checkout | Already configured | 503 `PAYMENTS_NOT_SET_UP` |
| Stripe Connect payouts + author KYC | **Yes, approval** | Manual ledger payouts; simulated environment |
| VAT/seller-of-record and tax advice | **External advice** | Keep current GBP sales; no tax claim; simulator |
| Cloudflare R2 storage | **Yes, account** | Base64 in Postgres within caps |
| Malware scanning | **Yes, service** | Structural validation; state gap; manual review |
| US DMCA agent registration | **Yes, fee/address** | rights@pagefold.app workflow only |
| Brevo sender domain | Optional existing account | Existing mail path; "off" when unset |
| Legal review of terms/privacy | **Yes, advice** | Draft texts for approval before publishing |

P0–P5 (except Connect payouts, R2 storage and scanning) can be built and
tested without new external accounts.

## 11. Blockers and open decisions (owner: Artem)

1. Stripe Connect approval and platform legal entity before real payouts.
2. Seller of record and VAT before tax-inclusive claims and EU/UK sales changes.
3. DMCA agent registration (US address, fee).
4. Malware scanning service choice; structural checks only until then.
5. R2 decision and bucket policy.
6. Legal-reviewed withdrawal-right wording and checkout consent.
7. Public API/MCP free publish must require accepted licence v2.
8. Live Neon read verification requires `DATABASE_URL` in project secrets.
