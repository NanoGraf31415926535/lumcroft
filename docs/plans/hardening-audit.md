# Lumcroft hardening audit — 28 December 2026

Scope: `main` at `0a9f25a` (v0.1.14), reviewed on branch
`dev/hardening-2026-12-28`. The review covered the Rust crates, the desktop and
web frontend, the Worker, the AI proxy, the migrations and the release tooling.
Baseline checks at the start of the work: Worker `npm run check` clean,
Worker tests 264 pass / 0 fail; desktop `npm run check` clean, desktop tests
348 pass / 0 fail. No Rust toolchain was installed, so Rust findings are from
source review only.

This file lists concrete findings with file and line references. The plan file
`hardening-plan.md` gives the fix order.

## P0 — data loss, money, access or secrets

### P0-1 Replayed Stripe checkout webhook can make a refunded purchase paid again

- `db/migrations/0015_notifications.sql:218-233` — `pagefold_purchase_paid`
  uses `on conflict (id) do update set status = 'paid' ... refunded_at = null,
  refunded_by = null` with no guard on the current status.
- `first_payment` at line 235 is computed as `old_status is null or old_status
  <> 'paid'`, so a refunded (or disputed) row is treated as a fresh sale too.
- A late or retried `checkout.session.completed` after a refund flips the row
  back to `paid`, restores `pagefold_publisher_access` to `full`
  (`db/migrations/0028_entitlements_foundation.sql:196-203`) and can add a
  second "new sale" notification. The ledger itself dedupes by `pi:`, which
  hides part of the damage.
- Fix: new migration `0042_hardening.sql` replaces the function; keep
  `refunded`/`disputed` status, refund columns and `first_payment = false` for
  those rows.

### P0-2 AI proxy lets any caller through with a spoofed Origin header

- `tools/ai-proxy/worker.mjs:218-220` — `fromPortfolio = origin ===
  PORTFOLIO_ORIGIN`, and `if (!fromPortfolio && !(await authorized(...)))`
  skips the shared-secret check for any request carrying
  `Origin: https://nanograf31415926535.github.io`. `Origin` is set by the
  caller, so `curl -H` with that header reaches Groq and Workers AI with no
  secret, using the owner's quota.
- Existing tests (`apps/worker/tests/ai-proxy.test.ts:180-247`) assert the
  bypass, so they test the hole rather than the intended rule in the file
  header ("Only the Lumcroft Worker may call this Worker").
- Fix: always require the shared secret. Keep the portfolio origin in CORS
  only. Update the tests and add a spoofed-Origin test.

### P0-3 Page-fetch SSRF check misses IPv4-mapped IPv6 in hex form

- `apps/worker/src/index.ts:1030-1050` — `publicIpv6` only checks an embedded
  IPv4 address when it is written dotted (`::ffff:127.0.0.1`). The hex form
  `[::ffff:7f00:1]`, `[::ffff:a9fe:a9fe]`, `[::ffff:c0a8:101]` has no dotted
  tail; `first` is empty, `head` becomes 0 and the function returns `true`.
  URL parsing keeps these as IPv6 literals, so the fetch route can reach
  loopback, link-local and private addresses.
- Fix: expand IPv6 groups, reject `::ffff:0:0/96` mapped addresses through
  `publicIpv4`, reject NAT64 `64:ff9b::/96`, unspecified/multicast and other
  non-global prefixes, and add tests for the hex forms.

## P1 — real defects and broken behaviour

### P1-1 Desktop reader ignores the page-turn speed and turn style controls

- `apps/desktop/src/reader.ts:2160-2169` (`turnTime`) always returns
  `MOTION.pageTurn.duration` (320 ms); `settings.animation_ms` is never read.
- `apps/desktop/src/reader.ts:2074-2095` hardcode `MOTION.pageTurn.duration`
  for the leaf transition and its timeout.
- `apps/desktop/src/reader.ts:2180-2213` (`fadePage`, `sectionTurn`) hardcode
  `MOTION.enter.duration` (180 ms) and ignore `animation_ms`.
- `apps/desktop/src/reader.ts:2044-2046`: the fade branch runs before the
  `duration === 0` check, so `turn: "off"` still fades under system reduced
  motion.
- `apps/desktop/src/feel.ts:46-54` already holds the correct rule
  (`turnDuration`), tested in `tests/feel.test.ts:41-50`, but the reader does
  not use it.
- Fix: use `turnDuration(settings, prefersReducedMotion)` everywhere; make
  `turn: "off"` and zero duration change at once; pass the chosen duration to
  slide, fade and section turns; add tests.

### P1-2 Two-page spread toggle does not take effect until a resize

- `apps/desktop/src/reader.ts:1222-1240` `geometryKey()` omits
  `settings.spread`. `setSettings` sees a page change and schedules a measure,
  but `measureBookRun` returns early because the key matches, so `applyLayout`
  (`:1261-1310`) never reruns and `dataset.spread` stays old.
- Fix: include `spread` in `geometryKey()` and add a regression test.

### P1-3 Non-page controls hide the page text for 160 ms

- `apps/desktop/src/settings-defaults.ts:64-81` `samePageSettings` only
  ignores voice fields. Changing `turn`, `animation_ms`, `reduced_motion` or
  `page_turn_sound` makes the reader think the page must be measured:
  `reader.ts:1085` hides the flow and schedules a 160 ms remeasure that then
  returns early.
- Fix: add those non-page fields to the page shape exclusions.

### P1-4 Settings save failures are silent

- `apps/desktop/src/boot.ts:92` calls `void saveSettings(next)` with no catch;
  `apps/desktop/src/shell.ts:497` chains `.then(...)` with no `.catch(...)`.
  A failed shelf save (offline, 401, 413) leaves the UI showing unsaved
  settings with an unhandled rejection.
- Fix: catch and show the existing error message.

### P1-5 Web shelf writes wrong flat columns and misreads desktop flat columns

- `apps/desktop/src/platform/web-shelf.ts:398-401` `settingsColumn` writes
  `font: settings.font` (a face id such as `inter`) into the column that the
  Rust shelf contract reads as a family (`serif`/`sans`/`mono`, see
  `crates/lumcroft-app/src/lib.rs:1454-1462,1492-1495`), and hardcodes
  `margin: 1` instead of `page_margin / 40` (`lib.rs:56,1459`). A desktop or
  CLI reader on the same account gets the wrong face and a fixed margin.
- `web-shelf.ts:518-535` `fromDocument` treats a family string (`sans`,
  `mono`) as a face id (`faceOf` falls back to serif) and never reads the
  numeric `margin` column. The DB default theme `paper` is also dropped.
- Fix: write `font_family` and scaled margin, read family and margin back,
  map `paper` to `light`; add round-trip tests.

### P1-6 `/v1/ai/ask` rate limit is per-isolate memory only

- `apps/worker/src/ai-ask.ts:90-91,670-686` uses a module-level `Map` with no
  database counter and no daily cap, unlike every other paid route. On Workers
  each isolate has its own map, so the 40/min allowance multiplies across
  isolates.
- Fix: use the shared `allowVisitor`/`allowDaily` counters (kind `ai_ask`),
  keep memory as fallback when the database is down, add an
  `AI_ASK_DAILY_CAP` option, and test the shared counter.

### P1-7 `/v1/ai` spends quota before it checks the request

- `apps/worker/src/ai.ts:129-142`: `withinLimit` runs before `answerFor`, so an
  empty `text` request is answered 400 but still consumes minute, hour and the
  shared daily cap (300).
- Fix: validate the task payload before counting, and count only a request
  that will reach the model.

### P1-8 `/v1/translate` paid-book guard does not normalise ids and allows `missing`

- `apps/worker/src/translate.ts:796-808` passes `book_id` raw to
  `pagefold_publisher_access` and refuses only `preview`/`none`. A store id
  such as `store:pub-...` is `missing`, so the guard is skipped for a locked
  publisher book.
- Fix: normalise with `publisherIdOf` as `ai-ask.ts:183-193` does, and refuse
  `missing` for publisher-prefixed ids, with `preview`/`none`.

### P1-9 Notification mail delays every public response

- `apps/worker/src/api.ts:80-86` awaits `dispatchNotificationEmails` before
  returning the response, although `waitUntil` is available and the comment
  says "after the answer".
- Fix: hand the dispatch promise to `waitUntil` when present, otherwise run it
  without blocking the response.

### P1-10 Request bodies are buffered before the size cap

- `apps/worker/src/ai.ts:155-165`, `ai-ask.ts:127-137`, `stats.ts:117-121`,
  `publisher-core.ts:714-727` (`readObject`), `author.ts:30-34`,
  `telegram.ts:231-240` and `notifications.ts:53` check `Content-Length`,
  then call `request.text()`/`request.json()` and only then measure the
  result. A chunked body with no length is buffered whole.
- Fix: use the existing streaming `readTextCapped` in `http.ts`.

### P1-11 EPUB verification ignores list, code and table text

- `apps/worker/src/upload-verify.ts:280-293` `countWordsIn` reads only
  `block.content.text`. A valid EPUB whose chapter text is in `<li>`, `<pre>`
  or a table counts 0 words and is rejected as "no readable text".
- Fix: count words for list items, code text and table cells too; add a test.

### P1-12 PDF verification decodes the whole file three times

- `apps/worker/src/upload-verify.ts:472-520`: `pdfInfoString` decodes all bytes
  for Title and again for Author, then `checkPdf` decodes the file again.
- Fix: decode once in `checkPdf` and pass the text to metadata extraction.

### P1-13 Rust document engine and shelf defects

All from source review; not compiled (no Rust toolchain installed).

- `crates/lumcroft-core/src/parsers/epub.rs:112,55,78,213`: OPF hrefs are
  percent-encoded URLs but `resolve_path` never decodes them, so chapters,
  cover and images with spaces or non-ASCII names disappear (the chapter loop
  silently `continue`s at line 79).
- `crates/lumcroft-shelf/src/store.rs:94-122`: `migrate` loops forever on a
  valid JSON file that is not an object (`[]`, `null`, a string).
- `crates/lumcroft-shelf/src/store.rs:157`: `version_one_to_two` stamps the
  current `SCHEMA_VERSION` (3) instead of 2, so a v1 file skips the 2→3 step.
- `crates/lumcroft-shelf/src/library.rs:71-137`: `remove_books` and
  `remove_book` leave `chosen_copies` entries pointing at removed books.
- `crates/lumcroft-core/src/detect.rs:339`: big-endian TIFF magic is checked
  as five bytes `MM\0*\0` instead of the four-byte `MM\0*`.
- `crates/lumcroft-cli/src/reader/text.rs:38-55`: the terminal reader ignores
  the saved `margin` setting, so `lumcroft shelf settings --set margin=...`
  changes nothing in the reader.

## Checked and found sound (not changed)

- Worker user isolation, RLS, session cookie flags, session rotation, key
  hashing, key scopes and MCP scope checks.
- CORS allowlist behaviour in `apps/worker/src/http.ts` (fail-closed origin).
- AI proxy request shape, limits, provider fallback and secret handling (apart
  from the Origin bypass).
- Page fetch redirect checks and the dotted IPv4-mapped check (apart from the
  hex IPv6 gap).
- Desktop theme contrast tooling, site checks, secret scan, build budget.
- Most parsers and shelf sync files (spot-checked by a separate read).

## Not covered

- No Rust build, clippy or test run: toolchain not installed on purpose.
- No browser run of the UI: layout and click behaviour verified by source and
  unit tests only; phone checklist is in the final report.
- No live deployment, Stripe event, Neon query or AI call: no secrets, no
  spending.
