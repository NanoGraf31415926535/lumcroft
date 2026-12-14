// The web entry: the landing page for a visitor, the shelf for an account.
//
// A visitor with no account sees the landing page first, not the door. The
// sign in and create account buttons open `/signin.html`. The shelf keeps the
// same header and footer, so the product looks the same from the first screen
// to the last page of a book.

import { bootApp } from "./boot";
import { accountOf, loadClerk } from "./account/clerk";
import { mountFrame } from "./site/frame";
import { landingPage } from "./site/landing";
import { applyTheme, storedTheme } from "./theme";

// The service worker keeps the app shell and the default faces for the next
// visit, when there is no network. It caches the store index only after the
// Store page asks for it.
if ("serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}

const app = document.querySelector<HTMLElement>("#app");

// The frame paints at once, so the first screen is never empty. The account is
// read behind it: a quick answer keeps a signed in visitor from seeing the
// landing page at all, and a slow one still gets the page while Clerk loads.
mountFrame({ active: "home" });

let painted = false;
const paintLanding = () => {
  if (painted || !app) {
    return;
  }
  painted = true;
  app.append(landingPage());
};
const grace = window.setTimeout(paintLanding, 300);

void loadClerk()
  .catch(() => null)
  .then(async (clerk) => {
    window.clearTimeout(grace);
    const account = clerk?.session ? await accountOf(clerk).catch(() => null) : null;
    if (!account?.signed_in) {
      paintLanding();
      return;
    }
    // An account: the header drops its two buttons, and the shelf takes the
    // place of the landing page.
    mountFrame({ portal: true });
    document.body.classList.add("is-portal");
    applyTheme(storedTheme());
    void bootApp()
      .then(() => {
        // The skip link of the frame lands on the page that is open.
        const main = document.querySelector<HTMLElement>(".shell > main");
        if (main) {
          main.id = "main";
          main.tabIndex = -1;
        }
      })
      .catch(() => {
        document.body.classList.remove("is-portal");
      });
  });
