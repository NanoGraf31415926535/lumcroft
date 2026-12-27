# The Telegram mini app

The Lumcroft shelf opens inside Telegram at `https://lumcroft.pages.dev/telegram.html`,
through the dedicated shelf bot **@lumcroft_shelf_bot** (bot id 9207385927).
The page sends the signed `initData` string that Telegram gives it to the Worker.
The Worker checks the signature with the shelf bot token (`TELEGRAM_SHELF_BOT_TOKEN`),
finds the Lumcroft account linked to that Telegram user, and starts the same session
cookie the website uses.

## Two bots

- **@lumcroft_shelf_bot** (shelf bot, `TELEGRAM_SHELF_BOT_TOKEN`): the mini app
  sign in, its menu button and commands, and the bot links on the website.
- **@artems_ai_assistent_bot** (contact bot, `TELEGRAM_BOT_TOKEN`): only the contact
  form messages of the Contact page. The mini app never checks a signature with this
  token, so initData signed for the contact bot is refused.

Without `TELEGRAM_SHELF_BOT_TOKEN` the deploy still succeeds with a warning: the
Worker refuses every mini app session (`503`, no cookie), and the shelf bot menu
button and commands are not changed. The contact form keeps working with
`TELEGRAM_BOT_TOKEN`.

## The mini app page

`/telegram.html` is a standalone app page, not a piece of the website. It loads
the base reset of the app (`styles.css`, `shell.css`), the theme tokens
(`leather.css`), the right-to-left rules and `telegram.css`: no site header,
footer, sidebar, page styles or site scripts. One compact app bar holds the
Lumcroft mark and name, and the rest of the window is one scroll area.

- The app fills the Telegram viewport (`viewportStableHeight` and
  `viewportHeight`) and keeps the Telegram safe area (`safeAreaInset`,
  `contentSafeAreaInset`), so the page itself does not scroll.
- It follows the Telegram theme colours (`bg_color`, `secondary_bg_color`,
  `text_color`, `hint_color`, `link_color`, `button_color`,
  `button_text_color`, `destructive_text_color`, `header_bg_color`) through
  `--tg-*` variables. Outside Telegram, or when a colour is missing, the leather
  desk palette from `themes.json` is the fallback.
- Screens: loading skeleton, link code (a masked field with Show/Hide and Copy
  and one primary action), shelf (book cards), empty shelf, error with Try
  again, account (status row, themed back control, unlink sheet) and the
  outside-Telegram fallback.
- The website cookie bar is hidden inside the mini app, so no cookie bar opens
  over it and no analytics consent is asked there.

The Worker routes and the link code rules do not change: the code is eight
characters, stored hashed, one-time, valid for ten minutes, five per hour.

## Routes

- `POST /v1/telegram/session` with `{ init_data, code? }`: check the signature. With
  a link code, link the Telegram account to the account that owns the code. A linked
  account gets a session. A forged, stale or missing signature gets `401 verified:false`
  and no cookie. Without the shelf bot token the route answers `503` and sets no cookie.
- `POST /v1/telegram/link-code` (signed in): make a one-time eight character code for
  the account. The code is stored hashed, lasts ten minutes and works once. The answer
  carries `https://t.me/lumcroft_shelf_bot?startapp=CODE`.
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

## Bot menu button and commands

`apps/worker/tools/set-telegram-menu.mjs` calls the Bot API `setChatMenuButton` with
`https://lumcroft.pages.dev/telegram.html` and title `My shelf`, and `setMyCommands`
with `/start` "Open your shelf" and `/help` "How linking works", for the shelf bot.
The deploy workflow runs it with the `TELEGRAM_SHELF_BOT_TOKEN` repository secret
after the site is live. To run it by hand:

```
cd apps/worker
TELEGRAM_SHELF_BOT_TOKEN="..." node tools/set-telegram-menu.mjs https://lumcroft.pages.dev/telegram.html
```

The contact bot @artems_ai_assistent_bot once had an old mini app and menu
button. Its mini app is gone from BotFather, so the same deploy also runs
`apps/worker/tools/reset-telegram-menu.mjs` with the `TELEGRAM_BOT_TOKEN`
repository secret. It calls `setChatMenuButton` with `{ "type": "default" }`, so
the menu button goes back to a normal chat menu button and opens no web app.
To run it by hand:

```
cd apps/worker
TELEGRAM_BOT_TOKEN="..." node tools/reset-telegram-menu.mjs
```

## Steps in @BotFather (only Artem can do these)

1. The repository secret `TELEGRAM_SHELF_BOT_TOKEN` must hold the token of
   `@lumcroft_shelf_bot`: in [@BotFather](https://t.me/BotFather) send `/mybots`, pick
   `@lumcroft_shelf_bot`, then **API Token**. Add it as a repository secret named
   `TELEGRAM_SHELF_BOT_TOKEN`.
2. Optional manual form of the deploy step: in the same bot, **Bot Settings → Menu
   Button → Configure Menu Button**, send `https://lumcroft.pages.dev/telegram.html`
   and the button title `My shelf`. **Edit Commands** sets `/start` "Open your shelf"
   and `/help` "How linking works".
3. Recommended: in the same bot, **Bot Settings → Configure Mini App → Enable Mini
   App**, and send `https://lumcroft.pages.dev/telegram.html`. This sets the Main Mini
   App, adds a **Launch app** button on the bot profile, and makes
   `https://t.me/lumcroft_shelf_bot?startapp=CODE` open the mini app with the code
   already filled in. Without it that link opens the bot chat and the code is typed by
   hand.

Bot polling is not needed and must not be started.

## Website

The shelf page and the settings page have a **Read in Telegram** entry with the
`https://t.me/lumcroft_shelf_bot` link. The settings page also has **Get link code**,
which shows the code in a read-only masked field with **Show**, **Hide** and
**Copy**, plus the `t.me/lumcroft_shelf_bot?startapp=CODE` link, and
**Unlink Telegram**. A new code always starts masked.

## CSP

`public/_headers` and `public/_worker.js` allow `https://telegram.org` in `script-src`
for `telegram-web-app.js`. Nothing else in the policy changed.
