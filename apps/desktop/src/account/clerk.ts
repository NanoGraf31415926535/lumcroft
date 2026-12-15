// Clerk in the browser build.
//
// The Clerk JavaScript SDK holds the session and its cookies. This file loads
// it once, keeps the parts the app needs in one small shape, and gives a
// session token to the shelf client. No token is written to disk here: Clerk
// keeps the session itself.
//
// The desktop window does not load this file. It signs in through Clerk's
// hosted page in the system browser and the Rust side keeps the account.

import { protectProof } from "./protect";
import type { ProtectCheck } from "./protect";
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
  username?: string | null;
  firstFactorVerification?: ClerkFirstFactor | null;
}

/// What `signIn.create` takes in this version of the library: a password, or
/// the strategy of a provider with the address Clerk sends the browser back to.
type SignInCreateInput =
  | { identifier: string; password: string }
  | { strategy: string; redirectUrl: string; actionCompleteRedirectUrl: string };

/// What `signUp.create` and `signUp.update` take: the details of the account,
/// or the word that carries a provider sign in over to a new account.
export interface SignUpInput {
  emailAddress?: string;
  password?: string;
  username?: string;
  transfer?: boolean;
}

/// The sign-up that is in progress. Every call answers with its new state, so
/// the door can ask for the next thing Clerk wants.
export interface ClerkSignUp extends ClerkAttempt {
  create: (input: SignUpInput) => Promise<ClerkSignUp>;
  update: (input: SignUpInput) => Promise<ClerkSignUp>;
  prepareEmailAddressVerification: (input: { strategy: "email_code" }) => Promise<ClerkSignUp>;
  attemptEmailAddressVerification: (input: { code: string }) => Promise<ClerkSignUp>;
  protectCheck?: ProtectCheck | null;
  submitProtectCheck?: (input: { proofToken: string }) => Promise<ClerkSignUp>;
}

/// One attribute of the account in the settings of the Clerk instance.
export interface ClerkAttribute {
  enabled?: boolean;
  required?: boolean;
}

/// The settings of the Clerk instance that this app reads.
export interface ClerkUserSettings {
  social?: Record<string, unknown>;
  attributes?: Record<string, ClerkAttribute | undefined>;
}

/// The small part of the Clerk client this app uses.
export interface ClerkInstance {
  load: (options?: { appearance?: unknown }) => Promise<void>;
  session: ClerkSession | null;
  user: ClerkUser | null;
  signOut: (callback?: () => void) => Promise<void>;
  setActive: (options: { session: string }) => Promise<void>;
  /// Reads the return from a provider out of the address and sets the session.
  /// The second argument keeps Clerk from navigating, so this page can decide.
  handleRedirectCallback: (
    params?: Record<string, unknown>,
    navigate?: (to: string) => Promise<unknown>,
  ) => Promise<unknown>;
  client: {
    signIn: {
      create: (input: SignInCreateInput) => Promise<ClerkAttempt>;
    };
    signUp: ClerkSignUp;
  };
  environment?: {
    userSettings?: ClerkUserSettings;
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

/// What a new account still needs: nothing, a code, or more details.
export type SignUpOutcome =
  | { state: "done" }
  | { state: "verify" }
  | { state: "more"; fields: string[] };

/// The name a person knows for a field Clerk names, such as `phone_number`.
export function fieldName(field: string): string {
  return field.replace(/_/g, " ");
}

/// True when this Clerk instance makes a username necessary. The settings of
/// the instance are the first word; the answer of a sign up is the second.
export function usernameRequired(clerk: ClerkInstance): boolean {
  return clerk.environment?.userSettings?.attributes?.username?.required === true;
}

/// True when a username looks like one Clerk accepts.
export function usernameLooksRight(name: string): boolean {
  return /^[A-Za-z0-9_-]{3,32}$/.test(name.trim());
}

/// Read the answer of a sign up and do the next thing it asks for.
async function afterSignUp(
  clerk: ClerkInstance,
  signUp: ClerkAttempt,
  answered = false,
): Promise<SignUpOutcome> {
  if (signUp.status === "complete") {
    if (!signUp.createdSessionId) {
      throw new Error("Clerk made the account but gave no session. Sign in with the same details.");
    }
    await clerk.setActive({ session: signUp.createdSessionId });
    return { state: "done" };
  }
  const missing = signUp.missingFields ?? [];
  const unverified = signUp.unverifiedFields ?? [];
  // Clerk Protect asks the browser a question before it makes a new account.
  // Carry its answer back once; if there is no answer, say why the door stops
  // instead of leaving the person on a card that does nothing.
  if (missing.includes("protect_check") && !answered) {
    const check = (signUp as ClerkSignUp).protectCheck;
    const submit = (signUp as ClerkSignUp).submitProtectCheck;
    const proof = await protectProof(check);
    if (proof && submit) {
      const next = await submit({ proofToken: proof });
      return afterSignUp(clerk, next, true);
    }
    throw new Error(
      "Clerk wants a security check before it makes the account, and its answer did not arrive. Reload this page and try once more.",
    );
  }
  // A username comes first: Clerk keeps the rest of the account until it has
  // the name, and a code sent before that is wasted.
  if (missing.length > 0) {
    return { state: "more", fields: missing };
  }
  if (unverified.includes("email_address")) {
    await clerk.client.signUp.prepareEmailAddressVerification({ strategy: "email_code" });
    return { state: "verify" };
  }
  if (unverified.length > 0) {
    return { state: "more", fields: unverified };
  }
  throw new Error("Clerk did not finish the account. Try again.");
}

/// Start a new account. The answer says what Clerk wants next: a username, a
/// code, or nothing.
export async function startSignUp(
  email: string,
  password: string,
  username?: string,
): Promise<SignUpOutcome> {
  const clerk = await loadClerk();
  if (!clerk) {
    throw new Error("This build has no Clerk key, so it cannot sign up.");
  }
  const input: SignUpInput = { emailAddress: email.trim(), password };
  if (username && username.trim()) {
    input.username = username.trim();
  }
  try {
    const created = await clerk.client.signUp.create(input);
    return await afterSignUp(clerk, created);
  } catch (failure: unknown) {
    throw new Error(clerkSentence(failure, "Clerk could not start the account."));
  }
}

/// Give Clerk the details it still wants, such as a username.
export async function finishSignUp(username?: string): Promise<SignUpOutcome> {
  const clerk = instance ?? (await loadClerk());
  if (!clerk) {
    throw new Error("This build has no Clerk key, so it cannot sign up.");
  }
  try {
    const signUp = username
      ? await clerk.client.signUp.update({ username: username.trim() })
      : clerk.client.signUp;
    return await afterSignUp(clerk, signUp);
  } catch (failure: unknown) {
    throw new Error(clerkSentence(failure, "Clerk did not finish the account."));
  }
}

/// Finish a new account with the code from the email.
export async function verifySignUpCode(code: string): Promise<SignUpOutcome> {
  const clerk = instance ?? (await loadClerk());
  if (!clerk) {
    throw new Error("This build has no Clerk key, so it cannot sign up.");
  }
  try {
    const done = await clerk.client.signUp.attemptEmailAddressVerification({
      code: code.trim(),
    });
    return await afterSignUp(clerk, done);
  } catch (failure: unknown) {
    throw new Error(clerkSentence(failure, "The code was not accepted."));
  }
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

/// The provider whose page the browser went to, so the return can name it.
const PROVIDER_KEY = "pagefold-provider";

/// Remember which provider the browser is about to visit.
export function rememberProvider(name: string): void {
  try {
    window.sessionStorage.setItem(PROVIDER_KEY, name);
  } catch {
    // A browser that blocks storage only loses the name in the sentence.
  }
}

/// The name of the provider this page left for, when it left for one.
export function rememberedProvider(): string | null {
  try {
    return window.sessionStorage.getItem(PROVIDER_KEY);
  } catch {
    return null;
  }
}

/// Drop the name after the trip is over.
export function forgetProvider(): void {
  try {
    window.sessionStorage.removeItem(PROVIDER_KEY);
  } catch {
    // Nothing to drop.
  }
}

/// The words Clerk put on the address when it sent the browser back. Clerk
/// writes them in the query or in the hash, so both are read.
function callbackParams(): URLSearchParams {
  const url = new URL(window.location.href);
  const params = new URLSearchParams(url.search);
  const hash = url.hash.replace(/^#/, "");
  if (hash) {
    for (const [name, value] of new URLSearchParams(hash)) {
      if (!params.has(name)) {
        params.set(name, value);
      }
    }
  }
  return params;
}

/// True when the browser has just come back from a provider.
export function returningFromProvider(): boolean {
  const params = callbackParams();
  return (
    params.has("__clerk_status") ||
    params.has("__clerk_created_session") ||
    params.has("__clerk_reason")
  );
}

/// What the return of a provider did.
export interface ProviderReturnResult {
  /// The account is ready and the session is set.
  signedIn: boolean;
  /// The word Clerk wrote on the address: verified, failed, expired, transferable.
  status: string | null;
  /// A sentence in plain words about a trip that did not finish.
  sentence: string | null;
  /// What the door must ask for next, when the trip needs an account.
  next: SignUpOutcome | null;
}

/// A reason code of Clerk in plain words.
function reasonWords(code: string): string {
  const words = code.replace(/_/g, " ").trim();
  return words.endsWith(".") ? words : `${words}.`;
}

/// The sentence of a return that did not make a session.
function reasonSentence(status: string | null, code: string | null): string {
  if (code) {
    return reasonWords(code);
  }
  if (status === "expired") {
    return "the sign in took too long. Try again.";
  }
  if (status === "failed") {
    return "the provider did not accept the sign in.";
  }
  if (status === "verified") {
    return "the provider finished, but no session arrived. Try again.";
  }
  return "the sign in did not finish. Try again.";
}

/// Wait for the session that Clerk sets after a return.
async function waitForSession(clerk: ClerkInstance, limit: number): Promise<boolean> {
  const ends = Date.now() + limit;
  for (;;) {
    if (clerk.session) {
      return true;
    }
    if (Date.now() >= ends) {
      return false;
    }
    await new Promise((wake) => window.setTimeout(wake, 100));
  }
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

/// Finish the return from a provider.
///
/// Clerk reads its own state out of the address and sets the session. This
/// page decides what happens next, so Clerk is given a navigation that does
/// nothing. The session can arrive a moment later than the callback, so the
/// page waits for it. When Clerk asks for a new account with more details,
/// such as a username, that answer goes back to the door.
export async function finishProviderReturn(clerk: ClerkInstance): Promise<ProviderReturnResult> {
  const params = callbackParams();
  const status = params.get("__clerk_status");
  const code = params.get("__clerk_reason");
  let said: string | null = null;
  try {
    await clerk.handleRedirectCallback({}, async () => undefined);
  } catch (failure: unknown) {
    const sentence = clerkSentence(failure, "");
    said = sentence.trim() ? sentence : null;
  }
  if (await waitForSession(clerk, 5000)) {
    return { signedIn: true, status, sentence: null, next: null };
  }
  // A provider account that is new to this application: Clerk hands the work
  // to a sign up, which may want a username before it makes the account.
  if (status === "transferable") {
    try {
      const signUp = await clerk.client.signUp.create({ transfer: true });
      const next = await afterSignUp(clerk, signUp);
      return { signedIn: next.state === "done", status, sentence: null, next };
    } catch (failure: unknown) {
      return {
        signedIn: false,
        status,
        sentence: clerkSentence(failure, "the account needs more details."),
        next: null,
      };
    }
  }
  return { signedIn: false, status, sentence: said ?? reasonSentence(status, code), next: null };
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
