// The landing page: what Lumcroft is, a working demo, and the way in.
//
// A signed-out visitor sees this page first, not the door. The sign in and
// create account buttons open the door. Every section is built from the app's
// own pieces: the theme palette, the icons and the type scale.

import { icon, ICON_SIZE } from "../icons";
import { decodeText, magnetize } from "../transitions";
import type { IconName } from "../icons";
import { ACCOUNT_REASON, FORMAT_SENTENCE, SYNC_SENTENCE } from "../sync-copy";
import { readerDemo } from "./demo";
import { SITE } from "./frame";
import "./telegram.css";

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
  magnetize(link, kind === "primary" ? 6 : 3);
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

// Four real books from the bundled index, one from each of the three sources
// on the store side and one more from Project Gutenberg.
const BOOKS: { title: string; author: string; mark: string; meta: string }[] = [
  { title: "Moby-Dick; or, The Whale", author: "Herman Melville", mark: "MD", meta: "Project Gutenberg · EPUB" },
  { title: "Frankenstein; or, The modern Prometheus", author: "Mary Wollstonecraft Shelley", mark: "F", meta: "Project Gutenberg · EPUB" },
  { title: "Alice's Adventures in Wonderland", author: "Lewis Carroll", mark: "AA", meta: "Internet Archive · EPUB" },
  { title: "“We”", author: "Charles A. Lindbergh", mark: "W", meta: "Standard Ebooks · EPUB" },
];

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
    line: "Open your own EPUB or PDF, or add a book from the store. The book lands on your shelf.",
  },
  {
    number: "2",
    title: "Make the page yours",
    line: "Pick a theme, a text size, a spread and a language. Lumcroft remembers every choice for the next chapter.",
  },
  {
    number: "3",
    title: "Keep reading",
    line: SYNC_SENTENCE,
  },
];

const FAQ: { ask: string; answer: string }[] = [
  {
    ask: "Is the reader free?",
    answer: "Yes. Lumcroft is free and open source. The reader and all its features are free, with no tiers, no trial and no adverts. The source code is open under the MIT license.",
  },
  {
    ask: "What can I read?",
    answer: `${FORMAT_SENTENCE} Plus web pages you paste in. The store adds free public-domain classics and some priced books from writers.`,
  },
  {
    ask: "Do I need an account?",
    answer: "Yes. An account is required to use the reader and the store. An account is needed to prevent abuse and keep your shelf. Signing up takes an email address and a password of at least 10 characters.",
  },
  {
    ask: "Do books sync between devices?",
    answer: SYNC_SENTENCE,
  },
  {
    ask: "Can I read on my phone?",
    answer: "Yes. Open the same address in a phone browser: the reader uses one page on a narrow screen and plenty of touch-sized controls. The browser reads EPUB and PDF; the phone app reads the core formats too.",
  },
  {
    ask: "How does translation work?",
    answer: "Turn on translation for a book and pick a language. A chapter is translated in place. Turn on Show original text to read the original, and a failed request never blanks the page.",
  },
  {
    ask: "Do store books cost money?",
    answer: "The store has free public-domain classics and some priced books from writers. Some are free and some have a price set by the writer.",
  },
  {
    ask: "Where do the store books come from?",
    answer: "The public-domain books come from Standard Ebooks, Project Gutenberg and Internet Archive. Writers also publish their own books in the store.",
  },
  {
    ask: "What leaves Lumcroft?",
    answer: "Lumcroft has no adverts. Google Analytics 4 counts visits and clicks only after you choose Allow analytics in the cookie notice; if you decline or ignore the notice, it never loads. Translated text goes to a translation service. Dictionary words go to dictionaryapi.dev. Reddit comments load only when you allow them. The Ask AI panel sends only the passage or question you give it. A pasted web page is fetched by Lumcroft's fetch service.",
  },
  {
    ask: "Can I borrow books from a library?",
    answer: "Library borrowing is not connected yet. The store has free public-domain classics and some priced books from writers.",
  },
];

const FEATURES: { name: IconName; title: string; line: string }[] = [
  {
    name: "library",
    title: "Reads every format",
    line: FORMAT_SENTENCE,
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
    title: "Ask AI",
    line: "Ask AI about the open book. No setup needed.",
  },
  {
    name: "highlight",
    title: "Notes and highlights",
    line: "Mark a line, write a thought and find it again from the Notes page.",
  },
  {
    name: "store",
    title: "A store of books",
    line: "Free public-domain classics and some priced books from writers.",
  },
  {
    name: "refresh",
    title: "Sync",
    line: SYNC_SENTENCE,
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
  const heroTitle = el("h1", "hero-title", "Lumcroft. Any file or web page, read like a book.");
  words.append(heroTitle);
  decodeText(heroTitle, heroTitle.textContent ?? "");
  words.append(
    el(
      "p",
      "hero-line",
      "A leather desk, cream paper and one amber thread. Read in one quiet reader, with your own files and a store of free public-domain classics and some priced books from writers.",
    ),
  );
  words.append(el("p", "hero-format", FORMAT_SENTENCE));
  const heroActions = el("div", "hero-actions");
  heroActions.append(
    action("Create a free account to read", SITE.create),
    action("Sign in", SITE.signIn, "quiet"),
    action("Get the app", SITE.download, "quiet"),
    action("See books in the store", "#store", "quiet"),
  );
  const accountReason = el("p", "hero-about", ACCOUNT_REASON);
  const about = el("p", "hero-about");
  const aboutLink = el("a", undefined, "About the developer");
  aboutLink.href = SITE.developer;
  about.append(document.createTextNode("Built in London by "), aboutLink, document.createTextNode("."));
  words.append(heroActions, accountReason, about);

  const stage = el("div", "hero-stage");
  stage.append(readerDemo());
  const startReading = el("a", "site-button site-button-large demo-start", "Start reading");
  startReading.href = SITE.create;
  stage.append(startReading);
  hero.append(words, stage);
  page.append(hero);

  // The quiet metrics: four facts that answer the first questions.
  const metrics = el("div", "site-metrics");
  metrics.append(
    metric("24", "themes, from paper to night"),
    metric("2", "formats in the browser: EPUB and PDF"),
    metric("0", "adverts or paid tiers"),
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

  // What it does: the real features, each with its own mark.
  const what = section("features", "What it does", "Small parts that work together, with no adverts and no paid tiers.");
  const strip = el("div", "feature-grid");
  for (const one of FEATURES) {
    strip.append(feature(one.name, one.title, one.line));
  }
  what.append(strip);
  page.append(what);

  // Read in Telegram: the same shelf inside Telegram, with no install.
  const telegram = section(
    "telegram",
    "Read in Telegram",
    "Your shelf opens inside Telegram, with no install.",
  );
  const telegramActions = el("div", "hero-actions telegram-actions");
  const telegramLink = action("Open @lumcroft_shelf_bot", SITE.telegram, "quiet");
  telegramLink.target = "_blank";
  telegramLink.rel = "noreferrer";
  telegramActions.append(telegramLink);
  telegram.append(telegramActions);
  page.append(telegram);

  // A small note for developers: the two desktop-only parts, as a paper slip
  // on the leather desk of the page.
  const note = el("aside", "developer-note");
  note.setAttribute("aria-label", "Developer note");
  const noteLabel = el("p", "developer-note-label");
  noteLabel.append(el("strong", undefined, "Developer note."));
  const noteBody = el("p", "developer-note-body");
  const helpLink = el("a", undefined, "Read the Help page");
  helpLink.href = SITE.help;
  noteBody.append(
    document.createTextNode(
      "The terminal reader and Folder books are desktop-only. The terminal reader opens the same shelf in plain text, and Folder books watches a folder on the Mac and desktop app. ",
    ),
    helpLink,
    document.createTextNode(" for the keys."),
  );
  note.append(noteLabel, noteBody);
  page.append(note);

  // The store preview: four real books from the catalog.
  const store = section(
    "store",
    "A store of books",
    "Free public-domain classics from Standard Ebooks, Project Gutenberg and Internet Archive, and some priced books from writers.",
  );
  const shelf = el("div", "preview-grid");
  for (const book of BOOKS) {
    shelf.append(bookPreview(book.title, book.author, book.mark, book.meta));
  }
  store.append(shelf);
  const storeLine = el("p", "store-line");
  const storeLink = el("a", undefined, "Sign in to open the full store");
  storeLink.href = SITE.signIn;
  storeLine.append(storeLink, document.createTextNode(". Some books are free and some have a price set by the writer."));
  store.append(storeLine);
  page.append(store);

  // The price: one sentence, and the licence.
  const price = section("price", "Free reader, open source");
  const priceCard = el("div", "price-card");
  const priceBody = el("div", "price-body");
  priceBody.append(
    el(
      "p",
      "price-line",
      "Lumcroft is free and open source. The reader and all its features are free, with no tiers, no trial and no adverts. The code is open under the MIT license, so you can read it, change it and keep it.",
    ),
  );
  const points = el("ul", "price-list");
  for (const point of [
    "Every format and every theme",
    "Free public-domain classics from three sources",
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
    el("p", "site-call-line", SYNC_SENTENCE),
  );
  const callActions = el("div", "hero-actions");
  callActions.append(action("Create account", SITE.create), action("Sign in", SITE.signIn, "quiet"));
  const helpFooter = el("a", "site-call-help", "Read the Help page first");
  helpFooter.href = SITE.help;
  call.append(callActions, helpFooter);
  page.append(call);

  return page;
}
