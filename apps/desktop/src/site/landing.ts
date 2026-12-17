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
function bookPreview(title: string, author: string, mark: string, meta: string): HTMLElement {
  const card = el("a", "preview-book");
  card.href = SITE.signIn;
  const cover = el("div", "preview-cover");
  cover.append(el("span", "preview-mark", mark));
  card.append(
    cover,
    el("p", "preview-title", title),
    el("p", "preview-author", author),
    el("p", "preview-meta", meta),
  );
  return card;
}

const BOOKS: { title: string; author: string; mark: string; meta: string }[] = [
  { title: "Moby-Dick; or, The Whale", author: "Herman Melville", mark: "MD", meta: "Standard Ebooks · EPUB" },
  { title: "Frankenstein; or, The modern Prometheus", author: "Mary Wollstonecraft Shelley", mark: "F", meta: "Project Gutenberg · EPUB" },
  { title: "Alice's Adventures in Wonderland", author: "Lewis Carroll", mark: "AA", meta: "Internet Archive · EPUB" },
  { title: "Pride and Prejudice", author: "Jane Austen", mark: "PP", meta: "Ebooks libres et gratuits · EPUB" },
];

const FORMATS = ["EPUB", "PDF", "DOCX", "Markdown", "HTML", "Web pages", "Comics", "Plain text"];

/// One number of the quiet strip under the hero.
function metric(value: string, label: string): HTMLElement {
  const item = el("div", "metric");
  item.append(el("p", "metric-value", value), el("p", "metric-label", label));
  return item;
}

/// One step of "How it works": a number, a name and one sentence.
function step(number: string, title: string, line: string): HTMLElement {
  const item = el("div", "step");
  item.append(el("span", "step-number", number), el("h3", "step-title", title), el("p", "step-line", line));
  return item;
}

/// One question of the FAQ: closed by default, opened by a click.
function question(ask: string, answer: string): HTMLElement {
  const item = el("details", "faq-item");
  item.append(el("summary", "faq-ask", ask), el("p", "faq-answer", answer));
  return item;
}

const STEPS: { number: string; title: string; line: string }[] = [
  {
    number: "1",
    title: "Bring your books",
    line: "Drop an EPUB, PDF, DOCX, Markdown or HTML file, or paste a web address. The book lands on your shelf.",
  },
  {
    number: "2",
    title: "Make the page yours",
    line: "Pick a theme, a text size, a spread and a language. Pagefold remembers every choice for the next chapter.",
  },
  {
    number: "3",
    title: "Keep reading",
    line: "Your place, notes, highlights and shelf follow your account, on a computer or in a phone browser.",
  },
];

const FAQ: { ask: string; answer: string }[] = [
  {
    ask: "Is the reader free?",
    answer: "Yes. Pagefold is free and open source. The reader and all its features are free, with no tiers, no trial and no adverts. The source code is open under the MIT license.",
  },
  {
    ask: "What can I read?",
    answer: "EPUB, PDF, DOCX, Markdown, HTML, plain text and comics, plus web pages you paste in. The store adds free public domain books and books from writers.",
  },
  {
    ask: "Do I need an account?",
    answer: "An account keeps your shelf, reading place, notes and settings across devices. Signing up takes an email address and a password.",
  },
  {
    ask: "Can I read on my phone?",
    answer: "Yes. Open the same address in a phone browser: the reader uses one page on a narrow screen and plenty of touch-sized controls.",
  },
  {
    ask: "How does translation work?",
    answer: "Turn on translation for a book and pick a language. A chapter is translated in place. Turn on Show original text to read the original, and a failed request never blanks the page.",
  },
  {
    ask: "Do store books cost money?",
    answer: "Some are free and some have a price set by the writer.",
  },
  {
    ask: "Where do the store books come from?",
    answer: "The public domain books come from Standard Ebooks, Project Gutenberg, Internet Archive and Ebooks libres et gratuits. Writers also publish their own books in the store.",
  },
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
    name: "globe",
    title: "Translate a book",
    line: "Read a chapter in one of sixteen languages. Turn on Show original text to read the original.",
  },
  {
    name: "ai",
    title: "Ask the book",
    line: "A summary, a question or a translation through the AI service you connect.",
  },
  {
    name: "highlight",
    title: "Notes and highlights",
    line: "Mark a line, write a thought and find it again from the Notes page.",
  },
  {
    name: "store",
    title: "A store of books",
    line: "Free public domain books from four sources, and books from writers, some free and some priced.",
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
  words.append(el("p", "hero-kicker", "Free and open source reader"));
  words.append(
    el("h1", "hero-title", "Pagefold. Any file or web page, read like a book."),
  );
  words.append(
    el(
      "p",
      "hero-line",
      "A leather desk, cream paper and one amber thread. Read EPUB, PDF, DOCX, Markdown, web pages and comics in one quiet reader, with your own files and a store of free and priced books.",
    ),
  );
  const heroActions = el("div", "hero-actions");
  heroActions.append(
    action("Start reading", SITE.create),
    action("Sign in", SITE.signIn, "quiet"),
    action("Browse the store", "#store", "quiet"),
  );
  const about = el("p", "hero-about");
  const aboutLink = el("a", undefined, "About the developer");
  aboutLink.href = SITE.developer;
  about.append(document.createTextNode("Built in London by "), aboutLink, document.createTextNode("."));
  const formats = el("ul", "hero-formats");
  for (const name of FORMATS) {
    formats.append(el("li", "hero-format", name));
  }
  words.append(heroActions, formats, about);

  const stage = el("div", "hero-stage");
  stage.append(readerDemo());
  hero.append(words, stage);
  page.append(hero);

  // The quiet metrics: four facts that answer the first questions.
  const metrics = el("div", "site-metrics");
  metrics.append(
    metric("24", "themes, from paper to night"),
    metric("6", "formats, plus web pages and comics"),
    metric("0", "adverts, trackers or tiers"),
    metric("£0", "for the reader, for good"),
  );
  page.append(metrics);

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
    cover.append(el("span", "preview-mark", book.mark));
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

  // How it works: three short steps from a file to a page.
  const how = section("how", "How it works", "From a file on your desk to a comfortable page, in three steps.");
  const steps = el("div", "step-grid");
  for (const one of STEPS) {
    steps.append(step(one.number, one.title, one.line));
  }
  how.append(steps);
  page.append(how);

  // What it does: ten real features, each with its own mark.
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
    "A store of books",
    "The store has free public domain books from Standard Ebooks, Project Gutenberg, Internet Archive and Ebooks libres et gratuits. Writers can also publish their own books. Some are free and some have a price set by the writer.",
  );
  const shelf = el("div", "preview-grid");
  for (const book of BOOKS) {
    shelf.append(bookPreview(book.title, book.author, book.mark, book.meta));
  }
  store.append(shelf);
  const storeLine = el("p", "store-line");
  const storeLink = el("a", undefined, "Sign in to open the store");
  storeLink.href = SITE.signIn;
  storeLine.append(storeLink, document.createTextNode(". Some books are free and some have a price set by the writer."));
  store.append(storeLine);
  page.append(store);

  // The terminal tease: the same shelf, in a terminal.
  const terminal = section(
    "terminal",
    "The same reader in a terminal",
    "Pagefold has a terminal reader too. It reads the same shelf and keeps the same place, in plain text.",
  );
  const shell = el("div", "terminal-shell");
  const head = el("div", "terminal-head");
  const dots = el("span", "terminal-dots");
  for (let i = 0; i < 3; i += 1) {
    dots.append(el("i", "terminal-dot"));
  }
  head.append(dots, el("span", "terminal-name", "pagefold · terminal"));
  const block = el("pre", "terminal-block");
  block.append(
    el("code", undefined, "$ pagefold read moby-dick\nChapter 1. Loomings\n\nCall me Ishmael. Some years ago—never mind how long\nprecisely—having little or no money in my purse, and\nnothing particular to interest me on shore, I thought\nI would sail about a little and see the watery part of\nthe world.\n\n[q] quit   [n] next page   [t] theme   [g] go to"),
  );
  shell.append(head, block);
  terminal.append(shell);
  const terminalLine = el("p", "terminal-line");
  const terminalLink = el("a", undefined, "Read the Help page");
  terminalLink.href = SITE.help;
  terminalLine.append(document.createTextNode("The terminal reader is part of the same program. "), terminalLink, document.createTextNode(" for the keys."));
  terminal.append(terminalLine);
  page.append(terminal);

  // The price: one sentence, and the licence.
  const price = section("price", "Free reader, open source");
  const priceCard = el("div", "price-card");
  const priceBody = el("div", "price-body");
  priceBody.append(
    el(
      "p",
      "price-line",
      "Pagefold is free and open source. The reader and all its features are free, with no tiers, no trial and no adverts. The code is open under the MIT license, so you can read it, change it and keep it.",
    ),
  );
  const points = el("ul", "price-list");
  for (const point of [
    "Every format and every theme",
    "Free public domain books from four sources",
    "Translation, read aloud and notes",
    "No tiers, trials or adverts",
  ]) {
    const row = el("li", "price-point");
    row.append(icon("check", { size: ICON_SIZE.inline }), el("span", undefined, point));
    points.append(row);
  }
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
  priceBody.append(points, priceLinks);
  priceCard.replaceChildren(el("p", "price-figure", "£0"), priceBody);
  price.append(priceCard);
  page.append(price);

  // The questions a visitor asks before signing up.
  const faq = section("faq", "Questions, answered", "The short answers; the Help page covers the keys and the details.");
  const faqList = el("div", "faq-list");
  for (const one of FAQ) {
    faqList.append(question(one.ask, one.answer));
  }
  faq.append(faqList);
  page.append(faq);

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
