// Public Funbase directory at `/funbases.html`.
//
// Lists every public fanbase with its author, description, member count, post
// count and latest post time. The search box uses the `q` query parameter and
// the list loads page by page from `/api/v1/funbase/list`. Reading is public
// and needs no account. Every string is written with textContent; the Worker
// and Postgres return only public fanbase fields.

import { initLanguage } from "./i18n";
import { revealPage } from "./page-ready";
import { mountFrame } from "./site/frame";
import { applyTheme, storedTheme } from "./theme";

interface DirectoryFanbase {
  id: string;
  slug: string;
  name: string;
  description: string;
  author_slug: string;
  author_name: string;
  members: number;
  posts_count: number;
  latest_post_at: string | null;
  activity_at: string;
  url: string;
}

interface DirectoryPage {
  fanbases: DirectoryFanbase[];
  total: number;
  limit: number;
  offset: number;
  query: string;
}

const PAGE_SIZE = 24;

await initLanguage();
applyTheme(storedTheme());
document.body.classList.add("site-doc");

const root = document.querySelector<HTMLElement>("#app");
const params = new URLSearchParams(window.location.search);
let query = (params.get("q") ?? "").trim();
let items: DirectoryFanbase[] = [];
let total = 0;
let loading = false;
let requestId = 0;
let searchInput: HTMLInputElement | null = null;
let formHost: HTMLElement | null = null;
let countHost: HTMLElement | null = null;
let gridHost: HTMLElement | null = null;
let stateHost: HTMLElement | null = null;
let moreHost: HTMLElement | null = null;
let statusNote: HTMLElement | null = null;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function notice(text: string, isError = false): HTMLElement {
  const line = el("p", isError ? "public-review-note is-error" : "public-review-note", text);
  line.setAttribute("role", isError ? "alert" : "status");
  return line;
}

interface ApiAnswer {
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
}

async function api(path: string): Promise<ApiAnswer> {
  try {
    const response = await fetch(`/api${path}`, {
      method: "GET",
      credentials: "include",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: response.ok, status: response.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: "Lumcroft cannot be reached. Check your connection and try again." } };
  }
}

function when(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function countLabel(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

function setQuery(next: string): void {
  query = next.trim().slice(0, 100);
  const url = new URL(window.location.href);
  if (query) url.searchParams.set("q", query);
  else url.searchParams.delete("q");
  window.history.replaceState(null, "", url.toString());
}

function renderFrame(): void {
  mountFrame({ active: "fanbases" });
  const page = el("main", "site-main site-narrow public-page funbase-directory");
  page.id = "main";

  const head = el("header", "page-intro");
  head.append(
    el("p", "hero-kicker", "Fanbases"),
    el("h1", "page-title", "Find an author fanbase"),
    el(
      "p",
      "page-lead",
      "Every author on Lumcroft can open a fanbase. Read their posts and join the conversation in the comments.",
    ),
  );
  page.append(head);

  formHost = el("form", "funbase-directory-search");
  formHost.setAttribute("role", "search");
  searchInput = el("input", "public-review-select funbase-directory-input");
  searchInput.type = "search";
  searchInput.name = "q";
  searchInput.maxLength = 100;
  searchInput.placeholder = "Search fanbases";
  searchInput.setAttribute("aria-label", "Search fanbases by name, author or description");
  searchInput.value = query;
  const submit = el("button", "site-button", "Search");
  submit.type = "submit";
  formHost.append(searchInput, submit);
  formHost.addEventListener("submit", (event) => {
    event.preventDefault();
    setQuery(searchInput?.value ?? "");
    void load(true);
  });
  page.append(formHost);

  statusNote = notice("");
  statusNote.hidden = true;
  page.append(statusNote);

  const listHost = el("div", "funbase-directory-list");
  countHost = el("p", "public-muted funbase-directory-count");
  listHost.append(countHost);

  gridHost = el("div", "funbase-directory-grid");
  listHost.append(gridHost);

  stateHost = el("div", "funbase-directory-state");
  listHost.append(stateHost);

  moreHost = el("div", "hero-actions funbase-directory-more");
  listHost.append(moreHost);
  page.append(listHost);

  root?.replaceChildren(page);
  revealPage();
}

function paintLoading(): void {
  if (countHost) countHost.textContent = "";
  if (statusNote) statusNote.hidden = true;
  if (moreHost) moreHost.replaceChildren();
  if (stateHost) {
    const loading = el("div", "public-loading");
    loading.setAttribute("role", "status");
    loading.append(
      el("span", "public-skeleton"),
      el("span", "public-skeleton is-short"),
      el("p", "", "Loading fanbases…"),
    );
    stateHost.replaceChildren(loading);
  }
}

function paintCount(): void {
  if (!countHost) return;
  if (query) {
    countHost.textContent = `${countLabel(total, "fanbase", "fanbases")} for “${query}”`;
  } else {
    countHost.textContent = countLabel(total, "fanbase", "fanbases");
  }
}

function paintEmpty(): void {
  if (!stateHost) return;
  stateHost.replaceChildren();
  const box = el("div", "funbase-directory-empty");
  if (query) {
    box.append(
      el("h2", "site-section-title", "No fanbases match your search"),
      el("p", "page-lead", "Try a different author name, fanbase name or word from the description."),
    );
    const clear = el("button", "site-button quiet", "Clear search");
    clear.type = "button";
    clear.addEventListener("click", () => {
      if (searchInput) searchInput.value = "";
      setQuery("");
      void load(true);
    });
    box.append(clear);
  } else {
    box.append(
      el("h2", "site-section-title", "No fanbases yet"),
      el(
        "p",
        "page-lead",
        "No author has opened a fanbase yet. Authors can create one in Author Studio.",
      ),
    );
    const studio = el("a", "site-button", "Open Author Studio");
    studio.href = "/studio.html?tab=fanbase";
    box.append(studio);
  }
  stateHost.replaceChildren(box);
}

function paintError(text: string): void {
  if (stateHost && items.length === 0) {
    const box = el("div", "public-error");
    box.setAttribute("role", "alert");
    box.append(el("h2", "page-title", "The fanbases could not load"), el("p", "page-lead", text));
    const again = el("button", "site-button", "Try again");
    again.type = "button";
    again.addEventListener("click", () => void load(true));
    box.append(again);
    stateHost.replaceChildren(box);
  } else if (statusNote) {
    statusNote.replaceWith((statusNote = notice(text, true)));
    statusNote.hidden = false;
  }
}

function card(item: DirectoryFanbase): HTMLElement {
  const node = el("article", "funbase-directory-card");
  const titleLink = el("a", "funbase-directory-name", item.name || "Fanbase");
  titleLink.href = `/f/${encodeURIComponent(item.slug)}`;
  node.append(titleLink);

  const byline = el("p", "public-byline funbase-directory-author");
  byline.append(el("span", "", "By "));
  if (item.author_slug) {
    const author = el("a", "", item.author_name || "Author");
    author.href = `/authors/${encodeURIComponent(item.author_slug)}`;
    byline.append(author);
  } else {
    byline.append(el("span", "", item.author_name || "Author"));
  }
  node.append(byline);

  if (item.description) node.append(el("p", "funbase-directory-desc", item.description));

  const meta = el("p", "public-muted funbase-directory-meta");
  meta.append(
    el("span", "funbase-directory-stat", countLabel(item.members, "member", "members")),
    el("span", "funbase-directory-stat", countLabel(item.posts_count, "post", "posts")),
  );
  const latest = when(item.latest_post_at);
  meta.append(
    el(
      "span",
      "funbase-directory-stat",
      latest ? `Latest post ${latest}` : "No posts yet",
    ),
  );
  node.append(meta);

  const open = el("a", "site-button quiet funbase-directory-open", "Open fanbase");
  open.href = `/f/${encodeURIComponent(item.slug)}`;
  node.append(open);
  return node;
}

function paintList(): void {
  if (!gridHost) return;
  gridHost.replaceChildren();
  for (const item of items) gridHost.append(card(item));
  if (stateHost) stateHost.replaceChildren();
  if (items.length === 0) paintEmpty();
  if (moreHost) {
    moreHost.replaceChildren();
    if (items.length < total) {
      const more = el("button", "site-button quiet", loading ? "Loading…" : "Load more");
      more.type = "button";
      more.disabled = loading;
      more.addEventListener("click", () => void load(false));
      moreHost.append(more);
    }
  }
}

async function load(reset: boolean): Promise<void> {
  const ticket = ++requestId;
  if (reset) {
    items = [];
    total = 0;
  }
  loading = true;
  if (reset) paintLoading();
  else paintList();
  const offset = reset ? 0 : items.length;
  const search = new URLSearchParams();
  if (query) search.set("q", query);
  search.set("limit", String(PAGE_SIZE));
  search.set("offset", String(offset));
  const answer = await api(`/v1/funbase/list?${search.toString()}`);
  if (ticket !== requestId) return;
  loading = false;
  if (!answer.ok) {
    paintError(String(answer.data.error ?? "The fanbases are not available right now."));
    if (moreHost) moreHost.replaceChildren();
    return;
  }
  const data = answer.data as unknown as Partial<DirectoryPage>;
  const rows = Array.isArray(data.fanbases) ? (data.fanbases as DirectoryFanbase[]) : [];
  items = reset ? rows : items.concat(rows);
  total = Number(data.total ?? items.length);
  paintCount();
  paintList();
}

renderFrame();
void load(true);
