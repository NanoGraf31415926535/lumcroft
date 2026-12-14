# Deploy the Pagefold web app

This page is the plan for putting the Pagefold web build online for free. The deploy is one GitHub Actions workflow. A push to `main`, or the Run workflow button, builds the app, deploys the Worker, deploys the static folder to Cloudflare Pages, then checks both addresses. No token sits on anyone's laptop.

The web app is one static folder. A free Cloudflare Pages project serves it. The app signs in with Clerk, and the Worker with Neon Postgres keeps one shelf for every account. `docs/accounts.md` has the account, the database and the Worker names.

The Neon database is made and migrated. The Cloudflare account is made, and the deploy has run: the Worker is live, and the site is at `https://pagefold-23p.pages.dev`. Section 5 lists the five values the workflow reads from GitHub.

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

## 2. The deploy workflow

`.github/workflows/deploy.yml` does the whole deploy. It runs on every push to
`main`, and from the Run workflow button. It is one job.

| Step | What it does |
| --- | --- |
| Check the token | Stops with a notice when `CLOUDFLARE_API_TOKEN` is missing. Nothing is deployed and the run is green. |
| Tools | Node 22, Rust stable, the `wasm32-unknown-unknown` target, and the Rust cache |
| Worker packages | `npm ci` in `apps/worker` |
| Worker variables | Writes `https://pagefold-23p.pages.dev` into `PAGEFOLD_ALLOWED_ORIGIN` and `CLERK_AUTHORIZED_PARTIES` in `apps/worker/wrangler.toml` |
| Worker deploy | `npx wrangler deploy`. The step reads the `workers.dev` address from the deploy output and keeps it. |
| Worker secrets | `DATABASE_URL` and `CLERK_ISSUER`, from the repository secrets, through `npx wrangler secret put` |
| Web packages | `npm ci` in `apps/desktop` |
| Web build | `npm run build:web`, with `VITE_PAGEFOLD_API_URL`, `VITE_PAGEFOLD_FETCH_URL` and `VITE_CLERK_PUBLISHABLE_KEY` in the environment |
| Pages project | Makes the `pagefold` project when it is missing |
| Pages deploy | `npx wrangler pages deploy apps/desktop/dist-web --project-name pagefold --branch main` |
| Checks | `/health` must answer ok, with the database up and sign in set; `/v1/shelf` with no token must answer 401; `https://pagefold-23p.pages.dev/` must answer the Pagefold page |

No address is written in the workflow. The Worker address is read from the
deploy output on every run, so a guessed subdomain cannot go wrong, and the
address is never in git.

The build reads its two values from the workflow environment:
`VITE_PAGEFOLD_API_URL` from the address that the Worker deploy printed, and
`VITE_CLERK_PUBLISHABLE_KEY` from the repository variable.
`VITE_PAGEFOLD_FETCH_URL` gets the same Worker address, because one Worker
fetches pages and keeps the shelf.

The static upload sends the whole folder, including `fonts`, `icons`, `wasm`,
`store-index.json`, `sw.js` and `manifest.webmanifest`.

A run with no token is green on purpose, so a push on a repository with no
secrets yet does not show red. The run summary says that nothing was deployed.

### Why the address ends in -23p

`pagefold.pages.dev` belongs to another owner, and it serves a different product today. Cloudflare does not give that name to a second project, so the project `pagefold` answers at `https://pagefold-23p.pages.dev`.

`SITE_ORIGIN` in the workflow is the one place the site address is written. The Worker variables and the last check both read it from there, so there is no second copy to forget.

### The repository secrets and variables

Set these in GitHub: Settings, Secrets and variables, Actions.

| Name | Kind | What it is |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | secret | A Cloudflare API token for the account, with Workers Scripts:Edit and Cloudflare Pages:Edit |
| `CLOUDFLARE_ACCOUNT_ID` | secret | `772a140faed1e5ae7d90de7c25d8bea0` |
| `DATABASE_URL` | secret | The pooled Neon address for the project `young-lake-48129089` |
| `CLERK_ISSUER` | secret | The Clerk Frontend API address, `https://<slug>.clerk.accounts.dev` |
| `CLERK_PUBLISHABLE_KEY` | variable | `pk_test_...`. Public by design, and the build needs it |

No other value is read. The database was migrated once from a laptop; the
workflow does not run the migrations.

### Clerk needs two addresses

Add both in the Clerk dashboard:

- `https://pagefold-23p.pages.dev`, as an allowed origin and as a redirect address.
- `pagefold://auth`, as a redirect address. The desktop app comes back on it.

### When the job fails

It fails, and the job shows red, in these cases:

- the Worker deploy prints no `workers.dev` address
- `DATABASE_URL` or `CLERK_ISSUER` is empty
- the built page does not carry the Worker address
- `/health` is not ok, the database is down, or sign in is not set
- `/v1/shelf` answers anything but 401 with no token
- `https://pagefold-23p.pages.dev` does not answer the Pagefold page

## 3. Cloudflare Worker for page fetching

The web app has a website panel and a reader mode. In the browser these need a small fetch service, because a page from another site cannot be read directly. The source is in `apps/worker`, with its own README.

The worker follows the same limits as the Rust side: 64 MB for one page, 8 MB for one entry, a timeout, and a refusal of private address ranges.

### Who deploys it

The workflow in section 2 does. It runs `npx wrangler deploy` in `apps/worker`, reads the address from the output, and puts it in the build as `VITE_PAGEFOLD_API_URL` and `VITE_PAGEFOLD_FETCH_URL`. Wrangler prints an address that looks like `https://pagefold-fetch.<account-subdomain>.workers.dev`. Nothing is typed by hand, and the address is never in git.

`VITE_PAGEFOLD_FETCH_URL` is read at build time and baked into the JavaScript. There is no runtime lookup. A build on a laptop can set it by hand:

```sh
cd apps/desktop
VITE_PAGEFOLD_FETCH_URL=https://pagefold-fetch.<account-subdomain>.workers.dev npm run build:web
```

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

The migrations ran once, on 14 December 2026, against the Neon project `young-lake-48129089`. The answer was `12 Pagefold tables, 12 with row level security.` Do not run them again on that database, and do not expect an empty database when you test it.

The Worker needs two secrets: `DATABASE_URL` and `CLERK_ISSUER`. The deploy workflow sets both on every run with `npx wrangler secret put`, from the repository secrets. The Clerk publishable key is not a secret, and it is the only Clerk value that reaches the browser.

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
VITE_PAGEFOLD_FETCH_URL=https://pagefold-fetch.<account-subdomain>.workers.dev \
VITE_PAGEFOLD_API_URL=https://pagefold-fetch.<account-subdomain>.workers.dev \
VITE_CLERK_PUBLISHABLE_KEY=pk_test_... \
npm run build:web
```

Without `VITE_CLERK_PUBLISHABLE_KEY` the page shows a sign in screen that says the build has no key, and nobody can get in. There is no signed out mode of the app.

In the Clerk dashboard, add `https://pagefold-23p.pages.dev` to the allowed origins, and add both `https://pagefold-23p.pages.dev` and `pagefold://auth` as allowed redirects. Section 2 has the same two addresses.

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

## 5. What Artem does before the first run

1. Make a Cloudflare API token. Open
   `https://dash.cloudflare.com/profile/api-tokens`, click Create Token, then
   Custom token. Give it Workers Scripts:Edit and Cloudflare Pages:Edit for the
   one account. Copy the token once; the dashboard never shows it again.
2. Open the repository in GitHub, then Settings, then Secrets and variables,
   then Actions. Add the four secrets and the one variable from the table in
   section 2.
3. Add the two Clerk redirect addresses: `https://pagefold-23p.pages.dev` and
   `pagefold://auth`.
4. Push to `main`, or open Actions, choose Deploy and click Run workflow.
5. Open `https://pagefold-23p.pages.dev` and sign in.

Steps 1 and 2 need a browser. After them the deploy repeats on every push, and
the token stays in GitHub.

## 6. Custom domain

The site works on `https://pagefold-23p.pages.dev` today. A shorter address needs a domain that Artem owns, added to this project. Nothing about that is set up.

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
