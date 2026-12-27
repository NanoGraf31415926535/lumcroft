// The Telegram mini app page at `/telegram.html`.
//
// Telegram opens this page inside the client window and gives it a signed
// `initData` string. The page sends that string to the Worker, which checks the
// signature with the shelf bot token (@lumcroft_shelf_bot) and sets the same session cookie the website
// uses. A linked account then sees its own shelf; picking a book opens it in
// the Lumcroft reader on the same site, where paid books keep the same lock as
// on the website.
//
// The page is its own small app, not a piece of the website: one compact app
// bar, one scroll area, no site header, footer or sidebar. It fills the
// Telegram viewport, follows the Telegram theme colours and safe areas when it
// runs inside Telegram, and falls back to the leather desk palette outside it.
//
// A Telegram account that is not linked yet sees one clean screen: get a link
// code on the Lumcroft settings page, type it in a masked field with Show and
// Copy, and the accounts are linked.

import { icon } from "./icons";
import { revealPage } from "./page-ready";
import { applyTheme } from "./theme";

const API_BASE = "/api";
const BOT_URL = "https://t.me/lumcroft_shelf_bot";
const SETTINGS_URL = "https://lumcroft.pages.dev/?page=settings";
const READER_PATH = "/?page=library&open=";
const CODE_PATTERN = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;

interface TelegramThemeParams {
  bg_color?: string;
  secondary_bg_color?: string;
  text_color?: string;
  hint_color?: string;
  link_color?: string;
  button_color?: string;
  button_text_color?: string;
  destructive_text_color?: string;
  header_bg_color?: string;
  [key: string]: string | undefined;
}

interface TelegramInsets {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

interface TelegramBackButton {
  show?: () => void;
  hide?: () => void;
  onClick?: (handler: () => void) => void;
  offClick?: (handler: () => void) => void;
}

interface TelegramHaptics {
  impactOccurred?: (style: string) => void;
  selectionChanged?: () => void;
}

interface TelegramWebApp {
  initData?: string;
  initDataUnsafe?: { start_param?: string };
  themeParams?: TelegramThemeParams;
  colorScheme?: string;
  viewportHeight?: number;
  viewportStableHeight?: number;
  safeAreaInset?: TelegramInsets;
  contentSafeAreaInset?: TelegramInsets;
  ready?: () => void;
  expand?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  disableVerticalSwipes?: () => void;
  openLink?: (url: string) => void;
  onEvent?: (event: string, handler: () => void) => void;
  BackButton?: TelegramBackButton;
  HapticFeedback?: TelegramHaptics;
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
let lastBooks: ShelfBook[] | null = null;
let tgBackHandler: (() => void) | null = null;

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

/// A short tap of the phone, when the Telegram client offers it.
function haptic(kind: "light" | "medium" | "select" = "light"): void {
  try {
    if (kind === "select") {
      tg?.HapticFeedback?.selectionChanged?.();
    } else {
      tg?.HapticFeedback?.impactOccurred?.(kind);
    }
  } catch {
    // Older Telegram clients have no haptics. The tap still works.
  }
}

/// One icon of the app set, in the colour of the text around it.
function tgIcon(name: "back" | "forward" | "copy" | "check" | "person" | "read"): SVGSVGElement {
  return icon(name, { className: "tg-icon" });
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
    haptic();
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

// ---------- Telegram theme, viewport and safe area ----------

/// The Telegram theme keys the app follows, and the CSS variable of each.
/// A missing or malformed colour leaves its variable unset, so the leather
/// palette of the theme tokens stands in.
const PALETTE: Array<[string, string]> = [
  ["bg_color", "--tg-bg"],
  ["secondary_bg_color", "--tg-surface"],
  ["text_color", "--tg-ink"],
  ["hint_color", "--tg-muted"],
  ["link_color", "--tg-link"],
  ["button_color", "--tg-accent"],
  ["button_text_color", "--tg-accent-ink"],
  ["destructive_text_color", "--tg-danger"],
  ["header_bg_color", "--tg-bar"],
];

/// A hex colour as Telegram sends it, or an empty string for anything else.
function telegramColour(value: string | undefined): string {
  if (typeof value !== "string") {
    return "";
  }
  const text = value.trim();
  return /^#[0-9a-f]{3}(?:[0-9a-f]{3})?(?:[0-9a-f]{2})?$/i.test(text) ? text : "";
}

/// The brightness of a hex colour, to pick the Telegram colour scheme.
function isDark(colour: string): boolean {
  const clean = colour.trim().replace("#", "");
  const size = clean.length === 3 ? 1 : 2;
  const [red = 0, green = 0, blue = 0] = [0, 1, 2].map((index) => {
    const part = clean.slice(index * size, index * size + size);
    const value = Number.parseInt(part.length === 1 ? part + part : part, 16);
    return Number.isFinite(value) ? value : 0;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue < 128;
}

/// Put the Telegram colours on the root. Without Telegram colours the leather
/// theme that `applyTheme` set stays in force.
function applyTelegramPalette(): void {
  const rootEl = document.documentElement;
  if (!rootEl) {
    return;
  }
  const params = tg && typeof tg.themeParams === "object" && tg.themeParams ? tg.themeParams : {};
  for (const [key, cssVar] of PALETTE) {
    const colour = telegramColour(params[key]);
    if (colour) {
      rootEl.style.setProperty(cssVar, colour);
    } else {
      rootEl.style.removeProperty(cssVar);
    }
  }
  const styles = getComputedStyle(rootEl);
  const background = styles.getPropertyValue("--tg-bg").trim() || styles.getPropertyValue("--bg").trim();
  const header = styles.getPropertyValue("--tg-bar").trim() || background;
  if (tg) {
    try {
      if (background) {
        tg.setBackgroundColor?.(background);
      }
      if (header) {
        tg.setHeaderColor?.(header);
      }
    } catch {
      // An older client may refuse a header colour. The app keeps its own.
    }
  }
  const scheme =
    tg?.colorScheme === "light" || tg?.colorScheme === "dark"
      ? tg.colorScheme
      : telegramColour(background)
        ? isDark(background)
          ? "dark"
          : "light"
        : "dark";
  rootEl.style.colorScheme = scheme;
  rootEl.dataset.mode = scheme;
}

/// Fill the Telegram window with no page scroll: the viewport height and the
/// safe area come from the Telegram client when it gives them.
function applyViewport(): void {
  if (!tg) {
    return;
  }
  const rootEl = document.documentElement;
  if (!rootEl) {
    return;
  }
  const height =
    typeof tg.viewportStableHeight === "number" && tg.viewportStableHeight > 0
      ? tg.viewportStableHeight
      : tg.viewportHeight;
  if (typeof height === "number" && height > 0) {
    rootEl.style.setProperty("--tg-viewport", `${String(Math.round(height))}px`);
  }
  const safeTop = (tg.safeAreaInset?.top ?? 0) + (tg.contentSafeAreaInset?.top ?? 0);
  const safeBottom = (tg.safeAreaInset?.bottom ?? 0) + (tg.contentSafeAreaInset?.bottom ?? 0);
  rootEl.style.setProperty("--tg-safe-top", `${String(Math.max(0, safeTop))}px`);
  rootEl.style.setProperty("--tg-safe-bottom", `${String(Math.max(0, safeBottom))}px`);
}

// ---------- the app shell ----------

interface BarOptions {
  /// The themed back control of a secondary screen.
  back?: () => void;
  /// A quiet control at the end of the bar, such as Account.
  trailing?: HTMLElement;
}

/// Give the Telegram back arrow the same job as the in-page back control.
function bindTelegramBack(handler: (() => void) | null): void {
  const button = tg?.BackButton;
  try {
    if (tgBackHandler && typeof button?.offClick === "function") {
      button.offClick(tgBackHandler);
    }
    tgBackHandler = null;
    if (handler && typeof button?.onClick === "function") {
      tgBackHandler = handler;
      button.onClick(handler);
      button.show?.();
    } else {
      button?.hide?.();
    }
  } catch {
    // The in-page back control still works.
  }
}

/// One compact app bar and one scroll area. Nothing of the website sits here.
function mountApp(screenName: string, options: BarOptions = {}): HTMLElement {
  const app = el("div", "tg-app");
  app.dataset.screen = screenName;

  const bar = el("header", "tg-bar");
  if (options.back) {
    const back = el("button", "tg-back");
    back.type = "button";
    back.setAttribute("aria-label", "Back");
    back.append(tgIcon("back"), el("span", "", "Back"));
    back.addEventListener("click", () => {
      haptic();
      options.back?.();
    });
    bar.append(back);
  }
  const brand = el("div", "tg-brand");
  brand.append(brandMark(), el("span", "tg-brand-name", "Lumcroft"));
  bar.append(brand);
  if (options.trailing) {
    const end = el("div", "tg-bar-end");
    end.append(options.trailing);
    bar.append(end);
  }

  const body = el("main", "tg-body");
  body.id = "tg-body";
  app.append(bar, body);
  root()?.replaceChildren(app);
  bindTelegramBack(options.back ?? null);
  return body;
}

/// The content column inside the scroll area.
function column(body: HTMLElement, className: string): HTMLElement {
  const node = el("div", `tg-screen ${className}`);
  body.append(node);
  return node;
}

function heading(kicker: string, title: string, sub?: string): HTMLElement {
  const head = el("div", "tg-head");
  head.append(el("p", "tg-kicker", kicker), el("h1", "tg-title", title));
  if (sub !== undefined) {
    head.append(el("p", "tg-sub", sub));
  }
  return head;
}

// ---------- the network ----------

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

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the older copy step.
  }
  try {
    const helper = document.createElement("textarea");
    helper.value = text;
    helper.setAttribute("readonly", "");
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.append(helper);
    helper.select();
    const done = document.execCommand("copy");
    helper.remove();
    return done;
  } catch {
    return false;
  }
}

// ---------- the screens ----------

/// Loading: a calm skeleton in the shape of the shelf.
function drawLoading(text: string): void {
  const body = mountApp("loading");
  const page = column(body, "tg-loading");
  page.setAttribute("aria-busy", "true");
  page.append(el("p", "tg-kicker", "Lumcroft for Telegram"), el("h1", "tg-title", "Your shelf"));
  const line = el("p", "tg-sub", text);
  line.setAttribute("role", "status");
  page.append(line);
  const list = el("div", "tg-skeleton");
  list.setAttribute("aria-hidden", "true");
  for (let index = 0; index < 4; index += 1) {
    const row = el("div", "tg-skel-card");
    const words = el("span", "tg-skel-words");
    words.append(el("span", "tg-skel tg-skel-title"), el("span", "tg-skel tg-skel-line"));
    row.append(el("span", "tg-skel tg-skel-cover"), words);
    list.append(row);
  }
  page.append(list);
  revealPage();
}

function drawError(text: string, retry: () => void): void {
  const body = mountApp("error");
  const page = column(body, "tg-state");
  const card = el("section", "tg-panel");
  card.setAttribute("role", "alert");
  card.append(
    el("p", "tg-kicker", "Lumcroft for Telegram"),
    el("h1", "tg-title", "Your shelf"),
    el("p", "tg-lead", text),
  );
  const again = el("button", "tg-button tg-primary", "Try again");
  again.type = "button";
  again.addEventListener("click", () => {
    haptic("medium");
    retry();
  });
  card.append(again);
  page.append(card);
  revealPage();
}

/// The page opened in a normal browser, not inside Telegram.
function drawOutside(): void {
  const body = mountApp("outside");
  const page = column(body, "tg-state");
  const card = el("section", "tg-panel");
  card.append(
    el("p", "tg-kicker", "Lumcroft for Telegram"),
    el("h1", "tg-title", "Read in Telegram"),
    el(
      "p",
      "tg-lead",
      "Open the Lumcroft bot in Telegram to see your shelf in the mini app and pick up a book.",
    ),
  );
  const actions = el("div", "tg-stack");
  actions.append(
    externalLink("tg-button tg-primary", "Open the Lumcroft bot", BOT_URL),
    externalLink("tg-button tg-quiet", "Open Lumcroft", "/"),
    externalLink("tg-button tg-quiet", "Settings and link code", SETTINGS_URL),
  );
  card.append(actions);
  page.append(card);
  revealPage();
}

/// The link screen: the Telegram account has no Lumcroft account yet.
function drawLink(options: { code?: string; notice?: string; failed?: boolean }): void {
  const body = mountApp("link");
  const page = column(body, "tg-link");
  page.append(heading("Lumcroft for Telegram", "Link your account"));
  if (options.notice) {
    const notice = el("p", `tg-notice${options.failed ? " is-failed" : ""}`, options.notice);
    notice.setAttribute("role", options.failed ? "alert" : "status");
    page.append(notice);
  }

  const card = el("section", "tg-panel");
  card.append(
    el(
      "p",
      "tg-lead",
      options.notice
        ? "Enter the link code from Settings on Lumcroft."
        : "This Telegram account is not linked to a Lumcroft account yet. On Lumcroft, open Settings and choose Get link code, then enter the code here.",
    ),
  );

  const form = el("form", "tg-link-form");
  form.noValidate = true;
  const field = el("div", "tg-code");
  const label = el("label", "tg-field-label", "Link code");
  label.htmlFor = "tg-code-input";
  const frame = el("div", "tg-code-frame");
  const input = el("input", "tg-code-input");
  input.id = "tg-code-input";
  // The code starts masked, like the code in Settings. Show reveals it.
  input.type = "password";
  input.name = "code";
  input.placeholder = "ABCD2345";
  input.autocomplete = "off";
  input.autocapitalize = "characters";
  input.spellcheck = false;
  input.maxLength = 16;
  input.inputMode = "text";
  input.value = normalizeCode(options.code ?? "");
  input.setAttribute("aria-label", "Link code from Lumcroft settings");
  input.setAttribute("aria-describedby", "tg-code-hint");

  const tools = el("div", "tg-code-tools");
  const show = el("button", "tg-code-tool tg-code-show", "Show");
  show.type = "button";
  show.setAttribute("aria-pressed", "false");
  show.addEventListener("click", () => {
    const hidden = input.type === "password";
    input.type = hidden ? "text" : "password";
    show.textContent = hidden ? "Hide" : "Show";
    show.setAttribute("aria-pressed", String(hidden));
    haptic("select");
    input.focus();
  });

  const copy = el("button", "tg-code-tool tg-code-copy");
  copy.type = "button";
  let copyTimer = 0;
  const setCopyState = (copied: boolean): void => {
    copy.replaceChildren(tgIcon(copied ? "check" : "copy"), el("span", "", copied ? "Copied" : "Copy"));
    copy.classList.toggle("is-done", copied);
    copy.setAttribute("aria-label", copied ? "Code copied" : "Copy code");
  };
  setCopyState(false);
  copy.disabled = input.value.length === 0;
  input.addEventListener("input", () => {
    copy.disabled = normalizeCode(input.value).length === 0;
    if (copyTimer) {
      window.clearTimeout(copyTimer);
      copyTimer = 0;
      setCopyState(false);
    }
  });
  copy.addEventListener("click", () => {
    const code = normalizeCode(input.value);
    if (!code) {
      return;
    }
    haptic();
    void copyText(code).then((done) => {
      if (!done) {
        return;
      }
      setCopyState(true);
      if (copyTimer) {
        window.clearTimeout(copyTimer);
      }
      copyTimer = window.setTimeout(() => {
        copyTimer = 0;
        setCopyState(false);
      }, 1600);
    });
  });
  tools.append(show, copy);
  frame.append(input, tools);
  const hint = el("p", "tg-hint", "One-time code that lasts 10 minutes.");
  hint.id = "tg-code-hint";
  field.append(label, frame, hint);

  const failure = el("p", "tg-notice is-failed");
  failure.setAttribute("role", "alert");
  failure.hidden = true;

  const submit = el("button", "tg-button tg-primary", "Link and open my shelf");
  submit.type = "submit";

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const code = normalizeCode(input.value);
    failure.hidden = true;
    if (!CODE_PATTERN.test(code)) {
      failure.textContent =
        "A link code has eight letters and digits. Check the code on Lumcroft settings.";
      failure.hidden = false;
      haptic("medium");
      input.focus();
      return;
    }
    haptic("medium");
    submit.disabled = true;
    show.disabled = true;
    copy.disabled = true;
    submit.textContent = "Linking…";
    void linkWithCode(code).finally(() => {
      submit.disabled = false;
      show.disabled = false;
      copy.disabled = normalizeCode(input.value).length === 0;
      submit.textContent = "Link and open my shelf";
    });
  });
  form.append(field, failure, submit);

  card.append(form, externalLink("tg-button tg-quiet", "Open Lumcroft settings", SETTINGS_URL));
  page.append(card);
  revealPage();
  if (!options.code) {
    window.setTimeout(() => input.focus(), 60);
  }
}

function initialsFor(title: string): string {
  const words = title.trim().split(/\s+/).filter((word) => word.length > 0);
  const letters = words
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");
  return letters || "L";
}

function countLine(count: number): string {
  return count === 1 ? "1 book in your account." : `${String(count)} books in your account.`;
}

function accountChip(): HTMLButtonElement {
  const button = el("button", "tg-account");
  button.type = "button";
  button.setAttribute("aria-label", "Account and unlink");
  button.append(tgIcon("person"), el("span", "", "Account"));
  button.addEventListener("click", () => {
    haptic();
    drawAccount();
  });
  return button;
}

/// The shelf: the books of the signed-in account, each one a tidy card.
function drawShelf(books: ShelfBook[]): void {
  lastBooks = books;
  const body = mountApp("shelf", { trailing: accountChip() });
  const page = column(body, "tg-shelf");
  page.append(heading("Lumcroft for Telegram", "Your shelf", countLine(books.length)));

  if (books.length === 0) {
    const empty = el("section", "tg-panel tg-empty");
    const mark = el("span", "tg-empty-mark");
    mark.setAttribute("aria-hidden", "true");
    mark.append(tgIcon("read"));
    empty.append(
      mark,
      el("h2", "tg-empty-title", "Your shelf is empty"),
      el(
        "p",
        "tg-lead",
        "Open Lumcroft to add a book or pick one from the store, then come back here.",
      ),
    );
    const actions = el("div", "tg-stack");
    actions.append(
      externalLink("tg-button tg-primary", "Open Lumcroft", "/?page=library"),
      externalLink("tg-button tg-quiet", "Browse the store", "/#store"),
    );
    empty.append(actions);
    page.append(empty);
    revealPage();
    return;
  }

  const list = el("ul", "tg-books");
  for (const book of books) {
    const item = el("li", "tg-book-item");
    const link = el("a", "tg-book");
    // The reader is the same site and the same session cookie, so a paid
    // book keeps the same lock here as on the website.
    link.href = `${READER_PATH}${encodeURIComponent(book.id)}`;
    link.setAttribute("aria-label", `Open ${book.title} in the reader`);
    link.addEventListener("click", () => haptic());

    const cover = el("span", "tg-cover");
    cover.setAttribute("aria-hidden", "true");
    cover.append(el("span", "tg-cover-letters", initialsFor(book.title)));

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
      meta.append(el("span", "tg-book-byline", parts.join(" · ")));
    }
    if (book.from_store) {
      meta.append(el("span", "tg-tag", "Store"));
    } else if (book.source === "saved_page") {
      meta.append(el("span", "tg-tag", "Saved page"));
    }
    if (meta.childNodes.length > 0) {
      words.append(meta);
    }

    const go = el("span", "tg-book-go");
    go.setAttribute("aria-hidden", "true");
    go.append(tgIcon("forward"));
    link.append(cover, words, go);
    item.append(link);
    list.append(item);
  }
  page.append(list);
  revealPage();
}

/// The account screen, opened from the app bar: a status row, the way back to
/// the website, and the unlink action. Its back control returns to the shelf.
function drawAccount(): void {
  const back = (): void => {
    if (lastBooks) {
      drawShelf(lastBooks);
    } else {
      void showShelf(undefined);
    }
  };
  const body = mountApp("account", { back });
  const page = column(body, "tg-account-screen");
  page.append(heading("Lumcroft for Telegram", "Account"));

  const status = el("section", "tg-status");
  status.dataset.state = "linked";
  const dot = el("span", "tg-status-dot");
  dot.setAttribute("aria-hidden", "true");
  const words = el("div", "tg-status-words");
  words.append(
    el("p", "tg-status-line", "Linked to Telegram"),
    el("p", "tg-status-email", accountEmail || "Lumcroft account"),
  );
  status.append(dot, words);

  const actions = el("div", "tg-stack");
  actions.append(externalLink("tg-button tg-line", "Open Lumcroft", "/"));
  const unlink = el("button", "tg-button tg-danger", "Unlink Telegram");
  unlink.type = "button";
  unlink.addEventListener("click", () => {
    haptic("medium");
    openUnlinkDialog(unlink);
  });
  actions.append(unlink);
  page.append(status, actions);
  revealPage();
}

/// A themed sheet over the shelf. Unlinking signs the mini app out at once
/// and clears the session cookie, so the reader cannot open from it.
function openUnlinkDialog(opener: HTMLElement | null): void {
  if (document.querySelector(".tg-sheet-backdrop")) {
    return;
  }
  const backdrop = el("div", "tg-sheet-backdrop");
  const sheet = el("div", "tg-sheet");
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-labelledby", "tg-sheet-title");
  const title = el("h2", "tg-sheet-title", "Unlink Telegram?");
  title.id = "tg-sheet-title";
  const status = el("p", "tg-notice is-failed");
  status.setAttribute("role", "alert");
  status.hidden = true;
  const actions = el("div", "tg-sheet-actions");
  const keep = el("button", "tg-button tg-line", "Back");
  keep.type = "button";
  const remove = el("button", "tg-button tg-danger", "Unlink");
  remove.type = "button";

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      close();
    }
  };
  const close = (): void => {
    backdrop.remove();
    document.removeEventListener("keydown", onKey);
    opener?.focus?.();
  };
  keep.addEventListener("click", () => {
    haptic();
    close();
  });
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) {
      close();
    }
  });
  remove.addEventListener("click", () => {
    haptic("medium");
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
      lastBooks = null;
      drawLink({ notice: "Telegram is unlinked from Lumcroft." });
    })();
  });

  sheet.append(
    title,
    el(
      "p",
      "tg-lead",
      "The mini app signs out and this Telegram account can no longer open your Lumcroft shelf. You can link again from Lumcroft settings at any time.",
    ),
    status,
  );
  actions.append(keep, remove);
  sheet.append(actions);
  backdrop.append(sheet);
  document.body.append(backdrop);
  document.addEventListener("keydown", onKey);
  window.setTimeout(() => keep.focus(), 30);
}

// ---------- the flow ----------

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
  if (typeof user?.email === "string") {
    accountEmail = user.email;
  }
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
  document.body.classList.add("tg-open");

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
    } catch {
      // The page still works when a Telegram method is missing.
    }
    applyTelegramPalette();
    applyViewport();
    try {
      tg.onEvent?.("themeChanged", () => applyTelegramPalette());
      tg.onEvent?.("viewportChanged", () => applyViewport());
      tg.onEvent?.("safeAreaChanged", () => applyViewport());
      tg.onEvent?.("contentSafeAreaChanged", () => applyViewport());
    } catch {
      // An older client has no events. The first values stay in force.
    }
  }

  void begin(startCode);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", setup, { once: true });
} else {
  setup();
}
