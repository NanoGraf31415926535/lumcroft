// The plain rules of how an API key is shown in Settings and the admin panel.
//
// A full key is never drawn as it is. The mask keeps the short Lumcroft prefix,
// the first four letters of the key id and the last four characters, such as
// `lum_live_7f3a...9c2d`. The list of keys holds only the stored prefix, which
// is masked to `lum_live_7f3a...`.

import type { ApiKeyRow } from "./account/api-keys";

/// The masked form of a full key. The secret never appears in full.
export function maskApiKey(key: string): string {
  const text = key.trim();
  if (!text) {
    return "";
  }
  const head = "lum_live_";
  if (text.startsWith(head)) {
    const rest = text.slice(head.length);
    if (rest.length <= 8) {
      return `${head}${rest.slice(0, 4)}...`;
    }
    return `${head}${rest.slice(0, 4)}...${rest.slice(-4)}`;
  }
  if (text.length <= 8) {
    return `${text.slice(0, 4)}...`;
  }
  return `${text.slice(0, 4)}...${text.slice(-4)}`;
}

/// The short masked form of the stored key prefix.
export function maskKeyPrefix(prefix: string): string {
  const text = prefix.trim();
  if (!text) {
    return "";
  }
  const head = "lum_live_";
  if (text.startsWith(head)) {
    const rest = text.slice(head.length).replace(/_+$/, "");
    return `${head}${rest.slice(0, 4)}...`;
  }
  if (text.length <= 8) {
    return `${text.slice(0, 4)}...`;
  }
  return `${text.slice(0, 4)}...${text.slice(-4)}`;
}

/// The status shown on a key row. A past expiry date always reads as expired.
export function keyStatusCode(key: ApiKeyRow, now = Date.now()): string {
  if (key.status === "revoked") {
    return key.revoked_reason === "exposed" ? "exposed" : "revoked";
  }
  if (key.status === "expired") {
    return "expired";
  }
  const expires = typeof key.expires_at === "string" ? Date.parse(key.expires_at) : Number.NaN;
  if (Number.isFinite(expires) && expires <= now) {
    return "expired";
  }
  return "active";
}

/// The word on the status pill for a key row.
export function keyStatusLabel(key: ApiKeyRow, now = Date.now()): string {
  switch (keyStatusCode(key, now)) {
    case "exposed":
      return "Revoked · exposed";
    case "revoked":
      return "Revoked";
    case "expired":
      return "Expired";
    default:
      return "Active";
  }
}
