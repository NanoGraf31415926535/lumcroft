// The desktop window sign in, proven in a tiny stand-in DOM.
//
// The desktop path shows the same email and password card as the web, shows a
// waiting state while signing in, opens the shelf when the sign in returns an
// account, and shows the Worker's own sentence when it fails. No deep link, no
// outside browser and no Clerk reference may sit in the path.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

  emit(name: string): void {
    for (const handler of this.listeners.get(name) ?? []) {
      handler({ preventDefault: () => {} });
    }
  }

  click(): void {
    this.emit("click");
  }

  focus(): void {}
  scrollIntoView(): void {}
  animate(): { finished: Promise<void> } {
    return { finished: Promise.resolve() };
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

const fakeDocument = {
  body: new FakeElement("body"),
  documentElement: Object.assign(new FakeElement("html"), {
    style: { setProperty: () => {}, colorScheme: "" },
  }),
  createElement: (tag: string) => new FakeElement(tag),
  createTextNode: (text: string) => text,
  querySelector: () => null,
  querySelectorAll: () => [],
};

const fakeWindow = {
  localStorage: { getItem: () => null, setItem: () => {} },
  location: { reload: () => {}, assign: () => {}, replace: () => {} },
  setTimeout: () => 1,
  clearTimeout: () => {},
  setInterval: () => 1,
  clearInterval: () => {},
  matchMedia: () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }),
};

Object.assign(globalThis, { document: fakeDocument, window: fakeWindow });

const { enterAccount } = await import("../src/account/gate.ts");
type AccountView = import("../src/account/types.ts").AccountView;

const signedOut: AccountView = {
  signed_in: false,
  email: null,
  user_id: null,
  is_admin: false,
  storage: { mode: "none", place: "", reason: "No account is signed in." },
  sentence: "Sign in to use Lumcroft.",
  can_delete_user: null,
};

const signedIn: AccountView = {
  signed_in: true,
  email: "reader@example.com",
  user_id: "u_reader",
  is_admin: false,
  storage: { mode: "database", place: "Neon Postgres at db.example", reason: null },
  sentence: "Neon database, connected",
  can_delete_user: true,
};

function fillAndSubmit(root: FakeElement, email: string, password: string): void {
  const inputs = root.tags("INPUT");
  const emailInput = inputs.find((input) => input.type === "email");
  const passwordInput = inputs.find((input) => input.type === "password");
  const form = root.tags("FORM")[0];
  assert.ok(emailInput, "the sign in card has an email field");
  assert.ok(passwordInput, "the sign in card has a password field");
  assert.ok(form, "the sign in card has a form");
  emailInput.value = email;
  passwordInput.value = password;
  form.emit("submit");
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

test("desktop sign in shows a waiting state and returns an account that opens the shelf", async () => {
  const root = new FakeElement("div");
  let resolveSignIn: ((view: AccountView) => void) | null = null;
  const seen: { email: string; password: string }[] = [];
  const service = {
    account: async () => signedOut,
    accountSignIn: (email: string, password: string) => {
      seen.push({ email, password });
      return new Promise<AccountView>((resolve) => {
        resolveSignIn = resolve;
      });
    },
    accountRegister: async () => "If that email is new, the account is ready. Sign in with your password.",
  };

  const gate = enterAccount(root, { windowed: true, service });
  await tick();
  // The desktop card is the same email and password form, not a browser button.
  assert.ok(root.tags("FORM").length === 1);
  assert.equal(root.withClass("account-wait")[0]?.hidden, true);
  assert.equal(root.byText("Sign in in your browser"), null);

  fillAndSubmit(root, "reader@example.com", "correct horse battery");
  assert.deepEqual(seen, [{ email: "reader@example.com", password: "correct horse battery" }]);
  const button = root.tags("BUTTON").find((node) => node.textContent.includes("Signing in"));
  assert.ok(button, "the button shows the signing in line");
  assert.equal(button.getAttribute("aria-busy"), "true");
  const waiting = root.withClass("account-wait")[0];
  assert.ok(waiting, "there is a designed waiting line");
  assert.equal(waiting.hidden, false);
  assert.match(waiting.textContent, /Signing you in/);
  assert.equal(root.tags("FORM").length, 1, "the card stays on screen while signing in");

  assert.ok(resolveSignIn, "the desktop command was called");
  resolveSignIn(signedIn);
  const account = await gate;
  assert.equal(account?.signed_in, true);
  assert.equal(account?.email, "reader@example.com");
});

test("desktop sign in shows the exact wrong password and too many tries sentences", async () => {
  const root = new FakeElement("div");
  let answer: () => Promise<AccountView> = () =>
    Promise.reject("That email and password do not match. Try again.");
  const service = {
    account: async () => signedOut,
    accountSignIn: () => answer(),
    accountRegister: async () => "ok",
  };
  void enterAccount(root, { windowed: true, service });
  await tick();

  fillAndSubmit(root, "reader@example.com", "wrong password");
  await tick();
  assert.match(root.textContent, /That email and password do not match\. Try again\./);
  assert.equal(root.tags("FORM").length, 1, "a failed sign in keeps the card on screen");

  answer = () => Promise.reject("Too many tries. Wait a few minutes and try again.");
  fillAndSubmit(root, "reader@example.com", "wrong password");
  await tick();
  assert.match(root.textContent, /Too many tries\. Wait a few minutes and try again\./);
});

test("a signed in desktop start opens the shelf, and the next start after sign out is the card", async () => {
  let current: AccountView = signedIn;
  const service = {
    account: async () => current,
    accountSignIn: async () => {
      current = signedIn;
      return current;
    },
    accountRegister: async () => "ok",
  };
  const opened = await enterAccount(new FakeElement("div"), { windowed: true, service });
  assert.equal(opened?.signed_in, true);
  assert.equal(opened?.user_id, "u_reader");

  // Sign out ends the session and forgets it locally; the next start asks for sign in.
  current = signedOut;
  const root = new FakeElement("div");
  void enterAccount(root, { windowed: true, service });
  await tick();
  assert.equal(root.tags("FORM").length, 1);
  assert.ok(root.tags("BUTTON").some((node) => node.textContent.includes("Sign in")));
});

test("the desktop sign in path has no deep link, outside browser, login token or Clerk reference", () => {
  const files = [
    "src/account/gate.ts",
    "src/account/screen.ts",
    "src/desktop-api.ts",
    "src/platform/web-api.ts",
    "src-tauri/src/account.rs",
    "src-tauri/src/lib.rs",
    "src-tauri/tauri.conf.json",
    "src-tauri/Cargo.toml",
    "src-tauri/Info.ios.plist",
    "../../crates/lumcroft-account/src/lib.rs",
    "../worker/src/auth.ts",
    "../../docs/accounts.md",
  ];
  for (const path of files) {
    const text = readFileSync(path, "utf8");
    assert.doesNotMatch(text, /clerk/i, `${path} must not mention Clerk`);
    assert.doesNotMatch(text, /pagefold:\/\//i, `${path} must not use the old address scheme`);
    assert.doesNotMatch(text, /deep[-_ ]?link/i, `${path} must not use a deep link`);
  }
  const account = readFileSync("src-tauri/src/account.rs", "utf8");
  assert.doesNotMatch(account, /open_url|\.opener\(|OpenerExt|desktop\/token/);
  const screen = readFileSync("src/account/screen.ts", "utf8");
  assert.doesNotMatch(screen, /Sign in in your browser|system browser|onDesktopSignIn/);
  for (const migration of [
    "../../db/migrations/0001_schema.sql",
    "../../db/migrations/0002_rls.sql",
    "../../db/migrations/0003_shelf.sql",
    "../../db/migrations/0006_highlight_ranges.sql",
    "../../db/migrations/0007_reading_stats.sql",
    "../../db/migrations/0008_admin.sql",
  ]) {
    assert.doesNotMatch(readFileSync(migration, "utf8"), /clerk/i, migration);
  }
});
