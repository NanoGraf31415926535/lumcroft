// The in-app browser: an address or search field, its own start page, reader
// mode on a fetched page, and Save to shelf. The DOM is built with plain
// elements and the app's theme tokens, so every state stays in the app's look.

import "./browser-search.css";
import { blocksHaveContent } from "./contents";
import { icon, ICON_SIZE } from "./icons";
import { markSaved, setButtonProgress, wireSearchExpand } from "./transitions";
import { styledTextNode } from "./text";
import type { Block, Document, FetchedPage, LibraryEntry, SavedWebPage } from "./types";

export interface BrowserHandlers {
  fetchPage: (url: string) => Promise<FetchedPage>;
  savePage: (url: string, document: Document) => Promise<SavedWebPage>;
  onClose: () => void;
  onOpenBook?: (entry: LibraryEntry) => void;
  /// The page was saved to the shelf, for the list that shows the shelf.
  onSaved?: (entry: LibraryEntry, updated: boolean) => void;
}

export type BrowserStatus = "empty" | "loading" | "failed" | "ready";

const SEARCH_BASE = "https://www.bing.com/search?q=";
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** Turn what the reader typed into a web address, or a search address. */
export function addressFor(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Type a web address or a search.");
  }
  // A scheme other than http or https is refused before it can be fetched.
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed)?.[1]?.toLowerCase();
  if (scheme && scheme !== "http" && scheme !== "https") {
    if (scheme === "http" || scheme === "https") {
      // handled below
    } else if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(trimmed)) {
      return normalizeAddress(`https://${trimmed}`);
    } else {
      throw new Error("Lumcroft opens only http and https addresses.");
    }
  }
  if (scheme === "http" || scheme === "https") {
    return normalizeAddress(trimmed);
  }
  const lookLikeSite =
    !/\s/.test(trimmed) &&
    (/^(?:localhost|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:[/?#]|$)/i.test(trimmed) ||
      /^[^/?#]+\.[^/?#]{2,}(?::\d+)?(?:[/?#]|$)/.test(trimmed));
  if (lookLikeSite) {
    return normalizeAddress(`https://${trimmed}`);
  }
  return `${SEARCH_BASE}${encodeURIComponent(trimmed)}`;
}

function normalizeAddress(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("That is not a web address. Use a link such as https://example.com/article.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Lumcroft opens only http and https addresses.");
  }
  if (!parsed.hostname) {
    throw new Error("That address has no site name.");
  }
  return parsed.href;
}

/** The site name shown in the address row: the host without `www.`. */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || url;
  } catch {
    return url;
  }
}

/** A date as the page gives it, written in one calm readable line. */
export function formatPublished(value: string | null | undefined): string | null {
  const raw = (value ?? "").trim();
  if (!raw) {
    return null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!match) {
    return raw;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) {
    return raw;
  }
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/** The document kept on the shelf: clean text, no plain page or fetch extras. */
export function saveDocument(page: FetchedPage, url: string): Document {
  const metadata = page.document.metadata;
  // Store the page's own address after any redirect, not only the address
  // that was typed. The shared link and the shelf entry then name the real page.
  const sourceUrl =
    metadata.source?.url && /^https?:\/\//i.test(metadata.source.url)
      ? metadata.source.url
      : url;
  return {
    schema_version: page.document.schema_version || 2,
    metadata: {
      title: metadata.title ?? siteOf(sourceUrl),
      author: metadata.author ?? null,
      language: metadata.language ?? null,
      source: { kind: "url", url: sourceUrl },
      cover: metadata.cover ?? null,
      fetched_at: metadata.fetched_at ?? Math.floor(Date.now() / 1000),
      read_via: metadata.read_via ?? "fetch service",
      site: metadata.site ?? siteOf(sourceUrl),
      published: metadata.published ?? null,
    },
    chapters: page.document.chapters,
  };
}

/** One line that tells the reader whether the saved copy was replaced. */
export function saveNote(updated: boolean): string {
  return updated
    ? "Updated the saved copy of this page."
    : "Saved to your shelf.";
}

function plainError(error: unknown): string {
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  return "The page could not be opened. Try again.";
}

function metaLine(document: Document): string {
  const metadata = document.metadata;
  const site = (metadata.site ?? "").trim() || siteOf(metadata.source?.url ?? "");
  const author = (metadata.author ?? "").trim();
  const realAuthor =
    author &&
    !/^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/i.test(author) &&
    author.toLowerCase() !== site.toLowerCase();
  const parts: string[] = [];
  if (site) {
    parts.push(site);
  }
  if (realAuthor) {
    parts.push(`By ${author}`);
  }
  const date = formatPublished(metadata.published);
  if (date) {
    parts.push(date);
  }
  return parts.join(" · ");
}

function isImageSource(src: string): boolean {
  return /^https?:\/\//i.test(src) || /^data:image\//i.test(src);
}

/** True when the fetched page is a list of search results, not an article. */
export function isSearchPage(page: FetchedPage): boolean {
  return (
    page.document.metadata.read_via === "search service" ||
    /^Search results for /i.test(page.document.metadata.title ?? "")
  );
}

/** Draw blocks of text, pictures and lists into a container. */
export function renderBlocks(
  container: HTMLElement,
  blocks: Block[],
  onLink?: (href: string) => void,
): void {
  for (const block of blocks) {
    switch (block.type) {
      case "heading": {
        const level = Math.min(6, Math.max(1, block.level));
        const heading = document.createElement(`h${level}` as "h1");
        heading.append(styledTextNode(block.content, onLink));
        container.append(heading);
        break;
      }
      case "paragraph": {
        const p = document.createElement("p");
        p.append(styledTextNode(block.content, onLink));
        container.append(p);
        break;
      }
      case "quote": {
        const quote = document.createElement("blockquote");
        quote.append(styledTextNode(block.content, onLink));
        container.append(quote);
        break;
      }
      case "list": {
        const list = document.createElement(block.ordered ? "ol" : "ul");
        for (const item of block.items) {
          const li = document.createElement("li");
          li.append(styledTextNode(item, onLink));
          list.append(li);
        }
        container.append(list);
        break;
      }
      case "code": {
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        code.textContent = block.text;
        pre.append(code);
        container.append(pre);
        break;
      }
      case "table": {
        const table = document.createElement("table");
        if (block.header.length > 0) {
          const head = document.createElement("thead");
          const row = document.createElement("tr");
          for (const cell of block.header) {
            const th = document.createElement("th");
            th.append(styledTextNode(cell, onLink));
            row.append(th);
          }
          head.append(row);
          table.append(head);
        }
        const body = document.createElement("tbody");
        for (const line of block.rows) {
          const row = document.createElement("tr");
          for (const cell of line) {
            const td = document.createElement("td");
            td.append(styledTextNode(cell, onLink));
            row.append(td);
          }
          body.append(row);
        }
        table.append(body);
        container.append(table);
        break;
      }
      case "image": {
        if (!block.data_base64 && !isImageSource(block.src)) {
          break;
        }
        const figure = document.createElement("figure");
        const image = document.createElement("img");
        image.src = block.data_base64
          ? `data:${block.media_type ?? "image/jpeg"};base64,${block.data_base64}`
          : block.src;
        image.alt = block.alt ?? "";
        image.setAttribute("loading", "lazy");
        figure.append(image);
        if (block.alt) {
          const caption = document.createElement("figcaption");
          caption.textContent = block.alt;
          figure.append(caption);
        }
        container.append(figure);
        break;
      }
      case "footnote": {
        const p = document.createElement("p");
        p.className = "browser-footnote";
        p.textContent = `[${block.label}] ${block.content.text}`;
        container.append(p);
        break;
      }
      case "divider": {
        const rule = document.createElement("hr");
        container.append(rule);
        break;
      }
    }
  }
}

/// The browser screen, mounted inside the app frame on desktop and full screen
/// on a phone.
export class BrowserView {
  readonly element: HTMLElement;
  private readonly handlers: BrowserHandlers;
  private readonly urlInput: HTMLInputElement;
  private readonly siteLabel: HTMLParagraphElement;
  private readonly backButton: HTMLButtonElement;
  private readonly forwardButton: HTMLButtonElement;
  private readonly reloadButton: HTMLButtonElement;
  private readonly phoneBackButton: HTMLButtonElement;
  private readonly closeButton: HTMLButtonElement;
  private readonly readerButton: HTMLButtonElement;
  private readonly saveButton: HTMLButtonElement;
  private readonly saveLine: HTMLParagraphElement;
  private readonly content: HTMLElement;

  private history: string[] = [];
  private index = -1;
  private status: BrowserStatus = "empty";
  private page: FetchedPage | null = null;
  private pageUrl = "";
  private loadingUrl = "";
  private failure = "";
  private readerMode = true;
  private purePlain = false;
  private savedMessage: string | null = null;
  private savedTone: "info" | "danger" = "info";
  private saving = false;
  private token = 0;

  constructor(handlers: BrowserHandlers) {
    this.handlers = handlers;
    this.element = document.createElement("section");
    this.element.className = "browser";
    this.element.setAttribute("aria-label", "Browser");

    const top = document.createElement("header");
    top.className = "browser-top";

    this.phoneBackButton = document.createElement("button");
    this.phoneBackButton.className = "chrome-button browser-phone-back";
    this.phoneBackButton.type = "button";
    this.phoneBackButton.setAttribute("aria-label", "Back");
    this.phoneBackButton.append(icon("back", { size: ICON_SIZE.inline }));
    this.phoneBackButton.addEventListener("click", () => {
      if (this.index > 0) {
        this.goBack();
      } else {
        this.close();
      }
    });

    const form = document.createElement("form");
    form.className = "browser-address-form";
    const field = document.createElement("div");
    field.className = "browser-url-field";
    field.append(icon("search", { size: ICON_SIZE.inline }));
    const input = document.createElement("input");
    input.className = "browser-url-input";
    input.type = "text";
    input.placeholder = "Search or enter address";
    input.setAttribute("aria-label", "Search or enter address");
    input.autocomplete = "off";
    input.spellcheck = false;
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        input.value = this.pageUrl;
      }
    });
    this.urlInput = input;
    field.append(input);
    const go = document.createElement("button");
    go.className = "button browser-go";
    go.type = "submit";
    go.textContent = "Go";
    form.append(field, go);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = input.value.trim();
      if (!value) {
        input.focus();
        return;
      }
      void this.navigate(value);
    });
    top.append(this.phoneBackButton, form);

    const row = document.createElement("div");
    row.className = "browser-address-row";
    this.backButton = this.navButton("back", "Back", () => this.goBack());
    this.forwardButton = this.navButton("forward", "Forward", () => this.goForward());
    this.reloadButton = this.navButton("refresh", "Reload", () => this.reload());
    this.siteLabel = document.createElement("p");
    this.siteLabel.className = "browser-site";
    const spacer = document.createElement("span");
    spacer.className = "browser-row-spacer";

    this.readerButton = document.createElement("button");
    this.readerButton.className = "browser-reader-toggle";
    this.readerButton.type = "button";
    this.readerButton.setAttribute("role", "switch");
    this.readerButton.setAttribute("aria-checked", "true");
    this.readerButton.textContent = "Reader mode";
    this.readerButton.addEventListener("click", () => {
      this.readerMode = !this.readerMode;
      this.purePlain = false;
      this.render();
    });

    this.saveButton = document.createElement("button");
    this.saveButton.className = "button primary browser-save";
    this.saveButton.type = "button";
    this.saveButton.textContent = "Save to shelf";
    this.saveButton.addEventListener("click", () => {
      void this.save();
    });

    this.closeButton = document.createElement("button");
    this.closeButton.className = "chrome-button browser-close";
    this.closeButton.type = "button";
    this.closeButton.setAttribute("aria-label", "Close browser");
    this.closeButton.append(icon("close", { size: ICON_SIZE.inline }));
    this.closeButton.addEventListener("click", () => this.close());

    const navGroup = document.createElement("div");
    navGroup.className = "browser-nav-group";
    navGroup.append(this.backButton, this.forwardButton, this.reloadButton);
    const actions = document.createElement("div");
    actions.className = "browser-actions";
    actions.append(this.readerButton, this.saveButton);

    row.append(
      navGroup,
      this.siteLabel,
      spacer,
      actions,
      this.closeButton,
    );
    // The phone back arrow lives in the top bar. A narrow phone wraps the
    // history group above Reader mode and Save to shelf so every control fits.

    this.saveLine = document.createElement("p");
    this.saveLine.className = "browser-save-note";
    this.saveLine.setAttribute("role", "status");
    this.saveLine.hidden = true;

    this.content = document.createElement("div");
    this.content.className = "browser-content";

    this.element.append(top, row, this.saveLine, this.content);
    this.render();
  }

  private navButton(iconName: "back" | "forward" | "refresh", label: string, run: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.className = "chrome-button browser-nav";
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.title = label;
    button.append(icon(iconName, { size: ICON_SIZE.inline }));
    button.addEventListener("click", run);
    return button;
  }

  /** The address on screen, or an empty string on the start page. */
  get address(): string {
    return this.pageUrl;
  }

  get state(): BrowserStatus {
    return this.status;
  }

  /** Open an address (or a search) from the field or the start page. */
  async navigate(raw: string): Promise<void> {
    let url: string;
    try {
      url = addressFor(raw);
    } catch (error) {
      this.failure = plainError(error);
      this.status = "failed";
      this.loadingUrl = raw.trim();
      this.page = null;
      this.render();
      return;
    }
    const next = this.history.slice(0, this.index + 1);
    if (next[next.length - 1] !== url) {
      next.push(url);
      this.index = next.length - 1;
    }
    this.history = next;
    await this.load(url);
  }

  goBack(): void {
    if (this.index <= 0) {
      return;
    }
    this.index -= 1;
    void this.load(this.history[this.index]!);
  }

  goForward(): void {
    if (this.index >= this.history.length - 1) {
      return;
    }
    this.index += 1;
    void this.load(this.history[this.index]!);
  }

  async reload(): Promise<void> {
    const target = this.pageUrl || this.loadingUrl || this.history[this.index] || "";
    if (!target) {
      this.status = "empty";
      this.render();
      return;
    }
    let url = target;
    try {
      url = addressFor(target);
    } catch {
      // Keep the address as it was so the failed state can show its reason.
    }
    await this.load(url);
  }

  close(): void {
    this.token += 1;
    this.handlers.onClose();
  }

  /// Open a page and show loading, then reader or plain, or a plain failure.
  private async load(url: string): Promise<void> {
    const mine = ++this.token;
    this.pageUrl = url;
    this.loadingUrl = url;
    this.urlInput.value = url;
    this.page = null;
    this.failure = "";
    this.savedMessage = null;
    this.savedTone = "info";
    this.readerMode = true;
    this.purePlain = false;
    this.saving = false;
    this.status = "loading";
    this.render();
    try {
      const page = await this.handlers.fetchPage(url);
      if (mine !== this.token) {
        return;
      }
      // The fetch service follows redirects. Keep the final address as the
      // page address, so the shelf and the reader show the page that was read.
      const finalUrl = page.document.metadata.source?.url;
      if (finalUrl && /^https?:\/\//i.test(finalUrl)) {
        this.pageUrl = finalUrl;
        this.loadingUrl = finalUrl;
        if (this.history[this.index]) {
          this.history[this.index] = finalUrl;
        }
        this.urlInput.value = finalUrl;
      }
      this.page = page;
      this.status = "ready";
      const hasReader = page.readerFound && page.document.chapters.some((chapter) => chapter.blocks.length > 0);
      this.readerMode = hasReader;
      this.purePlain = false;
      this.render();
    } catch (error) {
      if (mine !== this.token) {
        return;
      }
      this.page = null;
      this.failure = plainError(error);
      this.status = "failed";
      this.render();
    }
  }

  private async save(): Promise<void> {
    if (!this.page || this.saving || this.status !== "ready") {
      return;
    }
    if (!this.page.readerFound || !this.page.document.chapters.some((chapter) => chapter.blocks.length > 0)) {
      return;
    }
    const documentToSave = saveDocument(this.page, this.pageUrl);
    const url = this.pageUrl;
    this.saving = true;
    this.savedMessage = null;
    this.render();
    try {
      const answer = await this.handlers.savePage(url, documentToSave);
      this.handlers.onSaved?.(answer.entry, answer.updated);
      this.savedMessage = saveNote(answer.updated);
      this.savedTone = "info";
    } catch (error) {
      this.savedMessage = `The page was not saved. ${plainError(error)}`;
      this.savedTone = "danger";
    } finally {
      this.saving = false;
      this.render();
    }
  }

  private render(): void {
    const current = this.pageUrl || this.loadingUrl;
    const site = current ? siteOf(current) : "Start page";
    this.siteLabel.textContent = site;
    if (this.status !== "loading" && this.urlInput.value !== (this.pageUrl || "")) {
      this.urlInput.value = this.pageUrl;
    }
    this.backButton.disabled = this.index <= 0;
    this.forwardButton.disabled = this.index >= this.history.length - 1;
    this.reloadButton.disabled = !current;
    this.phoneBackButton.disabled = false;

    const hasReader = Boolean(
      this.page && this.page.readerFound && this.page.document.chapters.some((chapter) => chapter.blocks.length > 0),
    );
    const searchPage = Boolean(this.page && isSearchPage(this.page));
    this.readerButton.hidden = this.status !== "ready" || !hasReader || searchPage;
    this.readerButton.disabled = this.status !== "ready" || !hasReader || searchPage;
    this.readerButton.setAttribute("aria-checked", String(!searchPage && hasReader && this.readerMode));
    this.readerButton.setAttribute("aria-pressed", String(!searchPage && hasReader && this.readerMode));

    this.saveButton.hidden = this.status !== "ready" || searchPage;
    this.saveButton.disabled = this.status !== "ready" || !hasReader || this.saving || searchPage;
    this.saveButton.textContent = this.saving ? "Saving..." : "Save to shelf";
    setButtonProgress(this.saveButton, this.saving ? "sweep" : null);

    if (this.savedMessage) {
      this.saveLine.hidden = false;
      this.saveLine.dataset.tone = this.savedTone;
      if (this.savedTone === "info") {
        markSaved(this.saveLine, this.savedMessage);
      } else {
        this.saveLine.textContent = this.savedMessage;
      }
    } else {
      this.saveLine.hidden = true;
      this.saveLine.textContent = "";
    }

    this.content.replaceChildren();
    if (this.status === "empty") {
      this.renderStart();
      return;
    }
    if (this.status === "loading") {
      this.renderLoading();
      return;
    }
    if (this.status === "failed") {
      this.renderFailed();
      return;
    }
    this.renderPage(hasReader);
  }

  private renderStart(): void {
    const start = document.createElement("div");
    start.className = "browser-start browser-state";
    const mark = document.createElement("div");
    mark.className = "browser-start-mark";
    mark.append(icon("globe", { size: ICON_SIZE.feature }));
    const title = document.createElement("h2");
    title.textContent = "Search the web or open an address";
    const note = document.createElement("p");
    note.className = "browser-start-note";
    note.textContent = "Paste a link, or search for a page. Reader mode shows its main text without menus and adverts.";
    const form = document.createElement("form");
    form.className = "browser-start-form search-expand";
    const opener = document.createElement("button");
    opener.className = "search-expand-button";
    opener.type = "button";
    opener.setAttribute("aria-label", "Search or enter address");
    opener.setAttribute("aria-expanded", "false");
    opener.append(icon("search", { size: ICON_SIZE.inline }));
    const input = document.createElement("input");
    input.className = "browser-start-input";
    input.type = "text";
    input.placeholder = "Search or enter an address";
    input.setAttribute("aria-label", "Search or enter address");
    input.autocomplete = "off";
    input.spellcheck = false;
    const submit = document.createElement("button");
    submit.className = "button primary";
    submit.type = "submit";
    submit.textContent = "Search";
    form.append(opener, input, submit);
    wireSearchExpand(form, input);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        input.value = "";
      }
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = input.value.trim();
      if (!value) {
        input.focus();
        return;
      }
      void this.navigate(value);
    });
    start.append(mark, title, note, form);
    this.content.append(start);
  }

  private renderLoading(): void {
    const box = document.createElement("div");
    box.className = "browser-state browser-loading";
    const skeleton = document.createElement("div");
    skeleton.className = "browser-skeleton";
    for (let index = 0; index < 4; index += 1) {
      const line = document.createElement("span");
      skeleton.append(line);
    }
    const site = document.createElement("p");
    site.className = "browser-loading-site";
    site.textContent = siteOf(this.loadingUrl);
    const note = document.createElement("p");
    note.className = "browser-loading-note";
    note.textContent = "Fetching the page and finding the main text.";
    box.append(skeleton, site, note);
    this.content.append(box);
  }

  private renderFailed(): void {
    const box = document.createElement("div");
    box.className = "browser-state browser-failed";
    const mark = document.createElement("div");
    mark.className = "browser-failed-mark";
    mark.append(icon("globe", { size: ICON_SIZE.feature }));
    const title = document.createElement("h2");
    title.textContent = "This page could not be opened";
    const reason = document.createElement("p");
    reason.className = "browser-reason";
    reason.textContent = this.failure || "The page could not be opened. Try again.";
    const retry = document.createElement("button");
    retry.className = "button primary";
    retry.type = "button";
    retry.textContent = "Try again";
    retry.addEventListener("click", () => {
      void this.reload();
    });
    box.append(mark, title, reason, retry);
    this.content.append(box);
  }

  private renderPage(hasReader: boolean): void {
    const page = this.page;
    if (!page) {
      this.renderFailed();
      return;
    }
    if (isSearchPage(page)) {
      this.renderSearchResults(page);
      return;
    }
    if (!hasReader) {
      this.renderNoMainText(page);
      return;
    }
    if (!this.readerMode) {
      this.renderPlain(page, "Plain page");
      return;
    }
    const article = document.createElement("article");
    article.className = "browser-reader";
    const header = document.createElement("header");
    header.className = "browser-reader-head";
    const title = document.createElement("h1");
    title.className = "browser-reader-title";
    title.textContent = page.document.metadata.title ?? siteOf(this.pageUrl);
    const meta = document.createElement("p");
    meta.className = "browser-reader-meta";
    const line = metaLine(page.document);
    meta.textContent = line;
    meta.hidden = line.length === 0;
    header.append(title, meta);
    article.append(header);
    const column = document.createElement("div");
    column.className = "browser-reader-column";
    for (const chapter of page.document.chapters) {
      renderBlocks(column, chapter.blocks, (href) => void this.navigate(href));
    }
    article.append(column);
    this.content.append(article);
  }

  private renderSearchResults(page: FetchedPage): void {
    const section = document.createElement("section");
    section.className = "browser-search";
    const header = document.createElement("header");
    header.className = "browser-search-head";
    const kicker = document.createElement("p");
    kicker.className = "browser-search-kicker";
    kicker.textContent = "Web search";
    const title = document.createElement("h1");
    title.className = "browser-search-title";
    title.textContent = page.document.metadata.title ?? "Search results";
    header.append(kicker, title);
    section.append(header);

    const list = document.createElement("ol");
    list.className = "browser-search-list";
    let current: HTMLElement | null = null;
    for (const chapter of page.document.chapters) {
      for (const block of chapter.blocks) {
        if (block.type === "heading") {
          const item = document.createElement("li");
          item.className = "browser-search-result";
          const heading = document.createElement("h2");
          heading.className = "browser-search-result-title";
          heading.append(styledTextNode(block.content, (href) => void this.navigate(href)));
          item.append(heading);
          list.append(item);
          current = item;
        } else if (block.type === "paragraph" && current) {
          const snippet = document.createElement("p");
          snippet.className = "browser-search-result-snippet";
          snippet.append(styledTextNode(block.content, (href) => void this.navigate(href)));
          current.append(snippet);
        }
      }
    }
    if (list.children.length === 0) {
      this.renderNoMainText(page);
      return;
    }
    section.append(list);
    this.content.append(section);
  }

  private renderNoMainText(page: FetchedPage): void {
    const box = document.createElement("div");
    box.className = "browser-no-main";
    const line = document.createElement("p");
    line.className = "browser-no-main-line";
    if (!blocksHaveContent(page.plain ?? [])) {
      line.textContent =
        "This page has no readable text. It may need JavaScript, or the site may block page readers.";
      box.append(line);
      this.content.append(box);
      return;
    }
    line.textContent = "This page has no article text to read. Show the plain page to see its menus and links.";
    const plainButton = document.createElement("button");
    plainButton.className = "button";
    plainButton.type = "button";
    plainButton.textContent = this.purePlain ? "Hide plain page" : "Show plain page";
    plainButton.addEventListener("click", () => {
      this.purePlain = !this.purePlain;
      this.render();
    });
    box.append(line, plainButton);
    this.content.append(box);
    if (this.purePlain) {
      this.renderPlain(page, "Plain page");
    }
  }

  private renderPlain(page: FetchedPage, label: string): void {
    const plain = page.plain ?? [];
    if (plain.length === 0) {
      const empty = document.createElement("div");
      empty.className = "browser-state browser-empty";
      const line = document.createElement("p");
      line.textContent = "This page has no text to show.";
      empty.append(line);
      this.content.append(empty);
      return;
    }
    const section = document.createElement("section");
    section.className = "browser-plain";
    const heading = document.createElement("p");
    heading.className = "browser-plain-label";
    heading.textContent = label;
    section.append(heading);
    const body = document.createElement("div");
    body.className = "browser-plain-body";
    renderBlocks(body, plain, (href) => void this.navigate(href));
    section.append(body);
    this.content.append(section);
  }
}
