// The Donate page: a short honest message, preset amounts and a custom amount,
// one time or monthly, then Stripe Checkout. No account is needed.
//
// The page and the What's new page draw the same site frame, and the page uses
// the same cards, buttons and fields as Contact. The Worker checks the amount
// again before Stripe sees it.

import {
  DONATION_MAX_PENCE,
  DONATION_MIN_PENCE,
  DONATION_PRESETS_PENCE,
  donationState,
  parsePoundsInput,
  poundsText,
  startDonationCheckout,
  validateDonation,
} from "../donate";
import type { DonationInterval } from "../donate";
import { initLanguage } from "../i18n";
import { revealPage } from "../page-ready";
import { mountFrame, SITE } from "./frame";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function intro(): HTMLElement {
  const head = el("div", "page-intro");
  head.append(
    el("h1", "page-title", "Support Lumcroft"),
    el(
      "p",
      "page-lead",
      "Lumcroft is a one-person project by Artem Sakhniuk in London. Your donation helps develop the app further: new formats, a better reader and fewer bugs. Thank you.",
    ),
  );
  return head;
}

function aside(): HTMLElement {
  const box = el("aside", "site-card donate-aside");
  box.setAttribute("aria-label", "About donations");
  box.append(el("h2", "donate-aside-title", "Where your money goes"));
  for (const line of [
    "A donation pays for the time and tools that develop the app further. It is a gift, not a purchase, and it does not unlock any book.",
    "Donations are separate from book sales and publisher earnings. No donation counts as book revenue.",
    "Payments are handled by Stripe in pounds sterling. Lumcroft never sees your card details. Apple Pay and Google Pay appear where Stripe supports them.",
  ]) {
    box.append(el("p", "donate-aside-line", line));
  }
  const contact = el("p", "donate-aside-note");
  const link = el("a", undefined, "Questions? Write to the developer");
  link.href = SITE.contact;
  contact.append(link);
  box.append(contact);
  return box;
}

function thanksCard(): HTMLElement {
  const card = el("div", "site-card donate-card donate-thanks");
  card.append(
    el("p", "donate-kicker", "Thank you"),
    el("h2", "donate-thanks-title", "Your donation helps Lumcroft grow."),
    el(
      "p",
      "donate-thanks-line",
      "Thank you for supporting a one-person project. Your gift helps develop the app further.",
    ),
  );
  const actions = el("div", "hero-actions");
  const home = el("a", "site-button site-button-large", "Back to Lumcroft");
  home.href = "/";
  const again = el("a", "site-button quiet", "Make another donation");
  again.href = SITE.donate;
  actions.append(home, again);
  card.append(actions);
  return card;
}

function donateCard(): HTMLElement {
  const card = el("div", "site-card donate-card");
  const form = el("form", "donate-form");
  form.noValidate = true;
  form.method = "POST";
  form.action = SITE.donate;

  let selectedPreset: number | null = 500;
  let interval: DonationInterval = "one_time";

  // Amount: preset buttons, then a field for any other amount.
  const amountGroup = el("div", "donate-group");
  const amountLabel = el("h2", "donate-label", "Amount");
  amountLabel.id = "donate-amount-label";
  const choices = el("div", "donate-choices");
  choices.setAttribute("role", "radiogroup");
  choices.setAttribute("aria-labelledby", amountLabel.id);
  const presetButtons = new Map<number, HTMLButtonElement>();
  for (const pence of DONATION_PRESETS_PENCE) {
    const button = el("button", "donate-choice", poundsText(pence));
    button.type = "button";
    button.setAttribute("role", "radio");
    button.addEventListener("click", () => {
      selectedPreset = pence;
      customInput.value = "";
      customInput.removeAttribute("aria-invalid");
      update();
    });
    presetButtons.set(pence, button);
    choices.append(button);
  }

  const customField = el("div", "donate-custom");
  const customLabel = el("label", "donate-sublabel", "Or enter another amount in pounds");
  customLabel.htmlFor = "donate-custom";
  const customInput = el("input", "form-input donate-input");
  customInput.id = "donate-custom";
  customInput.name = "custom_amount";
  customInput.type = "text";
  customInput.inputMode = "decimal";
  customInput.autocomplete = "off";
  customInput.placeholder = "5.50";
  customInput.setAttribute("aria-describedby", "donate-custom-hint");
  customInput.addEventListener("input", () => {
    customInput.removeAttribute("aria-invalid");
    update();
  });
  const customHint = el(
    "p",
    "form-hint",
    `From ${poundsText(DONATION_MIN_PENCE)} to ${poundsText(DONATION_MAX_PENCE)}. Type pounds, such as 5 or 5.50.`,
  );
  customHint.id = "donate-custom-hint";
  customField.append(customLabel, customInput, customHint);
  amountGroup.append(amountLabel, choices, customField);

  // Interval: one time or each month.
  const intervalGroup = el("div", "donate-group");
  const intervalLabel = el("h2", "donate-label", "How often");
  intervalLabel.id = "donate-interval-label";
  const intervals = el("div", "donate-choices donate-intervals");
  intervals.setAttribute("role", "radiogroup");
  intervals.setAttribute("aria-labelledby", intervalLabel.id);
  const intervalButtons = new Map<DonationInterval, HTMLButtonElement>();
  for (const option of [
    { value: "one_time" as const, label: "One time" },
    { value: "monthly" as const, label: "Monthly" },
  ]) {
    const button = el("button", "donate-choice", option.label);
    button.type = "button";
    button.setAttribute("role", "radio");
    button.addEventListener("click", () => {
      interval = option.value;
      update();
    });
    intervalButtons.set(option.value, button);
    intervals.append(button);
  }
  intervalGroup.append(intervalLabel, intervals);

  const summary = el("p", "donate-summary");
  summary.setAttribute("role", "status");
  summary.setAttribute("aria-live", "polite");

  const status = el("p", "form-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const submit = el("button", "site-button site-button-large donate-submit", "Continue to payment");
  submit.type = "submit";

  form.append(amountGroup, intervalGroup, summary, status, submit);

  const hint = el(
    "p",
    "form-hint donate-hint",
    "You will finish the payment on Stripe's secure page. Lumcroft does not see your card details.",
  );
  card.append(form, hint);

  function amountPence(): number | null {
    if (customInput.value.trim() !== "") {
      return parsePoundsInput(customInput.value);
    }
    return selectedPreset;
  }

  function update(): void {
    const usingCustom = customInput.value.trim() !== "";
    for (const [pence, button] of presetButtons) {
      const active = !usingCustom && pence === selectedPreset;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-checked", String(active));
    }
    for (const [value, button] of intervalButtons) {
      const active = value === interval;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-checked", String(active));
    }
    const amount = amountPence();
    if (amount !== null && validateDonation(amount, interval) === null) {
      summary.textContent =
        interval === "monthly"
          ? `You will give ${poundsText(amount)} each month.`
          : `You will give ${poundsText(amount)} one time.`;
    } else {
      summary.textContent = `Choose an amount from ${poundsText(DONATION_MIN_PENCE)} to ${poundsText(DONATION_MAX_PENCE)}.`;
    }
  }

  let sending = false;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (sending) {
      return;
    }
    const amount = amountPence();
    const problem = validateDonation(amount, interval);
    if (problem !== null || amount === null) {
      customInput.setAttribute("aria-invalid", "true");
      status.textContent = problem ?? "Enter an amount in pounds, such as 5 or 5.50.";
      status.classList.remove("is-done");
      status.classList.add("is-error");
      return;
    }
    sending = true;
    submit.disabled = true;
    submit.textContent = "Opening payment...";
    status.textContent = "";
    status.classList.remove("is-error", "is-done");
    void startDonationCheckout(amount, interval)
      .then((url) => {
        window.location.assign(url);
      })
      .catch((error: unknown) => {
        sending = false;
        submit.disabled = false;
        submit.textContent = "Continue to payment";
        status.textContent =
          error instanceof Error && error.message
            ? error.message
            : "The payment page could not be opened. Try again in a moment.";
        status.classList.remove("is-done");
        status.classList.add("is-error");
      });
  });

  update();
  return card;
}

export function donatePage(state: "thank-you" | "cancelled" | null): HTMLElement {
  const page = el("main", "site-main donate-main");
  page.id = "main";
  page.append(intro());

  if (state === "cancelled") {
    const notice = el("p", "donate-notice", "Payment was cancelled. Nothing was charged.");
    notice.setAttribute("role", "status");
    page.append(notice);
  }

  const layout = el("div", "donate-layout");
  layout.append(state === "thank-you" ? thanksCard() : donateCard(), aside());
  page.append(layout);
  return page;
}

await initLanguage();

const root = document.querySelector<HTMLElement>("#site");
if (root) {
  document.body.classList.add("site-doc");
  mountFrame({ active: "donate", portal: false });
  const state = donationState(new URLSearchParams(window.location.search).get("donation"));
  root.append(donatePage(state));
  revealPage();
}
