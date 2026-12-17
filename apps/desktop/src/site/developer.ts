// The Developer page: who builds Pagefold, and why it exists.
//
// The portfolio keeps its own design. This page wears the look of Pagefold:
// the same frame, the same paper palette and the same type.

import { FORMAT_SENTENCE, SYNC_SENTENCE } from "../sync-copy";
import { SITE } from "./frame";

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

function link(label: string, href: string, outside = false): HTMLAnchorElement {
  const anchor = el("a", "site-button quiet", label);
  anchor.href = href;
  if (outside) {
    anchor.target = "_blank";
    anchor.rel = "noreferrer";
  }
  return anchor;
}

export function developerPage(): HTMLElement {
  const page = el("main", "site-main");
  page.id = "main";

  const head = el("div", "page-intro");
  head.append(
    el("h1", "page-title", "About the developer"),
    el("p", "page-lead", "Pagefold is built by one developer, in London."),
  );
  page.append(head);

  const card = el("div", "site-card developer-card");
  const who = el("div", "developer-who");
  who.append(
    el("p", "developer-name", "Artem Sakhniuk"),
    el("p", "developer-role", "Full-Stack Web Developer"),
    el("p", "developer-place", "London, United Kingdom"),
  );
  card.append(who);

  const prose = el("div", "prose developer-prose");
  prose.append(
    el(
      "p",
      undefined,
      "I build for the web, and I read a lot. Every reader I tried made the page busy: a shelf here, a sidebar there, a font that could not be changed. So Pagefold started as one document model for every format, and grew into a reader that keeps out of the way.",
    ),
    el(
      "p",
      undefined,
      `${FORMAT_SENTENCE} ${SYNC_SENTENCE} The store has free public domain books from Standard Ebooks, Project Gutenberg and Internet Archive, and books from writers. Some are free and some have a price set by the writer. The terminal reader and Folder books are desktop-only; the terminal opens the same shelf in plain text.`,
    ),
    el(
      "p",
      undefined,
      "Pagefold is free and open source under the MIT license. The reader and all its features are free, with no adverts, no tiers and no tracking. You can read the code, change it and keep it.",
    ),
  );
  card.append(prose);

  const updates = el("p", "page-note");
  const updatesLink = el("a", undefined, "See what's new in Pagefold");
  updatesLink.href = SITE.whatsNew;
  updates.append(updatesLink);
  card.append(updates);

  const links = el("div", "developer-links");
  links.append(
    link("Portfolio", SITE.portfolio, true),
    link("GitHub", SITE.profile, true),
    link("LinkedIn", SITE.linkedin, true),
  );
  const mail = link(SITE.email, `mailto:${SITE.email}`);
  links.append(mail);
  card.append(links);

  const contact = el("p", "developer-contact");
  const contactLink = el("a", undefined, "Send a message");
  contactLink.href = SITE.contact;
  contact.append(document.createTextNode("A question, a bug or a book that should be in the store: "), contactLink, document.createTextNode("."));
  card.append(contact);

  page.append(card);
  return page;
}
