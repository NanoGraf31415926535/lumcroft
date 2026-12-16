// The web entry: the landing page for a visitor, the shelf for an account.
//
// A visitor with no account sees the landing page first, not the door. The
// sign in and create account buttons open `/signin.html`. The shelf keeps the
// same header, with no landing footer, and its app fills the window.

import { initLanguage } from "./i18n";
import { authMe } from "./account/browser";
import { mountFrame } from "./site/frame";
import { landingPage } from "./site/landing";
import { applyTheme, storedTheme } from "./theme";
import { revealPage } from "./page-ready";

await initLanguage();

// The service worker keeps the app shell and the default faces for the next
// visit, when there is no network. It caches the store index only after the
// Store page asks for it.
if ("serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}

const app = document.querySelector<HTMLElement>("#app");

// The frame paints at once, so the first screen is never empty. The account is
// read behind it: a quick answer keeps a signed in visitor from seeing the
// landing page at all, and a slow one still gets the page while it loads.
mountFrame({ active: "home" });

let painted = false;
const paintLanding = () => {
  if (painted || !app) {
    return;
  }
  painted = true;
  app.append(landingPage());
  revealPage();
};
const grace = window.setTimeout(paintLanding, 300);

void authMe()
  .catch(() => ({ signed_in: false, email: null, user_id: null, is_admin: false }))
  .then(async (account) => {
    window.clearTimeout(grace);
    if (!account.signed_in) {
      paintLanding();
      return;
    }
    // An account: the header drops its two buttons, and the shelf takes the
    // place of the landing page.
    mountFrame({ portal: true });
    document.body.classList.add("is-portal");
    applyTheme(storedTheme());
    void import("./boot")
      .then(({ bootApp }) => bootApp())
      .then(() => {
        // The skip link of the frame lands on the page that is open.
        const main = document.querySelector<HTMLElement>(".shell > main");
        if (main) {
          main.id = "main";
          main.tabIndex = -1;
        }
        revealPage();
      })
      .catch(() => {
        // The shelf could not open: put the public page back so the window
        // never ends on an empty root.
        document.body.classList.remove("is-portal");
        mountFrame({ active: "home" });
        if (app) {
          app.replaceChildren(landingPage());
        }
        painted = true;
        revealPage();
      });
  });
