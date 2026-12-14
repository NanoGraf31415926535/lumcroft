// The web entry: the same boot and the same pages, with no Tauri window.

import { bootApp } from "./boot";
import { applyTheme, storedTheme } from "./theme";

// The last theme paints at once, so a dark theme never opens on white paper.
applyTheme(storedTheme());

// The service worker keeps the app shell and the default faces for the next
// visit, when there is no network. It caches the store index only after the
// Store page asks for it.
if ("serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}

void bootApp();
