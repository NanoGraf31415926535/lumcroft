# Lumcroft stack

Lumcroft is a free, MIT-licensed reading app by Artem Sakhniuk. It reads
books and web pages on the web, on desktop, in a terminal and in Telegram, and
keeps one shelf in an account. The old name Pagefold still appears in some
tables, environment names and links.

This document is the single starting point for a new developer. Read it from
top to bottom, then open the folder named for the part you need.

## The parts at a glance

| Part | Where | Language and tools | What it does |
| --- | --- | --- | --- |
| Core library | `crates/lumcroft-core` | Rust | Document model and parsers for EPUB, PDF, DOCX, Markdown, HTML, plain text, images, MOBI, AZW3, FB2, RTF, ODT, ODS, XLSX, PPTX, CSV, subtitles and CBZ |
| Web page reader | `crates/lumcroft-web` | Rust | Turns one downloaded web page into the same document and keeps only the article |
| Shelf | `crates/lumcroft-shelf` | Rust | Local shelf file: library, positions, highlights, notes, bookmarks, ratings, collections, sessions, settings, chosen copies |
| Account client | `crates/lumcroft-account` | Rust | Sign in and the keychain session used by the terminal |
| App bridge | `crates/lumcroft-app` | Rust | Connects the desktop window and the terminal to the shelf |
| Store index | `crates/lumcroft-catalog` | Rust | Bundled public-domain store list |
| WebAssembly parser | `crates/lumcroft-wasm` | Rust to WASM | EPUB parsing in the browser |
| Terminal app | `crates/lumcroft-cli` | Rust, ratatui, crossterm | The `lumcroft` command: read, shelf, login, formats |
| Desktop and web frontend | `apps/desktop` | TypeScript, Vite, Tauri 2 | The desktop window and the shared web reader pages |
| Desktop native shell | `apps/desktop/src-tauri` | Rust, Tauri 2 | Window, updates, file access, native menu |
| Worker and API | `apps/worker` | TypeScript on Cloudflare Workers | Accounts, shelf sync, store, publisher uploads, payments, translation, AI, public API, MCP |
| AI proxy | `tools/ai-proxy/worker.mjs` | JavaScript on Cloudflare Workers | One door to the model service, with a shared secret and a fallback provider |
| Database | `db/migrations` | PostgreSQL SQL | Tables, functions and row level security for Neon Postgres |
| Helper tools | `tools/`, `scripts/` | Node, shell | Store index, release notes, theme checks, secret scan, local dev launcher |

The main stack is Rust, Tauri 2, TypeScript and Vite. Cloudflare Workers and
Pages host the service and the site. Neon Postgres holds accounts and the
synced shelf. Brevo (or Resend as fallback) sends email. Stripe handles paid
book checkout when keys are set.

## How a request flows

### Opening the web reader

1. The browser loads the static site from Cloudflare Pages (`lumcroft.pages.dev`).
   The site is built from `apps/desktop` with `npm run build:web`.
2. The browser parses EPUB with the WebAssembly build of `lumcroft-core`
   (`apps/desktop/public/wasm`). PDF is read with `pdfjs-dist`.
3. The built site gets the current Worker address from the build step. The
   browser sends API requests to that Worker. The Worker origin is not written
   into the repository because it contains the account subdomain.
4. The Worker checks the session cookie, then runs SQL against Neon. Postgres
   checks the caller again inside SQL functions with `auth.user_id()` and row
   level security. A request never trusts a user id from the request body.

### The desktop app

1. Tauri opens the same frontend from `apps/desktop`.
2. Local books and the local shelf live on disk through Rust commands. The
   shelf file is kept under the system data folder (`~/.local/share/lumcroft`
   on Linux, `Application Support/Lumcroft` on macOS, `%APPDATA%\Lumcroft` on
   Windows). An old Pagefold folder is read when the new one does not exist.
3. When signed in, the desktop app calls the same Worker as the web reader, so
   the account shelf is shared.
4. The app checks for updates on launch and from the menu. Release packages are
   built by `.github/workflows/release.yml`.

### The terminal app

`lumcroft login` starts a device-code style sign in: it prints a link and a
code, the user approves it on the website, and the terminal stores its own
session in the system keychain (or a private `0600` file). The CLI then calls
the Worker shelf API. `--shelf <path>` keeps a local shelf file instead.

### The Telegram mini app

`telegram.html` is part of the same static site. Telegram supplies signed
`initData`, which the Worker checks with `TELEGRAM_SHELF_BOT_TOKEN`. A linked
account gets the normal session cookie. Linking uses a one-time code from the
website settings page. The contact bot (`TELEGRAM_BOT_TOKEN`) is separate and
never signs in the mini app.

### One API call, step by step

Take `POST /v1/shelf` or `POST /v1/ai`:

1. Cloudflare routes the request to the Worker (`apps/worker/src/index.ts`).
2. `index.ts` handles CORS, client address, page fetch and the top-level
   routes, then calls `handleApi` in `src/api.ts`.
3. `handleApi` picks a handler: `auth.ts`, `shelf` routes in the API layer,
   `publisher.ts`, `ai.ts`, `ai-ask.ts`, `translate.ts`, `public-api.ts`,
   `mcp.ts`, and so on.
4. The handler gets a database connection through the `open` callback. In
   production this is `@neondatabase/serverless`; in tests it is an in-memory
   PGlite database running the real migrations.
5. The handler reads a capped JSON body, checks the session, calls SQL
   functions or tables, and returns JSON with CORS headers. File and mail work
   uses `waitUntil` where the Worker context allows it.
6. After the response, `handleApi` may send notification emails for new
   notification rows.

For `POST /v1/ai`, the Worker checks the task payload first, then counts the
request in shared Postgres limits, calls the AI proxy or a configured model
provider, and caches answers in Postgres. For `/v1/ai/ask` the request is
checked against the book access function and uses the shared `ai_ask` limits
and daily cap.

For book translation (`POST /v1/translate`), the Worker calls the free Google
  translation endpoint with MyMemory as fallback and caches each paragraph by a
  hash of text, source language and target language. Paid publisher books need
  full access before translation; a raw id, `pub-` id or shelf id all resolve to
  the same book.

For donations (`POST /v1/donations/checkout`), anyone without an account may
start a Stripe Checkout Session. The Worker checks the amount in whole pence
(£1 to £1,000) and the interval (`one_time` or `monthly`), counts the request
by address in the shared `donation` limit, and builds the session with
`price_data` in GBP, so no Stripe product is needed. Metadata is only
`kind=donation` and the interval. The success and cancel addresses come from
the allowed site origin, never from the request. The signed webhook
(`POST /v1/stripe/webhook`, `checkout.session.completed`) records a paid
donation in `lumcroft_donations` through `pagefold_donation_record`, apart
from purchases, the ledger and publisher payouts. The page is at
`/donate.html`.

## Where the data lives

- **Accounts, shelf sync, store, publishing, payments, donations,
  notifications, AI caches, stats, community data**: Neon Postgres. The schema
  and SQL functions are in `db/migrations/0001` through `0045`. Migrations are applied in order
  and are the only way to change the database. Row level security restricts
  rows to the signed-in account. Some public reads and file fetches go through
  `security definer` functions with fixed `search_path`.
- **Local desktop and CLI shelf**: a JSON shelf file in the system data folder
  described above. `crates/lumcroft-shelf/src/store.rs` migrates old schema
  versions forward. A non-object file is rejected before migration.
- **Browser storage**: local reader preferences and guest state; signed-in
  state syncs to Postgres.
- **Session**: an opaque random cookie or Bearer token; only its SHA-256 hash
  is stored in `auth_sessions`. The terminal keeps its token in the system
  keychain.
- **Uploaded book files**: stored as base64 text and metadata in
  `pagefold_publisher_books`, with the parsed document JSON beside it. Paid
  file and text reads go through `pagefold_publisher_access()`.
- **Border router memory** (`rateMemory`, caches in `ai.ts`): only a fast local
  guard. Shared limits and long-lived caches live in Postgres `ai_use` and cache
  tables.
- **Secrets**: never in the repository. Worker secrets are set in Cloudflare;
  deploy secrets are GitHub repository secrets.

## Run it locally

Tools needed: Node 20 or newer (CI uses Node 22; this hardening work used Node
24), Rust stable, and the Tauri system packages for your platform (Linux:
`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `librsvg2-dev`,
`libayatana-appindicator3-dev`, `patchelf`; macOS: Xcode command line tools).

Frontend and helper start:

```sh
sh scripts/dev.sh            # installs frontend packages, copies .env.example, starts Vite and the terminal picker
sh scripts/dev.sh --dry-run  # show the steps only
```

Worker tests run against PGlite, a real Postgres compiled to WebAssembly. No
database or secret is needed:

```sh
cd apps/worker
npm ci
npm run check
npm test
```

Desktop and web frontend tests and checks:

```sh
cd apps/desktop
npm ci
npm run check
npm test
npm run build          # desktop frontend bundle
npm run build:web      # WASM parser, static site, load budget check
```

Rust workspace (not installed in the overnight hardening environment):

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo run -p lumcroft-cli -- read book.epub
```

Desktop app from source:

```sh
cd apps/desktop
npm run tauri dev
```

Database migrations in a deployed environment:

```sh
cd apps/worker
npm run migrate
```

## Test and check map

- `apps/worker/tests/*.test.ts`: API, auth, security, shelf, publisher,
  upload checking, payments, translation, AI, notifications and mail. Most run
  every migration in PGlite and call `handleApi` directly. `migrations.test.ts`
  enforces that each SQL function is defined in one migration file only.
- `apps/desktop/tests/*.test.ts`: reader layout, controls, settings mapping,
  web shelf contract, themes, motion, store, CSP and service-worker checks.
- CI (`.github/workflows/ci.yml`) also runs `node tools/scan-secrets.mjs`,
  theme CSV and contrast checks, and the web build with a 220 KiB first-load
  budget.
- `tools/check-site.mjs` loads every built page and asset.

## Deploy

Deployment is automatic from `main` through `.github/workflows/deploy.yml`.
It does nothing when `CLOUDFLARE_API_TOKEN` is absent, so a fork without
secrets stays green.

Repository secrets:

- Required: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `DATABASE_URL`.
- Optional mail: `BREVO_API_KEY` (first choice), `RESEND_API_KEY`, `MAIL_FROM`.
- Optional bots: `TELEGRAM_BOT_TOKEN` (contact bot), `TELEGRAM_SHELF_BOT_TOKEN`
  (shelf bot and mini app sign in).
- Other Worker secrets set in Cloudflare: `PAGEFOLD_FETCH_TOKEN`,
  `AI_PROXY_SECRET`. If `AI_PROXY_SECRET` is set on the Worker, every AI proxy
  call must send `Authorization: Bearer <secret>`; the proxy Worker and the
  main Worker must share the same value.

The deploy workflow deploys the Worker with `wrangler deploy`, reads the
printed Worker address, sets Worker secrets, writes the allowed site origin
into `wrangler.toml`, uploads the static folder to the `lumcroft` Cloudflare
Pages project, then runs the site checks. The old `pagefold` Pages project
gets a redirect.

Releases are separate: `.github/workflows/release.yml` runs after a green CI
on `main` when desktop inputs change. It bumps the patch version, builds macOS,
Windows and Linux packages plus CLI binaries, tags the release and publishes a
GitHub Release with updater files.

## Manual and blocked work

- **AI proxy caller**: `tools/ai-proxy/worker.mjs` now requires the shared
  secret for every call. Any external caller, including the portfolio site if
  it calls the proxy directly, must send the secret or go through the main
  Worker. Decide where the portfolio should call from before deploying the
  proxy change.
- **Payments**: Stripe live keys and webhooks are not in this checkout. Paid
  checkout, refunds and payouts need real sandbox/live verification with keys
  set in Cloudflare. Migration `0042` fixes replayed refunded purchases staying
  refunded, but live webhook replay was not run here.
- **Donations**: the Worker endpoint is tested with Stripe mocked, and the
  donation webhook is tested with PGlite. A real Checkout payment was not run
  here. The existing Stripe webhook endpoint (`/v1/stripe/webhook`) must listen
  to `checkout.session.completed`; that event already carries the donation
  marker, so the same endpoint records book sales and donations. Monthly
  renewal payments after the first one show in Stripe and do not add a second
  row to `lumcroft_donations`. Test one small live payment by hand.
- **Mail**: Brevo/Resend sending was tested only with a stub fetch. Real
  deliverability and sender verification are manual.
- **Desktop packaging and signing**: not built here. Tauri installers,
  updater signing and AppImage metadata need a machine with Rust and Tauri
  packages.
- **Rust changes**: the overnight environment had no Rust toolchain, so the
  Rust edits in `lumcroft-core`, `lumcroft-shelf` and `lumcroft-cli` were not
  compiled or tested. Run the Rust checks above in CI or locally.
- **Phone**: no App Store listing and no hosted phone test was run. Test the
  web reader and Telegram mini app on a real iPhone and Android phone by hand:
  sign in, open a book, change pages and settings, ask AI, translate a
  paragraph, translate the interface, and check the shelf after a reload.
- **D1/Neon migrations**: apply `0042_hardening.sql` to the live database
  before relying on the refund replay guard. The migration workflow does not
  run automatically on deploy unless run separately with `npm run migrate`.
- **Library `countWordsIn`**: EPUB list and code tags are already turned into
  paragraph blocks by the Worker HTML parser, so the list/code branches count
  the same text. Table text inside EPUB is still not extracted into blocks;
  that needs a document-schema change and was left alone.

## Repository map

```
apps/desktop        frontend (TypeScript, Vite) + src-tauri (Rust)
apps/worker         Cloudflare Worker API (TypeScript)
crates/             Rust workspace: core, web, shelf, account, app, catalog, wasm, store, cli
db/migrations/      SQL migrations 0001..0045
tools/              helper scripts and tools/ai-proxy Worker
scripts/            dev launcher and locale helpers
locales/            interface translations
brand/              brand assets
docs/stack.md       this document
```

Licence: MIT, see `LICENSE`.
