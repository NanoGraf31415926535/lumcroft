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

// The door brings its own header, so the site header steps aside while the
// account is read. A signed-in visitor gets it back with the shell.
document.body.classList.add("account-open");
void bootApp()
  .then(() => {
    if (!document.querySelector(".account-gate")) {
      document.body.classList.remove("account-open");
    }
  })
  .catch(() => {
    document.body.classList.remove("account-open");
  });
