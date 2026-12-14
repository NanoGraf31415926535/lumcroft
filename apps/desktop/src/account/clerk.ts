// Clerk in the browser build.
//
// The Clerk JavaScript SDK holds the session and its cookies. This file loads
// it once, keeps the parts the app needs in one small shape, and gives a
// session token to the shelf client. No token is written to disk here: Clerk
// keeps the session itself.
//
// The desktop window does not load this file. It signs in through Clerk's
// hosted page in the system browser and the Rust side keeps the account.

import { signedOut } from "./types";
import type { AccountView, DeleteReport } from "./types";

/// The small part of the Clerk session this app uses.
export interface ClerkSession {
  id?: string;
  getToken: () => Promise<string | null>;
}

export interface ClerkUser {
  id: string;
  primaryEmailAddress?: { emailAddress?: string } | null;
  emailAddresses?: { emailAddress?: string }[];
}

/// The state of the first step of an attempt. For a provider it holds the
/// address of that provider's own page, where the browser must go.
export interface ClerkFirstFactor {
  status?: string | null;
  strategy?: string | null;
  externalVerificationRedirectURL?: URL | string | null;
}

export interface ClerkAttempt {
  status?: string;
  createdSessionId?: string | null;
  missingFields?: string[];
  unverifiedFields?: string[];
  firstFactorVerification?: ClerkFirstFactor | null;
}

/// What `signIn.create` takes in this version of the library: a password, or
/// the strategy of a provider with the address Clerk sends the browser back to.
type SignInCreateInput =
  | { identifier: string; password: string }
  | { strategy: string; redirectUrl: string; actionCompleteRedirectUrl: string };

/// The small part of the Clerk client this app uses.
export interface ClerkInstance {
  load: (options?: { appearance?: unknown }) => Promise<void>;
  session: ClerkSession | null;
  user: ClerkUser | null;
  signOut: (callback?: () => void) => Promise<void>;
  setActive: (options: { session: string }) => Promise<void>;
  /// Reads the return from a provider out of the address, sets the session,
  /// then sends the browser to the page the attempt asked for.
  handleRedirectCallback: (params?: Record<string, unknown>) => Promise<unknown>;
  client: {
    signIn: {
      create: (input: SignInCreateInput) => Promise<ClerkAttempt>;
    };
    signUp: {
      create: (input: { emailAddress: string; password: string }) => Promise<ClerkAttempt>;
      prepareEmailAddressVerification: (input: {
        strategy: "email_code";
      }) => Promise<ClerkAttempt>;
      attemptEmailAddressVerification: (input: {
        code: string;
      }) => Promise<ClerkAttempt & { createdSessionId?: string | null }>;
    };
  };
  environment?: {
    userSettings?: { social?: Record<string, unknown> };
  };
}

/// The publishable key of this build. It is not a secret.
export function publishableKey(): string {
  const env = (import.meta as { env?: Record<string, string> }).env;
  return (env?.VITE_CLERK_PUBLISHABLE_KEY ?? "").trim();
}

let loading: Promise<ClerkInstance | null> | null = null;
let instance: ClerkInstance | null = null;

/// Load Clerk once, or nothing when this build has no key.
export function loadClerk(): Promise<ClerkInstance | null> {
  loading ??= (async () => {
    const key = publishableKey();
    if (!key) {
      return null;
    }
    const module = (await import("@clerk/clerk-js")) as unknown as {
      default?: new (key: string) => ClerkInstance;
      Clerk?: new (key: string) => ClerkInstance;
    };
    const ClerkClass = module.default ?? module.Clerk;
    if (!ClerkClass) {
      throw new Error("The Clerk library did not load.");
    }
    const clerk = new ClerkClass(key);
    await clerk.load();
    instance = clerk;
    return clerk;
  })();
  return loading;
}

/// The Clerk instance, when it is already loaded.
export function clerkNow(): ClerkInstance | null {
  return instance;
}

/// The email of the signed in account, when Clerk knows it.
export function emailOf(clerk: ClerkInstance): string | null {
  const primary = clerk.user?.primaryEmailAddress?.emailAddress;
  if (primary) {
    return primary;
  }
  return clerk.user?.emailAddresses?.[0]?.emailAddress ?? null;
}

/// One session token for the Worker, or null when nobody is signed in.
export async function sessionToken(): Promise<string | null> {
  const clerk = instance ?? (await loadClerk());
  if (!clerk?.session) {
    return null;
  }
  return clerk.session.getToken();
}

/// What the account looks like now.
export async function accountOf(clerk: ClerkInstance): Promise<AccountView> {
  if (!clerk.session || !clerk.user) {
    return signedOut();
  }
  return {
    signed_in: true,
    email: emailOf(clerk),
    user_id: clerk.user.id,
    storage: { mode: "database", place: "Neon Postgres", reason: null },
    sentence: "Your shelf is in your account.",
    can_delete_user: true,
  };
}

/// A sentence for an attempt that did not finish.
function unfinished(attempt: ClerkAttempt): string {
  const missing = attempt.missingFields ?? [];
  const unverified = attempt.unverifiedFields ?? [];
  if (unverified.includes("email_address")) {
    return "Enter the code that Clerk sent to your email.";
  }
  if (missing.length > 0) {
    return `Clerk needs more: ${missing.join(", ")}.`;
  }
  return "The sign in did not finish. Try again.";
}

/// Sign in with an email address and a password.
export async function signInWithPassword(email: string, password: string): Promise<void> {
  const clerk = await loadClerk();
  if (!clerk) {
    throw new Error("This build has no Clerk key, so it cannot sign in.");
  }
  const attempt = await clerk.client.signIn.create({
    identifier: email.trim(),
    password,
  });
  if (attempt.status !== "complete" || !attempt.createdSessionId) {
    throw new Error(unfinished(attempt));
  }
  await clerk.setActive({ session: attempt.createdSessionId });
}

/// Start a new account. The answer says when Clerk wants an email code.
export async function signUpWithPassword(
  email: string,
  password: string,
): Promise<"verify" | "done"> {
  const clerk = await loadClerk();
  if (!clerk) {
    throw new Error("This build has no Clerk key, so it cannot sign up.");
  }
  const created = await clerk.client.signUp.create({
    emailAddress: email.trim(),
    password,
  });
  if (created.status === "complete" && created.createdSessionId) {
    await clerk.setActive({ session: created.createdSessionId });
    return "done";
  }
  await clerk.client.signUp.prepareEmailAddressVerification({ strategy: "email_code" });
  return "verify";
}

/// Finish a new account with the code from the email.
export async function verifySignUpCode(code: string): Promise<void> {
  const clerk = instance ?? (await loadClerk());
  if (!clerk) {
    throw new Error("This build has no Clerk key, so it cannot sign up.");
  }
  const done = await clerk.client.signUp.attemptEmailAddressVerification({
    code: code.trim(),
  });
  if (done.status !== "complete" || !done.createdSessionId) {
    throw new Error(unfinished(done));
  }
  await clerk.setActive({ session: done.createdSessionId });
}

/// The social providers that this Clerk application turned on.
export function socialProviders(clerk: ClerkInstance): string[] {
  const social = clerk.environment?.userSettings?.social ?? {};
  return Object.entries(social)
    .filter(([, settings]) => {
      const value = settings as { enabled?: boolean } | undefined;
      return value?.enabled !== false;
    })
    .map(([name]) => name);
}

/// The sentence of a Clerk failure, with the reason Clerk gave.
function clerkSentence(failure: unknown, fallback: string): string {
  const errors = (failure as { errors?: { longMessage?: string; message?: string }[] } | null)
    ?.errors;
  const first = errors?.[0];
  const said = first?.longMessage || first?.message;
  if (said) {
    return said;
  }
  if (failure instanceof Error && failure.message) {
    return failure.message;
  }
  return fallback;
}

/// True when the browser has just come back from a provider.
export function returningFromProvider(): boolean {
  const params = new URL(window.location.href).searchParams;
  return params.has("__clerk_status") || params.has("__clerk_created_session");
}

/// What a provider attempt did: the account is ready on this page, or the
/// browser has just left for the provider's own page.
export type ProviderStart = "signed-in" | "leaving";

/// Sign in with Google, Apple or another provider.
///
/// `signIn.create` with an OAuth strategy answers with the address of the
/// provider's own page, and the browser leaves for it. Clerk sends the browser
/// back to the page the attempt gave it, where `handleRedirectCallback`
/// finishes the work. The answer says which of the two happened, so the caller
/// does not reload this page while the browser is on its way out.
export async function signInWithProvider(provider: string): Promise<ProviderStart> {
  const clerk = await loadClerk();
  if (!clerk) {
    throw new Error("This build has no Clerk key, so it cannot sign in.");
  }
  // The keys of `environment.userSettings.social` are the strategies of this
  // version, such as `oauth_google`, so they go in as they come.
  const strategy = provider.startsWith("oauth_") ? provider : `oauth_${provider}`;
  const back = new URL(window.location.href);
  back.search = "";
  back.hash = "";
  const place = back.toString();
  let attempt: ClerkAttempt;
  try {
    attempt = await clerk.client.signIn.create({
      strategy,
      redirectUrl: place,
      actionCompleteRedirectUrl: place,
    });
  } catch (failure: unknown) {
    throw new Error(clerkSentence(failure, "Clerk could not start this sign in."));
  }
  // An account that still holds a session finishes here, with no provider page.
  if (attempt.status === "complete" && attempt.createdSessionId) {
    await clerk.setActive({ session: attempt.createdSessionId });
    return "signed-in";
  }
  const next = attempt.firstFactorVerification?.externalVerificationRedirectURL;
  if (!next) {
    throw new Error("Clerk did not name the page of the provider. Try again.");
  }
  window.location.assign(next.toString());
  return "leaving";
}

/// Finish the return from a provider: Clerk reads its own state from the
/// address, sets the session and sends the browser back to this page.
export async function finishProviderReturn(clerk: ClerkInstance): Promise<void> {
  await clerk.handleRedirectCallback();
}

/// Sign out, and drop the session that Clerk kept.
export async function signOutOfClerk(): Promise<void> {
  const clerk = instance ?? (await loadClerk());
  await clerk?.signOut();
}

/// The address of the shelf service of this build.
export function shelfService(): string {
  const env = (import.meta as { env?: Record<string, string> }).env;
  return (env?.VITE_PAGEFOLD_API_URL ?? "").trim().replace(/\/+$/, "");
}

/// Erase the account's shelf, and the Clerk user when the Worker can.
export async function deleteWebAccount(): Promise<DeleteReport> {
  const service = shelfService();
  if (!service) {
    throw new Error("This build has no shelf service address, so nothing was erased.");
  }
  const token = await sessionToken();
  if (!token) {
    throw new Error("Sign in before you delete the account.");
  }
  const response = await fetch(`${service}/v1/me`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}` },
  });
  const answer = (await response.json().catch(() => ({}))) as {
    clerk_user_deleted?: boolean | null;
    message?: string;
    error?: string;
  };
  if (!response.ok) {
    throw new Error(answer.error ?? `The shelf service answered ${response.status}.`);
  }
  return {
    shelf_erased: true,
    clerk_user_deleted: answer.clerk_user_deleted ?? null,
    message: answer.message ?? "Your account is erased.",
  };
}
