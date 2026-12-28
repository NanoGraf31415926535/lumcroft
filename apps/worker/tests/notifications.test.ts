// In-app notifications: private lists, unread counts, read state and the real
// events that create them. The database is PGlite with every migration the
// deployed Worker runs.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";
import { applyMigrations } from "./schema.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const appRole = "lumcroft_app";

let pg: PGlite;
let db: Db;
let ipCounter = 20;

function nextIp(): string {
  ipCounter += 1;
  return `198.51.100.${String(ipCounter)}`;
}

function pgliteDb(database: PGlite): Db {
  return {
    async run(owner, queries: Query[]) {
      await database.exec("begin");
      try {
        if (owner !== null) {
          await database.query("select set_config('request.jwt.claims', $1::text, true)", [
            JSON.stringify({ sub: owner }),
          ]);
        }
        await database.exec(`set local role ${appRole}`);
        const answers: Record<string, unknown>[][] = [];
        for (const query of queries) {
          const answer = await database.query(query.text, (query.values ?? []) as never[]);
          answers.push(answer.rows as Record<string, unknown>[]);
        }
        await database.exec("commit");
        return answers;
      } catch (error) {
        await database.exec("rollback").catch(() => {});
        throw error;
      }
    },
  };
}

before(async () => {
  pg = await PGlite.create();
  await applyMigrations(pg);
  await pg.exec(`
    create role ${appRole} nologin;
    grant usage on schema public to ${appRole};
    grant select, insert, update, delete on all tables in schema public to ${appRole};
  `);
  db = pgliteDb(pg);
});

after(async () => {
  await pg.close();
});

beforeEach(async () => {
  await pg.exec(
    "truncate table pagefold_users, ai_use, auth_tries, auth_codes, ai_cache, reader_talk cascade",
  );
});

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
  response: Response;
}

async function call(
  path: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    ip?: string;
    env?: ApiEnv;
    headers?: Record<string, string>;
    text?: string;
  } = {},
): Promise<Answer> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.cookie) headers.cookie = options.cookie;
  headers["cf-connecting-ip"] = options.ip ?? nextIp();
  if (options.body !== undefined || options.text !== undefined) {
    headers["content-type"] = "application/json";
  }
  const response = await handleApi(
    new Request(`https://notifications.test${path}`, {
      method: options.method ?? (options.body !== undefined || options.text !== undefined ? "POST" : "GET"),
      headers,
      body:
        options.text !== undefined
          ? options.text
          : options.body === undefined
            ? undefined
            : JSON.stringify(options.body),
    }),
    options.env ?? {},
    async () => db,
  );
  assert.ok(response, `the service should answer ${path}`);
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    response,
  };
}

async function accountFor(
  email: string,
  password: string,
  role?: "reader" | "publisher",
  admin = false,
): Promise<{ cookie: string; userId: string; user: Record<string, unknown> }> {
  const ip = nextIp();
  const made = await call("/v1/auth/register", {
    body: { age_13: true, email, password, ...(role ? { role } : {}) },
    ip,
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  if (admin) {
    await pg.query(
      "update pagefold_users set is_admin = true where id = (select user_id from auth_credentials where email = $1)",
      [email],
    );
  }
  const signed = await call("/v1/auth/login", { body: { age_13: true, email, password }, ip });
  assert.equal(signed.status, 200);
  const me = await call("/v1/auth/me", { cookie: cookieOf(signed.response), ip });
  assert.equal(me.status, 200);
  const user = me.body.user as Record<string, unknown>;
  return { cookie: cookieOf(signed.response), userId: String(user.id), user };
}

interface NotificationRow {
  id: string;
  kind: string;
  tone: string;
  title: string;
  body: string;
  link: string | null;
  read: boolean;
}

async function listFor(cookie: string): Promise<{ unread: number; notifications: NotificationRow[] }> {
  const answer = await call("/v1/notifications", { cookie });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return {
    unread: Number(answer.body.unread ?? 0),
    notifications: (answer.body.notifications as NotificationRow[]) ?? [],
  };
}

const PDF_BASE64 = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n").toString("base64");

function makeDocument(prefix: string) {
  const sentence = (n: number) => `${prefix} chapter sample sentence number ${String(n)} with plain words.`;
  return {
    schema_version: 2,
    metadata: { title: prefix, author: "Test Author", language: "en" },
    chapters: [1, 2].map((chapter) => ({
      title: `Chapter ${String(chapter)}`,
      blocks: [
        {
          type: "paragraph",
          content: {
            text: Array.from({ length: 10 }, (_, index) => sentence(chapter * 100 + index)).join(" "),
            spans: [],
          },
        },
      ],
    })),
  };
}

function bookBody(overrides: Record<string, unknown> = {}) {
  return {
    title: "The Notified Book",
    author: "A. Writer",
    description: "A short book for testing notifications.",
    language: "en",
    categories: ["Fiction"],
    tags: ["tests"],
    is_free: false,
    price_pence: 499,
    feedback_consent_reddit: false,
    file_name: "notified.pdf",
    file_base64: PDF_BASE64,
    document: makeDocument("notified"),
    ...overrides,
  };
}

function signWebhook(payload: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): string {
  const signature = createHmac("sha256", secret).update(`${String(timestamp)}.${payload}`).digest("hex");
  return `t=${String(timestamp)},v1=${signature}`;
}

async function sendWebhook(event: Record<string, unknown>, env: ApiEnv): Promise<Answer> {
  const payload = JSON.stringify(event);
  const secret = "webhook-test-secret-for-pglite";
  return await call("/v1/stripe/webhook", {
    text: payload,
    env,
    headers: { "stripe-signature": signWebhook(payload, secret) },
  });
}

test("welcome notification, unread count, read state and privacy between accounts", async () => {
  const alice = await accountFor("alice.notify@example.com", "alice long password 42");
  const bob = await accountFor("bob.notify@example.com", "bob long password 42");

  // A new account gets one positive welcome notification.
  const first = await listFor(alice.cookie);
  assert.equal(first.unread, 1);
  assert.equal(first.notifications.length, 1);
  const welcome = first.notifications[0]!;
  assert.equal(welcome.kind, "welcome");
  assert.equal(welcome.tone, "positive");
  assert.equal(welcome.read, false);
  const aliceId = String(welcome.id);

  // Bob sees only his own welcome, and cannot touch Alice's row.
  const bobList = await listFor(bob.cookie);
  assert.equal(bobList.unread, 1);
  assert.equal(bobList.notifications.length, 1);
  assert.notEqual(String(bobList.notifications[0]!.id), aliceId);
  const crossRead = await call(`/v1/notifications/${aliceId}/read`, {
    method: "POST",
    cookie: bob.cookie,
    body: {},
  });
  assert.equal(crossRead.status, 404);
  const aliceStill = await listFor(alice.cookie);
  assert.equal(aliceStill.unread, 1, "Bob cannot mark Alice's notification read");
  assert.equal(aliceStill.notifications[0]!.read, false);
  const bobAll = await call("/v1/notifications/read-all", { method: "POST", cookie: bob.cookie, body: {} });
  assert.equal(bobAll.status, 200);
  assert.equal(bobAll.body.unread, 0);
  assert.equal((await listFor(alice.cookie)).unread, 1, "Bob's read-all touches only Bob's rows");

  // Alice marks her notification read. The state survives a new request.
  const marked = await call(`/v1/notifications/${aliceId}/read`, {
    method: "POST",
    cookie: alice.cookie,
    body: {},
  });
  assert.equal(marked.status, 200);
  assert.equal(marked.body.unread, 0);
  const again = await listFor(alice.cookie);
  assert.equal(again.unread, 0);
  assert.equal(again.notifications[0]!.read, true);

  // Unknown and malformed ids answer 404.
  const missing = await call("/v1/notifications/999999/read", {
    method: "POST",
    cookie: alice.cookie,
    body: {},
  });
  assert.equal(missing.status, 404);
  const malformed = await call("/v1/notifications/not-a-number/read", {
    method: "POST",
    cookie: alice.cookie,
    body: {},
  });
  assert.equal(malformed.status, 404);

  // No session and wrong methods are refused.
  assert.equal((await call("/v1/notifications")).status, 401);
  assert.equal((await call("/v1/notifications", { method: "POST", cookie: alice.cookie, body: {} })).status, 405);
  assert.equal((await call(`/v1/notifications/${aliceId}/read`, { method: "GET", cookie: alice.cookie })).status, 405);

  // Deleting the account removes the notifications with it.
  await call("/v1/me", { method: "DELETE", cookie: alice.cookie });
  const rows = await pg.query<{ count: string }>(
    "select count(*)::text as count from pagefold_notifications where user_id = $1",
    [alice.userId],
  );
  assert.equal(rows.rows[0]?.count, "0");
});

test("real events create positive and negative notifications for the affected account", async () => {
  const publisherUser = await accountFor("notify.writer@example.com", "writer long password 42", "publisher");
  const readerOne = await accountFor("notify.reader.one@example.com", "reader long password 42", "reader");
  const readerTwo = await accountFor("notify.reader.two@example.com", "reader long password 43", "reader");
  const readerThree = await accountFor("notify.reader.three@example.com", "reader long password 44", "reader");
  const admin = await accountFor("site.admin@example.com", "admin long password 42", "reader", true);

  assert.equal(
    (await call("/v1/publisher/terms", {
      cookie: publisherUser.cookie,
      body: { version: "2026-12-16", display_name: "Notify Press" },
    })).status,
    200,
  );

  // One book is approved, one is rejected with a real reason.
  const approvedMade = await call("/v1/publisher/books", {
    cookie: publisherUser.cookie,
    body: bookBody({ title: "Approved Book" }),
  });
  assert.equal(approvedMade.status, 201, JSON.stringify(approvedMade.body));
  const bookId = String((approvedMade.body.book as Record<string, unknown>).id);
  await call(`/v1/publisher/books/${bookId}/submit`, { cookie: publisherUser.cookie, body: {} });
  const approved = await call(`/v1/admin/publisher/books/${bookId}/approve`, {
    cookie: admin.cookie,
    body: {},
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));

  const rejectedMade = await call("/v1/publisher/books", {
    cookie: publisherUser.cookie,
    body: bookBody({ title: "Rejected Book", file_name: "rejected.pdf" }),
  });
  const rejectedId = String((rejectedMade.body.book as Record<string, unknown>).id);
  await call(`/v1/publisher/books/${rejectedId}/submit`, { cookie: publisherUser.cookie, body: {} });
  const rejected = await call(`/v1/admin/publisher/books/${rejectedId}/reject`, {
    cookie: admin.cookie,
    body: { reason: "The cover is missing." },
  });
  assert.equal(rejected.status, 200, JSON.stringify(rejected.body));

  let list = await listFor(publisherUser.cookie);
  assert.equal(list.unread, 3);
  const [newest, next, oldest] = list.notifications;
  assert.equal(oldest?.kind, "welcome");
  assert.equal(next?.kind, "book_approved");
  assert.equal(next?.tone, "positive");
  assert.match(next?.body ?? "", /Approved Book/);
  assert.match(next?.link ?? "", /^\/b\/[A-HJ-KM-NP-Z2-9]{6}$/);
  assert.equal(newest?.kind, "book_rejected");
  assert.equal(newest?.tone, "negative");
  assert.match(newest?.body ?? "", /The cover is missing\./);

  // Paid sale through the signed Stripe webhook. A repeat makes no second notice.
  const hookEnv: ApiEnv = { STRIPE_WEBHOOK_SECRET: "webhook-test-secret-for-pglite" };
  const saleEvent = {
    id: "evt_notify_sale_one",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_notify_one",
        payment_status: "paid",
        currency: "gbp",
        amount_total: 499,
        payment_intent: "pi_notify_one",
        metadata: {
          bookId,
          buyerId: readerOne.userId,
          publisherId: publisherUser.userId,
          purchaseId: "pur_notify_one",
        },
      },
    },
  };
  assert.equal((await sendWebhook(saleEvent, hookEnv)).status, 200);
  assert.equal((await sendWebhook(saleEvent, hookEnv)).status, 200);
  list = await listFor(publisherUser.cookie);
  const sales = list.notifications.filter((item) => item.kind === "new_sale");
  assert.equal(sales.length, 1, "a repeated webhook makes one sale notification");
  assert.equal(sales[0]!.tone, "positive");
  assert.match(sales[0]!.body, /Approved Book/);

  // A refund from Stripe is negative for the publisher and for the buyer.
  const refundEvent = {
    id: "evt_notify_refund_one",
    type: "charge.refunded",
    data: {
      object: {
        id: "re_notify_one",
        payment_intent: "pi_notify_one",
        refunded: true,
        amount: 499,
        amount_refunded: 499,
      },
    },
  };
  assert.equal((await sendWebhook(refundEvent, hookEnv)).status, 200);
  assert.equal((await sendWebhook(refundEvent, hookEnv)).status, 200);
  list = await listFor(publisherUser.cookie);
  const saleRefunds = list.notifications.filter((item) => item.kind === "sale_refunded");
  assert.equal(saleRefunds.length, 1, "a repeated refund webhook makes one refund notice");
  assert.equal(saleRefunds[0]!.tone, "negative");
  const readerOneList = await listFor(readerOne.cookie);
  const buyerRefunds = readerOneList.notifications.filter((item) => item.kind === "purchase_refunded");
  assert.equal(buyerRefunds.length, 1);
  assert.equal(buyerRefunds[0]!.tone, "negative");

  // An admin refund is negative for the buyer and the publisher.
  const saleTwo = {
    id: "evt_notify_sale_two",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_notify_two",
        payment_status: "paid",
        currency: "gbp",
        amount_total: 499,
        payment_intent: "pi_notify_two",
        metadata: {
          bookId,
          buyerId: readerTwo.userId,
          publisherId: publisherUser.userId,
          purchaseId: "pur_notify_two",
        },
      },
    },
  };
  assert.equal((await sendWebhook(saleTwo, hookEnv)).status, 200);
  const purchases = await pg.query<{ id: string }>(
    "select id from pagefold_purchases where buyer_id = $1 and status = 'paid'",
    [readerTwo.userId],
  );
  assert.equal(purchases.rows.length, 1);
  const adminRefund = await call(`/v1/admin/purchases/${purchases.rows[0]!.id}/refund`, {
    cookie: admin.cookie,
    body: { note: "Refund approved." },
  });
  assert.equal(adminRefund.status, 200, JSON.stringify(adminRefund.body));
  list = await listFor(publisherUser.cookie);
  const adminSaleRefunds = list.notifications.filter((item) => item.kind === "sale_refunded");
  assert.equal(adminSaleRefunds.length, 2, "one Stripe refund and one admin refund");
  const readerTwoAfter = await listFor(readerTwo.cookie);
  assert.equal(readerTwoAfter.notifications.filter((item) => item.kind === "purchase_refunded").length, 1);

  // A dispute on a third sale is negative for the publisher only.
  const saleThree = {
    id: "evt_notify_sale_three",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_notify_three",
        payment_status: "paid",
        currency: "gbp",
        amount_total: 499,
        payment_intent: "pi_notify_three",
        metadata: {
          bookId,
          buyerId: readerThree.userId,
          publisherId: publisherUser.userId,
          purchaseId: "pur_notify_three",
        },
      },
    },
  };
  assert.equal((await sendWebhook(saleThree, hookEnv)).status, 200);
  const disputeEvent = {
    id: "evt_notify_dispute_one",
    type: "charge.dispute.created",
    data: { object: { id: "dp_notify_one", payment_intent: "pi_notify_three" } },
  };
  assert.equal((await sendWebhook(disputeEvent, hookEnv)).status, 200);
  list = await listFor(publisherUser.cookie);
  const disputes = list.notifications.filter((item) => item.kind === "sale_disputed");
  assert.equal(disputes.length, 1);
  assert.equal(disputes[0]!.tone, "negative");
  const readerThreeList = await listFor(readerThree.cookie);
  assert.equal(readerThreeList.notifications.filter((item) => item.kind === "sale_disputed").length, 0);
  assert.equal(readerThreeList.notifications.filter((item) => item.kind === "purchase_refunded").length, 0);

  // A recorded payout is positive for the publisher.
  const month = new Date().toISOString().slice(0, 7);
  const payout = await call("/v1/admin/payouts", {
    cookie: admin.cookie,
    body: { publisher_id: publisherUser.userId, month, reference: "NOTIFY-REF-1", paid_on: "2026-12-17" },
  });
  assert.equal(payout.status, 200, JSON.stringify(payout.body));
  // Marking the same payout again with the same values adds no second notice.
  await call("/v1/admin/payouts", {
    cookie: admin.cookie,
    body: { publisher_id: publisherUser.userId, month, reference: "NOTIFY-REF-1", paid_on: "2026-12-17" },
  });
  list = await listFor(publisherUser.cookie);
  const payouts = list.notifications.filter((item) => item.kind === "payout_recorded");
  assert.equal(payouts.length, 1);
  assert.equal(payouts[0]!.tone, "positive");
  assert.match(payouts[0]!.body, /NOTIFY-REF-1/);

  // Mark all read clears the publisher's unread count only.
  const beforeAll = await listFor(publisherUser.cookie);
  assert.ok(beforeAll.unread > 0);
  const all = await call("/v1/notifications/read-all", {
    method: "POST",
    cookie: publisherUser.cookie,
    body: {},
  });
  assert.equal(all.status, 200);
  assert.equal(all.body.unread, 0);
  const afterAll = await listFor(publisherUser.cookie);
  assert.equal(afterAll.unread, 0);
  assert.ok(afterAll.notifications.every((item) => item.read === true));
  assert.equal((await listFor(admin.cookie)).unread, 1, "the admin still has their own welcome");
});

test("a replayed checkout webhook cannot make a refunded purchase paid again", async () => {
  const publisherUser = await accountFor("replay.writer@example.com", "writer long password 42", "publisher");
  const reader = await accountFor("replay.reader@example.com", "reader long password 42", "reader");
  const admin = await accountFor("replay.admin@example.com", "admin long password 42", "reader", true);
  await call("/v1/publisher/terms", {
    cookie: publisherUser.cookie,
    body: { version: "2026-12-16", display_name: "Replay Press" },
  });
  const made = await call("/v1/publisher/books", {
    cookie: publisherUser.cookie,
    body: bookBody({ title: "Replay Book" }),
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const bookId = String((made.body.book as Record<string, unknown>).id);
  await call(`/v1/publisher/books/${bookId}/submit`, { cookie: publisherUser.cookie, body: {} });
  const approved = await call(`/v1/admin/publisher/books/${bookId}/approve`, {
    cookie: admin.cookie,
    body: {},
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));

  const hookEnv: ApiEnv = { STRIPE_WEBHOOK_SECRET: "webhook-test-secret-for-pglite" };
  const saleEvent = {
    id: "evt_replay_sale_one",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_replay_one",
        payment_status: "paid",
        currency: "gbp",
        amount_total: 499,
        payment_intent: "pi_replay_one",
        metadata: {
          bookId,
          buyerId: reader.userId,
          publisherId: publisherUser.userId,
          purchaseId: "pur_replay_one",
        },
      },
    },
  };
  assert.equal((await sendWebhook(saleEvent, hookEnv)).status, 200);
  const refundEvent = {
    id: "evt_replay_refund_one",
    type: "charge.refunded",
    data: {
      object: {
        id: "re_replay_one",
        payment_intent: "pi_replay_one",
        refunded: true,
        amount: 499,
        amount_refunded: 499,
      },
    },
  };
  assert.equal((await sendWebhook(refundEvent, hookEnv)).status, 200);

  // The late or retried checkout webhook arrives after the refund.
  assert.equal((await sendWebhook(saleEvent, hookEnv)).status, 200);

  const purchase = await pg.query<{ status: string; refunded_at: string | null }>(
    "select status, refunded_at from pagefold_purchases where id = 'pur_replay_one'",
  );
  assert.equal(purchase.rows[0]?.status, "refunded");
  assert.ok(purchase.rows[0]?.refunded_at, "the refund time is kept");
  const access = await pg.query<{ access: string }>(
    "select pagefold_publisher_access($1) as access",
    [bookId],
  );
  assert.notEqual(access.rows[0]?.access, "full");
  const list = await listFor(publisherUser.cookie);
  const sales = list.notifications.filter((item) => item.kind === "new_sale");
  assert.equal(sales.length, 1, "the replay adds no second sale notice");
});
