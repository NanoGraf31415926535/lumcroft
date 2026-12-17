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
import type { PageHandlers } from "./pages/mod";
import type { CatalogBook } from "./types";

await initLanguage();

// The service worker keeps the app shell and the default faces for the next
// visit, when there is no network. It caches the store index only after the
// Store page asks for it.
if ("serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}

const app = document.querySelector<HTMLElement>("#app");
// A share link is `/b/<CODE>`. The share page code loads only for that path, so
// the landing page keeps its small first load.
const isSharePath = /^\/b(?:\/|$)/.test(window.location.pathname);

// The frame paints at once, so the first screen is never empty. The account is
// read behind it: a quick answer keeps a signed in visitor from seeing the
// landing page at all, and a slow one still gets the page while it loads.
mountFrame({ active: isSharePath ? "store" : "home" });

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
  void Promise.all([import("./share-book"), import("./pages/store-book")])
    .then(async ([share, store]) => {
      if (portal || !app || !app.isConnected) {
        return;
      }
      const shareCode = share.shareCodeFromPath(window.location.pathname);
      if (!shareCode) {
        app.replaceChildren(share.shareNotFoundPanel({ signedIn: false }));
        document.title = "Book not found - Pagefold";
        return;
      }
      try {
        const book = await share.resolveShareCode(shareCode);
        if (portal || !app || !app.isConnected) {
          return;
        }
        app.replaceChildren(store.storeBookPage(book, publicHandlers));
        document.title = book.title;
      } catch {
        if (portal || !app || !app.isConnected) {
          return;
        }
        app.replaceChildren(share.shareNotFoundPanel({ signedIn: false }));
        document.title = "Book not found - Pagefold";
      }
    })
    .catch(() => {
      if (portal || !app || !app.isConnected) {
        return;
      }
      const fallback = document.createElement("div");
      fallback.className = "page share-missing";
      const card = document.createElement("section");
      card.className = "share-missing-card";
      const title = document.createElement("h1");
      title.className = "details-title";
      title.textContent = "Book not found";
      const text = document.createElement("p");
      text.className = "share-missing-text";
      text.textContent = "This share link does not point to a published book.";
      const store = document.createElement("a");
      store.className = "button share-store-link";
      store.href = "/#store";
      store.textContent = "Go to the store";
      card.append(title, text, store);
      fallback.append(card);
      app.replaceChildren(fallback);
      document.title = "Book not found - Pagefold";
    });
};

const grace = window.setTimeout(isSharePath ? paintShare : paintLanding, 300);

void authMe()
  .catch(() => ({ signed_in: false, email: null, user_id: null, is_admin: false }))
  .then(async (account) => {
    window.clearTimeout(grace);
    if (!account.signed_in) {
      if (isSharePath) {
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
        mountFrame({ active: isSharePath ? "store" : "home" });
        if (app) {
          app.replaceChildren();
        }
        if (isSharePath) {
          paintShare();
        } else {
          paintLanding();
        }
        revealPage();
      });
  });
