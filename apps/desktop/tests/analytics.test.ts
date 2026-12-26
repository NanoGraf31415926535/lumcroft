// Google Analytics 4: the CSP allows it, the tag loads only on the live site,
// it waits for consent, and the tracked buttons send their events.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { installFakeDom } from "./fake-dom.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const { document, window, storage } = installFakeDom();

// Small polyfills for the parts of the browser the fake DOM does not model.
const doc = document as unknown as {
  head?: unknown;
  cookie: string;
};
if (!doc.head) {
  const head = document.createElement("head");
  document.documentElement.append(head);
  doc.head = head;
}
const cookieJar = new Map<string, string>();
Object.defineProperty(document, "cookie", {
  configurable: true,
  get: () => [...cookieJar.entries()].map(([name, value]) => `${name}=${value}`).join("; "),
  set: (value: string) => {
    const first = value.split(";")[0] ?? "";
    const equals = first.indexOf("=");
    if (equals < 0) return;
    const name = first.slice(0, equals).trim();
    const rest = value.slice(value.indexOf(";"));
    if (/max-age\s*=\s*0/i.test(rest)) cookieJar.delete(name);
    else cookieJar.set(name, first.slice(equals + 1).trim());
  },
});
(globalThis as unknown as { HTMLInputElement?: unknown }).HTMLInputElement ??= class {};

const analytics = await import("../src/analytics.ts");
const { CONSENT_KEY, GA_MEASUREMENT_ID } = analytics;
const pagesWorker = (await import("../public/_worker.js")).default;

type Entry = unknown[];
type FakeNode = {
  textContent: string;
  href?: string;
  className?: string;
  click(): void;
  emit(name: string, event?: Record<string, unknown>): void;
  append(...nodes: unknown[]): void;
  querySelector<T = FakeNode>(selector: string): T | null;
  querySelectorAll<T = FakeNode>(selector: string): T[];
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
};

function directiveSources(policy: string, name: string): string[] {
  const directive = policy
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.split(/\s+/)[0]?.toLowerCase() === name.toLowerCase());
  assert.ok(directive, `the policy has a ${name} directive`);
  return directive
    .split(/\s+/)
    .slice(1)
    .map((value) => value.toLowerCase());
}

const GA_SCRIPT = "https://www.googletagmanager.com";
const GA_COLLECT = "https://www.google-analytics.com";
const GA_REGION = "https://region1.google-analytics.com";

test("the headers file CSP allows the Google Analytics sources", () => {
  const headers = readFileSync(join(root, "public", "_headers"), "utf8");
  const policy = /^\s*Content-Security-Policy:\s*(.+)$/im.exec(headers)?.[1];
  assert.ok(policy, "the headers file has a Content-Security-Policy");
  assert.ok(directiveSources(policy, "script-src").includes(GA_SCRIPT));
  const image = directiveSources(policy, "img-src");
  assert.ok(image.includes(GA_COLLECT));
  assert.ok(image.includes(GA_SCRIPT));
  const connect = directiveSources(policy, "connect-src");
  for (const source of [GA_COLLECT, GA_REGION, GA_SCRIPT]) {
    assert.ok(connect.includes(source), `connect-src allows ${source}`);
  }
});

test("share pages built by the Pages worker carry the analytics CSP too", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        book: {
          id: "pb_1",
          title: "A Shared Book",
          author: "Ada Writer",
          description: "A description.",
          cover_url: null,
          share_code: "PF7K2M",
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )) as typeof fetch;
  try {
    const answer = await pagesWorker.fetch(
      new Request("https://lumcroft.pages.dev/b/PF7K2M"),
      {
        ASSETS: {
          async fetch() {
            return new Response(
              "<!doctype html><html><head><meta charset=\"utf-8\" /></head><body><div id=\"app\"></div></body></html>",
              { status: 200, headers: { "content-type": "text/html" } },
            );
          },
        },
      },
    );
    const policy = answer.headers.get("content-security-policy") ?? "";
    assert.ok(directiveSources(policy, "script-src").includes(GA_SCRIPT));
    const image = directiveSources(policy, "img-src");
    assert.ok(image.includes(GA_COLLECT));
    assert.ok(image.includes(GA_SCRIPT));
    const connect = directiveSources(policy, "connect-src");
    for (const source of [GA_COLLECT, GA_REGION, GA_SCRIPT]) {
      assert.ok(connect.includes(source), `share page connect-src allows ${source}`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the live host check allows the production site and custom domains only", () => {
  assert.equal(analytics.isLiveSite({ protocol: "https:", hostname: "lumcroft.pages.dev" }), true);
  assert.equal(analytics.isLiveSite({ protocol: "https:", hostname: "lumcroft.example" }), true);
  assert.equal(analytics.isLiveSite({ protocol: "http:", hostname: "localhost" }), false);
  assert.equal(analytics.isLiveSite({ protocol: "http:", hostname: "127.0.0.1" }), false);
  assert.equal(analytics.isLiveSite({ protocol: "file:", hostname: "" }), false);
  assert.equal(analytics.isLiveSite({ protocol: "https:", hostname: "abc123.lumcroft.pages.dev" }), false);
});

test("every web page loads the analytics boot module and the desktop window does not", () => {
  const pages = readdirSync(root).filter(
    (name) => name.endsWith(".html") && name !== "index.html",
  );
  assert.ok(pages.length >= 12, "the web pages were found");
  for (const page of pages) {
    const html = readFileSync(join(root, page), "utf8");
    assert.match(
      html,
      /<script type="module" src="\/src\/analytics-boot\.ts"><\/script>/,
      `${page} loads the analytics boot module`,
    );
  }
  const desktop = readFileSync(join(root, "index.html"), "utf8");
  assert.doesNotMatch(desktop, /analytics-boot/, "the desktop window loads no analytics");
});

const location = window.location as unknown as {
  protocol: string;
  hostname: string;
  href: string;
};

function liveAt(hostname = "lumcroft.pages.dev"): void {
  location.protocol = hostname === "localhost" ? "http:" : "https:";
  location.hostname = hostname;
  location.href = `${location.protocol}//${hostname}/`;
}

function scripts(): FakeNode[] {
  return document.querySelectorAll<FakeNode>('script[src*="googletagmanager"]');
}

function notice(): FakeNode | null {
  return document.querySelector<FakeNode>(".cookie-notice");
}

function events(): { name: string; params: Record<string, unknown> }[] {
  const view = window as unknown as { dataLayer?: Entry[] };
  const layer = view.dataLayer ?? [];
  return layer
    .filter((entry) => entry[0] === "event")
    .map((entry) => ({
      name: String(entry[1]),
      params: (entry[2] ?? {}) as Record<string, unknown>,
    }));
}

function clearEvents(): void {
  const view = window as unknown as { dataLayer?: Entry[] };
  if (view.dataLayer) {
    view.dataLayer.length = 0;
  }
}

function findByText(host: FakeNode, text: string): FakeNode {
  const found = host
    .querySelectorAll<FakeNode>("a, button")
    .find((node) => node.textContent.replace(/\s+/g, " ").trim() === text);
  assert.ok(found, `no button or link with the text "${text}"`);
  return found;
}

/// Click through the same delegated document listener the live pages use.
function tap(node: FakeNode): void {
  document.emit("click", { target: node });
}

function makeBook(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "b1",
    title: "Moby-Dick; or, The Whale",
    authors: ["Herman Melville"],
    source: "standard",
    source_url: "https://standardebooks.org/ebooks/herman-melville/moby-dick",
    download_url: "https://standardebooks.org/ebooks/herman-melville/moby-dick/downloads/moby-dick.epub",
    language: "en",
    subject: "Fiction",
    licence: "Public domain (CC0 1.0)",
    licence_url: "https://creativecommons.org/publicdomain/zero/1.0/",
    cover_url: "",
    copies: 1,
    languages: 1,
    rating_count: 0,
    average_rating: 0,
    ...extra,
  };
}

const noopHandlers = {
  openFile: () => undefined,
  openEntry: () => undefined,
  openDetails: () => undefined,
  openUrl: () => undefined,
  ratingChanged: () => undefined,
  removeBook: () => undefined,
  addToCollection: () => undefined,
  saveSettings: () => undefined,
  setTheme: () => undefined,
  setName: () => undefined,
  goStore: () => undefined,
  goLibrary: () => undefined,
  goFolders: () => undefined,
  foldersChanged: () => undefined,
  goPage: () => undefined,
  openReaderPanel: () => undefined,
  goHelp: () => undefined,
  replayGuide: () => undefined,
  storeAdded: () => undefined,
  openStoreBook: () => undefined,
};

const wait = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));

test("the tag does not load and no cookie is set before the visitor allows it", () => {
  document.body.replaceChildren();
  document.head?.replaceChildren?.();
  storage.clear();
  cookieJar.clear();
  liveAt();
  analytics.bootAnalytics();

  assert.equal(scripts().length, 0, "the Google tag loaded before consent");
  assert.deepEqual([...cookieJar.keys()], [], "no cookie is set before consent");
  const bar = notice();
  assert.ok(bar, "the cookie notice did not show");

  bar.querySelector<FakeNode>(".cookie-notice-essential")?.click();
  assert.equal(storage.getItem(CONSENT_KEY), "denied");
  assert.equal(notice(), null, "the notice closes after the choice");
  assert.equal(scripts().length, 0, "the Google tag loaded after decline");

  // A later page load with the same choice still loads nothing.
  analytics.bootAnalytics();
  assert.equal(scripts().length, 0);
  assert.equal(notice(), null, "a declined visitor is not asked again");
});

test("the tag does not load on localhost even when analytics was allowed", () => {
  document.body.replaceChildren();
  document.head?.replaceChildren?.();
  storage.setItem(CONSENT_KEY, "granted");
  liveAt("localhost");
  analytics.bootAnalytics();
  assert.equal(scripts().length, 0, "the Google tag loaded on localhost");
  assert.equal(notice(), null, "the cookie notice showed on localhost");
});

test("allowing analytics loads the async tag once and records the choice", () => {
  document.body.replaceChildren();
  document.head?.replaceChildren?.();
  storage.clear();
  liveAt();
  analytics.bootAnalytics();
  const bar = notice();
  assert.ok(bar);
  bar.querySelector<FakeNode>(".cookie-notice-allow")?.click();
  assert.equal(storage.getItem(CONSENT_KEY), "granted");
  assert.equal(notice(), null);
  const loaded = scripts();
  assert.equal(loaded.length, 1, "the Google tag did not load");
  assert.equal(
    loaded[0]?.getAttribute("src"),
    `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`,
  );
  assert.equal((loaded[0] as unknown as { async?: boolean }).async, true, "the tag is async");
  const layer = (window as unknown as { dataLayer?: Entry[] }).dataLayer ?? [];
  const config = layer.find((entry) => entry[0] === "config");
  assert.ok(config, "gtag config was not called");
  assert.equal(config[1], GA_MEASUREMENT_ID);
});

// The remaining tests click real page buttons with consent already granted.
function grantAndClear(): void {
  document.body.replaceChildren();
  storage.setItem(CONSENT_KEY, "granted");
  liveAt();
  clearEvents();
}

test("the landing page buttons fire their click events", async () => {
  grantAndClear();
  const { landingPage } = await import("../src/site/landing.ts");
  const page = landingPage() as unknown as FakeNode;

  tap(findByText(page, "Create a free account to read"));
  tap(findByText(page, "Sign in"));
  tap(findByText(page, "Start reading"));
  tap(findByText(page, "Project Gutenberg"));
  tap(findByText(page, "GitHub repository"));
  tap(findByText(page, "Read the Help page"));

  const names = events().map((event) => event.name);
  assert.ok(names.includes("cta_create_account_click"));
  assert.ok(names.includes("cta_sign_in_click"));
  assert.ok(names.includes("cta_start_reading_click"));
  assert.ok(names.includes("demo_sample_book_click"));
  assert.ok(names.includes("outbound_link_click"));
  assert.ok(names.includes("help_link_click"));
  const sample = events().find((event) => event.name === "demo_sample_book_click");
  assert.match(String(sample?.params.link_url), /gutenberg\.org/);
});

test("the site header and footer links fire sign in, create account, help and outbound", async () => {
  grantAndClear();
  const { siteHeader, siteFooter } = await import("../src/site/frame.ts");
  const header = siteHeader() as unknown as FakeNode;
  tap(findByText(header, "Sign in"));
  tap(findByText(header, "Create account"));
  tap(findByText(header, "Help"));

  const footer = siteFooter() as unknown as FakeNode;
  tap(findByText(footer, "GitHub repository"));
  tap(findByText(footer, "Help"));

  const names = events().map((event) => event.name);
  assert.ok(names.includes("cta_sign_in_click"));
  assert.ok(names.includes("cta_create_account_click"));
  assert.ok(names.includes("help_link_click"));
  const outbound = events().find((event) => event.name === "outbound_link_click");
  assert.equal(outbound?.params.link_url, "https://github.com/NanoGraf31415926535/lumcroft");
});

test("the developer page portfolio link fires outbound_link_click", async () => {
  grantAndClear();
  const { developerPage } = await import("../src/site/developer.ts");
  const page = developerPage() as unknown as FakeNode;
  tap(findByText(page, "Portfolio"));
  const outbound = events().find((event) => event.name === "outbound_link_click");
  assert.ok(outbound, "the portfolio link did not send outbound_link_click");
  assert.equal(
    outbound?.params.link_url,
    "https://nanograf31415926535.github.io/artem-sakhniuk.github.io/",
  );
});

test("the download page buttons fire platform and CLI events", async () => {
  grantAndClear();
  const { downloadPage } = await import("../src/site/download.ts");
  const page = downloadPage() as unknown as FakeNode;

  const cases: [string, string][] = [
    ["Download for Windows", "windows"],
    ["Download portable zip", "portable"],
    ["Download for macOS", "macos"],
    ["Download AppImage", "linux"],
    ["Download .deb", "linux"],
  ];
  for (const [label, platform] of cases) {
    clearEvents();
    tap(findByText(page, label));
    const event = events().find((one) => one.name === "download_platform_click");
    assert.ok(event, `${label} did not send download_platform_click`);
    assert.equal(event?.params.platform, platform, label);
  }

  clearEvents();
  tap(findByText(page, "Download the macOS CLI"));
  const cliEvents = events();
  assert.ok(cliEvents.some((one) => one.name === "download_platform_click" && one.params.platform === "cli"));
  assert.ok(cliEvents.some((one) => one.name === "download_cli_click"));

  clearEvents();
  tap(findByText(page, "Read the Help page"));
  assert.ok(events().some((one) => one.name === "help_link_click"));
});

test("the store book buttons fire read free and buy with the book title", async () => {
  grantAndClear();
  const { storeBookPage } = await import("../src/pages/store-book.ts");

  const free = storeBookPage(makeBook() as never, noopHandlers as never) as unknown as FakeNode;
  tap(findByText(free, "Read"));
  const read = events().find((one) => one.name === "cta_read_free_click");
  assert.ok(read, "the free Read button did not send cta_read_free_click");
  assert.equal(read?.params.book_title, "Moby-Dick; or, The Whale");

  clearEvents();
  const paidBook = makeBook({
    id: "pub_1",
    title: "A Priced Book",
    source: "publisher",
    publisher_book_id: "pub_1",
    publisher_name: "Ada Writer",
    format: "epub",
    is_free: false,
    price_pence: 499,
    description: "",
    word_count: 100,
    categories: [],
    tags: [],
  });
  const paid = storeBookPage(paidBook as never, noopHandlers as never) as unknown as FakeNode;
  const buy = paid.querySelector<FakeNode>(".store-book-buy");
  assert.ok(buy, "the publisher book has no Buy button");
  tap(buy);
  const bought = events().find((one) => one.name === "cta_buy_book_click");
  assert.ok(bought, "the Buy button did not send cta_buy_book_click");
  assert.equal(bought?.params.book_title, "A Priced Book");
});

test("the publisher page signup link fires publisher_signup_click", () => {
  grantAndClear();
  const link = document.createElement("a");
  link.setAttribute("href", "/signin.html?create=1");
  link.textContent = "Create a publisher account";
  tap(link as unknown as FakeNode);
  assert.ok(events().some((one) => one.name === "publisher_signup_click"));
});

test("the sign in and create account screen buttons fire their events", async () => {
  grantAndClear();
  const { signInScreen } = await import("../src/account/screen.ts");
  const signInHost = document.createElement("div");
  document.body.append(signInHost);
  signInScreen(signInHost as never, {
    onSignedIn: () => undefined,
    signIn: async () => undefined,
    register: async () => "",
  });

  tap(findByText(signInHost as unknown as FakeNode, "Create an account"));
  assert.ok(events().some((one) => one.name === "cta_create_account_click"));

  clearEvents();
  const form = signInHost.querySelector<FakeNode>("form");
  assert.ok(form);
  document.emit("submit", { target: form });
  assert.ok(events().some((one) => one.name === "cta_sign_in_click"));

  clearEvents();
  const createHost = document.createElement("div");
  document.body.append(createHost);
  signInScreen(createHost as never, {
    onSignedIn: () => undefined,
    signIn: async () => undefined,
    register: async () => "",
    create: true,
  });
  const createForm = createHost.querySelector<FakeNode>("form");
  assert.ok(createForm);
  document.emit("submit", { target: createForm });
  assert.ok(events().some((one) => one.name === "cta_create_account_click"));
});

test("the contact form sends contact_form_submit only on success and sends no message text", async () => {
  grantAndClear();
  const { contactPage } = await import("../src/site/contact.ts");
  const page = contactPage() as unknown as FakeNode;

  const originalFetch = globalThis.fetch;
  const originalFormData = globalThis.FormData;
  let failNext = false;
  let sentBody: Record<string, string> | null = null;
  const fields: Record<string, string> = { name: "Ada", email: "", message: "Private words" };
  class FakeFormData {
    entries(): IterableIterator<[string, string]> {
      return Object.entries(fields)[Symbol.iterator]();
    }
  }
  globalThis.FormData = FakeFormData as unknown as typeof FormData;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/health")) {
      return new Response(JSON.stringify({ telegram: "not-set" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (failNext) {
      return new Response(JSON.stringify({ errors: [{ message: "No." }] }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, string>;
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const form = page.querySelector<FakeNode>("form");
    assert.ok(form, "the contact page has no form");

    form.emit("submit");
    await wait(30);
    const done = events().find((one) => one.name === "contact_form_submit");
    assert.ok(done, "a successful send did not send contact_form_submit");
    assert.deepEqual(done?.params, {}, "contact_form_submit carries no message or email");
    assert.equal(sentBody?.message, "Private words");

    clearEvents();
    failNext = true;
    form.emit("submit");
    await wait(30);
    assert.equal(
      events().some((one) => one.name === "contact_form_submit"),
      false,
      "a failed send must not send contact_form_submit",
    );
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.FormData = originalFormData;
  }
});

test("the privacy page explains Google Analytics and lets the visitor change the choice", async () => {
  grantAndClear();
  const { privacyPage } = await import("../src/site/privacy.ts");
  const page = privacyPage() as unknown as FakeNode;
  const text = page.textContent.replace(/\s+/g, " ");
  assert.match(text, /Google Analytics 4/);
  assert.match(text, /until you choose Allow analytics/);
  const google = page
    .querySelectorAll<FakeNode>("a")
    .find((link) => link.getAttribute("href") === "https://policies.google.com/privacy");
  assert.ok(google, "the privacy page does not link Google's privacy policy");

  storage.removeItem(CONSENT_KEY);
  findByText(page, "Only essential").click();
  assert.equal(storage.getItem(CONSENT_KEY), "denied");
  findByText(page, "Allow analytics").click();
  assert.equal(storage.getItem(CONSENT_KEY), "granted");
});
