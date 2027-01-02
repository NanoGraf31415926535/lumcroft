// The sign in of the web build, from the browser side.
//
// The session is an HttpOnly cookie that the page cannot read. Every call
// sends it with `credentials: "include"`, and every failure comes back as one
// plain sentence.

/// The account as the sign in routes describe it.
export type AccountRole = "reader" | "publisher" | "admin";

export interface WebAccount {
  signed_in: boolean;
  email: string | null;
  user_id: string | null;
  is_admin: boolean;
  role: AccountRole;
  display_name?: string | null;
}

/// The address of the service on this site. The Pages worker on the same
/// origin passes `/api/...` to the Worker, so the cookie is first party.
export const API_BASE = "/api";

const NOT_REACHED = "Lumcroft cannot be reached. Check your connection and try again.";

async function call(
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      credentials: "include",
      ...init,
      headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) },
    });
  } catch {
    throw new Error(NOT_REACHED);
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: response.status, body };
}

function sentenceOf(body: Record<string, unknown> | null, status: number): string {
  const error = body?.error;
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  return `The sign in answered ${String(status)}. Try again in a moment.`;
}

/// Who is signed in on this browser, if anyone.
export async function authMe(): Promise<WebAccount> {
  // The role can change on the server during a session. Never take a cached
  // answer or a value from local storage for the Admin item.
  const answer = await call("/v1/auth/me", { cache: "no-store" });
  if (answer.status === 401) {
    return { signed_in: false, email: null, user_id: null, is_admin: false, role: "reader" };
  }
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
  const user = (answer.body?.user ?? {}) as { id?: unknown; email?: unknown; is_admin?: unknown; role?: unknown; display_name?: unknown };
  const isAdmin = user.is_admin === true;
  const rawRole = typeof user.role === "string" ? user.role : "";
  const role: AccountRole = isAdmin
    ? "admin"
    : rawRole === "publisher"
      ? "publisher"
      : "reader";
  return {
    signed_in: answer.body?.signed_in === true,
    email: typeof user.email === "string" ? user.email : null,
    user_id: typeof user.id === "string" ? user.id : null,
    is_admin: isAdmin,
    role,
    display_name: typeof user.display_name === "string" ? user.display_name : null,
  };
}

/// Make an account as a reader or a publisher. Answers the sentence to show.
export async function authRegister(
  email: string,
  password: string,
  role: "reader" | "publisher" = "reader",
): Promise<string> {
  const answer = await call("/v1/auth/register", {
    method: "POST",
    // The sign-up form asks the person to confirm they are 13 or older.
    body: JSON.stringify({ email, password, age_13: true, role: role === "publisher" ? "publisher" : "reader" }),
  });
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
  return typeof answer.body?.message === "string"
    ? answer.body.message
    : "If that email is new, the account is ready. Sign in with your password.";
}

/// Sign in, and keep the cookie the Worker sets.
export async function authLogin(email: string, password: string): Promise<void> {
  const answer = await call("/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
}

/// Sign out: the Worker deletes the session row and clears the cookie.
export async function authLogout(): Promise<void> {
  await call("/v1/auth/logout", { method: "POST" }).catch(() => null);
}

/// Delete the account, its shelf and every session.
export async function authDelete(): Promise<string> {
  const answer = await call("/v1/me", { method: "DELETE" });
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
  return typeof answer.body?.message === "string"
    ? answer.body.message
    : "Your account and your shelf are erased.";
}

/// Ask for a six digit code by email. Only offered when mail is ready.
export async function authRequestCode(email: string): Promise<string> {
  const answer = await call("/v1/auth/code/request", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
  return typeof answer.body?.message === "string"
    ? answer.body.message
    : "We sent a six digit code to your email.";
}

/// Finish a code sign in.
export async function authVerifyCode(email: string, code: string): Promise<void> {
  const answer = await call("/v1/auth/code/verify", {
    method: "POST",
    body: JSON.stringify({ email, code }),
  });
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
}

/// Change the password of the signed in account. Answers the sentence to show.
export async function authChangePassword(current: string, next: string): Promise<string> {
  const answer = await call("/v1/auth/password", {
    method: "POST",
    body: JSON.stringify({ current_password: current, new_password: next }),
  });
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
  return typeof answer.body?.message === "string"
    ? answer.body.message
    : "Your password is changed. Every other device is signed out.";
}

/// Ask for a password reset link by email. Answers the generic sentence.
export async function authRequestPasswordReset(email: string): Promise<string> {
  const answer = await call("/v1/auth/password/reset/request", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
  return typeof answer.body?.message === "string"
    ? answer.body.message
    : "If that email has an account, a password reset link is on its way.";
}

/// Save a new password through a one-time reset link.
export async function authResetPassword(token: string, newPassword: string): Promise<string> {
  const answer = await call("/v1/auth/password/reset/confirm", {
    method: "POST",
    body: JSON.stringify({ token, new_password: newPassword }),
  });
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
  return typeof answer.body?.message === "string"
    ? answer.body.message
    : "Your password is changed. Sign in with your new password.";
}

/// Read whether notification emails are on for this account. Defaults to on.
export async function authNotificationEmailPref(): Promise<boolean> {
  const answer = await call("/v1/notifications/preference", { cache: "no-store" });
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
  return answer.body?.email !== false;
}

/// Save the notification email preference. Answers the saved value.
export async function authSetNotificationEmailPref(on: boolean): Promise<boolean> {
  const answer = await call("/v1/notifications/preference", {
    method: "POST",
    body: JSON.stringify({ email: on }),
  });
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
  return answer.body?.email !== false;
}

/// The Telegram link of the signed in account, as the Worker keeps it.
export interface TelegramLinkStatus {
  linked: boolean;
  username: string | null;
  name: string | null;
  linked_at: string | null;
  bot: string;
}

/// Read the Telegram link of this account.
export async function telegramLinkStatus(): Promise<TelegramLinkStatus> {
  const answer = await call("/v1/telegram/link", { cache: "no-store" });
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
  return {
    linked: answer.body?.linked === true,
    username: typeof answer.body?.username === "string" ? answer.body.username : null,
    name: typeof answer.body?.name === "string" ? answer.body.name : null,
    linked_at: typeof answer.body?.linked_at === "string" ? answer.body.linked_at : null,
    bot: typeof answer.body?.bot === "string" ? answer.body.bot : "lumcroft_shelf_bot",
  };
}

/// Make a one-time link code and the bot link that carries it.
export async function telegramLinkCode(): Promise<{
  code: string;
  expires_in_seconds: number;
  start_url: string;
  bot_url: string;
}> {
  const answer = await call("/v1/telegram/link-code", { method: "POST", body: "{}" });
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
  return {
    code: String(answer.body?.code ?? ""),
    expires_in_seconds: Number(answer.body?.expires_in_seconds ?? 600),
    start_url: String(answer.body?.start_url ?? ""),
    bot_url: String(answer.body?.bot_url ?? ""),
  };
}

/// Remove the Telegram link from this account. True when a link was removed.
export async function telegramUnlink(): Promise<boolean> {
  const answer = await call("/v1/telegram/link", { method: "DELETE" });
  if (answer.status !== 200) {
    throw new Error(sentenceOf(answer.body, answer.status));
  }
  return answer.body?.unlinked === true;
}

/// True when the Worker has a mail provider, so the code and reset options can show.
export async function mailReady(): Promise<boolean> {
  try {
    const response = await fetch(`${API_BASE}/health`, { credentials: "include" });
    const body = (await response.json()) as { mail?: unknown };
    return body.mail === "set" || body.mail === "on";
  } catch {
    return false;
  }
}
