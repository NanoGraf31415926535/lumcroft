// The web entry: the landing page for a visitor, the shelf for an account.
//
// A visitor with no account sees the landing page first, not the door. The
// sign in and create account buttons open `/signin.html`. The shelf keeps the
// same header, with no landing footer, and its app fills the window.
//
// `/b/<CODE>` is a public share link. A visitor sees the book page without an
// account; a signed in visitor gets the same book inside the app shell.

import { initLanguage } from "./i18n";
import { authMe } from "./account/browser";
import { mountFrame } from "./site/frame";
import { landingPage } from "./site/landing";
import { applyTheme, storedTheme } from "./theme";
import { revealPage } from "./page-ready";
import { storeBookPage } from "./pages/store-book";
import type { PageHandlers } from "./pages/mod";
import { resolveShareCode, shareCodeFromPath, shareNotFoundPanel } from "./share-book";
import type { CatalogBook } from "./types";

await initLanguage();

// The service worker keeps the app shell and the default faces for the next
// visit, when there is no network. It caches the store index only after the
// Store page asks for it.
if ("serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}

const app = document.querySelector<HTMLElement>("#app");
const shareCode = shareCodeFromPath(window.location.pathname);

// The frame paints at once, so the first screen is never empty. The account is
// read behind it: a quick answer keeps a signed in visitor from seeing the
// landing page at all, and a slow one still gets the page while it loads.
mountFrame({ active: shareCode !== null ? "store" : "home" });

let painted = false;
let portal = false;

const paintLanding = () => {
  if (painted || portal || !app) {
    return;
  }
  painted = true;
  app.append(landingPage());
  revealPage();
};

const publicHandlers: PageHandlers = {
  openFile: () => window.location.assign("/signin.html"),
  openEntry: () => window.location.assign("/signin.html"),
  openDetails: () => window.location.assign("/signin.html"),
  openUrl: (url) => window.location.assign(url),
  ratingChanged: () => undefined,
  removeBook: () => undefined,
  addToCollection: () => undefined,
  saveSettings: () => undefined,
  setTheme: () => undefined,
  setName: () => undefined,
  goStore: () => window.location.assign("/#store"),
  goLibrary: () => window.location.assign("/signin.html"),
  goFolders: () => undefined,
  foldersChanged: () => undefined,
  goPage: () => undefined,
  openReaderPanel: () => window.location.assign("/signin.html"),
  goHelp: () => window.location.assign("/help.html"),
  goStats: () => window.location.assign("/signin.html"),
  replayGuide: () => undefined,
  storeAdded: () => undefined,
  openStoreBook: (book: CatalogBook) => {
    window.location.assign(book.share_code ? `/b/${book.share_code}` : "/#store");
  },
};

const paintShare = () => {
  if (painted || portal || !app) {
    return;
  }
  painted = true;
  const loading = document.createElement("div");
  loading.className = "page page-loading";
  loading.setAttribute("role", "status");
  loading.setAttribute("aria-label", "Opening the shared book.");
  const line = document.createElement("p");
  line.className = "subtle";
  line.textContent = "Opening the shared book…";
  loading.append(line);
  app.replaceChildren(loading);
  revealPage();
  if (!shareCode) {
    app.replaceChildren(shareNotFoundPanel({ signedIn: false }));
    return;
  }
  void resolveShareCode(shareCode)
    .then((book) => {
      if (portal || !app || !app.isConnected) {
        return;
      }
      app.replaceChildren(storeBookPage(book, publicHandlers));
      document.title = book.title;
    })
    .catch(() => {
      if (portal || !app || !app.isConnected) {
        return;
      }
      app.replaceChildren(shareNotFoundPanel({ signedIn: false }));
      document.title = "Book not found - Pagefold";
    });
};

const grace = window.setTimeout(shareCode !== null ? paintShare : paintLanding, 300);

void authMe()
  .catch(() => ({ signed_in: false, email: null, user_id: null, is_admin: false }))
  .then(async (account) => {
    window.clearTimeout(grace);
    if (!account.signed_in) {
      if (shareCode !== null) {
        paintShare();
      } else {
        paintLanding();
      }
      return;
    }
    // An account: the header drops its two buttons, and the shelf takes the
    // place of the landing page.
    portal = true;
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
        portal = false;
        painted = false;
        document.body.classList.remove("is-portal");
        mountFrame({ active: shareCode !== null ? "store" : "home" });
        if (app) {
          app.replaceChildren();
        }
        if (shareCode !== null) {
          paintShare();
        } else {
          paintLanding();
        }
        revealPage();
      });
  });
