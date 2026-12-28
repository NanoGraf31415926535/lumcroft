# P4 discovery and reading AI

Status: implemented on `dev/publishing-ecosystem`. Plan: [publishing-ecosystem-plan.md](plans/publishing-ecosystem-plan.md) §7.

## Discovery

- `db/migrations/0037_discovery.sql` defines public SQL functions over approved
  stored books and their metadata:
  - `pagefold_discover_search(query, sort, category, tag, free, limit, offset)`
    matches title, author, pen name, category, tag and description. Sorts:
    `relevance` (default), `newest`, `fair`, `price_low`, `price_high`,
    `title`. Returns `books`, `total`, and the published `ranking` rule.
  - `pagefold_discover_home()` returns three section spots: `new_releases`,
    `fresh_voices` (recent complete books from new independent authors,
    rotated each ISO week) and `hidden_gems` (complete books with few ratings).
    A book appears in at most one spot. No paid placement exists.
  - `pagefold_discover_book(id)` returns the rich public book page from stored
    rows only: title, author, pen name, author page link, description,
    categories, tags, series, price, cover, sample/preview from the stored
    `preview_json`, verified status, access and share data. No placeholder
    values and no file bytes.
- Fair ranking: relevance first, then freshness and completeness (description,
  cover, tags, categories, sample, length, series) with popularity capped to a
  tiny tiebreak. A newly published complete book can outrank an older popular
  one.
- Free books are readable without an account. Paid books show their stored free
  sample/preview without an account.
- Worker routes (`apps/worker/src/discovery.ts`, public): `GET /v1/discover/search`,
  `GET /v1/discover/home`, `GET /v1/discover/books/:id`.
- Browser: the store page shows the three discovery spots, a sort control, a
  tag filter, and sends search and subject queries through server discovery.
  The book page shows series, author page and verified title/author from
  discovery, and still shows the stored free preview of a paid book.

## Reading AI with citations

- `POST /v1/ai/ask` (`apps/worker/src/ai-ask.ts`) accepts a question and up to 8
  selected passages (2,000 chars each, 12,000 total). Only those passages and
  the question are sent to the provider; a whole book is never accepted or
  forwarded.
- Locked publisher books are refused (403) before any provider call. Owners,
  admins, free approved books and bundled public-domain books are allowed;
  signed-out visitors can ask about free books only.
- Providers: primary uses `AI_BASE_URL`/`AI_PROXY_SECRET`/`AI_MODEL` (or the
  `AI_SERVICE` binding). On network error, non-2xx, timeout or empty answer,
  the fallback `AI_FALLBACK_URL`/`AI_FALLBACK_SECRET`/`AI_FALLBACK_MODEL` is
  tried. With no provider configured the route answers 503 with the honest
  sentence "The AI helper is not set up on this service yet. No AI provider is
  configured." and spends nothing.
- Citations: the model returns `{answer, citations:[{passage, quote}]}`. The
  server checks each citation against the sent passage text and range, refines
  `start`/`end` to the quote, and drops invented or out-of-range citations.
  The answer carries `{answer, citations:[{chapter, block, start, end, quote}],
  dropped, cached, provider}`.
- Cache: `ai_ask_cache` in `db/migrations/0038_ai_citations.sql`, keyed by
  book/edition, title, question, ordered passage text and ranges, and model.
  Same question and passages return `cached: true` without a provider call.
- Browser AI panel: "Ask about this book" sends up to 4 chunks of the open
  chapter with the question only when the reader clicks. Citations show the
  chapter and quote and jump to that place; the reader's place is not changed
  until a citation is clicked. Errors from the helper, including the
  unconfigured-provider message, are shown as they are.

## P3 browser reader gap

- `apps/desktop/src/platform/web-api.ts` was split into small modules
  (`web-reader.ts`, `web-services.ts`, `web-helpers.ts`, `web-fetch.ts`,
  `web-store-util.ts`, `web-discover.ts`).
- The browser now saves position, highlights, notes and collection membership
  through the single-row `/v1/reader/*` routes and updates only the local cache;
  it no longer PUTs the whole shelf for those writes. `reader-sync.test.ts`
  proves a position saved on device A returns after closing, on a fresh sign-in
  and on a new session cookie.

## Not in this slice / blocked

- No AI provider key is set in this workspace, so the live model path is not
  exercised against a real provider; tests use stubbed fetch.
- The browser UI was not viewed in a browser during this work.
- Existing external blockers remain: Stripe Connect/KYC payouts, live Stripe
  key for live refunds, tax/legal advice, DMCA, malware scanning/R2, live DB
  `DATABASE_URL`, and production deploy.
