// G15: the in-app failed state when the window loses its web view.
//
// The failed state uses the app's own frame and words, offers Try again and
// never opens a native dialog. Try again opens the app at its own address.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { isWebviewLost, showWebviewLost } from "../src/webview-lost.ts";

class FakeElement {
  tagName: string;
  className = "";
  children: (FakeElement | string)[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, ((event: unknown) => void)[]>();
  dataset: Record<string, string> = {};
  text = "";
  src = "";
  alt = "";
  width = 0;
  height = 0;
  href = "";
  type = "";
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
    return (
      this.words +
      this.children
        .map((child) => (typeof child === "string" ? child : child.textContent))
        .join("")
    );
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

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "href") this.href = value;
    if (name === "src") this.src = value;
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

  all(): FakeElement[] {
    return this.children.filter(
      (child): child is FakeElement => typeof child !== "string",
    );
  }

  withClass(name: string): FakeElement[] {
    const out: FakeElement[] = [];
    if (this.classList.contains(name)) out.push(this);
    for (const child of this.all()) out.push(...child.withClass(name));
    return out;
  }

  tags(tag: string): FakeElement[] {
    const out: FakeElement[] = [];
    if (this.tagName === tag.toUpperCase()) out.push(this);
    for (const child of this.all()) out.push(...child.tags(tag));
    return out;
  }
}

function withFakeWindow(
  location: { pathname: string; replace: (url: string) => void },
  run: (body: FakeElement, root: FakeElement, dialogs: string[]) => void,
): void {
  const body = new FakeElement("body");
  const root = new FakeElement("div");
  const dialogs: string[] = [];
  const fakeDocument = {
    body,
    createElement: (tag: string) => new FakeElement(tag),
    querySelector: () => root,
  };
  const fakeWindow = {
    location,
    alert: (text: string) => dialogs.push(`alert:${text}`),
    confirm: (text: string) => {
      dialogs.push(`confirm:${text}`);
      return true;
    },
    prompt: (text: string) => {
      dialogs.push(`prompt:${text}`);
      return "";
    },
  };
  const realDocument = globalThis.document;
  const realWindow = globalThis.window;
  (globalThis as unknown as { document: unknown }).document = fakeDocument;
  (globalThis as unknown as { window: unknown }).window = fakeWindow;
  try {
    run(body, root, dialogs);
  } finally {
    (globalThis as unknown as { document: unknown }).document = realDocument;
    (globalThis as unknown as { window: unknown }).window = realWindow;
  }
}

test("G15: the webview-lost mark is read from the page address", () => {
  assert.equal(isWebviewLost("?webview-lost=1"), true);
  assert.equal(isWebviewLost("?theme=dark&webview-lost=1"), true);
  assert.equal(isWebviewLost(""), false);
  assert.equal(isWebviewLost("?theme=dark"), false);
});

test("G15: the failed state is in the app's style, uses plain words and offers Try again", () => {
  const replaced: string[] = [];
  withFakeWindow(
    { pathname: "/", replace: (url) => replaced.push(url) },
    (body, root, dialogs) => {
      showWebviewLost(root);
      const gate = root.withClass("account-gate")[0];
      assert.ok(gate, "the failed state uses the app frame");
      assert.equal(root.tags("HEADER").length, 1);
      assert.equal(root.tags("FOOTER").length, 1);
      const card = root.withClass("account-card")[0];
      assert.ok(card, "the failed state has the app card");
      assert.equal(card.getAttribute("role"), "alert");
      assert.match(root.textContent, /Lumcroft lost the page/);
      assert.match(root.textContent, /Your books and shelf are safe/);
      assert.match(root.textContent, /Try again/);
      assert.doesNotMatch(root.textContent, /Error|stack|undefined|null|TypeError/);
      const button = root
        .tags("BUTTON")
        .find((node) => node.textContent === "Try again");
      assert.ok(button, "the failed state has a Try again button");
      assert.match(button.className, /ctl-button/);
      assert.match(button.className, /account-button/);
      assert.equal(button.dataset.tone, "primary");
      assert.ok(
        root.tags("IMG").some((image) => image.src === "/icons/icon-192.png"),
        "the app mark shows in the failed state",
      );
      assert.equal(body.classList.contains("account-open"), true);
      button.click();
      assert.deepEqual(replaced, ["/"]);
      assert.deepEqual(dialogs, [], "no native dialog is opened");
    },
  );
});

test("G15: Try again opens the app again at its own path", () => {
  const replaced: string[] = [];
  withFakeWindow(
    { pathname: "/read", replace: (url) => replaced.push(url) },
    (_body, root) => {
      showWebviewLost(root);
      const button = root
        .tags("BUTTON")
        .find((node) => node.textContent === "Try again");
      assert.ok(button);
      button.click();
      assert.deepEqual(replaced, ["/read"]);
    },
  );
});

test("G15: the Rust window takes over the macOS web-process hook and logs to the log folder", () => {
  const rust = readFileSync("src-tauri/src/lib.rs", "utf8");
  assert.match(
    rust,
    /\.on_web_content_process_terminate\(on_web_content_process_lost\)/,
    "the window registers its own web-process termination hook",
  );
  assert.match(rust, /fn on_web_content_process_lost/, "the hook exists");
  assert.match(rust, /app_log_dir\(\)/, "the reason goes to the platform log folder");
  assert.match(rust, /webview\.log/, "the log file is named webview.log");
  assert.match(rust, /webview\.navigate\(url\)/, "the failed state opens by navigation");
  assert.doesNotMatch(
    rust,
    /webview\.reload\(\)/,
    "the hook never reloads the hidden old page",
  );
  const main = readFileSync("src/main.ts", "utf8");
  assert.match(main, /isWebviewLost\(window\.location\.search\)/);
  assert.match(main, /showWebviewLost\(app\)/);
});
