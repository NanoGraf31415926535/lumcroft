// The one place that sends an email, and the brand templates around it.
//
// Brevo is the first provider behind `sendMail`: one call to
// https://api.brevo.com/v3/smtp/email with BREVO_API_KEY and MAIL_FROM from the
// Worker secrets. When BREVO_API_KEY is absent, Resend is used instead: one
// call to https://api.resend.com/emails with RESEND_API_KEY (or the old
// MAIL_API_KEY) and MAIL_FROM. Every mail is plain text plus a small
// table-based HTML layout that works in Gmail and Apple Mail: leather desk,
// cream paper, ink text and one amber thread, with no images.

/// The values the mail provider reads.
export interface MailEnv {
  /// The Brevo API key. A Worker secret. When set, Brevo sends the mail.
  BREVO_API_KEY?: string;
  /// The Resend API key. A Worker secret, used when BREVO_API_KEY is absent.
  RESEND_API_KEY?: string;
  /// The old name for the same Resend key, kept so older configs still work.
  MAIL_API_KEY?: string;
  /// The verified sender, such as "Lumcroft <hello@example.com>" or a plain
  /// address such as "pagefoldautomatedemail@gmail.com".
  MAIL_FROM?: string;
}

/// The leather desk palette that the emails share with the app.
export const MAIL_PALETTE = {
  leather: "#1F120B",
  paper: "#F8F0DE",
  ink: "#2A1A12",
  amber: "#E08A2B",
} as const;

function brevoKey(env: MailEnv): string {
  return (env.BREVO_API_KEY ?? "").trim();
}

function resendKey(env: MailEnv): string {
  return (env.RESEND_API_KEY ?? env.MAIL_API_KEY ?? "").trim();
}

/// The sender address without a display name, for Brevo.
function senderEmail(from: string): string {
  const match = /<([^<>]+)>/.exec(from);
  return (match?.[1] ?? from).trim();
}

/// True when mail can be sent: one provider key and the from address are set.
export function mailReady(env: MailEnv): boolean {
  return Boolean((brevoKey(env) || resendKey(env)) && (env.MAIL_FROM ?? "").trim());
}

/// The sentence a caller shows when mail is not set up.
export const MAIL_NOT_SET_UP =
  "Mail is not set up yet, so no email can be sent. Sign in with your password.";

/// The sentence for a sign-in code request while mail is not set up.
export const CODE_NOT_SET_UP =
  "Mail is not set up yet, so no sign-in code can be sent. Sign in with your password.";

/// Send one plain text email, and say whether it went. Kept as a small
/// wrapper for callers that already have their words.
export async function sendEmail(
  to: string,
  subject: string,
  text: string,
  env: MailEnv = {},
): Promise<{ ok: boolean; sentence: string }> {
  return sendMail(to, subject, text, undefined, env);
}

/// The one function that talks to the mail provider.
export async function sendMail(
  to: string,
  subject: string,
  text: string,
  html: string | undefined,
  env: MailEnv = {},
): Promise<{ ok: boolean; sentence: string }> {
  if (!mailReady(env)) {
    return { ok: false, sentence: MAIL_NOT_SET_UP };
  }
  const from = (env.MAIL_FROM ?? "").trim();
  try {
    if (brevoKey(env)) {
      const answer = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: {
          "api-key": brevoKey(env),
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          sender: { name: "Lumcroft", email: senderEmail(from) },
          to: [{ email: to }],
          subject,
          htmlContent: html ?? text,
          textContent: text,
        }),
      });
      if (!answer.ok) {
        return { ok: false, sentence: "The email could not be sent. Try again in a moment." };
      }
      return { ok: true, sentence: "The email was sent." };
    }
    const body: Record<string, unknown> = {
      from,
      to: [to],
      subject,
      text,
    };
    if (html) {
      body.html = html;
    }
    const answer = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${resendKey(env)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!answer.ok) {
      return { ok: false, sentence: "The email could not be sent. Try again in a moment." };
    }
    return { ok: true, sentence: "The email was sent." };
  } catch {
    return { ok: false, sentence: "The email could not be sent. Try again in a moment." };
  }
}

// Templates.

/// Escape text for use in HTML. Every user value goes through this.
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

export interface EmailContent {
  subject: string;
  text: string;
  html: string;
}

interface LayoutInput {
  /// Short line shown in the inbox preview, if any.
  preheader?: string;
  title: string;
  paragraphs: string[];
  /// A highlighted code, shown in a paper block.
  code?: string;
  /// One amber button with an absolute or app path address.
  action?: { label: string; href: string };
  /// Small print shown at the bottom of the card.
  note?: string;
}

/// One brand-styled HTML email around the given words. All dynamic values are
/// escaped here unless they are marked safe by the caller.
export function layoutEmail(input: LayoutInput): string {
  const { leather, paper, ink, amber } = MAIL_PALETTE;
  const paragraphs = input.paragraphs
    .map(
      (line) =>
        `<p style="margin:0 0 14px 0;font-family:Georgia,'Times New Roman',serif;font-size:16px;line-height:1.6;color:${ink};">${escapeHtml(line)}</p>`,
    )
    .join("");
  const code = input.code
    ? `<div style="margin:18px 0;padding:14px 18px;background-color:#FFFFFF;border:1px solid ${amber};border-radius:8px;text-align:center;font-family:'Courier New',Courier,monospace;font-size:30px;letter-spacing:8px;font-weight:bold;color:${ink};">${escapeHtml(input.code)}</div>`
    : "";
  const action = input.action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 8px 0;"><tr><td style="border-radius:8px;background-color:${amber};"><a href="${escapeHtml(input.action.href)}" style="display:inline-block;padding:12px 22px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:bold;color:${leather};text-decoration:none;border-radius:8px;">${escapeHtml(input.action.label)}</a></td></tr></table>`
    : "";
  const note = input.note
    ? `<p style="margin:18px 0 0 0;font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5;color:#6B5140;">${escapeHtml(input.note)}</p>`
    : "";
  const preheader = input.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(input.preheader)}</div>`
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<title>${escapeHtml(input.title)}</title>
</head>
<body style="margin:0;padding:0;background-color:${leather};">
${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${leather};">
<tr><td align="center" style="padding:28px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;background-color:${paper};border-radius:12px;">
<tr><td style="padding:26px 26px 6px 26px;">
<div style="font-family:Georgia,'Times New Roman',serif;font-size:22px;font-weight:bold;color:${leather};">Lumcroft</div>
<div style="width:44px;height:3px;background-color:${amber};margin-top:10px;"></div>
</td></tr>
<tr><td style="padding:20px 26px 26px 26px;">
<h1 style="margin:0 0 16px 0;font-family:Georgia,'Times New Roman',serif;font-size:23px;line-height:1.3;color:${ink};">${escapeHtml(input.title)}</h1>
${paragraphs}
${code}
${action}
${note}
</td></tr>
</table>
<p style="margin:16px 0 0 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#D8C3A5;">You are receiving this email because you have a Lumcroft account.</p>
</td></tr>
</table>
</body>
</html>`;
}

function plain(parts: string[]): string {
  return parts.filter((line) => line.length > 0).join("\n\n");
}

/// A new account welcome email.
export function welcomeEmail(email: string, origin = "https://pagefold-23p.pages.dev"): EmailContent {
  const title = "Welcome to Lumcroft";
  const base = origin.replace(/\/+$/, "");
  const paragraphs = [
    `Your Lumcroft account is ready for ${email}.`,
    "Your shelf, reading place and settings now follow you to every device you sign in on.",
    "If you did not create this account, use the Contact page and Artem will remove it.",
  ];
  return {
    subject: "Welcome to Lumcroft",
    text: plain([
      "Welcome to Lumcroft",
      `Your Lumcroft account is ready for ${email}.`,
      "Your shelf, reading place and settings now follow you to every device you sign in on.",
      "If you did not create this account, use the Contact page and Artem will remove it.",
    ]),
    html: layoutEmail({
      preheader: "Your Lumcroft account is ready.",
      title,
      paragraphs,
      action: { label: "Open Lumcroft", href: `${base}/` },
    }),
  };
}

/// The six digit sign-in code.
export function signInCodeEmail(code: string, minutes = 10): EmailContent {
  const title = "Your Lumcroft sign-in code";
  const paragraphs = [
    `Enter this code on the sign-in page to sign in as this email address:`,
    "The code works once, for ten minutes. If you did not ask for it, ignore this email and your account stays as it is.",
  ];
  return {
    subject: title,
    text: plain([
      title,
      `Your code is ${code}. It works once, for ${minutes === 10 ? "ten" : String(minutes)} minutes.`,
      "If you did not ask for it, ignore this email.",
    ]),
    html: layoutEmail({
      preheader: `Your code is ${code}. It works once, for ${minutes} minutes.`,
      title,
      paragraphs,
      code,
      note: `The code works once and expires in ${minutes} minutes.`,
    }),
  };
}

/// A password reset link.
export function passwordResetEmail(link: string, minutes = 60): EmailContent {
  const title = "Reset your Lumcroft password";
  const paragraphs = [
    "Choose the button below to choose a new password. The link works once.",
    "If you did not ask for a reset, ignore this email. Your password does not change.",
  ];
  return {
    subject: title,
    text: plain([
      title,
      `Open this link to choose a new password: ${link}`,
      `The link works once and expires in ${minutes} minutes.`,
      "If you did not ask for a reset, ignore this email.",
    ]),
    html: layoutEmail({
      preheader: "Use this one-time link to choose a new Lumcroft password.",
      title,
      paragraphs,
      action: { label: "Choose a new password", href: link },
      note: `The link works once and expires in ${minutes} minutes. If the button does not open, copy this address into your browser: ${link}`,
    }),
  };
}

/// A security notice that the password was changed or reset.
export function passwordChangedEmail(message: string): EmailContent {
  const title = "Your Lumcroft password was changed";
  const paragraphs = [
    message,
    "If you did not make this change, ask for a password reset right away and write to Artem from the Contact page.",
  ];
  return {
    subject: title,
    text: plain([
      title,
      ...paragraphs,
    ]),
    html: layoutEmail({
      preheader: "Your Lumcroft password was changed.",
      title,
      paragraphs,
    }),
  };
}

/// A security notice for a new sign in.
export function newSignInEmail(how: string): EmailContent {
  const title = "New sign-in to Lumcroft";
  const paragraphs = [
    how,
    "If this was not you, change your password and sign out on the Account page.",
    "Every new sign-in signs older sessions out.",
  ];
  return {
    subject: title,
    text: plain([title, ...paragraphs]),
    html: layoutEmail({
      preheader: "A new sign-in to your Lumcroft account.",
      title,
      paragraphs,
    }),
  };
}

/// One in-app notification as an email: the same title and body, plus the
/// link to the app page where the reader can open the item.
export function notificationEmail(
  title: string,
  body: string,
  link: string,
  notificationsLink: string,
): EmailContent {
  const paragraphs = body ? [body] : ["You have a new update in Lumcroft."];
  const action = {
    label: "Open in Lumcroft",
    href: link,
  };
  return {
    subject: title,
    text: plain([
      title,
      body,
      `Open this in Lumcroft: ${link}`,
      `All your notifications: ${notificationsLink}`,
    ]),
    html: layoutEmail({
      preheader: body || title,
      title,
      paragraphs,
      action,
      note: `All your notifications: ${notificationsLink}`,
    }),
  };
}
