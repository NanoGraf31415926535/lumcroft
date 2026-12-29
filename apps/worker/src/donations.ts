// Donations to Lumcroft through Stripe Checkout.
//
// Anyone may donate without an account. The amount is checked here in whole
// pence, and the Checkout Session is built from that checked amount with
// `price_data`, so no Stripe product has to be made by hand. The session is a
// one-time payment or a monthly subscription in GBP.
//
// A donation is a gift, not a sale. It never touches the purchase tables, the
// 50/50 ledger or publisher earnings. The only record outside Stripe is one
// row in `lumcroft_donations`, written by the signed webhook.

import type { Db } from "./db.ts";
import { readTextCapped } from "./http.ts";
import { allowDaily, allowVisitor, positive } from "./limits.ts";
import type { LimitEnv } from "./limits.ts";
import { StripeError, stripeConfigured, stripeRequest } from "./stripe.ts";
import type { StripeEnv } from "./stripe.ts";

/// The smallest donation: £1.
export const DONATION_MIN_PENCE = 100;
/// The largest donation: £1,000.
export const DONATION_MAX_PENCE = 100_000;
/// The preset amounts the page offers: £3, £5, £10 and £25.
export const DONATION_PRESETS_PENCE = [300, 500, 1000, 2500] as const;
/// The two allowed intervals.
export type DonationInterval = "one_time" | "monthly";
/// The site that receives the visitor back after Checkout, when the Worker
/// has no allowed origin in its variables.
const DEFAULT_SITE_ORIGIN = "https://lumcroft.pages.dev";
const MAX_BODY_BYTES = 4096;
const DEFAULT_RATE_PER_MINUTE = 5;
const DEFAULT_RATE_PER_HOUR = 20;
const DEFAULT_DAILY_CAP = 200;

export const DONATIONS_NOT_SET_UP =
  "Donations are not set up yet. Lumcroft needs the Stripe secret key before a donation can be taken.";

export interface DonationEnv extends StripeEnv, LimitEnv {
  /// Most donation checkouts one visitor may start in a minute. Default 5.
  DONATION_RATE_PER_MINUTE?: string;
  /// Most donation checkouts one visitor may start in an hour. Default 20.
  DONATION_RATE_PER_HOUR?: string;
  /// Most donation checkouts every visitor together may start in a day.
  /// Default 200.
  DONATION_DAILY_CAP?: string;
}

export type DonationInput =
  | { ok: true; amountPence: number; interval: DonationInterval }
  | { ok: false; error: string };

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

/// Read and check the donation request. The amount must be a whole number of
/// pence chosen by this Worker; a string, a fraction or an out of range number
/// is refused. The interval defaults to one time.
export function parseDonationInput(body: unknown): DonationInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "The donation could not be read. Try again." };
  }
  const record = body as Record<string, unknown>;
  const rawInterval = record.interval === undefined ? "one_time" : record.interval;
  if (rawInterval !== "one_time" && rawInterval !== "monthly") {
    return { ok: false, error: "Choose a one time or a monthly donation." };
  }
  const amount = record.amount_pence;
  if (typeof amount !== "number" || !Number.isInteger(amount)) {
    return { ok: false, error: "Choose an amount in whole pence." };
  }
  if (amount < DONATION_MIN_PENCE) {
    return { ok: false, error: "The smallest donation is £1." };
  }
  if (amount > DONATION_MAX_PENCE) {
    return { ok: false, error: "The largest donation is £1,000." };
  }
  return { ok: true, amountPence: amount, interval: rawInterval };
}

/// The origin of the site, from the Worker variables only. The request never
/// chooses where a visitor returns, so Checkout cannot become an open redirect.
export function donationSiteOrigin(env: DonationEnv): string {
  const first = (env.PAGEFOLD_ALLOWED_ORIGIN ?? "").split(",")[0]?.trim() ?? "";
  try {
    const url = new URL(first);
    if (url.protocol === "https:" || url.protocol === "http:") {
      return url.origin.replace(/\/+$/, "");
    }
  } catch {
    // An empty or bad value falls back to the public site.
  }
  return DEFAULT_SITE_ORIGIN;
}

/// Make one Checkout Session in GBP for one donation. `price_data` carries the
/// amount, so nothing has to exist in the Stripe dashboard first. Metadata
/// marks the session as a donation and holds nothing sensitive.
export async function createDonationCheckout(
  env: DonationEnv,
  options: { amountPence: number; interval: DonationInterval },
): Promise<{ url: string }> {
  const origin = donationSiteOrigin(env);
  const success = `${origin}/donate.html?donation=thank-you`;
  const cancel = `${origin}/donate.html?donation=cancelled`;
  const metadata = { kind: "donation", interval: options.interval };
  const priceData: Record<string, unknown> = {
    currency: "gbp",
    unit_amount: options.amountPence,
    product_data: {
      name: "Donation to Lumcroft",
      description: "A gift to help develop the Lumcroft app.",
    },
  };
  const params: Record<string, unknown> = {
    mode: options.interval === "monthly" ? "subscription" : "payment",
    line_items: [{ quantity: 1, price_data: priceData }],
    success_url: success,
    cancel_url: cancel,
    metadata,
    allow_promotion_codes: false,
  };
  if (options.interval === "monthly") {
    priceData.recurring = { interval: "month" };
    params.subscription_data = { metadata };
  } else {
    params.payment_intent_data = { metadata };
  }
  const session = await stripeRequest<{ id?: string; url?: string }>(
    "POST",
    "/checkout/sessions",
    env,
    params,
    `lumcroft-donation-${crypto.randomUUID()}`,
  );
  if (typeof session.url !== "string" || !/^https:\/\//i.test(session.url)) {
    throw new StripeError(502, "Stripe did not return a checkout address.");
  }
  return { url: session.url };
}

/// Handle `POST /v1/donations/checkout`. Returns null for any other path.
export async function handleDonations(
  request: Request,
  path: string,
  env: DonationEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response | null> {
  if (path !== "/v1/donations/checkout") {
    return null;
  }
  if (request.method !== "POST") {
    return json(405, { error: "Start a donation with POST." }, cors);
  }
  if (!stripeConfigured(env)) {
    return json(503, { error: DONATIONS_NOT_SET_UP }, cors);
  }

  const raw = await readTextCapped(request, MAX_BODY_BYTES, "The donation request is too large.");
  if (!raw.ok) {
    return json(raw.status, { error: raw.detail }, cors);
  }
  let body: unknown = null;
  try {
    body = raw.text ? (JSON.parse(raw.text) as unknown) : null;
  } catch {
    body = null;
  }
  const parsed = parseDonationInput(body);
  if (!parsed.ok) {
    return json(400, { error: parsed.error }, cors);
  }

  if (
    !(await allowVisitor(
      request,
      env,
      "donation",
      positive(env.DONATION_RATE_PER_MINUTE, DEFAULT_RATE_PER_MINUTE),
      positive(env.DONATION_RATE_PER_HOUR, DEFAULT_RATE_PER_HOUR),
      open,
    ))
  ) {
    return json(429, { error: "Too many donation attempts. Try again in a few minutes." }, cors);
  }
  if (!(await allowDaily("donation", positive(env.DONATION_DAILY_CAP, DEFAULT_DAILY_CAP), open))) {
    return json(429, { error: "The donation page has reached its limit for today. Try again tomorrow." }, cors);
  }

  try {
    const session = await createDonationCheckout(env, {
      amountPence: parsed.amountPence,
      interval: parsed.interval,
    });
    return json(200, { url: session.url }, cors);
  } catch (error) {
    if (error instanceof StripeError) {
      console.error("pagefold donation stripe:", error.status);
      const message = error.status === 503 ? DONATIONS_NOT_SET_UP : "The payment page could not be opened. Try again in a moment.";
      return json(error.status, { error: message }, cors);
    }
    console.error("pagefold donation:", error instanceof Error ? error.message : "unknown error");
    return json(502, { error: "The payment page could not be opened. Try again in a moment." }, cors);
  }
}
