// The door has its own page, `/signin.html`, so the landing page can stay a
// landing page. `?create=1` opens the create account side of the same card.
//
// When the sign in finishes, the browser goes to `/shelf.html`, which shows
// the shelf of the account. A signed in visitor who opens this page again goes
// straight there.

import { authMe } from "./account/browser";
import { initLanguage } from "./i18n";
import { signInScreen, signInStatus } from "./account/screen";
import { applyTheme, storedTheme } from "./theme";
import { revealPage } from "./page-ready";

await initLanguage();
applyTheme(storedTheme());

const root = document.querySelector<HTMLElement>("#app");
if (root) {
  const create = new URLSearchParams(window.location.search).has("create");
  // The card shows a loading line at once, so the page is never blank while
  // the Worker says who is signed in.
  signInStatus(root, { text: "Checking your sign in…" });
  revealPage();
  void authMe()
    .then((me) => {
      if (me.signed_in) {
        window.location.assign("/shelf.html");
        return;
      }
      signInScreen(root, {
        onSignedIn: () => window.location.assign("/shelf.html"),
        create,
      });
    })
    .catch((failure: unknown) => {
      const text =
        failure instanceof Error && failure.message
          ? failure.message
          : "The sign in could not be checked. Try again.";
      signInStatus(root, {
        text,
        failed: true,
        onRetry: () => window.location.reload(),
      });
    });
}
