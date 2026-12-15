// The one place that sends an email.
//
// There is no mail provider yet, so `sendEmail` answers one plain sentence
// that says mail is not set up. When a provider key arrives, only this file
// changes: the code request, the code and the screen that hides the option
// already read `mailReady()`.

/// The values a mail provider would read. Empty today.
export interface MailEnv {
  /// The key of the mail provider, when one is set.
  MAIL_API_KEY?: string;
  /// The address the mail comes from, when one is set.
  MAIL_FROM?: string;
}

/// True when mail can be sent.
export function mailReady(env: MailEnv): boolean {
  return Boolean((env.MAIL_API_KEY ?? "").trim() && (env.MAIL_FROM ?? "").trim());
}

/// The sentence a caller shows when mail is not set up.
export const MAIL_NOT_SET_UP =
  "Mail is not set up yet, so no sign-in code can be sent. Sign in with your password.";

/// Send one plain text email, and say whether it went.
export async function sendEmail(
  to: string,
  subject: string,
  text: string,
  env: MailEnv = {},
): Promise<{ ok: boolean; sentence: string }> {
  if (!mailReady(env)) {
    return { ok: false, sentence: MAIL_NOT_SET_UP };
  }
  // Resend is the provider. The key and the from address live on the Worker.
  try {
    const answer = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${(env.MAIL_API_KEY ?? "").trim()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ from: (env.MAIL_FROM ?? "").trim(), to: [to], subject, text }),
    });
    if (!answer.ok) {
      return { ok: false, sentence: "The email could not be sent. Try again in a moment." };
    }
    return { ok: true, sentence: "The email was sent." };
  } catch {
    return { ok: false, sentence: "The email could not be sent. Try again in a moment." };
  }
}
