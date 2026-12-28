# Publishing ecosystem checklist

Every new Worker route, database table or page in this work must pass this
checklist before it is deployed. P0 adds no new pages. P1 and later slices add
rows here as they land.

## Routes added in P0

| Route | Auth | Limit | RLS | Erasure | Export | CSP host | Proxy check | i18n |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `GET /v1/author/me` | Session, publisher or admin role checked in Postgres | Existing session/IP limit (`allowVisitor` pattern) | `pagefold_author_profiles`, `pagefold_pen_names` owner or admin | Author profile, pen names cascade on account erasure; consent and ledger kept append-only | Profile and pen names returned as JSON | Same Worker origin (`PAGEFOLD_ALLOWED_ORIGIN`) | Covered by Worker; no direct browser-to-database path | No new strings in P0; P1 adds UI strings to desktop/web catalogs |
| `PUT /v1/author/profile` | Same | Same | Same | Same | Same | Same | Same | Same |
| `GET /v1/author/pen-names` | Same | Same | Same | Same | Same | Same | Same | Same |
| `POST /v1/author/pen-names` | Same | Same | Same | Same | Same | Same | Same | Same |
| `PATCH /v1/author/pen-names/:id` | Same | Same | Same | Same | Same | Same | Same | Same |
| `DELETE /v1/author/pen-names/:id` | Same | Same | Same | Same | Same | Same | Same | Same |
| `GET /v1/authors/:slug` | Public | Sessionless read, existing Worker/IP limit pattern | Security definer, active profile, public columns only | No personal data beyond the public profile | Public JSON | Same | Same | Same |
| `GET /v1/authors/:slug/books` | Public | Same | Security definer, approved listings only | Same | Public JSON, no file or full text | Same | Same | Same |
| `GET /v1/me/entitlements` | Session | Existing session limit | `pagefold_entitlements` owner or admin | Entitlements deleted on account erasure | Active entitlements as JSON | Same | Same | Same |
| `POST /v1/publisher/terms` (existing) | Session, publisher | Existing | Trigger appends to `pagefold_consent_records` | Publisher terms row deleted; consent records kept append-only | Terms acceptance returned | Same | Same | P1 updates terms text |

Uploads (`POST /v1/publisher/books`, `PUT /v1/publisher/books/:id`) now run
server-side validation: EPUB ZIP caps (entries, uncompressed size, encryption,
unsafe paths, compression ratio), server-side EPUB text extraction with the
browser `document` ignored, PDF header/EOF/encryption/page cap checks, and
cover magic-byte matching. A book cannot be approved while
`validation_status = 'failed'`; a `pending` row is verified by admin approval.

## Routes and tables added in P1 (independent publishing, Author Studio)

Migrations: `0030_publishing_rights.sql` (removal requests, licence consent,
work sync, pen set), `0031_pricing.sql` (price history, sale windows, samples,
store/checkout sale prices), `0032_series_export_public.sql` (series, public
work/author/series pages, Studio overview, exports) and
`0033_publish_review.sql` (API/MCP free publish now waits for review). Old
copies of moved functions were removed from `0013`, `0014` and `0023`; every
function now has one definition.

| Route | Auth | Limit | RLS | Erasure | Export | CSP host | Proxy check | i18n |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `GET /v1/studio/overview` | Session, publisher or admin role | Existing session limit | Security definer, own books and author profile only | N/A, reads only | Included by `/v1/me/export` | Same origin | Worker only | Desktop/web catalogs |
| `GET /v1/publisher/me`, `POST /v1/publisher/terms` | Session, publisher | Existing | Consent append-only | Consent records retained | Consent history in `/v1/me/export` | Same | Worker only | Same |
| `GET/PUT /v1/publisher/books/:id/pricing` | Owner or admin | Existing | `pagefold_book_prices` owner or admin | `pagefold_book_prices` deleted on erasure | Pricing history in book export | Same | Worker only | Same |
| `POST/DELETE /v1/publisher/books/:id/discounts` | Owner or admin | Existing | Same | Same | Same | Same | Worker only | Same |
| `GET /v1/publisher/books/:id/export` | Owner or admin | Existing | Security definer, own book only | Book data deleted on erasure | Book, cover, file, text, work and prices as JSON attachment | Same | Worker only | Same |
| `POST /v1/publisher/books/:id/removal` | Owner or admin | Existing | `pagefold_removal_requests` owner or admin | `pagefold_removal_requests` deleted on erasure; buyer entitlements kept | Request and book state in exports | Same | Worker only | Same |
| `GET /v1/me/export` | Session | Existing | Security definer, own account only | N/A, reads only | Account, books, consents, entitlements | Same | Worker only | Same |
| `GET/POST/PUT/DELETE /v1/author/series` and `/v1/author/series/:id` | Session, publisher | Existing | `pagefold_series`, `pagefold_series_items` owner or admin | Both tables deleted on erasure | Series in `/v1/me/export` and Studio | Same | Worker only | Same |
| `GET /v1/books/:slug`, `GET /v1/series/:slug` | Public | Sessionless store limit | Security definer, approved works only | No private data | Public JSON, sample only | Same | Worker only | Same |
| `GET /v1/authors/:slug`, `GET /v1/authors/:slug/books` | Public | Sessionless store limit | Security definer, approved works and public profile only | Same | Public JSON, no full text or stats | Same | Worker only | Same |

P1 pages: `studio.html` (Author Studio), `author.html` (public author page)
and `book.html` (public work page), served by the web Worker and built as
separate Vite entries. Readers get 403 on Studio, pricing, removal, export and
series routes. Free and paid books both wait in `pending` review before the
store or public work page shows them, and a pricing or metadata change to an
approved book sends it back to review. Public titles and authors come from the
verified file metadata when it is present; choosing a pen name sets the public
author name.

## Per-change checks

- [ ] Route lives under `/v1/` and is listed above with its auth rule.
- [ ] Rate or quota limit is applied (existing limiter, no new paid service).
- [ ] Every new `pagefold_*` table has RLS enabled and forced, with owner/admin policies.
- [ ] Account erasure covers the table, or the table is append-only and documented as retained (consent records, ledger transactions and entries).
- [ ] Export of the account's data is defined or explicitly deferred with a slice.
- [ ] The page/route uses only allowed CSP hosts; no new third-party origin.
- [ ] The browser never talks to Postgres directly; the Worker is the only proxy.
- [ ] New user-facing text is added to the i18n catalogs with a fallback string.
- [ ] Automated tests cover the new behaviour and the full Worker suite is green.

## Migrations and live verification

- `npm run migrate` uses `schema_migrations`: each file runs once in its own
  transaction, and recorded files are skipped. A legacy database runs every
  file once safely because all pre-P0 files are idempotent.
- Each SQL function has one definition in one migration file. Moving or
  evolving a function later means removing the old definition from the old file
  and defining the replacement in one new numbered file.
- `npm run verify-schema` is read-only. It reports tables, RLS flags, missing
  functions and unrecorded migrations. It needs `DATABASE_URL` set as a project
  secret. Without that secret, live Neon verification is blocked.

## Blockers and decisions for Artem

- **Live Neon verification:** `DATABASE_URL` is not available in this
  environment. Run `npm run verify-schema` (read-only) with the secret set.
- **Consent record retention:** consent records and ledger rows are kept
  append-only under the anonymous account tombstone after erasure. Confirm this
  with the privacy notice text in P1.
- **PDF text extraction:** the Worker extracts EPUB text on the server and uses
  admin approval as the lazy verification for pending PDFs. Full server-side
  PDF text extraction is not added in P0.
- **Stripe Connect payouts, VAT/seller-of-record, DMCA agent and malware
  scanning:** external accounts and legal decisions, unchanged from the plan.

## P1 blockers and decisions for Artem

- **Public API/MCP licence v2:** API/MCP publish still accepts the existing
  API key flow and free publish now enters review, but requiring accepted
  licence v2 there is not enforced yet (plan section 11 item 7).
- **Licence and privacy wording:** the 2026-12-28 distribution licence and
  public pages are plain drafts for Artem's legal review; no legal compliance
  is claimed.
- **Stripe Connect payouts, VAT/seller-of-record, DMCA agent, malware scanning
  and R2:** external accounts or legal decisions, unchanged from P0.
- **PDF server text extraction:** PDFs still rely on admin review for text and
  metadata; EPUB metadata comes from the OPF.
- **Live Neon verification:** still needs `DATABASE_URL` set as a project
  secret to run `npm run verify-schema`.
