// The contact form of Pagefold: one list of fields, the ways to reach the
// developer and the send calls. The public Contact page and the Contact page
// inside the app both read this file, so the two forms cannot drift apart.
//
// A message goes by email or by Telegram, whichever the visitor picks.
// Email goes to the same Formspree form as the portfolio site, so it lands in
// the same inbox. Telegram goes to the Pagefold Worker, which posts it to the
// developer's chat with the bot; the browser never sees the bot token.

import { SITE } from "./site-info";

/// The form of the portfolio: the address that receives email messages.
export const CONTACT_FORMSPREE = "https://formspree.io/f/movlgnaa";
/// The Worker route that posts a message to the developer's Telegram chat.
export const CONTACT_TELEGRAM = "/api/v1/contact/telegram";
/// The health answer that says if the Telegram option is set up.
export const CONTACT_HEALTH = "/api/health";
/// The longest message a visitor may send, in characters.
export const CONTACT_MESSAGE_LIMIT = 4000;
/// The hidden honeypot field. People never see it; bots fill it in.
export const CONTACT_HONEYPOT = "website";

export type ContactMethod = "email" | "telegram";

export interface ContactFieldSpec {
  label: string;
  name: string;
  type: "text" | "email" | "textarea";
  hint?: string;
  required?: boolean;
  maxLength?: number;
}

export const CONTACT_FIELDS: ContactFieldSpec[] = [
  { label: "Your name", name: "name", type: "text", required: true },
  {
    label: "Your email",
    name: "email",
    type: "email",
    hint: "Optional. Leave it empty if you do not need a reply.",
    required: false,
  },
  { label: "Message", name: "message", type: "textarea", required: true, maxLength: CONTACT_MESSAGE_LIMIT },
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
  "Messages reach Artem Sakhniuk in London. Choose email or Telegram. Most get an answer within two days.";

export const CONTACT_TELEGRAM_NOT_READY =
  "Telegram is not set up yet. Send your message by email instead.";

export interface ContactProblem {
  field: "name" | "email" | "message";
  message: string;
}

/// Check one message in the app's own words, without the browser's popup.
/// The email is optional; when it is given it must look like an address.
export function validateContact(body: Record<string, string>): ContactProblem | null {
  if (!(body.name ?? "").trim()) {
    return { field: "name", message: "Enter your name." };
  }
  const email = (body.email ?? "").trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { field: "email", message: "Enter an email address like you@example.com, or leave it empty." };
  }
  const message = (body.message ?? "").trim();
  if (!message) {
    return { field: "message", message: "Enter your message." };
  }
  if (message.length > CONTACT_MESSAGE_LIMIT) {
    return { field: "message", message: `Keep your message under ${CONTACT_MESSAGE_LIMIT} characters.` };
  }
  return null;
}

/// The sentence Formspree sends back, or a plain one when it sends none.
function said(answer: unknown): string | null {
  const errors = (answer as { errors?: { message?: string; field?: string }[] } | null)?.errors;
  const first = errors?.[0]?.message;
  return first && first.trim() ? first.trim() : null;
}

/// The sentence the Worker sends back with an error, or null.
function refusal(answer: unknown): string | null {
  const error = (answer as { error?: unknown } | null)?.error;
  return typeof error === "string" && error.trim() ? error.trim() : null;
}

/// Send one message to the form inbox. Resolves on a successful answer.
export async function sendContactEmail(body: Record<string, string>): Promise<void> {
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

/// Send one message to the developer's Telegram chat through the Worker.
/// Resolves on a successful answer.
export async function sendContactTelegram(body: Record<string, string>): Promise<void> {
  let answer: Response;
  try {
    answer = await fetch(CONTACT_TELEGRAM, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        name: (body.name ?? "").trim(),
        email: (body.email ?? "").trim(),
        message: (body.message ?? "").trim(),
        [CONTACT_HONEYPOT]: (body[CONTACT_HONEYPOT] ?? "").trim(),
      }),
    });
  } catch {
    throw new Error("Pagefold could not be reached. Check your connection and try again.");
  }
  const reply = (await answer.json().catch(() => null)) as unknown;
  if (!answer.ok) {
    throw new Error(refusal(reply) ?? `The form answered ${answer.status}. Try again in a moment.`);
  }
}

/// Send through the chosen method. Only that method is called.
export async function sendContactMessage(
  body: Record<string, string>,
  method: ContactMethod = "email",
): Promise<void> {
  if (method === "telegram") {
    return await sendContactTelegram(body);
  }
  return await sendContactEmail(body);
}

/// True when the Worker reports that Telegram is set up. A missing or failed
/// answer keeps the email option working and turns Telegram off.
export async function contactTelegramReady(): Promise<boolean> {
  try {
    const answer = await fetch(CONTACT_HEALTH, {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!answer.ok) {
      return false;
    }
    const reply = (await answer.json()) as { telegram?: unknown } | null;
    return reply?.telegram === "set";
  } catch {
    return false;
  }
}
