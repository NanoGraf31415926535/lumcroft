// Google Analytics 4 for the live site.
//
// The tag loads only on the production site and only after the visitor chooses
// "Allow analytics" in the cookie notice. Before that, no Google script runs
// and no analytics cookies are set. The choice lives in localStorage, so a
// visitor who already allowed analytics loads the tag at once on the next page.
//
// One delegated click and submit listener names the buttons people use. The
// event names are snake_case and carry no personal data: no email, no password,
// no book text and no message.

import "./cookie-notice.css";

export const GA_MEASUREMENT_ID = "G-TZNCH80HQ";
export const CONSENT_KEY = "lumcroft_analytics_consent";

export type ConsentChoice = "granted" | "denied";

type LocationLike = { protocol?: string; hostname?: string; host?: string };

type Gtag = (...args: unknown[]) => void;

interface AnalyticsWindow {
  location?: LocationLike;
  gtag?: Gtag;
  dataLayer?: unknown[];
}

function analyticsWindow(): AnalyticsWindow | null {
  if (typeof window === "undefined") {
    return null;
  }
  return window as unknown as AnalyticsWindow;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0"]);

/// True on the live site (lumcroft.pages.dev or a future custom domain), false
/// on localhost, file://, preview deploys and any other host.
export function isLiveSite(locationLike?: LocationLike): boolean {
  const location = locationLike ?? analyticsWindow()?.location;
  if (!location) {
    return false;
  }
  const protocol = (location.protocol ?? "").toLowerCase();
  if (protocol !== "https:" && protocol !== "http:") {
    return false;
  }
  const host = (location.hostname || location.host || "").toLowerCase().split(":")[0] ?? "";
  if (!host || LOCAL_HOSTS.has(host) || host.endsWith(".localhost") || host.endsWith(".local")) {
    return false;
  }
  // Preview deploys are served from <hash>.lumcroft.pages.dev. They are not the
  // live site, so only the project address and custom domains load analytics.
  if (host.endsWith(".pages.dev") && host !== "lumcroft.pages.dev") {
    return false;
  }
  if (host === "lumcroft.pages.dev") {
    return true;
  }
  return protocol === "https:";
}

export function consentChoice(): ConsentChoice | null {
  try {
    const value = globalThis.localStorage?.getItem(CONSENT_KEY) ?? null;
    return value === "granted" || value === "denied" ? value : null;
  } catch {
    return null;
  }
}

function storeConsent(choice: ConsentChoice): void {
  try {
    globalThis.localStorage?.setItem(CONSENT_KEY, choice);
  } catch {
    // A browser that refuses storage keeps the choice for this page only.
  }
}

export function clearConsent(): void {
  try {
    globalThis.localStorage?.removeItem(CONSENT_KEY);
  } catch {
    // Nothing to clear.
  }
}

function clearAnalyticsCookies(): void {
  if (typeof document === "undefined") {
    return;
  }
  const names = document.cookie
    .split(";")
    .map((part) => part.split("=")[0]?.trim() ?? "")
    .filter((name) => name === "_ga" || name.startsWith("_ga_"));
  const host = (analyticsWindow()?.location?.hostname ?? "").toLowerCase();
  const domains = ["", host ? `; domain=${host}` : "", host ? `; domain=.${host}` : ""];
  for (const name of names) {
    for (const domain of domains) {
      document.cookie = `${name}=; Max-Age=0; path=/${domain}`;
    }
  }
}

let loaded = false;

/// Add the async gtag script and set up the data layer. Does nothing unless
/// this is the live site and the visitor has allowed analytics.
export function loadAnalytics(): void {
  const view = analyticsWindow();
  if (!view || !isLiveSite() || consentChoice() !== "granted") {
    return;
  }
  if (loaded) {
    return;
  }
  loaded = true;
  view.dataLayer = view.dataLayer ?? [];
  const dataLayer = view.dataLayer;
  view.gtag = (...args: unknown[]) => {
    dataLayer.push(args);
  };
  view.gtag("js", new Date());
  view.gtag("config", GA_MEASUREMENT_ID, {
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });
  if (typeof document === "undefined") {
    return;
  }
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
  const host = document.head ?? document.documentElement;
  host?.append(script);
}

/// Send one event. Nothing is sent without consent, and the live site only.
export function trackEvent(name: string, params: Record<string, string | number | boolean> = {}): void {
  const view = analyticsWindow();
  if (!view || !isLiveSite() || consentChoice() !== "granted") {
    return;
  }
  if (typeof view.gtag !== "function") {
    return;
  }
  view.gtag("event", name, params);
}

function noticeElement(): HTMLElement | null {
  if (typeof document === "undefined") {
    return null;
  }
  return document.querySelector<HTMLElement>(".cookie-notice");
}

function hideConsentNotice(): void {
  noticeElement()?.remove();
}

/// Show the leather-style cookie notice. It is our own bar, not a browser
/// dialog and not a third-party widget.
export function showConsentNotice(): void {
  if (typeof document === "undefined" || !isLiveSite()) {
    return;
  }
  if (noticeElement()) {
    return;
  }
  const host = document.body ?? document.documentElement;
  if (!host) {
    return;
  }
  const notice = document.createElement("section");
  notice.className = "cookie-notice";
  notice.id = "cookie-notice";
  notice.setAttribute("role", "region");
  notice.setAttribute("aria-label", "Analytics cookies");

  const line = document.createElement("p");
  line.className = "cookie-notice-line";
  line.textContent =
    "Lumcroft uses Google Analytics cookies to count visits and see which buttons people click, only if you allow it.";

  const actions = document.createElement("div");
  actions.className = "cookie-notice-actions";

  const allow = document.createElement("button");
  allow.type = "button";
  allow.className = "cookie-notice-button cookie-notice-allow";
  allow.textContent = "Allow analytics";
  allow.addEventListener("click", () => {
    storeConsent("granted");
    hideConsentNotice();
    loadAnalytics();
  });

  const essential = document.createElement("button");
  essential.type = "button";
  essential.className = "cookie-notice-button cookie-notice-essential";
  essential.textContent = "Only essential";
  essential.addEventListener("click", () => {
    storeConsent("denied");
    clearAnalyticsCookies();
    hideConsentNotice();
  });

  actions.append(allow, essential);
  notice.append(line, actions);
  host.append(notice);
}

/// Start analytics for this page: load the tag for a visitor who already
/// allowed it, stay silent for one who declined, and ask the rest.
export function initAnalytics(): void {
  if (!isLiveSite()) {
    return;
  }
  const choice = consentChoice();
  if (choice === "granted") {
    loadAnalytics();
    return;
  }
  if (choice === "denied") {
    return;
  }
  showConsentNotice();
}

/// The control on the Privacy page that lets a visitor change the choice.
export function analyticsChoiceControl(): HTMLElement {
  const box = document.createElement("div");
  box.className = "cookie-choice";

  const status = document.createElement("p");
  status.className = "cookie-choice-status";

  const buttons = document.createElement("div");
  buttons.className = "cookie-choice-actions";

  const paint = () => {
    const choice = consentChoice();
    status.textContent =
      choice === "granted"
        ? "Analytics is on. Google Analytics loads on the live site."
        : choice === "denied"
          ? "Analytics is off. Google Analytics does not load."
          : "No choice yet. Google Analytics does not load until you allow it.";
  };

  const allow = document.createElement("button");
  allow.type = "button";
  allow.className = "cookie-notice-button cookie-notice-allow";
  allow.textContent = "Allow analytics";
  allow.addEventListener("click", () => {
    storeConsent("granted");
    hideConsentNotice();
    loadAnalytics();
    paint();
  });

  const essential = document.createElement("button");
  essential.type = "button";
  essential.className = "cookie-notice-button cookie-notice-essential";
  essential.textContent = "Only essential";
  essential.addEventListener("click", () => {
    storeConsent("denied");
    clearAnalyticsCookies();
    hideConsentNotice();
    paint();
  });

  buttons.append(allow, essential);
  box.append(status, buttons);
  paint();
  return box;
}

// ---------------------------------------------------------------------------
// Click and submit events, from one delegated listener
// ---------------------------------------------------------------------------

type AnalyticsEvent = { name: string; params: Record<string, string | number | boolean> };

type ElementLike = {
  closest?: (selector: string) => ElementLike | null;
  querySelector?: (selector: string) => ElementLike | null;
  textContent?: string | null;
  getAttribute?: (name: string) => string | null;
  classList?: { contains: (name: string) => boolean };
};

const OUTBOUND_HOSTS = ["github.com", "github.io", "reddit.com", "linkedin.com"];

function textOf(element: ElementLike): string {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim();
}

function bookTitleNear(element: ElementLike): string {
  const scope = element.closest?.(".details-page, .store-card, .page") ?? null;
  const titleElement = scope?.querySelector?.(".details-title, h3");
  const title = (titleElement?.getAttribute?.("aria-label") ?? titleElement?.textContent ?? "").trim();
  if (title) {
    return title;
  }
  return typeof document !== "undefined" ? document.title.replace(/\s+-\s+Lumcroft.*$/i, "").trim() : "";
}

function downloadPlatform(href: string): "windows" | "macos" | "linux" | "portable" | "cli" | null {
  const path = href.split("?")[0]?.toLowerCase() ?? "";
  if (/cli-/i.test(path)) return "cli";
  if (path.endsWith("-portable.zip")) return "portable";
  if (path.endsWith(".dmg")) return "macos";
  if (path.endsWith("setup.exe")) return "windows";
  if (path.endsWith(".appimage") || path.endsWith(".deb")) return "linux";
  return null;
}

/// The events one click sends, from the link or button the visitor hit.
export function clickEventsFor(target: ElementLike): AnalyticsEvent[] {
  if (!target || typeof target.closest !== "function") {
    return [];
  }

  const anchor = target.closest("a");
  if (anchor) {
    const raw = anchor.getAttribute?.("href") ?? "";
    const text = textOf(anchor);
    let url: URL | null = null;
    try {
      url = new URL(raw, "https://lumcroft.pages.dev");
    } catch {
      url = null;
    }
    if (anchor.classList?.contains("demo-start")) {
      return [{ name: "cta_start_reading_click", params: {} }];
    }
    if (anchor.classList?.contains("demo-source")) {
      return [{ name: "demo_sample_book_click", params: { link_url: raw } }];
    }
    const path = url?.pathname ?? "";
    if (path === "/signin.html" || path === "/signin") {
      if (url?.searchParams.has("create")) {
        if (/publisher/i.test(text)) {
          return [{ name: "publisher_signup_click", params: {} }];
        }
        return [{ name: "cta_create_account_click", params: {} }];
      }
      return [{ name: "cta_sign_in_click", params: {} }];
    }
    if (path === "/help.html" || path === "/help") {
      return [{ name: "help_link_click", params: {} }];
    }
    if (anchor.classList?.contains("download-link")) {
      const platform = downloadPlatform(raw);
      if (!platform) {
        return [];
      }
      const events: AnalyticsEvent[] = [{ name: "download_platform_click", params: { platform } }];
      if (platform === "cli") {
        events.push({ name: "download_cli_click", params: {} });
      }
      return events;
    }
    if (url && (url.protocol === "https:" || url.protocol === "http:")) {
      const host = url.hostname.toLowerCase();
      if (OUTBOUND_HOSTS.some((one) => host === one || host.endsWith(`.${one}`))) {
        return [{ name: "outbound_link_click", params: { link_url: raw } }];
      }
    }
    return [];
  }

  const button = target.closest("button");
  if (button) {
    const text = textOf(button);
    if (button.classList?.contains("store-book-read")) {
      return [{ name: "cta_read_free_click", params: { book_title: bookTitleNear(button) } }];
    }
    if (button.classList?.contains("store-book-buy")) {
      return [{ name: "cta_buy_book_click", params: { book_title: bookTitleNear(button) } }];
    }
    if (button.classList?.contains("store-add") && /view\s*&\s*buy/i.test(text)) {
      return [{ name: "cta_buy_book_click", params: { book_title: bookTitleNear(button) } }];
    }
    if (button.classList?.contains("account-link")) {
      if (/create an account/i.test(text)) {
        return [{ name: "cta_create_account_click", params: {} }];
      }
      if (/already have an account/i.test(text)) {
        return [{ name: "cta_sign_in_click", params: {} }];
      }
    }
  }
  return [];
}

/// The events one form submit sends, from the account sign in page.
export function submitEventsFor(target: ElementLike): AnalyticsEvent[] {
  if (!target || typeof target.closest !== "function") {
    return [];
  }
  const form = target.closest("form.account-form");
  if (!form) {
    return [];
  }
  const heading = form.closest?.(".account-card")?.querySelector?.(".account-title")?.textContent ?? "";
  if (/new password|enter your code/i.test(heading)) {
    return [];
  }
  if (/create/i.test(heading)) {
    return [{ name: "cta_create_account_click", params: {} }];
  }
  return [{ name: "cta_sign_in_click", params: {} }];
}

let booted = false;

/// Start analytics and install the delegated click and submit listener.
export function bootAnalytics(): void {
  if (!isLiveSite()) {
    return;
  }
  initAnalytics();
  if (booted || typeof document === "undefined") {
    return;
  }
  booted = true;
  document.addEventListener("click", (event) => {
    const target = (event as { target?: unknown } | null)?.target as ElementLike | undefined;
    for (const one of clickEventsFor(target ?? {})) {
      trackEvent(one.name, one.params);
    }
  });
  document.addEventListener("submit", (event) => {
    const target = (event as { target?: unknown } | null)?.target as ElementLike | undefined;
    for (const one of submitEventsFor(target ?? {})) {
      trackEvent(one.name, one.params);
    }
  });
}
