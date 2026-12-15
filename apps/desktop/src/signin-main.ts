// The door has its own page, `/signin.html`, so the landing page can stay a
// landing page. `?create=1` opens the create account side of the same card.
//
// When the sign in finishes, the browser goes to `/shelf.html`, which shows
// the shelf of the account. A signed in visitor who opens this page again goes
// straight there.

import { authMe } from "./account/browser";
import { signInScreen } from "./account/screen";
import { applyTheme, storedTheme } from "./theme";

applyTheme(storedTheme());

const root = document.querySelector<HTMLElement>("#app");
if (root) {
  const create = new URLSearchParams(window.location.search).has("create");
  void authMe()
    .catch(() => ({ signed_in: false, email: null, user_id: null }))
    .then((me) => {
      if (me.signed_in) {
        window.location.assign("/shelf.html");
        return;
      }
      signInScreen(root, {
        onSignedIn: () => window.location.assign("/shelf.html"),
        create,
      });
    });
}
