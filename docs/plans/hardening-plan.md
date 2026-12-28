# Lumcroft hardening plan — 28 December 2026

Fix order. Each group ends with Worker `npm run check` and `npm test`, and
desktop `npm run check` and `npm test`, with the real pass and fail counts.
New tests cover every bug that had none. No test is weakened to pass.

## P0

1. **P0-1 Refund replay** — new migration `db/migrations/0042_hardening.sql`
   replacing `pagefold_purchase_paid`. Guard the `on conflict` branch so a
   refunded or disputed row stays refunded/disputed and is not a first payment.
   Add a Worker PGlite test: pay, refund, replay checkout webhook, assert status,
   refund columns, notifications and access.
2. **P0-2 AI proxy Origin bypass** — require the shared secret for every model
   call in `tools/ai-proxy/worker.mjs`. Update `apps/worker/tests/ai-proxy.test.ts`
   to assert that a spoofed portfolio Origin without the secret gets 401, and
   that the portfolio origin still gets CORS when authorised.
3. **P0-3 IPv4-mapped IPv6 SSRF** — harden `publicIpv6` in
   `apps/worker/src/index.ts` and add page-fetch tests for `[::ffff:7f00:1]`,
   `[::ffff:a9fe:a9fe]`, `[::ffff:c0a8:101]` and public IPv6.

## P1

4. **Reader controls** (P1-1, P1-2, P1-3, P1-4): wire `turnDuration` (`feel.ts`)
   through `reader.ts` for slide, fade and section turns; check instant turns
   before the fade branch; put `spread` in `geometryKey`; exclude non-page
   settings in `samePageSettings`; surface settings save failures in `boot.ts`
   and `shell.ts`. Extract the page-shape key helper for a test and add tests.
5. **Shelf flat columns** (P1-5): fix `settingsColumn` and `fromDocument` in
   `apps/desktop/src/platform/web-shelf.ts`, add round-trip tests.
6. **AI limits** (P1-6, P1-7): `ai-ask.ts` uses shared `allowVisitor` and
   `allowDaily` with a new `ai_ask` limit kind and `AI_ASK_DAILY_CAP`; `ai.ts`
   validates the task payload before counting. Add tests.
7. **Translate paid-book guard** (P1-8): normalise the book id and refuse
   missing publisher ids; add a test with a locked book and a `store:pub-` id.
8. **Notification mail** (P1-9): dispatch through `waitUntil` when available;
   add a test that a slow mail send does not delay the response.
9. **Body caps** (P1-10): replace `request.text()`/`request.json()` with
   `readTextCapped` in the listed handlers; add a chunked-body test.
10. **Upload verification** (P1-11, P1-12): count words in list, code and table
    blocks; decode PDF text once.
11. **Rust fixes** (P1-13): EPUB percent-decoding, shelf migrate guard and v1
    version stamp, `chosen_copies` cleanup on removal, TIFF magic, CLI margin.
    Mark clearly as uncompiled and untested here.

## Documentation

12. Remove `docs/` and write `docs/stack.md` as the single newcomer document.
13. Final report A to I, branch head commit, real check results, blockers and
    phone checklist.
