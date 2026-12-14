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

The sign in screens are not part of this piece. The service, the data model and
the tests are. The next piece puts Clerk's screens in the desktop app and in the
web app, and removes the last local fallback.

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
| `GET /v1/books/:id` | One book of the caller, or 404. |
| `PUT /v1/books/:id` | Adds or changes one book of the caller. |
| `DELETE /v1/books/:id` | Removes one book of the caller, or 404. |

Every address except `/health` needs `Authorization: Bearer <Clerk session
token>`. The user id is never taken from the body or the query. It comes from the
signed token.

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

This is why there is **no `CLERK_SECRET_KEY`** anywhere. A public key checks a
signature, and the JWKS is public. The secret key is only needed to call Clerk's
Backend API, which Pagefold does not do. Do not put it in the Worker; it would be
one more secret to leak for no gain.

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

The owner is the Clerk user id. The sign in screens are not built, so for now the
owner is read from `PAGEFOLD_USER_ID`, then from `.env`. Without an owner the
database is not used, and the shelf says in plain words that no account is signed
in. The local file is still written in that case, because the app would otherwise
have nowhere to put a book. Removing that last fallback is part of the sign in
piece.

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

Later, when the sign in screens land, the web build reads
`VITE_CLERK_PUBLISHABLE_KEY`. That name is in `.env.example` now, empty.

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
| `VITE_CLERK_PUBLISHABLE_KEY` | Web build, next piece | No |
| `PAGEFOLD_USER_ID` | Desktop and command line, until the sign in screens land | No |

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

- No Clerk sign in screens in the desktop app or the web app.
- No Clerk JavaScript SDK in the web bundle; `VITE_CLERK_PUBLISHABLE_KEY` is not
  read yet.
- No Tauri deep link: the desktop app does not open Clerk's hosted page in the
  system browser yet.
- The local shelf is still the fallback when no owner is set. It goes away with
  the sign in screens.
- No real Clerk app, Neon branch or Worker was used. The token check is proved
  with a local RSA key pair and a stubbed JWKS, and the SQL is proved against a
  real Postgres. A live run needs the keys above.

## Sources

- Clerk session tokens: <https://clerk.com/docs/backend-requests/resources/session-tokens>
- Clerk manual JWT verification: <https://clerk.com/docs/backend-requests/manual-jwt>
- Clerk pricing: <https://clerk.com/pricing>
- Neon free plan: <https://neon.com/faqs/free-plan-limits-and-quotas>
- Neon row level security with Clerk: <https://neon.com/docs/guides/row-level-security>
- Cloudflare Workers limits: <https://developers.cloudflare.com/workers/platform/limits/>
