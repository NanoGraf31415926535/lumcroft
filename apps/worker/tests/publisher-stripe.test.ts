// Publisher roles, uploads, moderation, the store, paid gating, Stripe webhooks,
// refunds, the monthly 50/50 split and publisher statistics. The database is
// PGlite with every migration the deployed Worker runs.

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
import { epubBase64 } from "./epub.ts";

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

const PDF_BASE64 = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n").toString("base64");
const EPUB_BASE64 = epubBase64([
  {
    title: "Chapter 1",
    paragraphs: [
      "Free sample readable text extracted on the server for the reader.",
      "Another plain paragraph with enough words for a preview and word count.",
    ],
  },
]);

function makeDocument(prefix: string) {
  const sentence = (n: number) => `${prefix} chapter sample sentence number ${String(n)} with plain words for the reader.`;
  return {
    schema_version: 2,
    metadata: { title: prefix, author: "Test Author", language: "en" },
    chapters: [1, 2, 3].map((chapter) => ({
      title: `Chapter ${String(chapter)}`,
      blocks: [
        { type: "heading", level: 2, content: { text: `Chapter ${String(chapter)}`, spans: [] } },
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
    title: "The Test Book",
    author: "A. Writer",
    description: "A short book for testing.",
    language: "en",
    categories: ["Fiction", "Testing"],
    tags: ["tests", "sample"],
    is_free: false,
    price_pence: 499,
    feedback_consent_reddit: false,
    file_name: "test-book.pdf",
    file_base64: PDF_BASE64,
    document: makeDocument("test"),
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

test("Stripe product and price are created once, reused, and Checkout uses them", async () => {
  const publisherUser = await accountFor("stripe.writer@example.com", "writer long password 42", "publisher");
  const reader = await accountFor("stripe.reader@example.com", "reader long password 42", "reader");
  const admin = await accountFor("site.admin@example.com", "admin long password 42", "reader", true);
  await call("/v1/publisher/terms", {
    cookie: publisherUser.cookie,
    body: { version: "2026-12-16", display_name: "Stripe Press" },
  });
  const made = await call("/v1/publisher/books", {
    cookie: publisherUser.cookie,
    body: bookBody({ title: "Stripe Book" }),
  });
  const bookId = String((made.body.book as Record<string, unknown>).id);
  await call(`/v1/publisher/books/${bookId}/submit`, { cookie: publisherUser.cookie, body: {} });

  const env: ApiEnv = {
    STRIPE_SECRET_KEY: "test-dummy-stripe-secret-not-a-real-key",
    STRIPE_WEBHOOK_SECRET: "webhook-test-secret-for-pglite",
    PAGEFOLD_ALLOWED_ORIGIN: "https://lumcroft.pages.dev",
  };
  const calls: { method: string; path: string; body: string }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : "";
    if (url.hostname !== "api.stripe.com") {
      throw new Error(`unexpected fetch to ${url.hostname}`);
    }
    const stripeCall = { method, path: url.pathname, body };
    calls.push(stripeCall);
    const answer = (status: number, payload: unknown) =>
      new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
    if (method === "GET" && url.pathname === "/v1/products/search") {
      return answer(200, { data: [] });
    }
    if (method === "POST" && url.pathname === "/v1/products") {
      return answer(200, { id: "prod_pagefold_test" });
    }
    if (method === "POST" && url.pathname === "/v1/prices") {
      return answer(200, { id: "price_pagefold_test" });
    }
    if (method === "GET" && url.pathname === "/v1/prices/price_pagefold_test") {
      return answer(200, {
        id: "price_pagefold_test",
        unit_amount: 499,
        currency: "gbp",
        active: true,
        product: "prod_pagefold_test",
      });
    }
    if (method === "POST" && url.pathname === "/v1/products/prod_pagefold_test") {
      return answer(200, { id: "prod_pagefold_test", default_price: "price_pagefold_test" });
    }
    if (method === "POST" && url.pathname === "/v1/checkout/sessions") {
      return answer(200, { id: "cs_live_test", url: "https://checkout.stripe.com/c/pay/cs_live_test" });
    }
    return answer(404, { error: { message: `unexpected Stripe call ${method} ${url.pathname}` } });
  }) as typeof fetch;

  try {
    // Approval creates one product and one price and saves their ids.
    const approved = await call(`/v1/admin/publisher/books/${bookId}/approve`, {
      cookie: admin.cookie,
      body: {},
      env,
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const stripe = approved.body.stripe as Record<string, unknown>;
    assert.equal(stripe.ok, true);
    assert.equal(stripe.product_id, "prod_pagefold_test");
    assert.equal(stripe.price_id, "price_pagefold_test");
    assert.equal(stripe.created_product, true);
    assert.equal(stripe.created_price, true);
    const productCreates = calls.filter((item) => item.method === "POST" && item.path === "/v1/products");
    assert.equal(productCreates.length, 1);
    assert.match(productCreates[0]!.body, /name=Lumcroft%3A\+Stripe\+Book|name=Lumcroft%3A%20Stripe%20Book/);
    assert.match(productCreates[0]!.body, /metadata%5BbookId%5D=pb_/);
    assert.match(productCreates[0]!.body, /metadata%5BpublisherId%5D=/);
    const priceCreates = calls.filter((item) => item.method === "POST" && item.path === "/v1/prices");
    assert.equal(priceCreates.length, 1);
    assert.match(priceCreates[0]!.body, /currency=gbp/);
    assert.match(priceCreates[0]!.body, /unit_amount=499/);
    const savedIds = await pg.query<{ stripe_product_id: string; stripe_price_id: string }>(
      "select stripe_product_id, stripe_price_id from pagefold_publisher_books where id = $1",
      [bookId],
    );
    assert.equal(savedIds.rows[0]?.stripe_product_id, "prod_pagefold_test");
    assert.equal(savedIds.rows[0]?.stripe_price_id, "price_pagefold_test");

    // Admin retry reuses the saved product and price: no duplicates.
    const retried = await call(`/v1/admin/publisher/books/${bookId}/stripe`, {
      cookie: admin.cookie,
      body: {},
      env,
    });
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    assert.equal((retried.body.stripe as Record<string, unknown>).created_product, false);
    assert.equal((retried.body.stripe as Record<string, unknown>).created_price, false);
    assert.equal(calls.filter((item) => item.method === "POST" && item.path === "/v1/products").length, 1);
    assert.equal(calls.filter((item) => item.method === "POST" && item.path === "/v1/prices").length, 1);

    // Checkout creates a pending purchase and a GBP Checkout Session, not a paid sale.
    const checkout = await call(`/v1/store/books/${bookId}/checkout`, {
      cookie: reader.cookie,
      body: {},
      env,
    });
    assert.equal(checkout.status, 200, JSON.stringify(checkout.body));
    assert.equal(checkout.body.url, "https://checkout.stripe.com/c/pay/cs_live_test");
    const sessionCalls = calls.filter((item) => item.method === "POST" && item.path === "/v1/checkout/sessions");
    assert.equal(sessionCalls.length, 1);
    assert.match(sessionCalls[0]!.body, /mode=payment/);
    assert.match(sessionCalls[0]!.body, /line_items%5B0%5D%5Bprice%5D=price_pagefold_test/);
    assert.match(sessionCalls[0]!.body, /success_url=https%3A%2F%2Flumcroft\.pages\.dev%2F%3Fpage%3Dstore%26book%3Dpub-/);
    const pending = await pg.query<{ status: string; amount_pence: number }>(
      "select status, amount_pence from pagefold_purchases where stripe_checkout_session_id = 'cs_live_test'",
    );
    assert.equal(pending.rows[0]?.status, "pending");
    assert.equal(pending.rows[0]?.amount_pence, 499);
    const locked = await call(`/v1/store/books/${bookId}/file`, { cookie: reader.cookie, env });
    assert.equal(locked.status, 403, "a started Checkout Session is not a paid purchase");
    const again = await call(`/v1/store/books/${bookId}/checkout`, {
      cookie: reader.cookie,
      body: {},
      env,
    });
    assert.equal(again.status, 200, "a pending checkout does not block a retry");
    const noKey = await call(`/v1/store/books/${bookId}/checkout`, {
      cookie: reader.cookie,
      body: {},
    });
    assert.equal(noKey.status, 503);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("reader talk never calls upstream or returns metadata for a draft book", async () => {
  const publisher = await accountFor("draft.talk@example.com", "writer long password 42", "publisher");
  const terms = await call("/v1/publisher/terms", {
    cookie: publisher.cookie,
    body: { version: "2026-12-16", display_name: "Draft Talk Press" },
  });
  assert.equal(terms.status, 200);
  const created = await call("/v1/publisher/books", {
    cookie: publisher.cookie,
    body: bookBody({
      title: "Draft Talk Book",
      author: "Draft Author",
      feedback_consent_reddit: true,
      is_free: true,
      price_pence: 0,
    }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const bookId = String((created.body.book as Record<string, unknown>).id);
  assert.equal((created.body.book as Record<string, unknown>).status, "draft");

  const originalFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async () => {
    fetched += 1;
    throw new Error("no network expected for a draft");
  }) as typeof fetch;
  try {
    const talk = await call(
      `/v1/reader-talk?book_id=${bookId}&title=Draft+Talk+Book&author=Draft+Author&lang=en`,
    );
    assert.equal(talk.status, 200);
    assert.equal(talk.body.allowed, false);
    assert.deepEqual(talk.body.posts, []);
    assert.equal(talk.body.book_id, undefined);
    assert.equal(talk.body.title, undefined);
    assert.equal(talk.body.author, undefined);
    assert.equal(fetched, 0, "a draft must not call Reddit or any upstream");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
