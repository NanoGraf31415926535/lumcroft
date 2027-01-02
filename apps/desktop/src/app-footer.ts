// The footer inside every signed-in app shell.
//
// It carries the public page links of the site footer, in the same words and
// at the same addresses, so those links live in one place in the app. Home and
// Store are left out because they already sit in the rail.

import "./app-footer.css";
import { SITE } from "./site-info";

export interface AppFooterLink {
  label: string;
  href: string;
  outside?: boolean;
  guide?: boolean;
}

export interface AppFooterColumn {
  title: string;
  links: AppFooterLink[];
}

/// The same columns of the site footer, without the two app rail pages.
export const APP_FOOTER_COLUMNS: AppFooterColumn[] = [
  {
    title: "Product",
    links: [
      { label: "What's new", href: SITE.whatsNew },
      { label: "Community", href: SITE.community },
      { label: "Fanbases", href: SITE.fanbases },
      { label: "Help", href: SITE.help, guide: true },
      { label: "Donate", href: SITE.donate },
    ],
  },
  {
    title: "Company",
    links: [
      { label: "About the developer", href: SITE.developer },
      { label: "Contact", href: SITE.contact },
      { label: "Privacy", href: SITE.privacy },
      { label: "Community rules", href: SITE.rules },
      { label: "Report abuse or copyright", href: SITE.report },
    ],
  },
  {
    title: "Code",
    links: [
      { label: "GitHub repository", href: SITE.github, outside: true },
      { label: "MIT license", href: SITE.licence, outside: true },
    ],
  },
];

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

/// Build one app footer. The year is passed in so the test has no clock.
export function createAppFooter(year: number = new Date().getFullYear()): HTMLElement {
  const footer = el("footer", "app-footer");
  footer.setAttribute("aria-label", "Lumcroft links");

  const top = el("div", "app-footer-top");
  const about = el("div", "app-footer-about");
  about.append(
    el("p", "app-footer-name", "Lumcroft"),
    el("p", "app-footer-line", "A calm reader for books, pages and every format."),
  );
  top.append(about);

  for (const column of APP_FOOTER_COLUMNS) {
    const nav = el("nav", "app-footer-column");
    nav.setAttribute("aria-label", column.title);
    nav.append(el("h2", "app-footer-title", column.title));
    for (const link of column.links) {
      const anchor = el("a", "app-footer-link", link.label);
      anchor.href = link.href;
      if (link.outside) {
        anchor.setAttribute("target", "_blank");
        anchor.setAttribute("rel", "noreferrer");
      }
      if (link.guide) {
        anchor.dataset.guide = "help";
      }
      nav.append(anchor);
    }
    top.append(nav);
  }
  footer.append(top);

  const end = el("div", "app-footer-end");
  end.append(
    el("p", "app-footer-note", `\u00a9 ${year} Lumcroft, free and open source`),
    el("p", "app-footer-note", "Made in London"),
  );
  footer.append(end);
  return footer;
}
