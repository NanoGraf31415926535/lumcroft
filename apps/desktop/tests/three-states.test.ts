// The sign in screen states, proven in a tiny stand-in DOM.
//
// E: the card shows a loading line (never a blank page), a failed line with a
// Try again button, and the sign in form itself.
// F: Forgot your password shows a plain notice that reset by email is not set
// up yet and points at the contact page. It sends no request and never asks
// the Worker whether an email has an account.

import assert from "node:assert/strict";
import test from "node:test";

class FakeElement {
  tagName: string;
  className = "";
  children: (FakeElement | string)[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, ((event: unknown) => void)[]>();
  dataset: Record<string, string> = {};
  hidden = false;
  disabled = false;
  value = "";
  type = "";
  href = "";
  src = "";
  alt = "";
  name = "";
  placeholder = "";
  autocomplete = "";
  inputMode = "";
  required = false;
  noValidate = false;
  offsetWidth = 0;
  private words = "";
  classList = {
    add: (name: string) => {
      if (!this.className.split(" ").includes(name)) {
        this.className = `${this.className} ${name}`.trim();
      }
    },
    remove: (name: string) => {
      this.className = this.className
        .split(" ")
        .filter((part) => part !== name)
        .join(" ");
    },
    contains: (name: string) => this.className.split(" ").includes(name),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get textContent(): string {
    return this.words + this.children.map((child) => (typeof child === "string" ? child : child.textContent)).join("");
  }

  set textContent(value: string) {
    this.words = value;
    this.children = [];
  }

  append(...nodes: (FakeElement | string)[]): void {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes: (FakeElement | string)[]): void {
    this.children = [...nodes];
    this.words = "";
  }

  insertBefore(node: FakeElement, before: FakeElement): FakeElement {
    const index = this.children.indexOf(before);
    if (index >= 0) {
      this.children.splice(index, 0, node);
    } else {
      this.children.push(node);
    }
    return node;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "href") this.href = value;
    if (name === "src") this.src = value;
    if (name === "id") this.dataset.id = String(value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(name: string, handler: (event: unknown) => void): void {
    const held = this.listeners.get(name) ?? [];
    held.push(handler);
    this.listeners.set(name, held);
  }

  click(): void {
    for (const handler of this.listeners.get("click") ?? []) {
      handler({ preventDefault: () => {} });
    }
  }

  focus(): void {}
  scrollIntoView(): void {}
  animate(): { finished: Promise<void> } {
    return { finished: Promise.resolve() };
  }

  all(): FakeElement[] {
    return this.children.filter((child): child is FakeElement => typeof child !== "string");
  }

  /// Every element under this one whose class list has the given class.
  withClass(name: string): FakeElement[] {
    const out: FakeElement[] = [];
    if (this.classList.contains(name)) out.push(this);
    for (const child of this.all()) out.push(...child.withClass(name));
    return out;
  }

  /// Every element under this one with the given tag.
  tags(tag: string): FakeElement[] {
    const out: FakeElement[] = [];
    if (this.tagName === tag.toUpperCase()) out.push(this);
    for (const child of this.all()) out.push(...child.tags(tag));
    return out;
  }

  byText(text: string): FakeElement | null {
    for (const child of this.all()) {
      if (child.tagName === "BUTTON" || child.tagName === "A" || child.tagName === "P") {
        if (child.textContent.includes(text)) return child;
      }
      const deeper = child.byText(text);
      if (deeper) return deeper;
    }
    return null;
  }
}

const realSetTimeout = globalThis.setTimeout;
let pageRoot: FakeElement | null = null;
const fakeDocument = {
  body: new FakeElement("body"),
  documentElement: Object.assign(new FakeElement("html"), {
    style: { setProperty: () => {}, colorScheme: "" },
  }),
  createElement: (tag: string) => new FakeElement(tag),
  createTextNode: (text: string) => text,
  querySelector: (selector: string) => (selector === "#app" ? pageRoot : null),
  querySelectorAll: () => [],
};

const pending: (() => void)[] = [];
const fakeWindow = {
  localStorage: { getItem: () => null, setItem: () => {} },
  location: { reload: () => {}, assign: () => {}, replace: () => {} },
  setTimeout: (fn: () => void) => {
    pending.push(fn);
    return 1;
  },
  setInterval: () => 1,
  clearInterval: () => {},
};

Object.assign(globalThis, { document: fakeDocument, window: fakeWindow });

const { signInScreen, signInStatus } = await import("../src/account/screen.ts");

test("E: the sign in page shows a loading line and skeleton rows, never a blank card", () => {
  const root = new FakeElement("div");
  signInStatus(root, { text: "Checking your sign in…" });
  assert.match(root.textContent, /Checking your sign in/);
  assert.equal(root.tags("HEADER").length, 1);
  assert.equal(root.tags("FOOTER").length, 1);
  assert.equal(root.withClass("shelf-skeleton").length, 1);
  assert.equal(root.byText("Try again"), null);
});

test("E: a failed check shows the sentence and a Try again that runs again", () => {
  const root = new FakeElement("div");
  let retried = 0;
  signInStatus(root, {
    text: "Pagefold cannot be reached. Check your connection and try again.",
    failed: true,
    onRetry: () => {
      retried += 1;
    },
  });
  assert.match(root.textContent, /Pagefold cannot be reached/);
  const button = root.byText("Try again");
  assert.ok(button, "the failed card has a Try again button");
  assert.equal(button.tagName, "BUTTON");
  button.click();
  assert.equal(retried, 1);
});

test("F: Forgot your password tells the truth and sends nothing", async () => {
  const calls: { url: string; method: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, method: init?.method ?? "GET" });
    if (url === "/api/health") {
      return new Response(JSON.stringify({ ok: true, mail: "off" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "unexpected call" }), { status: 500 });
  }) as typeof fetch;
  try {
    const root = new FakeElement("div");
    signInScreen(root, { onSignedIn: () => {} });
    // The sign in form is there with our own fields and buttons.
    assert.equal(root.tags("INPUT").length >= 2, true);
    assert.equal(root.withClass("spinner").length, 0);
    const forgot = root.byText("Forgot your password?");
    assert.ok(forgot, "there is a Forgot your password? link");
    forgot.click();
    assert.match(root.textContent, /Passwords cannot be reset by email yet/);
    assert.match(root.textContent, /Artem usually replies within one day/);
    assert.match(root.textContent, /contact page/);
    const contact = root.tags("A").find((node) => node.href === "/contact.html");
    assert.ok(contact, "the notice links to the contact page");
    const mail = root.tags("A").find((node) => node.href === "mailto:artemsakhnyuk33@gmail.com");
    assert.ok(mail, "the notice has a mail link to Artem");
    // No reset address was called at all: no POST left the page.
    assert.equal(
      calls.filter((call) => call.method === "POST").length,
      0,
      `no request may be sent, saw ${JSON.stringify(calls)}`,
    );
    assert.equal(
      calls.filter((call) => /password|reset|forgot|code/.test(call.url)).length,
      0,
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});


test("E: a shelf endpoint that answers 500 shows the failed sentence and a Try again that loads again", async () => {
  pageRoot = new FakeElement("div");
  pageRoot.setAttribute("id", "app");
  const realFetch = globalThis.fetch;
  let shelfCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "/api/v1/auth/me") {
      return new Response(
        JSON.stringify({ signed_in: true, user: { id: "u1", email: "reader@example.com" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url === "/api/v1/shelf") {
      shelfCalls += 1;
      return new Response(JSON.stringify({ error: "The shelf database answered with an error. Try again." }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 404 });
  }) as typeof fetch;
  try {
    await import("../src/shelf-main.ts");
    await new Promise((resolve) => realSetTimeout(resolve, 30));
    // Loading came first: the card held skeleton rows, not an empty page.
    assert.equal(pageRoot.tags("HEADER").length, 1);
    assert.equal(pageRoot.tags("FOOTER").length, 0);
    assert.match(pageRoot.textContent, /The shelf database answered with an error\. Try again\./);
    const openApp = pageRoot.tags("A").find((link) => link.textContent.trim() === "Open the app");
    assert.ok(openApp, "the failed shelf keeps a clear way into the app");
    assert.equal(openApp.href, "/?page=library");
    const retry = pageRoot.tags("BUTTON").find((button) => button.textContent.includes("Try again"));
    assert.ok(retry, "the failed shelf has a Try again button");
    assert.equal(shelfCalls, 1);
    retry.click();
    await new Promise((resolve) => realSetTimeout(resolve, 30));
    assert.equal(shelfCalls, 2, "Try again asks the shelf endpoint again");
    // The page still says the plain sentence, never a stack trace.
    assert.doesNotMatch(pageRoot.textContent, /TypeError|at |undefined/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
