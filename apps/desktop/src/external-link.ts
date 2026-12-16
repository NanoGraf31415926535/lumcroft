// Only http and https addresses leave the reader.
//
// A link that sits in a book or a saved web page was written by whoever made
// that file, so it is checked before the page draws the anchor and again
// before the browser or the window opens the address. The desktop window uses
// the same rule in Rust.

const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);

/// The web address to open, or null when the value is not one.
export function safeExternalUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol) || !parsed.hostname) {
    return null;
  }
  return parsed.href;
}
