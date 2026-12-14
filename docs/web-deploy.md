# Deploy the Pagefold web app

This page is the plan for putting the Pagefold web build online for free. Nothing here is done yet. No account is made, nothing is uploaded, and no secret is added.

The web app is one static folder. A free Cloudflare Pages project serves it. The app signs in with Clerk, and the Worker with Neon Postgres keeps one shelf for every account. `docs/accounts.md` has the account, database and Worker steps.

This page covers the static hosting. The account and the shelf are not built into the reader yet; `docs/accounts.md` says what is done and what is next.

## 1. What is built

Everything is in `apps/desktop`. The web build shares the same source as the desktop app.

| Step | Command | What it writes |
| --- | --- | --- |
| Parser | `npm run build:wasm` | `apps/desktop/public/wasm/pagefold_wasm.js` and `pagefold_wasm_bg.wasm` |
| Store index | `node tools/copy-store-index.mjs` | `apps/desktop/public/store-index.json` from `crates/pagefold-catalog/data/seed.json` |
| Type check | `tsc --noEmit` | nothing |
| Bundle | `vite build --config vite.web.config.ts` | `apps/desktop/dist-web` |
| Budget | `node tools/check-web-budget.mjs` | prints the sizes, fails over the budget |

`npm run build:web` runs all five in that order.

From a fresh clone:

```sh
git clone https://github.com/NanoGraf31415926535/pagefold
cd pagefold/apps/desktop
npm ci
rustup target add wasm32-unknown-unknown
npm run build:web
```

Node 22 is the version that CI uses. Rust stable is needed for the WebAssembly parser. `wasm-pack` comes from the dev dependencies, so no global install is needed.

The output folder is `apps/desktop/dist-web`. It is not in git.

The three files that the build generates, `public/wasm`, `public/store-index.json` and `dist-web`, are ignored by git on purpose.

### Measured sizes

Measured in this repository on 14 December 2026 with `node tools/check-web-budget.mjs`.

First load, which is the page, its CSS and JavaScript, the manifest, the icon, the service worker and the two faces the first screen can ask for:

| File | Raw bytes | Gzip bytes |
| --- | --- | --- |
| `/assets/web-*.css` | 67,607 | 11,930 |
| `/assets/web-*.js` | 195,635 | 57,701 |
| `/fonts/inter.woff2` | 48,260 | 48,250 |
| `/fonts/literata.woff2` | 39,260 | 39,233 |
| `/icons/icon-192.png` | 722 | 314 |
| `/index.html` | 1,024 | 466 |
| `/manifest.webmanifest` | 666 | 266 |
| `/sw.js` | 4,546 | 1,598 |
| **Total** | **357,720** | **159,758** |

On demand, fetched only when it is needed:

| File | Raw bytes | Gzip bytes | When |
| --- | --- | --- | --- |
| `store-index.json` | 551,859 | 60,712 | the first time Store opens |
| `wasm/pagefold_wasm_bg.wasm` | 698,686 | 261,764 | the first time a book is opened |
| `wasm/pagefold_wasm.js` | 7,757 | 2,218 | the same moment |

The other 17 font files are on disk but never join the first load. A reader who picks another face downloads that one file.

The whole `dist-web` folder is about 2.2 MB. That is far under the 25 MiB per file limit and the 20,000 file limit.

### The budget

The budget is 225,280 bytes gzip, which is 220 KiB, for the first load. The build fails when the first load goes over it. The check also fails when the store index or the WebAssembly module is missing.

CI runs `npm run build:web`, so the same check runs on every push.

## 2. Cloudflare Pages

Pages serves the static folder over its own network. Static requests and bandwidth do not cost anything on the free plan.

### Settings

| Field | Value |
| --- | --- |
| Project name | `pagefold` |
| Production branch | `main` |
| Framework preset | None |
| Build command | None for a direct upload. `npm run build:web` only for a Git connected build, see the note below |
| Build output directory | `dist-web` |
| Root directory | `apps/desktop` |
| Node version | `NODE_VERSION=22` |

The free URL is `https://pagefold.pages.dev`.

### The build image has no Rust

The Pages build image ships Go, Node.js, Bun, Python and Ruby. It does not ship Rust or `wasm-pack`. `npm run build:web` needs both, because the EPUB parser is Rust compiled to WebAssembly.

So the simple route is a direct upload: build on your Mac, then upload `dist-web`. The build command on the Pages project stays empty.

A Git connected build also works, but only if the build command installs Rust first. For example:

```sh
curl https://sh.rustup.rs -sSf | sh -s -- -y && . "$HOME/.cargo/env" && rustup target add wasm32-unknown-unknown && npm run build:web
```

That adds build minutes and one more thing that can break. The direct upload is the better first choice.

### Upload the folder

```sh
cd apps/desktop
npx wrangler login
npx wrangler pages deploy dist-web --project-name pagefold
```

`wrangler login` opens a browser and waits for you to allow it. That is the manual step in section 5.

The upload sends the whole folder, including `fonts`, `icons`, `wasm`, `store-index.json`, `sw.js` and `manifest.webmanifest`.

### What the free plan gives

| Limit | Free plan |
| --- | --- |
| Static requests | Free and unlimited |
| Bandwidth | Free and unlimited |
| Builds per month | 500 |
| Builds at one time | 1 |
| Build time limit | 20 minutes |
| Files per site | 20,000 |
| Largest file | 25 MiB |
| Custom domains per project | 100 |
| Projects per account | 100 |
| Deployment history | 30 days, plus the 100 most recent and the current one |

Pagefold uses 33 files and 2.2 MB, so the file limits are not close.

## 3. Cloudflare Worker for page fetching

The web app has a website panel and a reader mode. In the browser these need a small fetch service, because a page from another site cannot be read directly. The source is in `apps/worker`, with its own README.

The worker follows the same limits as the Rust side: 64 MB for one page, 8 MB for one entry, a timeout, and a refusal of private address ranges.

### Deploy it later

```sh
cd apps/worker
npx wrangler login
npx wrangler deploy
```

Wrangler prints the address, which looks like `https://pagefold-fetch.<account>.workers.dev`. Do not put that address in git.

### Point the app at it

`VITE_PAGEFOLD_FETCH_URL` is read at build time and baked into the JavaScript. There is no runtime lookup.

For a direct upload, set it in the shell before the build:

```sh
cd apps/desktop
VITE_PAGEFOLD_FETCH_URL=https://pagefold-fetch.<account>.workers.dev npm run build:web
npx wrangler pages deploy dist-web --project-name pagefold
```

For a Git connected build, add the same name under the Pages project, Settings, Environment variables, for the production environment, then start a new deployment.

Without the variable, the app says in plain words that page fetching is not set up in this build and that a book can come from the Store or from a file. Nothing else changes.

### What the free plan gives

| Limit | Workers Free |
| --- | --- |
| Requests per day | 100,000, reset at midnight UTC |
| CPU time per request | 10 ms |
| Memory per request | 128 MB |
| Subrequests per request | 50 |
| Worker size | 64 MiB |
| Workers per account | 100 |

The 10 ms of CPU is the tight one. Fetching a page is mostly waiting, which does not count, but parsing a very large page can pass 10 ms. If that happens often, the Worker needs the paid plan.

Past 100,000 requests in a day Cloudflare answers with error 1027 until midnight UTC. Static files from Pages do not count toward this.

## 4. Neon Postgres for the shelf

The shelf lives in Neon Postgres. One Clerk user id owns every row, and Postgres row level security keeps each account to its own rows. The web app and the desktop app use the same shelf.

The database address is a secret of the Worker in `apps/worker`. It never reaches the browser and it is never in git. `docs/accounts.md` has the migration command, the tables and the keys.

Run the migrations once against the database:

```sh
cd apps/worker
DATABASE_URL="postgres://...-pooler.../neondb?sslmode=require" npm run migrate
```

The answer is `12 Pagefold tables, 12 with row level security.`

The Worker needs two secrets: `DATABASE_URL` and `CLERK_ISSUER`. Set them with `npx wrangler secret put`. The Clerk publishable key is not a secret, and it is the only Clerk value that reaches the browser.

Reading and writing the shelf needs no Clerk secret key: the Worker checks the session token with the public Clerk keys. Two things do need it, and each one is optional:

| What | With `CLERK_SECRET_KEY` | Without it |
| --- | --- | --- |
| Delete account | The shelf is erased and the Clerk user is deleted | The shelf is erased, the Clerk user stays, and the app says so |
| Desktop sign in after a restart | The session id becomes a new token | The app asks for a sign in again |

Set it as a Worker secret only: `npx wrangler secret put CLERK_SECRET_KEY`. It never goes in the Pages build, in `.env`, in git or in a log.

### Sign in on the web

The Pages build also needs `VITE_CLERK_PUBLISHABLE_KEY` (`pk_...`, not a secret) and `VITE_PAGEFOLD_API_URL`, the Worker's address, so the page can read and write the shelf. Both are baked in at build time, the same way as `VITE_PAGEFOLD_FETCH_URL`:

```sh
cd apps/desktop
VITE_PAGEFOLD_FETCH_URL=https://pagefold-fetch.<account>.workers.dev \
VITE_PAGEFOLD_API_URL=https://pagefold-fetch.<account>.workers.dev \
VITE_CLERK_PUBLISHABLE_KEY=pk_test_... \
npm run build:web
```

Without `VITE_CLERK_PUBLISHABLE_KEY` the page shows a sign in screen that says the build has no key, and nobody can get in. There is no signed out mode of the app.

In the Clerk dashboard, add the Pages address (and `http://localhost:1420` while trying it) to the allowed origins, and add `pagefold://auth` as an allowed redirect for the desktop app.

### What the free plan gives

| Limit | Neon Free |
| --- | --- |
| Price | $0 per month, no card |
| Projects | 100 |
| Branches per project | 10 |
| Compute | 100 CU-hours per project per month, up to 2 CU |
| Scale to zero | after 5 minutes idle, always on |
| Storage | 1 GB per project, 20 GB in total |
| Public transfer | 5 GB per project per month |
| Restore history | 6 hours |

When the compute hours or the transfer run out, the database is suspended until the next month. When the storage is full, writes fail.

The shelf does not keep a copy in the browser. It comes from Neon on every open, so a book added on the Mac shows on the phone and the other way around.

## 5. The one manual step

Artem has to sign in to Cloudflare himself. A browser sign in cannot be done from a script, and the account has to be his.

1. Open `https://dash.cloudflare.com/sign-up`.
2. Enter his email and a password, then click Create Account.
3. Open the email from Cloudflare and click the confirmation link.
4. In the dashboard, click Workers & Pages in the left column.
5. Click Create, then the Pages tab, then Upload assets.
6. Name the project `pagefold`, then click Create project.
7. On the Mac, in `apps/desktop`, run `npx wrangler login`. A browser opens. Click Allow.
8. Run `npx wrangler pages deploy dist-web --project-name pagefold`.
9. Open `https://pagefold.pages.dev`.

Steps 1 to 6 are the account and the project. Step 7 is the sign in that ties the terminal to that account. If he stops after step 6, nothing is deployed but nothing is lost.

For the Worker, which keeps the shelf and fetches pages, repeat the same sign in, then run `npx wrangler deploy` in `apps/worker` and set its two secrets as `docs/accounts.md` shows.

## 6. Custom domain

A custom domain is optional. The free `pages.dev` address works on a phone and installs to the home screen.

1. Buy or move a domain to Cloudflare, or add a domain that is already owned.
2. Open the Pages project, then Custom domains, then Set up a domain.
3. Enter the name, for example `read.example.com`.
4. Click Activate. If the domain is in the same Cloudflare account, the DNS record is made for you. If not, add the CNAME that the page shows.
5. Wait for the certificate. It is free.

The free plan allows 100 custom domains per project. The Worker can stay on its `workers.dev` address. A custom domain for the Worker is also optional.

## 7. What is free and what costs money

| Item | Free plan | What costs money |
| --- | --- | --- |
| Static hosting on Pages | All requests and bandwidth | Nothing for this app |
| Pages builds | 500 per month | A paid Cloudflare plan for more builds |
| Pages files | 20,000 files, 25 MiB each | A paid plan for 100,000 files |
| Worker requests | 100,000 per day | Workers Paid, from $5 per month per account |
| Worker CPU | 10 ms per request | Workers Paid for more |
| Neon | 100 CU-hours and 1 GB per project | A paid Neon plan for more |
| Domain name | none | The registrar's yearly fee |
| TLS certificate | free on Pages and on a custom domain | nothing |

What is not covered:

- Traffic above 100,000 worker requests a day needs the paid Worker plan. Static reading does not use the worker.
- A very large page can pass the 10 ms CPU limit on the free Worker.
- Lots of books in one browser can fill the browser storage. That is a device limit, not a hosting cost.
- A custom domain costs its yearly registration fee. Hosting it does not.

## Sources

- Cloudflare Pages limits: https://developers.cloudflare.com/pages/platform/limits/
- Cloudflare Pages build image: https://developers.cloudflare.com/pages/configuration/build-image/
- Cloudflare Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- Cloudflare Workers pricing: https://developers.cloudflare.com/workers/platform/pricing/
- Neon Free plan limits: https://neon.com/faqs/free-plan-limits-and-quotas
- Neon plans: https://neon.com/docs/introduction/plans
