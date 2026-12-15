# The vibe coded app audit

The failures people report about apps built with AI help, read on r/vibecoding,
r/SideProject and r/vibecodingcommunity, and checked on Pagefold one by one.
Each one has a check, a proof and a result in
[security-audit.md](security-audit.md).

## The list

1. **Secrets in the browser.** A key (`sk_`, `gsk_`, `pk_live`, an API key or a
   long random string) shipped in the web bundle, in the repo or in the example
   env file, where anyone can read it.
2. **Open data.** Tables anyone can read because the database rules are
   missing or the app trusts a user id sent by the browser.
3. **Broken user isolation.** One signed in person reading, changing or
   deleting another person's books, shelf, highlights, notes or collections by
   changing an id in a URL or by signing in as somebody else.
4. **Trusting the browser.** Checks only in the page, not on the server; a
   request that skips the page can do what the page would not.
5. **Auth edges.** A cookie without HttpOnly or Secure, an old session that
   never ends after a new sign in or a password change, an email code that can
   be used twice or says whether an email has an account, a password reset that
   pretends to send mail.
6. **No rate limits.** A helper endpoint anyone can call for ever, with no per
   person limit and no daily cap, so one visitor can spend the whole bill or
   the free quota.
7. **Happy path only.** Screens that show a spinner on a blank page, a page
   with a header and footer and nothing between them, no empty state and no
   failed state with a way to try again.
8. **Payment edges.** Live keys in the bundle, prices taken from the browser,
   a payment screen with no failed state. Pagefold sells no books and takes no
   payments, so there is nothing to check here today; if a shop is added, this
   line returns to the list.
9. **Generic look.** The browser's own controls, default fonts, a page that
   looks like a template. Pagefold uses its own control kit, its own theme and
   its own words; checked by hand and by the design notes in `design.md`.

## How each check is made

- A script that scans the built bundle, the deployed assets, the repo history
  and `.env.example` (`tools/scan-secrets.mjs`), with a CI job that fails when
  the bundle holds a key-shaped string.
- Tests against a real Postgres (PGlite) with two users, sessions, password
  change and email codes (`apps/worker/tests/security.test.ts`).
- A small stand-in DOM test of the sign in screen and the shelf failure state
  (`apps/desktop/tests/three-states.test.ts`).
- A script that loads every page of the built site and checks the root, the
  assets and the links (`tools/check-site.mjs`).
- Live calls to the deployed service for isolation, sessions, the mail-off
  answer, the AI per visitor limit and every page.

The results, the commands and their real output are in
[security-audit.md](security-audit.md).
