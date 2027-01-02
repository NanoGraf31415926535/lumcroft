// Public book page at `/books/<work-slug>`.
//
// Shows one published work, its author and its free sample. Nothing about
// drafts, earnings or author tools appears here. All text is written with
// textContent.

import { initLanguage } from "./i18n";
import { revealPage } from "./page-ready";
import { signInHref } from "./post-signin";
import { mountFrame } from "./site/frame";
import { applyTheme, storedTheme } from "./theme";

interface ReviewComment {
  id: string;
  body: string;
  commenter_name: string;
  commenter_is_me?: boolean;
  created_at?: string;
}

interface ReviewRow {
  id: string;
  book_id: string;
  rating: number;
  body: string;
  reviewer_name: string;
  reviewer_is_me?: boolean;
  bought_it: boolean;
  status?: string;
  author_reply: string | null;
  can_reply?: boolean;
  can_comment?: boolean;
  created_at?: string;
  comments?: ReviewComment[];
}

interface ReviewsAnswer {
  book_id: string;
  average_rating: number;
  rating_count: number;
  reviews: ReviewRow[];
  mine: ReviewRow | null;
}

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
  const reviews = el("section", "site-section public-reviews");
  reviews.id = "reviews";
  reviews.append(el("p", "public-loading-line", "Loading reader reviews…"));
  page.append(reviews);
  revealPage();
}

// ---------------------------------------------------------------------------
// P5 reader reviews: list, rating summary, review form, bought mark, author
// reply, comments and the report link. Every value is written with
// textContent. The bought mark is read from the Worker, which reads live
// entitlements only, so the page never decides it.
// ---------------------------------------------------------------------------

let signedIn = false;

function reviewStars(rating: number): string {
  const filled = Math.max(0, Math.min(5, Math.round(rating)));
  return "★".repeat(filled) + "☆".repeat(5 - filled);
}

function reviewMessage(text: string, isError = false): HTMLElement {
  const line = el("p", isError ? "public-review-note is-error" : "public-review-note", text);
  line.setAttribute("role", isError ? "alert" : "status");
  return line;
}

function reportHref(params: Record<string, string>): string {
  const query = new URLSearchParams(params).toString();
  return `/report.html?${query}#report`;
}

function reviewsBox(): HTMLElement | null {
  return document.querySelector<HTMLElement>("#reviews");
}

function paintReviews(book: PublicBook, answer: ReviewsAnswer): void {
  const section = reviewsBox();
  if (!section) return;
  section.replaceChildren();
  section.append(el("h2", "site-section-title", "Reader reviews"));

  const count = Number(answer.rating_count ?? 0);
  const average = Number(answer.average_rating ?? 0);
  const summary = el(
    "p",
    "site-section-line",
    count > 0
      ? `${average.toFixed(1)} out of 5 from ${String(count)} reader ${count === 1 ? "review" : "reviews"}.`
      : "No reader reviews yet.",
  );
  section.append(summary);

  const reportLine = el("p", "public-review-report");
  const reportBook = el("a", "", "Report abuse or copyright on this book");
  reportBook.href = reportHref({ type: "abuse", book: book.id });
  reportLine.append(reportBook);
  section.append(reportLine);

  const mine = answer.mine;
  if (signedIn) {
    const form = el("form", "public-review-form");
    form.append(el("h3", "public-review-heading", mine ? "Your review" : "Write a review"));
    const ratingLabel = el("label", "public-review-label", "Rating");
    const rating = el("select", "public-review-select");
    rating.name = "rating";
    for (const value of [5, 4, 3, 2, 1]) {
      const option = el("option", "", `${String(value)} ${value === 1 ? "star" : "stars"}`);
      option.value = String(value);
      rating.append(option);
    }
    if (mine) rating.value = String(Math.max(1, Math.min(5, Math.round(Number(mine.rating ?? 5)))));
    ratingLabel.append(rating);

    const bodyLabel = el("label", "public-review-label", "Your review");
    const body = el("textarea", "public-review-text");
    body.rows = 4;
    body.maxLength = 2000;
    body.placeholder = "Say what you thought of the book (20 to 2000 characters).";
    if (mine && mine.body) body.value = mine.body;
    bodyLabel.append(body);

    const submit = el("button", "site-button", mine ? "Update review" : "Post review");
    submit.type = "submit";
    const note = el("div", "public-review-notes");
    if (mine && mine.status && mine.status !== "visible") {
      note.append(reviewMessage("A moderator has hidden your review. You can edit it, but it stays hidden until a moderator restores it."));
    }
    form.append(ratingLabel, bodyLabel, submit, note);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      note.replaceChildren();
      const send = async (): Promise<void> => {
        try {
          const response = await fetch("/api/v1/community/reviews", {
            method: "POST",
            credentials: "include",
            headers: { accept: "application/json", "content-type": "application/json" },
            body: JSON.stringify({ book_id: book.id, rating: Number(rating.value), body: body.value }),
          });
          const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
          if (!response.ok) {
            if (data.needs_consent === true) {
              const line = reviewMessage("Accept the community rules before posting a review. ", true);
              const rules = el("a", "", "Read and accept the rules");
              rules.href = "/community.html#rules";
              line.append(rules);
              note.append(line);
            } else {
              note.append(reviewMessage(String(data.error ?? "Your review could not be saved."), true));
            }
            return;
          }
          await loadReviews(book);
        } catch {
          note.append(reviewMessage("Lumcroft cannot be reached. Check your connection and try again.", true));
        }
      };
      void send();
    });
    section.append(form);
  } else {
    const signInLine = el("p", "public-review-signin", "Sign in to rate and review this book, or to comment on a review. ");
    const link = el("a", "", "Sign in");
    link.href = signInHref({ next: window.location.pathname });
    signInLine.append(link);
    section.append(signInLine);
  }

  const list = el("div", "public-review-list");
  const rows = Array.isArray(answer.reviews) ? answer.reviews : [];
  if (rows.length === 0) {
    list.append(el("p", "site-section-line", "Be the first reader to review this book."));
  }
  for (const row of rows) {
    list.append(reviewCard(row));
  }
  section.append(list);

  function reload(bookAgain: PublicBook): void {
    void loadReviews(bookAgain);
  }

  function reviewCard(review: ReviewRow): HTMLElement {
    const card = el("article", "public-review");
    const head = el("div", "public-review-head");
    head.append(el("strong", "public-review-author", review.reviewer_name || "A Lumcroft reader"));
    const stars = el("span", "public-review-stars", reviewStars(review.rating));
    stars.setAttribute("aria-label", `${String(review.rating)} out of 5`);
    head.append(stars);
    if (review.bought_it) {
      head.append(el("span", "public-review-bought", "Bought it"));
    }
    if (review.reviewer_is_me) head.append(el("span", "public-review-you", "(you)"));
    card.append(head);
    card.append(el("p", "public-review-body", review.body));

    if (review.author_reply) {
      const reply = el("div", "public-review-reply");
      reply.append(el("strong", "", "The author replied: "), el("span", "", review.author_reply));
      card.append(reply);
    }

    const comments = el("div", "public-review-comments");
    for (const comment of Array.isArray(review.comments) ? review.comments : []) {
      const line = el("p", "public-review-comment");
      line.append(el("strong", "", `${comment.commenter_name || "A Lumcroft reader"}: `), el("span", "", comment.body));
      const reportComment = el("a", "public-review-report-link", "Report");
      reportComment.href = reportHref({ type: "comment", id: comment.id });
      line.append(" ", reportComment);
      comments.append(line);
    }
    card.append(comments);

    const actions = el("div", "public-review-actions");
    const report = el("a", "public-review-report-link", "Report this review");
    report.href = reportHref({ type: "review", id: review.id });
    actions.append(report);
    card.append(actions);
    const note = el("div", "public-review-notes");

    if (signedIn && review.can_comment) {
      const commentForm = el("form", "public-review-comment-form");
      const input = el("input", "public-review-comment-input");
      input.type = "text";
      input.maxLength = 1000;
      input.placeholder = "Add a comment";
      input.setAttribute("aria-label", "Add a comment");
      const send = el("button", "site-button quiet", "Comment");
      send.type = "submit";
      commentForm.append(input, send);
      commentForm.addEventListener("submit", (event) => {
        event.preventDefault();
        note.replaceChildren();
        const run = async (): Promise<void> => {
          try {
            const response = await fetch(`/api/v1/community/reviews/${encodeURIComponent(review.id)}/comments`, {
              method: "POST",
              credentials: "include",
              headers: { accept: "application/json", "content-type": "application/json" },
              body: JSON.stringify({ body: input.value }),
            });
            const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
            if (!response.ok) {
              if (data.needs_consent === true) {
                const line = reviewMessage("Accept the community rules before commenting. ", true);
                const rules = el("a", "", "Read and accept the rules");
                rules.href = "/community.html#rules";
                line.append(rules);
                note.append(line);
              } else {
                note.append(reviewMessage(String(data.error ?? "Your comment could not be saved."), true));
              }
              return;
            }
            reload(book);
          } catch {
            note.append(reviewMessage("Lumcroft cannot be reached. Check your connection and try again.", true));
          }
        };
        void run();
      });
      card.append(commentForm);
    }

    if (signedIn && review.can_reply) {
      const replyForm = el("form", "public-review-reply-form");
      const replyText = el("textarea", "public-review-reply-text");
      replyText.rows = 2;
      replyText.maxLength = 1000;
      replyText.placeholder = "Reply once as the author (2 to 1000 characters).";
      replyText.setAttribute("aria-label", "Reply to this review");
      const send = el("button", "site-button quiet", "Post reply");
      send.type = "submit";
      replyForm.append(replyText, send);
      replyForm.addEventListener("submit", (event) => {
        event.preventDefault();
        note.replaceChildren();
        const run = async (): Promise<void> => {
          try {
            const response = await fetch(`/api/v1/community/reviews/${encodeURIComponent(review.id)}/reply`, {
              method: "POST",
              credentials: "include",
              headers: { accept: "application/json", "content-type": "application/json" },
              body: JSON.stringify({ body: replyText.value }),
            });
            const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
            if (!response.ok) {
              if (data.needs_consent === true) {
                const line = reviewMessage("Accept the community rules before replying. ", true);
                const rules = el("a", "", "Read and accept the rules");
                rules.href = "/community.html#rules";
                line.append(rules);
                note.append(line);
              } else {
                note.append(reviewMessage(String(data.error ?? "Your reply could not be saved."), true));
              }
              return;
            }
            reload(book);
          } catch {
            note.append(reviewMessage("Lumcroft cannot be reached. Check your connection and try again.", true));
          }
        };
        void run();
      });
      card.append(replyForm);
    }

    card.append(note);
    return card;
  }
}

async function loadReviews(book: PublicBook): Promise<void> {
  const section = reviewsBox();
  if (!section) return;
  try {
    const [reviewsResponse, meResponse] = await Promise.all([
      fetch(`/api/v1/community/reviews?book=${encodeURIComponent(book.id)}`, {
        credentials: "include",
        cache: "no-store",
        headers: { accept: "application/json" },
      }),
      fetch("/api/v1/auth/me", { credentials: "include", cache: "no-store", headers: { accept: "application/json" } }),
    ]);
    signedIn = meResponse.ok;
    if (!reviewsResponse.ok) {
      section.replaceChildren(el("h2", "site-section-title", "Reader reviews"));
      section.append(el("p", "site-section-line", "Reader reviews are not available right now."));
      return;
    }
    const answer = (await reviewsResponse.json()) as ReviewsAnswer;
    paintReviews(book, answer);
  } catch {
    section.replaceChildren(el("h2", "site-section-title", "Reader reviews"));
    section.append(el("p", "site-section-line", "Reader reviews could not be loaded. Check your connection."));
  }
}

// A link from the book page to the author's fanbase when the author has one.
async function loadFanbaseLink(book: PublicBook): Promise<void> {
  const authorSlug = book.author_slug;
  if (!authorSlug) return;
  try {
    const response = await fetch(`/api/v1/funbase/author/${encodeURIComponent(authorSlug)}`, {
      credentials: "include",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return;
    const data = (await response.json()) as { fanbase?: { slug?: string; name?: string } };
    const slug = typeof data.fanbase?.slug === "string" ? data.fanbase.slug : "";
    if (!slug) return;
    const actions = document.querySelector<HTMLElement>("#main .hero-actions");
    if (!actions || actions.querySelector("[data-fanbase-link]")) return;
    const link = el("a", "site-button quiet", "Author fanbase");
    link.href = `/f/${encodeURIComponent(slug)}`;
    link.dataset.fanbaseLink = "1";
    actions.append(link);
  } catch {
    // The book page keeps its own content when the fanbase link cannot load.
  }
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
    void loadReviews(data.book);
    void loadFanbaseLink(data.book);
  } catch {
    renderError("Lumcroft cannot be reached. Check your connection and try again.", () => void load());
  }
}

void load();
