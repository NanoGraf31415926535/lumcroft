// Public author page at `/authors/<slug>`.
//
// Shows the author's public profile, pen names and published works only. The
// Worker returns no drafts and no private stats, and every value is written
// with textContent so a name or title can never become markup.

import { initLanguage } from "./i18n";
import { revealPage } from "./page-ready";
import { signInHref } from "./post-signin";
import { mountFrame } from "./site/frame";
import { applyTheme, storedTheme } from "./theme";

interface AuthorUpdate {
  id: string;
  body: string;
  status?: string;
  created_at?: string;
}

interface AuthorUpdatesAnswer {
  author: { slug: string; display_name: string };
  posts: AuthorUpdate[];
  followers: number;
  following: boolean;
  is_owner: boolean;
  can_post: boolean;
}

interface PublicAuthor {
  slug: string;
  display_name: string;
  bio: string;
  website_url: string;
  pen_names: { name: string; slug: string; bio: string; is_default: boolean }[];
}

interface PublicBook {
  id: string;
  work_id: string | null;
  work_slug: string | null;
  title: string;
  author: string;
  description: string;
  language: string;
  categories: string[];
  tags: string[];
  format: string;
  price_pence: number;
  list_price_pence?: number;
  sale_price_pence?: number | null;
  on_sale?: boolean;
  is_free: boolean;
  cover_url?: string | null;
  cover_data?: string | null;
  share_code?: string | null;
  share_url?: string | null;
  published_at?: string | null;
}

await initLanguage();
applyTheme(storedTheme());
document.body.classList.add("site-doc");

const root = document.querySelector<HTMLElement>("#app");
const slug = slugOf();

function slugOf(): string {
  const match = /^\/authors\/([^/]+)\/?$/.exec(window.location.pathname);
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

function coverOf(book: PublicBook): HTMLElement {
  const box = el("span", "public-cover");
  if (book.cover_url) {
    const image = el("img");
    image.src = book.cover_url;
    image.alt = "";
    image.loading = "lazy";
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

function bookHref(book: PublicBook): string {
  if (book.work_slug) return `/books/${encodeURIComponent(book.work_slug)}`;
  if (book.share_url) return book.share_url;
  return `/?page=store&book=pub-${encodeURIComponent(book.id)}`;
}

function frame(active: "home" | undefined = undefined): HTMLElement {
  mountFrame({ active });
  const page = el("main", "site-main site-narrow public-page");
  page.id = "main";
  root?.replaceChildren(page);
  return page;
}

function renderNotFound(): void {
  document.title = "Author not found - Lumcroft";
  const page = frame();
  const head = el("div", "page-intro");
  head.append(
    el("p", "hero-kicker", "Authors"),
    el("h1", "page-title", "This author page was not found"),
    el("p", "page-lead", "The address is wrong, or this author has hidden their page."),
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
    el("p", "", "Loading the author page…"),
  );
  page.append(loading);
  revealPage();
}

function renderError(text: string, retry: () => void): void {
  const page = frame();
  const box = el("div", "public-error");
  box.setAttribute("role", "alert");
  box.append(el("h1", "page-title", "The author page could not load"), el("p", "page-lead", text));
  const again = el("button", "site-button", "Try again");
  again.type = "button";
  again.addEventListener("click", retry);
  box.append(again);
  page.append(box);
  revealPage();
}

function renderAuthor(author: PublicAuthor, books: PublicBook[]): void {
  document.title = `${author.display_name || "Author"} - Lumcroft`;
  const page = frame();
  const head = el("header", "public-author-head");
  const avatar = el("div", "public-avatar", (author.display_name || "A").slice(0, 1).toUpperCase());
  const words = el("div", "public-author-words");
  words.append(el("p", "hero-kicker", "Author"), el("h1", "page-title", author.display_name || "Author"));
  if (author.bio) words.append(el("p", "page-lead", author.bio));
  if (author.website_url && /^https?:\/\//i.test(author.website_url)) {
    const site = el("a", "public-website", author.website_url);
    site.href = author.website_url;
    site.target = "_blank";
    site.rel = "noopener noreferrer nofollow";
    words.append(site);
  }
  head.append(avatar, words);
  page.append(head);

  if (author.pen_names.length > 1) {
    const pens = el("section", "site-section public-pens");
    pens.append(el("h2", "site-section-title", "Pen names"));
    const list = el("ul", "public-pen-list");
    for (const pen of author.pen_names) {
      const item = el("li");
      item.append(el("strong", "", pen.name));
      if (pen.bio) item.append(el("span", "public-muted", ` · ${pen.bio}`));
      list.append(item);
    }
    pens.append(list);
    page.append(pens);
  }

  const works = el("section", "site-section public-works");
  works.append(el("h2", "site-section-title", "Published books"));
  if (books.length === 0) {
    works.append(el("p", "site-section-line", "No published books yet. Check back later."));
  } else {
    const grid = el("div", "public-book-grid");
    for (const book of books) {
      const card = el("article", "public-book-card");
      const link = el("a", "public-book-link");
      link.href = bookHref(book);
      link.append(coverOf(book));
      link.append(el("h3", "public-book-title", book.title || "Untitled"));
      card.append(link);
      card.append(
        el("p", "public-book-meta", `${book.author || author.display_name} · ${book.format.toUpperCase()}`),
        el("p", "public-book-price", priceText(book)),
      );
      if (book.description) card.append(el("p", "public-book-desc", book.description));
      grid.append(card);
    }
    works.append(grid);
    page.append(works);
  }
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
    const encoded = encodeURIComponent(slug);
    const [authorResponse, booksResponse] = await Promise.all([
      fetch(`/api/v1/authors/${encoded}`, { credentials: "include", cache: "no-store", headers: { accept: "application/json" } }),
      fetch(`/api/v1/authors/${encoded}/books`, { credentials: "include", cache: "no-store", headers: { accept: "application/json" } }),
    ]);
    if (authorResponse.status === 404) {
      renderNotFound();
      return;
    }
    if (!authorResponse.ok) {
      renderError("The author page is not available right now.", () => void load());
      return;
    }
    const authorData = (await authorResponse.json()) as { author?: PublicAuthor };
    if (!authorData.author) {
      renderNotFound();
      return;
    }
    let books: PublicBook[] = [];
    if (booksResponse.ok) {
      const booksData = (await booksResponse.json()) as { books?: PublicBook[] };
      books = Array.isArray(booksData.books) ? booksData.books : [];
    }
    renderAuthor(authorData.author, books);
    void loadUpdates(authorData.author);
    void loadFanbaseTab(authorData.author);
  } catch {
    renderError("Lumcroft cannot be reached. Check your connection and try again.", () => void load());
  }
}

// ---------------------------------------------------------------------------
// P5 author updates and follows. Public reads work signed out. Posting is
// offered to the owner, and the Worker plus Postgres decide whether they are
// an approved author; the page only shows the answer.
// ---------------------------------------------------------------------------

let signedIn = false;

function updatesMessage(text: string, isError = false): HTMLElement {
  const line = el("p", isError ? "public-review-note is-error" : "public-review-note", text);
  line.setAttribute("role", isError ? "alert" : "status");
  return line;
}

function paintUpdates(author: PublicAuthor, answer: AuthorUpdatesAnswer): void {
  const page = document.querySelector<HTMLElement>("#main");
  if (!page) return;
  page.querySelector("#updates")?.remove();
  const section = el("section", "site-section public-updates");
  section.id = "updates";
  section.append(el("h2", "site-section-title", "Updates"));

  const followRow = el("div", "public-follow-row");
  const count = Number(answer.followers ?? 0);
  followRow.append(
    el("span", "public-muted", `${String(count)} ${count === 1 ? "follower" : "followers"}`),
  );
  if (signedIn && !answer.is_owner) {
    const followButton = el("button", "site-button quiet", answer.following ? "Unfollow" : "Follow");
    followButton.type = "button";
    const followNote = el("div", "public-review-notes");
    followButton.addEventListener("click", () => {
      followNote.replaceChildren();
      const run = async (): Promise<void> => {
        try {
          const response = await fetch("/api/v1/community/follows", {
            method: "POST",
            credentials: "include",
            headers: { accept: "application/json", "content-type": "application/json" },
            body: JSON.stringify({ slug: author.slug, follow: !answer.following }),
          });
          const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
          if (!response.ok) {
            followNote.append(updatesMessage(String(data.error ?? "Your follow could not be saved."), true));
            return;
          }
          void loadUpdates(author);
        } catch {
          followNote.append(updatesMessage("Lumcroft cannot be reached. Check your connection and try again.", true));
        }
      };
      void run();
    });
    followRow.append(followButton, followNote);
  } else if (!signedIn && !answer.is_owner) {
    const signIn = el("a", "", "Sign in to follow this author");
    signIn.href = signInHref({ next: window.location.pathname });
    followRow.append(signIn);
  }
  section.append(followRow);

  if (answer.is_owner) {
    if (answer.can_post) {
      const form = el("form", "public-review-form");
      form.append(el("h3", "public-review-heading", "Post an update"));
      const text = el("textarea", "public-review-text");
      text.rows = 4;
      text.maxLength = 500;
      text.placeholder = "A short public update for your readers (up to 500 characters).";
      text.setAttribute("aria-label", "Update text");
      const button = el("button", "site-button", "Post update");
      button.type = "submit";
      const note = el("div", "public-review-notes");
      form.append(text, button, note);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        note.replaceChildren();
        const run = async (): Promise<void> => {
          try {
            const response = await fetch("/api/v1/community/authors/updates", {
              method: "POST",
              credentials: "include",
              headers: { accept: "application/json", "content-type": "application/json" },
              body: JSON.stringify({ body: text.value }),
            });
            const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
            if (!response.ok) {
              if (data.needs_consent === true) {
                const line = updatesMessage("Accept the community rules before posting an update. ", true);
                const rules = el("a", "", "Read and accept the rules");
                rules.href = "/community.html#rules";
                line.append(rules);
                note.append(line);
              } else {
                note.append(updatesMessage(String(data.error ?? "Your update could not be posted."), true));
              }
              return;
            }
            void loadUpdates(author);
          } catch {
            note.append(updatesMessage("Lumcroft cannot be reached. Check your connection and try again.", true));
          }
        };
        void run();
      });
      section.append(form);
    } else {
      section.append(updatesMessage("Only approved authors can post updates. Updates appear once a book is approved."));
    }
  }

  const list = el("div", "public-update-list");
  const posts = Array.isArray(answer.posts) ? answer.posts : [];
  if (posts.length === 0) {
    list.append(el("p", "site-section-line", "No updates yet."));
  }
  for (const post of posts) {
    const item = el("article", "public-update");
    item.append(el("p", "public-update-body", post.body));
    const actions = el("div", "public-review-actions");
    if (post.status && post.status !== "visible") {
      actions.append(el("span", "public-muted", `Hidden by a moderator (${post.status}).`));
    }
    if (answer.is_owner) {
      const remove = el("button", "site-button quiet", "Delete");
      remove.type = "button";
      remove.addEventListener("click", () => {
        const run = async (): Promise<void> => {
          try {
            const response = await fetch(`/api/v1/community/authors/updates/${encodeURIComponent(post.id)}`, {
              method: "DELETE",
              credentials: "include",
              headers: { accept: "application/json" },
            });
            if (response.ok) void loadUpdates(author);
          } catch {
            // Keep the list as it was when the network fails.
          }
        };
        void run();
      });
      actions.append(remove);
    } else if (post.status === undefined || post.status === "visible") {
      const report = el("a", "public-review-report-link", "Report this update");
      report.href = `/report.html?${new URLSearchParams({ type: "author_update", id: post.id }).toString()}#report`;
      actions.append(report);
    }
    item.append(actions);
    list.append(item);
  }
  section.append(list);
  const works = page.querySelector(".public-works");
  if (works) page.insertBefore(section, works);
  else page.append(section);
}

// The Fanbase tab on the author page: a link to the fanbase when the author
// has opened one. The public fanbase page lives at /f/<slug>.
async function loadFanbaseTab(author: PublicAuthor): Promise<void> {
  try {
    const response = await fetch(`/api/v1/funbase/author/${encodeURIComponent(author.slug)}`, {
      credentials: "include",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return;
    const data = (await response.json()) as {
      fanbase?: { slug?: string; name?: string };
      posts_count?: number;
      members?: number;
    };
    const slug = typeof data.fanbase?.slug === "string" ? data.fanbase.slug : "";
    if (!slug) return;
    const page = document.querySelector<HTMLElement>("#main");
    if (!page || page.querySelector("#fanbase-tab")) return;
    const posts = Number(data.posts_count ?? 0);
    const members = Number(data.members ?? 0);
    const tab = el("nav", "site-section public-fanbase-tab");
    tab.id = "fanbase-tab";
    tab.setAttribute("aria-label", "Fanbase");
    tab.append(el("h2", "site-section-title", "Fanbase"));
    tab.append(
      el(
        "p",
        "site-section-line",
        `${data.fanbase?.name || "Author fanbase"} · ${String(posts)} ${posts === 1 ? "post" : "posts"} · ${String(members)} ${members === 1 ? "member" : "members"}`,
      ),
    );
    const open = el("a", "site-button", "Open the fanbase");
    open.href = `/f/${encodeURIComponent(slug)}`;
    tab.append(open);
    const works = page.querySelector(".public-works");
    if (works) page.insertBefore(tab, works);
    else page.append(tab);
  } catch {
    // The author page keeps its profile and books without the fanbase tab.
  }
}

async function loadUpdates(author: PublicAuthor): Promise<void> {
  try {
    const [updatesResponse, meResponse] = await Promise.all([
      fetch(`/api/v1/community/authors/${encodeURIComponent(author.slug)}/updates`, {
        credentials: "include",
        cache: "no-store",
        headers: { accept: "application/json" },
      }),
      fetch("/api/v1/auth/me", { credentials: "include", cache: "no-store", headers: { accept: "application/json" } }),
    ]);
    signedIn = meResponse.ok;
    if (!updatesResponse.ok) return;
    const data = (await updatesResponse.json()) as { updates?: AuthorUpdatesAnswer };
    if (data.updates) paintUpdates(author, data.updates);
  } catch {
    // The author page keeps its profile and books even when updates fail.
  }
}

void load();
