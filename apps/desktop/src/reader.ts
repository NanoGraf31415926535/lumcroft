// The book view: pages, page turns, chapter list, settings and header.
//
// A book is measured once when it opens: every part of it is set in the page,
// one part after another, and the pages of each part are counted. The count of
// the whole book and the percent come from that measure, so they do not change
// while the reader turns pages. A new window size or a new type setting measures
// the book again, because the pages really are different.

import { api } from "./api";
import {
  bookSections,
  chapterPage,
  contentsRows,
  pagesInBook,
  percentOfPage,
  placeOf,
} from "./contents";
import type { ContentsRow, Section } from "./contents";
import { faceOf, fontStack } from "./fonts";
import { icon, ICON_SIZE } from "./icons";
import type { IconName } from "./icons";
import { GUTTER, layoutPages, spreadOfPage, spreadStarts } from "./layout";
import { countIsFinal, pageLabelText } from "./page-count";
import { chapterElement } from "./render";
import { sameSettings } from "./settings-defaults";
import { settingsPanel } from "./settings-panel";
import type { Document, LibraryEntry, ReadingPosition, Settings } from "./types";

const SAVE_DELAY = 350;

/// Letters and digits that every face of the list holds. The browser is asked
/// for the chosen face with this line before a page is measured.
const FACE_SAMPLE = "AaBbCc 0123";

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

/** The words for a part of a book that has this many pages. */
function pagesWord(count: number): string {
  return count === 1 ? "1 page" : `${count} pages`;
}

export class BookView {
  readonly element: HTMLElement;

  private readonly stage: HTMLElement;
  private readonly bookEl: HTMLElement;
  private readonly flow: HTMLElement;
  private readonly bookTitle: HTMLElement;
  private readonly chapterTitle: HTMLElement;
  private readonly bookMeta: HTMLElement;
  private readonly pageLabel: HTMLElement;
  private readonly chapterNote: HTMLElement;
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
  // The parts of the book, in reading order, and the page count of each one.
  // Both come from the one measure that runs when the book opens.
  private sections: Section[] = [];
  private sectionPages: number[] = [];
  private sectionColumns: number[][] = [];
  private rows: ContentsRow[] = [];
  private sectionIndex = 0;
  private page = 0;
  private totalPages = 1;
  // Which column of the flow each page of the part on the screen shows. A
  // column that holds no text is skipped, so a chapter never shows a blank
  // sheet.
  private pageColumns: number[] = [0];
  // The left page of every spread of the part on the screen. With two pages,
  // the last spread moves back when the part ends on an odd page, so no page
  // is blank.
  private pageStarts: number[] = [0];
  private pageWidth = 0;
  private pageGap = GUTTER;
  private pageWindow = 0;
  private pageHeight = 0;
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
  // The page count of the whole book is true only after the book was measured
  // with the fonts in and a page area with a size. Until then no count shows.
  private fontsReady = false;
  private countFinal = false;
  private measureTimer: number | null = null;
  private settingsTimer: number | null = null;
  private measureRun = 0;
  // The place a book opens at, before its parts and pages are known. The saved
  // page counts inside a chapter, so it is put on a part after the measure.
  private pendingPlace: { chapter: number; page: number } | null = null;
  // The window size and the type settings that the last measure used. A change
  // of either one is a real change of the pages, so the book is measured again.
  private measuredKey = "";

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
          <span class="chapter-note"></span>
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
    this.chapterNote = must(this.element, ".chapter-note");
    this.percentLabel = must(this.element, ".percent-label");
    this.nextButton = must<HTMLButtonElement>(this.element, ".footer-next");
    this.nextButton.prepend(icon("forward", { size: ICON_SIZE.inline }));
    this.chapterPanel = must(this.element, ".chapter-panel");
    this.chapterList = must(this.element, ".chapter-list");
    this.settingsPanelEl = must(this.element, ".type-panel");
    this.urlPanel = must(this.element, ".url-panel");
    this.urlInput = must<HTMLInputElement>(this.element, ".url-input");
    this.refreshButton = must<HTMLButtonElement>(this.element, '[data-action="refresh"]');

    must<HTMLElement>(this.settingsPanelEl, ".panel-body").append(
      settingsPanel(this.settings, (next) => {
        this.setSettings(next);
        this.handlers.onSettings(next);
      }),
    );

    this.applySettings();
    this.bindEvents();

    this.observer = new ResizeObserver(() => this.observeResize());
    // A change of the page area changes the pages. The flow itself is not
    // watched: it grows and shrinks while the book is measured, and watching it
    // would measure the book again for no reason.
    this.observer.observe(this.stage);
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

    const wanted = Number.isFinite(entry.position.chapter) ? entry.position.chapter : 0;
    const page = Number.isFinite(entry.position.page) ? entry.position.page : 0;
    this.startAt(wanted, page);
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
    // Keep the part and how far into it the reader is, before the new pages
    // are counted. The new text is not drawn with a count until it is measured.
    const place = this.placeFraction();
    this.book = book;
    this.sections = bookSections(book);
    this.sectionPages = this.sections.map(() => 1);
    this.sectionColumns = this.sections.map(() => [0]);
    this.rows = contentsRows(book, this.sections, this.sectionPages);
    this.totalPages = pagesInBook(this.sectionPages);
    this.countFinal = false;
    this.measuredKey = "";
    this.pendingPlace = null;
    this.flow.style.visibility = "hidden";
    const section = Math.min(place.section, this.sections.length - 1);
    this.showSection(section, 0, false);
    this.renderChapterList();
    this.measureBook(place);
  }

  destroy(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    this.observer.disconnect();
    this.clearChromeTimer();
    if (this.measureTimer !== null) {
      window.clearTimeout(this.measureTimer);
      this.measureTimer = null;
    }
    if (this.settingsTimer !== null) {
      window.clearTimeout(this.settingsTimer);
      this.settingsTimer = null;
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
    // The same page is not measured twice when a view writes back a value the
    // reader already shows.
    if (sameSettings(next, this.settings)) {
      return;
    }
    this.settings = next;
    this.applySettings();
    // A slider sends a change for every pixel of the drag. The page waits for
    // the hand to stop, so the paper is not counted again on every step.
    this.flow.style.visibility = "hidden";
    if (this.settingsTimer !== null) {
      window.clearTimeout(this.settingsTimer);
    }
    this.settingsTimer = window.setTimeout(() => {
      this.settingsTimer = null;
      this.measureBook();
    }, 160);
  }

  private applySettings(): void {
    const style = this.element.style;
    const face = faceOf(this.settings);
    style.setProperty("--font-body", fontStack(face));
    style.setProperty("--font-weight", String(this.settings.font_weight));
    style.setProperty("--font-size", `${this.settings.font_size}px`);
    style.setProperty("--line-height", `${this.settings.line_height}`);
    style.setProperty("--measure", `${this.settings.text_width}px`);
    style.setProperty("--margin", `${this.settings.page_margin}px`);
    style.setProperty("--align", this.settings.alignment === "justified" ? "justify" : "left");
    // A justified page is hyphenated, because wide gaps between words are what
    // make justified text hard to read. Left aligned text keeps whole words.
    const hyphenate = this.settings.hyphenation && this.settings.alignment === "justified";
    style.setProperty("--hyphenate", hyphenate ? "auto" : "manual");
    style.setProperty("--indent", `${this.settings.indent}em`);
    style.setProperty("--para-space", `${this.settings.paragraph_spacing}em`);
    // The paper, ink and edge come from the one app theme, in the CSS.
    this.element.dataset.font = face.id;
  }

  /// The first view of a book: its parts, the place that was saved, and the
  /// one measure that names the page count of the whole book.
  private startAt(chapter: number, page: number): void {
    if (!this.book) {
      return;
    }
    this.sections = bookSections(this.book);
    this.sectionPages = this.sections.map(() => 1);
    this.sectionColumns = this.sections.map(() => [0]);
    this.rows = contentsRows(this.book, this.sections, this.sectionPages);
    this.totalPages = pagesInBook(this.sectionPages);
    this.countFinal = false;
    this.pendingPlace = { chapter, page };
    const place = placeOf(this.rows, chapter, page);
    this.sectionIndex = place.section;
    // The text goes into the page before the count is taken, so the font that
    // the text asks for is loaded. The page stays hidden until the count is
    // known, so no page is drawn with a count that may change.
    this.flow.style.visibility = "hidden";
    this.showSection(place.section, place.page, false);
    this.renderChapterList();
    this.measureBook();
  }

  /** The part of the chapter that a section shows, as a chapter of its own. */
  private partOf(index: number) {
    const section = this.sections[index] ?? { chapter: 0, start: 0, title: null };
    const chapter = this.book?.chapters[section.chapter];
    if (!chapter) {
      return null;
    }
    const next = this.sections[index + 1];
    const end =
      next && next.chapter === section.chapter ? next.start : chapter.blocks.length;
    return { title: chapter.title, blocks: chapter.blocks.slice(section.start, end) };
  }

  /// Set one part of the book into the page, without choosing a page.
  private paintSection(index: number): void {
    const part = this.partOf(index);
    if (!part || part.blocks.length === 0) {
      // Never show a blank sheet: a part with no words says so.
      const note = document.createElement("p");
      note.className = "flow-note";
      note.textContent = "This part of the book has no text to show.";
      this.flow.replaceChildren(note);
    } else {
      this.flow.replaceChildren(chapterElement(part, false));
    }
    this.markTallBlocks(this.pageHeight);
  }

  /// Show one part of the book at one of its pages.
  private showSection(index: number, page: number, save = true): void {
    if (!this.book || this.sections.length === 0) {
      return;
    }
    const wanted = Math.min(Math.max(index, 0), this.sections.length - 1);
    this.sectionIndex = wanted;
    this.paintSection(wanted);
    const row = this.rows[wanted];
    this.chapterTitle.textContent =
      row?.title ?? this.book.metadata.title ?? `Chapter ${wanted + 1}`;
    this.flow.scrollLeft = 0;
    this.flow.style.transform = "translateX(0px)";
    this.pageColumns = this.sectionColumns[wanted] ?? [0];
    const count = this.sectionPages[wanted] ?? 1;
    this.pageStarts = spreadStarts(count, this.spread ? 2 : 1);
    this.showPage(Math.min(Math.max(page, 0), count - 1), save);
  }

  /// The window size and the type settings that decide the pages.
  private geometryKey(): string {
    const parts = [
      this.stage.clientWidth,
      this.stage.clientHeight,
      faceOf(this.settings).id,
      this.settings.font_weight,
      this.settings.font_size,
      this.settings.line_height,
      this.settings.text_width,
      this.settings.page_margin,
      this.settings.alignment,
      this.settings.hyphenation,
      this.settings.indent,
      this.settings.paragraph_spacing,
      this.compact ? "compact" : "wide",
    ];
    return parts.join(":");
  }

  /// The place on the screen, as the part and how far into it the reader is.
  private placeFraction(): { section: number; ratio: number } {
    const count = this.sectionPages[this.sectionIndex] ?? 1;
    return {
      section: this.sectionIndex,
      ratio: count > 0 ? this.page / count : 0,
    };
  }

  private placeFromFraction(place: { section: number; ratio: number }): {
    section: number;
    page: number;
  } {
    const section = Math.min(Math.max(place.section, 0), Math.max(this.sections.length - 1, 0));
    const count = this.sectionPages[section] ?? 1;
    const page = Math.min(Math.max(Math.round(place.ratio * count), 0), count - 1);
    return { section, page };
  }

  /// Set the page size from the window, once, before the parts are measured.
  private applyLayout(): void {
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

    this.spread = layout.pages === 2;
    this.pageWidth = layout.column;
    this.pageGap = layout.gap;
    this.pageWindow = layout.window;
    this.pageHeight = availableHeight;
    this.bookEl.dataset.spread = this.spread ? "true" : "false";

    const style = this.element.style;
    style.setProperty("--page-width", `${layout.column}px`);
    style.setProperty("--page-height", `${availableHeight}px`);
    style.setProperty("--window-width", `${layout.window}px`);
    style.setProperty("--window-height", `${availableHeight}px`);
    style.setProperty("--gap", `${layout.gap}px`);
  }

  /**
   * The average width of a character in the font on the screen, in pixels.
   *
   * The text is not set when the layout is decided, so a canvas with the same
   * font measures a sample of common English words. A browser without a canvas
   * falls back to half the font size, which is close for a serif.
   */
  private characterAdvance(): number {
    const face = faceOf(this.settings);
    const key = `${face.id}:${this.settings.font_weight}:${this.settings.font_size}`;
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
        context.font = `${this.settings.font_weight} ${this.settings.font_size}px ${fontStack(face)}`;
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

  /**
   * Measure the book: the pages of every part, then the page count of the book.
   *
   * This runs once when a book opens, and again only when the window size or
   * the type settings change the pages. Nothing else may change the count, so
   * the number on the screen stays true while the reader reads.
   */
  private async measureBook(keep?: { section: number; ratio: number }): Promise<void> {
    if (!this.book) {
      return;
    }
    const run = ++this.measureRun;
    // A stage without a size cannot hold a page. Measure again when it has
    // one, and keep the count quiet until then.
    if (this.stage.clientWidth < 1 || this.stage.clientHeight < 1) {
      this.countFinal = false;
      this.flow.style.visibility = "hidden";
      this.measureLater();
      return;
    }
    // A count taken before the fonts are in is a guess, and the page would
    // change under the reader. So the book waits for the fonts, and for the
    // face that the reader chose last.
    if (!this.fontsReady || !this.faceIsReady()) {
      this.countFinal = false;
      this.flow.style.visibility = "hidden";
      this.watchFonts();
      return;
    }
    const key = this.geometryKey();
    if (this.countFinal && key === this.measuredKey) {
      // The pages are the same as the ones on the screen, so only the paper
      // that a setting hid is shown again.
      this.flow.style.visibility = "";
      this.showPage(this.page, false);
      return;
    }

    const place = keep ?? this.placeFraction();
    // The book is set part by part while it is measured. The paper is hidden
    // for that, so the reader never sees the pages of another part.
    this.flow.style.visibility = "hidden";
    this.applyLayout();
    const columns: number[][] = [];
    const counts: number[] = [];
    for (let index = 0; index < this.sections.length; index += 1) {
      this.paintSection(index);
      await this.settleImages();
      if (run !== this.measureRun || !this.book) {
        return;
      }
      const found = this.measureFlow();
      columns.push(found);
      counts.push(found.length);
    }

    this.sectionColumns = columns;
    this.sectionPages = counts;
    this.totalPages = pagesInBook(counts);
    this.rows = contentsRows(this.book, this.sections, counts);
    this.countFinal = countIsFinal(
      this.fontsReady,
      this.stage.clientWidth,
      this.stage.clientHeight,
    );
    this.measuredKey = key;
    this.renderChapterList();
    const wanted = this.pendingPlace;
    this.pendingPlace = null;
    const back = wanted
      ? placeOf(this.rows, wanted.chapter, wanted.page)
      : this.placeFromFraction(place);
    this.flow.style.visibility = "";
    this.showSection(back.section, back.page, false);
    this.showPage(this.page);
  }

  /// The CSS font of the chosen face at the chosen weight and size.
  private faceSpec(): string {
    const face = faceOf(this.settings);
    return `${this.settings.font_weight} ${this.settings.font_size}px "${face.name}"`;
  }

  /// True when the browser can draw the chosen face now.
  private faceIsReady(): boolean {
    return window.document.fonts.check(this.faceSpec(), FACE_SAMPLE);
  }

  /// Take the fonts promise again, now that the text and the face are in the
  /// page.
  ///
  /// A promise taken before the text was added resolves at once and says
  /// nothing about a font that the new text asks for. A face that the reader
  /// chose is asked for by name, so a change of face never measures with the
  /// fallback.
  private watchFonts(): void {
    this.fontsReady = false;
    const load = window.document.fonts.load(this.faceSpec(), FACE_SAMPLE);
    void Promise.all([load, window.document.fonts.ready]).then(() => {
      this.fontsReady = true;
      if (this.book) {
        this.measureBook();
      }
    });
  }

  /// Wait for the pictures of one part, so the text does not move after the
  /// measure. A picture that cannot be read is skipped; the text still counts.
  private async settleImages(): Promise<void> {
    const images = [...this.flow.querySelectorAll("img")];
    if (images.length === 0) {
      return;
    }
    await Promise.all(
      images.map((image) =>
        typeof image.decode === "function"
          ? image.decode().catch(() => undefined)
          : Promise.resolve(undefined),
      ),
    );
  }

  /** Try the measure again when the page area has a size. */
  private measureLater(): void {
    if (this.measureTimer !== null) {
      return;
    }
    this.measureTimer = window.setTimeout(() => {
      this.measureTimer = null;
      if (this.book) {
        this.measureBook();
      }
    }, 60);
  }

  /// Count the pages of the part that is in the page now.
  private measureFlow(): number[] {
    // Let a block that is taller than a page split, so it leaves no gap.
    this.markTallBlocks(this.pageHeight);

    // WebKit clips a multi-column flow to its own border box, so the columns
    // past the first are never painted while the flow is only one page wide:
    // turning the page moves the box away and shows blank paper. Let the flow
    // be as wide as all of its columns, so every column sits inside the box and
    // is painted. The page window still clips the view to one page or spread.
    this.flow.style.width = "";
    const flowWidth = this.flow.scrollWidth;
    this.flow.style.width = `${Math.max(this.pageWindow, flowWidth)}px`;

    const measured = Math.round((flowWidth + this.pageGap) / (this.pageWidth + this.pageGap));
    const columns = Math.max(1, Number.isFinite(measured) ? measured : 1);
    return this.measurePages(columns, this.pageWidth);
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
    if (pageHeight < 1) {
      return;
    }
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

  /** How many pages the part on the screen has. */
  private get partPages(): number {
    return this.sectionPages[this.sectionIndex] ?? 1;
  }

  private showPage(index: number, save = true): void {
    const clamped = Math.max(0, Math.min(index, this.partPages - 1));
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
    // The page label and the percent name the whole book. The chapter name
    // and the length of its own part sit beside them, so a reader knows both
    // where the book is and how long the part is.
    const row = this.rows[this.sectionIndex];
    const bookPage = (row?.firstPage ?? 0) + this.firstPage;
    const twoShown = this.spread && this.firstPage + 1 < this.partPages;
    this.pageLabel.textContent = this.countFinal
      ? pageLabelText({
          page: bookPage,
          count: this.totalPages,
          final: true,
          spread: twoShown,
        })
      : "";
    if (this.countFinal) {
      const percent = percentOfPage(bookPage, this.totalPages);
      this.percentLabel.textContent = `${Math.round(percent * 100)}%`;
    } else {
      this.percentLabel.textContent = "";
    }
    this.chapterNote.textContent = row
      ? `${row.title}, ${pagesWord(this.sectionPages[this.sectionIndex] ?? 1)}`
      : "";
    this.markActiveChapter();
  }

  private renderChapterList(): void {
    this.chapterList.replaceChildren();
    this.rows.forEach((row, index) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chapter-button";
      button.dataset.section = String(index);
      const number = document.createElement("span");
      number.className = "chapter-number";
      number.textContent = String(index + 1);
      const name = document.createElement("span");
      name.className = "chapter-name";
      name.textContent = row.title;
      const pages = document.createElement("span");
      pages.className = "chapter-pages";
      pages.textContent = pagesWord(row.pages);
      button.append(number, name, pages);
      button.setAttribute("aria-label", `${row.title}, ${pagesWord(row.pages)}`);
      item.append(button);
      this.chapterList.append(item);
    });
    this.markActiveChapter();
  }

  private markActiveChapter(): void {
    const buttons = this.chapterList.querySelectorAll<HTMLButtonElement>(".chapter-button");
    for (const button of buttons) {
      const active = Number(button.dataset.section) === this.sectionIndex;
      button.classList.toggle("is-active", active);
      if (active) {
        button.setAttribute("aria-current", "true");
      } else {
        button.removeAttribute("aria-current");
      }
    }
    const current = this.chapterList.querySelector<HTMLElement>(".chapter-button.is-active");
    if (current && !this.chapterPanel.hidden) {
      current.scrollIntoView({ block: "nearest" });
    }
  }

  private async turn(direction: Direction): Promise<void> {
    if (!this.book || this.animating) {
      return;
    }
    // A turn moves one spread, so two pages move together. The spread is not
    // always two pages: the last one of an odd part moves back by one.
    const here = this.pageStarts.indexOf(this.firstPage);
    const next = here + (direction === "forward" ? 1 : -1);
    if (next < 0) {
      this.goToSection(this.sectionIndex - 1, "last");
      return;
    }
    if (next >= this.pageStarts.length) {
      this.goToSection(this.sectionIndex + 1, 0);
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
    const leafIndex = Math.min(Math.max(from, target) + 1, this.partPages - 1);
    const leaf = this.createLeaf(leafIndex);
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

  /// Go to the first page of a part of the book, or to its last page.
  private goToSection(index: number, page: number | "last"): void {
    if (!this.book || index < 0 || index >= this.sections.length) {
      return;
    }
    this.showSection(index, 0, false);
    const target = page === "last" ? this.partPages - 1 : Math.min(page, this.partPages - 1);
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
    const row = this.rows[this.sectionIndex];
    const bookPage = (row?.firstPage ?? 0) + this.page;
    const place = chapterPage(this.rows, this.sectionIndex, this.page);
    const percent = percentOfPage(bookPage, this.totalPages);
    const position: ReadingPosition = { chapter: place.chapter, page: place.page, percent };
    void api.savePosition(this.bookPath, position).catch(() => undefined);
  }

  private observeResize(): void {
    if (this.resizeFrame !== null) {
      window.cancelAnimationFrame(this.resizeFrame);
    }
    this.resizeFrame = window.requestAnimationFrame(() => {
      this.resizeFrame = null;
      if (this.book) {
        this.measureBook();
      }
    });
  }

  private openPanel(panel: HTMLElement): void {
    this.chapterPanel.hidden = true;
    this.settingsPanelEl.hidden = true;
    this.urlPanel.hidden = true;
    panel.hidden = false;
    this.markActiveChapter();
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
      const index = Number(button.dataset.section);
      if (Number.isFinite(index)) {
        this.closePanels();
        // A click on a chapter lands on its first page, not near it.
        this.goToSection(index, 0);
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
