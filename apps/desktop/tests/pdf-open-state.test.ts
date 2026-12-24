// The designed loading and failed screens for opening a PDF in the shell.

import assert from "node:assert/strict";
import test from "node:test";

class FakeElement {
  tagName: string;
  className = "";
  textContent = "";
  type = "";
  hidden = false;
  attributes = new Map<string, string>();
  children: (FakeElement | string)[] = [];
  listeners = new Map<string, (() => void)[]>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  append(...nodes: (FakeElement | string)[]): void {
    this.children.push(...nodes);
  }

  addEventListener(name: string, handler: () => void): void {
    const held = this.listeners.get(name) ?? [];
    held.push(handler);
    this.listeners.set(name, held);
  }

  click(): void {
    for (const handler of this.listeners.get("click") ?? []) handler();
  }

  allText(): string {
    return [this.textContent, ...this.children.map((child) => (typeof child === "string" ? child : child.allText()))].join(" ");
  }

  buttons(): FakeElement[] {
    const out: FakeElement[] = [];
    for (const child of this.children) {
      if (typeof child === "string") continue;
      if (child.tagName === "BUTTON") out.push(child);
      out.push(...child.buttons());
    }
    return out;
  }
}

const fakeDocument = {
  createElement: (tag: string) => new FakeElement(tag),
};
Object.assign(globalThis, { document: fakeDocument });

const { failedScreen, loadingScreen, plainOpenReason } = await import("../src/open-state.ts");

test("loading shows the file name and a line about the PDF while it parses", () => {
  const screen = loadingScreen("harbour.pdf", "Opening the PDF and setting the type.");
  assert.equal(screen.className, "loading");
  assert.equal(screen.attributes.get("role"), "status");
  assert.match(screen.allText(), /harbour\.pdf/);
  assert.match(screen.allText(), /Opening the PDF and setting the type/);
});

test("the failed state shows the real cover and title when the shelf has them", () => {
  const screen = failedScreen(
    "A Book From The Mac",
    "The file is on your Mac.",
    { back: () => undefined, another: () => undefined },
    { media_type: "image/png", data_base64: "iVBORw0KGgo=" },
  );
  const art = screen.children.find(
    (child): child is FakeElement => typeof child !== "string" && child.className.includes("open-failed-cover"),
  );
  const image = art?.children.find(
    (child): child is FakeElement => typeof child !== "string" && child.tagName === "IMG",
  );
  assert.equal(image?.attributes.get("src"), "data:image/png;base64,iVBORw0KGgo=");
  assert.ok(screen.allText().includes("A Book From The Mac"));
});

test("a broken PDF gives a designed failed state with a plain reason and its actions", () => {
  const reason = plainOpenReason(
    "cannot parse PDF: This PDF is damaged or incomplete, so Lumcroft cannot open it.",
  );
  assert.equal(reason, "This PDF is damaged or incomplete, so Lumcroft cannot open it.");
  assert.doesNotMatch(reason, /cannot parse PDF/);

  let back = 0;
  let another = 0;
  const screen = failedScreen("broken.pdf", reason, {
    back: () => {
      back += 1;
    },
    another: () => {
      another += 1;
    },
  });
  assert.equal(screen.className, "open-failed");
  assert.equal(screen.attributes.get("role"), "alert");
  assert.match(screen.allText(), /Cannot open this book/);
  assert.match(screen.allText(), /broken\.pdf/);
  assert.match(screen.allText(), /This PDF is damaged or incomplete/);
  const buttons = screen.buttons();
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0]?.textContent, "Back to the library");
  assert.equal(buttons[1]?.textContent, "Open another file");
  buttons[0]?.click();
  buttons[1]?.click();
  assert.equal(back, 1);
  assert.equal(another, 1);
});

test("an encrypted PDF reason stays plain", () => {
  const reason = plainOpenReason(
    "cannot parse PDF: This PDF is locked with a password or encryption, so Lumcroft cannot open it.",
  );
  assert.equal(
    reason,
    "This PDF is locked with a password or encryption, so Lumcroft cannot open it.",
  );
});
