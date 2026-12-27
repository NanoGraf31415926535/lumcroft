// The pages of the site that are not the app: Contact, Privacy, Developer and
// the 404 page. Each HTML file names its page in `data-page`, so one entry
// serves all four and the build keeps them static.

import { contactPage } from "./contact";
import { developerPage } from "./developer";
import { developersPage } from "./developers";
import { downloadPage, refreshDownloadSizes } from "./download";
import { mountFrame } from "./frame";
import type { SitePage } from "./frame";
import { privacyPage } from "./privacy";
import { termsPage } from "./terms";
import { initLanguage } from "../i18n";
import { revealPage } from "../page-ready";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

/// The 404 page: one sentence, and the three places that do exist.
function notFoundPage(): HTMLElement {
  const page = el("main", "site-main site-narrow");
  page.id = "main";
  const head = el("div", "page-intro");
  head.append(
    el("p", "not-found-mark", "404"),
    el("h1", "page-title", "This page is not on the shelf"),
    el(
      "p",
      "page-lead",
      "The address is wrong, or the page has moved. The books are still where they were.",
    ),
  );
  const actions = el("div", "hero-actions");
  const home = el("a", "site-button site-button-large", "Open Lumcroft");
  home.href = "/";
  const help = el("a", "site-button quiet", "Help");
  help.href = "/help.html";
  const contact = el("a", "site-button quiet", "Contact");
  contact.href = "/contact.html";
  actions.append(home, help, contact);
  head.append(actions);
  page.append(head);
  return page;
}

await initLanguage();

const root = document.querySelector<HTMLElement>("#site");
if (root) {
  const name = document.body.dataset.page ?? "";
  document.body.classList.add("site-doc");
  let page: HTMLElement;
  let active: SitePage | undefined;
  if (name === "contact") {
    page = contactPage();
    active = "contact";
  } else if (name === "privacy") {
    page = privacyPage();
    active = "privacy";
  } else if (name === "terms") {
    page = termsPage();
    active = "terms";
  } else if (name === "developer") {
    page = developerPage();
    active = "developer";
  } else if (name === "developers") {
    page = developersPage();
    active = "developers";
  } else if (name === "download") {
    page = downloadPage();
    active = "download";
    void refreshDownloadSizes();
  } else {
    page = notFoundPage();
  }
  mountFrame({ active, portal: false });
  root.append(page);
  revealPage();
}
