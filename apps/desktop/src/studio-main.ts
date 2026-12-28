// Author Studio at `/studio.html`.
//
// A signed out visitor, a reader and any account that is not a publisher or
// admin get a plain message and no author tools. A publisher sees only their
// own works, drafts, private stats and licence history. The Worker checks the
// role, ownership and licence on every request; the page never decides.

import { initLanguage } from "./i18n";
import { revealPage } from "./page-ready";
import { applyTheme, storedTheme } from "./theme";
import {
  acceptLicence,
  studioMe,
  studioOverview,
  StudioApiError,
  type PublisherMe,
  type StudioOverview,
} from "./studio/api";
import { renderBooks } from "./studio/books";
import { button, card, el, emptyState, errorState, link, loadingState, say } from "./studio/dom";
import { renderOverview, renderStats } from "./studio/overview";
import { renderSettings } from "./studio/settings";
import type { SectionContext, StudioActions } from "./studio/types";

await initLanguage();
applyTheme(storedTheme());

const root = document.querySelector<HTMLElement>("#app");
const TABS: [string, string][] = [
  ["overview", "Overview"],
  ["books", "Books"],
  ["sales", "Sales"],
  ["stats", "Stats"],
  ["reviews", "Reviews"],
  ["settings", "Settings"],
];

let me: PublisherMe | null = null;
let overview: StudioOverview | null = null;
let tab = "overview";
let bookId = "";
let bodyHost: HTMLElement | null = null;
let noticeHost: HTMLElement | null = null;
let statusHost: HTMLElement | null = null;
let tabRow: HTMLElement | null = null;

function readLocation(): void {
  const params = new URLSearchParams(window.location.search);
  const wanted = params.get("tab") ?? "overview";
  tab = TABS.some(([key]) => key === wanted) ? wanted : "overview";
  bookId = params.get("book") ?? "";
}

function writeLocation(): void {
  const params = new URLSearchParams();
  if (tab !== "overview") params.set("tab", tab);
  if (tab === "books" && bookId) params.set("book", bookId);
  const query = params.toString();
  window.history.replaceState(null, "", `/studio.html${query ? `?${query}` : ""}`);
}

function mountShell(title: string, signedIn: boolean): void {
  if (!root) return;
  document.title = signedIn ? "Author Studio - Lumcroft" : `${title} - Lumcroft`;
  const shell = el("div", "shell studio-shell");
  const top = el("header", "app-top studio-top");
  const brand = el("a", "studio-brand", "Lumcroft");
  brand.href = "/";
  const name = el("h1", "app-top-title", "Author Studio");
  const links = el("div", "app-top-action studio-top-links");
  if (signedIn) {
    links.append(
      link("Your shelf", "/shelf.html", "is-quiet"),
      link("Publisher page", "/publisher.html", "is-quiet"),
    );
  } else {
    links.append(link("Sign in", "/signin.html?next=/studio.html", "is-quiet"));
  }
  top.append(brand, name, links);
  const main = el("main", "studio-main");
  main.id = "main";
  main.tabIndex = -1;
  const page = el("div", "studio-page");
  noticeHost = el("p", "studio-message");
  noticeHost.hidden = true;
  tabRow = el("nav", "studio-tabs");
  tabRow.setAttribute("aria-label", "Author Studio sections");
  bodyHost = el("div", "studio-body");
  page.append(noticeHost, tabRow, bodyHost);
  main.append(page);
  shell.append(top, main);
  root.replaceChildren(shell);
  revealPage();
}

function mountTabs(): void {
  if (!tabRow) return;
  tabRow.replaceChildren();
  for (const [key, label] of TABS) {
    const node = button(label, "studio-tab", () => {
      void actions.go(key);
    });
    node.setAttribute("aria-pressed", String(tab === key));
    node.setAttribute("aria-current", tab === key ? "page" : "false");
    tabRow.append(node);
  }
  tabRow.hidden = me === null || overview === null;
}

function setNotice(text: string, isError = false): void {
  if (noticeHost) say(noticeHost, text, isError);
  if (statusHost) say(statusHost, text, isError);
}

function plainError(error: unknown): string {
  if (error instanceof StudioApiError) return error.message;
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return "Something went wrong. Try again.";
}

const actions: StudioActions = {
  async refresh() {
    if (!me) return;
    try {
      const next = await studioOverview();
      overview = next;
      if (me) me.licence = next.licence;
      render();
    } catch (error) {
      if (error instanceof StudioApiError && error.status === 401) {
        showSignedOut();
        return;
      }
      setNotice(plainError(error), true);
      renderError(plainError(error));
    }
  },
  async go(nextTab, nextBookId) {
    tab = TABS.some(([key]) => key === nextTab) ? nextTab : "overview";
    bookId = nextBookId ?? "";
    writeLocation();
    await actions.refresh();
  },
  async acceptLicence() {
    if (!me) return;
    await acceptLicence(me.terms.version, me.profile.display_name);
    await actions.refresh();
  },
  setStatus(text, isError = false) {
    setNotice(text, isError);
  },
};

function showSignedOut(): void {
  me = null;
  overview = null;
  mountShell("Sign in", false);
  if (!bodyHost) return;
  bodyHost.replaceChildren(
    emptyState(
      "Sign in to open Author Studio",
      "Author Studio is for publisher accounts. Sign in, or create an account and choose Publisher.",
      link("Sign in", "/signin.html?next=/studio.html", "is-primary"),
    ),
  );
}

function showForbidden(): void {
  me = null;
  overview = null;
  mountShell("Author Studio", false);
  if (!bodyHost) return;
  bodyHost.replaceChildren(
    emptyState(
      "Author Studio is for publishers",
      "This account is a reader account. Readers see only published works and public author pages. To publish, create or switch to a publisher account.",
      link("Publish on Lumcroft", "/publisher.html", "is-primary"),
    ),
  );
}

function renderError(text: string): void {
  if (!bodyHost) return;
  bodyHost.replaceChildren(
    errorState(text, () => {
      void load();
    }),
  );
}

function renderSales(): HTMLElement {
  const host = el("div", "studio-section");
  const intro = el("div", "studio-intro");
  const words = el("div");
  words.append(
    el("h2", "studio-heading", "Sales"),
    el("p", "studio-lead", "Sales, statements, the 50/50 split and payouts will appear here in the next release. Nothing on this screen is a real sale or a real payout."),
  );
  intro.append(words);
  host.append(intro);
  const { wrap, body } = card("Earnings placeholder", "The ledger foundation already records nothing until the sales wiring arrives.");
  body.append(
    emptyState(
      "Earnings are not shown yet",
      "When sales are connected, this section will show paid copies, refunds, net revenue, your 50% share and monthly statements. Until then, basic publishing stays free and no money moves through this page.",
    ),
  );
  host.append(wrap);
  return host;
}

function renderReviews(): HTMLElement {
  const host = el("div", "studio-section");
  const intro = el("div", "studio-intro");
  const words = el("div");
  words.append(
    el("h2", "studio-heading", "Reviews"),
    el("p", "studio-lead", "Public reader reviews and author replies arrive in a later release."),
  );
  intro.append(words);
  host.append(intro);
  const { wrap, body } = card("Reviews placeholder", "No public review tools are connected in this milestone.");
  body.append(
    emptyState(
      "No review tools yet",
      "Reader ratings that already exist stay private in your Stats. Public reviews, verified purchase labels, reports and replies arrive in the reader ecosystem release.",
    ),
  );
  host.append(wrap);
  return host;
}

function render(): void {
  if (!bodyHost || !me || !overview) return;
  mountTabs();
  const ctx: SectionContext = { overview, licence: overview.licence, actions };
  bodyHost.replaceChildren();
  if (tab === "books") {
    bodyHost.append(renderBooks(ctx, bookId));
  } else if (tab === "stats") {
    bodyHost.append(renderStats(ctx));
  } else if (tab === "settings") {
    bodyHost.append(renderSettings(ctx));
  } else if (tab === "sales") {
    bodyHost.append(renderSales());
  } else if (tab === "reviews") {
    bodyHost.append(renderReviews());
  } else {
    bodyHost.append(renderOverview(ctx));
  }
}

async function load(): Promise<void> {
  mountShell("Author Studio", false);
  if (!bodyHost) return;
  bodyHost.replaceChildren(loadingState("Author Studio"));
  try {
    me = await studioMe();
  } catch (error) {
    if (error instanceof StudioApiError && error.status === 401) {
      showSignedOut();
      return;
    }
    if (error instanceof StudioApiError && error.status === 403) {
      showForbidden();
      return;
    }
    renderError(plainError(error));
    return;
  }
  try {
    overview = await studioOverview();
    me.licence = overview.licence;
  } catch (error) {
    if (error instanceof StudioApiError && error.status === 401) {
      showSignedOut();
      return;
    }
    if (error instanceof StudioApiError && error.status === 403) {
      showForbidden();
      return;
    }
    renderError(plainError(error));
    return;
  }
  mountShell("Author Studio", true);
  mountTabs();
  render();
}

readLocation();
mountShell("Author Studio", false);
if (root) root.replaceChildren();
void load();
