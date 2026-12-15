// Sharing, copying and the words that explain a shelf that cannot be written.
//
// The platform share sheet is reached through the Web Share API: on the web it
// opens the browser share sheet, on an iPhone and a Mac it is the system share
// sheet. Where there is no share sheet, the words are copied and a short toast
// says so. The helpers take the platform parts as arguments, so a test can
// prove every path without a window.

export interface SharePayload {
  title: string;
  text: string;
}

export interface ShareDependencies {
  share?: (payload: SharePayload) => Promise<void>;
  copy: (text: string) => Promise<boolean> | boolean;
  notify: (message: string) => void;
}

export type ShareOutcome = "shared" | "copied" | "cancelled" | "failed";

/// Share with the share sheet, or copy with a short toast when there is none.
export async function shareOrCopy(
  payload: SharePayload,
  deps: ShareDependencies,
): Promise<ShareOutcome> {
  if (deps.share) {
    try {
      await deps.share(payload);
      return "shared";
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      if (name === "AbortError") {
        return "cancelled";
      }
    }
  }
  let copied = false;
  try {
    copied = await deps.copy(payload.text);
  } catch {
    copied = false;
  }
  deps.notify(
    copied
      ? "Copied to the clipboard."
      : "Sharing is not available here, and the text could not be copied.",
  );
  return copied ? "copied" : "failed";
}

export interface CopyDependencies {
  writeText?: (text: string) => Promise<void>;
  fallback?: (text: string) => boolean;
}

function browserCopy(text: string): boolean {
  if (typeof document === "undefined" || !document.body) {
    return false;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "true");
  area.style.position = "fixed";
  area.style.left = "-10000px";
  area.style.top = "0";
  document.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}

/// Copy text with the clipboard API, then with the old browser path.
export async function copyToClipboard(
  text: string,
  deps: CopyDependencies = {},
): Promise<boolean> {
  const write =
    deps.writeText ??
    (typeof navigator !== "undefined" && navigator.clipboard?.writeText
      ? navigator.clipboard.writeText.bind(navigator.clipboard)
      : undefined);
  if (write) {
    try {
      await write(text);
      return true;
    } catch {
      // Fall through to the old path.
    }
  }
  try {
    if (deps.fallback) {
      return deps.fallback(text);
    }
    return browserCopy(text);
  } catch {
    return false;
  }
}

export function messageOf(error: unknown, fallback = "Something went wrong."): string {
  if (typeof error === "string") {
    return error.trim() || fallback;
  }
  if (error instanceof Error) {
    return error.message.trim() || fallback;
  }
  if (error && typeof error === "object" && "message" in error) {
    const text = String((error as { message?: unknown }).message ?? "").trim();
    if (text) {
      return text;
    }
  }
  return fallback;
}

/// Keep a clear sign-in sentence when a stored change was refused.
export function storageErrorMessage(error: unknown, fallback: string): string {
  const text = messageOf(error, "");
  if (/sign[\s-]?in|signed in|signed out|account/i.test(text)) {
    return text;
  }
  return text || fallback;
}
