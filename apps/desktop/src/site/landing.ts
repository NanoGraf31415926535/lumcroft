// The landing page: what Pagefold is, a working demo, and the way in.
//
// A signed-out visitor sees this page first, not the door. The sign in and
// create account buttons open the door. Every section is built from the app's
// own pieces: the theme palette, the icons and the type scale.

import { icon, ICON_SIZE } from "../icons";
import type { IconName } from "../icons";
import { readerDemo } from "./demo";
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

function action(label: string, href: string, kind: "primary" | "quiet" = "primary"): HTMLAnchorElement {
  const link = el("a", `site-button ${kind}`, label);
  link.href = href;
  if (kind === "primary") {
    link.classList.add("site-button-large");
  }
  return link;
}

function section(id: string, title: string, line?: string): HTMLElement {
  const box = el("section", "site-section");
  box.id = id;
  box.append(el("h2", "site-section-title", title));
  if (line) {
    box.append(el("p", "site-section-line", line));
  }
  return box;
}

/// One feature of the strip: a small mark, a name and one short sentence.
function feature(name: IconName, title: string, line: string): HTMLElement {
  const card = el("div", "feature");
  const mark = el("div", "feature-mark");
  mark.append(icon(name, { size: ICON_SIZE.feature }));
  card.append(mark, el("h3", "feature-title", title), el("p", "feature-line", line));
  return card;
}

/// One book of the store preview: a typographic cover, a title, an author.
function bookPreview(title: string, author: string, mark: string): HTMLElement {
  const card = el("a", "preview-book");
  card.href = SITE.signIn;
  const cover = el("div", "preview-cover");
  cover.append(el("span", "preview-mark", mark), el("span", "preview-title", title));
  card.append(cover, el("p", "preview-author", author));
  return card;
}

const BOOKS: { title: string; author: string; mark: string }[] = [
  { title: "Moby-Dick; or, The Whale", author: "Herman Melville", mark: "MD" },
  { title: "Frankenstein; or, The modern Prometheus", author: "Mary Wollstonecraft Shelley", mark: "F" },
  { title: "Alice's Adventures in Wonderland", author: "Lewis Carroll", mark: "AA" },
  { title: "Pride and Prejudice", author: "Jane Austen", mark: "PP" },
];

const FEATURES: { name: IconName; title: string; line: string }[] = [
  {
    name: "library",
    title: "Reads every format",
    line: "EPUB, PDF, Markdown, HTML, DOCX and plain text in one reader.",
  },
  {
    name: "read",
    title: "Two-page spread",
    line: "A spread on a wide window, one page on a phone.",
  },
  {
    name: "themes",
    title: "Themes",
    line: "Twenty-four looks, from leather and paper to night, and one for high contrast.",
  },
  {
    name: "listen",
    title: "Read aloud",
    line: "The reader speaks the page with the voice of the computer.",
  },
  {
    name: "store",
    title: "Free books",
    line: "A store of public domain books from four real sources.",
  },
  {
    name: "chart",
    title: "Terminal reader",
    line: "The same books in a terminal, in plain text.",
  },
  {
    name: "refresh",
    title: "Sync",
    line: "Your shelf and your place live in your account.",
  },
];

/// The landing page, for a visitor with no account.
export function landingPage(): HTMLElement {
  const page = el("main", "site-main");
  page.id = "main";

  // The hero: one line, one sentence, and the reader itself.
  const hero = el("section", "site-hero");
  const words = el("div", "hero-words");
  words.append(el("p", "hero-kicker", "Free and open source"));
  words.append(
    el("h1", "hero-title", "Pagefold. Any file or web page, read like a book."),
  );
  words.append(
    el(
      "p",
      "hero-line",
      "A leather desk, cream paper and one amber thread. Read EPUB, PDF, DOCX, Markdown, web pages and comics in one quiet reader, with free books and your own files.",
    ),
  );
  const heroActions = el("div", "hero-actions");
  heroActions.append(
    action("Open page", SITE.signIn),
    action("Paste a web address", SITE.signIn, "quiet"),
    action("Choose a file", SITE.signIn, "quiet"),
  );
  const about = el("p", "hero-about");
  const aboutLink = el("a", undefined, "About the developer");
  aboutLink.href = SITE.developer;
  about.append(document.createTextNode("Built in London by "), aboutLink, document.createTextNode("."));
  words.append(heroActions, about);

  const stage = el("div", "hero-stage");
  stage.append(readerDemo());
  hero.append(words, stage);
  page.append(hero);

  // The recent books, in the same row the app shows after a first read.
  const recent = section("continue", "Continue reading", "The books you left open, with the page you reached.");
  const recentRow = el("div", "continue-row");
  for (const book of [
    { title: "Moby-Dick; or, The Whale", author: "Herman Melville", format: "EPUB", percent: 2, mark: "MD" },
    { title: "Quarterly report", author: "Saved PDF", format: "PDF", percent: 64, mark: "QR" },
    { title: "The quiet web", author: "Saved article", format: "WEB", percent: 0, mark: "W" },
  ]) {
    const card = el("a", "continue-preview");
    card.href = SITE.signIn;
    const cover = el("div", "preview-cover");
    cover.append(el("span", "preview-mark", book.mark), el("span", "preview-title", book.title));
    const body = el("div");
    body.append(
      el("p", "continue-preview-title", book.title),
      el("p", "continue-preview-meta", `${book.format} · ${book.author}`),
      el("p", "continue-preview-percent", `${book.percent}% read`),
    );
    card.append(cover, body);
    recentRow.append(card);
  }
  recent.append(recentRow);
  page.append(recent);

  // What it does: seven real features, each with its own mark.
  const what = section("features", "What it does", "Small parts that work together, with no accounts to upgrade and no adverts.");
  const strip = el("div", "feature-grid");
  for (const one of FEATURES) {
    strip.append(feature(one.name, one.title, one.line));
  }
  what.append(strip);
  page.append(what);

  // The store preview: four real books from the catalog.
  const store = section(
    "store",
    "A store of free books",
    "Every book is free. Pagefold lists public domain books from Standard Ebooks, Project Gutenberg, Internet Archive and Ebooks libres et gratuits.",
  );
  const shelf = el("div", "preview-grid");
  for (const book of BOOKS) {
    shelf.append(bookPreview(book.title, book.author, book.mark));
  }
  store.append(shelf);
  const storeLine = el("p", "store-line");
  const storeLink = el("a", undefined, "Sign in to open the store");
  storeLink.href = SITE.signIn;
  storeLine.append(storeLink, document.createTextNode(" — it is free, and it stays free."));
  store.append(storeLine);
  page.append(store);

  // The terminal tease: the same shelf, in a terminal.
  const terminal = section(
    "terminal",
    "The same reader in a terminal",
    "Pagefold has a terminal reader too. It reads the same shelf and keeps the same place, in plain text.",
  );
  const block = el("pre", "terminal-block");
  block.append(
    el("code", undefined, "$ pagefold read moby-dick\nChapter 1. Loomings\n\nCall me Ishmael. Some years ago—never mind how long\nprecisely—having little or no money in my purse, and\nnothing particular to interest me on shore, I thought\nI would sail about a little and see the watery part of\nthe world.\n\n[q] quit   [n] next page   [t] theme   [g] go to"),
  );
  terminal.append(block);
  const terminalLine = el("p", "terminal-line");
  const terminalLink = el("a", undefined, "Read the Help page");
  terminalLink.href = SITE.help;
  terminalLine.append(document.createTextNode("The terminal reader is part of the same program. "), terminalLink, document.createTextNode(" for the keys."));
  terminal.append(terminalLine);
  page.append(terminal);

  // The price: one sentence, and the licence.
  const price = section("price", "Free, and open source");
  const priceCard = el("div", "price-card");
  priceCard.append(
    el("p", "price-figure", "£0"),
    el(
      "p",
      "price-line",
      "Pagefold is free to use, with no tiers, no trial and no adverts. The code is open source under the MIT license, so you can read it, change it and keep it.",
    ),
  );
  const priceLinks = el("div", "price-links");
  const codeLink = el("a", "site-button quiet", "GitHub repository");
  codeLink.href = SITE.github;
  codeLink.target = "_blank";
  codeLink.rel = "noreferrer";
  const licenceLink = el("a", "site-button quiet", "MIT license");
  licenceLink.href = SITE.licence;
  licenceLink.target = "_blank";
  licenceLink.rel = "noreferrer";
  priceLinks.append(codeLink, licenceLink);
  priceCard.append(priceLinks);
  price.append(priceCard);
  page.append(price);

  // The last call: the two doors, and the help page.
  const call = el("section", "site-call");
  call.append(
    el("h2", "site-call-title", "Your shelf is one click away"),
    el("p", "site-call-line", "Sign in with an email address and a password. The same books open on every device."),
  );
  const callActions = el("div", "hero-actions");
  callActions.append(action("Create account", SITE.create), action("Sign in", SITE.signIn, "quiet"));
  const helpLink = el("a", "site-call-help", "Read the Help page first");
  helpLink.href = SITE.help;
  call.append(callActions, helpLink);
  page.append(call);

  return page;
}
