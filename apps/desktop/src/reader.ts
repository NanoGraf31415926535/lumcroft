// The book view: pages, page turns, chapter list, settings and header.

import { api } from "./api";
import { icon, ICON_SIZE } from "./icons";
import type { IconName } from "./icons";
import { GUTTER, layoutPages, spreadOfPage, spreadStarts } from "./layout";
import { countIsFinal, pageLabelText } from "./page-count";
import { chapterElement } from "./render";
import { settingsPanel } from "./settings-panel";
import type { Document, LibraryEntry, ReadingPosition, Settings } from "./types";

const SAVE_DELAY = 350;

type Direction = "forward" | "backward";

export interface ReaderHandlers {
  onSettings: (settings: Settings) => void;
  onLibrary: () => void;
  onOpenUrl: (url: string) => void;
  onRefresh: (url: string) => void;
  onNext?: (url: string) => void;
  onPaste: () => Promise<string>;
}

function must<T extends Element>(root: ParentNode, selector: string): T {
  const found = root.querySelector<T>(selector);
  if (!found) {
    throw new Error(`missing element ${selector}`);
  }
  return found;
}

const FONT_STACKS: Record<Settings["font_family"], string> = {
  serif: '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif',
  sans: '"Inter", "Helvetica Neue", Helvetica, Arial, sans-serif',
  mono: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
};

export class BookView {
  readonly element: HTMLElement;

  private readonly stage: HTMLElement;
  private readonly bookEl: HTMLElement;
  private readonly flow: HTMLElement;
  private readonly bookTitle: HTMLElement;
  private readonly chapterTitle: HTMLElement;
  private readonly bookMeta: HTMLElement;
  private readonly pageLabel: HTMLElement;
  private readonly percentLabel: HTMLElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly chapterPanel: HTMLElement;
  private readonly chapterList: HTMLElement;
  private readonly settingsPanelEl: HTMLElement;
  private readonly urlPanel: HTMLElement;
  private readonly urlInput: HTMLInputElement;
  private readonly refreshButton: HTMLButtonElement;
  private readonly handlers: ReaderHandlers;

  private settings: Settings;
  private book: Document | null = null;
  private bookPath = "";
  private webUrl: string | null = null;
  private nextUrl: string | null = null;
  private chapter = 0;
  private page = 0;
  private pageCount = 1;
  // Which column of the flow each page shows. A column that holds no text is
  // skipped, so a chapter never shows a blank sheet.
  private pageColumns: number[] = [0];
  // The left page of every spread. With two pages, the last spread moves back
  // when the chapter ends on an odd page, so no page is blank.
  private pageStarts: number[] = [0];
  private pageWidth = 0;
  private pageGap = GUTTER;
  // The page that is on the left of the screen, from 0. The page label and
  // the turn use it, so a spread names both of its pages.
  private firstPage = 0;
  private advanceKey = "";
  private advanceValue = 0;
  private spread = false;
  private animating = false;
  private saveTimer: number | null = null;
  private audio: AudioContext | null = null;
  private resizeFrame: number | null = null;
  private pointerStart: { x: number; y: number; onLink: boolean } | null = null;
  private readonly observer: ResizeObserver;
  private readonly compact: boolean;
  private chromeTimer: number | null = null;
  private author: string | null = null;
  private notice = "";
  // A page count is true only for the text that is on the screen. Until the
  // fonts are ready and the window has a size, no count is shown.
  private fontsReady = false;
  private countFinal = false;
  private measureTimer: number | null = null;

  constructor(
    settings: Settings,
    handlers: ReaderHandlers,
    options: { compact?: boolean } = {},
  ) {
    this.settings = settings;
    this.handlers = handlers;
    this.compact = options.compact ?? false;

    this.element = document.createElement("div");
    this.element.className = "reader";
    this.element.dataset.compact = this.compact ? "true" : "false";
    this.element.innerHTML = `
      <header class="book-header">
        <button class="chrome-button" type="button" data-action="library">Library</button>
        <div class="titles">
          <span class="book-title"></span>
          <span class="chapter-title"></span>
          <span class="book-meta" hidden></span>
        </div>
        <div class="header-actions">
          <button class="chrome-button" type="button" data-action="web">Website</button>
          <button class="chrome-button" type="button" data-action="refresh" hidden>Refresh</button>
          <button class="chrome-button" type="button" data-action="contents">Contents</button>
          <button class="chrome-button" type="button" data-action="settings">Type</button>
        </div>
      </header>
      <main class="stage">
        <div class="book">
          <div class="page-window"><div class="flow"></div></div>
        </div>
      </main>
      <footer class="book-footer">
        <span class="page-label"></span>
        <div class="footer-actions">
          <span class="percent-label"></span>
          <button class="chrome-button footer-next" type="button" data-action="next" hidden>Next chapter</button>
        </div>
      </footer>
      <aside class="panel chapter-panel" hidden>
        <div class="panel-head">
          <h2>Contents</h2>
          <button class="chrome-button" type="button" data-action="close-panel">Close</button>
        </div>
        <ol class="chapter-list"></ol>
      </aside>
      <aside class="panel type-panel" hidden>
        <div class="panel-head">
          <h2>Type</h2>
          <button class="chrome-button" type="button" data-action="close-panel">Close</button>
        </div>
        <div class="panel-body"></div>
      </aside>
      <aside class="panel url-panel" hidden>
        <div class="panel-head">
          <h2>Website</h2>
          <button class="chrome-button" type="button" data-action="close-panel">Close</button>
        </div>
        <div class="panel-body">
          <form class="url-form">
            <input class="url-input" type="text" placeholder="https://example.com/article" aria-label="Web address" autocomplete="off" spellcheck="false">
            <div class="url-actions">
              <button class="primary-button" type="submit">Open website</button>
              <button class="chrome-button" type="button" data-action="paste">Paste</button>
            </div>
          </form>
          <p class="url-note">Pagefold keeps a copy of the page, so it opens again without a connection. Refresh fetches it again.</p>
        </div>
      </aside>
    `;

    const toolbar: [string, IconName][] = [
      ["library", "back"],
      ["web", "globe"],
      ["refresh", "refresh"],
      ["contents", "bookmark"],
      ["settings", "settings"],
    ];
    for (const [action, name] of toolbar) {
      const button = this.element.querySelector<HTMLButtonElement>(
        `[data-action="${action}"]`,
      );
      if (!button) {
        continue;
      }
      // The label goes in its own span, so a phone can keep the icon only.
      const label = document.createElement("span");
      label.className = "chrome-label";
      label.textContent = button.textContent ?? "";
      button.setAttribute("aria-label", label.textContent);
      button.replaceChildren(icon(name, { size: ICON_SIZE.inline }), label);
    }
    for (const button of this.element.querySelectorAll('[data-action="close-panel"]')) {
      button.prepend(icon("close", { size: ICON_SIZE.inline }));
    }

    this.stage = must(this.element, ".stage");
    this.bookEl = must(this.element, ".book");
    this.flow = must(this.element, ".flow");
    this.bookTitle = must(this.element, ".book-title");
    this.chapterTitle = must(this.element, ".chapter-title");
    this.bookMeta = must(this.element, ".book-meta");
    this.pageLabel = must(this.element, ".page-label");
    this.percentLabel = must(this.element, ".percent-label");
    this.nextButton = must<HTMLButtonElement>(this.element, ".footer-next");
    this.nextButton.prepend(icon("forward", { size: ICON_SIZE.inline }));
    this.chapterPanel = must(this.element, ".chapter-panel");
    this.chapterList = must(this.element, ".chapter-list");
    this.settingsPanelEl = must(this.element, ".type-panel");
    this.urlPanel = must(this.element, ".url-panel");
    this.urlInput = must<HTMLInputElement>(this.element, ".url-input");
    this.refreshButton = must<HTMLButtonElement>(this.element, "[data-action='refresh']");

    must<HTMLElement>(this.settingsPanelEl, ".panel-body").append(
      settingsPanel(this.settings, (next) => {
        this.setSettings(next);
        this.handlers.onSettings(next);
      }),
    );

    this.applySettings();
    this.bindEvents();

    this.observer = new ResizeObserver(() => this.observeResize());
    this.observer.observe(this.stage);
    // A page area that changes size makes the count again, with the same
    // measure. The fonts are watched after the text is in, in `measureText`.
    this.observer.observe(this.flow);
  }

  /** Open a book at the position the reader stopped last time. */
  open(entry: LibraryEntry, book: Document): void {
    this.setNext(null);
    this.bookPath = entry.path;
    this.book = book;
    this.bookTitle.textContent = entry.title;
    this.webUrl = entry.path.startsWith("http") ? entry.path : null;
    this.author = entry.author ?? null;
    this.refreshButton.hidden = this.webUrl === null;
    this.showMeta();

    const chapters = book.chapters.length;
    const wanted = Number.isFinite(entry.position.chapter) ? entry.position.chapter : 0;
    this.chapter = Math.min(Math.max(wanted, 0), Math.max(chapters - 1, 0));
    this.renderChapterList();
    this.renderChapter();
    this.measureText();
    const page = Number.isFinite(entry.position.page) ? entry.position.page : 0;
    this.showPage(Math.min(page, this.pageCount - 1));
  }

  /** Show one line about the book, such as why a chapter is not in the library. */
  setNotice(text: string | null): void {
    this.notice = text?.trim() ?? "";
    this.showMeta();
  }

  private showMeta(): void {
    if (this.notice) {
      this.bookMeta.textContent = this.notice;
      this.bookMeta.hidden = false;
      return;
    }
    this.bookMeta.textContent = this.webUrl
      ? `${this.author ?? "site"} - ${this.webUrl}`
      : "";
    this.bookMeta.hidden = this.webUrl === null;
  }

  /** Show the way to the next part of a web book, or hide it. */
  setNext(url: string | null): void {
    this.nextUrl = url;
    this.nextButton.hidden = url === null;
  }

  /** Replace the content of a web book after a refresh, and keep the place. */
  reload(book: Document): void {
    if (!this.book) {
      return;
    }
    this.book = book;
    this.chapter = Math.min(this.chapter, Math.max(book.chapters.length - 1, 0));
    this.renderChapterList();
    this.renderChapter();
    this.measureText();
    this.showPage(Math.min(this.page, this.pageCount - 1));
  }

  destroy(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    this.observer.disconnect();
    this.clearChromeTimer();
    if (this.measureTimer !== null) {
      window.clearTimeout(this.measureTimer);
      this.measureTimer = null;
    }
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
    }
    this.saveNow();
    void this.audio?.close();
    this.element.remove();
  }

  /** Apply new typography without losing the place in the book. */
  setSettings(next: Settings): void {
    this.settings = next;
    this.applySettings();
    this.renderChapter();
    this.measureText();
    this.showPage(Math.min(this.page, this.pageCount - 1));
  }

  private applySettings(): void {
    const style = this.element.style;
    style.setProperty("--font-body", FONT_STACKS[this.settings.font_family]);
    style.setProperty("--font-size", `${this.settings.font_size}px`);
    style.setProperty("--line-height", `${this.settings.line_height}`);
    style.setProperty("--measure", `${this.settings.text_width}px`);
    style.setProperty("--margin", `${this.settings.page_margin}px`);
    style.setProperty("--align", this.settings.alignment === "justified" ? "justify" : "left");
    style.setProperty("--hyphenate", this.settings.hyphenation ? "auto" : "manual");
    style.setProperty("--indent", this.settings.paragraph_indent ? "1.6em" : "0");
    style.setProperty("--para-space", this.settings.paragraph_indent ? "0" : "0.85em");
    // The paper, ink and edge come from the one app theme, in the CSS.
    this.element.dataset.indent = this.settings.paragraph_indent ? "on" : "off";
  }

  private renderChapter(): void {
    if (!this.book) {
      return;
    }
    const chapter = this.book.chapters[this.chapter];
    const empty = !chapter || chapter.blocks.length === 0;
    if (empty) {
      // Never show a blank sheet: a book with no words says so.
      const note = document.createElement("p");
      note.className = "flow-note";
      note.textContent = "This book has no text to show.";
      this.flow.replaceChildren(note);
    } else {
      this.flow.replaceChildren(chapterElement(chapter, false));
    }
    this.chapterTitle.textContent =
      chapter?.title ?? this.book.metadata.title ?? `Chapter ${this.chapter + 1}`;
    this.flow.scrollLeft = 0;
    this.flow.style.transform = "translateX(0px)";
    for (const image of this.flow.querySelectorAll("img")) {
      image.addEventListener("load", () => this.observeResize(), { once: true });
    }
  }

  private layout(): void {
    // A stage without a size cannot hold a page. Measure again when it has
    // one, and keep the count quiet until then.
    if (this.stage.clientWidth < 1 || this.stage.clientHeight < 1) {
      this.countFinal = false;
      this.pageColumns = [0];
      this.pageStarts = [0];
      this.pageCount = 1;
      this.showPage(0, false);
      this.measureLater();
      return;
    }

    // The stage padding holds the page margin and the safe area of a phone,
    // so the real page size comes from the computed padding.
    const stageStyle = window.getComputedStyle(this.stage);
    const paddingX =
      Number.parseFloat(stageStyle.paddingLeft) + Number.parseFloat(stageStyle.paddingRight);
    const paddingY =
      Number.parseFloat(stageStyle.paddingTop) + Number.parseFloat(stageStyle.paddingBottom);
    const availableWidth = Math.max(200, this.stage.clientWidth - paddingX);
    const availableHeight = Math.max(160, this.stage.clientHeight - paddingY);

    // The column that holds a comfortable line comes from the measured width
    // of a character in the font on the screen, not from a pixel breakpoint.
    const layout = layoutPages({
      width: availableWidth,
      height: availableHeight,
      font_size: this.settings.font_size,
      line_height: this.settings.line_height,
      advance: this.characterAdvance(),
      preferred: this.settings.text_width,
      compact: this.compact,
    });
    const pageWidth = layout.column;
    const pageGap = layout.gap;
    const windowWidth = layout.window;
    const before = { count: this.pageCount, page: this.page };

    this.spread = layout.pages === 2;
    this.pageWidth = pageWidth;
    this.pageGap = pageGap;
    this.bookEl.dataset.spread = this.spread ? "true" : "false";

    const style = this.element.style;
    style.setProperty("--page-width", `${pageWidth}px`);
    style.setProperty("--page-height", `${availableHeight}px`);
    style.setProperty("--window-width", `${windowWidth}px`);
    style.setProperty("--window-height", `${availableHeight}px`);
    style.setProperty("--gap", `${pageGap}px`);

    // Let a block that is taller than a page split, so it leaves no gap.
    this.markTallBlocks(availableHeight);

    // WebKit clips a multi-column flow to its own border box, so the columns
    // past the first are never painted while the flow is only one page wide:
    // turning the page moves the box away and shows blank paper. Let the flow
    // be as wide as all of its columns, so every column sits inside the box and
    // is painted. The page window still clips the view to one page or spread.
    this.flow.style.width = "";
    const flowWidth = this.flow.scrollWidth;
    this.flow.style.width = `${Math.max(windowWidth, flowWidth)}px`;

    const measured = Math.round((flowWidth + pageGap) / (pageWidth + pageGap));
    const columns = Math.max(1, Number.isFinite(measured) ? measured : 1);
    this.pageColumns = this.measurePages(columns, pageWidth);
    this.pageCount = this.pageColumns.length;
    this.pageStarts = spreadStarts(this.pageCount, layout.pages);
    // A count taken before the fonts settle is a guess, and the next measure
    // replaces it. Two measures of one chapter can disagree; the later wins.
    this.countFinal = countIsFinal(
      this.fontsReady,
      this.stage.clientWidth,
      this.stage.clientHeight,
    );
    this.showPage(this.settledPage(before), false);
  }

  /**
   * The page to show after a layout that may have moved the text.
   *
   * A page index alone is not a place: when the window changes from one page
   * to two, the same text sits in a page with a lower number. The part of the
   * chapter that was read picks the page, so a resize does not jump away.
   */
  private settledPage(before: { count: number; page: number }): number {
    if (before.count < 2 || before.count === this.pageCount || before.page < 1) {
      return Math.min(this.page, this.pageCount - 1);
    }
    const ratio = (before.page + 1) / before.count;
    return Math.round(ratio * this.pageCount) - 1;
  }

  /**
   * The average width of a character in the font on the screen, in pixels.
   *
   * The text is not set when the layout is decided, so a canvas with the same
   * font measures a sample of common English words. A browser without a canvas
   * falls back to half the font size, which is close for a serif.
   */
  private characterAdvance(): number {
    const key = `${this.settings.font_family}:${this.settings.font_size}`;
    if (key === this.advanceKey) {
      return this.advanceValue;
    }
    const sample =
      "the of and to in is that for it as with be on this by at from or an are but not you " +
      "all any can had her was one our out day get has him his how man new now old see two way " +
      "who did its let put say she too use";
    let advance = this.settings.font_size * 0.5;
    try {
      const context = document.createElement("canvas").getContext("2d");
      if (context) {
        context.font = `${this.settings.font_size}px ${FONT_STACKS[this.settings.font_family]}`;
        const width = context.measureText(sample).width;
        if (width > 0) {
          advance = width / sample.length;
        }
      }
    } catch {
      // A canvas that is not there keeps the fallback.
    }
    this.advanceKey = key;
    this.advanceValue = advance;
    return advance;
  }

  /// Measure the text that is on the screen, and wait for a font that is still
  /// on its way. The count of a chapter that is not measured yet is no count.
  private measureText(): void {
    this.layout();
    this.watchFonts();
    if (this.fontsReady) {
      this.layout();
    }
  }

  /// Take the fonts promise again, now that the text is in the page.
  ///
  /// A promise taken before the text was added resolves at once and says
  /// nothing about a font that the new text asks for.
  private watchFonts(): void {
    if (window.document.fonts.status === "loaded") {
      this.fontsReady = true;
      return;
    }
    this.fontsReady = false;
    void window.document.fonts.ready.then(() => {
      this.fontsReady = true;
      if (this.book) {
        this.observeResize();
      }
    });
  }

  /** Try the measure again when the page area has a size. */
  private measureLater(): void {
    if (this.measureTimer !== null) {
      return;
    }
    this.measureTimer = window.setTimeout(() => {
      this.measureTimer = null;
      if (this.book) {
        this.layout();
      }
    }, 60);
  }

  /**
   * The columns of the flow that hold text or a picture, in order.
   *
   * Two sources count, because they do not fail in the same way: WebKit gives
   * a text run in a multi-column flow a rect of zero height, while a block
   * fragment keeps its height. So the width alone decides that a text run is
   * there, and the block fragments are the second opinion. When nothing at all
   * is measured, or only the first column of a wider flow, the flow width
   * decides instead, because a page count that hides text is worse than a page
   * that looks empty.
   */
  private measurePages(columns: number, pageWidth: number): number[] {
    const flowLeft = this.flow.getBoundingClientRect().left;
    const band = pageWidth + this.pageGap;
    const columnOf = (rect: DOMRect): number => Math.floor((rect.left - flowLeft) / band);
    const text = new Set<number>();
    const blocks = new Set<number>();
    const place = (set: Set<number>, rect: DOMRect) => {
      const column = columnOf(rect);
      if (column >= 0 && column < columns) {
        set.add(column);
      }
    };

    const walker = document.createTreeWalker(this.flow, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.nodeValue?.trim()) {
        continue;
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width >= 1) {
          place(text, rect);
        }
      }
    }
    // A block, a picture or a rule fills a page even when it has no words.
    for (const element of this.flow.querySelectorAll(".chapter > *, img, hr, table, pre")) {
      for (const rect of element.getClientRects()) {
        if (rect.width >= 1 && rect.height >= 1) {
          place(blocks, rect);
        }
      }
    }

    const filled = new Set<number>([...text, ...blocks]);
    const pages = [...filled].sort((first, second) => first - second);
    const oldCount = Array.from({ length: Math.max(1, columns) }, (_, column) => column);
    // Nothing measured, or one page out of several columns while the flow is
    // wider: the measurement saw only the start. Then the old count is safe.
    if (pages.length === 0 || (pages.length === 1 && columns > 1)) {
      return oldCount;
    }
    return pages;
  }

  /** Mark a block that is taller than one page, so it may split there. */
  private markTallBlocks(pageHeight: number): void {
    for (const element of this.flow.querySelectorAll<HTMLElement>(".chapter > *")) {
      const rects = element.getClientRects();
      const first = rects[0];
      const tall = rects.length === 1 && first !== undefined && first.height > pageHeight + 1;
      if (tall) {
        element.dataset.tall = "true";
      } else {
        delete element.dataset.tall;
      }
    }
  }

  private showPage(index: number, save = true): void {
    const clamped = Math.max(0, Math.min(index, this.pageCount - 1));
    this.page = clamped;
    this.firstPage = spreadOfPage(this.pageStarts, clamped);
    const column = this.pageColumns[this.firstPage] ?? 0;
    const offset = column * (this.pageWidth + this.pageGap);
    this.flow.style.transform = `translateX(${-offset}px)`;
    this.updateChrome();
    if (save) {
      this.scheduleSave();
      this.scheduleChromeHide();
    }
  }

  private updateChrome(): void {
    // A count that was not measured against the settled text says nothing.
    // The label names the pair when both pages of the spread carry text.
    const twoShown = this.spread && this.firstPage + 1 < this.pageCount;
    this.pageLabel.textContent = pageLabelText({
      page: this.firstPage,
      count: this.pageCount,
      final: this.countFinal,
      spread: twoShown,
    });
    if (this.countFinal) {
      const chapters = Math.max(this.book?.chapters.length ?? 1, 1);
      const percent = Math.min(
        1,
        Math.max(0, (this.chapter + (this.page + 1) / this.pageCount) / chapters),
      );
      this.percentLabel.textContent = `${Math.round(percent * 100)}%`;
    } else {
      this.percentLabel.textContent = "";
    }
    this.markActiveChapter();
  }

  private renderChapterList(): void {
    this.chapterList.replaceChildren();
    if (!this.book) {
      return;
    }
    this.book.chapters.forEach((chapter, index) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chapter-button";
      button.dataset.chapter = String(index);
      button.textContent = chapter.title ?? `Chapter ${index + 1}`;
      item.append(button);
      this.chapterList.append(item);
    });
    this.markActiveChapter();
  }

  private markActiveChapter(): void {
    for (const button of this.chapterList.querySelectorAll<HTMLButtonElement>(".chapter-button")) {
      const active = Number(button.dataset.chapter) === this.chapter;
      button.classList.toggle("is-active", active);
      if (active) {
        button.setAttribute("aria-current", "true");
      } else {
        button.removeAttribute("aria-current");
      }
    }
  }

  private async turn(direction: Direction): Promise<void> {
    if (!this.book || this.animating) {
      return;
    }
    // A turn moves one spread, so two pages move together. The spread is not
    // always two pages: the last one of an odd chapter moves back by one.
    const here = this.pageStarts.indexOf(this.firstPage);
    const next = here + (direction === "forward" ? 1 : -1);
    if (next < 0) {
      this.goToChapter(this.chapter - 1, "last");
      return;
    }
    if (next >= this.pageStarts.length) {
      this.goToChapter(this.chapter + 1, 0);
      return;
    }
    const target = this.pageStarts[next] ?? 0;

    const duration = this.effectiveDuration();
    if (duration === 0) {
      this.showPage(target);
      this.playSound();
      return;
    }

    this.animating = true;
    this.playSound();

    // The leaf is the page that moves. Forward, the right page of the new
    // spread is turned over the left one. Backward, the right page of the
    // spread that leaves turns back.
    const from = this.firstPage;
    const leafIndex = Math.min(Math.max(from, target) + 1, this.pageCount - 1);
    const leaf = this.createLeaf(Math.min(leafIndex, this.pageCount - 1));
    this.bookEl.append(leaf);
    // Read the first frame, so the browser has a start value to animate from.
    void leaf.offsetWidth;

    const shade = leaf.querySelector<HTMLElement>(".leaf-shade");
    const durationText = `${duration}ms`;
    leaf.style.transition = `transform ${durationText} cubic-bezier(0.3, 0.05, 0.25, 1)`;

    if (direction === "forward") {
      this.showPage(target);
      leaf.style.transform = "rotateY(-168deg)";
    } else {
      leaf.style.transform = "rotateY(-168deg)";
      void leaf.offsetWidth;
      leaf.style.transform = "rotateY(0deg)";
    }
    if (shade) {
      shade.style.transition = `opacity ${durationText} ease-in-out`;
      shade.style.opacity = direction === "forward" ? "0.45" : "0";
    }

    await new Promise<void>((resolve) => {
      const finish = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      const timeout = window.setTimeout(finish, duration + 120);
      leaf.addEventListener("transitionend", function onEnd(event: TransitionEvent) {
        if (event.propertyName === "transform") {
          leaf.removeEventListener("transitionend", onEnd);
          finish();
        }
      });
    });

    if (direction === "backward") {
      this.showPage(target);
    }
    leaf.remove();
    this.animating = false;
  }

  private createLeaf(pageIndex: number): HTMLElement {
    const leaf = document.createElement("div");
    leaf.className = "leaf";
    const clip = document.createElement("div");
    clip.className = "leaf-page";
    const copy = this.flow.cloneNode(true) as HTMLElement;
    const column = this.pageColumns[pageIndex] ?? pageIndex;
    const offset = column * (this.pageWidth + this.pageGap);
    copy.style.transform = `translateX(${-offset}px)`;
    clip.append(copy);
    const shade = document.createElement("div");
    shade.className = "leaf-shade";
    clip.append(shade);
    leaf.append(clip);
    return leaf;
  }

  private goToChapter(index: number, page: number | "last"): void {
    if (!this.book) {
      return;
    }
    if (index < 0 || index >= this.book.chapters.length) {
      return;
    }
    this.chapter = index;
    this.renderChapter();
    this.page = 0;
    this.firstPage = 0;
    this.pageColumns = [0];
    this.pageStarts = [0];
    this.measureText();
    const target = page === "last" ? this.pageCount - 1 : Math.min(page, this.pageCount - 1);
    this.showPage(target);
  }

  private effectiveDuration(): number {
    if (this.settings.reduced_motion || this.settings.animation_ms === 0) {
      return 0;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return 0;
    }
    return this.settings.animation_ms;
  }

  private playSound(): void {
    if (!this.settings.page_turn_sound) {
      return;
    }
    try {
      this.audio ??= new AudioContext();
      const context = this.audio;
      const length = Math.floor(context.sampleRate * 0.2);
      const buffer = context.createBuffer(1, length, context.sampleRate);
      const data = buffer.getChannelData(0);
      for (let index = 0; index < length; index += 1) {
        const fade = Math.pow(1 - index / length, 2.4);
        data[index] = (Math.random() * 2 - 1) * fade * 0.4;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      const filter = context.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 1500;
      filter.Q.value = 0.7;
      const gain = context.createGain();
      gain.gain.value = 0.22;
      source.connect(filter);
      filter.connect(gain);
      gain.connect(context.destination);
      source.start();
    } catch {
      // A sound is a nice extra, never a reason to fail.
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
    }
    this.saveTimer = window.setTimeout(() => this.saveNow(), SAVE_DELAY);
  }

  private saveNow(): void {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.bookPath) {
      return;
    }
    const chapters = Math.max(this.book?.chapters.length ?? 1, 1);
    const percent = Math.min(1, Math.max(0, (this.chapter + (this.page + 1) / this.pageCount) / chapters));
    const position: ReadingPosition = { chapter: this.chapter, page: this.page, percent };
    void api.savePosition(this.bookPath, position).catch(() => undefined);
  }

  private observeResize(): void {
    if (this.resizeFrame !== null) {
      window.cancelAnimationFrame(this.resizeFrame);
    }
    this.resizeFrame = window.requestAnimationFrame(() => {
      this.resizeFrame = null;
      if (this.book) {
        this.layout();
      }
    });
  }

  private openPanel(panel: HTMLElement): void {
    this.chapterPanel.hidden = true;
    this.settingsPanelEl.hidden = true;
    this.urlPanel.hidden = true;
    panel.hidden = false;
    this.showChrome();
  }

  private closePanels(): void {
    this.chapterPanel.hidden = true;
    this.settingsPanelEl.hidden = true;
    this.urlPanel.hidden = true;
    this.scheduleChromeHide();
  }

  /** Show the header and footer, and hide them again after a short pause. */
  private showChrome(): void {
    this.element.classList.remove("is-immersive");
    this.scheduleChromeHide();
  }

  private hideChrome(): void {
    if (!this.compact) {
      return;
    }
    const panelOpen =
      !this.chapterPanel.hidden || !this.settingsPanelEl.hidden || !this.urlPanel.hidden;
    if (panelOpen || !this.book) {
      return;
    }
    this.element.classList.add("is-immersive");
  }

  private toggleChrome(): void {
    if (this.element.classList.contains("is-immersive")) {
      this.showChrome();
      return;
    }
    this.clearChromeTimer();
    this.element.classList.add("is-immersive");
  }

  private scheduleChromeHide(): void {
    if (!this.compact) {
      return;
    }
    this.clearChromeTimer();
    this.chromeTimer = window.setTimeout(() => this.hideChrome(), 4000);
  }

  private clearChromeTimer(): void {
    if (this.chromeTimer !== null) {
      window.clearTimeout(this.chromeTimer);
      this.chromeTimer = null;
    }
  }

  private openUrlFromPanel(): void {
    const value = this.urlInput.value.trim();
    if (!value) {
      this.urlInput.focus();
      return;
    }
    this.urlInput.value = "";
    this.closePanels();
    this.handlers.onOpenUrl(value);
  }

  /** What one control of the reading session does, wherever it sits. */
  private runAction(action: string | undefined): void {
    switch (action) {
      case "library":
        this.handlers.onLibrary();
        break;
      case "contents":
        this.openPanel(this.chapterPanel);
        break;
      case "settings":
        this.openPanel(this.settingsPanelEl);
        break;
      case "web":
        this.openPanel(this.urlPanel);
        this.urlInput.focus();
        break;
      case "refresh":
        if (this.webUrl) {
          this.handlers.onRefresh(this.webUrl);
        }
        break;
      case "close-panel":
        this.closePanels();
        break;
    }
  }

  private bindEvents(): void {
    // One listener for every control: the header, the panels and the footer.
    // It sits on the whole view, so a panel Close button works even when the
    // panel lies over the header.
    this.element.addEventListener("click", (event) => {
      const target = event.target as Element | null;
      const button = target?.closest<HTMLButtonElement>("button[data-action]");
      if (!button) {
        return;
      }
      this.runAction(button.dataset.action);
    });

    this.nextButton.addEventListener("click", () => {
      if (this.nextUrl) {
        this.handlers.onNext?.(this.nextUrl);
      }
    });

    must<HTMLFormElement>(this.urlPanel, ".url-form").addEventListener("submit", (event) => {
      event.preventDefault();
      this.openUrlFromPanel();
    });

    this.urlPanel.addEventListener("click", (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-action='paste']");
      if (!button) {
        return;
      }
      void this.handlers.onPaste().then((text) => {
        if (text.trim()) {
          this.urlInput.value = text.trim();
          this.urlInput.focus();
        }
      });
    });

    this.chapterList.addEventListener("click", (event) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>(".chapter-button");
      if (!button) {
        return;
      }
      const index = Number(button.dataset.chapter);
      if (Number.isFinite(index)) {
        this.closePanels();
        this.goToChapter(index, 0);
      }
    });

    this.stage.addEventListener("click", (event) => {
      const anchor = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
      if (!anchor) {
        return;
      }
      event.preventDefault();
      const href = anchor.getAttribute("href");
      if (href) {
        void api.openExternal(href).catch(() => undefined);
      }
    });

    this.stage.addEventListener("pointerdown", (event) => {
      this.pointerStart = {
        x: event.clientX,
        y: event.clientY,
        onLink: Boolean((event.target as HTMLElement).closest("a[href]")),
      };
    });

    this.stage.addEventListener("pointerup", (event) => {
      const start = this.pointerStart;
      this.pointerStart = null;
      if (!start || start.onLink) {
        return;
      }
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        void this.turn(dx < 0 ? "forward" : "backward");
        return;
      }
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
        const rect = this.stage.getBoundingClientRect();
        const relative = (event.clientX - rect.left) / Math.max(rect.width, 1);
        const edge = this.compact ? 0.22 : 0.18;
        if (relative < edge) {
          void this.turn("backward");
        } else if (relative > 1 - edge) {
          void this.turn("forward");
        } else if (this.compact) {
          this.toggleChrome();
        }
      }
    });

    window.addEventListener("keydown", this.onKeyDown);
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) {
      return;
    }
    // Escape leaves the reading session, the same as the way back.
    if (event.key === "Escape") {
      event.preventDefault();
      this.handlers.onLibrary();
      return;
    }
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }
    switch (event.key) {
      case "ArrowRight":
      case "PageDown":
      case " ":
        event.preventDefault();
        void this.turn("forward");
        break;
      case "ArrowLeft":
      case "PageUp":
        event.preventDefault();
        void this.turn("backward");
        break;
    }
  };
}
