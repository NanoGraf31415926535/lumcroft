// Formatting and status helpers for API keys in the app.
// Keep the key itself masked everywhere except the one-time reveal after create or rotate.

export function maskApiKey(key: string): string {
  const value = key.trim();
  if (!value) return "";
  const prefix = value.slice(0, 12);
  const tail = value.slice(-4);
  if (value.length <= 16) return "••••••••";
  return `${prefix}...${tail}`;
}

export function maskKeyPrefix(prefix: string | null | undefined): string {
  const value = (prefix ?? "").trim();
  if (!value) return "—";
  if (value.includes("...")) return value;
  return value.endsWith("_") ? `${value}...` : `${value}_...`;
}

export type KeyStatus = "active" | "expired";

export function keyStatusCode(expiresAt: string | null | undefined, now = new Date()): KeyStatus {
  if (!expiresAt) return "active";
  const time = Date.parse(expiresAt);
  if (Number.isNaN(time)) return "active";
  return time <= now.getTime() ? "expired" : "active";
}

export function keyStatusLabel(status: KeyStatus): string {
  return status === "expired" ? "Expired" : "Active";
}