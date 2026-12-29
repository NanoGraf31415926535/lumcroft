// Donations to Lumcroft: the Checkout endpoint with Stripe calls mocked, the
// amount rules, the rate limit, and the signed webhook that records a donation
// apart from book sales. The database is PGlite with every migration.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";
import {
  DONATION_MAX_PENCE,
  DONATION_MIN_PENCE,
  parseDonationInput,
} from "../src/donations.ts";
import { applyMigrations } from "./schema.ts";

const appRole = "lumcroft_app";
const WEBHOOK_SECRET = "webhook-test-secret-for-pglite";
const STRIPE_KEY = "test-dummy-stripe-secret-not-a-real-key";

let pg: PGlite;
let db: Db;
let ipCounter = 10;

function nextIp(): string {
  ipCounter += 1;
  return `203.0.113.${String(ipCounter)}`;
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
  await pg.exec("truncate table ai_use, lumcroft_donations, pagefold_ledger_entries, pagefold_ledger_txs, pagefold_purchases cascade");
});

const env: ApiEnv = {
  STRIPE_SECRET_KEY: STRIPE_KEY,
  STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  PAGEFOLD_ALLOWED_ORIGIN: "https://lumcroft.pages.dev",
};

interface Answer {
  status: number;
  body: Record<string, unknown>;
  response: Response;
}

async function call(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    text?: string;
    ip?: string;
    env?: ApiEnv;
    headers?: Record<string, string>;
  } = {},
): Promise<Answer> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  headers["cf-connecting-ip"] = options.ip ?? nextIp();
  if (options.body !== undefined || options.text !== undefined) {
    headers["content-type"] = "application/json";
  }
  const response = await handleApi(
    new Request(`https://donations.test${path}`, {
      method: options.method ?? (options.body !== undefined || options.text !== undefined ? "POST" : "GET"),
      headers,
      body:
        options.text !== undefined
          ? options.text
          : options.body === undefined
            ? undefined
            : JSON.stringify(options.body),
    }),
    options.env ?? env,
    async () => db,
  );
  assert.ok(response, `the service should answer ${path}`);
  return { status: response.status, body: (await response.json()) as Record<string, unknown>, response };
}

interface StripeCall {
  method: string;
  path: string;
  body: string;
  authorization: string;
  idempotency: string;
}

function mockStripe(answer?: () => Response): StripeCall[] {
  const calls: StripeCall[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname !== "api.stripe.com") {
      throw new Error(`unexpected fetch to ${url.hostname}`);
    }
    const headers = new Headers(init?.headers ?? {});
    calls.push({
      method: init?.method ?? "GET",
      path: url.pathname,
      body: typeof init?.body === "string" ? init.body : "",
      authorization: headers.get("authorization") ?? "",
      idempotency: headers.get("idempotency-key") ?? "",
    });
    return (
      answer?.() ??
      new Response(JSON.stringify({ id: "cs_test_donation", url: "https://checkout.stripe.com/c/pay/cs_test_donation" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
  }) as typeof fetch;
  return calls;
}

function signWebhook(payload: string): string {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", WEBHOOK_SECRET).update(`${String(timestamp)}.${payload}`).digest("hex");
  return `t=${String(timestamp)},v1=${signature}`;
}

async function sendWebhook(event: Record<string, unknown>): Promise<Answer> {
  const payload = JSON.stringify(event);
  return await call("/v1/stripe/webhook", {
    text: payload,
    headers: { "stripe-signature": signWebhook(payload) },
  });
}

test("the donation table has forced row level security and no policy for the app role", async () => {
  const flags = await pg.query<{ rowsecurity: boolean; forced: boolean }>(
    `select c.relrowsecurity as rowsecurity, c.relforcerowsecurity as forced
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = 'lumcroft_donations'`,
  );
  assert.equal(flags.rows[0]?.rowsecurity, true);
  assert.equal(flags.rows[0]?.forced, true);
  const policies = await pg.query<{ n: number }>(
    "select count(*)::int as n from pg_policies where schemaname = 'public' and tablename = 'lumcroft_donations'",
  );
  assert.equal(policies.rows[0]?.n, 0);
  const direct = await db.run(null, [{ text: "select count(*)::int as n from lumcroft_donations" }]);
  assert.equal(direct[0]?.[0]?.n, 0);
});

test("the donation input keeps whole pence inside the limits and two intervals", () => {
  assert.deepEqual(parseDonationInput({ amount_pence: DONATION_MIN_PENCE }), {
    ok: true,
    amountPence: 100,
    interval: "one_time",
  });
  assert.deepEqual(parseDonationInput({ amount_pence: DONATION_MAX_PENCE, interval: "monthly" }), {
    ok: true,
    amountPence: 100_000,
    interval: "monthly",
  });
  for (const bad of [
    null,
    [],
    {},
    { amount_pence: 99 },
    { amount_pence: 100_001 },
    { amount_pence: 500.5 },
    { amount_pence: "500" },
    { amount_pence: true },
    { amount_pence: 500, interval: "weekly" },
    { amount_pence: 500, interval: "year" },
  ]) {
    assert.equal(parseDonationInput(bad).ok, false, JSON.stringify(bad));
  }
});

test("donations are off without a Stripe key and health says so", async () => {
  const calls = mockStripe();
  const originalFetch = globalThis.fetch;
  try {
    const answer = await call("/v1/donations/checkout", { body: { amount_pence: 500 }, env: {} });
    assert.equal(answer.status, 503);
    assert.match(String(answer.body.error), /Donations are not set up yet/);
    assert.equal(calls.length, 0);

    const health = await handleApi(new Request("https://donations.test/health"), {}, async () => db);
    assert.ok(health);
    const healthBody = (await health.json()) as Record<string, unknown>;
    assert.equal(healthBody.donations, "unset");

    const ready = await handleApi(new Request("https://donations.test/health"), env, async () => db);
    assert.ok(ready);
    assert.equal(((await ready.json()) as Record<string, unknown>).donations, "set");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a one-time donation makes a GBP Checkout Session with price_data and donation metadata", async () => {
  const calls = mockStripe();
  const originalFetch = globalThis.fetch;
  try {
    const answer = await call("/v1/donations/checkout", {
      body: { amount_pence: 500, interval: "one_time", success_url: "https://evil.example", price: 1 },
      env,
    });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.url, "https://checkout.stripe.com/c/pay/cs_test_donation");
    assert.equal(calls.length, 1);
    const stripe = calls[0]!;
    assert.equal(stripe.method, "POST");
    assert.equal(stripe.path, "/v1/checkout/sessions");
    assert.equal(stripe.authorization, `Bearer ${STRIPE_KEY}`);
    assert.match(stripe.idempotency, /^lumcroft-donation-/);
    const params = new URLSearchParams(stripe.body);
    assert.equal(params.get("mode"), "payment");
    assert.equal(params.get("line_items[0][quantity]"), "1");
    assert.equal(params.get("line_items[0][price_data][currency]"), "gbp");
    assert.equal(params.get("line_items[0][price_data][unit_amount]"), "500");
    assert.equal(params.get("line_items[0][price_data][product_data][name]"), "Donation to Lumcroft");
    assert.equal(params.get("line_items[0][price_data][recurring][interval]"), null);
    assert.equal(params.get("metadata[kind]"), "donation");
    assert.equal(params.get("metadata[interval]"), "one_time");
    assert.equal(params.get("payment_intent_data[metadata][kind]"), "donation");
    assert.equal(params.get("subscription_data[metadata][kind]"), null);
    assert.equal(params.get("allow_promotion_codes"), "false");
    assert.equal(params.get("success_url"), "https://lumcroft.pages.dev/donate.html?donation=thank-you");
    assert.equal(params.get("cancel_url"), "https://lumcroft.pages.dev/donate.html?donation=cancelled");
    // The caller cannot choose the amount from anywhere but the checked field.
    assert.equal(stripe.body.includes("price="), false);
    assert.equal(stripe.body.includes("evil.example"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a monthly donation makes a monthly subscription Checkout Session", async () => {
  const calls = mockStripe();
  const originalFetch = globalThis.fetch;
  try {
    const answer = await call("/v1/donations/checkout", { body: { amount_pence: 1000, interval: "monthly" }, env });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    const params = new URLSearchParams(calls[0]!.body);
    assert.equal(params.get("mode"), "subscription");
    assert.equal(params.get("line_items[0][price_data][unit_amount]"), "1000");
    assert.equal(params.get("line_items[0][price_data][recurring][interval]"), "month");
    assert.equal(params.get("metadata[interval]"), "monthly");
    assert.equal(params.get("subscription_data[metadata][kind]"), "donation");
    assert.equal(params.get("subscription_data[metadata][interval]"), "monthly");
    assert.equal(params.get("payment_intent_data[metadata][kind]"), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("bad amounts and intervals are refused before Stripe is called", async () => {
  const calls = mockStripe();
  const originalFetch = globalThis.fetch;
  try {
    const cases: Array<[unknown, RegExp]> = [
      [{}, /whole pence/],
      [{ amount_pence: 0 }, /smallest donation/],
      [{ amount_pence: -500 }, /smallest donation/],
      [{ amount_pence: 99 }, /smallest donation/],
      [{ amount_pence: 100_001 }, /largest donation/],
      [{ amount_pence: 500.5 }, /whole pence/],
      [{ amount_pence: "500" }, /whole pence/],
      [{ amount_pence: 500, interval: "weekly" }, /one time or a monthly/],
    ];
    for (const [body, sentence] of cases) {
      const answer = await call("/v1/donations/checkout", { body, env });
      assert.equal(answer.status, 400, JSON.stringify(body));
      assert.match(String(answer.body.error), sentence);
    }
    const malformed = await call("/v1/donations/checkout", { text: "{not json", env });
    assert.equal(malformed.status, 400);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the donation route refuses another method and a Stripe failure gives a plain error", async () => {
  const calls = mockStripe();
  const originalFetch = globalThis.fetch;
  try {
    const get = await call("/v1/donations/checkout", { env });
    assert.equal(get.status, 405);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }

  const failing = mockStripe(
    () => new Response(JSON.stringify({ error: { message: "No such account" } }), { status: 401 }),
  );
  try {
    const answer = await call("/v1/donations/checkout", { body: { amount_pence: 500 }, env });
    assert.equal(answer.status, 503);
    assert.match(String(answer.body.error), /not set up yet/);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(failing.length, 1);
});

test("one address is rate limited and another address is not", async () => {
  const calls = mockStripe();
  const originalFetch = globalThis.fetch;
  try {
    const limited: ApiEnv = { ...env, DONATION_RATE_PER_MINUTE: "2", DONATION_RATE_PER_HOUR: "5" };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const answer = await call("/v1/donations/checkout", {
        body: { amount_pence: 500 },
        env: limited,
        ip: "203.0.113.90",
      });
      assert.equal(answer.status, 200);
    }
    const third = await call("/v1/donations/checkout", {
      body: { amount_pence: 500 },
      env: limited,
      ip: "203.0.113.90",
    });
    assert.equal(third.status, 429);
    assert.match(String(third.body.error), /Too many donation attempts/);
    assert.equal(calls.length, 2);

    const other = await call("/v1/donations/checkout", {
      body: { amount_pence: 500 },
      env: limited,
      ip: "203.0.113.91",
    });
    assert.equal(other.status, 200);
    assert.equal(calls.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a paid donation webhook records one donation apart from purchases, ledger and payouts", async () => {
  const event = {
    id: "evt_donation_1",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_donation_1",
        object: "checkout.session",
        payment_status: "paid",
        currency: "gbp",
        amount_total: 500,
        payment_intent: "pi_donation_1",
        metadata: { kind: "donation", interval: "one_time" },
      },
    },
  };
  const first = await sendWebhook(event);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const donation = first.body.donation as Record<string, unknown>;
  assert.equal(donation.duplicate, false);
  assert.match(String(donation.donation_id), /^don_/);

  const rows = await pg.query<{ interval: string; amount_pence: number; currency: string; status: string; stripe_payment_intent_id: string | null }>(
    "select interval, amount_pence, currency, status, stripe_payment_intent_id from lumcroft_donations where stripe_checkout_session_id = $1",
    ["cs_donation_1"],
  );
  assert.equal(rows.rows.length, 1);
  assert.equal(rows.rows[0]?.amount_pence, 500);
  assert.equal(rows.rows[0]?.currency, "gbp");
  assert.equal(rows.rows[0]?.interval, "one_time");
  assert.equal(rows.rows[0]?.status, "paid");
  assert.equal(rows.rows[0]?.stripe_payment_intent_id, "pi_donation_1");

  // A replay of the same session changes nothing.
  const replay = await sendWebhook({ ...event, id: "evt_donation_1_replay" });
  assert.equal(replay.status, 200);
  assert.equal((replay.body.donation as Record<string, unknown>).duplicate, true);
  const afterReplay = await pg.query<{ n: number }>("select count(*)::int as n from lumcroft_donations");
  assert.equal(afterReplay.rows[0]?.n, 1);

  // No book purchase, ledger entry or payout was made by the donation.
  for (const table of ["pagefold_purchases", "pagefold_ledger_txs", "pagefold_ledger_entries", "pagefold_publisher_payouts"]) {
    const counted = await pg.query<{ n: number }>(`select count(*)::int as n from ${table}`);
    assert.equal(counted.rows[0]?.n, 0, `${table} must stay empty for a donation`);
  }
});

test("a monthly donation webhook keeps its interval and an unpaid session is ignored", async () => {
  const paid = await sendWebhook({
    id: "evt_donation_monthly",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_donation_monthly",
        object: "checkout.session",
        payment_status: "paid",
        currency: "gbp",
        amount_total: 1000,
        subscription: "sub_donation_1",
        metadata: { kind: "donation", interval: "monthly" },
      },
    },
  });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  const rows = await pg.query<{ interval: string; amount_pence: number; stripe_subscription_id: string | null }>(
    "select interval, amount_pence, stripe_subscription_id from lumcroft_donations where stripe_checkout_session_id = $1",
    ["cs_donation_monthly"],
  );
  assert.equal(rows.rows[0]?.interval, "monthly");
  assert.equal(rows.rows[0]?.amount_pence, 1000);
  assert.equal(rows.rows[0]?.stripe_subscription_id, "sub_donation_1");

  const unpaid = await sendWebhook({
    id: "evt_donation_unpaid",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_donation_unpaid",
        object: "checkout.session",
        payment_status: "unpaid",
        currency: "gbp",
        amount_total: 500,
        metadata: { kind: "donation", interval: "one_time" },
      },
    },
  });
  assert.equal(unpaid.status, 200);
  assert.equal(unpaid.body.ignored, "not paid");
  const counted = await pg.query<{ n: number }>("select count(*)::int as n from lumcroft_donations");
  assert.equal(counted.rows[0]?.n, 1);
});

test("a donation webhook with no valid amount or a bad signature writes nothing", async () => {
  const badAmount = await sendWebhook({
    id: "evt_donation_bad",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_donation_bad",
        object: "checkout.session",
        payment_status: "paid",
        currency: "gbp",
        amount_total: 0,
        metadata: { kind: "donation", interval: "one_time" },
      },
    },
  });
  assert.equal(badAmount.status, 400);

  const payload = JSON.stringify({
    id: "evt_donation_forged",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_donation_forged",
        payment_status: "paid",
        currency: "gbp",
        amount_total: 500,
        metadata: { kind: "donation", interval: "one_time" },
      },
    },
  });
  const forged = await call("/v1/stripe/webhook", {
    text: payload,
    headers: { "stripe-signature": "t=1,v1=deadbeef" },
  });
  assert.equal(forged.status, 400);

  const counted = await pg.query<{ n: number }>("select count(*)::int as n from lumcroft_donations");
  assert.equal(counted.rows[0]?.n, 0);
});
