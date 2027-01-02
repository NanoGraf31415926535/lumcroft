// The Lumcroft shelf service.
//
// Every request here belongs to one account, and that account is the only
// owner of every row it touches. The service never takes a user id from the
// caller: it comes from the signed session cookie, and Postgres enforces it
// with row level security.
//
// The work happens in Postgres, not in the Worker. A shelf is built by one
// query and replaced by one query, so a request stays well under the 10 ms of
// CPU that the free Worker plan allows.

import { handleAdmin } from "./admin.ts";
import { handleAdminApiKeys, handleApiKeys } from "./api-keys.ts";
import { handleAuthor, handleAuthorPublic } from "./author.ts";
import { isApiKeyRequest } from "./api-auth.ts";
import { handleAi } from "./ai.ts";
import { handleAiAsk } from "./ai-ask.ts";
import type { AiAskEnv } from "./ai-ask.ts";
import { handleAbout, handleReaderTalk } from "./book-page.ts";
import type { AiEnv } from "./ai.ts";
import { AuthError, clearedCookie, handleAuth, sessionOwner } from "./auth.ts";
import type { AuthEnv, WaitUntil } from "./auth.ts";
import { asDbError } from "./db.ts";
import type { Db, Query } from "./db.ts";
import { handleContact, telegramConfigured } from "./contact.ts";
import { handleCommunity } from "./community.ts";
import { handleFunbase } from "./funbase.ts";
import { handleDiscover } from "./discovery.ts";
import { handleDonations } from "./donations.ts";
import type { DonationEnv } from "./donations.ts";
import type { ContactEnv } from "./contact.ts";
import { handleFileFetch } from "./file-fetch.ts";
import { corsHeaders } from "./http.ts";
import { mailReady } from "./mail.ts";
import { handleMcp, mcpCorsOrigins } from "./mcp.ts";
import { dispatchNotificationEmails, handleNotifications } from "./notifications.ts";
import { handlePublicApi } from "./public-api.ts";
import { handlePublisher, handleSharePublic, handleStorePublic } from "./publisher.ts";
import { handleReader } from "./reader.ts";
import type { PublisherEnv } from "./publisher.ts";
import { handlePublicSeries, handlePublicWork, handleStudio } from "./studio.ts";
import { handleRevenue } from "./revenue.ts";
import { handleStats } from "./stats.ts";
import { handleTelegram, shelfBotConfigured } from "./telegram.ts";
import type { TelegramEnv } from "./telegram.ts";
import { handleStripeWebhook, stripeConfigured, stripeWebhookConfigured } from "./stripe.ts";
import { handleEditions, handleTranslate } from "./translate.ts";
import type { TranslateEnv } from "./translate.ts";

/// The values this service reads from its environment. The database address
/// stays here: it is never sent to a browser.
export interface ApiEnv
  extends AiEnv, AiAskEnv, AuthEnv, TranslateEnv, PublisherEnv, ContactEnv, TelegramEnv, DonationEnv {
  /// The Neon Postgres address. A Worker secret.
  DATABASE_URL?: string;
  /// The one origin that may call this service.
  PAGEFOLD_ALLOWED_ORIGIN?: string;
  /// Extra origins allowed to call the MCP endpoint from a browser.
  MCP_ALLOWED_ORIGINS?: string;
}

/// The largest shelf document this service accepts, in bytes.
const MAX_SHELF_BYTES = 8 * 1024 * 1024;

/// A shelf request, or null when the address belongs to another part of the
/// Worker, such as a page fetch. After the answer, any notification that waits
/// for an email is sent once, when the mail provider is set up.
export async function handleApi(
  request: Request,
  env: ApiEnv,
  open: () => Promise<Db>,
  waitUntil?: WaitUntil,
): Promise<Response | null> {
  const response = await routeApi(request, env, open, waitUntil);
  const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
  // Account sign-in routes send their own account emails. Only registration
  // can create a notification among them, so the other auth routes do not run
  // the notification outbox.
  const mayHaveNotifications =
    path !== "/health" &&
    path !== "/mcp" &&
    !isApiKeyRequest(request) &&
    (!path.startsWith("/v1/auth/") || path === "/v1/auth/register");
  if (response && mayHaveNotifications && mailReady(env)) {
    // Send the notification mail after the response. In the Worker the
    // request context keeps the promise alive with waitUntil; a caller with
    // no context (tests, scripts) waits so the work is not dropped.
    const dispatch = dispatchNotificationEmails(env, open, request.url).catch((error) => {
      console.error("pagefold notification email:", asDbError(error).message);
    });
    if (waitUntil) {
      waitUntil(dispatch);
    } else {
      await dispatch;
    }
  }
  return response;
}

async function routeApi(
  request: Request,
  env: ApiEnv,
  open: () => Promise<Db>,
  waitUntil?: WaitUntil,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path !== "/health" && path !== "/mcp" && !path.startsWith("/v1/")) {
    return null;
  }
  const cors = corsHeaders(
    request,
    path === "/mcp" ? mcpCorsOrigins(env) : env.PAGEFOLD_ALLOWED_ORIGIN ?? "",
  );
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  try {
    if (path === "/health") {
      return await health(env, open, cors);
    }
    // The MCP endpoint on the same Worker: same Bearer key, same scopes and
    // limits, with the MCP TypeScript SDK doing the protocol work.
    if (path === "/mcp") {
      return await handleMcp(request, env, open);
    }
    // A `lum_live_...` Bearer key belongs to the public REST API. Session
    // cookies and session bearer tokens keep their own routes below.
    if (isApiKeyRequest(request)) {
      return await handlePublicApi(request, env, open);
    }
    // The AI helper has no account of its own: every visitor is counted by
    // address, so a reader who has not signed in can still ask.
    if (path === "/v1/ai") {
      return await handleAi(request, env, cors, open);
    }
    // Book translation and edition language counts need no account: the free
    // endpoint is reached only here, and every visitor is counted by address.
    if (path === "/v1/translate") {
      return await handleTranslate(request, env, cors, open);
    }
    if (path === "/v1/editions") {
      return await handleEditions(request, env, cors, open);
    }
    if (path === "/v1/about") {
      return await handleAbout(request, env, cors, open);
    }
    if (path === "/v1/reader-talk") {
      return await handleReaderTalk(request, env, cors, open);
    }
    // The Contact page may send a message to the developer's Telegram chat.
    // Anyone may send one; the route is counted by address and capped.
    if (path === "/v1/contact/telegram") {
      return await handleContact(request, path, env, cors, open);
    }
    // Book files from Project Gutenberg and the Internet Archive have no
    // account of their own: anyone may download a free book file.
    if (path === "/v1/fetch") {
      return await handleFileFetch(request, cors, {}, env, open);
    }
    // Stripe tells this Worker about a paid Checkout Session, a refund or a
    // dispute with a signed event. Only a valid signature can change a purchase.
    if (path === "/v1/stripe/webhook") {
      return await handleStripeWebhook(request, env, open, cors);
    }
    // Donations to Lumcroft need no account. The amount is checked in the
    // Worker, the route is counted by address and Stripe Checkout takes the card.
    if (path === "/v1/donations/checkout") {
      return await handleDonations(request, path, env, cors, open);
    }
    // Publisher books in the store: list, details, cover, preview, gated file
    // and text, and one-time GBP Checkout. Listing and previews are open.
    if (path === "/v1/store/books" || path.startsWith("/v1/store/books/")) {
      const store = await handleStorePublic(request, path, env, cors, open);
      if (store) {
        return store;
      }
    }
    // Share codes resolve to published books without a sign in.
    if (path === "/v1/share" || path.startsWith("/v1/share/")) {
      const share = await handleSharePublic(request, path, env, cors, open);
      if (share) {
        return share;
      }
    }
    // P4 discovery: public search, section spots and rich book pages. No
    // sign in is needed; free books and paid samples are open to everyone.
    const discover = await handleDiscover(request, path, env, open, cors);
    if (discover) {
      return discover;
    }
    // P5 community: rules, reviews, reports, reading lists, clubs, follows and
    // author updates. Public reads work signed out; Postgres checks the
    // session owner, the rules consent, the rate limits and the admin flag.
    if (path === "/v1/community" || path.startsWith("/v1/community/")) {
      const communityOwner = await sessionOwner(request, open).catch(() => null);
      const communityDb = await open();
      const community = await handleCommunity(request, path, communityDb, communityOwner, cors);
      if (community) {
        return community;
      }
    }
    // Funbase: author fanbases, author posts, reader comments, reactions,
    // reports and moderation. Public reads work signed out; Postgres checks
    // the session owner, the verified email, the rate limits and the admin flag.
    if (path === "/v1/funbase" || path.startsWith("/v1/funbase/")) {
      const funbaseOwner = await sessionOwner(request, open).catch(() => null);
      const funbaseDb = await open();
      const funbase = await handleFunbase(request, path, funbaseDb, funbaseOwner, cors, env);
      if (funbase) {
        return funbase;
      }
    }
    // Reading AI with citations. A signed-in owner sees owned books; a
    // signed-out visitor may ask about free books only. Only the selected
    // passages and the question leave the Worker.
    if (path === "/v1/ai/ask") {
      const askOwner = await sessionOwner(request, open).catch(() => null);
      const askDb = await open();
      const ask = await handleAiAsk(request, path, env, askDb, askOwner, cors);
      if (ask) {
        return ask;
      }
    }
    // Public author pages: profile and approved books, no sign in needed.
    if (path.startsWith("/v1/authors/")) {
      const publicAuthor = await handleAuthorPublic(request, path, open, cors);
      if (publicAuthor) {
        return publicAuthor;
      }
    }
    // Public work pages: /v1/books/<work-slug> returns an approved listing.
    // A shelf book id that matches no work slug falls through to the shelf.
    if (path.startsWith("/v1/books/") && request.method === "GET") {
      const publicWork = await handlePublicWork(request, path, env, cors, open);
      if (publicWork) {
        return publicWork;
      }
    }
    // Public series pages: /v1/series/<slug> lists approved works only.
    if (path.startsWith("/v1/series/")) {
      const publicSeries = await handlePublicSeries(request, path, env, cors, open);
      if (publicSeries) {
        return publicSeries;
      }
    }
    // Sign in, sign out, the session itself and the emailed code. These
    // routes need no session of their own.
    const auth = await handleAuth(request, path, env, cors, open, waitUntil);
    if (auth) {
      return auth;
    }
    // The Telegram mini app door: a signed initData string signs a linked
    // Telegram account in, and a one-time code links it to an account.
    const telegram = await handleTelegram(request, path, env, cors, open, waitUntil);
    if (telegram) {
      return telegram;
    }
    const owner = await signIn(request, open);
    const db = await open();
    // API key management for the signed in account, and the admin view that
    // can block or unblock an account's API access.
    const keys = await handleApiKeys(request, path, db, owner, cors);
    if (keys) {
      return keys;
    }
    const adminKeys = await handleAdminApiKeys(request, path, db, owner, cors);
    if (adminKeys) {
      return adminKeys;
    }
    // P2 revenue routes: the immutable ledger earnings, closed statements,
    // manual payouts, admin refunds and the admin ledger view, plus the
    // separate simulated environment. The simulator is off unless
    // PAYMENTS_MODE=simulated.
    const revenue = await handleRevenue(request, path, env, db, owner, cors);
    if (revenue) {
      return revenue;
    }
    // P3 reader routes: the live owned library, progress, highlights, notes,
    // collections and admin gifts.
    const reader = await handleReader(request, path, db, owner, cors);
    if (reader) {
      return reader;
    }
    // Author Studio routes: overview, pricing, discounts, export, removal
    // and series. Roles and ownership are read from Postgres.
    const studio = await handleStudio(request, path, env, db, owner, cors);
    if (studio) {
      return studio;
    }
    // Hidden publisher page and the publisher part of the admin page. Roles are
    // read from Postgres in the handler, never from the request body.
    const publisher = await handlePublisher(request, path, env, db, owner, cors);
    if (publisher) {
      return publisher;
    }
    // Author identity and pen names for the signed in publisher or admin.
    const author = await handleAuthor(request, path, db, owner, cors);
    if (author) {
      return author;
    }
    // The notifications of the signed in account. Every query is scoped to
    // the session owner, never to an id from the request.
    const notifications = await handleNotifications(request, path, db, owner, cors);
    if (notifications) {
      return notifications;
    }
    if (path === "/v1/me") {
      if (request.method === "GET") {
        return await me(db, owner, cors);
      }
      if (request.method === "DELETE") {
        return await eraseAccount(db, owner, cors);
      }
      return json(405, { error: "Your account is read with GET and erased with DELETE." }, cors);
    }
    if (path === "/v1/me/entitlements") {
      if (request.method !== "GET") {
        return json(405, { error: "Your entitlements are read with GET." }, cors);
      }
      const rows = await db.run(owner, [{ text: "select pagefold_entitlement_list() as entitlements" }]);
      return json(200, { entitlements: value(rows, 0, "entitlements") ?? [] }, cors);
    }
    if (path === "/v1/shelf") {
      return await shelf(request, db, owner, cors);
    }
    if (path === "/v1/stats") {
      return await handleStats(request, db, owner, cors);
    }
    if (path === "/v1/admin/stats" || path === "/v1/admin/users") {
      return await handleAdmin(request, path, db, owner, cors);
    }
    const book = /^\/v1\/books\/([^/]+)$/.exec(path);
    if (book) {
      let id = "";
      try {
        id = decodeURIComponent(book[1] ?? "");
      } catch {
        return json(400, { error: "That book id is not valid." }, cors);
      }
      return await bookById(request, db, owner, id, cors);
    }
    return json(404, { error: "There is no such Lumcroft service address." }, cors);
  } catch (error) {
    if (error instanceof AuthError) {
      return json(error.status, { error: error.message }, cors);
    }
    return databaseError(error, cors);
  }
}

/// A plain answer about the service, its database and its sign in, for a check
/// by hand. It names no address and no secret.
async function health(
  env: ApiEnv,
  open: () => Promise<Db>,
  cors: Record<string, string>,
): Promise<Response> {
  let database = "up";
  try {
    const db = await open();
    await db.run(null, [{ text: "select 1 as ok" }]);
  } catch (error) {
    database = "down";
    console.error("pagefold health:", asDbError(error).message);
  }
  return json(
    200,
    {
      ok: true,
      service: "lumcroft",
      version: 1,
      database,
      sign_in: "set",
      mail: mailReady(env) ? "set" : "off",
      // telegram: the contact bot of the Contact page. telegram_shelf: the
      // shelf bot of the Telegram mini app.
      telegram: telegramConfigured(env) ? "set" : "unset",
      telegram_shelf: shelfBotConfigured(env) ? "set" : "unset",
      stripe_key: stripeConfigured(env) ? "set" : "unset",
      stripe_webhook: stripeWebhookConfigured(env) ? "set" : "unset",
      donations: stripeConfigured(env) ? "set" : "unset",
    },
    cors,
  );
}

/// Who the caller is, and the row that makes them an owner.
async function me(db: Db, owner: string, cors: Record<string, string>): Promise<Response> {
  const rows = await db.run(owner, [
    { text: "select pagefold_user_ensure() as user" },
    { text: "select is_admin, role, display_name from pagefold_users where id = auth.user_id()" },
  ]);
  const user = value(rows, 0, "user");
  const admin = rows[1]?.[0]?.is_admin === true;
  const role = admin ? "admin" : String(rows[1]?.[0]?.role ?? "reader");
  const displayName = typeof rows[1]?.[0]?.display_name === "string" ? rows[1]?.[0]?.display_name : null;
  const shown =
    user && typeof user === "object" && !Array.isArray(user)
      ? { ...(user as Record<string, unknown>), is_admin: admin, role, display_name: displayName }
      : { is_admin: admin, role, display_name: displayName };
  return json(200, { user: shown }, cors);
}

/// Erase the caller's account: the shelf, the sign in and every session.
/// The account row stays as an anonymous tombstone when accounting records
/// (purchases, payouts) point at it, and publisher books with purchase history
/// stay as unpublished rows. Paid sales and pending payouts block erasure
/// until they are settled or refunded.
async function eraseAccount(db: Db, owner: string, cors: Record<string, string>): Promise<Response> {
  let blocked = false;
  try {
    const checks = await db.run(owner, [
      {
        text: `select exists (
                 select 1 from pagefold_purchases
                 where publisher_id = auth.user_id() and status in ('paid', 'disputed')
                   and environment = 'live'
               ) as paid_sales`,
      },
      {
        text: `select exists (
                 select 1 from pagefold_publisher_payouts
                 where publisher_id = auth.user_id() and status = 'pending'
                   and environment = 'live'
               ) as pending_payout`,
      },
    ]);
    blocked = checks[0]?.[0]?.paid_sales === true || checks[1]?.[0]?.pending_payout === true;
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code !== "42P01" && failure.code !== "42883" && failure.code !== "42703") {
      throw error;
    }
  }
  if (blocked) {
    return json(
      409,
      {
        error:
          "You have paid sales or an unsettled payout. Lumcroft keeps those accounting records, so settle or refund them before erasing the account.",
      },
      cors,
    );
  }
  // The Telegram tables come with migration 0021. A database that has not run
  // it yet cannot hold a Telegram link, so erasure skips those two deletes.
  let hasTelegram = false;
  let hasDeviceCodes = false;
  try {
    const found = await db.run(owner, [
      {
        text: `select to_regclass('public.pagefold_telegram_links') is not null
                    and to_regclass('public.pagefold_telegram_link_codes') is not null as present`,
      },
    ]);
    hasTelegram = found[0]?.[0]?.present === true;
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code !== "42P01" && failure.code !== "42883" && failure.code !== "42703") {
      throw error;
    }
  }
  try {
    const found = await db.run(owner, [
      { text: "select to_regclass('public.auth_device_codes') is not null as present" },
    ]);
    hasDeviceCodes = found[0]?.[0]?.present === true;
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code !== "42P01" && failure.code !== "42883" && failure.code !== "42703") {
      throw error;
    }
  }
  // The P0 tables arrive with migrations 0025 to 0029. A database without
  // them skips these deletes; consent records and ledger rows are append-only
  // and stay under the anonymous tombstone id, never under a name or email.
  let hasP0Author = false;
  let hasP0Entitlements = false;
  let hasP0BookFiles = false;
  try {
    const found = await db.run(owner, [
      {
        text: `select to_regclass('public.pagefold_author_profiles') is not null
                    and to_regclass('public.pagefold_pen_names') is not null
                    and to_regclass('public.pagefold_works') is not null
                    and to_regclass('public.pagefold_editions') is not null as author,
                    to_regclass('public.pagefold_entitlements') is not null as entitlements,
                    to_regclass('public.pagefold_book_files') is not null as files`,
      },
    ]);
    hasP0Author = found[0]?.[0]?.author === true;
    hasP0Entitlements = found[0]?.[0]?.entitlements === true;
    hasP0BookFiles = found[0]?.[0]?.files === true;
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code !== "42P01" && failure.code !== "42883" && failure.code !== "42703") {
      throw error;
    }
  }
  let hasP1Studio = false;
  try {
    const found = await db.run(owner, [
      {
        text: `select to_regclass('public.pagefold_removal_requests') is not null
                    and to_regclass('public.pagefold_book_prices') is not null
                    and to_regclass('public.pagefold_series') is not null as present`,
      },
    ]);
    hasP1Studio = found[0]?.[0]?.present === true;
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code !== "42P01" && failure.code !== "42883" && failure.code !== "42703") {
      throw error;
    }
  }
  // P5 community: the tables arrive with migration 0039 to 0041, so an older
  // database skips these deletes. Posts, reviews, comments, lists, clubs,
  // follows, blocks, consents and the reader's own reports go with the account.
  let hasP5Community = false;
  try {
    const found = await db.run(owner, [
      {
        text: `select to_regclass('public.pagefold_reviews') is not null
                    and to_regclass('public.pagefold_reading_lists') is not null
                    and to_regclass('public.pagefold_book_clubs') is not null
                    and to_regclass('public.pagefold_community_reports') is not null as present`,
      },
    ]);
    hasP5Community = found[0]?.[0]?.present === true;
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code !== "42P01" && failure.code !== "42883" && failure.code !== "42703") {
      throw error;
    }
  }
  // Funbase tables (migration 0043). Erasure removes the fanbase rows, so a
  // reader's comments and reports and an author's fanbase do not outlive the
  // account.
  let hasFunbase = false;
  try {
    const found = await db.run(owner, [
      {
        text: `select to_regclass('public.pagefold_fanbases') is not null
                    and to_regclass('public.pagefold_fanbase_comments') is not null as present`,
      },
    ]);
    hasFunbase = found[0]?.[0]?.present === true;
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code !== "42P01" && failure.code !== "42883" && failure.code !== "42703") {
      throw error;
    }
  }
  const rows = await db.run(owner, [
    { text: "select pagefold_shelf_erase() as removed" },
    // Revoke every API key and drop API leftovers before the sign in goes.
    {
      text: `update api_keys
             set revoked_at = coalesce(revoked_at, now()),
                 revoked_reason = coalesce(revoked_reason, 'account_erased')
             where account_id = auth.user_id()`,
    },
    { text: "delete from api_idempotency where account_id = auth.user_id()" },
    { text: "delete from api_usage_daily where account_id = auth.user_id()" },
    { text: "delete from auth_sessions where user_id = auth.user_id()" },
    {
      text: `delete from auth_codes where email in
             (select email from auth_credentials where user_id = auth.user_id())`,
    },
    {
      text: `delete from auth_password_resets where email in
             (select email from auth_credentials where user_id = auth.user_id())`,
    },
    { text: "delete from pagefold_notifications where user_id = auth.user_id()" },
    ...(hasP1Studio
      ? [
          { text: "delete from pagefold_removal_requests where user_id = auth.user_id()" },
          {
            text: `delete from pagefold_book_prices
                   where book_id in (
                     select id from pagefold_publisher_books where publisher_id = auth.user_id()
                   )`,
          },
          {
            text: `delete from pagefold_series
                   where author_id in (
                     select id from pagefold_author_profiles where user_id = auth.user_id()
                   )`,
          },
        ]
      : []),
    ...(hasP5Community
      ? [
          { text: "delete from pagefold_review_comments where user_id = auth.user_id()" },
          { text: "delete from pagefold_reviews where reviewer_id = auth.user_id()" },
          { text: "delete from pagefold_author_posts where user_id = auth.user_id()" },
          { text: "delete from pagefold_community_reports where reporter_id = auth.user_id()" },
          {
            text: `delete from pagefold_community_blocks
                   where blocker_id = auth.user_id() or blocked_id = auth.user_id()`,
          },
          { text: "delete from pagefold_community_consents where user_id = auth.user_id()" },
          { text: "delete from pagefold_follows where follower_id = auth.user_id()" },
          { text: "delete from pagefold_reading_lists where owner_id = auth.user_id()" },
          { text: "delete from pagefold_book_club_members where user_id = auth.user_id()" },
          { text: "delete from pagefold_book_clubs where owner_id = auth.user_id()" },
          { text: "delete from pagefold_reader_profiles where user_id = auth.user_id()" },
        ]
      : []),
    ...(hasFunbase
      ? [
          { text: "delete from pagefold_fanbase_reports where reporter_user_id = auth.user_id()" },
          {
            text: `delete from pagefold_fanbase_reports
                   where target_id in (
                     select id from pagefold_fanbase_comments where user_id = auth.user_id()
                   )`,
          },
          { text: "delete from pagefold_fanbases where owner_user_id = auth.user_id()" },
          { text: "delete from pagefold_fanbase_comments where user_id = auth.user_id()" },
          { text: "delete from pagefold_fanbase_comment_reactions where user_id = auth.user_id()" },
          { text: "delete from pagefold_fanbase_members where user_id = auth.user_id()" },
          { text: "delete from pagefold_fanbase_bans where user_id = auth.user_id()" },
          { text: "delete from pagefold_fanbase_locks where user_id = auth.user_id()" },
        ]
      : []),
    ...(hasP0Entitlements
      ? [{ text: "delete from pagefold_entitlements where user_id = auth.user_id()" }]
      : []),
    ...(hasP0Author
      ? [{ text: "delete from pagefold_author_profiles where user_id = auth.user_id()" }]
      : []),
    ...(hasP0BookFiles
      ? [
          {
            text: `delete from pagefold_book_files
                   where book_id in (
                     select id from pagefold_publisher_books where publisher_id = auth.user_id()
                   )`,
          },
        ]
      : []),
    ...(hasDeviceCodes
      ? [{ text: "delete from auth_device_codes where user_id = auth.user_id()" }]
      : []),
    ...(hasTelegram
      ? [
          { text: "delete from pagefold_telegram_links where user_id = auth.user_id()" },
          { text: "delete from pagefold_telegram_link_codes where user_id = auth.user_id()" },
        ]
      : []),
    { text: "delete from pagefold_publisher_terms where user_id = auth.user_id()" },
    { text: "delete from pagefold_reading_stats where user_id = auth.user_id()" },
    // A book with no purchase history goes, with its stored file and cover.
    // A book with any purchase record stays unpublished so the sale keeps its
    // book link, but its file, cover and extracted text are removed.
    {
      text: `delete from pagefold_publisher_events
             where book_id in (
               select id from pagefold_publisher_books where publisher_id = auth.user_id()
             )`,
    },
    {
      text: `delete from pagefold_publisher_books b
             where b.publisher_id = auth.user_id()
               and not exists (select 1 from pagefold_purchases p where p.book_id = b.id)`,
    },
    {
      text: `update pagefold_publisher_books
             set status = 'unpublished',
                 unpublished_at = coalesce(unpublished_at, now()),
                 updated_at = now(),
                 cover_type = null,
                 cover_data = null,
                 file_name = '',
                 file_sha256 = '',
                 file_data = '',
                 document_json = '{}'::jsonb,
                 preview_json = '{}'::jsonb
             where publisher_id = auth.user_id()`,
    },
    // Purchases and payouts stay for tax and accounting, linked to the
    // anonymous id below. A publisher name snapshot is replaced.
    {
      text: "select pagefold_erase_publisher_purchases(auth.user_id())",
    },
    // Anonymise the account row and remove the sign in. Purchases and payouts
    // stay linked to this anonymous id. account_erased_at marks the tombstone
    // so key authentication stays closed even with no credentials row.
    {
      text: `update pagefold_users
             set email = null, display_name = null, role = 'reader', is_admin = false,
                 notify_email = false, last_sign_in_at = null,
                 account_erased_at = coalesce(account_erased_at, now())
             where id = auth.user_id()
             returning id`,
    },
    { text: "delete from auth_credentials where user_id = auth.user_id()" },
  ]);
  const removed = value(rows, 0, "removed");
  const headers = new Headers({
    ...cors,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "set-cookie": clearedCookie(),
  });
  return new Response(
    JSON.stringify({
      shelf_erased: true,
      removed,
      message: "Your account and your shelf are erased.",
    }),
    { status: 200, headers },
  );
}

/// The shelf of the caller: read, replace or erase.
async function shelf(
  request: Request,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response> {
  if (request.method === "GET") {
    const rows = await db.run(owner, [{ text: "select pagefold_shelf_document() as shelf" }]);
    return json(200, value(rows, 0, "shelf"), cors);
  }
  if (request.method === "DELETE") {
    const rows = await db.run(owner, [{ text: "select pagefold_shelf_erase() as removed" }]);
    return json(200, { removed: value(rows, 0, "removed") }, cors);
  }
  if (request.method !== "PUT") {
    return json(405, { error: "The shelf is read with GET, replaced with PUT and erased with DELETE." }, cors);
  }
  const document = await readJson(request);
  if (document && typeof document === "object" && !Array.isArray(document)) {
    const current = await db.run(owner, [
      { text: "select pagefold_shelf_document() -> 'settings' as settings" },
    ]);
    keepNewerTheme(document as Record<string, unknown>, value(current, 0, "settings"));
  }
  const rows = await db.run(owner, [
    {
      text: "select pagefold_shelf_replace($1::jsonb) as counts",
      values: [JSON.stringify(document)],
    },
  ]);
  return json(200, { saved: true, counts: value(rows, 0, "counts") }, cors);
}

/// The time a settings object says its theme was chosen, in seconds.
function themeStamp(settings: unknown): number {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return 0;
  }
  const extra = (settings as Record<string, unknown>).extra;
  if (!extra || typeof extra !== "object" || Array.isArray(extra)) {
    return 0;
  }
  const stamp = Number((extra as Record<string, unknown>).theme_updated_at ?? 0);
  return Number.isFinite(stamp) && stamp > 0 ? stamp : 0;
}

/// Newest theme wins: a save from another device with an older theme keeps
/// the account theme. The website, the desktop app and the terminal all write
/// `settings.extra.theme_updated_at` together with the chosen theme.
function keepNewerTheme(document: Record<string, unknown>, existing: unknown): void {
  if (themeStamp(existing) <= themeStamp(document.settings)) {
    return;
  }
  const incoming =
    document.settings && typeof document.settings === "object" && !Array.isArray(document.settings)
      ? (document.settings as Record<string, unknown>)
      : {};
  const old =
    existing && typeof existing === "object" && !Array.isArray(existing)
      ? (existing as Record<string, unknown>)
      : {};
  const oldExtra =
    old.extra && typeof old.extra === "object" && !Array.isArray(old.extra)
      ? (old.extra as Record<string, unknown>)
      : {};
  const extra =
    incoming.extra && typeof incoming.extra === "object" && !Array.isArray(incoming.extra)
      ? { ...(incoming.extra as Record<string, unknown>) }
      : {};
  if (typeof oldExtra.pagefold_web_theme === "string" && oldExtra.pagefold_web_theme.trim()) {
    extra.pagefold_web_theme = oldExtra.pagefold_web_theme;
  } else {
    delete extra.pagefold_web_theme;
  }
  extra.theme_updated_at = oldExtra.theme_updated_at;
  document.settings = {
    ...incoming,
    theme: typeof old.theme === "string" ? old.theme : incoming.theme ?? "paper",
    extra,
  };
}

/// One book of the caller, by its id.
async function bookById(
  request: Request,
  db: Db,
  owner: string,
  id: string,
  cors: Record<string, string>,
): Promise<Response> {
  if (!id.trim()) {
    return json(400, { error: "A book needs an id." }, cors);
  }
  if (request.method === "GET") {
    const rows = await db.run(owner, [
      {
        // The owner is named in the query itself, not left to the row policy
        // alone: the deployed connection can bypass row level security.
        text: `select pagefold_book_json(b) as book from pagefold_books b
               where b.id = $1 and b.user_id = auth.user_id()`,
        values: [id],
      },
    ]);
    const book = value(rows, 0, "book");
    if (book === null || book === undefined) {
      return json(404, { error: "That book is not on your shelf." }, cors);
    }
    return json(200, { book }, cors);
  }
  if (request.method === "DELETE") {
    const rows = await db.run(owner, [
      {
        text: "delete from pagefold_books where id = $1 and user_id = auth.user_id() returning id",
        values: [id],
      },
    ]);
    if (rows[0]?.length === 0) {
      return json(404, { error: "That book is not on your shelf." }, cors);
    }
    return json(200, { removed: id }, cors);
  }
  if (request.method !== "PUT") {
    return json(405, { error: "A book is read with GET, kept with PUT and removed with DELETE." }, cors);
  }
  const body = await readJson(request);
  const found = body as Record<string, unknown>;
  const title = typeof found.title === "string" ? found.title.trim() : "";
  if (!title) {
    return json(400, { error: "A book needs a title." }, cors);
  }
  const source = typeof found.source === "string" ? found.source : "local_file";
  if (!["local_file", "store", "saved_page"].includes(source)) {
    return json(400, { error: "A book source is local_file, store or saved_page." }, cors);
  }
  const collections = Array.isArray(found.collections)
    ? found.collections.filter((value) => typeof value === "string")
    : [];
  // The owner row comes first: a book needs an owner, always.
  const ensure: Query = {
    text: `insert into pagefold_users (id) values (auth.user_id())
           on conflict (id) do nothing`,
  };
  const query: Query = {
    text: `insert into pagefold_books as b (
             user_id, id, title, author, format, location, source, added_at,
             last_read, cover_path, collections, from_store, language, work_id
           ) values (
             auth.user_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9,
             array(select jsonb_array_elements_text($10::jsonb)), $11::jsonb, $12, $13
           )
           on conflict (user_id, id) do update set
             title = excluded.title, author = excluded.author, format = excluded.format,
             location = excluded.location, source = excluded.source,
             added_at = excluded.added_at, last_read = excluded.last_read,
             cover_path = excluded.cover_path, collections = excluded.collections,
             from_store = excluded.from_store, language = excluded.language,
             work_id = excluded.work_id, updated_at = now()
           returning pagefold_book_json(b) as book`,
    values: [
      id,
      title,
      text(found.author),
      text(found.format),
      text(found.location),
      source,
      whole(found.added_at),
      found.last_read === null || found.last_read === undefined ? null : whole(found.last_read),
      found.cover_path === null || found.cover_path === undefined ? null : text(found.cover_path),
      JSON.stringify(collections),
      JSON.stringify(found.from_store ?? null),
      found.language === null || found.language === undefined ? null : text(found.language),
      found.work_id === null || found.work_id === undefined ? null : text(found.work_id),
    ],
  };
  const rows = await db.run(owner, [ensure, query]);
  return json(200, { book: value(rows, 1, "book") }, cors);
}

/// The account behind the request, from its session cookie, or an AuthError.
async function signIn(request: Request, open: () => Promise<Db>): Promise<string> {
  const owner = await sessionOwner(request, open);
  if (!owner) {
    throw new AuthError("Sign in to use your shelf.", 401);
  }
  return owner;
}

/// Read a JSON object body, and refuse one that is too large.
async function readJson(request: Request): Promise<unknown> {
  const stated = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(stated) && stated > MAX_SHELF_BYTES) {
    throw new AuthError("That shelf is larger than 8 MB, so it was not saved.", 413);
  }
  const body = await request.text();
  if (body.length > MAX_SHELF_BYTES) {
    throw new AuthError("That shelf is larger than 8 MB, so it was not saved.", 413);
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new AuthError("That request is not JSON.", 400);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new AuthError("That request must be a JSON object.", 400);
  }
  return value;
}

/// One value of the first row, or null when there is no row.
function value(rows: Record<string, unknown>[][], index: number, name: string): unknown {
  const row = rows[index]?.[0];
  const held = row?.[name];
  if (typeof held === "string") {
    try {
      return JSON.parse(held);
    } catch {
      return held;
    }
  }
  return held ?? null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function whole(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
}

function json(
  status: number,
  body: unknown,
  cors: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

/// Turn a database refusal into a short sentence and the right status.
function databaseError(error: unknown, cors: Record<string, string>): Response {
  const failure = asDbError(error);
  const message = failure.message ?? "";
  if (failure.code === "42P01") {
    return json(
      503,
      { error: "The database has no Lumcroft tables yet. Run the migrations in db/migrations." },
      cors,
    );
  }
  if (failure.code === "28000") {
    return json(401, { error: "Sign in to use your shelf." }, cors);
  }
  if (failure.code === "42501") {
    return json(403, { error: "That row belongs to another account." }, cors);
  }
  if (failure.code === "23503") {
    return json(400, { error: "That book is not on the shelf." }, cors);
  }
  if (failure.code === "23505") {
    return json(409, { error: "That row already exists." }, cors);
  }
  if (failure.code.startsWith("22") || failure.code === "P0001") {
    return json(400, { error: "That request has a value the database cannot keep." }, cors);
  }
  console.error("lumcroft shelf database error", failure.code, message);
  return json(500, { error: "The shelf database answered with an error. Try again." }, cors);
}
