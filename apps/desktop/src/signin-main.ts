// The door has its own page, `/signin.html`, so the landing page can stay a
// landing page. `?create=1` opens the create account side of the same card.
//
// When the sign in finishes, the browser goes straight into the signed in app
// shell, on the library page unless a safe `?next=` asks for another app page.
// A signed in visitor who opens this page again goes straight there too.

import { authMe } from "./account/browser";
import { initLanguage } from "./i18n";
import { postSignInTarget } from "./post-signin";
import { signInScreen, signInStatus } from "./account/screen";
import { applyTheme, storedTheme } from "./theme";
import { revealPage } from "./page-ready";

await initLanguage();
applyTheme(storedTheme());

const root = document.querySelector<HTMLElement>("#app");
if (root) {
  const params = new URLSearchParams(window.location.search);
  const create = params.has("create");
  const resetToken = params.get("reset") ?? undefined;
  const destination = postSignInTarget(window.location.search);
  // The card shows a loading line at once, so the page is never blank while
  // the Worker says who is signed in.
  signInStatus(root, { text: "Checking your sign in…" });
  revealPage();
  void authMe()
    .then((me) => {
      if (me.signed_in) {
        window.location.assign(destination);
        return;
      }
      signInScreen(root, {
        onSignedIn: () => window.location.assign(destination),
        create,
        resetToken,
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
