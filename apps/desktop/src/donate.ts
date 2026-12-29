// Donations to Lumcroft: the amounts the page offers, the checks it makes in
// the visitor's own words, and the call that starts Stripe Checkout.
//
// The page checks the amount so a visitor gets a clear sentence at once. The
// Worker checks it again and is the only side that decides what Stripe charges.

export const DONATION_MIN_PENCE = 100;
export const DONATION_MAX_PENCE = 100_000;
export const DONATION_PRESETS_PENCE = [300, 500, 1000, 2500] as const;
export type DonationInterval = "one_time" | "monthly";

/// The Worker route that creates one Checkout Session, reached through the
/// site's own /api proxy so no Worker address sits in the browser bundle.
export const DONATION_CHECKOUT = "/api/v1/donations/checkout";

/// A whole number of pence as pounds, with no pence when the amount is whole.
export function poundsText(pence: number): string {
  if (pence % 100 === 0) {
    return `£${String(pence / 100)}`;
  }
  return `£${(pence / 100).toFixed(2)}`;
}

/// Read pounds typed by a visitor as whole pence. Accepts "5", "5.5", "5.50"
/// and an optional pound sign. Anything else is null.
export function parsePoundsInput(value: string): number | null {
  const cleaned = value.trim().replace(/^£\s*/, "").replace(/,/g, "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }
  const found = Math.round(Number(cleaned) * 100);
  return Number.isFinite(found) ? found : null;
}

/// The plain sentence for a problem with an amount, or null when it is fine.
export function validateDonation(amountPence: number | null, interval: DonationInterval): string | null {
  if (interval !== "one_time" && interval !== "monthly") {
    return "Choose a one time or a monthly donation.";
  }
  if (amountPence === null || !Number.isInteger(amountPence) || amountPence <= 0) {
    return "Enter an amount in pounds, such as 5 or 5.50.";
  }
  if (amountPence < DONATION_MIN_PENCE) {
    return `The smallest donation is ${poundsText(DONATION_MIN_PENCE)}.`;
  }
  if (amountPence > DONATION_MAX_PENCE) {
    return `The largest donation is ${poundsText(DONATION_MAX_PENCE)}.`;
  }
  return null;
}

/// The page state named by the return address after Checkout.
export function donationState(value: string | null): "thank-you" | "cancelled" | null {
  return value === "thank-you" || value === "cancelled" ? value : null;
}

/// Ask the Worker for a Checkout address and return it. A refusal throws an
/// Error with a sentence the page can show as it is.
export async function startDonationCheckout(amountPence: number, interval: DonationInterval): Promise<string> {
  let answer: Response;
  try {
    answer = await fetch(DONATION_CHECKOUT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ amount_pence: amountPence, interval }),
    });
  } catch {
    throw new Error("Lumcroft could not be reached. Check your connection and try again.");
  }
  const reply = (await answer.json().catch(() => null)) as { url?: unknown; error?: unknown } | null;
  if (!answer.ok) {
    const sentence = typeof reply?.error === "string" ? reply.error.trim() : "";
    throw new Error(sentence || `The donation page answered ${String(answer.status)}. Try again in a moment.`);
  }
  const url = typeof reply?.url === "string" ? reply.url : "";
  if (!/^https:\/\//i.test(url)) {
    throw new Error("The payment page did not return an address. Try again in a moment.");
  }
  return url;
}
