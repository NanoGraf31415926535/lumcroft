// A small stand-in DOM for the behaviour tests that run without a window.
//
// It keeps the parts the pages and panels use: elements, classes, attributes,
// data, values, children, events, focus, a simple selector search, and a
// window with localStorage and matchMedia. It is not a browser.

export interface FakeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

class FakeStyle {
  private values = new Map<string, string>();
  [key: string]: unknown;

  setProperty(name: string, value: string): void {
    this.values.set(name, String(value));
    (this as Record<string, unknown>)[name] = String(value);
  }

  removeProperty(name: string): void {
    this.values.delete(name);
    delete (this as Record<string, unknown>)[name];
  }

  getPropertyValue(name: string): string {
    return this.values.get(name) ?? "";
  }
}

export class FakeElement {
  tagName: string;
  parent: FakeElement | null = null;
  children: (FakeElement | string)[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, ((event: unknown) => void)[]>();
  dataset: Record<string, string> = {};
  style = new FakeStyle() as FakeStyle & Record<string, unknown>;
  hidden = false;
  disabled = false;
  value = "";
  type = "";
  href = "";
  src = "";
  alt = "";
  title = "";
  placeholder = "";
  autocomplete = "";
  spellcheck = false;
  id = "";
  htmlFor = "";
  noValidate = false;
  required = false;
  maxLength = -1;
  rows = 0;
  inputMode = "";
  tabIndex = -1;
  scrollLeft = 0;
  scrollTop = 0;
  offsetWidth = 120;
  offsetHeight = 40;
  clientWidth = 900;
  clientHeight = 700;
  private words = "";
  private rect: FakeRect = {
    left: 100,
    top: 160,
    right: 260,
    bottom: 200,
    width: 160,
    height: 40,
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    if (["INPUT", "BUTTON", "TEXTAREA", "SELECT", "A"].includes(this.tagName)) {
      this.tabIndex = 0;
    }
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(value: string) {
    this.attributes.set("class", value);
  }

  get classList() {
    const owner = this;
    const names = () => owner.className.split(/\s+/).filter(Boolean);
    return {
      add(...more: string[]) {
        const set = new Set(names());
        for (const name of more) set.add(name);
        owner.className = [...set].join(" ");
      },
      remove(...more: string[]) {
        const set = new Set(names());
        for (const name of more) set.delete(name);
        owner.className = [...set].join(" ");
      },
      toggle(name: string, force?: boolean) {
        const set = new Set(names());
        const on = force === undefined ? !set.has(name) : force;
        if (on) set.add(name);
        else set.delete(name);
        owner.className = [...set].join(" ");
        return on;
      },
      contains(name: string) {
        return names().includes(name);
      },
      get length() {
        return names().length;
      },
    };
  }

  get isConnected(): boolean {
    let node: FakeElement | null = this;
    while (node) {
      if (node.tagName === "BODY") return true;
      node = node.parent;
    }
    return false;
  }

  get textContent(): string {
    return (
      this.words +
      this.children.map((child) => (typeof child === "string" ? child : child.textContent)).join("")
    );
  }

  set textContent(value: string | null) {
    this.words = value === null ? "" : String(value);
    this.children = [];
  }

  get innerHTML(): string {
    return this.textContent;
  }

  set innerHTML(_value: string) {
    this.words = "";
    this.children = [];
  }

  append(...nodes: (FakeElement | string | null | undefined)[]): void {
    for (const node of nodes) {
      if (node === null || node === undefined) continue;
      if (typeof node === "string") {
        this.children.push(node);
      } else {
        node.parent = this;
        this.children.push(node);
      }
    }
  }

  prepend(...nodes: (FakeElement | string | null | undefined)[]): void {
    const add: (FakeElement | string)[] = [];
    for (const node of nodes) {
      if (node === null || node === undefined) continue;
      if (typeof node === "string") {
        add.push(node);
      } else {
        node.parent = this;
        add.push(node);
      }
    }
    this.children = [...add, ...this.children];
  }

  appendChild(node: FakeElement): FakeElement {
    this.append(node);
    return node;
  }

  insertBefore(node: FakeElement, before: FakeElement | null): FakeElement {
    node.parent = this;
    const at = before ? this.children.indexOf(before) : -1;
    if (at < 0) this.children.push(node);
    else this.children.splice(at, 0, node);
    return node;
  }

  removeChild(node: FakeElement): FakeElement {
    const at = this.children.indexOf(node);
    if (at >= 0) this.children.splice(at, 1);
    node.parent = null;
    return node;
  }

  replaceChildren(...nodes: (FakeElement | string | null | undefined)[]): void {
    for (const child of this.all()) {
      child.parent = null;
    }
    this.words = "";
    this.children = [];
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parent) return;
    const at = this.parent.children.indexOf(this);
    if (at >= 0) this.parent.children.splice(at, 1);
    this.parent = null;
  }

  replaceWith(node: FakeElement): void {
    const parent = this.parent;
    if (!parent) return;
    const at = parent.children.indexOf(this);
    if (at < 0) return;
    node.parent = parent;
    parent.children[at] = node;
    this.parent = null;
  }

  cloneNode(_deep = false): FakeElement {
    const copy = new FakeElement(this.tagName);
    copy.className = this.className;
    copy.textContent = this.textContent;
    return copy;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === "id") this.id = String(value);
    if (name === "type") this.type = String(value);
    if (name === "href") this.href = String(value);
    if (name === "src") this.src = String(value);
    if (name === "alt") this.alt = String(value);
    if (name === "title") this.title = String(value);
    if (name === "placeholder") this.placeholder = String(value);
    if (name === "for") this.htmlFor = String(value);
    if (name.startsWith("data-")) {
      const key = name
        .slice(5)
        .replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
      this.dataset[key] = String(value);
    }
  }

  getAttribute(name: string): string | null {
    if (name.startsWith("data-")) {
      const key = name
        .slice(5)
        .replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
      if (key in this.dataset) return this.dataset[key] ?? null;
    }
    if (!this.attributes.has(name)) {
      if (name === "href" && this.href) return this.href;
      if (name === "src" && this.src) return this.src;
      if (name === "title" && this.title) return this.title;
      if (name === "placeholder" && this.placeholder) return this.placeholder;
      if (name === "type" && this.type) return this.type;
    }
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name.startsWith("data-")) {
      const key = name
        .slice(5)
        .replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());
      delete this.dataset[key];
    }
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  addEventListener(
    name: string,
    handler: (event: unknown) => void,
    _options?: unknown,
  ): void {
    const held = this.listeners.get(name) ?? [];
    held.push(handler);
    this.listeners.set(name, held);
  }

  removeEventListener(name: string, handler: (event: unknown) => void): void {
    const held = this.listeners.get(name) ?? [];
    this.listeners.set(
      name,
      held.filter((one) => one !== handler),
    );
  }

  emit(name: string, event: Record<string, unknown> = {}): void {
    const base = {
      target: this,
      currentTarget: this,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
      ...event,
    };
    for (const handler of [...(this.listeners.get(name) ?? [])]) {
      handler(base);
    }
  }

  click(): void {
    this.emit("click");
  }

  focus(): void {
    const doc = (globalThis as { document?: FakeDocument }).document;
    if (doc) doc.activeElement = this;
  }

  blur(): void {
    const doc = (globalThis as { document?: FakeDocument }).document;
    if (doc && doc.activeElement === this) doc.activeElement = null;
  }

  scrollIntoView(): void {}
  setPointerCapture(): void {}
  releasePointerCapture(): void {}

  animate(): { finished: Promise<void> } {
    return { finished: Promise.resolve() };
  }

  getBoundingClientRect(): FakeRect {
    return this.rect;
  }

  setRect(rect: Partial<FakeRect>): void {
    this.rect = {
      left: rect.left ?? this.rect.left,
      top: rect.top ?? this.rect.top,
      width: rect.width ?? this.rect.width,
      height: rect.height ?? this.rect.height,
      get right() {
        return this.left + this.width;
      },
      get bottom() {
        return this.top + this.height;
      },
    } as FakeRect;
  }

  all(): FakeElement[] {
    return this.children.filter((child): child is FakeElement => typeof child !== "string");
  }

  descendants(): FakeElement[] {
    const out: FakeElement[] = [];
    for (const child of this.all()) {
      out.push(child, ...child.descendants());
    }
    return out;
  }

  tags(tag: string): FakeElement[] {
    return this.descendants().filter((node) => node.tagName === tag.toUpperCase());
  }

  withClass(name: string): FakeElement[] {
    return this.descendants().filter((node) => node.classList.contains(name));
  }

  byText(text: string): FakeElement | null {
    for (const node of this.descendants()) {
      if (
        ["BUTTON", "A", "P", "H1", "H2", "H3", "SPAN", "LABEL", "LI"].includes(node.tagName) &&
        node.textContent.includes(text)
      ) {
        return node;
      }
    }
    return null;
  }

  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this;
    while (node) {
      if (matchesSelector(node, selector)) return node;
      node = node.parent;
    }
    return null;
  }

  contains(node: FakeElement | null): boolean {
    if (!node) return false;
    if (node === this) return true;
    return this.descendants().includes(node);
  }

  matches(selector: string): boolean {
    return matchesSelector(this, selector);
  }

  querySelector<T = FakeElement>(selector: string): T | null {
    return (this.querySelectorAll(selector)[0] as T | undefined) ?? null;
  }

  querySelectorAll<T = FakeElement>(selector: string): T[] {
    return this.descendants().filter((node) => matchesSelector(node, selector)) as T[];
  }
}

function matchesSimple(node: FakeElement, selector: string): boolean {
  let rest = selector.trim();
  if (!rest || rest === "*") return true;
  const tagMatch = rest.match(/^([a-zA-Z][\w-]*)/);
  if (tagMatch) {
    if (node.tagName !== tagMatch[1]!.toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  for (const match of rest.matchAll(/#([\w-]+)/g)) {
    if (node.id !== match[1]) return false;
  }
  rest = rest.replace(/#[\w-]+/g, "");
  for (const match of rest.matchAll(/\.([\w-]+)/g)) {
    if (!node.classList.contains(match[1]!)) return false;
  }
  rest = rest.replace(/\.[\w-]+/g, "");
  for (const match of rest.matchAll(/\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g)) {
    const name = match[1]!;
    const wanted = match[2] ?? match[3] ?? match[4];
    const value = node.getAttribute(name);
    if (wanted === undefined) {
      if (value === null) return false;
    } else if (value !== wanted) {
      return false;
    }
  }
  return true;
}

function matchesSelector(node: FakeElement, selector: string): boolean {
  return selector.split(",").some((part) => {
    const steps = part.trim().split(/\s+/).filter(Boolean);
    if (steps.length === 0) return false;
    if (!matchesSimple(node, steps[steps.length - 1]!)) return false;
    let current = node.parent;
    for (let index = steps.length - 2; index >= 0; index -= 1) {
      while (current && !matchesSimple(current, steps[index]!)) {
        current = current.parent;
      }
      if (!current) return false;
      current = current.parent;
    }
    return true;
  });
}

export class FakeDocument {
  body = new FakeElement("body");
  documentElement = new FakeElement("html");
  activeElement: FakeElement | null = null;
  title = "";
  listeners = new Map<string, ((event: unknown) => void)[]>();

  constructor() {
    this.documentElement.append(this.body);
    this.body.parent = this.documentElement;
    this.documentElement.parent = {
      tagName: "DOCUMENT",
      parent: null,
    } as unknown as FakeElement;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }

  createElementNS(_namespace: string, tag: string): FakeElement {
    return new FakeElement(tag);
  }

  createTextNode(text: string): string {
    return text;
  }

  createDocumentFragment(): FakeElement {
    return new FakeElement("fragment");
  }

  querySelector<T = FakeElement>(selector: string): T | null {
    return (this.querySelectorAll(selector)[0] as T | undefined) ?? null;
  }

  querySelectorAll<T = FakeElement>(selector: string): T[] {
    return this.documentElement.querySelectorAll<T>(selector);
  }

  getElementById<T = FakeElement>(id: string): T | null {
    return this.querySelector<T>(`#${id}`);
  }

  addEventListener(name: string, handler: (event: unknown) => void): void {
    const held = this.listeners.get(name) ?? [];
    held.push(handler);
    this.listeners.set(name, held);
  }

  removeEventListener(name: string, handler: (event: unknown) => void): void {
    const held = this.listeners.get(name) ?? [];
    this.listeners.set(
      name,
      held.filter((one) => one !== handler),
    );
  }

  emit(name: string, event: Record<string, unknown> = {}): void {
    for (const handler of [...(this.listeners.get(name) ?? [])]) {
      handler({ preventDefault: () => undefined, stopPropagation: () => undefined, ...event });
    }
  }

  reset(): void {
    this.body.replaceChildren();
    this.body.className = "";
    this.body.listeners.clear();
    this.activeElement = null;
    this.listeners.clear();
  }
}

export class FakeStorage {
  private map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

export interface FakeWindow {
  localStorage: FakeStorage;
  location: {
    search: string;
    pathname: string;
    reload: () => void;
    assign: (url: string) => void;
    replace: (url: string) => void;
  };
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  reducedMotion: boolean;
  listeners: Map<string, ((event: unknown) => void)[]>;
  matchMedia: (query: string) => {
    matches: boolean;
    addEventListener: () => void;
    removeEventListener: () => void;
  };
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
  setInterval: typeof setInterval;
  clearInterval: typeof clearInterval;
  requestAnimationFrame: (callback: (time: number) => void) => number;
  cancelAnimationFrame: (id: number) => void;
  getComputedStyle: () => Record<string, unknown>;
  addEventListener: (name: string, handler: (event: unknown) => void) => void;
  removeEventListener: (name: string, handler: (event: unknown) => void) => void;
  open: () => void;
  navigator: { clipboard: { writeText: () => Promise<void>; readText: () => Promise<string> } };
  document: FakeDocument;
}

export function installFakeDom(options: { reducedMotion?: boolean } = {}): {
  document: FakeDocument;
  window: FakeWindow;
  storage: FakeStorage;
} {
  const document = new FakeDocument();
  const storage = new FakeStorage();
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  let frame = 0;
  const window: FakeWindow = {
    localStorage: storage,
    location: {
      search: "",
      pathname: "/",
      reload: () => undefined,
      assign: () => undefined,
      replace: () => undefined,
    },
    innerWidth: 1280,
    innerHeight: 900,
    devicePixelRatio: 1,
    reducedMotion: options.reducedMotion ?? false,
    listeners,
    matchMedia: (query: string) => ({
      matches:
        query.includes("prefers-reduced-motion") && window.reducedMotion === true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    requestAnimationFrame: (callback) => {
      frame += 1;
      callback(0);
      return frame;
    },
    cancelAnimationFrame: () => undefined,
    getComputedStyle: () =>
      new Proxy(
        {},
        {
          get(_target, property) {
            if (property === "getPropertyValue") return () => "";
            if (property === "paddingLeft" || property === "paddingRight" || property === "paddingTop" || property === "paddingBottom") {
              return "0px";
            }
            return "";
          },
        },
      ) as Record<string, unknown>,
    addEventListener: (name, handler) => {
      const held = listeners.get(name) ?? [];
      held.push(handler);
      listeners.set(name, held);
    },
    removeEventListener: (name, handler) => {
      const held = listeners.get(name) ?? [];
      listeners.set(
        name,
        held.filter((one) => one !== handler),
      );
    },
    open: () => undefined,
    navigator: {
      clipboard: {
        writeText: async () => undefined,
        readText: async () => "",
      },
    },
    document,
  };
  Object.assign(globalThis, {
    document,
    window,
    requestAnimationFrame: window.requestAnimationFrame,
    cancelAnimationFrame: window.cancelAnimationFrame,
  });
  for (const [name, value] of [
    ["localStorage", storage],
    ["navigator", window.navigator],
  ] as const) {
    try {
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    } catch {
      // A read-only global in a newer runtime is left alone.
    }
  }
  return { document, window, storage };
}
