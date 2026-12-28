// P2 revenue routes: the live ledger earnings, closed statements, manual
// payouts, admin refunds and the admin ledger view, plus the separate
// simulated money environment.
//
// The live routes read only environment = 'live' rows. The simulated routes
// are off unless PAYMENTS_MODE=simulated, never call Stripe, and write only
// environment = 'simulated' rows. Every simulated answer carries the label
// "Simulated — no real money".

import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";
import {
  ADMIN_ONLY,
  PUBLISHER_ONLY,
  BodyError,
  cleanDay,
  cleanText,
  databaseStatus,
  json,
  parseRow,
  readObject,
} from "./publisher-core.ts";
import type { PublisherEnv } from "./publisher-core.ts";
import { StripeError, refundStripePayment, stripeConfigured } from "./stripe.ts";

export const SIMULATION_LABEL = "Simulated — no real money";
export const PAYOUT_BLOCKER =
  "Real payouts are not open yet. Lumcroft needs Stripe Connect approval and author identity checks (KYC) before it can send money.";

/// True only when PAYMENTS_MODE is exactly "simulated". Never on by default.
export function simulatedMode(env: { PAYMENTS_MODE?: string }): boolean {
  return (env.PAYMENTS_MODE ?? "").trim().toLowerCase() === "simulated";
}

function decodePart(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function wholePence(value: unknown): number | null | "bad" {
  if (value === undefined || value === null || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(number) || number < 0) return "bad";
  return number;
}

function limitOf(url: URL): number {
  const raw = Number(url.searchParams.get("limit") ?? "100");
  if (!Number.isFinite(raw)) return 100;
  return Math.max(1, Math.min(Math.round(raw), 500));
}

function failureAnswer(error: unknown, cors: Record<string, string>): Response {
  if (error instanceof BodyError) return json(error.status, { error: error.message }, cors);
  if (error instanceof StripeError) return json(error.status, { error: error.message }, cors);
  const failure = asDbError(error);
  if (failure.code === "42501") {
    return json(403, { error: failure.message === "admin only" ? ADMIN_ONLY : PUBLISHER_ONLY }, cors);
  }
  if (failure.code === "P0002") {
    return json(404, { error: failure.message || "That record was not found." }, cors);
  }
  if (failure.code === "P0001") {
    return json(409, { error: failure.message }, cors);
  }
  if (failure.code === "22023" || failure.code === "22007") {
    return json(400, { error: failure.message }, cors);
  }
  return databaseStatus(error, cors);
}

/// Handle every P2 route. Returns null when the path is not a revenue route.
export async function handleRevenue(
  request: Request,
  path: string,
  env: PublisherEnv,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response | null> {
  const simPath = path === "/v1/sim" || path.startsWith("/v1/sim/");
  const knownLive =
    path === "/v1/publisher/earnings" ||
    path === "/v1/publisher/earnings/transactions" ||
    path === "/v1/publisher/statements" ||
    path === "/v1/admin/ledger" ||
    path === "/v1/admin/statements/close" ||
    path === "/v1/admin/statements" ||
    path === "/v1/admin/payouts" ||
    /^\/v1\/admin\/purchases\/[^/]+\/refund$/.test(path);
  if (!simPath && !knownLive) return null;

  // The simulator is never on by default. With the wrong mode the routes do
  // not exist at all.
  if (simPath && !simulatedMode(env)) {
    return json(404, { error: "There is no such address." }, cors);
  }
  if (!owner) {
    return json(401, { error: "Sign in first." }, cors);
  }

  const method = request.method;
  const url = new URL(request.url);
  try {
    // -----------------------------------------------------------------------
    // Simulated environment: separate rows, clear label, never calls Stripe
    // -----------------------------------------------------------------------
    if (simPath) {
      if (path === "/v1/sim/checkout" && method === "POST") {
        const body = await readObject(request, 64 * 1024);
        const bookId = cleanText(body.book_id, 120);
        if (!bookId) return json(400, { error: "Choose a book." }, cors);
        const rows = await db.run(owner, [
          { text: "select pagefold_sim_checkout_start($1) as checkout", values: [bookId] },
        ]);
        const checkout = parseRow(rows, 0, "checkout") ?? {};
        return json(200, { ...(checkout as object), label: SIMULATION_LABEL }, cors);
      }
      const simMatch = /^\/v1\/sim\/checkout\/([^/]+)\/(complete|refund)$/.exec(path);
      if (simMatch) {
        if (method !== "POST") {
          return json(405, { error: "Use POST for a simulated checkout step." }, cors);
        }
        const id = decodePart(simMatch[1] ?? "");
        if (id === null) return json(400, { error: "That simulated checkout id is not valid." }, cors);
        const action = simMatch[2] ?? "";
        const fn = action === "complete" ? "pagefold_sim_checkout_complete" : "pagefold_sim_refund";
        const rows = await db.run(owner, [
          { text: `select ${fn}($1) as result`, values: [id] },
        ]);
        const result = parseRow(rows, 0, "result") ?? {};
        return json(200, { ...(result as object), label: SIMULATION_LABEL }, cors);
      }
      if (path === "/v1/sim/summary") {
        if (method !== "GET") return json(405, { error: "The simulated summary is read with GET." }, cors);
        const publisherId = cleanText(url.searchParams.get("publisher_id") ?? "", 120);
        const rows = await db.run(owner, [
          { text: "select pagefold_sim_summary($1) as summary", values: [publisherId || null] },
        ]);
        const summary = parseRow(rows, 0, "summary") ?? {};
        return json(200, { ...(summary as object), label: SIMULATION_LABEL }, cors);
      }
      return json(404, { error: "There is no such simulated address." }, cors);
    }

    // -----------------------------------------------------------------------
    // Live earnings and statements for the publisher
    // -----------------------------------------------------------------------
    if (path === "/v1/publisher/earnings") {
      if (method !== "GET") return json(405, { error: "Earnings are read with GET." }, cors);
      const publisherId = cleanText(url.searchParams.get("publisher_id") ?? "", 120);
      const rows = await db.run(owner, [
        { text: "select pagefold_publisher_earnings($1) as earnings", values: [publisherId || null] },
      ]);
      const earnings = (parseRow(rows, 0, "earnings") as Record<string, unknown>) ?? {};
      return json(200, {
        ...earnings,
        payout_blocker: PAYOUT_BLOCKER,
        simulated_mode: simulatedMode(env),
        label: SIMULATION_LABEL,
      }, cors);
    }

    if (path === "/v1/publisher/earnings/transactions") {
      if (method !== "GET") return json(405, { error: "Transactions are read with GET." }, cors);
      const publisherId = cleanText(url.searchParams.get("publisher_id") ?? "", 120);
      const rows = await db.run(owner, [
        {
          text: "select pagefold_publisher_earnings_transactions($1, $2) as transactions",
          values: [limitOf(url), publisherId || null],
        },
      ]);
      return json(200, {
        environment: "live",
        simulated: false,
        transactions: (parseRow(rows, 0, "transactions") as unknown[]) ?? [],
      }, cors);
    }

    if (path === "/v1/publisher/statements") {
      if (method !== "GET") return json(405, { error: "Statements are read with GET." }, cors);
      const publisherId = cleanText(url.searchParams.get("publisher_id") ?? "", 120);
      const rows = await db.run(owner, [
        { text: "select pagefold_statement_list($1) as statements", values: [publisherId || null] },
      ]);
      return json(200, {
        statements: (parseRow(rows, 0, "statements") as unknown[]) ?? [],
      }, cors);
    }

    // -----------------------------------------------------------------------
    // Admin: ledger view, statement close, manual payouts and refunds
    // -----------------------------------------------------------------------
    if (path === "/v1/admin/ledger" && method === "GET") {
      const environment = cleanText(url.searchParams.get("environment") ?? "", 20).toLowerCase();
      if (environment && environment !== "live" && environment !== "simulated") {
        return json(400, { error: "The ledger environment is live or simulated." }, cors);
      }
      const rows = await db.run(owner, [
        {
          text: "select pagefold_admin_ledger_list($1, $2) as ledger",
          values: [limitOf(url), environment || null],
        },
      ]);
      return json(200, { ledger: (parseRow(rows, 0, "ledger") as unknown[]) ?? [] }, cors);
    }

    if (path === "/v1/admin/statements/close" && method === "POST") {
      const body = await readObject(request, 64 * 1024);
      const publisherId = cleanText(body.publisher_id, 120);
      const month = cleanText(body.month, 7);
      const environment = cleanText(body.environment, 20).toLowerCase() || "live";
      if (!publisherId) return json(400, { error: "Choose a publisher." }, cors);
      if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)) {
        return json(400, { error: "Choose the month as YYYY-MM." }, cors);
      }
      if (environment !== "live" && environment !== "simulated") {
        return json(400, { error: "The statement environment is live or simulated." }, cors);
      }
      const rows = await db.run(owner, [
        {
          text: "select pagefold_statement_close($1, $2, $3) as result",
          values: [publisherId, month, environment],
        },
      ]);
      return json(200, (parseRow(rows, 0, "result") as object) ?? {}, cors);
    }

    if (path === "/v1/admin/statements" && method === "GET") {
      const publisherId = cleanText(url.searchParams.get("publisher_id") ?? "", 120);
      const rows = await db.run(owner, [
        { text: "select pagefold_statement_list($1) as statements", values: [publisherId || null] },
      ]);
      return json(200, {
        statements: (parseRow(rows, 0, "statements") as unknown[]) ?? [],
      }, cors);
    }

    if (path === "/v1/admin/payouts" && method === "POST") {
      const body = await readObject(request, 64 * 1024);
      const publisherId = cleanText(body.publisher_id, 120);
      const month = cleanText(body.month, 7);
      const reference = cleanText(body.reference, 120);
      const paidOn = cleanDay(typeof body.paid_on === "string" ? body.paid_on : null);
      const amount = wholePence(body.amount_pence);
      if (!publisherId) return json(400, { error: "Choose a publisher." }, cors);
      if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)) {
        return json(400, { error: "Choose the month of the statement." }, cors);
      }
      if (!reference) return json(400, { error: "Give a payment reference." }, cors);
      if (amount === "bad") {
        return json(400, { error: "Give the payout in whole pence." }, cors);
      }
      const rows = await db.run(owner, [
        {
          text: "select pagefold_payout_post($1, $2, $3, $4::date, $5) as payout",
          values: [publisherId, month, reference, paidOn, amount],
        },
      ]);
      return json(200, {
        payout: parseRow(rows, 0, "payout"),
        environment: "live",
        simulated: false,
        payout_blocker: PAYOUT_BLOCKER,
      }, cors);
    }

    const refundMatch = /^\/v1\/admin\/purchases\/([^/]+)\/refund$/.exec(path);
    if (refundMatch && method === "POST") {
      const id = decodePart(refundMatch[1] ?? "");
      if (id === null) return json(400, { error: "That purchase id is not valid." }, cors);
      const body = await readObject(request, 64 * 1024);
      const note = cleanText(body.note, 500);
      const wanted = wholePence(body.amount_pence);
      if (wanted === "bad") {
        return json(400, { error: "Give the refund amount in whole pence." }, cors);
      }
      const foundRows = await db.run(owner, [
        { text: "select pagefold_admin_purchase_get($1) as purchase", values: [id] },
      ]);
      const purchase = parseRow(foundRows, 0, "purchase") as Record<string, unknown> | null;
      if (!purchase) return json(404, { error: "That purchase was not found." }, cors);
      if (purchase.status !== "paid") {
        return json(409, { error: "Only a paid purchase can be refunded." }, cors);
      }
      const total = Number(purchase.amount_pence ?? 0);
      const already = Number(purchase.refunded_pence ?? 0);
      const remaining = Math.max(0, total - already);
      if (remaining <= 0) return json(409, { error: "This purchase is already fully refunded." }, cors);
      const amount = wanted === null || wanted === 0 ? remaining : wanted;
      if (amount <= 0 || amount > remaining) {
        return json(400, { error: "The refund amount must be between 1 and the amount left." }, cors);
      }

      if (stripeConfigured(env)) {
        // Stripe is configured: the real Stripe refund must succeed first.
        // Nothing in the database changes when Stripe refuses or fails.
        const paymentIntent = typeof purchase.stripe_payment_intent_id === "string"
          ? purchase.stripe_payment_intent_id.trim()
          : "";
        if (!paymentIntent) {
          return json(409, {
            error: "This purchase has no Stripe payment reference, so Stripe cannot refund it.",
          }, cors);
        }
        let stripeRefundId = "";
        try {
          stripeRefundId = await refundStripePayment(
            env,
            paymentIntent,
            amount,
            `lumcroft-refund-${id}-${String(already)}-${String(amount)}`,
          );
        } catch (error) {
          if (error instanceof StripeError) {
            return json(error.status, { error: `Stripe refused the refund: ${error.message}` }, cors);
          }
          throw error;
        }
        const saved = await db.run(owner, [
          {
            text: "select pagefold_admin_refund_purchase_ledger($1, $2, $3, $4, false, null) as result",
            values: [id, note, stripeRefundId, amount],
          },
        ]);
        const result = (parseRow(saved, 0, "result") as Record<string, unknown>) ?? {};
        return json(200, {
          ...result,
          stripe_refund_id: stripeRefundId,
          simulated: false,
          environment: "live",
        }, cors);
      }

      // Stripe is not configured. The row is clearly marked as a simulation:
      // refund_simulated is true, the response says simulated, and the ledger
      // line is written in the simulated environment, never in live sums.
      const saved = await db.run(owner, [
        {
          text: "select pagefold_admin_refund_purchase_ledger($1, $2, null, $3, true, null) as result",
          values: [id, note, amount],
        },
      ]);
      const result = (parseRow(saved, 0, "result") as Record<string, unknown>) ?? {};
      return json(200, {
        ...result,
        stripe_refund_id: null,
        simulated: true,
        environment: "simulated",
        warning:
          "Stripe is not configured. This refund is a simulation: the purchase is marked refunded here, no real money moved, and the ledger line is simulated.",
      }, cors);
    }

    return null;
  } catch (error) {
    if (error instanceof StripeError) {
      return json(error.status, { error: error.message }, cors);
    }
    return failureAnswer(error, cors);
  }
}
