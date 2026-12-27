// The in-app browser: start page, loading and failed states, reader mode and
// its plain fallback, Save to shelf, and reopening a saved real page offline.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  addressFor,
  BrowserView,
  formatPublished,
  saveDocument,
  saveNote,
  siteOf,
  type BrowserHandlers,
} from "../src/browser.ts";
import { searchBook } from "../src/book-search.ts";
import { fetchedPageOf } from "../src/fetch-service.ts";
import { blocksHaveContent, bookSections } from "../src/contents.ts";
import { resolveHighlight } from "../src/highlight-anchors.ts";
import {
  savePageToShelf,
  setPosition,
  shelfDocumentOf,
  shelfOfDocument,
} from "../src/platform/web-shelf.ts";
import { wordsInDocument } from "../src/reading.ts";
import type { Document, FetchedPage, Highlight, SavedWebPage } from "../src/types.ts";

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
  title = "";
  placeholder = "";
  autocomplete = "";
  spellcheck = false;
  private words = "";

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

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "src") this.src = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(name: string, handler: (event: unknown) => void): void {
    const held = this.listeners.get(name) ?? [];
    held.push(handler);
    this.listeners.set(name, held);
  }

  emit(name: string, event: Record<string, unknown> = {}): void {
    for (const handler of this.listeners.get(name) ?? []) {
      handler({ preventDefault: () => {}, stopPropagation: () => {}, ...event });
    }
  }

  click(): void {
    this.emit("click");
  }

  focus(): void {}

  all(): FakeElement[] {
    return this.children.filter((child): child is FakeElement => typeof child !== "string");
  }

  withClass(name: string): FakeElement[] {
    const out: FakeElement[] = [];
    if (this.className.split(/\s+/).includes(name)) out.push(this);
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
      if (["BUTTON", "A", "P", "H1", "H2", "H3"].includes(child.tagName) && child.textContent.includes(text)) {
        return child;
      }
      const deeper = child.byText(text);
      if (deeper) return deeper;
    }
    return null;
  }
}

const fakeDocument = {
  body: new FakeElement("body"),
  createElement: (tag: string) => new FakeElement(tag),
  createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
  createTextNode: (text: string) => text,
  createDocumentFragment: () => new FakeElement("fragment"),
};
(globalThis as unknown as { document: typeof fakeDocument }).document = fakeDocument;


const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/pages/jvns.json", import.meta.url), "utf8"),
) as ReturnType<typeof JSON.parse> & {
  schema_version: number;
  metadata: Document["metadata"];
  chapters: Document["chapters"];
  reader_found: boolean;
  plain: FetchedPage["plain"];
};

function jvnsPage(): FetchedPage {
  return {
    document: {
      schema_version: fixture.schema_version,
      metadata: fixture.metadata,
      chapters: fixture.chapters,
    },
    readerFound: fixture.reader_found,
    plain: fixture.plain,
  };
}

function noMainPage(): FetchedPage {
  return {
    document: {
      schema_version: 2,
      metadata: {
        title: "Sign in",
        author: "Example",
        language: "en",
        source: { kind: "url", url: "https://example.com/sign-in" },
        cover: null,
      },
      chapters: [],
    },
    readerFound: false,
    plain: [
      { type: "paragraph", content: { text: "Sign in to continue", spans: [] } },
      { type: "paragraph", content: { text: "Home Privacy Terms", spans: [] } },
    ],
  };
}

function emptyShelfState() {
  return shelfOfDocument({
    schema_version: 3,
    books: [],
    collections: [],
    positions: [],
    highlights: [],
    notes: [],
    bookmarks: [],
    ratings: [],
    settings: {},
    saved_pages: [],
    sessions: [],
  });
}

function wait(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function handlersWith(
  fetchPage: BrowserHandlers["fetchPage"],
  savePage: BrowserHandlers["savePage"] = async () => {
    throw new Error("not used");
  },
): BrowserHandlers & { closed: boolean } {
  const handlers = {
    closed: false,
    fetchPage,
    savePage,
    onClose: () => {
      handlers.closed = true;
    },
  };
  return handlers;
}

test("a saved page keeps the address the fetch service ended at", () => {
  const document = {
    schema_version: 2,
    metadata: {
      title: "BBC story",
      author: null,
      language: "en",
      source: { kind: "url", url: "https://www.bbc.co.uk/news/articles/real" },
      cover: {
        src: "https://ichef.bbci.co.uk/news/picture.jpg",
        alt: null,
        media_type: "image/jpeg",
      },
      fetched_at: 1,
      read_via: "fetch service",
      site: "bbc.co.uk",
    },
    chapters: [{ title: "BBC story", blocks: [] }],
  } as unknown as Document;
  const saved = saveDocument(
    { readerFound: true, document, plain: [] } as FetchedPage,
    "https://www.facebook.com/bbcnews",
  );
  assert.equal(saved.metadata.source.url, "https://www.bbc.co.uk/news/articles/real");
  assert.equal(saved.metadata.cover?.media_type, "image/jpeg");
  assert.equal(
    (saved.metadata.cover as { src?: string }).src,
    "https://ichef.bbci.co.uk/news/picture.jpg",
  );
});

test("the address field takes links and searches, and dates read plainly", () => {
  assert.equal(addressFor("example.com/story"), "https://example.com/story");
  assert.equal(addressFor("https://example.com/a?b=1"), "https://example.com/a?b=1");
  assert.equal(addressFor("git config options"), "https://www.bing.com/search?q=git%20config%20options");
  assert.throws(() => addressFor("javascript:alert(1)"), /http and https/);
  assert.throws(() => addressFor("   "), /address/);
  assert.equal(siteOf("https://www.bbc.com/news/story"), "bbc.com");
  assert.equal(formatPublished("2024-02-16T10:42:27"), "16 February 2024");
  assert.equal(saveNote(false), "Saved to your shelf.");
  assert.match(saveNote(true), /Updated the saved copy/);
});

test("the fetch Worker answer becomes one FetchedPage with reader text and plain page", () => {
  const page = fetchedPageOf(fixture);
  assert.equal(page.readerFound, true);
  assert.equal(page.document.metadata.title, "Popular git config options");
  assert.equal(page.document.metadata.site, "Julia Evans");
  assert.ok(page.plain.length > 0);
  assert.ok(page.document.chapters[0]?.blocks.length > 10);
  assert.throws(() => fetchedPageOf({ nope: true }), /could not be read/);
});

test("the start page shows a search box and the address row starts empty", () => {
  const handlers = handlersWith(async () => jvnsPage());
  const view = new BrowserView(handlers);
  assert.ok(view.element.withClass("browser-start").length === 1);
  assert.ok(view.element.withClass("browser-start-input").length === 1);
  assert.match(view.element.withClass("browser-site")[0]?.textContent ?? "", /Start page/);
  assert.equal(view.address, "");
});

test("loading is shown at once, then reader mode is on by default for an article", async () => {
  let release: (page: FetchedPage) => void = () => {};
  const pending = new Promise<FetchedPage>((resolve) => {
    release = resolve;
  });
  const handlers = handlersWith(() => pending);
  const view = new BrowserView(handlers);
  const url = "https://jvns.ca/blog/2024/02/16/popular-git-config-options/";
  const load = view.navigate(url);
  await wait();
  assert.equal(view.state, "loading");
  assert.ok(view.element.withClass("browser-loading").length === 1, "loading is not a blank screen");
  assert.match(view.element.textContent, /jvns\.ca/);
  release(jvnsPage());
  await load;
  await wait();
  assert.equal(view.state, "ready");
  assert.ok(view.element.withClass("browser-reader").length === 1);
  assert.equal(view.element.withClass("browser-plain").length, 0);
  const toggle = view.element.withClass("browser-reader-toggle")[0]!;
  assert.equal(toggle.getAttribute("aria-pressed"), "true");
  assert.equal(toggle.disabled, false);
  const reader = view.element.withClass("browser-reader")[0]!;
  const title = reader.withClass("browser-reader-title")[0]!;
  assert.match(title.textContent, /Popular git config options/);
  const meta = reader.withClass("browser-reader-meta")[0]!;
  assert.match(meta.textContent, /Julia Evans/);
  assert.match(meta.textContent, /16 February 2024/);
  assert.match(reader.textContent, /I always wish that command line tools came with data/);
  assert.ok(!reader.textContent.includes("Skip to main content"), "reader mode drops the menu");

  // Turning the toggle off shows the plain page; turning it back shows reader text.
  toggle.click();
  assert.ok(view.element.withClass("browser-reader").length === 0);
  assert.ok(view.element.withClass("browser-plain").length === 1);
  assert.match(view.element.withClass("browser-plain")[0]!.textContent, /Skip to main content/);
  toggle.click();
  assert.ok(view.element.withClass("browser-reader").length === 1);
});

test("a page with no main text says so in one line and offers the plain page", async () => {
  const handlers = handlersWith(async () => noMainPage());
  const view = new BrowserView(handlers);
  await view.navigate("example.com/sign-in");
  await wait();
  assert.equal(view.state, "ready");
  assert.match(view.element.textContent, /This page has no article text to read\. Show the plain page/);
  assert.ok(view.element.withClass("browser-reader").length === 0);
  assert.equal(view.element.withClass("browser-reader-toggle")[0]!.hidden, true);
  assert.equal(view.element.withClass("browser-save")[0]!.disabled, true);
  const show = view.element.byText("Show plain page");
  assert.ok(show, "there is a Show plain page button");
  show.click();
  assert.ok(view.element.withClass("browser-plain").length === 1);
  assert.match(view.element.withClass("browser-plain")[0]!.textContent, /Sign in to continue/);
});

test("a search result link opens inside the browser and a blank page gets a clear fallback", async () => {
  const searchPage: FetchedPage = {
    document: {
      schema_version: 2,
      metadata: {
        title: "Search results for how to",
        author: "bing.com",
        language: null,
        source: { kind: "url", url: "https://www.bing.com/search?q=how%20to" },
        cover: null,
      },
      chapters: [
        {
          title: "Search results for how to",
          blocks: [
            {
              type: "heading",
              level: 2,
              content: {
                text: "How to boil an egg",
                spans: [
                  {
                    start: 0,
                    end: 18,
                    style: { kind: "link", href: "https://example.com/egg" },
                  },
                ],
              },
            },
            {
              type: "paragraph",
              content: { text: "A short guide to boiling eggs.", spans: [] },
            },
          ],
        },
      ],
    },
    readerFound: true,
    plain: [],
  };
  const visited: string[] = [];
  const handlers = handlersWith(async (url) => {
    visited.push(url);
    return url.includes("bing.com") ? searchPage : jvnsPage();
  });
  const view = new BrowserView(handlers);
  await view.navigate("https://www.bing.com/search?q=how%20to");
  await wait();
  assert.equal(view.element.withClass("browser-search").length, 1, "search results get their own screen");
  assert.equal(view.element.withClass("browser-search-result").length, 1, "each result is one clean card");
  assert.equal(view.element.withClass("browser-reader").length, 0, "search results are not drawn as an article");
  assert.equal(view.element.withClass("browser-reader-toggle")[0]!.hidden, true);
  assert.equal(view.element.withClass("browser-save")[0]!.hidden, true);
  const link = view.element.withClass("text-link")[0];
  assert.ok(link, "the result title is a link");
  assert.equal(link.href, "https://example.com/egg");
  link.click();
  await wait();
  await wait();
  assert.deepEqual(visited, [
    "https://www.bing.com/search?q=how%20to",
    "https://example.com/egg",
  ]);
  assert.match(view.element.textContent, /Popular git config options/);

  const blank = noMainPage();
  blank.plain = [];
  const blankView = new BrowserView(handlersWith(async () => blank));
  await blankView.navigate("https://example.com/app");
  await wait();
  assert.match(blankView.element.textContent, /This page has no readable text/);
  assert.equal(blankView.element.byText("Show plain page"), null);
});

test("a failed fetch shows the reason, Try again, and never a blank screen", async () => {
  let calls = 0;
  let second: (page: FetchedPage) => void = () => {};
  const handlers = handlersWith(() => {
    calls += 1;
    if (calls === 1) {
      return Promise.reject(new Error("The site answered 404, so the page was not read."));
    }
    return new Promise<FetchedPage>((resolve) => {
      second = resolve;
    });
  });
  const view = new BrowserView(handlers);
  await view.navigate("https://example.com/missing");
  await wait();
  assert.equal(view.state, "failed");
  assert.ok(view.element.withClass("browser-failed").length === 1);
  assert.match(view.element.textContent, /This page could not be opened/);
  assert.match(view.element.textContent, /The site answered 404, so the page was not read\./);
  assert.doesNotMatch(view.element.textContent, /Error:|at /);
  const retry = view.element.byText("Try again");
  assert.ok(retry, "there is a Try again button");
  retry.click();
  await wait();
  assert.equal(calls, 2, "Try again asks the fetch service again");
  assert.ok(view.element.withClass("browser-loading").length === 1, "retry shows loading, not a blank page");
  second(jvnsPage());
  await wait();
  assert.equal(view.state, "ready");
});

test("Save to shelf saves a real page once, says so, updates the same address twice, and reopens offline with its tools", async () => {
  const state = emptyShelfState();
  const handlers = handlersWith(
    async () => jvnsPage(),
    async (url, document): Promise<SavedWebPage> => {
      const answer = savePageToShelf(state, url, document);
      return answer;
    },
  );
  const view = new BrowserView(handlers);
  const url = "https://jvns.ca/blog/2024/02/16/popular-git-config-options/";
  await view.navigate(url);
  await wait();
  const save = view.element.withClass("browser-save")[0]!;
  assert.equal(save.textContent, "Save to shelf");
  assert.equal(save.disabled, false);
  save.click();
  await wait();
  const note = view.element.withClass("browser-save-note")[0]!;
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, "Saved to your shelf.");
  assert.equal(Object.keys(state.books).length, 1);

  // Save the same address again: the same book is updated and one line says so.
  setPosition(state, url, { chapter: 0, page: 1, percent: 42 });
  save.click();
  await wait();
  assert.equal(note.textContent, "Updated the saved copy of this page.");
  assert.equal(Object.keys(state.books).length, 1, "a second save does not make a second book");
  assert.equal(state.books[url]?.entry.position.page, 1);

  // Stored document and account document round trip offline.
  const stored = state.books[url]!.document;
  assert.equal(stored.metadata.title, "Popular git config options");
  assert.equal(stored.metadata.author, "Julia Evans");
  assert.equal(stored.metadata.site, "Julia Evans");
  assert.equal(stored.metadata.source?.url, url);
  assert.match(stored.metadata.published ?? "", /^2024-02-16/);

  const accountDocument = shelfDocumentOf(state);
  const reopened = shelfOfDocument(accountDocument);
  const book = reopened.books[url]!;
  assert.equal(book.entry.title, "Popular git config options");
  assert.equal(book.entry.author, "Julia Evans");
  assert.equal(book.entry.position.percent, 42);
  assert.equal(book.document.metadata.author, "Julia Evans");
  assert.equal(book.document.metadata.source?.url, url);
  assert.ok(bookSections(book.document).length > 0);
  assert.ok(blocksHaveContent(book.document.chapters[0]?.blocks ?? []));
  assert.ok(wordsInDocument(book.document) > 500);

  // The saved page has the same tools as any book: search and highlights.
  const hits = searchBook(book.document, "favourite git config options");
  assert.ok(hits.length > 0, "search finds the saved page text");
  const chapter = book.document.chapters[0]!;
  const blockIndex = chapter.blocks.findIndex((block) => block.type === "paragraph" && block.content.text.length > 80);
  assert.ok(blockIndex >= 0);
  const paragraph = chapter.blocks[blockIndex]!;
  assert.equal(paragraph.type, "paragraph");
  if (paragraph.type !== "paragraph") return;
  const text = paragraph.content.text;
  const start = 0;
  const end = Math.min(text.length, 60);
  const highlight: Highlight = {
    id: "saved-page-highlight",
    book: url,
    chapter: 0,
    block: blockIndex,
    start,
    end,
    text: text.slice(start, end),
    colour: "yellow",
    created_at: 1_760_000_000,
  };
  const resolved = resolveHighlight(book.document, highlight);
  assert.ok(resolved, "a highlight on the saved page re-anchors by text");
  assert.ok(resolved.text.startsWith(text.slice(start, end).slice(0, 20)));

  // The saved copy is clean text, not the plain page fallback.
  const saved = saveDocument(jvnsPage(), url);
  assert.equal("plain" in saved, false);
  assert.equal("reader_found" in saved, false);
});
