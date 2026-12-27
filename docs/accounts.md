# Accounts and sign in

Lumcroft signs readers in with our own sign in: an email address and a
password, handled by the Worker in `apps/worker` and stored in Neon Postgres.
There is no sign in provider and no provider SDK.

## The routes

| Route | What it does |
| --- | --- |
| `POST /v1/auth/register` | Makes an account for a person aged 13 or over. Needs `age_13: true`, otherwise 400 with one sentence. With it, always answers 200 with one sentence, whether or not the email was new. It never signs in. |
| `POST /v1/auth/login` | Checks the email and password, makes a session and sets the cookie. |
| `POST /v1/auth/logout` | Deletes the session row and clears the cookie. |
| `GET /v1/auth/me` | `200 {signed_in:true, user:{id,email}}` with a session, `401 {"error":"Sign in to use your shelf."}` without one. |
| `POST /v1/auth/code/request` | Sends a six digit code by email. Answers 503 while mail is not set up. |
| `POST /v1/auth/code/verify` | Signs in with the six digit code. |
| `POST /v1/auth/device/start` | Starts a terminal sign in: returns a short user code, a secret device code, a link to `/device.html`, a lifetime of 10 minutes and a poll interval of 5 seconds. |
| `POST /v1/auth/device/approve` | With a session, approves the short code entered on `/device.html`. It never signs the website out. |
| `POST /v1/auth/device/token` | The terminal polls with the device code: `{pending:true}` until approval, then one session token for the terminal. A wrong, used or expired code answers 400. |
| `POST /v1/auth/password/reset/request` | Emails a one-time password reset link to a registered address. Always answers 200 with the same sentence. |
| `POST /v1/auth/password/reset/confirm` | Saves a new password through a valid reset link, ends every session and sends a security notice. |
| `POST /v1/auth/password` | Changes the password of the signed in account and sends a security notice. |
| `GET /v1/notifications/preference` | Reads the notification email preference: `{"email":true}` or `{"email":false}`. On by default. |
| `POST /v1/notifications/preference` | Saves `{"email":true|false}` for the signed in account. |
| `DELETE /v1/me` | Erases the shelf, reading stats, notifications, sign in and every session, removes stored publisher book files and covers, anonymises the account row and clears the cookie. Purchases and payouts stay only with an anonymous id and accounting fields. Refuses with 409 while paid sales or a pending payout remain. |

Every failure is one plain English sentence in `{"error":"..."}`. A wrong
password and an unknown email get the same 401: "That email and password do not
match. Try again."

## Passwords

PBKDF2-SHA256 with the Web Crypto API, 210000 iterations and a random 16 byte
salt for each account. The Workers runtime caps one PBKDF2 call at 100000
rounds, so 210000 runs as 100000 + 100000 + 10000, each stage feeding the last
output back in with the salt and the stage number. The salt and the hash are stored as hex in
`auth_credentials`. The compare is constant time. A password needs at least 10
characters:

> That password is too short. Use at least 10 characters.

The password never goes into a log, a URL or an error message.

## Sessions

A session token is 32 random bytes, base64url encoded, in the cookie
`pagefold_session`: `HttpOnly`, `Secure`, `SameSite=Lax`, 30 days. Postgres
keeps only the SHA-256 hash of the token in `auth_sessions`, with the user id
and the expiry. A session past its expiry is treated as absent.

## Limits

Counted in Postgres (`auth_tries`), like the AI counter:

| What | Limit |
| --- | --- |
| Sign in attempts for one email | 10 per hour |
| Sign in attempts from one address | 30 per hour |
| Account creations from one address | 5 per hour |

When a limit is hit the answer is 429 with:

> Too many tries. Wait a few minutes and try again.

## Email

Mail is delivered by Brevo from `https://api.brevo.com/v3/smtp/email` when
`BREVO_API_KEY` is set. When `BREVO_API_KEY` is absent and `RESEND_API_KEY` (or
the old `MAIL_API_KEY`) is set, Resend sends from
`https://api.resend.com/emails`. Both providers read `MAIL_FROM` as the sender.
`apps/worker/src/mail.ts` has the one `sendMail(to, subject, text, html, env)`
function and the small table-based HTML templates in the leather desk palette,
each with a plain text fallback. `/health` reports `"mail":"set"` when a
provider key and `MAIL_FROM` are set; otherwise it reports `"mail":"off"`, and
the sign in screen hides the email code and password reset actions.

### Brevo setup without a domain

Brevo lets you verify a single sender address without owning a domain. The free
plan sends 300 emails a day.

1. Create a Brevo account at `https://www.brevo.com` with
   `pagefoldautomatedemail@gmail.com`.
2. In Brevo, open Senders, Domains & Dedicated IPs (or Senders), add
   `pagefoldautomatedemail@gmail.com` as a sender, then open the verification
   email in that Gmail inbox and click the link.
3. In Brevo, open SMTP & API, then API keys, create a key and copy it once.
4. In GitHub, open Settings, Secrets and variables, Actions, and add two
   repository secrets: `BREVO_API_KEY` (the key from step 3) and
   `MAIL_FROM` = `pagefoldautomatedemail@gmail.com`.
5. Push to `main` or run the Deploy workflow. It copies both secrets to the
   Worker. `/health` then reports `"mail":"set"`.

Keep the key out of the repo and out of logs. The Worker reads it from its
secrets and sends it only in the `api-key` header to Brevo.

Account emails:

- A welcome email for a new account. The register answer stays the same whether
  or not the email was new.
- A six digit sign-in code: 10 minutes, one use, stored hashed in `auth_codes`,
  five requests an hour for one email.
- A one-time password reset link: one hour, one use, stored hashed in
  `auth_password_resets`, five requests an hour for one email. A request for an
  unknown email gets the same 200 sentence and sends nothing.
- A security notice for a new sign-in and for a password change or reset.

The `signin.html` page shows `Email me a code instead` and `Forgot your
password?` only when `/api/health` says `"mail":"set"`. A reset link opens
`/signin.html?reset=<token>` and asks for a new password.

## Notification emails

Every row written to `pagefold_notifications` is also sent as an email to the
account address with the same title and body and a link to the app page, plus a
link to the notification list. The `notify_email` column of `pagefold_users`
defaults to true and is changed with the preference routes or the Email
notifications switch in Account on the website.

Delivery is safe against retries: `pagefold_notification_email_claim` locks and
marks `emailed_at` on each waiting row before the Worker calls the mail
provider, so a second request or a retried webhook never sends the same
notification twice. Accounts with the preference off keep the in-app notice and
get no notification email.

## Tables

The sign in tables are plain tables in `public`. They are not named
`pagefold_*` because they hold no shelf rows and need no row level security;
every `pagefold_*` table still has it.

| Table | What it holds |
| --- | --- |
| `auth_credentials` | One row per account: user id, email, salt, hash, iterations |
| `auth_sessions` | SHA-256 hash of a session token, user id, expiry |
| `auth_codes` | SHA-256 hash of an email code, email, expiry, whether it was used |
| `auth_password_resets` | SHA-256 hash of a reset token, email, expiry, whether it was used |
| `auth_device_codes` | SHA-256 hashes of the device code and the short user code, client name, expiry, approval time, use time |
| `auth_tries` | One row per attempt, by kind and key, for the limits |

## The web

The site is served from `https://lumcroft.pages.dev`, and the Worker lives
on another site. `apps/desktop/public/_worker.js` (Pages advanced mode) passes
`/api/...` to the Worker on the same origin, so the cookie is first party and
travels with every call.

`/signin.html` draws the sign in card: email and password fields, a create
account mode, and the code and password reset options only when `/api/health` says `"mail":"set"`.
On success it goes straight into the signed in app shell at `/?page=library`,
or at a safe same site `?next=` app path such as a share book `/b/<CODE>`.
The legacy `/shelf.html` still opens for old links and bookmarks: it shows the
shelf from `/v1/shelf` with an "Open the app" button, clickable books that open
in the reader, and a sign in link when signed out.

## The terminal

`lumcroft login` starts the browser approval flow and prints the link to
`/device.html` with the short code. The reader signs in there, checks the code
and approves it. The terminal collects its own session token, keeps it in the
system keychain (entry `dev.pagefold.app` / `cli`) or in `cli-account.json` with
mode 0600 when the keychain is not available, and never prints it. The session
on the website that approved the code stays signed in. `lumcroft logout` ends
the session on the Worker and removes the local copy; `lumcroft whoami` checks
the live account.

The signed in terminal reads and writes the same `/v1/shelf` document as the
app and the site, so the shelf, positions, highlights, notes, bookmarks,
ratings, collections, reading sessions and settings are the account's own.
`--shelf <path>` opens a local shelf file that works offline; a signed out CLI
has no account shelf and says so.

The chosen theme is kept in `settings.extra.pagefold_web_theme` (and in
`settings.theme` for the desktop app) together with
`settings.extra.theme_updated_at`. The website, the desktop app and the terminal
all stamp a theme change with the current time, and the Worker keeps the newer
theme when an older save from another device arrives later. On start and on
every command the terminal reads the account theme, and a theme changed in the
terminal is saved back to the account for the app and the site.

## The desktop window

The desktop window signs in on the same card with email and password. Rust
calls the deployed Worker on the Tauri side, receives the session token from
`Set-Cookie`, and keeps it in the platform secure store. Later account calls
send that token as an `Authorization: Bearer` header, and sign out calls
`POST /v1/auth/logout` so the session ends on the server before the local copy
is forgotten. No outside browser and no custom address scheme are used.
