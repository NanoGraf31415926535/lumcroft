// The Contact page: one form, and the real ways to reach the developer.
//
// The form posts to the same Formspree form as the portfolio site, so a
// message lands in the same inbox. It sends JSON with `Accept: application/
// json`, so the page never reloads and the answer can be shown in place.

import { SITE } from "./frame";

/// The form of the portfolio: the address that receives these messages.
const FORMSPREE = "https://formspree.io/f/movlgnaa";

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

interface Field {
  label: string;
  name: string;
  type: "text" | "email" | "textarea";
  hint?: string;
}

const FIELDS: Field[] = [
  { label: "Your name", name: "name", type: "text" },
  { label: "Your email", name: "email", type: "email", hint: "So the answer can reach you." },
  { label: "Subject", name: "subject", type: "text" },
  { label: "Message", name: "message", type: "textarea" },
];

/// One field: a visible label above the box, never a placeholder alone.
function field(spec: Field): { wrapper: HTMLElement; input: HTMLInputElement | HTMLTextAreaElement } {
  const wrapper = el("div", "form-field");
  const id = `contact-${spec.name}`;
  const label = el("label", "form-label", spec.label);
  label.htmlFor = id;
  const input =
    spec.type === "textarea" ? el("textarea", "form-input form-textarea") : el("input", "form-input");
  input.id = id;
  input.name = spec.name;
  input.required = true;
  if (input instanceof HTMLInputElement) {
    input.type = spec.type;
    input.autocomplete =
      spec.name === "name" ? "name" : spec.name === "email" ? "email" : spec.name === "subject" ? "off" : "off";
  } else {
    input.rows = 6;
  }
  wrapper.append(label, input);
  if (spec.hint) {
    wrapper.append(el("p", "form-hint", spec.hint));
  }
  return { wrapper, input };
}

/// The sentence Formspree sends back, or a plain one when it sends none.
function said(answer: unknown): string | null {
  const errors = (answer as { errors?: { message?: string; field?: string }[] } | null)?.errors;
  const first = errors?.[0]?.message;
  return first && first.trim() ? first.trim() : null;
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
      "A question about Pagefold, a book that will not open, or a rights problem with the store: write and you will get an answer.",
    ),
  );
  page.append(head);

  const layout = el("div", "contact-layout");

  const card = el("div", "site-card contact-card");
  const form = el("form", "contact-form");
  form.noValidate = false;
  form.action = FORMSPREE;
  form.method = "POST";
  const fields = FIELDS.map(field);
  for (const one of fields) {
    form.append(one.wrapper);
  }
  const status = el("p", "form-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const submit = el("button", "site-button site-button-large", "Send message");
  submit.type = "submit";
  form.append(status, submit);
  card.append(form);

  let sending = false;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (sending) {
      return;
    }
    if (!form.reportValidity()) {
      return;
    }
    const data = new FormData(form);
    const body: Record<string, string> = {};
    for (const [name, value] of data.entries()) {
      body[name] = String(value);
    }
    sending = true;
    submit.disabled = true;
    submit.textContent = "Sending...";
    status.textContent = "";
    status.classList.remove("is-error", "is-done");
    void fetch(FORMSPREE, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    })
      .then(async (answer) => {
        const reply = (await answer.json().catch(() => null)) as unknown;
        if (!answer.ok) {
          throw new Error(
            said(reply) ?? `Formspree answered ${answer.status}. Try again in a moment.`,
          );
        }
        form.reset();
        status.classList.add("is-done");
        status.textContent = `Thanks, your message is on its way. Formspree answered ${answer.status}.`;
        status.dataset.answer = String(answer.status);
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

  const details = el("aside", "contact-details");
  details.append(el("h2", "contact-title", "Other ways to reach me"));
  const rows: { label: string; text: string; href?: string; outside?: boolean }[] = [
    { label: "Email", text: SITE.email, href: `mailto:${SITE.email}` },
    { label: "Phone", text: SITE.phone, href: `tel:${SITE.phone.replace(/\s+/g, "")}` },
    { label: "LinkedIn", text: "Artem Sakhniuk", href: SITE.linkedin, outside: true },
    { label: "GitHub", text: "NanoGraf31415926535", href: SITE.profile, outside: true },
  ];
  for (const row of rows) {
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
  details.append(el("p", "detail-note", "Messages reach Artem Sakhniuk in London. Most get an answer within two days."));
  const about = el("a", "detail-about", "About the developer");
  about.href = SITE.developer;
  details.append(about);

  layout.append(card, details);
  page.append(layout);
  return page;
}
