// Contact inside the app: the same form and the same ways to reach the
// developer as the public Contact page, in the app's own look.
//
// The fields, the rows and the send call come from `contact-form.ts`, so the
// two pages cannot drift apart.

import "../contact.css";
import { trackEvent } from "../analytics";
import {
  CONTACT_FIELDS,
  CONTACT_FORMSPREE,
  CONTACT_NOTE,
  CONTACT_ROWS,
  sendContactMessage,
  validateContact,
} from "../contact-form";
import { button } from "../controls";
import { icon, ICON_SIZE } from "../icons";
import { SITE } from "../site-info";
import { element } from "./mod";

/// One field in the app's control kit: a visible label above the box, never a
/// placeholder alone.
function field(spec: (typeof CONTACT_FIELDS)[number]): {
  wrapper: HTMLElement;
  control: HTMLInputElement | HTMLTextAreaElement;
} {
  const wrapper = element("div", "ctl-field");
  const id = `app-contact-${spec.name}`;
  const label = element("label", "ctl-field-label", spec.label);
  label.htmlFor = id;
  let input: HTMLInputElement | HTMLTextAreaElement;
  if (spec.type === "textarea") {
    const area = element("textarea", "ctl-input contact-app-message");
    area.rows = 6;
    input = area;
  } else {
    const one = element("input", "ctl-input");
    one.type = spec.type;
    one.autocomplete = spec.name === "name" ? "name" : spec.name === "email" ? "email" : "off";
    input = one;
  }
  input.id = id;
  input.name = spec.name;
  input.required = spec.required !== false;
  if (spec.maxLength) {
    input.maxLength = spec.maxLength;
  }
  wrapper.append(label, input);
  if (spec.hint) {
    wrapper.append(element("p", "contact-app-hint", spec.hint));
  }
  return { wrapper, control: input };
}

export function contactPage(): HTMLElement {
  const page = element("div", "page contact-app");

  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const title = element("div", "title-row");
  title.append(icon("mail", { size: ICON_SIZE.header, className: "page-icon" }));
  title.append(element("h1", "greeting", "Contact"));
  words.append(
    title,
    element(
      "p",
      "subtle",
      "A question about Lumcroft, a book that will not open, or a rights problem with the store: write and you will get an answer.",
    ),
  );
  head.append(words);
  page.append(head);

  const layout = element("div", "contact-app-layout");

  const card = element("section", "contact-app-card");
  card.setAttribute("aria-label", "Contact form");
  const form = element("form", "contact-app-form");
  form.noValidate = true;
  form.action = CONTACT_FORMSPREE;
  form.method = "POST";
  const controls = new Map<string, HTMLInputElement | HTMLTextAreaElement>();
  for (const spec of CONTACT_FIELDS) {
    const item = field(spec);
    controls.set(spec.name, item.control);
    item.control.addEventListener("input", () => item.control.removeAttribute("aria-invalid"));
    form.append(item.wrapper);
  }
  const status = element("p", "contact-app-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const submit = button("Send message", {
    type: "submit",
    tone: "primary",
    className: "contact-app-send",
  });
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
        trackEvent("contact_form_submit");
        form.reset();
        status.classList.add("is-done");
        status.textContent = "Thanks, your message is on its way.";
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

  const details = element("aside", "contact-app-details");
  details.append(element("h2", "contact-app-details-title", "Other ways to reach me"));
  for (const row of CONTACT_ROWS) {
    const line = element("div", "contact-app-row");
    line.append(element("span", "contact-app-label", row.label));
    if (row.href) {
      const link = element("a", "contact-app-value", row.text);
      link.href = row.href;
      if (row.outside) {
        link.target = "_blank";
        link.rel = "noreferrer";
      }
      line.append(link);
    } else {
      line.append(element("span", "contact-app-value", row.text));
    }
    details.append(line);
  }
  details.append(element("p", "contact-app-note", CONTACT_NOTE));
  const about = element("a", "contact-app-about", "About the developer");
  about.href = SITE.developer;
  about.target = "_blank";
  about.rel = "noreferrer";
  details.append(about);

  layout.append(card, details);
  page.append(layout);
  return page;
}
