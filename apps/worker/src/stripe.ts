// Stripe Checkout, products, webhooks and refunds for publisher books.
//
// One paid book gets one Stripe product ("Lumcroft: <title>") with metadata
// bookId and publisherId, and one one-time GBP price. Creating again reuses the
// existing product and price, so a retry never makes a duplicate.
//
// A purchase is only marked paid after a signed Stripe webhook. The secret key
// and the webhook secret live in Worker secrets and are never logged or sent to
// a browser. With no key the routes answer one plain sentence instead of
// pretending that a payment worked.

import type { Db } from "./db.ts";
import { asDbError } from "./db.ts";

export interface StripeEnv {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  PAGEFOLD_ALLOWED_ORIGIN?: string;
  /// "simulated" turns on the separate simulated money routes. Unset or any
  /// other value keeps them off. Simulation is never on by default.
  PAYMENTS_MODE?: string;
}

export class StripeError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const STRIPE_API = "https://api.stripe.com/v1";
const STRIPE_TIMEOUT_MS = 15_000;
const SIGNATURE_TOLERANCE_SECONDS = 300;

export const PAYMENTS_NOT_SET_UP =
  "Card payments are not set up yet. Lumcroft needs the Stripe secret key before a paid book can be sold.";

/// True when a Stripe secret key is present. The value is never shown.
export function stripeConfigured(env: StripeEnv): boolean {
  return (env.STRIPE_SECRET_KEY ?? "").trim().length > 0;
}

/// True when the webhook signing secret is present. The value is never shown.
export function stripeWebhookConfigured(env: StripeEnv): boolean {
  return (env.STRIPE_WEBHOOK_SECRET ?? "").trim().length > 0;
}

function secretKey(env: StripeEnv): string {
  const key = (env.STRIPE_SECRET_KEY ?? "").trim();
  if (!key) {
    throw new StripeError(503, PAYMENTS_NOT_SET_UP);
  }
  return key;
}

function hex(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/// Encode nested parameters the way Stripe expects: a[b][c]=v.
function formBody(params: Record<string, unknown>, prefix = ""): string[] {
  const parts: string[] = [];
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || value === null) {
      continue;
    }
    const key = prefix ? `${prefix}[${name}]` : name;
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (item !== null && typeof item === "object") {
          parts.push(...formBody(item as Record<string, unknown>, `${key}[${String(index)}]`));
        } else if (item !== undefined && item !== null) {
          parts.push(`${encodeURIComponent(`${key}[${String(index)}]`)}=${encodeURIComponent(String(item))}`);
        }
      });
    } else if (typeof value === "object") {
      parts.push(...formBody(value as Record<string, unknown>, key));
    } else {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
  }
  return parts;
}

function safeStripeMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const error = (body as { error?: { message?: unknown } }).error;
    if (error && typeof error.message === "string" && error.message.trim()) {
      return error.message.trim().slice(0, 240);
    }
  }
  return fallback;
}

/// One call to the Stripe API. The key travels only in the Authorization header.
export async function stripeRequest<T = Record<string, unknown>>(
  method: "GET" | "POST",
  path: string,
  env: StripeEnv,
  params?: Record<string, unknown>,
  idempotencyKey?: string,
): Promise<T> {
  const key = secretKey(env);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), STRIPE_TIMEOUT_MS);
  try {
    let url = `${STRIPE_API}${path}`;
    const headers: Record<string, string> = {
      authorization: `Bearer ${key}`,
      accept: "application/json",
    };
    let body: string | undefined;
    if (method === "GET") {
      if (params && Object.keys(params).length > 0) {
        const query = formBody(params).join("&");
        url += `${url.includes("?") ? "&" : "?"}${query}`;
      }
    } else {
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = formBody(params ?? {}).join("&");
    }
    if (method === "POST" && idempotencyKey) {
      headers["idempotency-key"] = idempotencyKey;
    }
    const response = await fetch(url, { method, headers, body, signal: controller.signal });
    const parsed = (await response.json().catch(() => null)) as unknown;
    if (!response.ok) {
      const message = safeStripeMessage(parsed, `Stripe answered ${String(response.status)}.`);
      throw new StripeError(response.status === 401 || response.status === 403 ? 503 : 502, `Stripe: ${message}`);
    }
    return parsed as T;
  } catch (error) {
    if (error instanceof StripeError) {
      throw error;
    }
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new StripeError(504, "Stripe took too long to answer. Try again in a moment.");
    }
    throw new StripeError(502, "Stripe could not be reached. Try again in a moment.");
  } finally {
    clearTimeout(timer);
  }
}

export interface PublisherBookRow {
  id: string;
  publisher_id: string;
  title: string;
  price_pence: number;
  status: string;
  stripe_product_id: string | null;
  stripe_price_id: string | null;
}

export interface StripeProductResult {
  product_id: string;
  price_id: string;
  created_product: boolean;
  created_price: boolean;
}

/// Make or reuse the Stripe product and one-time GBP price of one book.
/// `owner` is the signed in caller, whose claims let Postgres save the ids.
export async function ensureStripeProduct(
  db: Db,
  owner: string,
  book: PublisherBookRow,
  env: StripeEnv,
): Promise<StripeProductResult> {
  secretKey(env);
  let productId = (book.stripe_product_id ?? "").trim();
  let createdProduct = false;

  if (!productId) {
    // Look for a product from an earlier attempt whose id was not saved yet.
    try {
      const query = `metadata['bookId']:'${book.id.replace(/'/g, "")}'`;
      const found = await stripeRequest<{ data?: { id?: string }[] }>(
        "GET",
        `/products/search?query=${encodeURIComponent(query)}&limit=1`,
        env,
      );
      const existing = Array.isArray(found.data) ? found.data[0]?.id : undefined;
      if (existing) {
        productId = existing;
      }
    } catch {
      // The search API can be unavailable; the create call below still has an
      // idempotency key, so a retry gets the same product back.
    }
  }
  if (!productId) {
    const product = await stripeRequest<{ id?: string }>(
      "POST",
      "/products",
      env,
      {
        name: `Lumcroft: ${book.title}`.slice(0, 250),
        active: true,
        metadata: { bookId: book.id, publisherId: book.publisher_id },
      },
      `pagefold-product-${book.id}`,
    );
    if (typeof product.id !== "string" || !product.id) {
      throw new StripeError(502, "Stripe did not return a product id.");
    }
    productId = product.id;
    createdProduct = true;
  }

  let priceId = (book.stripe_price_id ?? "").trim();
  let createdPrice = false;
  let priceMatches = false;
  if (priceId) {
    try {
      const price = await stripeRequest<{
        id?: string;
        unit_amount?: number;
        currency?: string;
        active?: boolean;
        product?: string | { id?: string };
      }>("GET", `/prices/${encodeURIComponent(priceId)}`, env);
      const productOfPrice = typeof price.product === "string" ? price.product : price.product?.id;
      priceMatches =
        price.unit_amount === book.price_pence &&
        String(price.currency ?? "").toLowerCase() === "gbp" &&
        price.active !== false &&
        (!productOfPrice || productOfPrice === productId);
    } catch {
      priceMatches = false;
    }
    if (!priceMatches) {
      priceId = "";
    }
  }
  if (!priceId) {
    const price = await stripeRequest<{ id?: string }>(
      "POST",
      "/prices",
      env,
      {
        product: productId,
        currency: "gbp",
        unit_amount: book.price_pence,
        metadata: { bookId: book.id, publisherId: book.publisher_id },
      },
      `pagefold-price-${book.id}-${String(book.price_pence)}`,
    );
    if (typeof price.id !== "string" || !price.id) {
      throw new StripeError(502, "Stripe did not return a price id.");
    }
    priceId = price.id;
    createdPrice = true;
    try {
      await stripeRequest("POST", `/products/${encodeURIComponent(productId)}`, env, {
        default_price: priceId,
      });
    } catch {
      // A missing default price does not stop Checkout, which names the price.
    }
  }

  await db.run(owner, [
    {
      text: "select pagefold_admin_stripe_set($1, $2, $3) as saved",
      values: [book.id, productId, priceId],
    },
  ]);
  return {
    product_id: productId,
    price_id: priceId,
    created_product: createdProduct,
    created_price: createdPrice,
  };
}

/// Make one Checkout Session in GBP for one book and one buyer.
export async function createCheckoutSession(
  env: StripeEnv,
  options: {
    priceId: string;
    bookId: string;
    buyerId: string;
    publisherId: string;
    purchaseId: string;
    buyerEmail: string;
    siteOrigin: string;
  },
): Promise<{ id: string; url: string }> {
  const origin = options.siteOrigin.replace(/\/+$/, "");
  const success = `${origin}/?page=store&book=pub-${options.bookId}&purchase=success`;
  const cancel = `${origin}/?page=store&book=pub-${options.bookId}&purchase=cancelled`;
  const metadata = {
    bookId: options.bookId,
    buyerId: options.buyerId,
    publisherId: options.publisherId,
    purchaseId: options.purchaseId,
  };
  const session = await stripeRequest<{ id?: string; url?: string }>(
    "POST",
    "/checkout/sessions",
    env,
    {
      mode: "payment",
      line_items: [{ price: options.priceId, quantity: 1 }],
      success_url: success,
      cancel_url: cancel,
      client_reference_id: options.purchaseId,
      customer_email: options.buyerEmail || undefined,
      metadata,
      payment_intent_data: { metadata },
      allow_promotion_codes: false,
    },
    `pagefold-checkout-${options.purchaseId}`,
  );
  if (typeof session.id !== "string" || typeof session.url !== "string") {
    throw new StripeError(502, "Stripe did not return a checkout address.");
  }
  return { id: session.id, url: session.url };
}

/// The real Stripe fee of one payment in pence, or 0 when it cannot be read.
export async function stripeFeeForPaymentIntent(env: StripeEnv, paymentIntent: string): Promise<number> {
  if (!paymentIntent || !stripeConfigured(env)) {
    return 0;
  }
  try {
    const intent = await stripeRequest<{
      latest_charge?: {
        balance_transaction?: { fee?: number } | string;
      } | string;
    }>(
      "GET",
      `/payment_intents/${encodeURIComponent(paymentIntent)}?expand[]=latest_charge.balance_transaction`,
      env,
    );
    const charge = intent.latest_charge;
    if (!charge || typeof charge !== "object") {
      return 0;
    }
    const balance = charge.balance_transaction;
    if (balance && typeof balance === "object" && typeof balance.fee === "number") {
      return Math.max(0, Math.round(balance.fee));
    }
  } catch {
    // The fee is filled in again by a later event; 0 is honest when unknown.
  }
  return 0;
}

/// Refund one payment in Stripe, in full or in part, and return the refund id.
/// The idempotency key makes a retry of the same refund return the same refund.
export async function refundStripePayment(
  env: StripeEnv,
  paymentIntent: string,
  amountPence?: number,
  idempotencyKey?: string,
): Promise<string> {
  const params: Record<string, unknown> = { payment_intent: paymentIntent };
  if (typeof amountPence === "number" && Number.isFinite(amountPence) && amountPence > 0) {
    params.amount = Math.round(amountPence);
  }
  const refund = await stripeRequest<{ id?: string }>(
    "POST",
    "/refunds",
    env,
    params,
    idempotencyKey,
  );
  if (typeof refund.id !== "string" || !refund.id) {
    throw new StripeError(502, "Stripe did not return a refund id.");
  }
  return refund.id;
}

// Webhook signature checking.

function parseSignature(header: string): { timestamp: number; signatures: string[] } | null {
  let timestamp = NaN;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    const name = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (name === "t") timestamp = Number(value);
    if (name === "v1" && value) signatures.push(value);
  }
  if (!Number.isFinite(timestamp) || signatures.length === 0) {
    return null;
  }
  return { timestamp, signatures };
}

/// True only when the header carries a valid HMAC-SHA256 of timestamp.payload.
export async function verifyStripeSignature(
  payload: string,
  header: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const parsed = parseSignature(header);
  if (!parsed) return false;
  if (Math.abs(nowSeconds - parsed.timestamp) > SIGNATURE_TOLERANCE_SECONDS) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const digest = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`${String(parsed.timestamp)}.${payload}`),
    );
    const expected = hex(digest);
    let matched = false;
    for (const signature of parsed.signatures) {
      if (signature.length !== expected.length) continue;
      let gap = 0;
      for (let index = 0; index < expected.length; index += 1) {
        gap |= expected.charCodeAt(index) ^ signature.charCodeAt(index);
      }
      if (gap === 0) matched = true;
    }
    return matched;
  } catch {
    return false;
  }
}

function json(status: number, body: unknown, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

interface StripeEvent {
  id?: string;
  type?: string;
  data?: { object?: Record<string, unknown> };
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/// Handle `POST /v1/stripe/webhook`. Only a signed Stripe event can mark a
/// purchase paid, refunded or disputed.
export async function handleStripeWebhook(
  request: Request,
  env: StripeEnv,
  open: () => Promise<Db>,
  cors: Record<string, string>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "Stripe webhooks are sent with POST." }, cors);
  }
  const secret = (env.STRIPE_WEBHOOK_SECRET ?? "").trim();
  if (!secret) {
    return json(503, { error: "The Stripe webhook is not set up yet. Add STRIPE_WEBHOOK_SECRET to the Worker secrets." }, cors);
  }
  const signature = request.headers.get("stripe-signature") ?? "";
  const payload = await request.text();
  if (payload.length > 2 * 1024 * 1024) {
    return json(413, { error: "That webhook body is too large." }, cors);
  }
  if (!(await verifyStripeSignature(payload, signature, secret))) {
    return json(400, { error: "The Stripe signature is not valid." }, cors);
  }
  let event: StripeEvent;
  try {
    event = JSON.parse(payload) as StripeEvent;
  } catch {
    return json(400, { error: "That webhook body is not JSON." }, cors);
  }
  const type = asString(event.type);
  const object = asRecord(event.data?.object);
  const eventId = asString(event.id);
  try {
    const db = await open();
    if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
      const paid =
        asString(object.payment_status) === "paid" ||
        type === "checkout.session.async_payment_succeeded";
      if (!paid) {
        return json(200, { received: true, ignored: "not paid" }, cors);
      }
      const metadata = asRecord(object.metadata);
      // A donation is a gift, not a book sale. It is recorded in its own table
      // and never reaches the purchase, ledger or payout functions.
      if (asString(metadata.kind) === "donation") {
        const sessionId = asString(object.id);
        const currency = asString(object.currency).toLowerCase();
        const amount = Number(object.amount_total ?? 0);
        if (!sessionId || currency !== "gbp" || !Number.isFinite(amount) || amount <= 0) {
          return json(400, { error: "The donation session is missing its session, currency or amount." }, cors);
        }
        const donationInterval = asString(metadata.interval) === "monthly" ? "monthly" : "one_time";
        const rows = await db.run(null, [
          {
            text: "select pagefold_donation_record($1, $2, $3, $4, $5, $6, $7) as donation",
            values: [
              sessionId,
              asString(object.payment_intent),
              asString(object.subscription),
              donationInterval,
              Math.round(amount),
              currency,
              eventId,
            ],
          },
        ]);
        return json(200, { received: true, donation: rows[0]?.[0]?.donation ?? null }, cors);
      }
      const bookId = asString(metadata.bookId);
      const buyerId = asString(metadata.buyerId);
      const purchaseId = asString(metadata.purchaseId) || `pur_${asString(object.id)}`;
      const currency = asString(object.currency).toLowerCase();
      const amount = Number(object.amount_total ?? 0);
      if (!bookId || !buyerId || currency !== "gbp" || !Number.isFinite(amount) || amount <= 0) {
        return json(400, { error: "The checkout session is missing its book, buyer, currency or amount." }, cors);
      }
      const paymentIntent = asString(object.payment_intent);
      const fee = await stripeFeeForPaymentIntent(env, paymentIntent);
      const rows = await db.run(null, [
        {
          text: `select pagefold_purchase_paid($1, $2, $3, $4, $5, $6, $7, $8, $9) as purchase`,
          values: [
            purchaseId,
            asString(object.id),
            paymentIntent,
            Math.round(amount),
            currency,
            fee,
            eventId,
            bookId,
            buyerId,
          ],
        },
      ]);
      return json(200, { received: true, purchase: rows[0]?.[0]?.purchase ?? null }, cors);
    }
    if (type === "charge.refunded") {
      const paymentIntent = asString(object.payment_intent);
      const amountRefunded = Number(object.amount_refunded ?? 0);
      const chargeAmount = Number(object.amount ?? 0);
      const refunded =
        object.refunded === true ||
        (Number.isFinite(amountRefunded) && amountRefunded > 0) ||
        (Number.isFinite(amountRefunded) && Number.isFinite(chargeAmount) && chargeAmount > 0 && amountRefunded >= chargeAmount);
      if (paymentIntent && refunded) {
        const refunds = asRecord(object.refunds);
        const list = Array.isArray(refunds.data) ? refunds.data : [];
        const lastRefund = asRecord(list[list.length - 1]);
        const refundId = asString(lastRefund.id) || asString(object.id);
        const amount = Number.isFinite(amountRefunded) && amountRefunded > 0 ? Math.round(amountRefunded) : null;
        const rows = await db.run(null, [
          {
            text: "select pagefold_purchase_refund_from_stripe($1, 'refunded', $2, true, $3, $4) as result",
            values: [paymentIntent, refundId, amount, eventId],
          },
        ]);
        return json(200, { received: true, result: rows[0]?.[0]?.result ?? null }, cors);
      }
      return json(200, { received: true }, cors);
    }
    if (type === "charge.dispute.created") {
      const paymentIntent = asString(object.payment_intent);
      if (paymentIntent) {
        await db.run(null, [
          {
            text: "select pagefold_purchase_refund_from_stripe($1, 'disputed', $2, true, null, $3) as result",
            values: [paymentIntent, asString(object.id) || eventId, eventId],
          },
        ]);
      }
      return json(200, { received: true }, cors);
    }
    if (type === "charge.dispute.closed") {
      const paymentIntent = asString(object.payment_intent);
      const outcome = asString(object.status) === "won" ? "won" : "lost";
      if (paymentIntent) {
        const rows = await db.run(null, [
          {
            text: "select pagefold_purchase_dispute_close_from_stripe($1, $2, $3, $4) as result",
            values: [paymentIntent, outcome, asString(object.id), eventId],
          },
        ]);
        return json(200, { received: true, result: rows[0]?.[0]?.result ?? null }, cors);
      }
      return json(200, { received: true }, cors);
    }
    return json(200, { received: true, ignored: type || "unknown" }, cors);
  } catch (error) {
    const failure = asDbError(error);
    console.error("pagefold stripe webhook:", failure.code, failure.message);
    return json(500, { error: "The Stripe webhook could not be recorded." }, cors);
  }
}
