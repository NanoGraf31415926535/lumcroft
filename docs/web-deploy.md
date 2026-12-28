# Deploy the Lumcroft web app

This page is the plan for putting the Lumcroft web build online for free. The deploy is one GitHub Actions workflow. A push to `main`, or the Run workflow button, builds the app, deploys the Worker, deploys the static folder to Cloudflare Pages, then checks both addresses. No token sits on anyone's laptop.

The web app is one static folder. A free Cloudflare Pages project serves it. The app signs in with our own email and password sign in on the Worker, and Neon Postgres keeps one shelf for every account. `docs/accounts.md` has the account, the database and the Worker names.

The Neon database is made and migrated. The Cloudflare account is made, and the deploy has run: the Worker is live, and the site is at `https://lumcroft.pages.dev`. Section 5 lists the three values the workflow reads from GitHub.

## 1. What is built

Everything is in `apps/desktop`. The web build shares the same source as the desktop app.

| Step | Command | What it writes |
| --- | --- | --- |
| Parser | `npm run build:wasm` | `apps/desktop/public/wasm/lumcroft_wasm.js` and `lumcroft_wasm_bg.wasm` |
| Store index | `node tools/copy-store-index.mjs` | `apps/desktop/public/store-index.json` from `crates/lumcroft-catalog/data/seed.json` |
| Type check | `tsc --noEmit` | nothing |
| Bundle | `vite build --config vite.web.config.ts` | `apps/desktop/dist-web` |
| Budget | `node tools/check-web-budget.mjs` | prints the sizes, fails over the budget |

`npm run build:web` runs all five in that order.

From a fresh clone:

```sh
git clone https://github.com/NanoGraf31415926535/lumcroft
cd lumcroft/apps/desktop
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
| `store-index.json` | 639,231 | 69,449 | the first time Store opens |
| `wasm/lumcroft_wasm_bg.wasm` | 698,686 | 261,764 | the first time a book is opened |
| `wasm/lumcroft_wasm.js` | 7,757 | 2,218 | the same moment |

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
| Worker variables | Writes `https://lumcroft.pages.dev` into `PAGEFOLD_ALLOWED_ORIGIN` in `apps/worker/wrangler.toml` |
| Worker deploy | `npx wrangler deploy`. The step reads the `workers.dev` address from the deploy output and keeps it. |
| Worker secrets | `DATABASE_URL`, `BREVO_API_KEY`, `RESEND_API_KEY`, `MAIL_FROM` and the optional keys, from the repository secrets, through `npx wrangler secret put` |
| Web packages | `npm ci` in `apps/desktop` |
| Web build | `npm run build:web`, with `VITE_PAGEFOLD_API_URL` and `VITE_PAGEFOLD_FETCH_URL` in the environment |
| Pages project | Makes the `lumcroft` project when it is missing |
| Pages deploy | `npx wrangler pages deploy apps/desktop/dist-web --project-name lumcroft --branch main` |
| Old address | Deploys a redirect page to the old `pagefold` project when it still exists, so old links go to `https://lumcroft.pages.dev/` |
| Checks | `/health` must answer ok, with the database up and sign in set; `/v1/shelf` with no token must answer 401; `https://lumcroft.pages.dev/` must answer the Lumcroft page |

No address is written in the workflow. The Worker address is read from the
deploy output on every run, so a guessed subdomain cannot go wrong, and the
address is never in git.

The build reads its two values from the workflow environment:
`VITE_PAGEFOLD_API_URL` and `VITE_PAGEFOLD_FETCH_URL`, both from the address
that the Worker deploy printed, because one Worker fetches pages and keeps the
shelf. The shelf calls go through the same origin at `/api`.

The static upload sends the whole folder, including `fonts`, `icons`, `wasm`,
`store-index.json`, `sw.js` and `manifest.webmanifest`.

A run with no token is green on purpose, so a push on a repository with no
secrets yet does not show red. The run summary says that nothing was deployed.

### The site address

The site answers at `https://lumcroft.pages.dev`, from the Cloudflare Pages project `lumcroft`. The project was moved from the old `pagefold` project, which answered at `https://pagefold-23p.pages.dev`. Cloudflare fixes a project's `pages.dev` address at creation and does not rename it, so the workflow makes the `lumcroft` project and deploys there. The old `pagefold` project, when it still exists, gets a small redirect deployment that sends every path to `https://lumcroft.pages.dev/` with a 301 status. A plain `pages.dev` host cannot be redirected with Cloudflare Bulk Redirects without a custom domain zone, but the old Pages project itself can serve `_redirects` to the new host.

`SITE_ORIGIN` in the workflow is the site address for the Worker variables and the last check. The app pages, `site-info.ts`, the Worker code and the docs carry the same address.

### The reading AI proxy

The reading AI helper calls the AI proxy Worker `artem-ai-proxy`, kept in `tools/ai-proxy`. It tries Groq first with the `GROQ_API_KEY` secret. When Groq is rate limited, out of quota or returns a server error, it falls back to Cloudflare Workers AI with the same prompt and the same JSON answer. The fallback uses the native `[ai]` binding `AI` in `tools/ai-proxy/wrangler.toml`. It needs no key, no card and no new secret; the Workers Free plan gives 10,000 Neurons a day. The model is `@cf/meta/llama-3.1-8b-instruct-fast`. The response header `X-AI-Provider` says which provider answered: `groq` or `workers-ai`. The per-IP limits and the `AI_PROXY_SECRET` check stay as they are. The portfolio site at `https://nanograf31415926535.github.io` calls the same proxy from the browser, so that exact origin may call without the Bearer secret. Lumcroft and all other origins still need `AI_PROXY_SECRET`. For local work, copy `tools/ai-proxy/.dev.vars.example` to `.dev.vars` and fill it in.

### The repository secrets and variables

Set these in GitHub: Settings, Secrets and variables, Actions.

| Name | Kind | What it is |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | secret | A Cloudflare API token for the account, with Workers Scripts:Edit and Cloudflare Pages:Edit |
| `CLOUDFLARE_ACCOUNT_ID` | secret | `772a140faed1e5ae7d90de7c25d8bea0` |
| `DATABASE_URL` | secret | The pooled Neon address for the project `young-lake-48129089` |

No other value is read. The database was migrated once from a laptop; the
workflow does not run the migrations.

### When the job fails

It fails, and the job shows red, in these cases:

- the Worker deploy prints no `workers.dev` address
- `DATABASE_URL` is empty
- the built page does not carry the Worker address
- `/health` is not ok, the database is down, or sign in is not set
- `/v1/shelf` answers anything but 401 with no token
- `https://lumcroft.pages.dev` does not answer the Lumcroft page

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

The shelf lives in Neon Postgres. One user id owns every row, and Postgres row level security keeps each account to its own rows. The web app and the desktop app use the same shelf.

The database address is a secret of the Worker in `apps/worker`. It never reaches the browser and it is never in git. `docs/accounts.md` has the migration command, the tables and the keys.

The migrations run on every deploy (`npm run migrate` in `apps/worker`), against the Neon project `young-lake-48129089`. The last one, `0007_reading_stats.sql`, adds one daily reading stats row per account: date, seconds, pages and books finished. Do not expect an empty database when you test it.

The Worker needs `DATABASE_URL`. The deploy workflow sets it on every run with `npx wrangler secret put`, from the repository secret. The sign in is our own: no sign-in provider key.

Email is optional for deploy and off without its secrets. Brevo is the first provider: add repository secrets `BREVO_API_KEY` (a Brevo API key) and `MAIL_FROM` (the verified sender address, such as `pagefoldautomatedemail@gmail.com`). Brevo verifies a single sender address without a domain, and its free plan sends 300 emails a day; `docs/accounts.md` has the exact steps. Resend still works as a fallback: set `RESEND_API_KEY` and `MAIL_FROM` instead, or as well. When `BREVO_API_KEY` is set, Brevo sends; otherwise `RESEND_API_KEY` sends. The Deploy workflow copies the present secrets to the Worker on every run. When a provider key and `MAIL_FROM` are set, `/health` reports `"mail":"set"` and account and notification emails are sent.

### Sign in on the web

The sign in is our own. `signin.html` calls `/api/v1/auth/...` on the same
origin. `apps/desktop/public/_worker.js` (Pages advanced mode) sends `/api/...`
to the shelf Worker and passes the `Set-Cookie` back, so the session cookie is
first party. No provider key is built into the page. `VITE_PAGEFOLD_FETCH_URL`
stays for the page fetcher.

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
   then Actions. Add the three secrets from the table in section 2.
3. Push to `main`, or open Actions, choose Deploy and click Run workflow.
4. Open `https://lumcroft.pages.dev` and sign in.

Steps 1 and 2 need a browser. After them the deploy repeats on every push, and
the token stays in GitHub.

## 6. Custom domain

The site works on `https://lumcroft.pages.dev` today. Old `https://pagefold-23p.pages.dev` links go to the new address with a 301 redirect while the old Pages project exists. A shorter address needs a domain that Artem owns, added to this project. Nothing about that is set up.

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

## Publishing ecosystem checklist

New routes, tables and pages follow [the publishing checklist](publishing-checklist.md).
It lists each P0 route with its limit, RLS rule, erasure rule, export, CSP host,
proxy check and i18n status, plus the read-only `npm run verify-schema` check
for live Neon.
