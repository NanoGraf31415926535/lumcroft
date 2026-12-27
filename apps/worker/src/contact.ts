// The contact form on Telegram.
//
// A visitor sends a message from the Contact page, and this Worker posts it to
// the developer's Telegram chat with the bot. The chat id is a constant here:
// the request can never choose where the message goes. The bot token is a
// Worker secret and never leaves the server.

import type { Db } from "./db.ts";
import { allowDaily, allowVisitor, positive } from "./limits.ts";
import type { LimitEnv } from "./limits.ts";

/// The developer's chat with the bot. Fixed, never read from the request.
const TELEGRAM_CHAT_ID = 476960829;
/// The longest message a visitor may send, in characters.
export const CONTACT_MESSAGE_LIMIT = 4000;
/// The largest request body accepted, in bytes.
const MAX_BODY_BYTES = 32 * 1024;
/// The longest name and email accepted, in characters.
const MAX_NAME = 200;
const MAX_EMAIL = 254;
/// The fallback per-address limits. A visitor may send a few messages a minute
/// and a few more an hour.
const DEFAULT_RATE_PER_MINUTE = 3;
const DEFAULT_RATE_PER_HOUR = 10;
/// The Bot API must answer within this time.
const TELEGRAM_TIMEOUT_MS = 12_000;

export interface ContactEnv extends LimitEnv {
  /// The contact bot token (@artems_ai_assistent_bot). A Worker secret.
  /// Without it the route is off. The mini app uses TELEGRAM_SHELF_BOT_TOKEN.
  TELEGRAM_BOT_TOKEN?: string;
  /// Most messages one visitor may send in a minute. Default 3.
  CONTACT_RATE_PER_MINUTE?: string;
  /// Most messages one visitor may send in an hour. Default 10.
  CONTACT_RATE_PER_HOUR?: string;
}

/// True when the bot token is set on the Worker.
export function telegramConfigured(env: ContactEnv): boolean {
  return Boolean((env.TELEGRAM_BOT_TOKEN ?? "").trim());
}

function json(status: number, body: unknown, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

/// The plain text Telegram message: the visitor's name, reply email if given,
/// and the message itself.
export function telegramText(body: { name: string; email: string; message: string }): string {
  const lines = [
    "New Lumcroft contact message",
    "",
    `Name: ${body.name}`,
    body.email ? `Reply email: ${body.email}` : "Reply email: not given",
    "",
    "Message:",
    body.message,
  ];
  return lines.join("\n");
}

/// Read one JSON object from the request, with a size cap.
async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const stated = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(stated) && stated > MAX_BODY_BYTES) {
    return null;
  }
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return null;
  }
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function field(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === "string" ? value.trim() : "";
}

/// Handle `POST /v1/contact/telegram`. Returns null for any other path.
export async function handleContact(
  request: Request,
  path: string,
  env: ContactEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response | null> {
  if (path !== "/v1/contact/telegram") {
    return null;
  }
  if (request.method !== "POST") {
    return json(405, { error: "Send contact messages with POST." }, cors);
  }
  if (!telegramConfigured(env)) {
    return json(503, { error: "Telegram is not set up yet. Send your message by email instead." }, cors);
  }

  const body = await readJson(request);
  if (!body) {
    return json(400, { error: "The message could not be read. Try again." }, cors);
  }

  // The honeypot field is hidden from people. A filled field means a bot, so
  // the answer looks like a success and nothing is sent.
  if (field(body, "website")) {
    return json(200, { ok: true }, cors);
  }

  const name = field(body, "name");
  const email = field(body, "email");
  const message = field(body, "message");

  if (!name) {
    return json(400, { error: "Enter your name." }, cors);
  }
  if (name.length > MAX_NAME) {
    return json(400, { error: `Keep your name under ${MAX_NAME} characters.` }, cors);
  }
  if (email) {
    if (email.length > MAX_EMAIL || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json(400, { error: "Enter an email address like you@example.com, or leave it empty." }, cors);
    }
  }
  if (!message) {
    return json(400, { error: "Enter your message." }, cors);
  }
  if (message.length > CONTACT_MESSAGE_LIMIT) {
    return json(400, { error: `Keep your message under ${CONTACT_MESSAGE_LIMIT} characters.` }, cors);
  }

  if (
    !(await allowVisitor(
      request,
      env,
      "contact",
      positive(env.CONTACT_RATE_PER_MINUTE, DEFAULT_RATE_PER_MINUTE),
      positive(env.CONTACT_RATE_PER_HOUR, DEFAULT_RATE_PER_HOUR),
      open,
    ))
  ) {
    return json(429, { error: "Too many messages. Try again in a few minutes." }, cors);
  }
  if (!(await allowDaily("contact", positive(env.CONTACT_DAILY_CAP, 300), open))) {
    return json(429, { error: "The contact form has reached its limit for today. Try again tomorrow." }, cors);
  }

  const token = (env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);
  try {
    const answer = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: TELEGRAM_CHAT_ID,
        text: telegramText({ name, email, message }),
        disable_web_page_preview: true,
      }),
      signal: controller.signal,
    });
    const reply = (await answer.json().catch(() => null)) as { ok?: unknown } | null;
    if (!answer.ok || reply?.ok !== true) {
      console.error("pagefold contact: Telegram answered", answer.status);
      return json(502, { error: "Telegram could not send the message. Try again in a moment." }, cors);
    }
  } catch {
    console.error("pagefold contact: Telegram could not be reached");
    return json(502, { error: "Telegram could not send the message. Try again in a moment." }, cors);
  } finally {
    clearTimeout(timer);
  }
  return json(200, { ok: true }, cors);
}
