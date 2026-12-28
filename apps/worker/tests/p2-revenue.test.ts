// P2 revenue and immutable ledger: split maths and rounding, idempotent sales
// from signed webhooks, full and partial refunds, disputes, the simulated
// environment, earnings totals, closed statements and capped manual payouts.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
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
let ipCounter = 10;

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
    `truncate table pagefold_users, ai_use, auth_tries, auth_codes, ai_cache, reader_talk,
       pagefold_ledger_txs, pagefold_ledger_entries, pagefold_statements cascade`,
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
    new Request(`https://publisher.test${path}`, {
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
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return { status: response.status, body: (await response.json()) as Record<string, unknown>, response };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    body: { bytes: String(bytes.byteLength), first: Array.from(bytes.slice(0, 5)).join(",") },
    response,
  };
}

async function accountFor(
  email: string,
  password: string,
  role?: "reader" | "publisher",
  admin = false,
): Promise<{ cookie: string; userId: string }> {
  const ip = nextIp();
  const made = await call("/v1/auth/register", {
    body: { age_13: true, email, password, ...(role ? { role } : {}) },
    ip,
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  if (admin) {
    await pg.query(
      "update pagefold_users set is_admin = true, role = 'admin' where id = (select user_id from auth_credentials where email = $1)",
      [email],
    );
  }
  const signed = await call("/v1/auth/login", { body: { age_13: true, email, password }, ip });
  assert.equal(signed.status, 200);
  const me = await call("/v1/auth/me", { cookie: cookieOf(signed.response), ip });
  assert.equal(me.status, 200);
  const user = me.body.user as Record<string, unknown>;
  return { cookie: cookieOf(signed.response), userId: String(user.id) };
}

async function insertBook(id: string, publisherId: string, price: number, title = "Ledger Book"): Promise<void> {
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, format, file_name, file_data, price_pence, status)
     values ($1, $2, $3, 'P2 Writer', 'epub', 'book.epub', 'UEsDBA==', $4, 'approved')`,
    [id, publisherId, title, price],
  );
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

function saleEvent(id: string, session: string, intent: string, bookId: string, buyerId: string, purchaseId: string, amount: number): Record<string, unknown> {
  return {
    id,
    type: "checkout.session.completed",
    data: {
      object: {
        id: session,
        payment_status: "paid",
        currency: "gbp",
        amount_total: amount,
        payment_intent: intent,
        metadata: { bookId, buyerId, purchaseId },
      },
    },
  };
}

test("P2 split maths: sale-time rounding, odd penny, status and provider reference", async () => {
  const first = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_sale('live', 'pi_split_1', 'pur_split_1', 'pb_split', 'u_split_author', 'gbp', 1000, 40, 'worked example') as r",
  );
  assert.equal(first.rows[0]?.r?.net_pence, 960);
  assert.equal(first.rows[0]?.r?.author_share_pence, 480);
  assert.equal(first.rows[0]?.r?.platform_share_pence, 480);

  const odd = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_sale('live', 'pi_split_2', 'pur_split_2', 'pb_split', 'u_split_author', 'gbp', 1001, 40, 'odd penny') as r",
  );
  // Net 961: author gets floor(961 / 2) = 480, platform gets the remaining 481.
  assert.equal(odd.rows[0]?.r?.net_pence, 961);
  assert.equal(odd.rows[0]?.r?.author_share_pence, 480);
  assert.equal(odd.rows[0]?.r?.platform_share_pence, 481);

  const row = await pg.query<Record<string, unknown>>(
    "select environment, kind, status, external_id, purchase_id, currency, gross_pence, processing_pence, net_pence, author_share_pence, platform_share_pence, created_at from pagefold_ledger_txs where external_id = 'pi_split_1'",
  );
  assert.equal(row.rows.length, 1);
  assert.equal(row.rows[0]?.environment, "live");
  assert.equal(row.rows[0]?.kind, "sale");
  assert.equal(row.rows[0]?.status, "posted");
  assert.equal(row.rows[0]?.currency, "gbp");
  assert.equal(Number(row.rows[0]?.gross_pence), 1000);
  assert.equal(Number(row.rows[0]?.processing_pence), 40);
  assert.ok(row.rows[0]?.created_at);

  // Repeating the same provider reference writes nothing.
  const again = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_sale('live', 'pi_split_1', 'pur_split_1', 'pb_split', 'u_split_author', 'gbp', 1000, 40, 'repeat') as r",
  );
  assert.equal(again.rows[0]?.r?.posted, false);
  assert.equal(
    (await pg.query<{ n: number }>("select count(*)::int as n from pagefold_ledger_txs where external_id = 'pi_split_1'")).rows[0]?.n,
    1,
  );
});

test("P2 refunds: full and partial reversals follow the booked sale, round down, and never edit history", async () => {
  await pg.query(
    "select pagefold_ledger_post_sale('live', 'pi_ref_1', 'pur_ref_1', 'pb_ref', 'u_ref_author', 'gbp', 1000, 40, 'sale to refund')",
  );
  const saleBefore = await pg.query<Record<string, unknown>>(
    "select * from pagefold_ledger_txs where external_id = 'pi_ref_1'",
  );

  const first = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_refund('live', 'refund', 're_part_1', 'pur_ref_1', 'gbp', 400, 'partial one') as r",
  );
  // floor(480 * 400 / 1000) = 192 author, 208 platform.
  assert.equal(first.rows[0]?.r?.posted, true);
  assert.equal(first.rows[0]?.r?.author_reversed_pence, 192);
  assert.equal(first.rows[0]?.r?.platform_share_pence, -208);
  assert.equal(first.rows[0]?.r?.status, "partly_refunded");
  const entries = await pg.query<{ account: string; total: number }>(
    "select account, sum(amount_pence)::int as total from pagefold_ledger_entries where tx_id = $1 group by account order by account",
    [String(first.rows[0]?.r?.tx_id)],
  );
  assert.deepEqual(
    Object.fromEntries(entries.rows.map((row) => [row.account, row.total])),
    { author: -192, buyer_refund: 400, platform: -208 },
  );
  assert.equal(
    entries.rows.reduce((sum, row) => sum + row.total, 0),
    0,
    "every ledger transaction balances to zero",
  );

  const second = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_refund('live', 'refund', 're_part_2', 'pur_ref_1', 'gbp', 400) as r",
  );
  assert.equal(second.rows[0]?.r?.author_reversed_pence, 192);
  const third = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_refund('live', 'refund', 're_part_3', 'pur_ref_1', 'gbp', 200) as r",
  );
  // Cumulative floor: floor(480 * 1000 / 1000) = 480, minus 384 already reversed = 96.
  assert.equal(third.rows[0]?.r?.author_reversed_pence, 96);
  assert.equal(third.rows[0]?.r?.status, "refunded");

  const total = await pg.query<{ author_share: number; net: number; refunds: number }>(
    "select coalesce(sum(author_share_pence), 0)::int as author_share, coalesce(sum(net_pence), 0)::int as net, coalesce(sum(refund_pence), 0)::int as refunds from pagefold_ledger_txs where purchase_id = 'pur_ref_1'",
  );
  assert.equal(total.rows[0]?.author_share, 0, "full refund reverses the exact author share");
  assert.equal(total.rows[0]?.net, -40, "Lumcroft keeps the processing fee loss on a full refund");
  assert.equal(total.rows[0]?.refunds, 1000);

  // A repeated webhook (same refund id) writes nothing.
  const repeat = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_refund('live', 'refund', 're_part_1', 'pur_ref_1', 'gbp', 400) as r",
  );
  assert.equal(repeat.rows[0]?.r?.posted, false);
  assert.equal(
    (await pg.query<{ n: number }>("select count(*)::int as n from pagefold_ledger_txs where purchase_id = 'pur_ref_1' and kind = 'refund'")).rows[0]?.n,
    3,
  );
  await assert.rejects(
    pg.query("select pagefold_ledger_post_refund('live', 'refund', 're_over', 'pur_ref_1', 'gbp', 1)"),
    /larger than the sale/,
  );
  const saleAfter = await pg.query<Record<string, unknown>>(
    "select * from pagefold_ledger_txs where external_id = 'pi_ref_1'",
  );
  assert.deepEqual(saleAfter.rows[0], saleBefore.rows[0], "the sale row never changes");
  await assert.rejects(
    pg.query("update pagefold_ledger_txs set status = 'edited' where external_id = 'pi_ref_1'"),
    /append-only/,
  );
});

test("P2 disputes: hold reverses the shares; a won dispute releases them; a lost dispute keeps the hold", async () => {
  await pg.query(
    "select pagefold_ledger_post_sale('live', 'pi_dp_1', 'pur_dp_1', 'pb_dp', 'u_dp_author', 'gbp', 1000, 40)",
  );
  const held = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_refund('live', 'dispute_open', 'dp_open_1', 'pur_dp_1', 'gbp', 1000, 'dispute') as r",
  );
  assert.equal(held.rows[0]?.r?.author_share_pence, -480);
  assert.equal(held.rows[0]?.r?.status, "held");
  const balance = async () =>
    (await pg.query<{ author: number }>(
      "select coalesce(sum(author_share_pence), 0)::int as author from pagefold_ledger_txs where purchase_id = 'pur_dp_1'",
    )).rows[0]?.author;
  assert.equal(await balance(), 0, "the author share is held during the dispute");

  const lost = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_dispute_close('live', 'dp_close_lost', 'pur_dp_1', 'lost') as r",
  );
  assert.equal(lost.rows[0]?.r?.posted, false);
  assert.equal(await balance(), 0, "a lost dispute keeps the hold");

  await pg.query(
    "select pagefold_ledger_post_sale('live', 'pi_dp_2', 'pur_dp_2', 'pb_dp', 'u_dp_author', 'gbp', 1000, 40)",
  );
  await pg.query("select pagefold_ledger_post_refund('live', 'dispute_open', 'dp_open_2', 'pur_dp_2', 'gbp', 1000)");
  const won = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_dispute_close('live', 'dp_win_2:close', 'pur_dp_2', 'won') as r",
  );
  assert.equal(won.rows[0]?.r?.posted, true);
  assert.equal(won.rows[0]?.r?.author_share_pence, 480);
  const wonBalance = await pg.query<{ author: number }>(
    "select coalesce(sum(author_share_pence), 0)::int as author from pagefold_ledger_txs where purchase_id = 'pur_dp_2'",
  );
  assert.equal(wonBalance.rows[0]?.author, 480, "a won dispute restores the exact author share");
  const repeat = await pg.query<{ r: Record<string, unknown> }>(
    "select pagefold_ledger_post_dispute_close('live', 'dp_win_2:close', 'pur_dp_2', 'won') as r",
  );
  assert.equal(repeat.rows[0]?.r?.posted, false);
});

test("P2 webhook: one locked sale per purchase, early fee, partial and full refunds, Stripe-backed admin refund, disputes", async () => {
  const publisher = await accountFor("p2.writer@example.com", "writer long password 42", "publisher");
  const buyer = await accountFor("p2.buyer@example.com", "reader long password 42", "reader");
  const buyer2 = await accountFor("p2.buyer2@example.com", "reader long password 42", "reader");
  const admin = await accountFor("p2.admin@example.com", "admin long password 42", "reader", true);
  await insertBook("pb_p2_1", publisher.userId, 1000, "Webhook Book");

  const webhookEnv: ApiEnv = {
    STRIPE_SECRET_KEY: "test-dummy-stripe-secret-not-a-real-key",
    STRIPE_WEBHOOK_SECRET: "webhook-test-secret-for-pglite",
  };
  const originalFetch = globalThis.fetch;
  let refundCalls: string[] = [];
  let refundFails = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== "api.stripe.com") throw new Error(`unexpected fetch to ${url.hostname}`);
    const answer = (status: number, payload: unknown) =>
      new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
    if ((init?.method ?? "GET") === "GET" && url.pathname.startsWith("/v1/payment_intents/")) {
      const fee = url.pathname.endsWith("/pi_p2_1") ? 40 : 0;
      return answer(200, { latest_charge: { balance_transaction: { fee } } });
    }
    if ((init?.method ?? "GET") === "POST" && url.pathname === "/v1/refunds") {
      refundCalls.push(typeof init?.body === "string" ? init.body : "");
      if (refundFails) return answer(402, { error: { message: "card cannot be refunded" } });
      return answer(200, { id: "re_stripe_admin_1" });
    }
    return answer(404, { error: { message: `unexpected Stripe call ${url.pathname}` } });
  }) as typeof fetch;

  try {
    const first = await sendWebhook(
      saleEvent("evt_p2_sale_1", "cs_p2_1", "pi_p2_1", "pb_p2_1", buyer.userId, "pur_p2_1", 1000),
      webhookEnv,
    );
    assert.equal(first.status, 200, JSON.stringify(first.body));
    // Same event again, and a second event for the same session.
    await sendWebhook(saleEvent("evt_p2_sale_1", "cs_p2_1", "pi_p2_1", "pb_p2_1", buyer.userId, "pur_p2_1", 1000), webhookEnv);
    await sendWebhook(saleEvent("evt_p2_sale_1b", "cs_p2_1", "pi_p2_1", "pb_p2_1", buyer.userId, "pur_p2_1", 1000), webhookEnv);

    const sales = await pg.query<Record<string, unknown>>(
      "select * from pagefold_ledger_txs where purchase_id = 'pur_p2_1' and kind = 'sale'",
    );
    assert.equal(sales.rows.length, 1, "repeated webhooks never write a second sale");
    assert.equal(sales.rows[0]?.environment, "live");
    assert.equal(sales.rows[0]?.external_id, "pi:pi_p2_1");
    assert.equal(Number(sales.rows[0]?.gross_pence), 1000);
    assert.equal(Number(sales.rows[0]?.processing_pence), 40);
    assert.equal(Number(sales.rows[0]?.net_pence), 960);
    assert.equal(Number(sales.rows[0]?.author_share_pence), 480);
    assert.equal(Number(sales.rows[0]?.platform_share_pence), 480);
    const purchaseRow = await pg.query<{ status: string; stripe_fee_pence: number }>(
      "select status, stripe_fee_pence from pagefold_purchases where id = 'pur_p2_1'",
    );
    assert.equal(purchaseRow.rows[0]?.status, "paid");
    assert.equal(Number(purchaseRow.rows[0]?.stripe_fee_pence), 40);

    // Partial Stripe refund of 400: still paid, refunded_pence 400, author -192.
    const partial = await sendWebhook(
      {
        id: "evt_p2_refund_1",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_p2_1",
            payment_intent: "pi_p2_1",
            amount: 1000,
            amount_refunded: 400,
            refunded: false,
            refunds: { data: [{ id: "re_p2_1" }] },
          },
        },
      },
      webhookEnv,
    );
    assert.equal(partial.status, 200, JSON.stringify(partial.body));
    await sendWebhook(
      {
        id: "evt_p2_refund_1",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_p2_1",
            payment_intent: "pi_p2_1",
            amount: 1000,
            amount_refunded: 400,
            refunded: false,
            refunds: { data: [{ id: "re_p2_1" }] },
          },
        },
      },
      webhookEnv,
    );
    let purchase = (await pg.query<Record<string, unknown>>("select * from pagefold_purchases where id = 'pur_p2_1'")).rows[0];
    assert.equal(purchase?.status, "paid");
    assert.equal(Number(purchase?.refunded_pence), 400);
    let refunds = await pg.query<Record<string, unknown>>(
      "select * from pagefold_ledger_txs where purchase_id = 'pur_p2_1' and kind = 'refund' order by created_at",
    );
    assert.equal(refunds.rows.length, 1, "the same Stripe refund event is a no-op");
    assert.equal(refunds.rows[0]?.external_id, "re_p2_1");
    assert.equal(Number(refunds.rows[0]?.author_share_pence), -192);
    assert.equal(refunds.rows[0]?.status, "partly_refunded");

    // Full refund: the rest arrives as a second Stripe refund.
    await sendWebhook(
      {
        id: "evt_p2_refund_2",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_p2_1",
            payment_intent: "pi_p2_1",
            amount: 1000,
            amount_refunded: 1000,
            refunded: true,
            refunds: { data: [{ id: "re_p2_1" }, { id: "re_p2_2" }] },
          },
        },
      },
      webhookEnv,
    );
    purchase = (await pg.query<Record<string, unknown>>("select * from pagefold_purchases where id = 'pur_p2_1'")).rows[0];
    assert.equal(purchase?.status, "refunded");
    assert.equal(Number(purchase?.refunded_pence), 1000);
    refunds = await pg.query<Record<string, unknown>>(
      "select * from pagefold_ledger_txs where purchase_id = 'pur_p2_1' and kind = 'refund' order by created_at",
    );
    assert.equal(refunds.rows.length, 2);
    const authorAfter = await pg.query<{ author: number }>(
      "select coalesce(sum(author_share_pence), 0)::int as author from pagefold_ledger_txs where purchase_id = 'pur_p2_1'",
    );
    assert.equal(authorAfter.rows[0]?.author, 0, "the full refund leaves no author share");

    // Admin refund with Stripe configured: Stripe is called first; a refusal
    // leaves the database untouched; a success posts a live ledger line.
    await insertBook("pb_p2_2", publisher.userId, 500, "Second Webhook Book");
    await sendWebhook(
      saleEvent("evt_p2_sale_2", "cs_p2_2", "pi_p2_2", "pb_p2_2", buyer2.userId, "pur_p2_2", 500),
      webhookEnv,
    );
    refundFails = true;
    const refused = await call("/v1/admin/purchases/pur_p2_2/refund", {
      cookie: admin.cookie,
      body: { note: "Buyer asked", amount_pence: 0 },
      env: webhookEnv,
    });
    // No amount means the full remaining amount; Stripe refuses, nothing changes.
    assert.ok([402, 502, 503].includes(refused.status), JSON.stringify(refused.body));
    purchase = (await pg.query<Record<string, unknown>>("select * from pagefold_purchases where id = 'pur_p2_2'")).rows[0];
    assert.equal(purchase?.status, "paid");
    assert.equal(Number(purchase?.refunded_pence), 0);
    assert.equal(
      (await pg.query<{ n: number }>("select count(*)::int as n from pagefold_ledger_txs where purchase_id = 'pur_p2_2' and kind = 'refund'")).rows[0]?.n,
      0,
      "a refused Stripe refund writes no ledger line",
    );

    refundFails = false;
    refundCalls = [];
    const refunded = await call("/v1/admin/purchases/pur_p2_2/refund", {
      cookie: admin.cookie,
      body: { note: "Half refund", amount_pence: 200 },
      env: webhookEnv,
    });
    assert.equal(refunded.status, 200, JSON.stringify(refunded.body));
    assert.equal(refunded.body.simulated, false);
    assert.equal(refunded.body.stripe_refund_id, "re_stripe_admin_1");
    assert.equal(refundCalls.length, 1);
    assert.match(refundCalls[0] ?? "", /payment_intent=pi_p2_2/);
    assert.match(refundCalls[0] ?? "", /amount=200/);
    purchase = (await pg.query<Record<string, unknown>>("select * from pagefold_purchases where id = 'pur_p2_2'")).rows[0];
    assert.equal(purchase?.status, "paid");
    assert.equal(Number(purchase?.refunded_pence), 200);
    const adminRefund = await pg.query<Record<string, unknown>>(
      "select * from pagefold_ledger_txs where purchase_id = 'pur_p2_2' and kind = 'refund'",
    );
    assert.equal(adminRefund.rows.length, 1);
    assert.equal(adminRefund.rows[0]?.environment, "live");
    assert.equal(adminRefund.rows[0]?.external_id, "re_stripe_admin_1");
    // Sale author share 250; floor(250 * 200 / 500) = 100 reversed.
    assert.equal(Number(adminRefund.rows[0]?.author_share_pence), -100);

    // Dispute created and closed through the signed webhook.
    await insertBook("pb_p2_3", publisher.userId, 600, "Dispute Book");
    await sendWebhook(
      saleEvent("evt_p2_sale_3", "cs_p2_3", "pi_p2_3", "pb_p2_3", buyer.userId, "pur_p2_3", 600),
      webhookEnv,
    );
    const disputeOpen = await sendWebhook(
      {
        id: "evt_p2_dp_open",
        type: "charge.dispute.created",
        data: { object: { id: "dp_p2_1", payment_intent: "pi_p2_3", amount: 600 } },
      },
      webhookEnv,
    );
    assert.equal(disputeOpen.status, 200, JSON.stringify(disputeOpen.body));
    let heldBalance = await pg.query<{ author: number }>(
      "select coalesce(sum(author_share_pence), 0)::int as author from pagefold_ledger_txs where purchase_id = 'pur_p2_3' and kind in ('sale', 'dispute_open', 'dispute_close')",
    );
    assert.equal(heldBalance.rows[0]?.author, 0);
    assert.equal(
      (await pg.query<{ status: string }>("select status from pagefold_purchases where id = 'pur_p2_3'")).rows[0]?.status,
      "disputed",
    );
    const disputeWon = await sendWebhook(
      {
        id: "evt_p2_dp_close",
        type: "charge.dispute.closed",
        data: { object: { id: "dp_p2_1", payment_intent: "pi_p2_3", status: "won" } },
      },
      webhookEnv,
    );
    assert.equal(disputeWon.status, 200, JSON.stringify(disputeWon.body));
    heldBalance = await pg.query<{ author: number }>(
      "select coalesce(sum(author_share_pence), 0)::int as author from pagefold_ledger_txs where purchase_id = 'pur_p2_3' and kind in ('sale', 'dispute_open', 'dispute_close')",
    );
    assert.equal(heldBalance.rows[0]?.author, 300);
    assert.equal(
      (await pg.query<{ status: string }>("select status from pagefold_purchases where id = 'pur_p2_3'")).rows[0]?.status,
      "paid",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P2 simulated environment: off by default, labelled, separated from live, and never calls Stripe", async () => {
  const publisher = await accountFor("p2.sim.writer@example.com", "writer long password 42", "publisher");
  const other = await accountFor("p2.sim.other@example.com", "writer long password 42", "publisher");
  const reader = await accountFor("p2.sim.reader@example.com", "reader long password 42", "reader");
  const admin = await accountFor("p2.sim.admin@example.com", "admin long password 42", "reader", true);
  await insertBook("pb_sim_1", publisher.userId, 499, "Simulated Book");
  await insertBook("pb_sim_2", publisher.userId, 1000, "Live Book For Sim Refund");

  const simEnv: ApiEnv = { PAYMENTS_MODE: "simulated" };

  // Off by default: the routes do not exist.
  const offCheckout = await call("/v1/sim/checkout", { cookie: reader.cookie, body: { book_id: "pb_sim_1" } });
  assert.equal(offCheckout.status, 404);
  const offSummary = await call("/v1/sim/summary", { cookie: publisher.cookie });
  assert.equal(offSummary.status, 404);
  const offPayout = await call("/v1/admin/payouts", {
    cookie: admin.cookie,
    body: { publisher_id: publisher.userId, month: new Date().toISOString().slice(0, 7), reference: "SIM-NO" },
    env: { PAYMENTS_MODE: "live" },
  });
  assert.equal(offPayout.status, 400, "a payout with no live earnings is refused");

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("simulation must never call Stripe");
  }) as typeof fetch;
  try {
    const started = await call("/v1/sim/checkout", { cookie: reader.cookie, body: { book_id: "pb_sim_1" }, env: simEnv });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal(started.body.simulated, true);
    assert.equal(started.body.label, "Simulated — no real money");
    const checkout = started.body.purchase as Record<string, unknown>;
    const purchaseId = String(checkout.id);
    assert.equal(checkout.environment, "simulated");
    assert.equal(checkout.status, "pending");
    assert.equal(Number(checkout.amount_pence), 499);

    const completed = await call(`/v1/sim/checkout/${purchaseId}/complete`, { cookie: reader.cookie, body: {}, env: simEnv });
    assert.equal(completed.status, 200, JSON.stringify(completed.body));
    assert.equal(completed.body.simulated, true);
    assert.equal(completed.body.label, "Simulated — no real money");
    assert.equal((completed.body.purchase as Record<string, unknown>).status, "paid");

    // Ledger row is simulated only.
    const simSale = await pg.query<Record<string, unknown>>(
      "select * from pagefold_ledger_txs where purchase_id = $1 and kind = 'sale'",
      [purchaseId],
    );
    assert.equal(simSale.rows.length, 1);
    assert.equal(simSale.rows[0]?.environment, "simulated");
    assert.equal(Number(simSale.rows[0]?.author_share_pence), 249);
    assert.equal(Number(simSale.rows[0]?.platform_share_pence), 250);
    assert.equal(
      (await pg.query<{ n: number }>("select count(*)::int as n from pagefold_ledger_txs where environment = 'live'")).rows[0]?.n,
      0,
    );
    const entitlement = await pg.query<Record<string, unknown>>(
      "select * from pagefold_entitlements where purchase_id = $1",
      [purchaseId],
    );
    assert.equal(entitlement.rows.length, 1);
    assert.equal(entitlement.rows[0]?.environment, "simulated");
    assert.equal(entitlement.rows[0]?.source, "simulated");

    // A simulated purchase gives no live access and does not show as owned.
    const detail = await call("/v1/store/books/pb_sim_1", { cookie: reader.cookie });
    assert.equal(detail.status, 200);
    assert.equal((detail.body.book as Record<string, unknown>).owned, false);
    const file = await call("/v1/store/books/pb_sim_1/file", { cookie: reader.cookie });
    assert.equal(file.status, 403);

    // Live earnings stay empty; the simulated summary carries the label.
    const liveEarnings = await call("/v1/publisher/earnings", { cookie: publisher.cookie });
    assert.equal(liveEarnings.status, 200, JSON.stringify(liveEarnings.body));
    assert.equal((liveEarnings.body.totals as Record<string, unknown>).sales_count, 0);
    assert.equal((liveEarnings.body.totals as Record<string, unknown>).author_share_pence, 0);
    assert.equal((liveEarnings.body.books as unknown[]).length, 0);
    const summary = await call("/v1/sim/summary", { cookie: publisher.cookie, env: simEnv });
    assert.equal(summary.status, 200, JSON.stringify(summary.body));
    assert.equal(summary.body.simulated, true);
    assert.equal(summary.body.label, "Simulated — no real money");
    assert.equal((summary.body.totals as Record<string, unknown>).sales_count, 1);
    assert.equal((summary.body.totals as Record<string, unknown>).gross_pence, 499);
    assert.equal((summary.body.totals as Record<string, unknown>).author_share_pence, 249);
    assert.equal((summary.body.totals as Record<string, unknown>).pending_pence, 249);
    const otherSummary = await call(`/v1/sim/summary?publisher_id=${publisher.userId}`, { cookie: other.cookie, env: simEnv });
    assert.equal(otherSummary.status, 403);
    const readerSummary = await call("/v1/sim/summary", { cookie: reader.cookie, env: simEnv });
    assert.equal(readerSummary.status, 403);

    // Simulated refund: own ledger reversal, idempotent, live stays empty.
    const refunded = await call(`/v1/sim/checkout/${purchaseId}/refund`, { cookie: reader.cookie, body: {}, env: simEnv });
    assert.equal(refunded.status, 200, JSON.stringify(refunded.body));
    assert.equal(refunded.body.simulated, true);
    assert.equal((refunded.body.purchase as Record<string, unknown>).status, "refunded");
    const again = await call(`/v1/sim/checkout/${purchaseId}/refund`, { cookie: reader.cookie, body: {}, env: simEnv });
    assert.equal(again.status, 200);
    assert.equal(again.body.already, true);
    assert.equal(
      (await pg.query<{ n: number }>("select count(*)::int as n from pagefold_ledger_txs where purchase_id = $1 and environment = 'simulated' and kind = 'refund'", [purchaseId])).rows[0]?.n,
      1,
    );
    const afterRefund = await call("/v1/sim/summary", { cookie: publisher.cookie, env: simEnv });
    const simTotals = afterRefund.body.totals as Record<string, unknown>;
    assert.equal(simTotals.refunds_pence, 499);
    assert.equal(simTotals.author_share_pence, 0);
    assert.equal(simTotals.pending_pence, 0);
    const liveAfter = await call("/v1/publisher/earnings", { cookie: publisher.cookie });
    assert.equal((liveAfter.body.totals as Record<string, unknown>).author_share_pence, 0);

    // Admin refund of a real sale while Stripe is not configured: clearly a
    // simulation, ledger in the simulated environment, live sums untouched.
    const webhookEnv: ApiEnv = { STRIPE_WEBHOOK_SECRET: "webhook-test-secret-for-pglite" };
    const paid = await sendWebhook(
      saleEvent("evt_sim_live_sale", "cs_sim_live", "pi_sim_live", "pb_sim_2", reader.userId, "pur_sim_live", 1000),
      webhookEnv,
    );
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    const simulatedRefund = await call("/v1/admin/purchases/pur_sim_live/refund", {
      cookie: admin.cookie,
      body: { note: "No Stripe key in this test" },
    });
    assert.equal(simulatedRefund.status, 200, JSON.stringify(simulatedRefund.body));
    assert.equal(simulatedRefund.body.simulated, true);
    assert.equal(simulatedRefund.body.environment, "simulated");
    assert.match(String(simulatedRefund.body.warning), /simulation/i);
    const livePurchase = (await pg.query<Record<string, unknown>>("select * from pagefold_purchases where id = 'pur_sim_live'")).rows[0];
    assert.equal(livePurchase?.status, "refunded");
    assert.equal(livePurchase?.refund_simulated, true);
    assert.equal(
      (await pg.query<{ n: number }>("select count(*)::int as n from pagefold_ledger_txs where purchase_id = 'pur_sim_live' and kind = 'refund' and environment = 'live'")).rows[0]?.n,
      0,
      "no live refund line is written for a simulated refund",
    );
    const simRefundRow = await pg.query<Record<string, unknown>>(
      "select * from pagefold_ledger_txs where purchase_id = 'pur_sim_live' and kind = 'refund'",
    );
    assert.equal(simRefundRow.rows.length, 1);
    assert.equal(simRefundRow.rows[0]?.environment, "simulated");
    assert.match(String(simRefundRow.rows[0]?.memo), /[Ss]imulated/);
    const liveStill = await call("/v1/publisher/earnings", { cookie: publisher.cookie });
    assert.equal((liveStill.body.totals as Record<string, unknown>).author_share_pence, 500);
    assert.equal((liveStill.body.totals as Record<string, unknown>).refunds_pence, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P2 earnings, statements, payout cap and admin ledger against seeded rows", async () => {
  const publisher = await accountFor("p2.dash.writer@example.com", "writer long password 42", "publisher");
  const other = await accountFor("p2.dash.other@example.com", "writer long password 42", "publisher");
  const buyer = await accountFor("p2.dash.buyer@example.com", "reader long password 42", "reader");
  const buyer2 = await accountFor("p2.dash.buyer2@example.com", "reader long password 42", "reader");
  const admin = await accountFor("p2.dash.admin@example.com", "admin long password 42", "reader", true);
  await insertBook("pb_dash_1", publisher.userId, 1000, "Dash Book One");
  await insertBook("pb_dash_2", publisher.userId, 500, "Dash Book Two");

  // Three paid sales, one fully refunded, plus a simulated sale that must not appear.
  await pg.query("select pagefold_purchase_paid('pur_d1', 'cs_d1', 'pi_d1', 1000, 'gbp', 40, 'evt_d1', 'pb_dash_1', $1)", [buyer.userId]);
  await pg.query("select pagefold_purchase_paid('pur_d2', 'cs_d2', 'pi_d2', 999, 'gbp', 30, 'evt_d2', 'pb_dash_1', $1)", [buyer2.userId]);
  await pg.query("select pagefold_purchase_paid('pur_d3', 'cs_d3', 'pi_d3', 500, 'gbp', 0, 'evt_d3', 'pb_dash_2', $1)", [buyer.userId]);
  await pg.query("select pagefold_purchase_refund_from_stripe('pi_d3', 'refunded', 're_d3', true, 500, 'evt_d3r')");
  await pg.query("select pagefold_ledger_post_sale('simulated', 'sim:dash', 'pur_d_sim', 'pb_dash_1', $1, 'gbp', 1000, 40)", [publisher.userId]);

  const month = new Date().toISOString().slice(0, 7);
  const earnings = await call("/v1/publisher/earnings", { cookie: publisher.cookie });
  assert.equal(earnings.status, 200, JSON.stringify(earnings.body));
  const totals = earnings.body.totals as Record<string, unknown>;
  // Sale one: 1000 - 40 = 960 -> 480/480. Sale two: 999 - 30 = 969 -> 484/485.
  // Sale three: 500 - 0 = 500 -> 250/250, then refunded in full.
  assert.equal(totals.sales_count, 3);
  assert.equal(totals.gross_pence, 2499);
  assert.equal(totals.processing_pence, 70);
  assert.equal(totals.refunds_pence, 500);
  assert.equal(totals.net_pence, 1929);
  assert.equal(totals.author_share_pence, 964);
  assert.equal(totals.platform_share_pence, 965);
  assert.equal(totals.paid_pence, 0);
  assert.equal(totals.pending_pence, 964);
  assert.match(String(earnings.body.payout_blocker), /Stripe Connect.*KYC/);

  const books = earnings.body.books as Record<string, unknown>[];
  assert.equal(books.length, 2);
  const bookOne = books.find((row) => row.book_id === "pb_dash_1");
  const bookTwo = books.find((row) => row.book_id === "pb_dash_2");
  assert.equal(bookOne?.title, "Dash Book One");
  assert.equal(bookOne?.sales_count, 2);
  assert.equal(bookOne?.gross_pence, 1999);
  assert.equal(bookOne?.net_pence, 1929);
  assert.equal(bookOne?.author_share_pence, 964);
  assert.equal(bookTwo?.sales_count, 1);
  assert.equal(bookTwo?.gross_pence, 500);
  assert.equal(bookTwo?.refunds_pence, 500);
  assert.equal(bookTwo?.net_pence, 0);
  assert.equal(bookTwo?.author_share_pence, 0);
  const months = earnings.body.months as Record<string, unknown>[];
  assert.equal(months.length, 1);
  assert.equal(months[0]?.month, month);
  assert.equal(months[0]?.author_share_pence, 964);
  assert.equal(months[0]?.net_pence, 1929);

  const tx = await call("/v1/publisher/earnings/transactions", { cookie: publisher.cookie });
  assert.equal(tx.status, 200);
  const transactions = tx.body.transactions as Record<string, unknown>[];
  assert.equal(transactions.length, 4);
  assert.ok(transactions.every((row) => row.environment === "live" && row.simulated === false));
  const refundTx = transactions.find((row) => row.kind === "refund");
  assert.equal(refundTx?.status, "refunded");
  assert.equal(refundTx?.provider_reference, "re_d3");
  assert.equal(refundTx?.author_share_pence, -250);
  assert.ok(transactions.every((row) => typeof row.created_at === "string"));
  const readerTry = await call("/v1/publisher/earnings", { cookie: buyer.cookie });
  assert.equal(readerTry.status, 403);
  const otherTry = await call(`/v1/publisher/earnings?publisher_id=${publisher.userId}`, { cookie: other.cookie });
  assert.equal(otherTry.status, 403);

  // Close the month: snapshot is written once and can never be edited.
  const closed = await call("/v1/admin/statements/close", {
    cookie: admin.cookie,
    body: { publisher_id: publisher.userId, month },
  });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal(closed.body.already_closed, false);
  const statement = closed.body.statement as Record<string, unknown>;
  assert.equal(statement.sales_count, 3);
  assert.equal(statement.gross_pence, 2499);
  assert.equal(statement.processing_pence, 70);
  assert.equal(statement.refunds_pence, 500);
  assert.equal(statement.net_pence, 1929);
  assert.equal(statement.author_share_pence, 964);
  assert.equal(statement.platform_share_pence, 965);
  assert.equal(statement.environment, "live");
  const again = await call("/v1/admin/statements/close", {
    cookie: admin.cookie,
    body: { publisher_id: publisher.userId, month },
  });
  assert.equal(again.status, 200);
  assert.equal(again.body.already_closed, true);
  assert.equal((again.body.statement as Record<string, unknown>).id, statement.id);
  await assert.rejects(
    pg.query("update pagefold_statements set author_share_pence = 1 where id = $1", [statement.id]),
    /append-only/,
  );
  await assert.rejects(pg.query("delete from pagefold_statements where id = $1", [statement.id]), /append-only/);
  const list = await call("/v1/publisher/statements", { cookie: publisher.cookie });
  assert.equal(list.status, 200);
  assert.equal((list.body.statements as unknown[]).length, 1);
  const otherList = await call("/v1/publisher/statements", { cookie: other.cookie });
  assert.equal((otherList.body.statements as unknown[]).length, 0);
  const otherClose = await call(`/v1/admin/statements/close`, {
    cookie: publisher.cookie,
    body: { publisher_id: publisher.userId, month },
  });
  assert.equal(otherClose.status, 403);

  // Manual payout: no amount above the payable balance, and a second payout
  // can only use what is left.
  const tooMuch = await call("/v1/admin/payouts", {
    cookie: admin.cookie,
    body: { publisher_id: publisher.userId, month, reference: "P2-TOO-MUCH", amount_pence: 1000 },
  });
  assert.equal(tooMuch.status, 400);
  assert.match(String(tooMuch.body.error), /payable balance/);
  const firstPayout = await call("/v1/admin/payouts", {
    cookie: admin.cookie,
    body: { publisher_id: publisher.userId, month, reference: "P2-REF-1", paid_on: "2026-12-28", amount_pence: 500 },
  });
  assert.equal(firstPayout.status, 200, JSON.stringify(firstPayout.body));
  assert.equal((firstPayout.body.payout as Record<string, unknown>).amount_pence, 500);
  assert.equal((firstPayout.body.payout as Record<string, unknown>).environment, "live");
  assert.equal(firstPayout.body.simulated, false);
  const afterFirst = await call("/v1/publisher/earnings", { cookie: publisher.cookie });
  assert.equal((afterFirst.body.totals as Record<string, unknown>).paid_pence, 500);
  assert.equal((afterFirst.body.totals as Record<string, unknown>).pending_pence, 464);
  const overRemaining = await call("/v1/admin/payouts", {
    cookie: admin.cookie,
    body: { publisher_id: publisher.userId, month, reference: "P2-REF-2", paid_on: "2026-12-28", amount_pence: 500 },
  });
  assert.equal(overRemaining.status, 400);
  assert.match(String(overRemaining.body.error), /payable balance/);
  const secondPayout = await call("/v1/admin/payouts", {
    cookie: admin.cookie,
    body: { publisher_id: publisher.userId, month, reference: "P2-REF-2", paid_on: "2026-12-28", amount_pence: 464 },
  });
  assert.equal(secondPayout.status, 200, JSON.stringify(secondPayout.body));
  const afterSecond = await call("/v1/publisher/earnings", { cookie: publisher.cookie });
  assert.equal((afterSecond.body.totals as Record<string, unknown>).paid_pence, 964);
  assert.equal((afterSecond.body.totals as Record<string, unknown>).pending_pence, 0);
  const thirdPayout = await call("/v1/admin/payouts", {
    cookie: admin.cookie,
    body: { publisher_id: publisher.userId, month, reference: "P2-REF-3", paid_on: "2026-12-28", amount_pence: 1 },
  });
  assert.equal(thirdPayout.status, 400);
  const payoutTx = await pg.query<Record<string, unknown>>(
    "select * from pagefold_ledger_txs where kind = 'payout' and author_id = $1 order by created_at",
    [publisher.userId],
  );
  assert.equal(payoutTx.rows.length, 2);
  assert.ok(payoutTx.rows.every((row) => row.environment === "live" && row.status === "paid"));

  // Admin ledger view shows both environments with their entries; only admins read it.
  const ledger = await call("/v1/admin/ledger", { cookie: admin.cookie });
  assert.equal(ledger.status, 200, JSON.stringify(ledger.body));
  const rows = ledger.body.ledger as Record<string, unknown>[];
  assert.ok(rows.some((row) => row.environment === "live"));
  assert.ok(rows.some((row) => row.environment === "simulated" && row.simulated === true));
  const simRow = rows.find((row) => row.environment === "simulated");
  assert.ok(Array.isArray(simRow?.entries) && (simRow?.entries as unknown[]).length > 0);
  const liveOnly = await call("/v1/admin/ledger?environment=live", { cookie: admin.cookie });
  assert.ok((liveOnly.body.ledger as Record<string, unknown>[]).every((row) => row.environment === "live"));
  const simOnly = await call("/v1/admin/ledger?environment=simulated", { cookie: admin.cookie });
  assert.ok((simOnly.body.ledger as Record<string, unknown>[]).every((row) => row.environment === "simulated"));
  const notAdmin = await call("/v1/admin/ledger", { cookie: publisher.cookie });
  assert.equal(notAdmin.status, 403);
});
