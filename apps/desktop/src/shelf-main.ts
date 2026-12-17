// The shelf page: the real shelf of the account, with three designed states.
//
// Loading shows grey skeleton rows, never a spinner on an empty page. An empty
// shelf says so and offers a button to add a book. A shelf that cannot be read
// says so in one sentence and offers Try again. A signed out visitor goes to
// the sign in page.

import { authLogout, authMe, API_BASE } from "./account/browser";
import { adoptAccountLanguage, initLanguage } from "./i18n";
import { playMotion } from "./motion";
import { applyTheme, storedTheme } from "./theme";
import { revealPage } from "./page-ready";

await initLanguage();
applyTheme(storedTheme());
document.body.classList.add("account-open");

const root = document.querySelector<HTMLElement>("#app");

interface ShelfRow {
  id: string;
  title: string;
  author: string | null;
  format: string;
  last_read: number | null;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text) {
    node.textContent = text;
  }
  return node;
}

function frame(email: string): { main: HTMLElement; addButton: HTMLAnchorElement } {
  const gate = el("div", "account-gate shelf-gate");
  const top = el("header", "account-top");
  const brand = el("a", "account-brand");
  brand.href = "/";
  const mark = document.createElement("img");
  mark.className = "account-brand-mark";
  mark.src = "/icons/icon-192.png";
  mark.alt = "";
  mark.width = 24;
  mark.height = 24;
  brand.append(mark, el("span", "account-brand-name", "Pagefold"));

  const who = el("span", "shelf-who", email);
  const out = el("button", "ctl-button shelf-signout", "Sign out");
  out.type = "button";
  out.dataset.tone = "quiet";
  out.addEventListener("click", () => {
    void authLogout().then(() => window.location.assign("/signin.html"));
  });
  top.append(brand, who, out);

  const main = el("main", "account-main shelf-main");

  const foot = el("footer", "account-foot");
  const row = el("div", "account-foot-row");
  for (const [label, href] of [
    ["Help", "/help.html"],
    ["What's new", "/whats-new.html"],
    ["Contact", "/?page=contact"],
    ["Privacy", "/privacy.html"],
    ["Developer", "/developer.html"],
  ] as const) {
    const link = el("a", "account-foot-link", label);
    link.href = href;
    row.append(link);
  }
  foot.append(row);
  gate.append(top, main, foot);
  root?.replaceChildren(gate);

  const addButton = el("a", "ctl-button shelf-add", "Add a book");
  addButton.href = "/";
  addButton.dataset.tone = "primary";
  return { main, addButton };
}

// The shelf row of the API, as the Worker keeps it.
interface ShelfDocument {
  books?: { id: string; title: string; author?: string | null; format?: string; last_read?: number | null }[];
  settings?: {
    language?: unknown;
    extra?: Record<string, unknown> | null;
  } | null;
}

let shelfLanguage: string | null = null;

function languageOf(document: ShelfDocument): string | null {
  const settings = document.settings ?? {};
  const extra = settings.extra ?? {};
  const packed = extra.pagefold_web_settings;
  if (typeof packed === "string") {
    try {
      const parsed = JSON.parse(packed) as { language?: unknown };
      if (typeof parsed.language === "string") {
        return parsed.language;
      }
    } catch {
      // A shelf with no readable settings falls through to the plain field.
    }
  }
  return typeof settings.language === "string" ? settings.language : null;
}

function readShelf(): Promise<ShelfRow[]> {
  return fetch(`${API_BASE}/v1/shelf`, { credentials: "include", headers: { accept: "application/json" } })
    .then(async (response) => {
      if (response.status === 401) {
        window.location.replace("/signin.html");
        throw new Error("Sign in to see your shelf.");
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(
          typeof body?.error === "string" && body.error.trim()
            ? body.error
            : "The shelf could not be loaded. Try again.",
        );
      }
      const document = (await response.json()) as ShelfDocument;
      shelfLanguage = languageOf(document);
      return (document.books ?? []).map((book) => ({
        id: book.id,
        title: book.title,
        author: book.author ?? null,
        format: book.format ?? "book",
        last_read: book.last_read ?? null,
      }));
    })
    .catch((error: unknown) => {
      if (error instanceof TypeError) {
        throw new Error("The shelf could not be loaded. Check your connection and try again.");
      }
      throw error;
    });
}

function drawLoading(main: HTMLElement): void {
  main.setAttribute("aria-busy", "true");
  const box = el("section", "account-card shelf-card");
  box.append(el("h1", "account-title", "Your shelf"));
  box.append(el("p", "account-line", "Loading your shelf…"));
  const list = el("div", "shelf-list");
  for (let index = 0; index < 4; index += 1) {
    const row = el("div", "shelf-row shelf-skeleton");
    row.setAttribute("aria-hidden", "true");
    row.append(el("span", "shelf-skel shelf-skel-title"), el("span", "shelf-skel shelf-skel-line"));
    list.append(row);
  }
  box.append(list);
  main.replaceChildren(box);
}

function drawEmpty(main: HTMLElement, add: HTMLAnchorElement): void {
  main.removeAttribute("aria-busy");
  const box = el("section", "account-card shelf-card");
  const art = el("div", "shelf-empty-art");
  art.setAttribute("aria-hidden", "true");
  art.append(el("span", "shelf-empty-sheet"), el("span", "shelf-empty-sheet shelf-empty-sheet-back"));
  box.append(
    el("h1", "account-title", "Your shelf"),
    art,
    el("p", "account-line shelf-empty-line", "Your shelf is empty. Add a book and it will wait for you here."),
  );
  const actions = el("div", "shelf-actions");
  actions.append(add);
  box.append(actions);
  main.replaceChildren(box);
}

function drawFailed(main: HTMLElement, sentence: string, retry: () => void): void {
  main.removeAttribute("aria-busy");
  const box = el("section", "account-card shelf-card");
  box.setAttribute("role", "alert");
  box.append(el("h1", "account-title", "Your shelf"), el("p", "account-line shelf-failed-line", sentence));
  const actions = el("div", "shelf-actions");
  const again = el("button", "ctl-button shelf-retry", "Try again");
  again.type = "button";
  again.dataset.tone = "primary";
  again.addEventListener("click", retry);
  actions.append(again);
  box.append(actions);
  main.replaceChildren(box);
}

let paintedCount: number | null = null;

function drawBooks(main: HTMLElement, books: ShelfRow[], add: HTMLAnchorElement): void {
  main.removeAttribute("aria-busy");
  const box = el("section", "account-card shelf-card");
  const count = books.length;
  const countLine = el(
    "p",
    "account-line shelf-count",
    `${String(count)} ${count === 1 ? "book" : "books"} in your account.`,
  );
  box.append(el("h1", "account-title", "Your shelf"), countLine);
  const list = el("ul", "shelf-list shelf-books");
  const firstPaint = paintedCount === null;
  const grew = paintedCount !== null && count > paintedCount;
  let lastItem: HTMLElement | null = null;
  books.forEach((book, index) => {
    const item = el("li", "shelf-row");
    const words = el("div", "shelf-book-words");
    const meta = el("span", "shelf-book-meta");
    if (book.author) {
      meta.append(el("span", "shelf-book-author", book.author));
    }
    if (book.author && book.format) {
      meta.append(" · ");
    }
    if (book.format) {
      meta.append(el("span", "shelf-book-format", book.format));
    }
    words.append(el("span", "shelf-book-title", book.title), meta);
    item.append(el("span", "shelf-spine"), words);
    // Soft stagger on first paint only, at most 8 rows; a newly added book
    // settles into place and the count ticks up.
    if (firstPaint) {
      playMotion(item, "shelf-row", index);
    }
    lastItem = item;
    list.append(item);
  });
  if (grew) {
    if (lastItem) {
      playMotion(lastItem, "book-added");
    }
    playMotion(countLine, "book-count-tick");
  }
  paintedCount = count;
  box.append(list);
  const actions = el("div", "shelf-actions");
  actions.append(add);
  box.append(actions);
  main.replaceChildren(box);
}

async function start(): Promise<void> {
  if (!root) {
    return;
  }
  const me = await authMe().catch(() => ({ signed_in: false, email: null, user_id: null, is_admin: false }));
  if (!me.signed_in) {
    window.location.replace("/signin.html");
    return;
  }
  const { main, addButton } = frame(me.email ?? "");
  const load = async () => {
    drawLoading(main);
    revealPage();
    try {
      const books = await readShelf();
      if (shelfLanguage) {
        await adoptAccountLanguage(shelfLanguage);
      }
      if (books.length === 0) {
        drawEmpty(main, addButton);
      } else {
        drawBooks(main, books, addButton);
      }
    } catch (error) {
      drawFailed(main, error instanceof Error ? error.message : "The shelf could not be loaded.", () => {
        void load();
      });
    }
  };
  await load();
}

void start();
