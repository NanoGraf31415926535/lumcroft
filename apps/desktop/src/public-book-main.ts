// Public book page at `/books/<work-slug>`.
//
// Shows one published work, its author and its free sample. Nothing about
// drafts, earnings or author tools appears here. All text is written with
// textContent.

import { initLanguage } from "./i18n";
import { revealPage } from "./page-ready";
import { mountFrame } from "./site/frame";
import { applyTheme, storedTheme } from "./theme";

interface Styled {
  text?: string;
}

interface Block {
  type?: string;
  level?: number;
  content?: Styled;
  items?: Styled[];
  text?: string;
  ordered?: boolean;
}

interface Preview {
  chapters?: { title?: string | null; blocks?: Block[] }[];
  words?: number;
  total_words?: number;
  percent?: number;
}

interface PublicBook {
  id: string;
  work_id: string | null;
  work_slug: string | null;
  title: string;
  author: string;
  author_slug?: string | null;
  description: string;
  language: string;
  categories: string[];
  tags: string[];
  format: string;
  price_pence: number;
  list_price_pence?: number;
  sale_price_pence?: number | null;
  on_sale?: boolean;
  sale_ends_at?: string | null;
  is_free: boolean;
  cover_url?: string | null;
  cover_data?: string | null;
  share_url?: string | null;
  share_code?: string | null;
  published_at?: string | null;
  preview?: Preview | null;
}

await initLanguage();
applyTheme(storedTheme());
document.body.classList.add("site-doc");

const root = document.querySelector<HTMLElement>("#app");
const slug = slugOf();

function slugOf(): string {
  const match = /^\/books\/([^/]+)\/?$/.exec(window.location.pathname);
  if (match?.[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return "";
    }
  }
  return new URLSearchParams(window.location.search).get("slug") ?? "";
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function money(pence: number): string {
  const value = Number.isFinite(pence) ? pence : 0;
  return `£${(value / 100).toFixed(2)}`;
}

function priceText(book: PublicBook): string {
  if (book.on_sale && typeof book.sale_price_pence === "number") {
    return `${money(book.sale_price_pence)} for a limited time (usually ${money(book.list_price_pence ?? book.price_pence)})`;
  }
  return book.is_free ? "Free" : money(book.price_pence);
}

function frame(): HTMLElement {
  mountFrame({ active: "store" });
  const page = el("main", "site-main site-narrow public-page");
  page.id = "main";
  root?.replaceChildren(page);
  return page;
}

function renderNotFound(): void {
  document.title = "Book not found - Lumcroft";
  const page = frame();
  const head = el("div", "page-intro");
  head.append(
    el("p", "hero-kicker", "Books"),
    el("h1", "page-title", "This book is not in the store"),
    el("p", "page-lead", "The book is not published, or the address is wrong."),
  );
  const actions = el("div", "hero-actions");
  const store = el("a", "site-button site-button-large", "Browse the store");
  store.href = "/?page=store";
  const home = el("a", "site-button quiet", "Open Lumcroft");
  home.href = "/";
  actions.append(store, home);
  head.append(actions);
  page.append(head);
  revealPage();
}

function renderLoading(): void {
  const page = frame();
  const loading = el("div", "public-loading");
  loading.setAttribute("role", "status");
  loading.append(
    el("span", "public-skeleton"),
    el("span", "public-skeleton is-short"),
    el("p", "", "Loading the book…"),
  );
  page.append(loading);
  revealPage();
}

function renderError(text: string, retry: () => void): void {
  const page = frame();
  const box = el("div", "public-error");
  box.setAttribute("role", "alert");
  box.append(el("h1", "page-title", "The book page could not load"), el("p", "page-lead", text));
  const again = el("button", "site-button", "Try again");
  again.type = "button";
  again.addEventListener("click", retry);
  box.append(again);
  page.append(box);
  revealPage();
}

function coverOf(book: PublicBook): HTMLElement {
  const box = el("div", "public-cover public-cover-large");
  if (book.cover_url) {
    const image = el("img");
    image.src = book.cover_url;
    image.alt = "";
    image.addEventListener("error", () => {
      image.remove();
      box.textContent = (book.title || "?").slice(0, 2).toUpperCase();
    });
    box.append(image);
  } else {
    box.textContent = (book.title || "?").slice(0, 2).toUpperCase();
  }
  return box;
}

function styledText(value: unknown): string {
  const held = (value && typeof value === "object" ? value : {}) as Styled;
  return typeof held.text === "string" ? held.text : "";
}

function blockNode(block: Block): HTMLElement | null {
  switch (block.type) {
    case "heading": {
      const level = typeof block.level === "number" ? Math.min(6, Math.max(1, block.level)) : 2;
      const text = styledText(block.content);
      return text ? el(`h${String(level)}` as "h2", "public-sample-heading", text) : null;
    }
    case "paragraph": {
      const text = styledText(block.content);
      return text ? el("p", "", text) : null;
    }
    case "quote": {
      const text = styledText(block.content);
      return text ? el("blockquote", "", text) : null;
    }
    case "list": {
      const items = Array.isArray(block.items) ? block.items.map(styledText).filter(Boolean) : [];
      if (items.length === 0) return null;
      const list = el(block.ordered ? "ol" : "ul");
      for (const item of items) list.append(el("li", "", item));
      return list;
    }
    case "code": {
      const text = typeof block.text === "string" ? block.text : "";
      return text ? el("pre", "", text) : null;
    }
    case "footnote": {
      const text = styledText(block.content);
      return text ? el("p", "public-sample-note", text) : null;
    }
    default:
      return null;
  }
}

function sampleSection(book: PublicBook): HTMLElement | null {
  const chapters = Array.isArray(book.preview?.chapters) ? book.preview?.chapters ?? [] : [];
  const hasText = chapters.some((chapter) => Array.isArray(chapter.blocks) && chapter.blocks.length > 0);
  if (!hasText) return null;
  const section = el("section", "public-sample");
  section.append(el("h2", "site-section-title", "Free sample"));
  const percent = typeof book.preview?.percent === "number" ? book.preview.percent : null;
  section.append(
    el(
      "p",
      "site-section-line",
      percent !== null && percent > 0
        ? `About ${String(percent)}% of the book, from the book file.`
        : "From the book file.",
    ),
  );
  const body = el("div", "public-sample-body");
  for (const chapter of chapters) {
    if (chapter.title) body.append(el("h3", "public-sample-chapter", chapter.title));
    for (const block of Array.isArray(chapter.blocks) ? chapter.blocks : []) {
      const node = blockNode(block);
      if (node) body.append(node);
    }
  }
  section.append(body);
  return section;
}

function renderBook(book: PublicBook): void {
  document.title = `${book.title || "Book"} - Lumcroft`;
  const page = frame();
  const hero = el("header", "public-book-hero");
  hero.append(coverOf(book));
  const words = el("div", "public-book-words");
  words.append(el("p", "hero-kicker", "Book"), el("h1", "page-title", book.title || "Untitled"));

  const byline = el("p", "public-byline");
  byline.append(el("span", "", "by "));
  if (book.author_slug) {
    const authorLink = el("a", "", book.author || "Author");
    authorLink.href = `/authors/${encodeURIComponent(book.author_slug)}`;
    byline.append(authorLink);
  } else {
    byline.append(el("span", "", book.author || "Author"));
  }
  words.append(byline);

  if (book.description) words.append(el("p", "page-lead", book.description));
  const price = el("p", "public-price", priceText(book));
  words.append(price);

  const actions = el("div", "hero-actions");
  const read = el("a", "site-button site-button-large", book.is_free && !book.on_sale ? "Read for free" : "Open in Lumcroft");
  read.href = `/?page=store&book=pub-${encodeURIComponent(book.id)}`;
  actions.append(read);
  if (book.share_url) {
    const share = el("a", "site-button quiet", "Share link");
    share.href = book.share_url;
    actions.append(share);
  }
  words.append(actions);

  const details = el("div", "public-details");
  if (book.categories.length > 0) details.append(el("span", "", `Categories: ${book.categories.join(", ")}`));
  if (book.tags.length > 0) details.append(el("span", "", `Tags: ${book.tags.join(", ")}`));
  details.append(el("span", "", `${book.format.toUpperCase()} · ${book.language.toUpperCase()}`));
  words.append(details);
  hero.append(words);
  page.append(hero);

  const sample = sampleSection(book);
  if (sample) page.append(sample);
  revealPage();
}

async function load(): Promise<void> {
  if (!root) return;
  if (!slug) {
    renderNotFound();
    return;
  }
  renderLoading();
  try {
    const response = await fetch(`/api/v1/books/${encodeURIComponent(slug)}`, {
      credentials: "include",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (response.status === 404) {
      renderNotFound();
      return;
    }
    if (!response.ok) {
      renderError("The book page is not available right now.", () => void load());
      return;
    }
    const data = (await response.json()) as { book?: PublicBook };
    if (!data.book) {
      renderNotFound();
      return;
    }
    renderBook(data.book);
  } catch {
    renderError("Lumcroft cannot be reached. Check your connection and try again.", () => void load());
  }
}

void load();
