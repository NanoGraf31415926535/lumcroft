// The Telegram mini app page at `/telegram.html`.
//
// Telegram opens this page inside the client window and gives it a signed
// `initData` string. The page sends that string to the Worker, which checks the
// signature with the shelf bot token (@lumcroft_shelf_bot) and sets the same session cookie the website
// uses. A linked account then sees its own shelf; picking a book opens it in
// the Lumcroft reader on the same site, where paid books keep the same lock as
// on the website.
//
// A Telegram account that is not linked yet sees one leather card: get a link
// code on the Lumcroft settings page, type it here (or open the bot link that
// already carries the code), and the accounts are linked.

import { revealPage } from "./page-ready";
import { applyTheme } from "./theme";

const API_BASE = "/api";
const BOT_URL = "https://t.me/lumcroft_shelf_bot";
const SETTINGS_URL = "https://lumcroft.pages.dev/?page=settings";
const READER_PATH = "/?page=library&open=";
const CODE_PATTERN = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;

interface TelegramWebApp {
  initData?: string;
  initDataUnsafe?: { start_param?: string };
  ready?: () => void;
  expand?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  disableVerticalSwipes?: () => void;
  openLink?: (url: string) => void;
}

interface ShelfBook {
  id: string;
  title: string;
  author?: string | null;
  format?: string | null;
  source?: string | null;
  from_store?: unknown;
}

interface ShelfDocument {
  books?: ShelfBook[];
}

interface Account {
  email?: string | null;
}

let tg: TelegramWebApp | undefined;
let initData = "";
let startCode = "";
let accountEmail = "";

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

function normalizeCode(value: string): string {
  return value.toUpperCase().replace(/[\s-]+/g, "").slice(0, 16);
}

function root(): HTMLElement | null {
  return document.querySelector<HTMLElement>("#app");
}

function openExternal(url: string): void {
  if (typeof tg?.openLink === "function") {
    tg.openLink(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

function externalLink(className: string, label: string, href: string): HTMLAnchorElement {
  const link = el("a", className, label);
  link.href = href;
  link.rel = "noopener noreferrer";
  link.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1) {
      return;
    }
    event.preventDefault();
    openExternal(href);
  });
  return link;
}

function brandMark(): HTMLElement {
  const mark = document.createElement("img");
  mark.className = "tg-brand-mark";
  mark.src = "/icons/icon-192.png";
  mark.alt = "";
  mark.width = 26;
  mark.height = 26;
  return mark;
}

/// The frame of the mini app: a top bar with the brand, a main column, and a
/// quiet footer. It fills the Telegram window at every height.
function frame(who: string | null): { main: HTMLElement; foot: HTMLElement } {
  const gate = el("div", "tg-gate");
  const top = el("header", "tg-top");
  const brand = el("a", "tg-brand");
  brand.href = "/";
  brand.append(brandMark(), el("span", "tg-brand-name", "Lumcroft"));
  top.append(brand);
  if (who) {
    top.append(el("span", "tg-top-who", who));
  }
  const main = el("main", "tg-main");
  const foot = el("footer", "tg-foot");
  foot.append(el("span", "", "Lumcroft for Telegram"));
  gate.append(top, main, foot);
  root()?.replaceChildren(gate);
  return { main, foot };
}

function sentenceOf(body: Record<string, unknown> | null, status: number): string {
  const error = body?.error;
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  return status === 0
    ? "Lumcroft cannot be reached. Check your connection and try again."
    : `Lumcroft answered ${String(status)}. Try again in a moment.`;
}

async function call(
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      credentials: "include",
      cache: "no-store",
      ...init,
      headers: {
        accept: "application/json",
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    return { status: 0, body: null };
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: response.status, body };
}

/// Clear a leftover website session cookie. Used when the Telegram account is
/// not linked, so the reader can never open through an older cookie.
async function clearSessionCookie(): Promise<void> {
  await call("/v1/auth/logout", { method: "POST" }).catch(() => null);
}

function drawLoading(text: string): void {
  const { main } = frame(null);
  const card = el("section", "tg-card");
  card.setAttribute("aria-busy", "true");
  card.append(el("p", "tg-kicker", "Lumcroft for Telegram"), el("h1", "tg-title", "Your shelf"));
  const line = el("p", "tg-line", text);
  line.setAttribute("role", "status");
  card.append(line);
  const rows = el("div", "tg-skeleton");
  rows.setAttribute("aria-hidden", "true");
  rows.append(el("span", "tg-skel tg-skel-title"), el("span", "tg-skel tg-skel-line"));
  card.append(rows);
  main.append(card);
  revealPage();
}

function drawError(text: string, retry: () => void): void {
  const { main } = frame(null);
  const card = el("section", "tg-card");
  card.setAttribute("role", "alert");
  card.append(
    el("p", "tg-kicker", "Lumcroft for Telegram"),
    el("h1", "tg-title", "Your shelf"),
    el("p", "tg-line", text),
  );
  const actions = el("div", "tg-actions");
  const again = el("button", "ctl-button", "Try again");
  again.type = "button";
  again.dataset.tone = "primary";
  again.addEventListener("click", retry);
  actions.append(again);
  card.append(actions);
  main.append(card);
  revealPage();
}

/// The page opened in a normal browser, not inside Telegram.
function drawOutside(): void {
  const { main } = frame(null);
  const card = el("section", "tg-card");
  card.append(
    el("p", "tg-kicker", "Lumcroft for Telegram"),
    el("h1", "tg-title", "Read in Telegram"),
    el(
      "p",
      "tg-line",
      "Open the Lumcroft bot in Telegram to see your shelf in the mini app and pick up a book.",
    ),
  );
  const actions = el("div", "tg-actions");
  const open = externalLink("ctl-button", "Open the Lumcroft bot", BOT_URL);
  open.dataset.tone = "primary";
  const site = el("a", "ctl-button", "Open Lumcroft");
  site.href = "/";
  site.dataset.tone = "quiet";
  actions.append(open, site);
  card.append(actions);
  main.append(card);
  const foot = el("a", "account-link", "Settings and link code");
  foot.href = SETTINGS_URL;
  main.parentElement?.lastElementChild?.append(foot);
  revealPage();
}

/// The link card: the Telegram account has no Lumcroft account yet.
function drawLink(options: { code?: string; notice?: string; failed?: boolean }): void {
  const { main } = frame(null);
  const card = el("section", "tg-card");
  card.append(
    el("p", "tg-kicker", "Lumcroft for Telegram"),
    el("h1", "tg-title", "Link your account"),
    el(
      "p",
      "tg-line",
      "This Telegram account is not linked to a Lumcroft account yet. Open Lumcroft settings on the website, choose Get link code, then type the code here.",
    ),
  );
  if (options.notice) {
    const notice = el("p", `tg-notice${options.failed ? " is-failed" : ""}`, options.notice);
    notice.setAttribute("role", options.failed ? "alert" : "status");
    card.append(notice);
  }

  const form = el("form", "tg-code-field");
  form.noValidate = true;
  const label = el("label", "account-label", "Link code");
  const input = el("input", "account-input tg-code-input");
  input.type = "text";
  input.name = "code";
  input.placeholder = "ABCD2345";
  input.autocomplete = "off";
  input.autocapitalize = "characters";
  input.spellcheck = false;
  input.maxLength = 16;
  input.inputMode = "text";
  input.value = normalizeCode(options.code ?? "");
  input.setAttribute("aria-label", "Link code from Lumcroft settings");
  form.append(label, input);

  const failure = el("p", "tg-notice is-failed");
  failure.setAttribute("role", "alert");
  failure.hidden = true;

  const submit = el("button", "ctl-button", "Link and open my shelf");
  submit.type = "submit";
  submit.dataset.tone = "primary";
  submit.style.width = "100%";

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const code = normalizeCode(input.value);
    failure.hidden = true;
    if (!CODE_PATTERN.test(code)) {
      failure.textContent = "A link code has eight letters and digits. Check the code on Lumcroft settings.";
      failure.hidden = false;
      input.focus();
      return;
    }
    submit.disabled = true;
    submit.textContent = "Linking…";
    void linkWithCode(code).finally(() => {
      submit.disabled = false;
      submit.textContent = "Link and open my shelf";
    });
  });
  form.append(failure, submit);

  const actions = el("div", "tg-actions-row");
  const settings = externalLink("ctl-button", "Open Lumcroft settings", SETTINGS_URL);
  settings.dataset.tone = "quiet";
  const bot = externalLink("ctl-button", "Open the bot", BOT_URL);
  bot.dataset.tone = "quiet";
  actions.append(settings, bot);

  card.append(form, actions);
  main.append(card);
  revealPage();
  if (!options.code) {
    window.setTimeout(() => input.focus(), 60);
  }
}

/// The shelf: the books of the signed-in account, each one opening the reader.
function drawShelf(books: ShelfBook[]): void {
  const { main, foot } = frame(accountEmail || null);
  const card = el("section", "tg-card");
  const head = el("div", "tg-shelf-head");
  const count = books.length;
  head.append(
    el("p", "tg-kicker", "Lumcroft for Telegram"),
    el("h1", "tg-title", "Your shelf"),
    el(
      "p",
      "tg-count",
      count === 1 ? "1 book in your account." : `${String(count)} books in your account.`,
    ),
  );
  card.append(head);

  if (count === 0) {
    card.append(
      el(
        "p",
        "tg-line",
        "Your shelf is empty. Open Lumcroft to add a book or pick one from the store, then come back here.",
      ),
    );
    const actions = el("div", "tg-actions-row");
    const open = el("a", "ctl-button", "Open Lumcroft");
    open.href = "/?page=library";
    open.dataset.tone = "primary";
    const store = el("a", "ctl-button", "Browse the store");
    store.href = "/#store";
    store.dataset.tone = "quiet";
    actions.append(open, store);
    card.append(actions);
  } else {
    const list = el("ul", "tg-list");
    for (const book of books) {
      const item = el("li", "tg-book");
      const link = el("a", "tg-book-link");
      // The reader is the same site and the same session cookie, so a paid
      // book keeps the same lock here as on the website.
      link.href = `${READER_PATH}${encodeURIComponent(book.id)}`;
      const words = el("span", "tg-book-words");
      words.append(el("span", "tg-book-title", book.title));
      const meta = el("span", "tg-book-meta");
      const parts: string[] = [];
      if (book.author) {
        parts.push(book.author);
      }
      if (book.format) {
        parts.push(book.format.toUpperCase());
      }
      if (parts.length > 0) {
        meta.append(el("span", "", parts.join(" · ")));
      }
      if (book.from_store) {
        meta.append(el("span", "tg-tag", "Store"));
      } else if (book.source === "saved_page") {
        meta.append(el("span", "tg-tag", "Saved page"));
      }
      if (meta.childNodes.length > 0) {
        words.append(meta);
      }
      link.append(el("span", "tg-spine"), words, el("span", "tg-chevron", "›"));
      link.setAttribute("aria-label", `Open ${book.title} in the reader`);
      item.append(link);
      list.append(item);
    }
    card.append(list);
  }
  main.append(card);

  const unlink = el("button", "account-link", "Unlink Telegram");
  unlink.type = "button";
  unlink.dataset.tone = "danger";
  unlink.addEventListener("click", () => openUnlinkDialog());
  foot.append(unlink);
  revealPage();
}

/// A leather confirmation over the shelf. Unlinking signs the mini app out at
/// once and clears the session cookie, so the reader cannot open from it.
function openUnlinkDialog(): void {
  const existing = document.querySelector(".tg-confirm-backdrop");
  if (existing) {
    return;
  }
  const backdrop = el("div", "tg-confirm-backdrop");
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", "Unlink Telegram");
  const box = el("div", "tg-confirm");
  box.append(
    el("h2", "tg-confirm-title", "Unlink Telegram?"),
    el(
      "p",
      "tg-line",
      "The mini app signs out and this Telegram account can no longer open your Lumcroft shelf. You can link again from Lumcroft settings at any time.",
    ),
  );
  const status = el("p", "tg-notice is-failed");
  status.setAttribute("role", "alert");
  status.hidden = true;
  const actions = el("div", "tg-confirm-actions");
  const keep = el("button", "ctl-button", "Keep linked");
  keep.type = "button";
  keep.dataset.tone = "quiet";
  const remove = el("button", "ctl-button", "Unlink");
  remove.type = "button";
  remove.dataset.tone = "danger";
  const close = () => backdrop.remove();
  keep.addEventListener("click", close);
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) {
      close();
    }
  });
  remove.addEventListener("click", () => {
    remove.disabled = true;
    keep.disabled = true;
    remove.textContent = "Unlinking…";
    void (async () => {
      const answer = await call("/v1/telegram/link", { method: "DELETE" });
      if (answer.status !== 200) {
        status.textContent = sentenceOf(answer.body, answer.status);
        status.hidden = false;
        remove.disabled = false;
        keep.disabled = false;
        remove.textContent = "Unlink";
        return;
      }
      await clearSessionCookie();
      close();
      accountEmail = "";
      drawLink({ notice: "Telegram is unlinked from Lumcroft." });
    })();
  });
  actions.append(keep, remove);
  box.append(status, actions);
  backdrop.append(box);
  document.body.append(backdrop);
}

/// Send a link code with the signed Telegram initData.
async function linkWithCode(code: string): Promise<void> {
  const answer = await call("/v1/telegram/session", {
    method: "POST",
    body: JSON.stringify({ init_data: initData, code }),
  });
  if (answer.status === 200) {
    await showShelf(answer.body?.user as Account | undefined);
    return;
  }
  if (answer.status === 0) {
    drawError(sentenceOf(answer.body, 0), () => drawLink({ code }));
    return;
  }
  drawLink({ code: "", notice: sentenceOf(answer.body, answer.status), failed: true });
}

/// Sign in with the signed Telegram initData and show the account's shelf.
async function begin(code = ""): Promise<void> {
  if (!initData) {
    drawOutside();
    return;
  }
  drawLoading(code ? "Linking your account…" : "Opening your shelf…");
  const answer = await call("/v1/telegram/session", {
    method: "POST",
    body: JSON.stringify({ init_data: initData, ...(code ? { code } : {}) }),
  });
  if (answer.status === 200) {
    await showShelf(answer.body?.user as Account | undefined);
    return;
  }
  const text = sentenceOf(answer.body, answer.status);
  if (answer.status === 401 && answer.body?.verified === true) {
    // Telegram is real, but this account is not linked (or the link is gone).
    // Clear any older cookie so the reader cannot open through it.
    await clearSessionCookie();
    drawLink({ notice: text, code });
    return;
  }
  if (answer.status === 400 || answer.status === 409) {
    drawLink({ notice: text, failed: true });
    return;
  }
  if (answer.status === 0) {
    drawError(text, () => {
      void begin(code);
    });
    return;
  }
  drawError(text, () => {
    window.location.reload();
  });
}

async function showShelf(user: Account | undefined): Promise<void> {
  accountEmail = typeof user?.email === "string" ? user.email : "";
  drawLoading("Loading your shelf…");
  const answer = await call("/v1/shelf");
  if (answer.status === 401) {
    await clearSessionCookie();
    drawLink({ notice: "Sign in again from Telegram. Close the mini app and open it from the bot." });
    return;
  }
  if (answer.status !== 200) {
    drawError(sentenceOf(answer.body, answer.status), () => {
      void showShelf(user);
    });
    return;
  }
  const shelf = (answer.body ?? {}) as ShelfDocument;
  const books = Array.isArray(shelf.books) ? shelf.books : [];
  drawShelf(
    books.filter(
      (book): book is ShelfBook =>
        Boolean(book) && typeof book.id === "string" && typeof book.title === "string",
    ),
  );
}

function setup(): void {
  applyTheme("leather");
  document.documentElement.classList.add("tg-page");
  document.body.classList.add("account-open", "tg-open");

  const tele = (window as unknown as { Telegram?: { WebApp?: TelegramWebApp } }).Telegram;
  tg = tele?.WebApp;
  initData = typeof tg?.initData === "string" ? tg.initData.trim() : "";
  const fromTg = typeof tg?.initDataUnsafe?.start_param === "string" ? tg.initDataUnsafe.start_param : "";
  const fromUrl = new URLSearchParams(window.location.search).get("tgWebAppStartParam") ?? "";
  const rawStart = normalizeCode(fromTg || fromUrl);
  startCode = CODE_PATTERN.test(rawStart) ? rawStart : "";

  if (tg) {
    try {
      tg.ready?.();
      tg.expand?.();
      tg.disableVerticalSwipes?.();
      const styles = getComputedStyle(document.documentElement);
      const bg = styles.getPropertyValue("--bg").trim();
      if (bg) {
        tg.setHeaderColor?.(bg);
        tg.setBackgroundColor?.(bg);
      }
    } catch {
      // The page still works when a Telegram method is missing.
    }
  }

  void begin(startCode);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", setup, { once: true });
} else {
  setup();
}
