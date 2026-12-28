# P3 reader ecosystem

Status: implemented on `dev/publishing-ecosystem`. Plan: [publishing-ecosystem-plan.md](plans/publishing-ecosystem-plan.md) §6.

## Owned library and entitlements

- A live paid purchase grants one live entitlement (`source = purchase`) through
  the `pagefold_purchases_entitlement` trigger in
  `db/migrations/0036_reader_library.sql`. The grant is idempotent and is visible
  in `GET /v1/me/entitlements` and `GET /v1/reader/library`.
- `GET /v1/reader/library` lists live entitlements only. Simulated rights stay in
  their own environment and never appear as owned books or open a file.
- Unpublishing a listing keeps the live entitlement and file access for buyers.
- A full refund revokes the live entitlement (`revoked_reason = refunded`) and
  closes file and content access. A disputed charge holds the right; a won
  dispute reactivates the same entitlement row, and a lost dispute keeps it
  closed. A partial refund keeps the purchase paid and the right active.
- An admin can give a live gift with `POST /v1/admin/gifts`
  (`{ "email": "...", "book_id": "..." }`, `pagefold_gift_grant`). A gift is its
  own right: refunding a purchase does not remove a gift. Gift holders count as
  owners in the store (`owned` and `can_read`) and cannot start a second
  checkout for the same book.
- `author.html` is the committed public author page template at
  `/authors/<slug>` (loaded by `vite.web.config.ts` and tested in
  `apps/desktop/tests/public-pages.test.ts`); it is needed, not dead.

## Progress, highlights, notes and collections

- Single-row reader routes write one row under the signed in account:
  - `POST /v1/reader/position` saves exact chapter, block and percentage
    (0..1) and updates `last_read`.
  - `POST /v1/reader/highlights` and `DELETE /v1/reader/highlights/:id`.
  - `POST /v1/reader/notes` and `DELETE /v1/reader/notes/:id`.
  - `POST /v1/reader/collections`, `DELETE /v1/reader/collections/:id`,
    `POST /v1/reader/collections/:id/books` (`member: true|false`).
- These rows are read back through `GET /v1/shelf` on any device, so progress
  and marks survive sign out and a fresh sign in. Writes are additive to the
  whole-document shelf route and do not replace other shelf rows.
- Highlights, notes, positions and collections are private to the owner through
  RLS and explicit owner checks in every function. Nothing is public.
- The existing browser shelf (`apps/desktop/src/platform/web-api.ts`) keeps
  saving the whole shelf document, so progress, highlights, notes and
  collections still work there. The single-row routes are additive and ready
  for clients that want to write one row at a time.

## Notification list page

- The in-app Notifications page already routes through the rail item, the header
  bell and the command palette (`apps/desktop/src/shell.ts`,
  `apps/desktop/src/navigation.ts`), and lists, reads and marks notifications
  read through `/v1/notifications*`. `apps/desktop/tests/notifications-page.test.ts`
  locks the route, the private list calls and the local-only links in place.

## Not in this slice

- Public reviews and review moderation (plan P3 reviews) are not built here.
- The public reader UI was not opened in a browser during this work; the route
  and persistence tests are automated.
