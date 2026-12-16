// The contact form of Pagefold: one list of fields, the ways to reach the
// developer and the send call. The public Contact page and the Contact page
// inside the app both read this file, so the two forms cannot drift apart.
//
// Messages go to the same Formspree form as the portfolio site, so they land
// in the same inbox. The call sends JSON with `Accept: application/json`, so
// the page never reloads and the answer can be shown in place.

import { SITE } from "./site-info";

/// The form of the portfolio: the address that receives these messages.
export const CONTACT_FORMSPREE = "https://formspree.io/f/movlgnaa";

export interface ContactFieldSpec {
  label: string;
  name: string;
  type: "text" | "email" | "textarea";
  hint?: string;
}

export const CONTACT_FIELDS: ContactFieldSpec[] = [
  { label: "Your name", name: "name", type: "text" },
  { label: "Your email", name: "email", type: "email", hint: "So the answer can reach you." },
  { label: "Subject", name: "subject", type: "text" },
  { label: "Message", name: "message", type: "textarea" },
];

export interface ContactRow {
  label: string;
  text: string;
  href?: string;
  outside?: boolean;
}

export const CONTACT_ROWS: ContactRow[] = [
  { label: "Email", text: SITE.email, href: `mailto:${SITE.email}` },
  { label: "Phone", text: SITE.phone, href: `tel:${SITE.phone.replace(/\s+/g, "")}` },
  { label: "LinkedIn", text: "Artem Sakhniuk", href: SITE.linkedin, outside: true },
  { label: "GitHub", text: "NanoGraf31415926535", href: SITE.profile, outside: true },
];

export const CONTACT_NOTE =
  "Messages reach Artem Sakhniuk in London. Most get an answer within two days.";

export interface ContactProblem {
  field: "name" | "email" | "subject" | "message";
  message: string;
}

/// Check the form in the app's own words, without the browser's popup.
export function validateContact(body: Record<string, string>): ContactProblem | null {
  if (!(body.name ?? "").trim()) {
    return { field: "name", message: "Enter your name." };
  }
  const email = (body.email ?? "").trim();
  if (!email) {
    return { field: "email", message: "Enter your email address." };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { field: "email", message: "Enter an email address like you@example.com." };
  }
  if (!(body.subject ?? "").trim()) {
    return { field: "subject", message: "Enter a subject." };
  }
  if (!(body.message ?? "").trim()) {
    return { field: "message", message: "Enter your message." };
  }
  return null;
}

/// The sentence Formspree sends back, or a plain one when it sends none.
function said(answer: unknown): string | null {
  const errors = (answer as { errors?: { message?: string; field?: string }[] } | null)?.errors;
  const first = errors?.[0]?.message;
  return first && first.trim() ? first.trim() : null;
}

/// Send one message to the form inbox. Resolves on a successful answer.
export async function sendContactMessage(body: Record<string, string>): Promise<void> {
  let answer: Response;
  try {
    answer = await fetch(CONTACT_FORMSPREE, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Pagefold could not be reached. Check your connection and try again.");
  }
  const reply = (await answer.json().catch(() => null)) as unknown;
  if (!answer.ok) {
    throw new Error(said(reply) ?? `The form answered ${answer.status}. Try again in a moment.`);
  }
}
