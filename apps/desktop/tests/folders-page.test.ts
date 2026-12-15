// The Folder books screen on the web: one plain line, no error, no folder
// controls. A tiny stand-in DOM keeps the page testable without a window.

import assert from "node:assert/strict";
import test from "node:test";

import { FOLDER_UNSUPPORTED_MESSAGE } from "../src/folder-watch.ts";
import { foldersPage } from "../src/pages/folders.ts";
import type { PageHandlers, PageState } from "../src/pages/mod.ts";

class FakeElement {
  tagName: string;
  className = "";
  children: (FakeElement | string)[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, ((event: unknown) => void)[]>();
  dataset: Record<string, string> = {};
  hidden = false;
  disabled = false;
  title = "";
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
      this.children.map((child) => (typeof child === "string" ? child : child.textContent)).join("")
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
    return this.children.filter((child): child is FakeElement => typeof child !== "string");
  }

  withClass(name: string): FakeElement[] {
    const out: FakeElement[] = [];
    if (this.classList.contains(name)) out.push(this);
    for (const child of this.all()) out.push(...child.withClass(name));
    return out;
  }
}

(globalThis as { document?: unknown }).document = {
  createElement: (tag: string) => new FakeElement(tag),
  createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
  createTextNode: (text: string) => text,
};

test("the Folder books screen on the web shows one plain line and nothing breaks", async () => {
  const state = {
    books: [],
    collections: [],
    settings: {},
    appearance: {},
    notice: null,
    folderOutcome: null,
  } as unknown as PageState;
  const handlers = new Proxy({} as PageHandlers, {
    get: () => () => undefined,
  });
  const page = foldersPage(state, handlers);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const body = page.withClass("folders-body")[0];
  assert.ok(body, "the screen has a body");
  assert.equal(body.textContent, FOLDER_UNSUPPORTED_MESSAGE);
  assert.ok(page.textContent.includes("Folder books"));
  assert.equal(page.withClass("folder-card").length, 0);
  assert.equal(page.withClass("folder-picker").length, 0);
  assert.equal(body.withClass("button").length, 0);
  const subtitle = page.withClass("subtle")[0];
  assert.equal(subtitle?.hidden, true);
});
