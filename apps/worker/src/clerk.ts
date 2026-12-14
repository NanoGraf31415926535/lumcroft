// The Clerk session token, checked by this service.
//
// Clerk signs a session token with RSA. The public keys are at the JWKS address
// of the Clerk instance, so this service needs no secret to check a signature,
// and no request goes to Clerk for every call: the keys are kept for five
// minutes and only fetched again when a token names a key that is not known.
//
// A token that passes every check here carries the Clerk user id in `sub`.
// That id is the owner of every shelf row.

/// The claims that this service uses. Clerk sends more, and they are ignored.
export interface SessionClaims {
  /// The Clerk user id, such as `user_2abcDEF`.
  sub: string;
  /// The Clerk session id. It changes when the person signs in again.
  sid: string;
  /// The origin the token was asked for, such as `https://pagefold-23p.pages.dev`.
  azp?: string;
  /// The Clerk instance address.
  iss?: string;
  exp?: number;
  nbf?: number;
  iat?: number;
}

/// What this service needs to know about the Clerk instance.
export interface ClerkConfig {
  issuer: string;
  jwksUrl: string;
  /// The origins that may use the token. Empty means no check is made.
  authorizedParties: string[];
}

/// A refused token, with a sentence a person can read.
export class AuthError extends Error {
  readonly status: number;

  constructor(message: string, status = 401) {
    super(message);
    this.status = status;
  }
}

/// The values that name the Clerk instance, or null when they are not set.
export function clerkConfig(env: {
  CLERK_ISSUER?: string;
  CLERK_JWKS_URL?: string;
  CLERK_AUTHORIZED_PARTIES?: string;
}): ClerkConfig | null {
  const issuer = (env.CLERK_ISSUER ?? "").trim().replace(/\/+$/, "");
  if (!issuer) {
    return null;
  }
  const stated = (env.CLERK_JWKS_URL ?? "").trim();
  return {
    issuer,
    jwksUrl: stated || `${issuer}/.well-known/jwks.json`,
    authorizedParties: (env.CLERK_AUTHORIZED_PARTIES ?? "")
      .split(",")
      .map((value) => value.trim().replace(/\/+$/, ""))
      .filter((value) => value.length > 0),
  };
}

/// One public key from a JWKS answer.
interface Jwk {
  kid?: string;
  kty?: string;
  alg?: string;
  n?: string;
  e?: string;
}

/// The keys this service has seen, and when they were read.
const keys = new Map<string, { key: CryptoKey; readAt: number }>();
/// How long one public key is kept.
const KEY_TTL_MS = 5 * 60 * 1000;
/// How often a token with an unknown key may cause a refetch.
const JWKS_RETRY_MS = 30 * 1000;
let lastJwksRead = 0;

/// Forget every kept key. The tests use this.
export function forgetKeys(): void {
  keys.clear();
  lastJwksRead = 0;
}

/// Check a Clerk session token.
///
/// Throws `AuthError` when the token is missing a part, signed by another key,
/// outside its time, or from another origin. The signature is checked with the
/// public key of the Clerk instance, so this needs no secret.
export async function verifySessionToken(
  token: string,
  config: ClerkConfig,
  now = Math.floor(Date.now() / 1000),
  getJson = fetchJson,
): Promise<SessionClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new AuthError("That sign in token is not complete.");
  }
  const header = decodePart(parts[0] ?? "", "header") as { alg?: string; kid?: string; typ?: string };
  if (header.alg !== "RS256") {
    throw new AuthError("That sign in token uses an unexpected signature.");
  }
  if (!header.kid) {
    throw new AuthError("That sign in token names no key.");
  }
  const claims = decodePart(parts[1] ?? "", "claims") as Partial<SessionClaims>;
  const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signature = base64UrlBytes(parts[2] ?? "");

  let key = await keyFor(header.kid, config, getJson, false);
  if (!key) {
    key = await keyFor(header.kid, config, getJson, true);
  }
  if (!key) {
    throw new AuthError("That sign in token was signed with a key this service does not know.");
  }
  const good = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, signed);
  if (!good) {
    throw new AuthError("That sign in token did not come from Clerk.");
  }

  if (typeof claims.exp === "number" && claims.exp <= now) {
    throw new AuthError("That sign in has expired. Sign in again.");
  }
  if (typeof claims.nbf === "number" && claims.nbf > now + 60) {
    throw new AuthError("That sign in token is not valid yet.");
  }
  if (claims.iss && claims.iss !== config.issuer) {
    throw new AuthError("That sign in token came from another Clerk instance.");
  }
  if (
    config.authorizedParties.length > 0 &&
    !(claims.azp && config.authorizedParties.includes(claims.azp.replace(/\/+$/, "")))
  ) {
    throw new AuthError("That sign in token was made for another app.");
  }
  if (!claims.sub || typeof claims.sub !== "string") {
    throw new AuthError("That sign in token names no user.");
  }
  return {
    ...claims,
    sub: claims.sub,
    sid: typeof claims.sid === "string" ? claims.sid : "",
  };
}

/// The public key for one key id, kept for a while.
async function keyFor(
  kid: string,
  config: ClerkConfig,
  getJson: (url: string) => Promise<unknown>,
  refetch: boolean,
): Promise<CryptoKey | null> {
  const held = keys.get(kid);
  const now = Date.now();
  if (held && now - held.readAt < KEY_TTL_MS) {
    return held.key;
  }
  if (!refetch && keys.size > 0 && now - lastJwksRead < JWKS_RETRY_MS) {
    return null;
  }
  lastJwksRead = now;
  const answer = (await getJson(config.jwksUrl)) as { keys?: Jwk[] };
  const list = Array.isArray(answer?.keys) ? answer.keys : [];
  let chosen: CryptoKey | null = null;
  for (const jwk of list) {
    if (!jwk?.kid || jwk.kty !== "RSA" || !jwk.n || !jwk.e) {
      continue;
    }
    if (jwk.alg && jwk.alg !== "RS256") {
      continue;
    }
    let key: CryptoKey;
    try {
      key = await crypto.subtle.importKey(
        "jwk",
        { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
    } catch {
      continue;
    }
    keys.set(jwk.kid, { key, readAt: now });
    if (jwk.kid === kid) {
      chosen = key;
    }
  }
  return chosen;
}

/// Read a JSON document from an address, with a short timeout.
async function fetchJson(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      throw new AuthError("The sign in keys could not be read from Clerk.", 503);
    }
    return await response.json();
  } catch (error) {
    if (error instanceof AuthError) {
      throw error;
    }
    throw new AuthError("The sign in keys could not be read from Clerk.", 503);
  } finally {
    clearTimeout(timer);
  }
}

/// The value of one part of a token, read as JSON.
function decodePart(part: string, what: string): unknown {
  try {
    const text = new TextDecoder().decode(base64UrlBytes(part));
    return JSON.parse(text);
  } catch {
    throw new AuthError(`That sign in token has an unreadable ${what}.`);
  }
}

/// Bytes of a base64url value, such as a signature or a token part.
export function base64UrlBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const full = padded + "=".repeat((4 - (padded.length % 4)) % 4);
  const binary = atob(full);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
