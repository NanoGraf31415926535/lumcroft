// The book view: pages, page turns, chapter list, settings and header.
//
// A book is measured once when it opens: every part of it is set in the page,
// one part after another, and the pages of each part are counted. The count of
// the whole book and the percent come from that measure, so they do not change
// while the reader turns pages. A new window size or a new type setting measures
// the book again, because the pages really are different.

import { api, errorMessage } from "./api";
import {
  blocksHaveContent,
  bookSections,
  chapterPage,
  contentsRows,
  nextChapterStep,
  pagesInBook,
  percentOfPage,
  placeOf,
} from "./contents";
import type { ContentsRow, Section } from "./contents";
import {
  isTap,
  pageAt,
  swipeTurn,
  tapZone,
} from "./feel";
import { faceOf, fontStack } from "./fonts";
import { icon, ICON_SIZE } from "./icons";
import type { IconName } from "./icons";
import {
  GUTTER,
  layoutPages,
  pageColumns,
  pagesInSpread,
  spreadOfPage,
  spreadStarts,
} from "./layout";
import { countIsFinal, pageLabelText } from "./page-count";
import { slider, textField, toast } from "./controls";
import type { SliderControl, TextFieldControl } from "./controls";
import { aiPanel } from "./ai-panel";
import type { AiPanelControl } from "./ai-panel";
import { listenPanel } from "./listen-panel";
import type { ListenPanelControl } from "./listen-panel";
import { splitSentences } from "./listen";
import { Speaker } from "./speech";
import type { SpeechState } from "./speech";
import { MOTION, liftCover, motionState, playMotion, settleCover } from "./motion";
import { speedOf, timeLeftText, wordsInDocument, wordsPerPage } from "./reading";
import { chapterElement } from "./render";
import { samePageSettings, sameSettings } from "./settings-defaults";
import { settingsPanel } from "./settings-panel";
import { starRow, starsText } from "./stars";
import type {
  Block,
  BookRating,
  Document,
  LibraryEntry,
  PageMark,
  ReadingPosition,
  ReadingSession,
  Settings,
} from "./types";

const SAVE_DELAY = 350;
/// A session ends after this long without a page turn. The idle stretch is not
/// counted as reading.
const IDLE_LIMIT = 180_000;

/// One part of a sentence in the page, so the mark can be drawn without
/// wrapping the words in new elements.
interface SpokenSegment {
  node: Text;
  start: number;
  end: number;
}

/// A sentence of the part on the screen, with the page it starts on.
interface SpokenSentence {
  text: string;
  page: number;
  segments: SpokenSegment[];
}

/// The small part of the wake lock API that the reader uses.
interface WakeLockLike {
  release(): Promise<void>;
}

/// One stretch of reading that is still open.
interface LiveSession {
  start: number;
  last: number;
  basePage: number;
  topPage: number;
}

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
  /// Open the details screen of the book that is open.
  onDetails: (entry: LibraryEntry) => void;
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

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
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
  private readonly listenPanelEl: HTMLElement;
  private readonly listenLayer: HTMLElement;
  private readonly listenButton: HTMLButtonElement;
  private readonly listenPanelControl!: ListenPanelControl;
  private readonly aiPanelEl: HTMLElement;
  private readonly aiPanelControl!: AiPanelControl;
  private readonly speaker!: Speaker;
  private readonly urlPanel: HTMLElement;
  private readonly urlField: TextFieldControl;
  private readonly refreshButton: HTMLButtonElement;
  private readonly markButton: HTMLButtonElement;
  private readonly headerCover: HTMLImageElement;
  private readonly scrubber: SliderControl;
  private readonly scrubBubble: HTMLElement;
  private readonly markList: HTMLElement;
  private readonly markCount: HTMLElement;
  private readonly endCard: HTMLElement;
  private readonly endTitle: HTMLElement;
  private readonly endLine: HTMLElement;
  private readonly headerRating: HTMLButtonElement;
  private readonly timeLeft: HTMLElement;
  private readonly endMoment: HTMLElement;
  private readonly rateStars: HTMLElement;
  private readonly rateNote: HTMLTextAreaElement;
  private readonly rateSaved: HTMLElement;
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
  // The bookmarks of this book, and the page the hand is on while the scrubber
  // is held.
  private marks: PageMark[] = [];
  private scrubbing = false;
  private coverUrl: string | null = null;
  private dragAxis: "none" | "x" = "none";
  private readonly observer: ResizeObserver;
  private readonly compact: boolean;
  private chromeTimer: number | null = null;
  private author: string | null = null;
  private notice = "";
  // The page count of the whole book is true only after the book was measured
  // with the fonts in and a page area with a size. Until then no count shows.
  private fontsReady = false;
  // True once the reader has waited as long as it will for the chosen face.
  // A face that is not kept for an offline visit never arrives, and the book
  // must still be counted with the face that is there.
  private fontWaitDone = false;
  private countFinal = false;
  private measureTimer: number | null = null;
  private settingsTimer: number | null = null;
  private measureRun = 0;
  // The book on the screen, for its details screen, and the stars and the note
  // that the shelf keeps for it.
  private entry: LibraryEntry | null = null;
  private stars = 0;
  private note = "";
  private ratingLoaded = false;
  private ratingTimer: number | null = null;
  // The place a book opens at, before its parts and pages are known. The saved
  // page counts inside a chapter, so it is put on a part after the measure.
  private pendingPlace: { chapter: number; page: number } | null = null;
  // The window size and the type settings that the last measure used. A change
  // of either one is a real change of the pages, so the book is measured again.
  private measuredKey = "";
  // The reading record: the sessions already on the shelf, the one that is
  // open, and the timer that ends it after a long stretch with no page turn.
  private priorSessions: ReadingSession[] = [];
  private liveSession: LiveSession | null = null;
  private idleTimer: number | null = null;
  private timeTimer: number | null = null;
  private bookWords = 0;
  // The sentences of the part on the screen, and the one the voice is on.
  private spoken: SpokenSentence[] = [];
  private listenIndex = 0;
  private listenState: SpeechState = "idle";
  private wakeLock: WakeLockLike | null = null;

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
        <img class="header-cover" alt="" hidden>
        <div class="titles">
          <span class="book-title"></span>
          <span class="chapter-title"></span>
          <span class="book-meta" hidden></span>
        </div>
        <div class="header-actions">
          <button class="chrome-button header-rating" type="button" data-action="rate" hidden>4.5</button>
          <button class="chrome-button mark-button" type="button" data-action="bookmark" aria-pressed="false">Bookmark</button>
          <button class="chrome-button" type="button" data-action="web">Website</button>
          <button class="chrome-button" type="button" data-action="refresh" hidden>Refresh</button>
          <button class="chrome-button" type="button" data-action="contents">Contents</button>
          <button class="chrome-button listen-button" type="button" data-action="listen">Listen</button>
          <button class="chrome-button" type="button" data-action="ai">Ask AI</button>
          <button class="chrome-button" type="button" data-action="settings">Type</button>
        </div>
      </header>
      <main class="stage">
        <div class="book">
          <div class="page-window"><div class="listen-layer" aria-hidden="true"></div><div class="flow"></div></div>
        </div>
        <div class="book-end" hidden>
          <p class="book-end-kicker">The end</p>
          <div class="book-end-mark"></div>
          <h2 class="book-end-title"></h2>
          <p class="book-end-line"></p>
          <p class="book-end-moment"></p>
          <div class="book-end-actions">
            <button class="primary-button" type="button" data-action="again">Read again</button>
            <button class="chrome-button" type="button" data-action="library">Back to the library</button>
          </div>
        </div>
      </main>
      <footer class="book-footer">
        <div class="scrubber">
          <span class="scrubber-bubble" hidden></span>
        </div>
        <div class="footer-row">
          <span class="page-label"></span>
          <div class="footer-actions">
            <span class="chapter-note"></span>
            <span class="time-left"></span>
            <span class="percent-label"></span>
            <button class="chrome-button footer-next" type="button" data-action="next" hidden>Next chapter</button>
          </div>
        </div>
      </footer>
      <aside class="panel chapter-panel" hidden>
        <div class="panel-head">
          <h2>Contents</h2>
          <button class="chrome-button" type="button" data-action="close-panel">Close</button>
        </div>
        <div class="panel-rate">
          <div class="rate-head">
            <p class="panel-rate-title">Your rating</p>
            <button class="chrome-button" type="button" data-action="details">Book details</button>
          </div>
          <div class="rate-stars"></div>
          <textarea class="rate-note" rows="2" maxlength="500" placeholder="A note for yourself" aria-label="Your note about this book"></textarea>
          <p class="rate-saved"></p>
        </div>
        <div class="panel-tabs" role="tablist">
          <button class="panel-tab is-active" type="button" role="tab" data-tab="chapters" aria-selected="true">Chapters</button>
          <button class="panel-tab" type="button" role="tab" data-tab="marks" aria-selected="false">Marks<span class="mark-count"></span></button>
        </div>
        <ol class="chapter-list"></ol>
        <ul class="mark-list" hidden></ul>
      </aside>
      <aside class="panel type-panel" hidden>
        <div class="panel-head">
          <h2>Type</h2>
          <button class="chrome-button" type="button" data-action="close-panel">Close</button>
        </div>
        <div class="panel-body"></div>
      </aside>
      <aside class="panel listen-panel" hidden>
        <div class="panel-head">
          <h2>Listen</h2>
          <button class="chrome-button" type="button" data-action="close-panel">Close</button>
        </div>
        <div class="panel-body"></div>
      </aside>
      <aside class="panel ai-panel" hidden>
        <div class="panel-head">
          <h2>Ask the AI</h2>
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
      ["bookmark", "bookmark"],
      ["web", "globe"],
      ["refresh", "refresh"],
      ["contents", "read"],
      ["listen", "listen"],
      ["ai", "search"],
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
    this.listenButton = must<HTMLButtonElement>(this.element, '[data-action="listen"]');

    this.stage = must(this.element, ".stage");
    this.bookEl = must(this.element, ".book");
    this.flow = must(this.element, ".flow");
    this.bookTitle = must(this.element, ".book-title");
    this.chapterTitle = must(this.element, ".chapter-title");
    this.bookMeta = must(this.element, ".book-meta");
    this.pageLabel = must(this.element, ".page-label");
    this.chapterNote = must(this.element, ".chapter-note");
    this.timeLeft = must(this.element, ".time-left");
    this.endMoment = must(this.element, ".book-end-moment");
    this.percentLabel = must(this.element, ".percent-label");
    this.nextButton = must<HTMLButtonElement>(this.element, ".footer-next");
    this.nextButton.prepend(icon("forward", { size: ICON_SIZE.inline }));
    this.chapterPanel = must(this.element, ".chapter-panel");
    this.chapterList = must(this.element, ".chapter-list");
    this.settingsPanelEl = must(this.element, ".type-panel");
    this.listenPanelEl = must(this.element, ".listen-panel");
    this.listenLayer = must(this.element, ".listen-layer");
    this.urlPanel = must(this.element, ".url-panel");
    this.urlField = textField({
      label: "Web address",
      type: "url",
      placeholder: "https://example.com/article",
    });
    must(this.element, ".url-form").prepend(this.urlField.element);
    this.refreshButton = must<HTMLButtonElement>(this.element, '[data-action="refresh"]');
    this.markButton = must<HTMLButtonElement>(this.element, '[data-action="bookmark"]');
    this.headerCover = must<HTMLImageElement>(this.element, ".header-cover");
    this.scrubber = slider({
      label: "Page in the book",
      value: 0,
      min: 0,
      max: 1,
      step: 1,
      className: "is-line",
      onInput: (value) => this.scrubPreview(value),
      onCommit: (value, pointer) => this.scrubCommit(value, pointer),
      onBlur: () => this.scrubBlur(),
    });
    must(this.element, ".scrubber").prepend(this.scrubber.element);
    this.scrubBubble = must(this.element, ".scrubber-bubble");
    this.markList = must(this.element, ".mark-list");
    this.markCount = must(this.element, ".mark-count");
    this.endCard = must(this.element, ".book-end");
    this.endTitle = must(this.element, ".book-end-title");
    this.endLine = must(this.element, ".book-end-line");
    this.headerRating = must<HTMLButtonElement>(this.element, '[data-action="rate"]');
    this.rateStars = must(this.element, ".rate-stars");
    this.rateNote = must<HTMLTextAreaElement>(this.element, ".rate-note");
    this.rateSaved = must(this.element, ".rate-saved");
    const ratingNumber = document.createElement("span");
    ratingNumber.className = "rating-number";
    this.headerRating.replaceChildren(icon("star", { size: ICON_SIZE.inline }), ratingNumber);
    this.headerRating.addEventListener("click", () => this.openRate());
    this.rateNote.addEventListener("input", () => {
      this.note = this.rateNote.value;
      this.scheduleRating();
    });
    this.rateNote.addEventListener("blur", () => this.flushRating());
    this.paintRating();

    must<HTMLElement>(this.settingsPanelEl, ".panel-body").append(
      settingsPanel(this.settings, (next) => {
        this.setSettings(next);
        this.handlers.onSettings(next);
      }),
    );

    this.speaker = new Speaker(
      {
        voice: this.settings.voice,
        rate: this.settings.voice_speed,
        pitch: this.settings.voice_pitch,
      },
      {
        onVoices: (voices, _engine, notice) => {
          this.listenPanelControl.setVoices(voices, this.speaker.voiceId);
          this.listenPanelControl.setNotice(notice);
        },
        onState: (state) => this.onSpeechState(state),
        onSentence: (index) => this.onSpeechSentence(index),
        onSeek: (index) => this.onSpeechSeek(index),
        onEnd: () => this.listenPanelControl.setNotice("End of chapter."),
        onNotice: (text) => this.listenPanelControl.setNotice(text),
      },
    );
    this.listenPanelControl = listenPanel({
      settings: this.settings,
      onPlay: () => {
        if (this.speaker.engine === "none") {
          this.speaker.play();
          return;
        }
        if (this.spoken.length === 0) {
          this.listenPanelControl.setNotice("No words to read here.");
          return;
        }
        this.speaker.play();
      },
      onPause: () => this.speaker.pause(),
      onVoice: (id) => {
        this.saveListenSettings({ voice: id });
        this.speaker.setVoice(id);
      },
      onRate: (rate) => {
        this.saveListenSettings({ voice_speed: rate });
        this.speaker.setRate(rate);
      },
      onPitch: (pitch) => {
        this.saveListenSettings({ voice_pitch: pitch });
        this.speaker.setPitch(pitch);
      },
      onBack: () => this.speaker.rewind(10),
      onForward: () => this.speaker.forward(10),
      onReplay: () => this.speaker.replayPage(this.firstPage),
      onPrevious: () => this.listenChapter(-1),
      onNext: () => this.listenChapter(1),
      onSeek: (index) => this.speaker.seek(index, this.listenState !== "paused"),
    });
    this.aiPanelEl = must(this.element, ".ai-panel");
    this.aiPanelControl = aiPanel({
      context: () => this.aiContext(),
      readSoFar: () => this.aiReadSoFar(),
      chapters: () => this.aiChapterHints(),
      selection: () => this.aiSelection(),
      goTo: (chapter, quote, query) => this.aiGoTo(chapter, quote, query),
    });
    must<HTMLElement>(this.aiPanelEl, ".panel-body").append(this.aiPanelControl.element);
    document.addEventListener("selectionchange", () => {
      if (!this.aiPanelEl.hidden) {
        this.aiPanelControl.refreshSelection();
      }
    });
    must<HTMLElement>(this.listenPanelEl, ".panel-body").append(
      this.listenPanelControl.element,
    );
    this.listenPanelControl.setRate(this.settings.voice_speed);
    this.listenPanelControl.setPitch(this.settings.voice_pitch);
    this.listenPanelControl.setProgress(0, 0);
    this.paintListenButton();
    void this.speaker.loadVoices();

    this.applySettings();
    this.bindEvents();
    document.addEventListener("visibilitychange", this.onVisibility);

    this.observer = new ResizeObserver(() => this.observeResize());
    // A change of the page area changes the pages. The flow itself is not
    // watched: it grows and shrinks while the book is measured, and watching it
    // would measure the book again for no reason.
    this.observer.observe(this.stage);
    // A face that arrives after the measure changes the text under the count.
    // The next measure uses it, and the old count is never shown as final.
    window.document.fonts.addEventListener("loadingdone", this.onFontsLoaded);
  }

  /** Open a book at the position the reader stopped last time. */
  open(entry: LibraryEntry, book: Document): void {
    // A web book can replace the book in this view. Close the old session
    // before the new book starts its own record.
    this.stopListening();
    this.listenPanelControl.setNotice(null);
    this.finishSession();
    this.priorSessions = [];
    this.bookWords = wordsInDocument(book);
    this.setNext(null);
    this.bookPath = entry.path;
    this.book = book;
    this.bookTitle.textContent = entry.title;
    this.webUrl = entry.path.startsWith("http") ? entry.path : null;
    this.author = entry.author ?? null;
    this.refreshButton.hidden = this.webUrl === null;
    this.showMeta();
    this.coverUrl = entry.cover
      ? `data:${entry.cover.media_type};base64,${entry.cover.data_base64}`
      : null;
    if (this.coverUrl) {
      this.headerCover.src = this.coverUrl;
    } else {
      this.headerCover.removeAttribute("src");
    }
    this.closeEnd();
    this.selectTab("chapters");
    this.marks = [];
    this.renderMarkList();
    void this.loadMarks();
    this.loadReadingRecord();

    this.entry = entry;
    this.fontWaitDone = false;
    this.stars = entry.rating ?? 0;
    this.note = "";
    this.ratingLoaded = false;
    this.rateNote.value = "";
    this.rateSaved.textContent = "";
    this.paintRating();
    this.loadRating();

    const wanted = Number.isFinite(entry.position.chapter) ? entry.position.chapter : 0;
    const page = Number.isFinite(entry.position.page) ? entry.position.page : 0;
    this.startAt(wanted, page);
  }

  /** The page count of the whole book, and whether the measure is final. */
  pageCount(): { pages: number; final: boolean } {
    // A book that is not measured has no page count yet. The one page for each
    // part is a place to draw the text, not a page count. A caller that sees
    // `final` false must not show a number.
    return this.countFinal
      ? { pages: this.totalPages, final: true }
      : { pages: 0, final: false };
  }

  /// Ask the shelf for the stars and the note of this book.
  private loadRating(): void {
    const path = this.bookPath;
    if (!path) {
      return;
    }
    void api
      .bookRating(path)
      .then((rating) => {
        if (this.bookPath !== path) {
          return;
        }
        this.stars = rating?.stars ?? 0;
        this.note = rating?.note ?? "";
        this.rateNote.value = this.note;
        this.ratingLoaded = true;
        this.paintRating();
      })
      .catch(() => undefined);
  }

  /// Draw the stars in the panel and the mark in the header.
  private paintRating(animate = false): void {
    this.rateStars.replaceChildren(
      starRow({
        value: this.stars,
        size: 20,
        label: "Your rating",
        animate,
        onChange: (value) => {
          this.stars = value;
          this.rateSaved.textContent = "";
          this.paintRating(true);
          void this.saveRating();
        },
      }),
    );
    this.headerRating.hidden = this.stars <= 0;
    const number = this.headerRating.querySelector(".rating-number");
    if (number) {
      number.textContent = starsText(this.stars);
    }
    this.headerRating.setAttribute(
      "aria-label",
      this.stars > 0
        ? `Your rating: ${starsText(this.stars)} of 5. Open the contents to change it.`
        : "Rate this book",
    );
  }

  /// Keep a note that the reader is still typing once the hand rests.
  private scheduleRating(): void {
    if (this.ratingTimer !== null) {
      window.clearTimeout(this.ratingTimer);
    }
    this.ratingTimer = window.setTimeout(() => {
      this.ratingTimer = null;
      void this.saveRating();
    }, 700);
  }

  /// Save a note that is still waiting. Nothing is written when there is none.
  private flushRating(): void {
    if (this.ratingTimer === null) {
      return;
    }
    window.clearTimeout(this.ratingTimer);
    this.ratingTimer = null;
    if (this.ratingLoaded) {
      void this.saveRating();
    }
  }

  /// Keep the stars and the note on the shelf, and say so in the panel.
  private async saveRating(): Promise<void> {
    const path = this.bookPath;
    if (!path) {
      return;
    }
    try {
      const saved: BookRating | null = await api.setBookRating(path, this.stars, this.note);
      if (this.bookPath !== path) {
        return;
      }
      const savedStars = saved?.stars ?? 0;
      const changed = savedStars !== this.stars;
      this.stars = savedStars;
      this.note = saved?.note ?? "";
      if (document.activeElement !== this.rateNote) {
        this.rateNote.value = this.note;
      }
      this.ratingLoaded = true;
      // A value the shelf kept as it was leaves the fill animation alone.
      if (changed) {
        this.paintRating();
      }
      this.rateSaved.textContent = saved ? "Saved" : "Rating cleared";
      window.setTimeout(() => {
        if (this.rateSaved.textContent === "Saved" || this.rateSaved.textContent === "Rating cleared") {
          this.rateSaved.textContent = "";
        }
      }, 1600);
    } catch (error) {
      this.rateSaved.textContent = errorMessage(error);
    }
  }

  /// Open the contents at the rating, from the stars in the header.
  private openRate(): void {
    this.openPanel(this.chapterPanel);
    this.selectTab("chapters");
    this.rateStars.scrollIntoView({ block: "nearest" });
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

  /** Keep the way on after the last saved chapter of a web book. */
  setNext(url: string | null): void {
    this.nextUrl = url;
    // The button also needs a next chapter in the book itself, so the reader
    // decides in `updateChrome` whether it is shown.
    if (this.book) {
      this.updateChrome();
    }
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
    // The placeholders are not a page count. Until the new text is measured
    // the reader says that it is counting pages.
    this.totalPages = 0;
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
    this.speaker.destroy();
    this.releaseWakeLock();
    this.clearListenMark();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("keydown", this.onKeyDown);
    window.document.fonts.removeEventListener("loadingdone", this.onFontsLoaded);
    this.observer.disconnect();
    this.clearChromeTimer();
    if (this.measureTimer !== null) {
      window.clearTimeout(this.measureTimer);
      this.measureTimer = null;
    }
    this.flushRating();
    if (this.settingsTimer !== null) {
      window.clearTimeout(this.settingsTimer);
      this.settingsTimer = null;
    }
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
    }
    this.finishSession();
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
    const pageChanged = !samePageSettings(next, this.settings);
    this.settings = next;
    if (!pageChanged) {
      // A voice, speed or pitch change does not move a word, so the book is
      // not measured again.
      this.listenPanelControl.setRate(next.voice_speed);
      this.listenPanelControl.setPitch(next.voice_pitch);
      this.listenPanelControl.setVoice(next.voice);
      this.speaker.setVoice(next.voice);
      this.speaker.setRate(next.voice_speed);
      this.speaker.setPitch(next.voice_pitch);
      return;
    }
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
    // One placeholder page for each part places the saved chapter. It is not
    // the page count of the book, so the count waits for the measure.
    this.totalPages = 0;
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
    if (!part || !blocksHaveContent(part.blocks)) {
      // Never show a blank sheet: a part with no words says so. An empty
      // wrapper is not text, even when the part has a block for it.
      const note = document.createElement("p");
      note.className = "flow-note";
      note.textContent = "This part of the book has no text to show.";
      this.flow.replaceChildren(note);
    } else {
      this.flow.replaceChildren(chapterElement(part, false));
    }
    // A chapter that does not start the book gets a quiet rule above its name.
    const section = this.sections[index];
    if (section && section.start === 0 && index > 0) {
      this.flow.querySelector(".chapter-heading")?.classList.add("has-break");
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
    // One page is shown alone. Two pages side by side would put a blank page
    // next to a part that has only one page, such as a cover or a short part.
    const shown = pagesInSpread(count, this.spread);
    this.bookEl.dataset.pages = String(shown);
    this.pageStarts = spreadStarts(count, shown);
    this.showPage(Math.min(Math.max(page, 0), count - 1), save);
    this.collectSentences();
    this.paintListenMark();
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
    if (this.listenState !== "idle") {
      this.stopListening();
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
    if (!this.fontsReady || (!this.faceIsReady() && !this.fontWaitDone)) {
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
      // The paint asks for every face that this part uses. The count of a part
      // that is laid out while a face is still loading is a count of the
      // fallback, so wait for the faces before the columns are measured.
      await window.document.fonts.ready;
      if (run !== this.measureRun || !this.book) {
        return;
      }
      if (!this.faceIsReady() && !this.fontWaitDone) {
        this.countFinal = false;
        this.flow.style.visibility = "hidden";
        this.watchFonts();
        return;
      }
      const found = this.measureFlow();
      columns.push(found);
      counts.push(found.length);
    }

    const fontsSettled = window.document.fonts.status === "loaded";
    if (!fontsSettled) {
      this.countFinal = false;
      this.flow.style.visibility = "hidden";
      this.watchFonts();
      return;
    }
    this.sectionColumns = columns;
    this.sectionPages = counts;
    this.totalPages = pagesInBook(counts);
    this.rows = contentsRows(this.book, this.sections, counts);
    this.countFinal = countIsFinal(
      this.fontsReady,
      this.stage.clientWidth,
      this.stage.clientHeight,
      fontsSettled,
    );
    this.measuredKey = key;
    this.renderChapterList();
    this.renderMarkList();
    const wanted = this.pendingPlace;
    this.pendingPlace = null;
    const back = wanted
      ? placeOf(this.rows, wanted.chapter, wanted.page)
      : this.placeFromFraction(place);
    this.flow.style.visibility = "";
    this.showSection(back.section, back.page, false);
    // The measure is not a page turn, so it neither starts a session nor
    // counts as one. The place is still kept.
    this.showPage(this.page, false);
    this.scheduleSave();
    settleCover(
      this.bookPath,
      this.headerCover.hidden ? null : this.headerCover,
    );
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
    const ready = Promise.all([load, window.document.fonts.ready]).catch(() => undefined);
    // A face that never arrives, such as one that a browser did not keep for
    // an offline visit, must not stop the count for good. After a moment the
    // pages are measured with the face that is there. A face that arrives
    // later asks for another measure, so nothing is counted for good.
    void Promise.race([ready, wait(4000)]).then(() => {
      this.fontWaitDone = true;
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
    await Promise.all(images.map((image) => this.settleImage(image)));
  }

  /// Wait for one picture, but never for long.
  ///
  /// A picture far to the right of the flow is outside the window, so a
  /// browser that loads pictures lazily keeps it pending. The measure would
  /// then wait for a picture that never arrives, and the count would never
  /// finish. The picture is asked for now, and a slow or broken one is left
  /// out after a moment, so the count always comes.
  private settleImage(image: HTMLImageElement): Promise<void> {
    if (image.loading === "lazy") {
      image.loading = "eager";
    }
    const decoded =
      typeof image.decode === "function"
        ? image.decode().catch(() => undefined)
        : Promise.resolve(undefined);
    return Promise.race([decoded, wait(2500)]).then(() => undefined);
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
   * there, and the block fragments are the second opinion. A column with no
   * text and no picture is not a page, whatever the width of the flow says.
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

    // A column without text or a picture is not a page. The flow is as wide as
    // the whole window, so its width says nothing about the pages of a short
    // part: counting it would put a blank page beside the text.
    return pageColumns([...text, ...blocks], columns);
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
    this.closeEnd();
    this.updateChrome();
    this.paintListenMark();
    if (save) {
      this.scheduleSave();
      this.scheduleChromeHide();
      this.noteReading();
    }
  }

  private updateChrome(): void {
    // The page label and the percent name the whole book. The chapter name
    // and the length of its own part sit beside them, so a reader knows both
    // where the book is and how long the part is.
    const row = this.rows[this.sectionIndex];
    const bookPage = (row?.firstPage ?? 0) + this.firstPage;
    const twoShown =
      this.spread && this.firstPage + 1 < this.partPages;
    const label = pageLabelText({
      page: bookPage,
      count: this.totalPages,
      final: this.countFinal,
      spread: twoShown,
    });
    this.pageLabel.textContent = label;
    if (this.countFinal) {
      const percent = percentOfPage(bookPage, this.totalPages);
      this.percentLabel.textContent = `${Math.round(percent * 100)}%`;
    } else {
      this.percentLabel.textContent = "";
    }
    // The pages of a part are known only after the measure. Before that the
    // footer names the part without a number that is not measured yet.
    this.chapterNote.textContent = !row
      ? ""
      : this.countFinal
        ? `${row.title}, ${pagesWord(this.sectionPages[this.sectionIndex] ?? 1)}`
        : row.title;
    this.markActiveChapter();

    // The scrubber holds the whole book. It follows the page unless a hand is
    // on it, so a drag is never pulled away.
    const max = Math.max(1, this.totalPages - 1);
    this.scrubber.setMax(max);
    this.scrubber.setDisabled(!this.countFinal);
    if (!this.scrubbing) {
      this.scrubber.set(Math.max(0, Math.min(bookPage, max)));
    }
    this.scrubber.setValueText(this.countFinal ? label : "The page count is not ready");
    this.paintTimeLeft(bookPage, twoShown ? 2 : 1);

    // A web book shows the way on when there is a next part in this book, or a
    // saved address after its last chapter. A chapter that is in the list must
    // be opened from the list, not fetched again from the site.
    if (this.book) {
      const more =
        this.webUrl !== null &&
        (this.sectionIndex + 1 < this.sections.length || this.nextUrl !== null);
      this.nextButton.hidden = !more;
    }

    // The mark of this page, and the cover at the start of the book.
    const here = this.markHere();
    this.markButton.setAttribute("aria-pressed", String(Boolean(here)));
    this.markButton.classList.toggle("is-marked", Boolean(here));
    this.headerCover.hidden = this.coverUrl === null || bookPage > 0;
    for (const button of this.markList.querySelectorAll<HTMLElement>(".mark-jump")) {
      const active =
        Number(button.dataset.section) === this.sectionIndex &&
        Number(button.dataset.page) === this.page;
      button.classList.toggle("is-active", active);
    }
    this.paintListenButton();
  }

  /// The bookmark on the page that is open, when there is one.
  private markHere(): PageMark | undefined {
    return this.marks.find(
      (mark) => mark.section === this.sectionIndex && mark.page === this.page,
    );
  }

  /// The page of the whole book that a bookmark names.
  private bookPageOf(mark: PageMark): number {
    return (this.rows[mark.section]?.firstPage ?? 0) + mark.page + 1;
  }

  private async loadMarks(): Promise<void> {
    if (!this.bookPath) {
      return;
    }
    try {
      this.marks = await api.bookmarks(this.bookPath);
    } catch {
      this.marks = [];
    }
    this.renderMarkList();
    this.updateChrome();
  }

  /// Add the mark of this page, or take it away. One press, one mark.
  private async toggleMark(): Promise<void> {
    if (!this.bookPath) {
      return;
    }
    const here = this.markHere();
    try {
      if (here) {
        await api.removeBookmark(here.id);
        this.marks = this.marks.filter((mark) => mark.id !== here.id);
        toast("Bookmark removed.");
      } else {
        const title = this.rows[this.sectionIndex]?.title ?? this.bookTitle.textContent ?? "";
        const mark = await api.addBookmark(
          this.bookPath,
          this.sectionIndex,
          this.page,
          title,
        );
        this.marks = [...this.marks.filter((known) => known.id !== mark.id), mark];
        toast("Bookmark kept on this page.");
      }
    } catch {
      // A mark that cannot be kept never stops the reader from reading.
    }
    this.renderMarkList();
    this.updateChrome();
  }

  private renderMarkList(): void {
    this.markList.replaceChildren();
    const sorted = [...this.marks].sort(
      (first, second) => first.section - second.section || first.page - second.page,
    );
    this.markCount.textContent = sorted.length > 0 ? String(sorted.length) : "";
    if (sorted.length === 0) {
      const empty = document.createElement("li");
      empty.className = "mark-empty";
      empty.textContent = "No marks yet. Press B on a page to keep it.";
      this.markList.append(empty);
      return;
    }
    for (const mark of sorted) {
      const item = document.createElement("li");
      item.className = "mark-row";
      const jump = document.createElement("button");
      jump.type = "button";
      jump.className = "mark-jump";
      jump.dataset.section = String(mark.section);
      jump.dataset.page = String(mark.page);
      const name = document.createElement("span");
      name.className = "mark-name";
      name.textContent =
        mark.label || this.rows[mark.section]?.title || `Chapter ${mark.section + 1}`;
      const page = document.createElement("span");
      page.className = "mark-page";
      page.textContent = `Page ${this.bookPageOf(mark)}`;
      jump.append(name, page);
      jump.setAttribute("aria-label", `${name.textContent}, ${page.textContent}`);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "mark-remove";
      remove.dataset.id = mark.id;
      remove.setAttribute("aria-label", `Remove the bookmark at ${page.textContent}`);
      remove.append(icon("close", { size: ICON_SIZE.inline }));
      item.append(jump, remove);
      this.markList.append(item);
    }
  }

  private selectTab(tab: "chapters" | "marks"): void {
    const showMarks = tab === "marks";
    for (const button of this.element.querySelectorAll<HTMLButtonElement>(".panel-tab")) {
      const on = button.dataset.tab === tab;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-selected", String(on));
    }
    this.chapterList.hidden = showMarks;
    this.markList.hidden = !showMarks;
  }

  /// The gentle last page: what the book was, and the way out.
  private openEnd(): void {
    if (!this.book) {
      return;
    }
    this.stopListening();
    const title = this.book.metadata.title ?? this.bookTitle.textContent ?? "";
    const chapters = this.rows.length;
    this.endTitle.textContent = title;
    this.endLine.textContent = `${pagesWord(this.totalPages)}, ${chapters} ${
      chapters === 1 ? "chapter" : "chapters"
    }.`;
    const minutes = this.liveSession
      ? Math.max(0, Math.round((Date.now() - this.liveSession.start) / 60_000))
      : 0;
    this.endMoment.textContent =
      minutes >= 1
        ? `You read for ${minutes} ${minutes === 1 ? "minute" : "minutes"} in this sitting.`
        : "You reached the last page.";
    this.endCard.hidden = false;
    this.showChrome();
  }

  private closeEnd(): void {
    this.endCard.hidden = true;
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
    this.closeEnd();
    // A turn moves one spread, so two pages move together. The spread is not
    // always two pages: the last one of an odd part moves back by one.
    const here = this.pageStarts.indexOf(this.firstPage);
    const next = here + (direction === "forward" ? 1 : -1);
    if (next < 0) {
      if (this.sectionIndex === 0) {
        this.showPage(0);
        return;
      }
      await this.sectionTurn(this.sectionIndex - 1, "last");
      return;
    }
    if (next >= this.pageStarts.length) {
      if (this.sectionIndex >= this.sections.length - 1) {
        this.openEnd();
        return;
      }
      await this.sectionTurn(this.sectionIndex + 1, 0);
      return;
    }
    const target = this.pageStarts[next] ?? 0;

    const duration = this.turnTime();
    if (this.settings.turn === "fade" || motionState() === "fade") {
      await this.fadePage(target);
      return;
    }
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
    // The named page turn: one leaf, both leaves of a spread, 320 ms, soft
    // gutter shadow. Only transform and opacity move.
    playMotion(leaf, "page-turn");
    if (this.pagesOnScreen() === 2) {
      leaf.setAttribute("data-spread", "two");
    }
    // Read the first frame, so the browser has a start value to animate from.
    void leaf.offsetWidth;

    const shade = leaf.querySelector<HTMLElement>(".leaf-shade");
    const durationText = `${MOTION.pageTurn.duration}ms`;
    leaf.style.transition = `transform ${durationText} ${MOTION.pageTurn.easing}`;

    if (direction === "forward") {
      this.showPage(target);
      leaf.style.transform = "rotateY(-168deg)";
    } else {
      leaf.style.transform = "rotateY(-168deg)";
      void leaf.offsetWidth;
      leaf.style.transform = "rotateY(0deg)";
    }
    if (shade) {
      shade.style.transition = `opacity ${durationText} ${MOTION.pageTurn.easing}`;
      shade.style.opacity = direction === "forward" ? "0.45" : "0";
    }

    await new Promise<void>((resolve) => {
      const finish = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      const timeout = window.setTimeout(finish, MOTION.pageTurn.duration + 20);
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

  /// The next chapter of the list, or the way on after a web book.
  private nextChapter(): void {
    this.stopListening();
    const step = nextChapterStep(this.rows, this.sectionIndex, this.nextUrl !== null);
    if (!step) {
      return;
    }
    if (step.kind === "section") {
      this.goToSection(step.section, 0);
      return;
    }
    if (this.nextUrl) {
      this.handlers.onNext?.(this.nextUrl);
    }
  }

  /// Go to the first page of a part of the book, or to its last page.
  private goToSection(index: number, page: number | "last"): void {
    if (!this.book || index < 0 || index >= this.sections.length) {
      return;
    }
    this.closeEnd();
    this.showSection(index, 0, false);
    const target = page === "last" ? this.partPages - 1 : Math.min(page, this.partPages - 1);
    this.showPage(target);
    if (!this.settings.reduced_motion) {
      playMotion(this.flow, "chapter-jump");
      playMotion(this.chapterList, "chapter-jump");
    }
  }

  /// The length of one page turn, in milliseconds. Zero shows the page at once.
  private turnTime(): number {
    if (this.settings.turn === "off") {
      return 0;
    }
    if (this.settings.reduced_motion || motionState() === "fade") {
      return 0;
    }
    // One page turn length for every book: 320 ms.
    return MOTION.pageTurn.duration;
  }

  /// A copy of the page on the screen, laid over the book, so a change of the
  /// page can happen under it. It fades away when the new page is in place.
  private createVeil(): HTMLElement {
    const veil = document.createElement("div");
    veil.className = "page-veil";
    veil.append(this.flow.cloneNode(true));
    return veil;
  }

  private async fadePage(target: number): Promise<void> {
    this.animating = true;
    const veil = this.createVeil();
    this.bookEl.append(veil);
    // Read the first frame, so the veil starts at full paper.
    void veil.offsetWidth;
    this.showPage(target);
    this.playSound();
    veil.style.transition = `opacity ${MOTION.enter.duration}ms ${MOTION.enter.easing}`;
    veil.style.opacity = "0";
    await wait(MOTION.enter.duration + 30);
    veil.remove();
    this.animating = false;
  }

  /// A change of part: the old page fades under the new one, or changes at once.
  private async sectionTurn(index: number, page: number | "last"): Promise<void> {
    const duration = this.turnTime();
    if (duration === 0) {
      this.goToSection(index, page);
      this.playSound();
      return;
    }
    this.animating = true;
    const veil = this.createVeil();
    this.bookEl.append(veil);
    void veil.offsetWidth;
    this.goToSection(index, page);
    this.playSound();
    veil.style.transition = `opacity ${MOTION.enter.duration}ms ${MOTION.enter.easing}`;
    veil.style.opacity = "0";
    await wait(MOTION.enter.duration + 30);
    veil.remove();
    this.animating = false;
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

  /// Ask the shelf for this book's sessions, so the pace is the reader's own
  /// from the first page of this visit.
  private loadReadingRecord(): void {
    const path = this.bookPath;
    if (!path) {
      return;
    }
    void api
      .readingSessions()
      .then((sessions) => {
        if (this.bookPath !== path) {
          return;
        }
        this.priorSessions = sessions.filter((session) => session.path === path);
        this.paintTimeLeft(this.bookPageNow(), this.pagesOnScreen());
      })
      .catch(() => undefined);
  }

  /// The page of the whole book that is open.
  private bookPageNow(): number {
    return (this.rows[this.sectionIndex]?.firstPage ?? 0) + this.firstPage;
  }

  private pagesOnScreen(): number {
    return this.bookEl.dataset.pages === "2" ? 2 : 1;
  }

  /// Start or continue a session after a page turn.
  ///
  /// A session starts on the first move, not when the book opens, so a book
  /// left open on one page does not become a long stretch of reading.
  private noteReading(): void {
    if (!this.book || !this.countFinal) {
      return;
    }
    const now = Date.now();
    const page = this.bookPageNow();
    if (!this.liveSession) {
      this.liveSession = { start: now, last: now, basePage: page, topPage: page };
      // The pace is known after a few seconds even if the reader stays on one
      // page. A quiet clock keeps the time left in step.
      if (this.timeTimer === null) {
        this.timeTimer = window.setInterval(() => {
          if (this.liveSession) {
            this.refreshTimeLeft();
          }
        }, 5000);
      }
    } else {
      this.liveSession.last = now;
      this.liveSession.topPage = Math.max(this.liveSession.topPage, page);
    }
    this.restartIdleTimer();
    this.refreshTimeLeft();
  }

  private restartIdleTimer(): void {
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
    }
    const session = this.liveSession;
    if (!session) {
      this.idleTimer = null;
      return;
    }
    this.idleTimer = window.setTimeout(() => {
      this.idleTimer = null;
      // The stretch after the last page turn is idle. End the session there
      // and do not count it as reading.
      this.finishSession(session.last);
    }, IDLE_LIMIT);
  }

  /// Close the open session and keep it on the shelf.
  ///
  /// A close before the idle limit counts until the close. A session ended by
  /// the timer counts only to its last page turn.
  private finishSession(end: number = Date.now()): void {
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.timeTimer !== null) {
      window.clearInterval(this.timeTimer);
      this.timeTimer = null;
    }
    const session = this.liveSession;
    if (!session) {
      return;
    }
    this.liveSession = null;
    const start = Math.floor(session.start / 1000);
    const last = Math.floor(Math.min(end, Date.now()) / 1000);
    // A turn is a moment of reading, so a session that ends on the same
    // second still keeps one second. The stretch after the last turn is not
    // counted at all.
    const stop = Math.max(start + 1, last);
    const pages = Math.max(0, session.topPage - session.basePage + this.pagesOnScreen());
    const seconds = stop - start;
    if (!this.bookPath || pages <= 0 || seconds < 1) {
      return;
    }
    const wordCount = Math.round(pages * wordsPerPage(this.bookWords, this.totalPages));
    const local: ReadingSession = {
      id: `local-${session.start}`,
      path: this.bookPath,
      title: this.bookTitle.textContent ?? this.bookPath,
      start,
      end: stop,
      pages,
      words: wordCount,
    };
    // The pace of this visit is known at once, even before the shelf answers.
    this.priorSessions = [...this.priorSessions, local];
    this.refreshTimeLeft();
    const path = this.bookPath;
    void api
      .saveReadingSession(path, start, stop, pages, wordCount)
      .then((saved) => {
        this.priorSessions = this.priorSessions.map((known) =>
          known.id === local.id ? saved : known,
        );
      })
      .catch(() => undefined);
  }

  /// Draw the time left in this chapter and in the book.
  private paintTimeLeft(bookPage: number, shown: number): void {
    if (!this.countFinal || this.totalPages <= 0) {
      this.timeLeft.textContent = "Time left after the book is counted";
      return;
    }
    const speed = speedOf(
      this.liveSession
        ? [
            ...this.priorSessions,
            {
              id: "current",
              path: this.bookPath,
              title: this.bookTitle.textContent ?? "",
              start: Math.floor(this.liveSession.start / 1000),
              end: Math.floor(Date.now() / 1000),
              pages: Math.max(
                1,
                this.liveSession.topPage - this.liveSession.basePage + this.pagesOnScreen(),
              ),
              words: 0,
            },
          ]
        : this.priorSessions,
    );
    if (!speed) {
      this.timeLeft.textContent = "Time left after your first session";
      return;
    }
    const bookLeft = Math.max(0, this.totalPages - bookPage - shown);
    const chapterLeft = Math.max(0, this.partPages - this.firstPage - shown);
    if (bookLeft <= 0) {
      this.timeLeft.textContent = "The last page";
      return;
    }
    const whole = timeLeftText(bookLeft, speed);
    const part = timeLeftText(chapterLeft, speed);
    if (!whole) {
      this.timeLeft.textContent = "Time left after your first session";
      return;
    }
    const chapterText = part ? `${part.text} in this chapter, ` : "";
    this.timeLeft.textContent = `${chapterText}${whole.text} in the book${
      speed.estimate ? " (estimate)" : ""
    }`;
  }

  private refreshTimeLeft(): void {
    this.paintTimeLeft(this.bookPageNow(), this.pagesOnScreen());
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
    // Before the measure the rows hold one placeholder page for each part. A
    // place saved from them would be a place in the list of parts, not in the
    // book. The old place stays until the new pages are known.
    if (!this.countFinal) {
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
      if (!this.listenPanelEl.hidden) {
        this.placeListenPanel();
      }
    });
  }

  private openPanel(panel: HTMLElement): void {
    this.chapterPanel.hidden = true;
    this.settingsPanelEl.hidden = true;
    this.listenPanelEl.hidden = true;
    this.aiPanelEl.hidden = true;
    this.urlPanel.hidden = true;
    panel.hidden = false;
    playMotion(panel, "panel-open");
    this.markActiveChapter();
    this.showChrome();
  }

  private closePanels(): void {
    this.chapterPanel.hidden = true;
    this.settingsPanelEl.hidden = true;
    this.listenPanelEl.hidden = true;
    this.aiPanelEl.hidden = true;
    this.urlPanel.hidden = true;
    this.scheduleChromeHide();
  }

  // The AI panel. The reader holds the words, the place and the way to turn
  // to a page, so the panel only asks and shows.

  /// The book, the chapter and the words of the chapter on the screen.
  private aiContext(): { book: string; chapter: number; chapterTitle: string; text: string } | null {
    if (!this.book) {
      return null;
    }
    const place = chapterPage(this.rows, this.sectionIndex, this.page);
    const chapter = this.book.chapters[place.chapter];
    if (!chapter) {
      return null;
    }
    return {
      book: (this.book.metadata.title ?? "").trim() || this.bookTitle.textContent || "this book",
      chapter: place.chapter + 1,
      chapterTitle:
        this.rows[this.sectionIndex]?.title ?? chapter.title ?? `Chapter ${String(place.chapter + 1)}`,
      text: blocksText(chapter.blocks),
    };
  }

  /// The words read so far, in reading order, up to the page on the screen.
  private aiReadSoFar(): string {
    if (!this.book) {
      return "";
    }
    const place = chapterPage(this.rows, this.sectionIndex, this.page);
    const parts: string[] = [];
    for (let index = 0; index < place.chapter; index += 1) {
      const chapter = this.book.chapters[index];
      if (chapter) {
        parts.push(blocksText(chapter.blocks));
      }
    }
    const here = this.book.chapters[place.chapter];
    if (here) {
      const part = this.partOf(this.sectionIndex);
      if (part) {
        const words = blocksText(part.blocks);
        const pages = Math.max(1, this.partPages);
        const read = Math.min(words.length, Math.round((words.length * (this.page + 1)) / pages));
        parts.push(words.slice(0, read));
      }
    }
    return parts.join("\n\n").trim();
  }

  /// The chapters of the book, with a short excerpt each, for a find.
  private aiChapterHints(): { number: number; title: string; excerpt: string }[] {
    if (!this.book) {
      return [];
    }
    return this.book.chapters
      .map((chapter, index) => {
        const title =
          (chapter.title ?? "").trim() ||
          this.rows.find((row) => row.chapter === index)?.title ||
          `Chapter ${String(index + 1)}`;
        return {
          number: index + 1,
          title: title.slice(0, 120),
          excerpt: blocksText(chapter.blocks).slice(0, 200),
        };
      })
      .filter((row) => row.excerpt.trim().length > 0);
  }

  /// The words that are selected in the page, or an empty string.
  private aiSelection(): string {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) {
      return "";
    }
    const text = selection.toString().trim();
    if (!text) {
      return "";
    }
    const node = selection.anchorNode;
    if (node && !this.flow.contains(node)) {
      return "";
    }
    return text.slice(0, 5_000);
  }

  /// Turn to the page that holds a passage, and say where it is.
  ///
  /// The chapter number is the one the AI named, and the page is proved in the
  /// book itself: the words are found in the page of the chapter, and the page
  /// they landed on is read from the layout. A passage that is not in the
  /// chapter gives null, so the panel says so instead of guessing.
  private aiGoTo(
    chapter: number,
    quote: string,
    query: string,
  ): { chapter: number; page: number; pages: number } | null {
    if (!this.book) {
      return null;
    }
    const wanted = Math.max(0, Math.floor(chapter) - 1);
    const places = this.sections
      .map((section, index) => ({ section, index }))
      .filter((row) => row.section.chapter === wanted);
    if (places.length === 0) {
      return null;
    }
    const needles = [quote, query]
      .map((value) => value.replace(/\s+/g, " ").trim())
      .filter((value) => value.length > 2);
    for (const needle of needles) {
      for (const place of places) {
        this.showSection(place.index, 0, false);
        const page = this.pageOfWords(needle);
        if (page < 0) {
          continue;
        }
        this.showSection(place.index, page, true);
        const here = chapterPage(this.rows, place.index, page);
        const bookPage = (this.rows[place.index]?.firstPage ?? 0) + page + 1;
        return {
          chapter: here.chapter + 1,
          page: bookPage,
          pages: Math.max(1, this.totalPages),
        };
      }
    }
    return null;
  }

  /// The page of the part on the screen that holds some words, or -1.
  private pageOfWords(needle: string): number {
    const flowRect = this.flow.getBoundingClientRect();
    const band = this.pageWidth + this.pageGap;
    const pageOf = (rect: DOMRect): number => {
      const column = Math.floor((rect.left - flowRect.left) / band);
      const found = this.pageColumns.indexOf(column);
      return found >= 0 ? found : -1;
    };
    const lower = needle.toLowerCase();
    const short = lower.split(" ").slice(0, 4).join(" ");
    const longest =
      lower
        .split(/[^a-z0-9']+/)
        .filter((word) => word.length > 4)
        .sort((first, second) => second.length - first.length)[0] ?? "";
    const tries = [lower, short, longest].filter((value) => value.length > 2);
    const walker = document.createTreeWalker(this.flow, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if ((node.nodeValue ?? "").trim()) {
        nodes.push(node as Text);
      }
    }
    for (const attempt of tries) {
      for (const node of nodes) {
        const value = (node.nodeValue ?? "").toLowerCase();
        const at = value.indexOf(attempt);
        if (at < 0) {
          continue;
        }
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, Math.min(at + attempt.length, (node.nodeValue ?? "").length));
        for (const rect of range.getClientRects()) {
          if (rect.width < 1) {
            continue;
          }
          const page = pageOf(rect);
          if (page >= 0) {
            return page;
          }
        }
      }
    }
    return -1;
  }

  /// Open the Listen panel, and keep the reading line at the bottom clear.
  private openListen(): void {
    this.openPanel(this.listenPanelEl);
    this.placeListenPanel();
    this.listenPanelControl.setProgress(this.speaker.index, this.spoken.length);
  }

  /// The panel stops above the footer, so the page line is never covered.
  private placeListenPanel(): void {
    const footer = this.element.querySelector<HTMLElement>(".book-footer");
    if (!footer) {
      return;
    }
    this.listenPanelEl.style.bottom = `${Math.round(footer.getBoundingClientRect().height)}px`;
  }

  /// The sentences of the part on the screen, with the page of each one.
  private collectSentences(): void {
    this.spoken = [];
    this.listenLayer.replaceChildren();
    const pieces: { node: Text; text: string; start: number; end: number }[] = [];
    const walker = document.createTreeWalker(this.flow, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue ?? "";
      if (!text.trim()) {
        continue;
      }
      const start = pieces.length > 0 ? (pieces[pieces.length - 1]?.end ?? 0) + 1 : 0;
      pieces.push({ node: node as Text, text, start, end: start + text.length });
    }
    if (pieces.length === 0) {
      this.speaker.setSentences([], []);
      this.listenPanelControl.setProgress(0, 0);
      return;
    }
    const full = pieces.map((piece) => piece.text).join(" ");
    const flowRect = this.flow.getBoundingClientRect();
    const band = this.pageWidth + this.pageGap;
    for (const sentence of splitSentences(full)) {
      const segments: SpokenSegment[] = [];
      for (const piece of pieces) {
        const start = Math.max(sentence.start, piece.start);
        const end = Math.min(sentence.end, piece.end);
        if (end > start) {
          segments.push({
            node: piece.node,
            start: start - piece.start,
            end: end - piece.start,
          });
        }
      }
      if (segments.length === 0) {
        continue;
      }
      this.spoken.push({
        text: sentence.text,
        page: this.pageOfSegment(segments[0], flowRect, band),
        segments,
      });
    }
    this.speaker.setSentences(
      this.spoken.map((sentence) => sentence.text),
      this.spoken.map((sentence) => sentence.page),
    );
    this.listenPanelControl.setProgress(this.speaker.index, this.spoken.length);
  }

  /// The page of the part that holds the start of a segment.
  private pageOfSegment(
    segment: SpokenSegment | undefined,
    flowRect: DOMRect,
    band: number,
  ): number {
    if (!segment) {
      return this.firstPage;
    }
    const range = document.createRange();
    range.setStart(segment.node, segment.start);
    range.setEnd(segment.node, segment.end);
    let rect: DOMRect | undefined;
    for (const candidate of range.getClientRects()) {
      if (candidate.width >= 1) {
        rect = candidate;
        break;
      }
    }
    if (!rect) {
      return this.firstPage;
    }
    const column = Math.floor((rect.left - flowRect.left) / band);
    const found = this.pageColumns.indexOf(column);
    if (found >= 0) {
      return found;
    }
    let best = 0;
    let distance = Number.POSITIVE_INFINITY;
    this.pageColumns.forEach((value, page) => {
      const gap = Math.abs(value - column);
      if (gap < distance) {
        distance = gap;
        best = page;
      }
    });
    return best;
  }

  /// Draw the soft mark behind the sentence that is speaking.
  private paintListenMark(index = this.listenIndex): void {
    this.listenLayer.replaceChildren();
    if (this.listenState !== "playing") {
      return;
    }
    const sentence = this.spoken[index];
    if (!sentence) {
      return;
    }
    const windowRect = this.listenLayer.getBoundingClientRect();
    for (const segment of sentence.segments) {
      const range = document.createRange();
      range.setStart(segment.node, segment.start);
      range.setEnd(segment.node, segment.end);
      for (const rect of range.getClientRects()) {
        if (rect.width < 1) {
          continue;
        }
        // WebKit can give a text run in a column a rect with no height. The
        // line box still has the height of the type, so the mark uses it.
        const height =
          rect.height >= 1
            ? rect.height
            : this.settings.font_size * this.settings.line_height;
        const mark = document.createElement("span");
        mark.style.left = `${rect.left - windowRect.left}px`;
        mark.style.top = `${rect.top - windowRect.top}px`;
        mark.style.width = `${rect.width}px`;
        mark.style.height = `${height}px`;
        this.listenLayer.append(mark);
      }
    }
  }

  private clearListenMark(): void {
    this.listenLayer.replaceChildren();
  }

  /// Turn the page until the sentence that is speaking is on the screen.
  private async followSentence(index: number, allowPaused = false): Promise<void> {
    const target = this.spoken[index]?.page ?? this.firstPage;
    // A drag of the chapter line is a jump, not a run of page turns.
    if (Math.abs(target - this.firstPage) > 2) {
      this.showPage(target);
      return;
    }
    for (let step = 0; step < 200; step += 1) {
      if (this.listenState !== "playing" && !(allowPaused && this.listenState === "paused")) {
        return;
      }
      const visible =
        target >= this.firstPage && target < this.firstPage + this.pagesOnScreen();
      if (visible) {
        return;
      }
      if (this.animating) {
        await wait(40);
        continue;
      }
      const before = this.firstPage;
      await this.turn(target > this.firstPage ? "forward" : "backward");
      if (this.firstPage === before && !this.animating) {
        return;
      }
    }
  }

  private onSpeechState(state: SpeechState): void {
    this.listenState = state;
    this.paintListenButton();
    this.listenPanelControl.setState(state);
    if (state === "playing") {
      void this.requestWakeLock();
    } else {
      this.releaseWakeLock();
      this.clearListenMark();
    }
  }

  private async onSpeechSentence(index: number): Promise<void> {
    this.listenIndex = index;
    this.listenPanelControl.setProgress(index, this.spoken.length);
    await this.followSentence(index);
    if (this.listenState === "playing") {
      this.paintListenMark(index);
    }
  }

  private async onSpeechSeek(index: number): Promise<void> {
    this.listenIndex = index;
    this.listenPanelControl.setProgress(index, this.spoken.length);
    await this.followSentence(index, true);
    if (this.listenState === "playing") {
      this.paintListenMark(index);
    }
  }

  private stopListening(): void {
    this.speaker.stop();
    this.clearListenMark();
  }

  /// The next or previous part, read from its first sentence.
  private listenChapter(step: -1 | 1): void {
    const target = Math.min(
      Math.max(this.sectionIndex + step, 0),
      Math.max(this.sections.length - 1, 0),
    );
    if (target === this.sectionIndex) {
      if (step < 0) {
        this.speaker.seek(0, true);
      }
      return;
    }
    this.stopListening();
    this.goToSection(target, 0);
    this.speaker.play(0);
  }

  private saveListenSettings(
    patch: Partial<Pick<Settings, "voice" | "voice_speed" | "voice_pitch">>,
  ): void {
    this.settings = { ...this.settings, ...patch };
    this.handlers.onSettings(this.settings);
  }

  private paintListenButton(): void {
    const state = this.listenState;
    const label = state === "playing" ? "Playing" : state === "paused" ? "Paused" : "Listen";
    const name = state === "playing" ? "pause" : state === "paused" ? "play" : "listen";
    const text = this.listenButton.querySelector(".chrome-label");
    if (text) {
      text.textContent = label;
    }
    const old = this.listenButton.querySelector("svg");
    if (old) {
      old.replaceWith(icon(name, { size: ICON_SIZE.inline }));
    }
    this.listenButton.setAttribute(
      "aria-label",
      state === "playing" ? "Listen, playing" : state === "paused" ? "Listen, paused" : "Listen",
    );
    this.listenButton.setAttribute("aria-pressed", String(state === "playing"));
    this.listenButton.classList.toggle("is-playing", state === "playing");
    this.listenButton.classList.toggle("is-paused", state === "paused");
  }

  private async requestWakeLock(): Promise<void> {
    const nav = navigator as Navigator & {
      wakeLock?: { request(type: "screen"): Promise<WakeLockLike> };
    };
    if (!nav.wakeLock || this.wakeLock) {
      return;
    }
    try {
      this.wakeLock = await nav.wakeLock.request("screen");
    } catch {
      this.wakeLock = null;
    }
  }

  private releaseWakeLock(): void {
    const lock = this.wakeLock;
    this.wakeLock = null;
    if (lock) {
      void lock.release().catch(() => undefined);
    }
  }

  private readonly onVisibility = (): void => {
    if (document.visibilityState === "visible" && this.listenState === "playing") {
      void this.requestWakeLock();
    }
  };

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
      !this.chapterPanel.hidden ||
      !this.settingsPanelEl.hidden ||
      !this.listenPanelEl.hidden ||
      !this.aiPanelEl.hidden ||
      !this.urlPanel.hidden;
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
    const value = this.urlField.input.value.trim();
    if (!value) {
      this.urlField.input.focus();
      return;
    }
    this.urlField.input.value = "";
    this.closePanels();
    this.handlers.onOpenUrl(value);
  }

  /// The page under the thumb, in the bubble, before the hand lets go.
  private scrubPreview(value: number): void {
    this.scrubbing = true;
    const target = pageAt(this.rows, value);
    if (!target) {
      return;
    }
    const page = (this.rows[target.section]?.firstPage ?? 0) + target.page + 1;
    this.scrubBubble.textContent = `Page ${page} of ${this.totalPages}`;
    this.scrubBubble.hidden = false;
    const percent = this.scrubber.percent() * 100;
    this.scrubBubble.style.left = `${Math.max(6, Math.min(94, percent))}%`;
  }

  /// Let go of the scrubber: go to the page the hand chose.
  private scrubCommit(value: number, pointer: boolean): void {
    const target = pageAt(this.rows, value);
    this.scrubbing = false;
    this.scrubBubble.hidden = true;
    if (target) {
      this.closePanels();
      this.goToSection(target.section, target.page);
    }
    if (pointer) {
      this.scrubber.element.blur();
    }
  }

  private scrubBlur(): void {
    this.scrubbing = false;
    this.scrubBubble.hidden = true;
    this.updateChrome();
  }

  /** What one control of the reading session does, wherever it sits. */
  private runAction(action: string | undefined): void {
    switch (action) {
      case "library":
        this.stopListening();
        this.flushRating();
        this.finishSession();
        this.handlers.onLibrary();
        break;
      case "details":
        this.stopListening();
        this.flushRating();
        this.finishSession();
        if (this.entry) {
          liftCover(this.headerCover.hidden ? null : this.headerCover, this.bookPath);
          this.handlers.onDetails(this.entry);
        }
        break;
      case "rate":
        this.openRate();
        break;
      case "contents":
        this.openPanel(this.chapterPanel);
        break;
      case "settings":
        this.openPanel(this.settingsPanelEl);
        break;
      case "listen":
        this.openListen();
        break;
      case "ai":
        this.aiPanelControl.refreshSelection();
        this.openPanel(this.aiPanelEl);
        break;
      case "web":
        this.openPanel(this.urlPanel);
        this.urlField.input.focus();
        break;
      case "refresh":
        this.stopListening();
        if (this.webUrl) {
          this.handlers.onRefresh(this.webUrl);
        }
        break;
      case "close-panel":
        this.closePanels();
        break;
      case "bookmark":
        void this.toggleMark();
        break;
      case "again":
        this.stopListening();
        this.goToSection(0, 0);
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
      this.nextChapter();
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
          this.urlField.input.value = text.trim();
          this.urlField.input.focus();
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
        // A click on a chapter lands on its first page, not near it. The new
        // text fades in and the progress rail slides.
        this.goToSection(index, 0);
        playMotion(this.flow, "chapter-jump");
        playMotion(button.closest(".chapter-list") ?? button, "chapter-jump");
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
      const onLink = Boolean((event.target as HTMLElement).closest("a[href]"));
      this.pointerStart = { x: event.clientX, y: event.clientY, onLink };
      this.dragAxis = "none";
      if (onLink || !this.compact) {
        return;
      }
      this.bookEl.style.transition = "none";
      try {
        this.stage.setPointerCapture(event.pointerId);
      } catch {
        // A window that cannot capture the pointer still gets the tap.
      }
    });

    // On a phone the page follows the hand, a little, before it is let go.
    this.stage.addEventListener("pointermove", (event) => {
      const start = this.pointerStart;
      if (!start || start.onLink || !this.compact) {
        return;
      }
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (this.dragAxis === "none") {
        if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy)) {
          return;
        }
        this.dragAxis = "x";
      }
      const limit = this.pageWidth * 0.45;
      const shift = Math.max(-limit, Math.min(limit, dx * 0.35));
      this.bookEl.style.transform = `translateX(${shift}px)`;
      this.bookEl.classList.add("is-dragging");
    });

    const release = (event: PointerEvent, cancelled: boolean) => {
      const start = this.pointerStart;
      this.pointerStart = null;
      if (!start) {
        return;
      }
      const dragged = this.dragAxis === "x";
      this.dragAxis = "none";
      if (dragged) {
        this.bookEl.style.transition = "transform 160ms ease";
        this.bookEl.style.transform = "";
        this.bookEl.classList.remove("is-dragging");
        window.setTimeout(() => {
          this.bookEl.style.transition = "";
        }, 180);
      }
      if (cancelled || start.onLink) {
        return;
      }
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (dragged) {
        const direction = swipeTurn(dx, dy);
        if (direction) {
          void this.turn(direction);
        }
        return;
      }
      if (!isTap(dx, dy)) {
        return;
      }
      const rect = this.stage.getBoundingClientRect();
      const zone = tapZone(event.clientX, rect.left, rect.width);
      if (zone === "back") {
        void this.turn("backward");
      } else if (zone === "forward") {
        void this.turn("forward");
      } else {
        this.toggleChrome();
      }
    };

    this.stage.addEventListener("pointerup", (event) => release(event, false));
    this.stage.addEventListener("pointercancel", (event) => release(event, true));

    this.chapterPanel.addEventListener("click", (event) => {
      const tab = (event.target as HTMLElement).closest<HTMLButtonElement>(".panel-tab");
      if (tab) {
        const name = tab.dataset.tab;
        this.selectTab(name === "marks" ? "marks" : "chapters");
      }
    });

    this.markList.addEventListener("click", (event) => {
      const target = event.target as HTMLElement;
      const remove = target.closest<HTMLButtonElement>(".mark-remove");
      if (remove?.dataset.id) {
        const id = remove.dataset.id;
        void api
          .removeBookmark(id)
          .then(() => {
            this.marks = this.marks.filter((mark) => mark.id !== id);
          })
          .catch(() => undefined)
          .finally(() => {
            this.renderMarkList();
            this.updateChrome();
          });
        return;
      }
      const jump = target.closest<HTMLButtonElement>(".mark-jump");
      if (!jump) {
        return;
      }
      const section = Number(jump.dataset.section);
      const page = Number(jump.dataset.page);
      if (Number.isFinite(section) && Number.isFinite(page)) {
        this.closePanels();
        this.goToSection(section, page);
      }
    });

    window.addEventListener("keydown", this.onKeyDown);
  }

  /// A face of the book finished loading after the count was taken.
  private readonly onFontsLoaded = (): void => {
    if (!this.book || !this.countFinal) {
      return;
    }
    this.countFinal = false;
    void this.measureBook();
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) {
      return;
    }
    // Escape closes the Listen panel first, then leaves the reading session.
    if (event.key === "Escape") {
      event.preventDefault();
      if (!this.listenPanelEl.hidden) {
        this.closePanels();
        return;
      }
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
      case "b":
      case "B":
        event.preventDefault();
        void this.toggleMark();
        break;
      case "c":
      case "C":
        event.preventDefault();
        this.openPanel(this.chapterPanel);
        break;
      case "l":
      case "L":
        event.preventDefault();
        this.openListen();
        break;
      case "[":
        event.preventDefault();
        this.goToSection(this.sectionIndex - 1, 0);
        break;
      case "]":
        event.preventDefault();
        this.nextChapter();
        break;
    }
  };
}

/// The words of a run of blocks, in reading order, as one text.
///
/// A picture and a rule hold no words, so they are left out. A table keeps its
/// cells, and a list keeps its items, so a chapter of any shape reads whole.
function blocksText(blocks: Block[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "heading":
      case "paragraph":
      case "quote":
      case "footnote":
        parts.push(block.content.text);
        break;
      case "list":
        parts.push(block.items.map((item) => item.text).join(" "));
        break;
      case "code":
        parts.push(block.text);
        break;
      case "table":
        parts.push([...block.header, ...block.rows.flat()].map((cell) => cell.text).join(" "));
        break;
      case "image":
      case "divider":
        break;
    }
  }
  return parts
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part.length > 0)
    .join("\n\n");
}
