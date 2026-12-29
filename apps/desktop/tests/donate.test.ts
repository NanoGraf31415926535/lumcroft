// The Donate page helpers: pounds in and out, the checks a visitor sees, the
// Checkout request with a mocked Worker, and the page wiring (styles hidden
// until ready, the footer and Help links, the What's new entry).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DONATION_CHECKOUT,
  DONATION_MAX_PENCE,
  DONATION_MIN_PENCE,
  DONATION_PRESETS_PENCE,
  donationState,
  parsePoundsInput,
  poundsText,
  startDonationCheckout,
  validateDonation,
} from "../src/donate.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string): string => readFileSync(join(root, path), "utf8");

test("presets and custom pounds turn into whole pence", () => {
  assert.deepEqual([...DONATION_PRESETS_PENCE], [300, 500, 1000, 2500]);
  assert.equal(poundsText(300), "£3");
  assert.equal(poundsText(550), "£5.50");
  assert.equal(poundsText(100_000), "£1000");
  assert.equal(parsePoundsInput("5"), 500);
  assert.equal(parsePoundsInput(" 5.5 "), 550);
  assert.equal(parsePoundsInput("£5.50"), 550);
  assert.equal(parsePoundsInput("1,000"), 100_000);
  assert.equal(parsePoundsInput("0.99"), 99);
  for (const bad of ["", "abc", "5.555", "-5", "5.", ".5", "1e3", "5 pounds"]) {
    assert.equal(parsePoundsInput(bad), null, bad);
  }
});

test("the page refuses an amount outside the Worker limits before any call", () => {
  assert.equal(validateDonation(500, "one_time"), null);
  assert.equal(validateDonation(DONATION_MIN_PENCE, "monthly"), null);
  assert.equal(validateDonation(DONATION_MAX_PENCE, "monthly"), null);
  assert.equal(validateDonation(null, "one_time"), "Enter an amount in pounds, such as 5 or 5.50.");
  assert.equal(validateDonation(0, "one_time"), "Enter an amount in pounds, such as 5 or 5.50.");
  assert.match(String(validateDonation(99, "one_time")), /smallest donation is £1/);
  assert.match(String(validateDonation(100_001, "one_time")), /largest donation is £1000/);
  assert.equal(donationState("thank-you"), "thank-you");
  assert.equal(donationState("cancelled"), "cancelled");
  assert.equal(donationState("paid"), null);
  assert.equal(donationState(null), null);
});

test("the Checkout call posts the chosen pence and interval to the Worker route", async () => {
  const original = globalThis.fetch;
  const seen: { url: string; method: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body ? (JSON.parse(String(init.body)) as unknown) : null,
    });
    return Response.json({ url: "https://checkout.stripe.com/c/pay/cs_test" });
  }) as typeof fetch;
  try {
    const url = await startDonationCheckout(500, "monthly");
    assert.equal(url, "https://checkout.stripe.com/c/pay/cs_test");
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(seen, [
    {
      url: DONATION_CHECKOUT,
      method: "POST",
      body: { amount_pence: 500, interval: "monthly" },
    },
  ]);
  assert.equal(DONATION_CHECKOUT, "/api/v1/donations/checkout");
});

test("a refusal or a bad answer becomes a plain sentence for the page", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      Response.json({ error: "The smallest donation is £1." }, { status: 400 })) as typeof fetch;
    await assert.rejects(startDonationCheckout(100, "one_time"), /smallest donation is £1/);

    globalThis.fetch = (async () => Response.json({ url: "http://not-secure.example" })) as typeof fetch;
    await assert.rejects(startDonationCheckout(500, "one_time"), /did not return an address/);

    globalThis.fetch = (async () => {
      throw new TypeError("network down");
    }) as typeof fetch;
    await assert.rejects(startDonationCheckout(500, "one_time"), /could not be reached/);
  } finally {
    globalThis.fetch = original;
  }
});

test("the Donate page loads its own styles, waits for them, and links from the site", () => {
  const html = read("donate.html");
  assert.match(html, /<html lang="en" class="is-booting">/);
  assert.match(html, /html\.is-booting body\{visibility:hidden\}/);
  for (const sheet of [
    "/src/styles.css",
    "/src/shell.css",
    "/src/site/site.css",
    "/src/site/donate.css",
    "/src/leather.css",
    "/src/rtl.css",
  ]) {
    assert.ok(html.includes(`href="${sheet}"`), `donate.html loads ${sheet}`);
  }
  assert.ok(html.includes('src="/src/site/donate-page.ts"'));
  assert.doesNotMatch(html, /<select\b|type="number"/, "no native picker or number spinner");

  const source = read("src/site/donate-page.ts");
  assert.doesNotMatch(source, /\.innerHTML\b/, "the page renders with textContent");
  assert.doesNotMatch(source, /\balert\(|\bconfirm\(|\bprompt\(/, "the page uses no native dialogs");
  assert.match(source, /mountFrame\(\{ active: "donate"/);
  assert.match(source, /revealPage\(\)/);
  assert.match(source, /\/api\/v1\/donations\/checkout|startDonationCheckout/);

  const css = read("src/site/donate.css");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, "donate.css has no colour literals");

  assert.match(read("src/site/frame.ts"), /label: "Donate", href: SITE\.donate/);
  assert.match(read("src/app-footer.ts"), /label: "Donate", href: SITE\.donate/);
  assert.match(read("src/help-page.ts"), /SITE\.donate/);
  assert.match(read("src/site-info.ts"), /donate: "\/donate\.html"/);
  assert.match(read("vite.web.config.ts"), /donate: resolve\(root, "donate\.html"\)/);
  assert.match(read("public/sitemap.xml"), /https:\/\/lumcroft\.pages\.dev\/donate\.html/);

  const updates = JSON.parse(read("src/site/whats-new.json")) as {
    entries: { title: string; date: string }[];
  };
  assert.ok(
    updates.entries.some((entry) => entry.title === "Donate to Lumcroft" && entry.date === "2026-12-29"),
    "What's new has the donation entry",
  );
});
