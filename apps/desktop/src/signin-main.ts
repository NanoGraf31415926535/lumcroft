// The door has its own page, `/signin.html`, so the landing page can stay a
// landing page. `?create=1` opens the create account side of the same card.
//
// The door keeps no account of its own: when Clerk finishes, the browser goes
// to `/`, where the shelf opens.

import { signInScreen } from "./account/screen";
import { applyTheme, storedTheme } from "./theme";

applyTheme(storedTheme());

const root = document.querySelector<HTMLElement>("#app");
if (root) {
  const create = new URLSearchParams(window.location.search).has("create");
  signInScreen(root, {
    onSignedIn: () => window.location.assign("/"),
    create,
  });
}
