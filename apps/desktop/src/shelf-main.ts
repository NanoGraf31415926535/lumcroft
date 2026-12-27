// The legacy shelf page at `/shelf.html`: the shelf of the account, with a
// clear way into the app.
//
// Sign in no longer lands here, but old links and bookmarks still work. The
// page keeps the leather style: a primary "Open the app" button leads to the
// library, every book row opens that book in the reader, and a signed out
// visitor sees a sign in link. Loading shows grey skeleton rows, an empty shelf
// says so, and a failed read offers Try again.

import { authLogout, authMe, API_BASE } from "./account/browser";
import { adoptAccountLanguage, initLanguage } from "./i18n";
import { playMotion } from "./motion";
import { skeletonHandoff } from "./transitions";
import { APP_LIBRARY_PATH, signInHref } from "./post-signin";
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

class SignedOutError extends Error {}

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

/// The small entry to the Telegram mini app, in the app's own button style.
function telegramLink(): HTMLAnchorElement {
  const link = el("a", "ctl-button shelf-telegram", "Read in Telegram");
  link.href = "https://t.me/artems_ai_assistent_bot";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.dataset.tone = "quiet";
  return link;
}

function frame(email: string | null): { main: HTMLElement; openButton: HTMLAnchorElement } {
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
  brand.append(mark, el("span", "account-brand-name", "Lumcroft"));
  top.append(brand);

  if (email !== null) {
    const who = el("span", "shelf-who", email);
    const out = el("button", "ctl-button shelf-signout", "Sign out");
    out.type = "button";
    out.dataset.tone = "quiet";
    out.addEventListener("click", () => {
      void authLogout().then(() => window.location.assign(signInHref()));
    });
    top.append(who, out);
  }

  const main = el("main", "account-main shelf-main");
  gate.append(top, main);
  root?.replaceChildren(gate);

  const openButton = el("a", "ctl-button shelf-open", "Open the app");
  openButton.href = APP_LIBRARY_PATH;
  openButton.dataset.tone = "primary";
  return { main, openButton };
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
        throw new SignedOutError("Sign in to see your shelf.");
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
      if (error instanceof SignedOutError) {
        throw error;
      }
      if (error instanceof TypeError) {
        throw new Error("The shelf could not be loaded. Check your connection and try again.");
      }
      throw error;
    });
}

function drawSignedOut(): void {
  if (!root) {
    return;
  }
  const { main } = frame(null);
  const box = el("section", "account-card shelf-card");
  box.append(
    el("h1", "account-title", "Your shelf"),
    el("p", "account-line", "Sign in to see the books on your shelf and open the app."),
  );
  const actions = el("div", "shelf-actions");
  const signIn = el("a", "ctl-button shelf-signin", "Sign in");
  signIn.href = signInHref();
  signIn.dataset.tone = "primary";
  actions.append(signIn);
  box.append(actions);
  main.replaceChildren(box);
  revealPage();
}

function drawLoading(main: HTMLElement, openButton: HTMLAnchorElement): void {
  main.setAttribute("aria-busy", "true");
  const box = el("section", "account-card shelf-card");
  box.append(el("h1", "account-title", "Your shelf"));
  box.append(el("p", "account-line", "Loading your shelf…"));
  const actions = el("div", "shelf-actions");
  actions.append(openButton);
  box.append(actions);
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

function drawEmpty(main: HTMLElement, openButton: HTMLAnchorElement): void {
  main.removeAttribute("aria-busy");
  const box = el("section", "account-card shelf-card");
  const art = el("div", "shelf-empty-art");
  art.setAttribute("aria-hidden", "true");
  art.append(el("span", "shelf-empty-sheet"), el("span", "shelf-empty-sheet shelf-empty-sheet-back"));
  box.append(
    el("h1", "account-title", "Your shelf"),
    art,
    el("p", "account-line shelf-empty-line", "Your shelf is empty. Open the app to add a book."),
  );
  const actions = el("div", "shelf-actions");
  actions.append(openButton, telegramLink());
  box.append(actions);
  skeletonHandoff(main, () => main.replaceChildren(box));
}

function drawFailed(
  main: HTMLElement,
  sentence: string,
  openButton: HTMLAnchorElement,
  retry: () => void,
): void {
  main.removeAttribute("aria-busy");
  const box = el("section", "account-card shelf-card");
  box.setAttribute("role", "alert");
  box.append(el("h1", "account-title", "Your shelf"), el("p", "account-line shelf-failed-line", sentence));
  const actions = el("div", "shelf-actions");
  const again = el("button", "ctl-button shelf-retry", "Try again");
  again.type = "button";
  again.dataset.tone = "quiet";
  again.addEventListener("click", retry);
  actions.append(openButton, telegramLink(), again);
  box.append(actions);
  skeletonHandoff(main, () => main.replaceChildren(box));
}

let paintedCount: number | null = null;

function drawBooks(main: HTMLElement, books: ShelfRow[], openButton: HTMLAnchorElement): void {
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
    const item = el("li", "shelf-row shelf-book");
    const link = el("a", "shelf-book-link");
    link.href = `${APP_LIBRARY_PATH}&open=${encodeURIComponent(book.id)}`;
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
    link.append(el("span", "shelf-spine"), words);
    item.append(link);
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
  actions.append(openButton, telegramLink());
  box.append(actions);
  skeletonHandoff(main, () => main.replaceChildren(box));
}

async function start(): Promise<void> {
  if (!root) {
    return;
  }
  const me = await authMe().catch(() => ({ signed_in: false, email: null, user_id: null, is_admin: false }));
  if (!me.signed_in) {
    drawSignedOut();
    return;
  }
  const { main, openButton } = frame(me.email ?? "");
  const load = async () => {
    drawLoading(main, openButton);
    revealPage();
    try {
      const books = await readShelf();
      if (shelfLanguage) {
        await adoptAccountLanguage(shelfLanguage);
      }
      if (books.length === 0) {
        drawEmpty(main, openButton);
      } else {
        drawBooks(main, books, openButton);
      }
    } catch (error) {
      if (error instanceof SignedOutError) {
        drawSignedOut();
        return;
      }
      drawFailed(
        main,
        error instanceof Error ? error.message : "The shelf could not be loaded.",
        openButton,
        () => {
          void load();
        },
      );
    }
  };
  await load();
}

void start();
