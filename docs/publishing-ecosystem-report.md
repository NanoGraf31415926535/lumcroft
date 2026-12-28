# Lumcroft publishing ecosystem: final engineering report

Date: 28 December 2026. Branch: `dev/publishing-ecosystem` (not merged, not
deployed). Plan: [plans/publishing-ecosystem-plan.md](plans/publishing-ecosystem-plan.md).
Audit: [plans/publishing-ecosystem-audit.md](plans/publishing-ecosystem-audit.md).

This report states what was built for P0 to P5, what was tested and how, what
was not tested, what is simulated, and what is blocked on an owner decision or
an external account. A thing is called tested only when an automated test ran
against it in this repository and passed. Nothing here was deployed to
production, released, or tried on a phone.

## 1. Status by slice

| Slice | State | Short honest summary |
| --- | --- | --- |
| P0 foundation | Built, tested | Versioned migrations, unique migration numbers, one SQL definition per function, RLS check test, author profiles and pen names, works and editions, ledger tables, entitlements, upload verification. |
| P1 publishing and Author Studio | Built, tested | Author Studio pages, non-exclusive licence v2 with consent history, export and removal request, price/sale history, series, public author and book pages, server-side upload checks. External pieces (R2, malware scanning, legal text) are blocked. |
| P2 revenue and payout | Built, tested; real payouts blocked | Live append-only ledger, refund/dispute reversals, closed statements, manual payouts capped at payable balance, separate labelled simulated environment. Stripe Connect payouts and live refunds without a live key are not available. |
| P3 reader ecosystem | Built, tested | Live entitlements and owned library, gifts, single-row progress/highlights/notes/collections, entitlements list, notifications page. Public reviews were moved to P5. Browser UI not viewed in a browser. |
| P4 discovery and AI | Built, tested with stubbed provider | Server search, home section spots, rich discovery book, fair ranking, reading AI with validated citations and cache. No AI provider key was set, so the live provider call was not exercised. |
| P5 community | Built, tested at SQL and Worker API level; UI source checked only | Reviews and ratings, bought mark from live entitlements, one author reply, comments, reports, admin moderation queue with audit, blocks, reader profiles, follows, reading lists, book clubs, author updates, rules consent, rate limits, public community and report pages, book/author page additions, footer links. |

## 2. P5 community: what was built

### Migrations

- `db/migrations/0039_community.sql`: community rules and consent records
  (`pagefold_community_consents`), reader profiles (private by default),
  follows, reading lists and items, book clubs and members, reviews with the
  one-review-per-reader-per-book unique key, the live bought check, the review
  list and rating map, the single author reply, and the per-account rate limit
  helper on `auth_tries`.
- `db/migrations/0040_comments.sql`: comments on reviews, reports (review,
  comment, author update, and public copyright and abuse notices), personal
  blocks, the admin moderation queue, the moderation action with a required
  reason, the notification to the post author, and the moderation audit list.
  Every hide, restore, remove and dismiss writes a `pagefold_admin_audit` row
  with the report id, target type and id, reason, previous status, new status
  and actor id.
- `db/migrations/0041_author_posts.sql`: short author updates (1 to 500
  characters), approved-author check, follower notifications through
  `pagefold_notification_add`, public author updates list and the follower
  feed.

Every new `pagefold_*` table has row level security enabled and forced with an
owner/admin policy. The existing migration guard test (unique function names,
one definition per function, idempotent re-run, RLS everywhere) passes with the
three files.

### Rules and consent

- The rules text and version are read from `GET /v1/community/rules`. The text
  includes the honest-review point, the no-spam and no-abuse points, the
  copyright notice address `rights@pagefold.app`, and the notice that a
  moderator may hide or remove content and records why.
- Posting a review, a reply, a comment or an author update requires the
  current rules version to be accepted (`POST /v1/community/consent`). Without
  it the Worker answers 403 with `needs_consent: true` and the rules link, so
  the page can ask the reader to accept the rules. Reporting does not require
  consent.

### Reviews and ratings

- One review per reader per book: `pagefold_reviews` has
  `unique (book_id, reviewer_id)`. Saving again updates the same row (rating,
  body, timestamp) instead of adding another review. Rating is an integer from
  1 to 5. Review text must be 20 to 2000 characters; the Worker strips control
  characters. Only approved books can be reviewed.
- A hidden review stays hidden when its author edits it, and a removed review
  cannot be edited back into view. A moderator can restore it.
- The "Bought it" mark is not stored. `pagefold_review_bought` reads
  `pagefold_entitlements` for `environment = 'live'`, `revoked_at is null` and
  `source in ('purchase', 'gift', 'free_claim')`. A simulated entitlement never
  gives the mark; revoking a live entitlement removes the mark on the next read
  without changing the review.
- The book author can reply once. The SQL function checks that the caller owns
  the book (or is an admin), refuses a second reply, and sends the reviewer a
  notification through the outbox.
- Ratings feed the store and book pages: `pagefold_community_rating_map()`
  aggregates visible reviews per book. `apps/worker/src/discovery.ts` merges it
  over the older shelf-rating aggregate for `/v1/discover/search`,
  `/v1/discover/home` and `/v1/discover/books/:id`, only when a book has at
  least one visible review. Books without reviews keep their existing numbers.
  The public book page `/books/<slug>` shows the review list and summary; the
  in-app store book page also takes the review rating from `discoverBook` when
  present. The public review endpoint is `GET /v1/community/reviews?book=<id>`.

### Reporting and moderation

- Any signed-in reader can report a review, a comment or an author update with
  `POST /v1/community/reports`. The same reader reporting the same target while
  a report is open gets the existing report back instead of a duplicate.
- Copyright and abuse notices work signed out; they require a contact email
  with an `@` and at least 10 characters of detail. They are stored in the same
  `pagefold_community_reports` table with `target_type` `copyright` or `abuse`.
- The moderation queue is `GET /v1/community/moderation/queue?status=open`
  (also `actioned`, `dismissed` or `all`, admin only). Each row carries the
  report and a snapshot of the target (text, its current status, book title or
  author).
- `POST /v1/community/moderation/reports/:id/act` accepts `hide`, `restore`,
  `remove` or `dismiss`. Hide, restore and remove require a reason of at least
  3 characters; dismiss defaults to "No action needed". A copyright or abuse
  report has no post, so it can only be dismissed as handled. A handled report
  cannot be handled twice.
- Every action writes a `pagefold_admin_audit` row with action
  `community_hide`, `community_restore`, `community_remove` or
  `community_dismiss`, and the target is the reported item id (or the report id
  when there is no item). The detail carries the report id, target type, reason,
  previous status and new status. The post author is notified with the reason
  for hide, restore and remove. The audit list is
  `GET /v1/community/moderation/audit` (admin only, last 200 community rows).
- Both footers (site footer and signed-in app footer) carry "Community",
  "Community rules" and "Report abuse or copyright". The public book page has a
  "Report abuse or copyright on this book" link and per-review and per-comment
  report links. `/report.html` records where reports go: the admin moderation
  queue, the admin audit trail, the author notification, and the
  `rights@pagefold.app` address for copyright notices.

### Blocks

- A signed-in reader can block or unblock another reader
  (`GET/POST /v1/community/blocks`). Blocks are personal: reviews and comments
  in either direction between the two accounts are hidden in the review list
  and comment list for the signed-in viewer only. Public and other readers'
  views are unchanged. Blocking yourself or an unknown user is refused.

### Author updates and follows

- Only an approved author can post: an active `pagefold_author_profiles` row
  plus at least one approved `pagefold_publisher_books` row they publish or
  wrote through `pagefold_works`. Updates are plain public text, 1 to 500
  characters, require rules consent and are rate limited.
- Follow/unfollow uses the author slug (`POST /v1/community/follows`).
  `GET /v1/community/feed` returns visible updates from followed active
  authors. Each new update creates an `author_update` notification for every
  follower through the existing outbox. Followers are not notified when
  someone follows them (not built).
- `GET /v1/community/authors/:slug/updates` is public and returns visible
  updates plus follower count, whether the caller follows, whether the caller
  is the owner and whether they can post. `GET /v1/community/authors/updates`
  is the owner's own list, including hidden or removed statuses. Only the
  owner can delete their update.
- Reporting and hiding an update hides it from the public page and the feed
  and leaves it in the owner's list with its status. Every moderation action on
  an update is audited.

### Reading lists, reader profiles and book clubs

- Reader profiles are private by default (`is_public = false`). A private
  profile returns 404 from `GET /v1/community/profiles/:slug` to everyone except
  its owner and admins. Until a reader makes the profile public, their display
  name on reviews, comments, list pages and club member lists is
  "A Lumcroft reader".
- Reading lists are private on creation: `is_public` defaults to false and the
  API returns no share link until the owner sets `public: true`. A shared list
  is read at `GET /v1/community/lists/shared/:slug` and its public link is
  `/community.html?list=<slug>`. A private list answers 404 to other readers
  and to signed-out visitors. Only the owner can add or remove books, edit the
  title, description and visibility, or delete the list. Only approved books
  can be added; a list holds at most 200 books.
- Book clubs are created with a name, a description and an optional current
  approved book. A club is private on creation with a generated 8-character
  join code. A private club answers 404 to signed-out visitors and non-members;
  joining needs the code. When the owner makes the club public, any signed-in
  reader can see and join it, and the join code is hidden from non-members and
  signed-out visitors. Members can leave; the owner cannot leave their own
  club. Only the owner can edit the club. A club holds at most 200 members. The
  public link is `/community.html?club=<slug>`.
- The public reader profile link is `/community.html?reader=<slug>`.

### Rate limits

All counters live in `auth_tries` and are per account, per action, in fixed
windows. A refused request raises SQLSTATE `PT429`, mapped to HTTP 429 with an
honest "too fast" message. The increments of a refused request roll back with
its transaction, so the next try still meets the same limit.

| Action | Limit per account |
| --- | --- |
| New review (editing your own review is not counted) | 3 per 10 minutes |
| Comment on a review | 10 per 10 minutes |
| Author update | 5 per hour |
| Report (signed in) | 10 per hour |

Copyright and abuse notices sent signed out are not rate limited; they are
limited by the required contact email and detail length. That is a known gap
if the public form is abused.

### Worker routes

All routes are under `/v1/community/*` in `apps/worker/src/community.ts`,
mounted in `apps/worker/src/api.ts` before the sign-in barrier with an optional
session owner, so public reads work signed out and every write is scoped to the
session owner in the Worker and in Postgres.

- Rules and consent: `GET /v1/community/rules`, `GET/POST /v1/community/consent`.
- Reviews: `GET/POST /v1/community/reviews`,
  `POST /v1/community/reviews/:id/reply`,
  `GET/POST /v1/community/reviews/:id/comments`.
- Reports and blocks: `GET/POST /v1/community/reports`,
  `GET/POST /v1/community/blocks`.
- Profiles: `GET/POST /v1/community/profile`,
  `GET /v1/community/profiles/:slug`.
- Lists: `GET/POST /v1/community/lists`, `DELETE /v1/community/lists/:id`,
  `POST /v1/community/lists/:id/books`,
  `GET /v1/community/lists/shared/:slug`.
- Clubs: `GET/POST /v1/community/clubs`, `GET /v1/community/clubs/shared/:slug`,
  `POST /v1/community/clubs/shared/:slug/join`,
  `POST /v1/community/clubs/shared/:slug/leave`.
- Authors and feed: `GET/POST /v1/community/follows`,
  `GET /v1/community/authors/:slug/follow`,
  `GET /v1/community/authors/:slug/updates`, `GET/POST /v1/community/authors/updates`,
  `DELETE /v1/community/authors/updates/:id`, `GET /v1/community/feed`.
- Admin moderation: `GET /v1/community/moderation/queue`,
  `POST /v1/community/moderation/reports/:id/act`,
  `GET /v1/community/moderation/audit`.

### Web pages

- `community.html` + `src/community-main.ts`: rules and consent; a shared list,
  club or reader profile from the link; reader profile form; reading lists with
  add/remove book, make public/private, copy link and delete; book clubs with
  create, join (code for private, button for public), leave, join code, make
  public/private and copy link; feed; follow list with unfollow; author update
  form and own updates; and, for an admin, the moderation queue with Hide,
  Restore, Remove and Dismiss plus a reason field and the audit list.
- `report.html` + `src/report-main.ts`: report form for reviews, comments,
  author updates, copyright notices and abuse reports, with the target id
  prefilled from the link and the "Where reports go" section.
- `public-book-main.ts`: reviews and rating summary, review form (create or
  update), "Bought it" mark, the author's reply and reply form, comments and
  comment form, report links and the book report link.
- `public-author-main.ts`: follower count, Follow/Unfollow, updates list,
  owner post form and delete, hidden status and report links.
- `pages/store-book.ts`: the in-app store book page takes the review rating
  from discovery when the book has visible reviews.
- Both footers: Community, Community rules and Report abuse or copyright.

## 3. P0 to P4: honest recap

- **P0:** migration runner records files in `schema_migrations`, migration
  numbers are unique, each SQL function has one definition, and a test fails if
  any `pagefold_*` table lacks RLS. Author profiles, pen names, works, editions,
  consent history, ledger tables, entitlements and upload verification are in
  place with Worker tests. Admin accounts are still driven by the SQL admin
  email triggers (a role table is a later change).
- **P1:** Author Studio page and modules, licence v2 with consent records,
  book export and removal request, price and sale history, series, public
  author and book pages, and structural upload validation are built and tested
  in the Worker and desktop suites. Real money is not handled here; R2 storage,
  malware scanning and legal review of the public terms remain blocked (see
  section 7).
- **P2:** sales, fees, refunds, disputes, statements and manual payouts are
  posted to an append-only ledger; closed statements cannot be changed; a
  simulated environment is off by default and visually labelled. Real
  automatic payouts are not built (Stripe Connect and KYC needed). Admin live
  refunds without a live Stripe key are recorded as simulated and labelled,
  not as live refunds.
- **P3:** live entitlements and owned library, gift grants, single-row
  progress, highlights, notes and collection membership, entitlements list and
  the notifications page are built and tested. The browser reader uses the
  single-row routes. Public reviews and moderation were not in P3; they are
  delivered by P5. The P3 browser UI was not viewed in a browser during that
  work.
- **P4:** discovery search, home sections, the rich discovery book, the fair
  ranking rule, and reading AI with server-checked citations and a cache are
  built and tested. No AI provider key is set in this workspace, so the live
  provider call was not exercised; tests stub the provider fetch. The P4
  browser UI was not viewed in a browser during that work.

## 4. What was tested in this mission, and how

All tests use PGlite (Postgres in WebAssembly) and real migrations, the app
role and row level security. No test touches a live service.

### Worker (`apps/worker`)

- `npm run check` (`tsc --noEmit`): passed.
- `npm test`: full Worker suite. See the count at the end of this section.
- New P5 tests:
  - `tests/p5-community.test.ts` (7 tests): rules and consent gate (including
    unsigned 401 and wrong version 400); one review per reader per book
    (database row count and same id on update), 20 to 2000 character limits,
    rating 1 to 5 limits, draft and missing books refused; bought mark from a
    live purchase entitlement and a live gift only, never from a simulated
    entitlement, and removed live after a refund revokes the entitlement; one
    author reply, second reply 409, non-author 403, notification to the
    reviewer; store search, discovery book and book-page rating summary fed by
    visible reviews, older numbers kept for books without reviews, hidden
    review removed from the aggregate; report creation, duplicate open report,
    non-admin 403, queue content, reason required, hide/restore/remove,
    double-handling refused, removed review cannot be edited back, comment
    hide/restore, author notification with reason, audit rows with reason and
    before/after status; signed-out copyright and abuse reports with contact
    and detail checks, dismiss only for notices, queue status filters and
    dismiss audit.
  - `tests/p5-social.test.ts` (6 tests): author updates allowed only for an
    approved author (active profile plus approved book), consent gate, 1 to
    500 character limits, public visibility, follow/unfollow, per-account feed,
    follower notification only for followers, hidden update gone from public
    page and feed but kept in owner list, restore, owner-only delete, report
    and audit for updates; reading lists private on create with no share link,
    owner-only add/remove/edit/delete, private list 404 to others and signed-out
    visitors, public share link and list contents, duplicate title gets a new
    slug, private reader profile 404 until made public, owner name on a list
    shown only when the profile is public; book clubs private with a join
    code, hidden from signed-out and non-members, wrong/missing code 403,
    joining twice harmless, members see the join code, non-owner cannot edit,
    owner makes it public and changes the current book, signed-out view hides
    the join code, signed-in non-member joins a public club, public and
    personal club lists, member can leave, owner cannot leave; spam limits
    (3 reviews per 10 minutes, editing still allowed, another account
    unaffected; 10 comments per 10 minutes; 5 author updates per hour) and the
    counter rows; blocks hide the blocked reader's review and comments for the
    blocker only, unblock restores, block list, self-block 400, unknown user
    404; comments need consent and a visible review, review author notified,
    empty and over-long comments refused, comments refused on a hidden review.
- Other Worker tests (P0 to P4 and earlier) also ran in the same full suite.

### Desktop (`apps/desktop`)

- `npx tsc --noEmit`: passed.
- `npm test`: 342 tests passed, 0 failed. That includes the updated
  `tests/app-footer.test.ts` (new footer links) and the new
  `tests/p5-ui.test.ts` (8 tests): community and report pages exist, load their
  entry and styling, and use `textContent` with no native dialogs; both footers
  link Community, Community rules and Report abuse or copyright; the public
  book page source contains the reviews endpoint, the bought mark, comments,
  author reply, report links and the consent link; the public author page
  source contains updates, follow/unfollow, the approved-author note, the
  update report link and the consent link; the community page source calls
  every community endpoint and includes privacy defaults, share links, join
  codes, moderation actions, the reason field, the audit and the admin gate;
  the report page records reports and says where they go; the in-app store book
  page shows the community review rating; and the new pages do not call author
  or publisher tools.

## 5. What was not tested, and why

- **The new and changed web pages were not opened in a browser or on a phone.**
  No dev server or screenshot session was run for this slice. The desktop checks
  are type checks plus source-level tests; they prove the code compiles, the
  endpoints are called and dangerous APIs are absent, not that the layout looks
  right or that every button works in a browser. CSS classes reuse the existing
  public page styles; no new stylesheet rules were added, so some elements may
  look plain until the pages are viewed.
- **The web build was not produced.** `vite build --config vite.web.config.ts`,
  the 220 KiB first-load budget check and CSP/headers checks were not run in
  this slice. The two new HTML entries are added to the web build inputs.
- **No live Neon database check.** `DATABASE_URL` is not available in this
  workspace, so migrations 0039 to 0041 ran in PGlite only. Idempotent re-run is
  covered by the migration test in PGlite, not on Neon.
- **No live Stripe, mail or AI provider call.** Stripe live refunds, Connect
  payouts, Brevo email delivery and the AI provider path are not exercised; the
  existing tests stub or skip them, and the live keys are not set here.
- **Notification emails.** The new notifications are written to the outbox and
  were checked in the notification list API. No email was sent; mail delivery
  needs the mail provider and sender domain.
- **No phone manual run.** Section 8 is the checklist; it has not been carried
  out.
- **Account erasure and data export for community content.** The
erase-account flow in `apps/worker/src/api.ts` was extended to delete the
reader's reviews, comments, author updates, own reports, blocks, consents,
follows, reading lists (with their items), club memberships, owned clubs and
reader profile; the P0 erasure test checks the table snapshot, but it erases a
publisher who has no community rows, so erasure with real reviews, comments
and clubs was not exercised. Deleting a review also deletes other readers'
comments on it and leaves reports other people filed about the erased item as
moderation records with no target. Data export and the privacy page text were
not extended for community data. This needs an owner decision and a dedicated
test before wide use.
- **XSS escaping** is enforced by using `textContent` only and is checked by
  source test; no browser-level script injection test was run.
- **No production deploy, no release, no spend, no external account, no
  secret, no screenshot** was made, by mission rule.

## 6. What is simulated

- The P2 simulated money environment: when `PAYMENTS_MODE=simulated` is set on a
  non-production deployment, `/v1/sim/*` sells and refunds with fake money in
  `environment = 'simulated'`, labelled "Simulated — no real money". It never
  grants live access, never counts in live earnings and never appears on the
  live storefront. Simulated entitlements do not give the "Bought it" mark in
  P5.
- An admin refund without a live Stripe key is recorded as a simulated refund
  and labelled, not as a live Stripe refund.
- Worker tests use PGlite and stubbed provider fetches; they are real database
  tests but not live-service tests.

## 7. Blocked items that need Artem or an external account

1. **Production deploy and merge.** The branch `dev/publishing-ecosystem` has
   not been merged to `main` or deployed. Deploying needs Artem's go-ahead and
   the Cloudflare/Worker configuration (including applying migrations 0039 to
   0041 and running the web build).
2. **Live Neon verification.** Save `DATABASE_URL` as a project secret and run
   the migration verification read-only before deploying.
3. **Stripe Connect payouts.** Real automatic payouts need a Stripe Connect
   platform account, approval, and author KYC onboarding. Until then payouts
   stay manual ledger records.
4. **Live Stripe key for live refunds.** Without `STRIPE_SECRET_KEY` on the
   Worker, admin refunds are simulated and labelled. A live refund flow needs
   the key and a real test purchase.
5. **Tax, VAT and seller-of-record advice.** Prices are shown in GBP and the
   50/50 split is of net after processing fees. VAT treatment, invoices,
   DAC7/1099 reporting and the 14-day withdrawal consent at checkout need
   legal/accounting advice.
6. **Copyright and UGC legal review.** The public reporting page and community
   rules are drafted, but DSA / Online Safety Act notice-and-action, retention
   of reports, and updated terms and privacy text for reviews and community
   content need legal review before wide comments are opened. A US DMCA agent
   registration is external (fee and US address).
7. **Copyright mailbox.** `rights@pagefold.app` is shown on the report page and
   in the rules, and copyright notices are stored in
   `pagefold_community_reports` and shown in the moderation queue. No mailbox
   or email routing for that address was created or tested; someone must own
   and monitor it.
8. **Mail provider and sender domain.** Notification emails (author reply,
   comment, new follower update, moderation action, new report to admins) are
   written to the outbox; sending needs the mail provider and Brevo sender
   domain.
9. **AI provider key.** Reading AI with citations has a stub-tested provider
   path only; the live model path needs a provider key and a live test.
10. **Malware scanning and file storage.** Structural upload validation exists;
    virus scanning needs an external service. Files and covers are still base64
    in Postgres; Cloudflare R2 is an external account and was not created.
11. **Account erasure, export and privacy text for community data.** The erase
    flow now deletes the reader's own community rows, but the effect on other
    readers' comments on an erased review, on open reports about erased items,
    and on shared lists and clubs needs an owner decision. Add a dedicated
    erasure test with real community rows, extend data export, and update the
    privacy page text.
12. **Admin role management.** Admin is still derived from hardcoded admin
    emails in SQL triggers; adding a second admin or a moderator role needs a
    role table or trigger rewrite.
13. **Public form abuse limit.** Signed-out copyright and abuse notices have no
    rate limit; add a per-address limit on the Worker before opening the form
    widely.
14. **Moderation staffing.** The queue and audit are built and tested, but
    someone must read the queue, especially copyright and abuse notices.

## 8. Manual phone testing checklist

This checklist needs a running deployment of the branch (preview or staging,
not production). Nothing below has been run yet; these are the steps to run on
a phone after deploy.

1. Open the site on the phone. Scroll to the footer. Check the links
   "Community", "Community rules" and "Report abuse or copyright" exist. Tap
   each: `/community.html`, the rules section, and `/report.html`.
2. Open a published book page (`/books/<slug>`). Check the "Reader reviews"
   section loads, shows "No reader reviews yet." (or existing reviews) and the
   link "Report abuse or copyright on this book". Tap the report link; check
   the report page opens with the book id filled in.
3. Sign in or create a reader account. Open `/community.html`. Read the rules
   and tick the box, then tap "Accept the rules". Check the confirmation line
   appears once.
4. As a signed-in reader without consent, open a book page, write a review of
   fewer than 20 characters and submit: check an honest error appears. Write a
   review of 20 to 2000 characters, pick 5 stars and submit: check it appears
   in the list with your stars. Change your rating and text and submit again:
   check there is still only one review from you.
5. Check your review shows "Bought it" only if you own a live entitlement for
   that book. If you can, ask an admin to refund or revoke it and reload: the
   mark must disappear while the review stays.
6. Comment on another reader's review. Check the comment appears. Tap "Report
   this review" (and "Report" on a comment), check the report page opens with
   the right id, choose a reason and send: note the report reference shown.
7. Open `/report.html` signed out. Send a copyright notice with a detail and
   your email; send another without the email: check the second is refused with
   a clear message and the first returns a reference. Read the "Where reports
   go" section.
8. Open `/community.html?list=<wrong-slug>`: check a clear "private or does not
   exist" message. Open `?club=<wrong-slug>`: check the private-club message.
9. As the book author (publisher account), open the book page and reply once to
   a review. Check the reply appears. Try to reply again: no reply form should
   be shown; a forced second reply must be refused.
10. On `/community.html` as a reader, save your profile with "Make my reader
    profile public" off. Open `/community.html?reader=<your-slug>` in a private
    window: check it is not found. Make it public, reload: check your name and
    bio show. Check your review name now shows your display name.
11. Create a reading list with "Make this list public now" off. Add a book.
    Copy or note the list link; open it in a private window: check it is not
    found. As the owner, tap "Make public", tap "Copy share link", open the
    link in the private window: check the list and book show. Tap "Make
    private" again and reload the private window: it must not be found.
12. Create a book club with no current book or with a chosen book. Check the
    join code is shown to the owner. On a second account, open the club link
    with a wrong code (refused) and then the right code (joined). Check the
    member count and that the second account sees the join code as a member.
    Make the club public; on a third account open the link without a code and
    join. Check a non-member and a private window never see the join code.
    Leave as a member (works); try to leave as the owner (refused).
13. Follow an author from their public page (`/authors/<slug>`). Check the
    follower count goes up and the button becomes "Unfollow". Check
    `/community.html` "Your feed" lists their updates. Unfollow: the feed
    empties.
14. As an approved author, post a short update on `/authors/<slug>` or the
    community page. Check it appears on the public author page. As a follower,
    check the update is in the feed and a notification "posted an update"
    exists in the app notifications. Try an empty update and one over 500
    characters: both must be refused with a message. As a reader without an
    approved book, check the page says only approved authors can post.
15. Spam limit: as one reader, post reviews on three different books, then a
    fourth. The fourth must be refused with a "too fast" message; editing an
    earlier review must still work. As the same reader, post comments until the
    eleventh is refused. As an author, post five updates, then a sixth: it must
    be refused.
16. Blocks: as reader C, block reader A (from the API or a client that calls
    `POST /v1/community/blocks`; there is no block button in the community
    page yet). Reload a book page as C: A's review must be gone. Unblock: it
    returns. In a private window A's review is still visible throughout.
17. As an admin, open `/community.html` and scroll to "Moderation queue". Check
    the open reports from steps 6 and 7 are listed with target text or contact
    details. Tap "Hide" without a reason: it must be refused with a message.
    Enter a reason and tap "Hide": the review must leave the public book page
    and the rating count must drop. Check the review author's notifications:
    they must say the review was hidden and include the reason. Report it again
    and tap "Restore" with a reason: it returns. Report again and tap "Remove"
    with a reason: it disappears and the author cannot edit it back. Check the
    "Moderation audit" list shows each action with its reason and before/after
    status.
18. Report an author update as another reader; as admin hide it with a reason.
    Check the public author page and follower feed no longer show it, while the
    author's own "Author updates" block on `/community.html` shows "Hidden by a
    moderator". Restore it and check it returns.
19. Copyright notice from step 7: in the admin queue tap "Dismiss" with a
    reason such as "Handled by email". Check it moves to dismissed reports and
    the audit shows the dismiss. Check that "Hide" on a copyright notice is
    refused.
20. In the signed-in app (on the phone, in the web app), open the app footer
    and check "Community", "Community rules" and "Report abuse or copyright"
    exist. Open a store book page with reviews and check the rating line shows
    the review rating.
21. If a staging deployment has `PAYMENTS_MODE=simulated`, check the simulated
    badge and that simulated purchases never give a "Bought it" mark and never
    appear in live earnings. Never enable simulated mode on the live storefront.
