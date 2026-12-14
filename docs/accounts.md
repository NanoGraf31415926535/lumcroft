# Accounts and the shelf in Neon

This page is the plan and the proof for piece G1: a real account through Clerk,
and one shelf in Neon Postgres. It covers the service that is built, the keys,
the steps in each console, and what is still missing.

Nothing here is live yet. No Clerk app, Neon database or Cloudflare Worker is
made. The code is in `apps/worker` and `db/migrations`, and the tests run
against a real Postgres on this machine.

## What G1 is

The shelf used to be a file, `shelf.json`, with a database as an optional
extra. From this piece the shelf in Postgres is the only shared place. One Clerk
user id owns every row: books, collections, positions, highlights, notes,
bookmarks, ratings, reading sessions, saved pages, settings and the shelf state.
A row without an owner cannot be written, and a request can only see its own
owner's rows.

Piece G2 adds the door: Clerk's screens in the desktop app and in the web app,
an account page, and the last local fallback removed. This page covers both
pieces; where G2 changed an answer, the text says so.

## The service

`apps/worker` is one Cloudflare Worker. It answers two things: the page fetch it
already had, and the shelf service.

| Method and address | What it does |
| --- | --- |
| `GET /health` | Says whether the database answers and whether sign in is set. Names no address and no secret. |
| `GET /v1/me` | Makes the caller's row in `pagefold_users` when it is missing, and returns it. |
| `GET /v1/shelf` | The caller's whole shelf, in the same document shape as `shelf.json`. |
| `PUT /v1/shelf` | Replaces the caller's shelf with the JSON body. At most 8 MB. |
| `DELETE /v1/shelf` | Erases every row of the caller. |
| `DELETE /v1/me` | Erases every row of the caller, and deletes the Clerk user when `CLERK_SECRET_KEY` is set. |
| `POST /v1/desktop/token` | Turns a Clerk session id into a short session token. Needs `CLERK_SECRET_KEY`; answers 503 without it. |
| `GET /v1/books/:id` | One book of the caller, or 404. |
| `PUT /v1/books/:id` | Adds or changes one book of the caller. |
| `DELETE /v1/books/:id` | Removes one book of the caller, or 404. |

Every address except `/health` and `/v1/desktop/token` needs
`Authorization: Bearer <Clerk session token>`. The user id is never taken from
the body or the query. It comes from the signed token.

`/v1/desktop/token` is the one address that takes a session id instead, because
the desktop app has no token left after a restart: it keeps only the session id
on disk, and the token is minted from it. The identity in the answer is the
`sub` of the token Clerk issued, never a value the caller sent. Without
`CLERK_SECRET_KEY` the address answers 503 and the desktop app says the sign in
cannot be renewed.

### How the token is checked

The Worker checks the Clerk session token itself:

1. It reads the token header and refuses anything that is not `RS256` and does
   not name a key.
2. It reads the public keys from the Clerk JWKS address, keeps them for five
   minutes, and checks the signature with WebCrypto.
3. It checks `exp`, `nbf`, `iss` and, when `CLERK_AUTHORIZED_PARTIES` is set,
   `azp`.
4. It takes `sub` as the owner.

`src/clerk.ts` holds this, with no dependency.

A public key checks a signature, and the JWKS is public, so reading and writing
the shelf needs no secret key. G2 added two things that do need Clerk's Backend
API: deleting the Clerk user with the account, and minting a token for a desktop
session id. Both use `CLERK_SECRET_KEY`, and only as a Worker secret:

- **Set.** `DELETE /v1/me` erases the shelf, deletes the Clerk user, and answers
  `clerk_user_deleted: true`. The desktop app can renew its sign in after a
  restart.
- **Not set.** `DELETE /v1/me` erases the shelf and answers
  `clerk_user_deleted: null` with a sentence that says the Clerk account still
  exists. The account page shows that sentence, and the user deletes the account
  in the Clerk dashboard. `/v1/desktop/token` answers 503, so a desktop app that
  restarted asks for a sign in again instead of renewing.

Never put the secret in `.env`, in the browser build, in the repo or in a log.

### How Postgres enforces the owner

Each request becomes one transaction:

```sql
select set_config('request.jwt.claims', '{"sub":"user_2abc"}', true);
```

The third argument makes the value last only for that transaction. Every table
has `FORCE ROW LEVEL SECURITY` and one policy:

```sql
create policy ... using (user_id = auth.user_id()) with check (user_id = auth.user_id());
```

`auth.user_id()` reads `request.jwt.claims ->> 'sub'`, the same name and contract
that Neon's Data API uses. A statement with no claims sees no rows and can write
none.

All mapping between the document and the rows is in Postgres too:
`pagefold_shelf_document()`, `pagefold_shelf_replace(jsonb)`,
`pagefold_user_ensure()` and `pagefold_shelf_erase()`. The Worker sends one
statement, not a loop of them.

## The data model

`db/migrations` has three files. They run in name order and can run again without
harm.

| File | What it makes |
| --- | --- |
| `0001_schema.sql` | 12 tables, their indexes and their foreign keys |
| `0002_rls.sql` | `auth.user_id()`, `auth.session_id()`, row level security on every table and one policy for each |
| `0003_shelf.sql` | The shelf document, whole shelf replace, user ensure, shelf erase |

The 12 tables are `pagefold_users`, `pagefold_shelf_state`, `pagefold_books`,
`pagefold_collections`, `pagefold_positions`, `pagefold_highlights`,
`pagefold_notes`, `pagefold_bookmarks`, `pagefold_ratings`,
`pagefold_reading_sessions`, `pagefold_saved_pages` and `pagefold_settings`.

`pagefold_users` has the Clerk user id as its primary key. Every other table has
`user_id text not null references pagefold_users (id) on delete cascade`, and its
primary key starts with `user_id`. A mark or a position also has a composite
foreign key to the same owner's book, so a mark can never point at another
account's book.

### Run the migrations

From `apps/worker`:

```sh
DATABASE_URL="postgres://..." npm run migrate
```

The address is read from the environment and never printed. On a clean Neon
database the answer is:

```
12 Pagefold tables, 12 with row level security.
3 of 3 migration files ran.
```

## The Rust shelf

`crates/pagefold-shelf/src/postgres.rs` uses the same tables and the same
functions. A load is `select pagefold_shelf_document()::text` in one transaction
with the claims; a save is `select pagefold_shelf_replace($1::text::jsonb)`.

The owner is the Clerk user id of the signed in account. There is no
`PAGEFOLD_USER_ID` any more, and no local fallback: `Shelf::auto` answers
`NotSignedIn` when there is no owner, `NoDatabase` when there is no
`DATABASE_URL`, and `Database { .. }` when the database does not answer. Each of
those errors carries a sentence the app shows as it is. No path in the desktop
app, the web app or the CLI writes `shelf.json` any more.

A file named by the user is still read by `read_local_document`, and
`local_book_count` counts its books. That is how the one time import of an old
`shelf.json` works; the file is read, never written, and stays as a backup.

## The door, in each app

### Web

`apps/desktop/src/account/` holds the screens. `clerk.ts` loads Clerk's
JavaScript SDK with `VITE_CLERK_PUBLISHABLE_KEY`, and `screen.ts` draws Pagefold
forms: the same paper, serif title, pill fields and pill buttons as the rest of
the app, one column at 360 points, phone first. Clerk's own widget is never
shown.

`boot.ts` asks the gate before it draws anything. Signed out means the sign in
screen and nothing else: no rail, no pages, no shelf read. After sign in the app
sends `session.getToken()` to the Worker with every shelf call, and the shelf is
the document from `GET /v1/shelf`; a change is one `PUT /v1/shelf`. There is no
IndexedDB copy.

Without `VITE_CLERK_PUBLISHABLE_KEY` the screen says so in one sentence and
nobody can get in.

### Desktop

The window opens Clerk's hosted sign in page in the system browser through
`tauri-plugin-deep-link`. Clerk returns to `pagefold://auth?...`, the window
reads the session id from the link, and asks the Worker for a token. The keychain
holds the user id, the email and the session id, and never a token. No token is
logged and none is written in plain text.

### The account page

Both apps have the same page, drawn from `accountPage()`: the signed in email,
Sign out, and Delete account. Delete asks first, then calls `DELETE /v1/me` and
shows the Worker's sentence. On the web the Clerk session is signed out too.

### An old `shelf.json`

On the first sign in, the desktop app checks for `shelf.json` in the shelf
folder. If it is there, one dialog offers to bring the books in, with the count
before it starts. After the import the dialog shows the count of the file and the
count in the account, and the file is left on disk, unused. The offer is marked
as answered, so it is never made twice.

## What is stubbed, and what is not proven

- No Clerk application, Neon database or Cloudflare deploy exists for this work.
  Sign up, sign in, the hosted page and the deep link are written, type checked
  and unit tested, and were not run against Clerk.
- The Worker tests run against real Postgres 17 (PGlite) with the real migration
  files: no token reaches no shelf, a token from another party is refused, delete
  erases the shelf and reports the missing secret, and `/v1/desktop/token`
  answers 503 without the secret. The Clerk calls themselves are not made.
- The desktop crate could not be compiled on the build machine (no GTK, webkit
  or root). CI compiles it.
- The browser shelf is tested as a round trip of the document: books, positions,
  bookmarks, ratings, sessions, collections and saved pages come back; an
  account with no rows has no books.

## Set up Clerk

Free plan, no card.

1. Open <https://dashboard.clerk.com> and sign up.
2. Click **Create application**. Name it Pagefold.
3. Under **Sign in options**, turn on **Email** with a password, then **Google**
   and **Apple** if the dashboard offers them without a paid plan. The social
   options are free; they still need a Google or Apple developer account of your
   own to hold the OAuth client.
4. Open **API keys**. Copy the **Publishable key**. It starts with `pk_`. It is
   not a secret and it is the only Clerk value that may reach the browser.
5. Open **Sessions**, then the **JWT** settings, and check that the session token
   has a `sub` claim. It does by default.
6. Copy the **Frontend API** address, such as
   `https://your-app.clerk.accounts.dev`. This is `CLERK_ISSUER`.

7. Open **Paths** (or **Redirect URLs**) and add `pagefold://auth` as an allowed
   redirect. The desktop app comes back on that address. On iOS the scheme is in
   `apps/desktop/src-tauri/Info.ios.plist`; on macOS and Windows it is in
   `tauri.conf.json`.
8. Optional: open **API keys** again and copy the **Secret key** (`sk_...`). Keep
   it out of every file. Set it as a Worker secret with
   `npx wrangler secret put CLERK_SECRET_KEY`. Only then does deleting an account
   delete the Clerk user, and only then can the desktop app renew a sign in.

The web build reads `VITE_CLERK_PUBLISHABLE_KEY`. The desktop app reads
`CLERK_ISSUER` or `PAGEFOLD_CLERK_SIGN_IN_URL` for the hosted page, and
`PAGEFOLD_API_URL` for the Worker.

The Google and Apple sign in also need the redirect address of the Clerk instance
added in each console. Clerk shows the exact address on the same settings page.

## Set up Neon

Free plan, no card.

1. Open <https://neon.tech> and sign up.
2. Click **New project**. Name it `pagefold`, pick the region closest to you.
3. Click **Connect** and copy the **pooled** connection string. Its host has
   `-pooler` in it. Keep `sslmode=require`.
4. Run the migrations once against it:

   ```sh
   cd apps/worker
   DATABASE_URL="postgres://...-pooler.../neondb?sslmode=require" npm run migrate
   ```

   12 tables and 12 policies are made. Running it again changes nothing.

The address contains the database password. It goes in the Worker as a secret,
never in git and never in the browser.

Clerk and Neon also have a one click integration that copies the connection
string between the two dashboards. Pagefold does not need it: the Worker holds
the address, and the token check happens in the Worker with the public JWKS. The
integration is safe to use for the database itself.

## Set up Cloudflare

1. Sign in at <https://dash.cloudflare.com>, then open **Workers & Pages**.
2. From `apps/worker`, sign the terminal in and deploy:

   ```sh
   npx wrangler login
   npx wrangler deploy
   ```

3. Set the two secrets:

   ```sh
   npx wrangler secret put DATABASE_URL
   npx wrangler secret put CLERK_ISSUER
   ```

   Paste each value when Wrangler asks. They are stored encrypted and are not in
   `wrangler.toml`.

4. Set the allowed origin in `wrangler.toml` under `[vars]`:
   `PAGEFOLD_ALLOWED_ORIGIN = "https://pagefold.pages.dev"`, or leave it empty
   while testing.

5. Check it:

   ```sh
   curl https://pagefold-fetch.<account>.workers.dev/health
   ```

   It answers `{"ok":true,"database":"up","sign_in":"set",...}` when both secrets
   are right.

`CLERK_AUTHORIZED_PARTIES` is optional. Set it when the app is served from a
known address, for example `https://pagefold.pages.dev`, so a token made for
another site is refused.

## The 10 ms CPU limit

The free Worker plan gives 10 ms of CPU per request. Waiting on the network does
not count; only the work on the CPU does.

| Work in one shelf request | Cost |
| --- | --- |
| Read the token and its header | a few microseconds |
| Check the RS256 signature | about 1 ms, and the key is kept for 5 minutes |
| `JSON.parse` of the shelf body, on a save | grows with the body; a 1 MB shelf is roughly 5 to 10 ms |
| Talk to Neon | network time, not CPU |
| Map the document to rows | in Postgres, not in the Worker |

So a read, a single book write, `/health` and `/v1/me` fit in the free plan. A
save of a very large shelf can pass 10 ms in `JSON.parse`. That is the one case
to watch. If it happens in practice, the smallest paid step is **Workers Paid at
$5 per month** per account, which raises the CPU limit to 30 seconds. Nothing
else needs a paid plan, and there is no reason to move the parsing into Postgres
before it is measured on a real shelf.

## Setup names

| Name | Where it lives | Secret |
| --- | --- | --- |
| `DATABASE_URL` | Worker secret, and `apps/worker/.env` locally | Yes |
| `CLERK_ISSUER` | Worker secret, and `apps/worker/.env` locally | No |
| `CLERK_JWKS_URL` | Worker plain value, only when not `$CLERK_ISSUER/.well-known/jwks.json` | No |
| `CLERK_AUTHORIZED_PARTIES` | Worker plain value, comma separated | No |
| `PAGEFOLD_ALLOWED_ORIGIN` | Worker plain value | No |
| `CLERK_SECRET_KEY` | Worker secret only: delete account, desktop token | Yes |
| `VITE_CLERK_PUBLISHABLE_KEY` | Web build | No |
| `VITE_PAGEFOLD_API_URL` | Web build: the Worker's address | No |
| `PAGEFOLD_API_URL` | Desktop app and command line: the Worker's address | No |
| `PAGEFOLD_CLERK_SIGN_IN_URL` | Desktop app: the hosted sign in page, when `CLERK_ISSUER` is not set | No |
| `PAGEFOLD_USER_ID` | Command line only: which account the command acts for | No |

## What was proved

Measured on 14 December 2026 in this repository. The database was PGlite, which
is real Postgres compiled to WebAssembly, because this machine has no Docker and
no Postgres server. PGlite starts as a superuser and ignores row level security,
so the tests make a normal role and switch to it before every statement.

`apps/worker` with `npm test`, 15 tests:

- a request with no token gets 401; a token from another key, with a bad
  signature, expired or from another instance gets 401
- `/v1/me` makes the owner row once and returns it
- a shelf round trip: put, get, the same document comes back
- user B gets 404 for the book id of user A
- user B's write with the same book id leaves A's row unchanged
- user B's delete leaves A's row in place
- a direct `insert ... user_id = 'user_b'` as user A is refused with `42501`
- all 12 tables have row level security and one policy each
- `DELETE /v1/shelf` removes only the caller's rows
- `/health` names the database and the sign in state

`crates/pagefold-shelf/tests/storage.rs` with `DATABASE_URL` set, 4 tests:

- the three migrations run on a clean database, and the same shelf is written and
  read back
- user A cannot read or write the book of user B by id; the refusal is a
  sentence, not a panic
- a database that does not answer keeps the local file, with a reason
- a database with no signed in account keeps the local file, with a reason

To run them against a live Neon database, from the repository root:

```sh
DATABASE_URL="postgres://...-pooler.../neondb?sslmode=require" \
  cargo test -p pagefold-shelf --test storage -- --test-threads=1
```

The tests make their own accounts (`user_test_<pid>_a` and `_b`), and remove
their rows at the end. Use a fresh branch while trying it.

Without `DATABASE_URL` those 4 tests pass at once and print that they skipped, so
CI needs no database. The Rust suite, `cargo test --workspace`, is green with and
without the address.

## What is not done

- No real Clerk app, Neon branch or Worker was used. The token check is proved
  with a local RSA key pair and a stubbed JWKS, and the SQL is proved against a
  real Postgres. A live sign up, sign out and sign in still needs the keys above.
- The desktop crate is not compiled on the build machine. CI compiles it.
- The web build with Clerk bundled is not built or opened in a browser here; the
  type check and the unit tests cover the code, the look is not seen.
- The command line has no sign in of its own. It acts for `PAGEFOLD_USER_ID`,
  and without that name it says no account is signed in. It never falls back to
  a local file.

## Sources

- Clerk session tokens: <https://clerk.com/docs/backend-requests/resources/session-tokens>
- Clerk manual JWT verification: <https://clerk.com/docs/backend-requests/manual-jwt>
- Clerk pricing: <https://clerk.com/pricing>
- Neon free plan: <https://neon.com/faqs/free-plan-limits-and-quotas>
- Neon row level security with Clerk: <https://neon.com/docs/guides/row-level-security>
- Cloudflare Workers limits: <https://developers.cloudflare.com/workers/platform/limits/>
