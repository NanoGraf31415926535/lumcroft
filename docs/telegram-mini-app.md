# The Telegram mini app

The Lumcroft shelf opens inside Telegram at `https://lumcroft.pages.dev/telegram.html`.
The page sends the signed `initData` string that Telegram gives it to the Worker.
The Worker checks the signature with the bot token (`TELEGRAM_BOT_TOKEN`), finds the
Lumcroft account linked to that Telegram user, and starts the same session cookie
the website uses.

## Routes

- `POST /v1/telegram/session` with `{ init_data, code? }`: check the signature. With
  a link code, link the Telegram account to the account that owns the code. A linked
  account gets a session. A forged, stale or missing signature gets `401 verified:false`
  and no cookie.
- `POST /v1/telegram/link-code` (signed in): make a one-time eight character code for
  the account. The code is stored hashed, lasts ten minutes and works once.
- `GET /v1/telegram/link` (signed in): the link status.
- `DELETE /v1/telegram/link` (signed in): remove the link.

A Telegram account links to one Lumcroft account at a time. A new sign in rotates the
session token, as every Lumcroft sign in does. Every call to `/v1/shelf` and to the
store stays behind the account session, so a paid book keeps the same lock in the
mini app as on the website.

## Database

`db/migrations/0021_telegram.sql` adds `pagefold_telegram_links` and
`pagefold_telegram_link_codes`. The deploy workflow runs the migrations before the
Worker is deployed.

## Bot menu button

`apps/worker/tools/set-telegram-menu.mjs` calls the Bot API `setChatMenuButton` with
`https://lumcroft.pages.dev/telegram.html`. The deploy workflow runs it with the
`TELEGRAM_BOT_TOKEN` repository secret after the site is live. To run it by hand:

```
cd apps/worker
TELEGRAM_BOT_TOKEN="..." node tools/set-telegram-menu.mjs https://lumcroft.pages.dev/telegram.html
```

## Steps in @BotFather (only Artem can do these)

1. Open [@BotFather](https://t.me/BotFather), send `/mybots`, pick
   `@artems_ai_assistent_bot`, then **Bot Settings → Menu Button → Configure Menu
   Button**. Send `https://lumcroft.pages.dev/telegram.html` and the button title
   `My shelf`. This is the manual form of the deploy step.
2. Optional but recommended: in the same bot, **Bot Settings → Configure Mini App →
   Enable Mini App**, and send `https://lumcroft.pages.dev/telegram.html`. This sets
   the Main Mini App, adds a **Launch app** button on the bot profile, and makes
   `https://t.me/artems_ai_assistent_bot?startapp=CODE` open the mini app with the
   code already filled in. Without it that link opens the bot chat and the code is
   typed by hand.

Bot polling is not needed and must not be started.

## Website

The shelf page and the settings page have a **Read in Telegram** entry with the bot
link. The settings page also has **Get link code**, which shows the code and the
`t.me/artems_ai_assistent_bot?startapp=CODE` link, and **Unlink Telegram**.

## CSP

`public/_headers` and `public/_worker.js` allow `https://telegram.org` in `script-src`
for `telegram-web-app.js`. Nothing else in the policy changed.
