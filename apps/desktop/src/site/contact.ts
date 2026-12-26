// The Contact page: one form with two ways to send it, and the real ways to
// reach the developer.
//
// The visitor picks "Send by email" or "Send by Telegram". Both use the same
// fields, and the message goes through the chosen method only. When Telegram
// is not set up on the Worker, that option is hidden and a clear line says so;
// email keeps working.

import "./contact-methods.css";
import { trackEvent } from "../analytics";
import {
  CONTACT_FIELDS,
  CONTACT_FORMSPREE,
  CONTACT_HONEYPOT,
  CONTACT_NOTE,
  CONTACT_ROWS,
  CONTACT_TELEGRAM_NOT_READY,
  contactTelegramReady,
  sendContactMessage,
  validateContact,
} from "../contact-form";
import type { ContactMethod } from "../contact-form";
import { SITE } from "./frame";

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

/// One field: a visible label above the box, never a placeholder alone.
function field(spec: (typeof CONTACT_FIELDS)[number]): { wrapper: HTMLElement; input: HTMLInputElement | HTMLTextAreaElement } {
  const wrapper = el("div", "form-field");
  const id = `contact-${spec.name}`;
  const label = el("label", "form-label", spec.label);
  label.htmlFor = id;
  const input =
    spec.type === "textarea" ? el("textarea", "form-input form-textarea") : el("input", "form-input");
  input.id = id;
  input.name = spec.name;
  input.required = spec.required !== false;
  if (spec.maxLength) {
    input.maxLength = spec.maxLength;
  }
  if (input instanceof HTMLInputElement) {
    input.type = spec.type;
    input.autocomplete =
      spec.name === "name" ? "name" : spec.name === "email" ? "email" : "off";
  } else {
    input.rows = 6;
  }
  wrapper.append(label, input);
  if (spec.hint) {
    wrapper.append(el("p", "form-hint", spec.hint));
  }
  return { wrapper, input };
}

export function contactPage(): HTMLElement {
  const page = el("main", "site-main");
  page.id = "main";

  const head = el("div", "page-intro");
  head.append(
    el("h1", "page-title", "Contact"),
    el(
      "p",
      "page-lead",
      "A question about Lumcroft, a book that will not open, or a rights problem with the store: choose email or Telegram and write. You will get an answer.",
    ),
  );
  page.append(head);

  const layout = el("div", "contact-layout");

  const card = el("div", "site-card contact-card");
  let method: ContactMethod = "email";

  const methods = el("div", "contact-methods");
  methods.setAttribute("role", "radiogroup");
  methods.setAttribute("aria-label", "How to send your message");
  const choices = new Map<ContactMethod, HTMLButtonElement>();
  for (const option of [
    { value: "email" as const, label: "Send by email" },
    { value: "telegram" as const, label: "Send by Telegram" },
  ]) {
    const choice = el("button", "contact-method", option.label);
    choice.type = "button";
    choice.setAttribute("role", "radio");
    choice.setAttribute("aria-checked", String(option.value === method));
    if (option.value === method) {
      choice.classList.add("is-active");
    }
    choice.addEventListener("click", () => {
      if (choice.getAttribute("aria-disabled") === "true") {
        return;
      }
      select(option.value);
    });
    choices.set(option.value, choice);
    methods.append(choice);
  }
  const telegramNote = el("p", "form-hint contact-method-note", CONTACT_TELEGRAM_NOT_READY);
  telegramNote.hidden = true;
  card.append(methods, telegramNote);

  const form = el("form", "contact-form");
  form.noValidate = true;
  form.action = CONTACT_FORMSPREE;
  form.method = "POST";
  const controls = new Map<string, HTMLInputElement | HTMLTextAreaElement>();
  for (const spec of CONTACT_FIELDS) {
    const item = field(spec);
    controls.set(spec.name, item.input);
    item.input.addEventListener("input", () => item.input.removeAttribute("aria-invalid"));
    form.append(item.wrapper);
  }
  // The honeypot: off screen and skipped by people, filled by bots.
  const trap = el("div", "contact-trap");
  trap.setAttribute("aria-hidden", "true");
  const trapLabel = el("label", undefined, "Leave this field empty");
  trapLabel.htmlFor = "contact-website";
  const trapInput = el("input");
  trapInput.id = "contact-website";
  trapInput.name = CONTACT_HONEYPOT;
  trapInput.type = "text";
  trapInput.tabIndex = -1;
  trapInput.autocomplete = "off";
  trap.append(trapLabel, trapInput);
  form.append(trap);

  const status = el("p", "form-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const submit = el("button", "site-button site-button-large", "Send message");
  submit.type = "submit";
  form.append(status, submit);
  card.append(form);

  function select(next: ContactMethod): void {
    method = next;
    for (const [value, choice] of choices) {
      const active = value === next;
      choice.classList.toggle("is-active", active);
      choice.setAttribute("aria-checked", String(active));
    }
    status.textContent = "";
    status.classList.remove("is-error", "is-done");
  }

  let sending = false;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (sending) {
      return;
    }
    const data = new FormData(form);
    const body: Record<string, string> = {};
    for (const [name, value] of data.entries()) {
      body[name] = String(value).trim();
    }
    const problem = validateContact(body);
    if (problem) {
      for (const control of controls.values()) {
        control.removeAttribute("aria-invalid");
      }
      const control = controls.get(problem.field);
      if (control) {
        control.setAttribute("aria-invalid", "true");
        control.focus();
      }
      status.classList.remove("is-done");
      status.classList.add("is-error");
      status.textContent = problem.message;
      return;
    }
    for (const control of controls.values()) {
      control.removeAttribute("aria-invalid");
    }
    sending = true;
    submit.disabled = true;
    submit.textContent = "Sending...";
    status.textContent = "";
    status.classList.remove("is-error", "is-done");
    const chosen = method;
    void sendContactMessage(body, chosen)
      .then(() => {
        trackEvent("contact_form_submit");
        form.reset();
        status.classList.add("is-done");
        status.textContent =
          chosen === "telegram"
            ? "Thanks, your message was sent to Artem on Telegram."
            : "Thanks, your message is on its way.";
        status.dataset.answer = "ok";
      })
      .catch((failure: unknown) => {
        status.classList.add("is-error");
        status.textContent =
          failure instanceof Error
            ? `The message did not send: ${failure.message}`
            : "The message did not send. Try again, or write to the email address beside the form.";
      })
      .finally(() => {
        sending = false;
        submit.disabled = false;
        submit.textContent = "Send message";
      });
  });

  // The Telegram option appears only when the Worker says it is set up.
  void contactTelegramReady().then((ready) => {
    if (ready) {
      return;
    }
    const telegramChoice = choices.get("telegram");
    if (telegramChoice) {
      telegramChoice.hidden = true;
      telegramChoice.setAttribute("aria-disabled", "true");
    }
    telegramNote.hidden = false;
    if (method === "telegram") {
      select("email");
    }
  });

  const details = el("aside", "contact-details");
  details.append(el("h2", "contact-title", "Other ways to reach me"));
  for (const row of CONTACT_ROWS) {
    const line = el("div", "detail-row");
    line.append(el("span", "detail-label", row.label));
    if (row.href) {
      const link = el("a", "detail-value", row.text);
      link.href = row.href;
      if (row.outside) {
        link.target = "_blank";
        link.rel = "noreferrer";
      }
      line.append(link);
    } else {
      line.append(el("span", "detail-value", row.text));
    }
    details.append(line);
  }
  details.append(el("p", "detail-note", CONTACT_NOTE));
  const about = el("a", "detail-about", "About the developer");
  about.href = SITE.developer;
  details.append(about);

  layout.append(card, details);
  page.append(layout);
  return page;
}
