// The frame of the site: one header and one footer, on every page.
//
// The landing page, the Help page, the Contact page, the Privacy page, the
// Developer page and the 404 page draw the same two pieces, so the product
// looks the same from the first screen to the last page of a book. The signed
// in shelf has no public site frame: the app draws its own top bar and
// sidebar, so public links never sit inside the app.
//
// Every colour comes from `themes.json` through `theme.ts`. The site wears the
// paper palette of the brand.

import { languagePicker } from "../language-picker";
import { themeVariables } from "../theme";

/// The real places of the product, in one list, so no address is typed twice.
export const SITE = {
  origin: "https://pagefold-23p.pages.dev",
  github: "https://github.com/NanoGraf31415926535/pagefold",
  profile: "https://github.com/NanoGraf31415926535",
  licence: "https://github.com/NanoGraf31415926535/pagefold/blob/main/LICENSE",
  email: "artemsakhnyuk33@gmail.com",
  phone: "",
  linkedin: "https://www.linkedin.com/in/artem-sakhniuk-0851b4231/",
  portfolio: "https://nanograf31415926535.github.io/artem-sakhniuk.github.io/",
  help: "/help.html",
  contact: "/contact.html",
  privacy: "/privacy.html",
  developer: "/developer.html",
  signIn: "/signin.html",
  create: "/signin.html?create=1",
} as const;

export type SitePage = "home" | "store" | "help" | "contact" | "privacy" | "developer";

interface FrameOptions {
  /// The link that is where the visitor is now.
  active?: SitePage;
  /// The shelf: no sign in buttons, no footer, and the store link opens the
  /// app page.
  portal?: boolean;
}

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

/// The mark and the name, which is the one brand of the product.
export function brand(): HTMLAnchorElement {
  const link = el("a", "site-brand");
  link.href = "/";
  const mark = el("img", "site-mark");
  mark.src = "/icons/logo-mark.png";
  mark.alt = "";
  mark.width = 28;
  mark.height = 28;
  link.append(mark, el("span", "site-name", "Pagefold"));
  return link;
}

function navLink(label: string, href: string, active: boolean): HTMLAnchorElement {
  const link = el("a", "site-link", label);
  link.href = href;
  if (active) {
    link.setAttribute("aria-current", "page");
  }
  return link;
}

/// The header of every page: the brand, the four links and the two buttons.
export function siteHeader(options: FrameOptions = {}): HTMLElement {
  const active = options.active ?? null;
  const portal = options.portal === true;
  const header = el("header", "site-top");
  header.append(brand());

  if (!portal) {
    const nav = el("nav", "site-nav");
    nav.setAttribute("aria-label", "Site");
    nav.append(
      navLink("Home", "/", active === "home"),
      navLink("Store", "/#store", active === "store"),
      navLink("Help", SITE.help, active === "help"),
      navLink("Contact", SITE.contact, active === "contact"),
    );
    header.append(nav);

    const auth = el("div", "site-auth");
    const signIn = el("a", "site-button quiet", "Sign in");
    signIn.href = SITE.signIn;
    const create = el("a", "site-button", "Create account");
    create.href = SITE.create;
    auth.append(signIn, create);
    header.append(auth);
  }
  return header;
}

/// One column of the footer: a quiet heading and its links.
function footColumn(title: string, links: { label: string; href: string; outside?: boolean }[]) {
  const column = el("nav", "site-foot-column");
  column.setAttribute("aria-label", title);
  column.append(el("h2", "site-foot-title", title));
  for (const link of links) {
    const anchor = el("a", "site-foot-link", link.label);
    anchor.href = link.href;
    if (link.outside) {
      anchor.target = "_blank";
      anchor.rel = "noreferrer";
    }
    column.append(anchor);
  }
  return column;
}

/// The footer of every page: four columns, the year, and the place.
export function siteFooter(options: FrameOptions = {}): HTMLElement {
  const portal = options.portal === true;
  const footer = el("footer", "site-foot");
  const top = el("div", "site-foot-top");

  const about = el("div", "site-foot-about");
  about.append(el("p", "site-foot-name", "Pagefold"), el("p", "site-foot-line", "A calm reader for books, pages and every format."));
  top.append(about);

  top.append(
    footColumn("Product", [
      { label: "Home", href: "/" },
      { label: "Store", href: portal ? "/?page=store" : "/#store" },
      { label: "Help", href: SITE.help },
    ]),
    footColumn("Company", [
      { label: "About the developer", href: SITE.developer },
      { label: "Contact", href: SITE.contact },
      { label: "Privacy", href: SITE.privacy },
    ]),
    footColumn("Code", [
      { label: "GitHub repository", href: SITE.github, outside: true },
      { label: "MIT license", href: SITE.licence, outside: true },
    ]),
  );
  footer.append(top);

  const end = el("div", "site-foot-end");
  const year = new Date().getFullYear();
  end.append(
    el("p", "site-foot-note", `\u00a9 ${year} Pagefold, free and open source`),
    el("p", "site-foot-note", "Made in London"),
    languagePicker({ compact: true }),
  );
  footer.append(end);
  return footer;
}

/// Put the frame on a page, once. The skip link comes before everything.
export function mountFrame(options: FrameOptions = {}): void {
  const root = document.documentElement;
  const palette = themeVariables("leather");
  for (const [name, value] of Object.entries(palette)) {
    root.style.setProperty(name, value);
  }
  root.dataset.mode = "dark";
  root.style.colorScheme = "dark";
  const bar = palette["--header-bg"] ?? palette["--bg"] ?? "";
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.content = bar;
  }

  const body = document.body;
  body.classList.add("has-site-frame");
  // The frame is drawn once per page, and again when the header must drop its
  // two buttons for an account.
  for (const old of document.querySelectorAll(".skip-link, .site-top, .site-foot")) {
    old.remove();
  }
  const skip = el("a", "skip-link", "Skip to content");
  skip.href = "#main";
  if (options.portal) {
    body.prepend(skip);
  } else {
    body.prepend(skip, siteHeader(options));
    body.append(siteFooter(options));
  }
}
