# Accounts and sign in

Pagefold signs readers in with our own sign in: an email address and a
password, handled by the Worker in `apps/worker` and stored in Neon Postgres.
There is no sign in provider and no provider SDK.

## The routes

| Route | What it does |
| --- | --- |
| `POST /v1/auth/register` | Makes an account. Always answers 200 with one sentence, whether or not the email was new. It never signs in. |
| `POST /v1/auth/login` | Checks the email and password, makes a session and sets the cookie. |
| `POST /v1/auth/logout` | Deletes the session row and clears the cookie. |
| `GET /v1/auth/me` | `200 {signed_in:true, user:{id,email}}` with a session, `401 {"error":"Sign in to use your shelf."}` without one. |
| `POST /v1/auth/code/request` | Sends a six digit code by email. Answers 503 while mail is not set up. |
| `POST /v1/auth/code/verify` | Signs in with the six digit code. |
| `DELETE /v1/me` | Erases the shelf, the sign in and every session, and clears the cookie. |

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

## Email codes

The code path is built: six digits, 10 minutes, one use, stored hashed in
`auth_codes`. It sits behind `sendEmail(to, subject, text, env)` in
`apps/worker/src/mail.ts`. With no mail provider set, that function answers
that mail is not set up, `/health` reports `"mail":"off"`, and the sign in
screen hides the code option. Adding a provider later only changes that file.

## Tables

The sign in tables are plain tables in `public`. They are not named
`pagefold_*` because they hold no shelf rows and need no row level security;
every `pagefold_*` table still has it.

| Table | What it holds |
| --- | --- |
| `auth_credentials` | One row per account: user id, email, salt, hash, iterations |
| `auth_sessions` | SHA-256 hash of a session token, user id, expiry |
| `auth_codes` | SHA-256 hash of an email code, email, expiry, whether it was used |
| `auth_tries` | One row per attempt, by kind and key, for the limits |

## The web

The site is served from `https://pagefold-23p.pages.dev`, and the Worker lives
on another site. `apps/desktop/public/_worker.js` (Pages advanced mode) passes
`/api/...` to the Worker on the same origin, so the cookie is first party and
travels with every call.

`/signin.html` draws the sign in card: email and password fields, a create
account mode, and the code option only when `/api/health` says `"mail":"on"`.
On success it goes straight into the signed in app shell at `/?page=library`,
or at a safe same site `?next=` app path such as a share book `/b/<CODE>`.
The legacy `/shelf.html` still opens for old links and bookmarks: it shows the
shelf from `/v1/shelf` with an "Open the app" button, clickable books that open
in the reader, and a sign in link when signed out.

## The desktop window

The desktop window signs in on the same card with email and password. Rust
calls the deployed Worker on the Tauri side, receives the session token from
`Set-Cookie`, and keeps it in the platform secure store. Later account calls
send that token as an `Authorization: Bearer` header, and sign out calls
`POST /v1/auth/logout` so the session ends on the server before the local copy
is forgotten. No outside browser and no custom address scheme are used.
