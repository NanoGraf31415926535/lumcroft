# Security and behaviour audit (G13)

Every check below was run on the repository and against the deployed site
`https://pagefold-23p.pages.dev` on 2026-12-15 (UTC). Commands are shown with
their real output. Failures found while checking were fixed; the fixes and
their commits are listed in the table and in each part.

**Commits on `main`:** `4a3d699` (audit checks, retry, daily cap, password
endpoint, states, scripts), `198c0f9` (CI secrets job and site checks),
`1d8cf53` (owner filter in the book query and delete), and the last commit on
`main` which adds this file and the final shelf test.

## Audit table

| Part | Check | Result |
| --- | --- | --- |
| A | Secrets in bundle, deployed assets, repo history, `.env.example` | Passed with one note: no Pagefold secret anywhere; repo history holds a saved public web page (test fixture) with third party `pk_live_` publishable keys, which are public by design. Cleaned out of the shipped files; CI job added. |
| B | User isolation on every shelf endpoint | **Failed, fixed, re-proven live.** `GET /v1/books/:id` and `DELETE /v1/books/:id` did not name the owner in SQL and the Neon connection bypasses row level security: a second user read the first user's book and could delete it. Both queries now filter by `auth.user_id()`. Test runs with row level security bypassed so the SQL itself is checked. Live run now refuses both with 404. |
| C | Cookie flags, rotation, sign out, `POST /v1/auth/password` | **Fixed.** Cookie already HttpOnly, Secure, SameSite=Lax (asserted). A new sign in now deletes every older session of the account. The password endpoint is new: it checks the current password, stores the new hash, keeps the session in use and deletes every other session. Proven by test and live. |
| D | Email codes single use, ten minutes, throttled, hashed, no email oracle | **Fixed.** `sendEmail` now calls the mail provider (Resend) when keys are set; with mail off it still says so and sends nothing. An unknown email with a right code now gets the same sentence as a wrong code. All five properties proven by tests with a stubbed mail provider. Live: known and unknown email give the same 503 answer. |
| E | Three states on every screen, no empty app root | **Partly fixed, partly proven.** Sign in page shows a loading card, a failed card with Try again, and never a blank root; shelf has skeleton rows, an empty sentence with Add a book, and a failed sentence with Try again (now also tested against a 500 shelf answer); AI panel has a writing line, a failed sentence and a Try again button; check-site script loads every built page and fails on an empty root, a missing asset or a dead link. Library, store and reader have no async load of their own (data is in memory from the shelf); their empty states are illustrated, and the layout tests keep a page from being blank. Not done: a test that drives the reader and store screens with a 500. |
| F | Forgot password must not lie | **Fixed and tested.** A Forgot your password? link opens a plain notice: reset by email is not set up yet, write through the contact page. It sends no request and never says whether an email has an account. Test asserts no POST and no reset address is called. |
| G | AI limits and retry | **Fixed.** Per visitor limit (minute and hour) in Postgres was already there and is proven live; a shared daily cap (`ai_use` bucket `day`, default 300) is new and proven by a Postgres test. One retry after a short wait on an empty answer (`Empty response from model`) or a rate error is new and tested. No key in the browser. Live daily cap was not exhausted on purpose (would need 300 calls); it is proven by the test. |
| H | Budget and broken assets | **Passed.** First load 190,109 bytes gzip against 225,280 allowed. `check-site.mjs` loads all 8 built pages, 20 assets and 8 links: all answer 200. |

## A. Secrets

Ship check, repo check and built bundle check:

```
$ node tools/scan-secrets.mjs
Secret scan passed: 118 files, no key or long random string found.
$ node tools/scan-secrets.mjs apps/desktop/dist-web
Secret scan passed: 32 files, no key or long random string found.
```

Deployed assets were fetched from the live site and scanned too:

```
$ node tools/scan-secrets.mjs /tmp/live-assets
Secret scan passed: 16 files, no key or long random string found.
live asset secret scan exit=0
```

Example env file and repo history:

```
$ grep -nE "(sk-|gsk_|pk_live|AIza|ghp_|PRIVATE KEY)" .env.example
(no matches)
$ git log --all --format="%h %s" -S "gsk_" | head -5
(end)
$ git log --all -p | grep -nE "(^|[^A-Za-z0-9])(sk-[A-Za-z0-9_-]{20,}|gsk_[A-Za-z0-9]{20,}|pk_live_|ghp_[A-Za-z0-9]{30,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----)" | cut -c1-200
229431:+        <script type="application/json" id="preloads-json" nonce="J6-A-E4H0Ljg4GW6G7Ogyw">{"cspNonce":"J6-A-E4H0Ljg4GW6G7Ogyw","isEU":false,
254360:+        <script type="application/json" id="preloads-json" nonce="J6-A-E4H0Ljg4GW6G7Ogyw">{"cspNonce":"J6-A-E4H0Ljg4GW6G7Ogyw","isEU":false,
$ git grep -l "pk_live_" HEAD -- | head -10
HEAD:crates/pagefold-web/tests/corpus/09-substack-astral/page.html
```

What those two history lines are: a saved public Substack page kept as a test
fixture for the web reader (`crates/pagefold-web/tests/corpus/09-substack-astral/page.html`).
It contains Substack's own Stripe **publishable** key (`stripe_publishable_key`).
That key is public by design and is not Pagefold's; Pagefold's own key names
(`sk-`, `gsk_`, `pk_live_` of ours) are nowhere in history, the bundle, the
deployed assets or `.env.example`. No Groq or AI key is in any browser file:
the AI call is made by the Worker only.

CI: a new `secrets` job runs `node tools/scan-secrets.mjs`, and the `web` job
runs `node ../../tools/scan-secrets.mjs dist-web` after `npm run build:web`.
Both fail the build on a key-shaped string or a long random string.

## B. User isolation

Test (`apps/worker/tests/security.test.ts`), run with the database role that
**bypasses row level security**, like the deployed connection:

```
$ cd apps/worker && npm test
✔ B: a second user reads, changes or deletes nothing of the first (3218.956762ms)
ℹ pass 46
ℹ fail 0
```

Live proof on the fixed Worker (user A and user C are two real accounts):

```
== B: user A puts a private book, highlight and note
A login HTTP 200
A PUT /v1/shelf HTTP 200
A GET /v1/books/audit-final-a-book HTTP 200
== B: user C, with C's own cookie
C login HTTP 200
C /v1/me id u_214f72676b5d641e5c54efa8
C /v1/shelf counts {'books': 1, 'collections': 1, 'positions': 1, 'highlights': 1, 'notes': 1} ids ['audit-secret-book']
{"error":"That book is not on your shelf."}
C GET /v1/books/audit-final-a-book HTTP 404
C GET changed id /v1/books/audit-final-a-book-2 HTTP 404
C DELETE /v1/books/audit-final-a-book HTTP 404
A GET own book after C read/delete attempts HTTP 200
no cookie GET /v1/me HTTP 401
no cookie GET /v1/shelf HTTP 401
no cookie GET /v1/books/audit-final-a-book HTTP 401
no cookie DELETE /v1/me HTTP 401
== B: C erases C's account; A's shelf is untouched
C DELETE /v1/me HTTP 200
A /v1/shelf after C erased own account {'books': 1, 'collections': 1, 'positions': 1, 'highlights': 1, 'notes': 1} ['audit-final-a-book']
```

C's shelf holds only C's own books (ids show `audit-secret-book`, not
`audit-final-a-book`), and C cannot read, change or delete A's book. All shelf
functions (`pagefold_shelf_document`, `pagefold_shelf_replace`,
`pagefold_shelf_erase`) and every table policy filter by `auth.user_id()`;
the per book queries now do too.

The failure that was found here: before the fix, the same live call
(`C GET /v1/books/audit-final-a-book` before `1d8cf53`) answered `200` with
A's book, because `GET/DELETE /v1/books/:id` relied only on row level security
and the deployed connection bypasses it. Fixed in
`Name the owner in the book query and delete`.

## C. Sessions

Test:

```
✔ C: the cookie carries HttpOnly, Secure and SameSite=Lax (83.244831ms)
✔ C: a new sign in rotates the token and the old token stops working (130.33291ms)
✔ C: sign out deletes the row and clears the cookie (91.722114ms)
✔ C: changing the password keeps this session, ends every other one and swaps the password (265.241321ms)
```

Live:

```
== C: cookie flags on sign in
set-cookie: pagefold_session=AW57Wf1nphrEcW93BgfVmpuGuezYFMr8cMo6kvwcFwg; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000
cookie before new sign in HTTP 200
new sign in HTTP 200
old cookie after new sign in HTTP 401
new cookie after new sign in HTTP 200
== C: POST /v1/auth/password
{"error":"That password is not right. Try again."}
wrong current password HTTP 401
{"ok":true,"message":"Your password is changed. Every other device is signed out."}
right current password HTTP 200
same session after password change HTTP 200
{"error":"That email and password do not match. Try again."}
old password login HTTP 401
== C: sign out
logout HTTP 200
after sign out GET /v1/auth/me HTTP 401
```

The test also inserts another device session for the same account and shows
the password change deletes it while keeping the session in use. During the
live proof run the new password sign in answered 429 (`Too many tries. Wait a
few minutes and try again.`) because the per-email login limit had been reached
by the proof calls. After the hour window reset the same request answered 200:
```
$ curl -s -w "\nnew password login HTTP %{http_code}\n" -H "content-type: application/json" -d '{"email":"audit-a-1797304568@example.com","password":"the final long password"}' https://pagefold-23p.pages.dev/api/v1/auth/login
{"ok":true,"user":{"id":"u_28ab6f3d72fb41d58c934f2e","email":"audit-a-1797304568@example.com"},"message":"You are signed in."}
new password login HTTP 200
```

## D. Email codes

Mail is off in production (no provider key on the Worker). The properties are
proven with a stubbed mail provider in the tests:

```
✔ D: the code is sent once, stored hashed, works once and expires in ten minutes (66.783772ms)
✔ D: a code that is more than ten minutes old is refused (5.26858ms)
✔ D: the code request and check never say whether the email has an account (43.648136ms)
✔ D: code requests are throttled to five an hour for one email (13.160775ms)
```

The first test checks: one email sent, the six digits are not in `auth_codes`
(only a SHA-256 hash of `email:code` is), expiry is 600 seconds, the wrong code
gets `That code is wrong or has expired. Ask for a new one.`, the right code
signs in, and the same code is refused the second time. The no-account test
shows a known email and an unknown email get the same request answer, and the
right code for an unknown email gets the same 401 body as a wrong code.

Live, with mail off:

```
== D: mail is off (known and unknown email give the same answer)
{"error":"Mail is not set up yet, so no sign-in code can be sent. Sign in with your password.","mail":"off"}
known email HTTP 503
{"error":"Mail is not set up yet, so no sign-in code can be sent. Sign in with your password.","mail":"off"}
unknown email HTTP 503
```

## E. Three states

Built site check (all pages, assets and links):

```
$ node tools/check-site.mjs apps/desktop/dist-web
/404.html: 200, #site is filled by a mount script
/contact.html: 200, #site is filled by a mount script
/developer.html: 200, #site is filled by a mount script
/help.html: 200, #help is filled by a mount script
/index.html: 200, #app is filled by a mount script
/privacy.html: 200, #site is filled by a mount script
/shelf.html: 200, #app is filled by a mount script
/signin.html: 200, #app is filled by a mount script
Checked 8 pages, 20 assets, 8 links.
Site check passed: every page has content, every asset and link answers 200.
```

Screen states in the stand-in DOM tests:

```
$ cd apps/desktop && npm test
✔ E: the sign in page shows a loading line and skeleton rows, never a blank card
✔ E: a failed check shows the sentence and a Try again that runs again
✔ E: a shelf endpoint that answers 500 shows the failed sentence and a Try again that loads again
✔ F: Forgot your password tells the truth and sends nothing
ℹ pass 112
ℹ fail 0
```

The shelf test answers `/api/v1/auth/me` with a signed in user, answers
`/api/v1/shelf` with `500` and a plain sentence, checks the header, middle and
footer are all there, checks the failed sentence is on the card, clicks
`Try again` and sees the shelf endpoint called a second time.

Live pages and deployed bundle words:

```
/ -> 200 https://pagefold-23p.pages.dev/ root=<div id="app"
/signin.html -> 200 https://pagefold-23p.pages.dev/signin.html root=<div id="app"
/shelf.html -> 200 https://pagefold-23p.pages.dev/shelf.html root=<div id="app"
/help.html -> 200 https://pagefold-23p.pages.dev/help.html root=<div id="help"
/contact.html -> 200 https://pagefold-23p.pages.dev/contact.html root=<div id="site"
/privacy.html -> 200 https://pagefold-23p.pages.dev/privacy.html root=<div id="site"
/developer.html -> 200 https://pagefold-23p.pages.dev/developer.html root=<div id="site"
/404.html -> 200 https://pagefold-23p.pages.dev/404 root=<div id="site"

== E/F: words in the deployed bundle
  found: Reset by email is not set up yet
  found: Open the contact page
  found: Your password is changed
  found: Checking your sign in
  found: Try again
  found: The shelf could not be loaded
  found: Your shelf is empty
```

Still open in E (stated plainly): library, store and reader take their data
from the shelf already in memory, so there is no loading or failed state to
drive with a 500 there; they have designed empty states and the reader has the
blank page guards. A test that renders those three screens against a 500 was
not written.

## F. Forgot password

The sign in card has `Forgot your password?`. Pressing it shows:

> Reset by email is not set up yet. Write to us through the contact page and
> we will help you back into your account.

with a link to `/contact.html`. The test asserts the sentence, the contact
link, zero POST requests and zero calls to any address with `password`,
`reset`, `forgot` or `code` in it. It does not look at the email field, so it
cannot reveal whether an email has an account. The notice is in the deployed
bundle (see E/F lines above).

## G. AI limits and retry

Tests:

```
✔ G: an empty model answer or a rate answer gets one more try, then works (2118.719704ms)
✔ G: the hard daily cap counts every visitor together in Postgres (9.120842ms)
```

The retry test answers `{"error":"Empty response from model"}` first and a
real answer second: the call succeeds after exactly two model calls. The same
holds for a 429 rate answer. Two bad answers in a row give the plain sentence
after two calls, never more. The daily cap test sets `AI_DAILY_CAP=2`, asks
from three different visitor addresses and gets
`The AI helper has reached its limit for today. Try again tomorrow.` on the
third; the `ai_use` row with bucket `day` holds 3.

Live per visitor limit:

```
== G: AI per visitor limit (start just after a minute boundary)
ask 1 HTTP 200 {"text":"It describes a lamp that’s placed on a table positioned near a window."}
ask 2 HTTP 200 {"text":"It means a lamp is placed on a table that is positioned close to a window."}
ask 3 HTTP 200 {"text":"It means a lamp was placed on a table that was near a window."}
ask 4 HTTP 200 {"text":"It describes a lamp that is placed on a table located next to a window."}
ask 5 HTTP 200 {"text":"It tells us a lamp is positioned on a table that sits by a window."}
ask 6 HTTP 200 {"text":"It means the lamp was placed on a table that was located near a window."}
ask 7 HTTP 429 {"error":"You have asked the AI a lot in a short time. Try again in a few minutes."}
ask 8 HTTP 429 {"error":"You have asked the AI a lot in a short time. Try again in a few minutes."}
ask 9 HTTP 429 {"error":"You have asked the AI a lot in a short time. Try again in a few minutes."}
ask 10 HTTP 429 {"error":"You have asked the AI a lot in a short time. Try again in a few minutes."}
```

What was not checked live: the daily cap of 300 was not exhausted against the
deployed database (it would take 300 AI calls); it is proven by the Postgres
test above. No AI key is in the browser: the only AI address is the Worker's
`/v1/ai`, and the scan of the bundle and deployed assets found none.

## H. Budget and broken assets

```
$ cd apps/desktop && node tools/check-web-budget.mjs
Budget: 225,280 bytes gzip. Measured: 190,109 bytes.
The web app first load is inside the budget.
```

`tools/check-site.mjs` result is shown in E (8 pages, 20 assets, 8 links, all
200, no empty root). It also follows paths written in the built scripts, so a
link built by JavaScript to a missing page fails the check.

## What could not be checked

- Real browser clicks and visual look of the new Change password form, the
  Forgot password notice and the AI panel Try again button: only the stand-in
  DOM test and the deployed bundle words were checked. No browser window was
  opened in this environment.
- The live daily AI cap was not reached on purpose (300 calls); it is tested
  against Postgres.
- The pk_live_ strings in repo history belong to a third party's public
  publishable key in a saved web page fixture; removing them from history would
  mean rewriting history, which was not done. The key is public by design and
  is not in the bundle or deployed assets.
- Library, store and reader screens were not driven with a 500 (see E).

## What is needed from Artem

- Open the site in a browser and look at: the forgot password notice on
  `/signin.html`, the Change password form on `/shelf.html` when signed in,
  and the Try again button in the AI panel. Say if the look needs a change.
- If mail should be on: add a Resend key (`MAIL_API_KEY`) and a from address
  (`MAIL_FROM`) as Worker secrets in the Cloudflare dashboard. With them absent
  the Worker says mail is not set up yet, which is the honest state today.
- If the public Substack fixture with the third-party publishable key should
  be removed from history as well, that needs a history rewrite; say if you
  want it and it can be planned separately.
- Optionally set `AI_DAILY_CAP` in the Worker variables to choose the shared
  daily limit (default 300).
