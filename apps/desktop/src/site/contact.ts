// The Contact page: one form, and the real ways to reach the developer.
//
// The fields, the contact rows and the send call come from `contact-form.ts`,
// the same module the Contact page inside the app uses.

import {
  CONTACT_FIELDS,
  CONTACT_FORMSPREE,
  CONTACT_NOTE,
  CONTACT_ROWS,
  sendContactMessage,
  validateContact,
} from "../contact-form";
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
  input.required = true;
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
      "A question about Pagefold, a book that will not open, or a rights problem with the store: write and you will get an answer.",
    ),
  );
  page.append(head);

  const layout = el("div", "contact-layout");

  const card = el("div", "site-card contact-card");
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
    void sendContactMessage(body)
      .then(() => {
        form.reset();
        status.classList.add("is-done");
        status.textContent = "Thanks, your message is on its way.";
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
