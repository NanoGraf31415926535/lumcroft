// The book view: pages, page turns, chapter list, settings and header.
//
// A book is measured once when it opens: every part of it is set in the page,
// one part after another, and the pages of each part are counted. The count of
// the whole book and the percent come from that measure, so they do not change
// while the reader turns pages. A new window size or a new type setting measures
// the book again, because the pages really are different.

import { api } from "./api";
import { searchBookChunked } from "./book-search";
import { safeExternalUrl } from "./external-link";
import type { SearchHit } from "./book-search";
import {
  blocksHaveContent,
  bookSections,
  chapterPage,
  contentsRows,
  nextChapterStep,
  pagesInBook,
  percentOfPage,
  placeOf,
  previousChapterStep,
} from "./contents";
import { DictionaryClient } from "./dictionary";
import type { DictionaryResult } from "./dictionary";
import {
  anchorFromChapterRange,
  anchorFromRange,
  colourVariable,
  HIGHLIGHT_COLOURS,
  highlightDate,
  highlightsMarkdown,
  locateHighlight,
  notesForHighlight,
  resolveHighlight,
} from "./highlight-anchors";
import type { ResolvedHighlight } from "./highlight-anchors";
import { placePopup, selectionMenuItems } from "./selection-menu";
import { copyToClipboard, shareOrCopy, storageErrorMessage } from "./share";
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
  flowWidthFor,
  layoutPages,
  pageColumns,
  pagesInSpread,
  spreadOfPage,
  spreadStarts,
} from "./layout";
import { countIsFinal, pageLabelText } from "./page-count";
import { listBox, slider, textField, toast, toggle } from "./controls";
import type { SliderControl, TextFieldControl } from "./controls";
import type { PdfPages as PdfPagesView } from "./pdf-pages";
import { aiPanel } from "./ai-panel";
import type { AiPanelControl } from "./ai-panel";
import { listenPanel } from "./listen-panel";
import type { ListenPanelControl } from "./listen-panel";
import { spokenTextAllowed, splitSentences } from "./listen";
import { Speaker } from "./speech";
import type { SpeechState } from "./speech";
import { MOTION, anchorMotion, anchorMotionRect, liftCover, motionState, playMotion, settleCover } from "./motion";
import { collapseRow, createTabPill, holdToConfirm, markSaved, setOdometer } from "./transitions";
import type { TabPill } from "./transitions";
import { speedOf, timeLeftText, wordsInDocument, wordsPerPage } from "./reading";
import { ReadingStatsClock } from "./stats";
import { chapterElement } from "./render";
import { samePageSettings, sameSettings } from "./settings-defaults";
import { settingsPanel } from "./settings-panel";
import { LANGUAGES, aiLanguageCode, aiLanguageName, currentLanguage, languageInfo } from "./i18n";
import { detectTextLanguage, languageTag, sameLanguage } from "./language-detect";
import { translateTexts } from "./translate-client";
import { coverSource } from "./pages/mod";
import { starRow, starsText } from "./stars";
import type {
  Block,
  BookRating,
  Document,
  Highlight,
  LibraryEntry,
  Note,
  PageMark,
  ReadingPosition,
  ReadingSession,
  Settings,
} from "./types";

const SAVE_DELAY = 350;
/// A translation that has not finished by then fails with a retry note.
/// A long chapter through the browser fallback on a phone needs more than 25 s.
const TRANSLATION_DEADLINE_MS = 40_000;
/// A session ends after this long without a page turn. The idle stretch is not
/// counted as reading.
const IDLE_LIMIT = 180_000;
/// Reading stats are saved every 30 seconds while the reader is open.
const STATS_FLUSH_MS = 30_000;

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

/// The short time wording for the narrow footer.
function shortTimeLeft(text: string): string {
  if (/^less than a minute/i.test(text)) {
    return "Under a minute";
  }
  return text.replace(/ left$/i, "");
}

type Direction = "forward" | "backward";

interface TranslationOutcome {
  ok: boolean;
  error?: string;
  skipped?: boolean;
}

export interface ReaderHandlers {
  onSettings: (settings: Settings) => void;
  onLibrary: () => void;
  onOpenUrl: (url: string) => void;
  onRefresh: (url: string) => void;
  onNext?: (url: string) => void;
  onPaste: () => Promise<string>;
  /// Open the details screen of the book that is open.
  onDetails: (entry: LibraryEntry) => void;
  /// Open Help from the ? in the reader header.
  onHelp?: () => void;
  /// The first page is measured and on the screen, so a loading overlay can go.
  onReady?: () => void;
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

/// Let the browser paint and handle input between heavy parts of a measure.
function breathe(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 0);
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
  private readonly translateButton: HTMLButtonElement;
  private readonly translatePanelEl: HTMLElement;
  private readonly listenPanelControl!: ListenPanelControl;
  private readonly aiPanelEl: HTMLElement;
  private readonly aiPanelControl!: AiPanelControl;
  private readonly speaker!: Speaker;
  private readonly urlPanel: HTMLElement;
  private readonly urlField: TextFieldControl;
  private readonly refreshButton: HTMLButtonElement;
  private readonly markButton: HTMLButtonElement;
  private readonly pdfButton: HTMLButtonElement;
  private readonly pdfStage: HTMLElement;
  private readonly bookFooter: HTMLElement;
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
  private readonly highlightList: HTMLElement;
  private readonly highlightTools: HTMLElement;
  private readonly highlightCount: HTMLElement;
  private readonly searchPanelEl: HTMLElement;
  private readonly searchInput: HTMLInputElement;
  private readonly searchStatus: HTMLElement;
  private readonly searchResults: HTMLElement;
  private readonly searchPrev: HTMLButtonElement;
  private readonly searchNext: HTMLButtonElement;
  private readonly handlers: ReaderHandlers;
  private readonly translationNote: HTMLElement;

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
  private readySent = false;
  // The book on the screen, for its details screen, and the stars and the note
  // that the shelf keeps for it.
  private entry: LibraryEntry | null = null;
  private stars = 0;
  private note = "";
  private ratingLoaded = false;
  private ratingTimer: number | null = null;
  // Translation of the page: source text per block, translated text per target
  // and paragraph, and the run token that drops an old answer.
  private translationSources = new Map<HTMLElement, string>();
  private translatedTexts = new Map<string, string>();
  private translationTarget = "";
  private translationRun = 0;
  private translationAbort: AbortController | null = null;
  private translationJobKey = "";
  private translationJobPromise: Promise<TranslationOutcome> | null = null;
  private translationFailure = "";
  private translationSavedLanguage: string | null | undefined;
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
  // The focused reading clock behind the Stats screen. It counts only while
  // this reader is open and the window has focus.
  private statsClock = new ReadingStatsClock();
  private statsTimer: number | null = null;
  private statsPlace: { section: number; page: number } | null = null;
  private statsBookFinished = false;
  private bookWords = 0;
  // The sentences of the part on the screen, and the one the voice is on.
  private spoken: SpokenSentence[] = [];
  private listenIndex = 0;
  private listenState: SpeechState = "idle";
  private wakeLock: WakeLockLike | null = null;
  // Reader tools: stored highlights and notes, the selection menu, search and
  // the dictionary. Everything here is drawn by the app itself.
  private highlights: Highlight[] = [];
  private notes: Note[] = [];
  private highlightLoadError = "";
  private readonly dictionary = new DictionaryClient();
  private selectionPopup: HTMLElement | null = null;
  private highlightPopup: HTMLElement | null = null;
  private noteEditor: HTMLElement | null = null;
  private dictionaryPopup: HTMLElement | null = null;
  private selectionTimer: number | null = null;
  private popupGuardUntil = 0;
  private heldSelection: string | null = null;
  private readonly popupAborts = new Map<HTMLElement, AbortController>();
  private searchHits: SearchHit[] = [];
  private searchActive = -1;
  private searchToken = 0;
  private searchTimer: number | null = null;
  private searchFlashTimer: number | null = null;
  private tabPill: TabPill | null = null;
  private positionErrorShown = false;
  // The original-page view of a PDF and the bytes reader that draws it.
  private pdfMode = false;
  private pdfPages: PdfPagesView | null = null;
  private pdfEndWasOpen = false;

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
          <button class="chrome-button search-button" type="button" data-action="search">Search</button>
          <button class="chrome-button translate-button" type="button" data-action="translate">Translate</button>
          <button class="chrome-button pdf-view-button" type="button" data-action="pdf-view" hidden>Original pages</button>
          <button class="chrome-button" type="button" data-action="ai">Ask AI</button>
          <button class="chrome-button" type="button" data-action="settings">Type</button>
          <button class="chrome-button help-button" type="button" data-action="help" aria-label="Help" title="Help">?</button>
        </div>
      </header>
      <main class="stage">
        <div class="book">
          <div class="page-window"><div class="listen-layer" aria-hidden="true"></div><div class="flow"></div></div>
        </div>
        <div class="pdf-stage" hidden></div>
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
      <div class="translation-note" hidden>
        <span class="translation-note-text"></span>
        <button class="translation-note-retry" type="button" hidden>Try again</button>
      </div>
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
          <span class="tab-pill" aria-hidden="true"></span>
          <button class="panel-tab is-active" type="button" role="tab" data-tab="chapters" aria-selected="true">Chapters</button>
          <button class="panel-tab" type="button" role="tab" data-tab="marks" aria-selected="false">Marks<span class="mark-count"></span></button>
          <button class="panel-tab" type="button" role="tab" data-tab="highlights" aria-selected="false">Highlights<span class="highlight-count"></span></button>
        </div>
        <div class="highlight-tools" hidden>
          <button class="chrome-button" type="button" data-action="export-highlights">Copy Markdown</button>
        </div>
        <ol class="chapter-list"></ol>
        <ul class="mark-list" hidden></ul>
        <ul class="highlight-list" hidden></ul>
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
      <aside class="panel translate-panel" hidden>
        <div class="panel-head">
          <h2>Translate</h2>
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
      <aside class="panel search-panel" hidden>
        <div class="panel-head">
          <h2>Search</h2>
          <button class="chrome-button" type="button" data-action="close-panel">Close</button>
        </div>
        <div class="panel-body">
          <div class="search-field-slot"></div>
          <div class="search-nav">
            <p class="search-status" aria-live="polite"></p>
            <button class="chrome-button search-prev" type="button">Previous</button>
            <button class="chrome-button search-next" type="button">Next</button>
          </div>
          <ol class="search-results"></ol>
        </div>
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
      ["search", "search"],
      ["translate", "translate"],
      ["ai", "ai"],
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
    this.translateButton = must<HTMLButtonElement>(this.element, '[data-action="translate"]');
    this.translateButton.setAttribute("aria-pressed", String(this.settings.translate_book === true));
    this.translatePanelEl = must(this.element, ".translate-panel");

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
    this.pdfButton = must<HTMLButtonElement>(this.element, ".pdf-view-button");
    this.pdfStage = must(this.element, ".pdf-stage");
    this.bookFooter = must(this.element, ".book-footer");
    this.translationNote = must(this.element, ".translation-note");
    this.translationNote
      .querySelector<HTMLButtonElement>(".translation-note-retry")
      ?.addEventListener("click", () => this.retryTranslation());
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
    this.highlightList = must(this.element, ".highlight-list");
    this.highlightTools = must(this.element, ".highlight-tools");
    const panelTabs = must<HTMLElement>(this.element, ".panel-tabs");
    this.tabPill = createTabPill(panelTabs);
    this.highlightCount = must(this.element, ".highlight-count");
    this.searchPanelEl = must(this.element, ".search-panel");
    this.searchStatus = must(this.searchPanelEl, ".search-status");
    this.searchResults = must(this.searchPanelEl, ".search-results");
    this.searchPrev = must<HTMLButtonElement>(this.searchPanelEl, ".search-prev");
    this.searchNext = must<HTMLButtonElement>(this.searchPanelEl, ".search-next");
    const searchField = textField({
      label: "Search this book",
      type: "search",
      placeholder: "A word or phrase",
    });
    this.searchInput = searchField.input;
    must(this.searchPanelEl, ".search-field-slot").append(searchField.element);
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

    this.paintSettingsPanel();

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
      translateChapter: (language) => this.translateChapter(language),
    });
    must<HTMLElement>(this.aiPanelEl, ".panel-body").append(this.aiPanelControl.element);
    document.addEventListener("selectionchange", this.onSelectionChange);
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
    window.addEventListener("blur", this.onWindowBlur);
    window.addEventListener("focus", this.onWindowFocus);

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
    this.leavePdfView(false);
    if (this.pdfPages) {
      this.pdfPages.destroy();
      this.pdfPages = null;
      this.pdfStage.replaceChildren();
    }
    this.stopListening();
    this.listenPanelControl.setNotice(null);
    this.finishSession();
    this.stopStats();
    this.priorSessions = [];
    this.bookWords = wordsInDocument(book);
    this.setNext(null);
    this.bookPath = entry.path;
    this.book = book;
    const pdf = this.isPdfBook();
    this.pdfButton.hidden = !pdf;
    this.pdfButton.textContent = "Original pages";
    this.pdfButton.setAttribute("aria-label", "Show original PDF pages");
    this.bookTitle.textContent = entry.title;
    this.webUrl = entry.path.startsWith("http") ? entry.path : null;
    this.refreshButton.hidden = this.webUrl === null;
    this.showMeta();
    this.coverUrl = coverSource(entry.cover);
    if (this.coverUrl) {
      this.headerCover.src = this.coverUrl;
    } else {
      this.headerCover.removeAttribute("src");
    }
    this.closeEnd();
    this.positionErrorShown = false;
    this.closeToolPopups();
    this.resetSearch();
    this.selectTab("chapters");
    this.marks = [];
    this.renderMarkList();
    void this.loadMarks();
    this.highlights = [];
    this.notes = [];
    this.highlightLoadError = "";
    this.renderHighlightList();
    void this.loadHighlights();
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

    this.readySent = false;
    this.translationRun += 1;
    this.abortTranslation();
    this.translationSources = new Map();
    this.translatedTexts.clear();
    this.translationTarget = "";
    this.translationSavedLanguage = undefined;
    this.flow.classList.remove("show-original", "is-translating");
    this.hideTranslationNote();
    const wanted = Number.isFinite(entry.position.chapter) ? entry.position.chapter : 0;
    const page = Number.isFinite(entry.position.page) ? entry.position.page : 0;
    this.startAt(wanted, page);
    this.startStats();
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
      if (saved) {
        markSaved(this.rateSaved, "Saved");
      } else {
        this.rateSaved.textContent = "Rating cleared";
      }
      window.setTimeout(() => {
        if (this.rateSaved.textContent === "Saved" || this.rateSaved.textContent === "Rating cleared") {
          this.rateSaved.textContent = "";
        }
      }, 1600);
    } catch (error) {
      this.rateSaved.textContent = storageErrorMessage(
        error,
        "The rating could not be saved to your account.",
      );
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
    // One line at most: the page's real address. The author is not repeated
    // here, and a link in author metadata can never take the address's place.
    this.bookMeta.textContent = this.webUrl ?? "";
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
    window.removeEventListener("blur", this.onWindowBlur);
    window.removeEventListener("focus", this.onWindowFocus);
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
    this.stopStats();
    this.finishSession();
    this.saveNow();
    document.removeEventListener("selectionchange", this.onSelectionChange);
    this.closeToolPopups();
    this.searchToken += 1;
    if (this.selectionTimer !== null) {
      window.clearTimeout(this.selectionTimer);
    }
    if (this.searchTimer !== null) {
      window.clearTimeout(this.searchTimer);
    }
    if (this.searchFlashTimer !== null) {
      window.clearTimeout(this.searchFlashTimer);
    }
    void this.audio?.close();
    this.pdfPages?.destroy();
    this.pdfPages = null;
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
    const translationChanged =
      next.translate_book !== this.settings.translate_book ||
      (next.translate_target ?? "") !== (this.settings.translate_target ?? "") ||
      next.show_original !== this.settings.show_original ||
      (next.language ?? "") !== (this.settings.language ?? "");
    this.settings = next;
    this.translateButton.setAttribute("aria-pressed", String(next.translate_book === true));
    this.translateButton.setAttribute(
      "aria-label",
      next.translate_book === true ? "Translate (on)" : "Translate",
    );
    if (pageChanged || translationChanged) {
      this.abortTranslation();
    }
    if (!pageChanged) {
      // A voice, speed or pitch change does not move a word, so the book is
      // not measured again.
      this.listenPanelControl.setRate(next.voice_speed);
      this.listenPanelControl.setPitch(next.voice_pitch);
      this.listenPanelControl.setVoice(next.voice);
      this.speaker.setVoice(next.voice);
      this.speaker.setRate(next.voice_speed);
      this.speaker.setPitch(next.voice_pitch);
      if (translationChanged) {
        this.syncTranslation();
      }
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
      const chapterEl = chapterElement(part, false);
      this.paintTranslationSources(chapterEl, part.blocks);
      this.flow.replaceChildren(chapterEl);
    }
    if (this.book?.metadata.pdf_scanned && this.isPdfBook()) {
      const offer = document.createElement("button");
      offer.type = "button";
      offer.className = "primary-button pdf-scan-offer";
      offer.dataset.action = "pdf-view";
      offer.textContent = "Show original pages";
      this.flow.append(offer);
    }
    // A chapter that does not start the book gets a quiet rule above its name.
    const section = this.sections[index];
    if (section && section.start === 0 && index > 0) {
      this.flow.querySelector(".chapter-heading")?.classList.add("has-break");
    }
    this.markTallBlocks(this.pageHeight);
    this.paintHighlightMarks(index);
  }

  /// Show one part of the book at one of its pages.
  private showSection(index: number, page: number, save = true): void {
    if (!this.book || this.sections.length === 0) {
      return;
    }
    const wanted = Math.min(Math.max(index, 0), this.sections.length - 1);
    this.sectionIndex = wanted;
    this.paintSection(wanted);
    // The measure sets the flow width for each part in turn, so the box is
    // left at the width of the last part measured. Fit it to the part that is
    // on the screen now, or every page past that width is clipped to blank
    // paper. The window still clips the view to one page or spread.
    this.fitFlowBox(this.sectionColumns[wanted]);
    const row = this.rows[wanted];
    const heading = row?.title ?? this.book.metadata.title ?? `Chapter ${wanted + 1}`;
    const normalized = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
    const sameAsBook = normalized(heading) === normalized(this.bookTitle.textContent ?? "");
    this.chapterTitle.textContent = sameAsBook ? "" : heading;
    this.chapterTitle.hidden = sameAsBook;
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
    const paddingLeft =
      Number.parseFloat(stageStyle.paddingLeft) || 0;
    const paddingTop =
      Number.parseFloat(stageStyle.paddingTop) || 0;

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
      spread: this.settings.spread,
    });

    this.spread = layout.pages === 2;
    this.pageWidth = layout.column;
    this.pageGap = layout.gap;
    this.pageWindow = layout.window;
    this.pageHeight = availableHeight;
    this.bookEl.dataset.spread = this.spread ? "true" : "false";

    const style = this.element.style;
    // The paper fills the whole stage. The page window sits inside it where
    // the text area used to be, so the page box never shrinks into the middle
    // of the reader on a phone.
    const paperWidth = this.stage.clientWidth;
    const paperHeight = this.stage.clientHeight;
    const insetLeft = paddingLeft + layout.side;
    const insetRight = Math.max(0, paperWidth - insetLeft - layout.window);
    style.setProperty("--paper-width", `${paperWidth}px`);
    style.setProperty("--paper-height", `${paperHeight}px`);
    style.setProperty("--page-inset-top", `${paddingTop}px`);
    style.setProperty("--page-inset-left", `${insetLeft}px`);
    style.setProperty("--page-inset-right", `${insetRight}px`);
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
    try {
      await this.measureBookRun(run, keep);
    } catch {
      if (run !== this.measureRun || !this.book) {
        return;
      }
      this.flow.style.visibility = "";
      this.flow.classList.remove("is-translating");
      this.hideTranslationNote();
      const note = document.createElement("p");
      note.className = "flow-note";
      note.textContent = "The pages of this book could not be set. Open another book, or try again.";
      this.flow.replaceChildren(note);
      this.notifyReady();
    }
  }

  private async measureBookRun(run: number, keep?: { section: number; ratio: number }): Promise<void> {
    if (!this.book) {
      return;
    }
    if (this.listenState !== "idle") {
      this.stopListening();
    }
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
      this.notifyReady();
      return;
    }

    const place = keep ?? this.placeFraction();
    // The book is set part by part while it is measured. The paper is hidden
    // for that, so the reader never sees the pages of another part.
    this.flow.style.visibility = "hidden";
    this.applyLayout();
    const columns: number[][] = [];
    const counts: number[] = [];
    // Let the loading screen paint once before the heavy measure begins.
    await breathe();
    if (run !== this.measureRun || !this.book) {
      return;
    }
    for (let index = 0; index < this.sections.length; index += 1) {
      this.paintSection(index);
      await this.settleImages();
      // The paint asks for every face that this part uses, including the
      // chapter heading and its label. Wait for all of them and force the
      // layout before the columns are measured.
      await this.settleFlowFonts();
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
      // Each part can be heavy in a long book. Give the screen a turn between
      // parts so the loading animation and input never freeze.
      if (index + 1 < this.sections.length) {
        await breathe();
        if (run !== this.measureRun || !this.book) {
          return;
        }
      }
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
    this.notifyReady();
  }

  /// Tell the shell once that the first page is really on the screen.
  private notifyReady(): void {
    if (this.readySent) {
      return;
    }
    this.readySent = true;
    this.handlers.onReady?.();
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

  /// Load every face that the painted part asks for, including the faces of
  /// the chapter heading and its label, then lay the text out once before it
  /// is measured. A later font swap would move the columns and can leave a
  /// blank page at the old column offset.
  private async settleFlowFonts(): Promise<void> {
    // Force a style and layout pass so every face used by the text is asked
    // for now, not after the measure.
    void this.flow.offsetWidth;
    const wanted = new Set<string>();
    const add = (style: CSSStyleDeclaration | null | undefined) => {
      if (!style || !style.fontFamily) {
        return;
      }
      wanted.add(`${style.fontStyle} ${style.fontWeight} 16px ${style.fontFamily}`);
    };
    add(getComputedStyle(this.flow));
    try {
      wanted.add(this.faceSpec());
    } catch {
      // A face declaration the browser cannot parse is left to the document.
    }
    for (const element of this.flow.querySelectorAll<HTMLElement>(".chapter-heading")) {
      add(getComputedStyle(element));
      add(getComputedStyle(element, "::before"));
    }
    for (const element of this.flow.querySelectorAll<HTMLElement>(
      "th, figcaption, .footnote-label, .inline-code, .block-code pre",
    )) {
      add(getComputedStyle(element));
    }
    const loads = [...wanted].map((font) => {
      try {
        return window.document.fonts.load(font, FACE_SAMPLE).catch(() => undefined);
      } catch {
        return Promise.resolve(undefined);
      }
    });
    await Promise.all([
      ...loads,
      window.document.fonts.ready.catch(() => undefined),
    ]);
    // Read the layout once more with the loaded faces in place.
    void this.flow.offsetWidth;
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

  /// Fit the flow box to all of its columns, then measure the columns.
  private fitFlowBox(columns?: number[]): number {
    // WebKit clips a multi-column flow to its own border box, so the columns
    // past the first are never painted while the flow is only one page wide:
    // turning the page moves the box away and shows blank paper. Let the flow
    // be as wide as all of its columns, so every column sits inside the box and
    // is painted. The page window still clips the view to one page or spread.
    this.flow.style.width = "";
    const flowWidth = this.flow.scrollWidth;
    const fitted = columns
      ? flowWidthFor(columns, this.pageWidth, this.pageGap, this.pageWindow)
      : this.pageWindow;
    this.flow.style.width = `${Math.max(this.pageWindow, flowWidth, fitted)}px`;
    return flowWidth;
  }

  /// Count the pages of the part that is in the page now.
  private measureFlow(): number[] {
    // Let a block that is taller than a page split, so it leaves no gap.
    this.markTallBlocks(this.pageHeight);

    const flowWidth = this.fitFlowBox();
    const measured = Math.round((flowWidth + this.pageGap) / (this.pageWidth + this.pageGap));
    const columns = Math.max(1, Number.isFinite(measured) ? measured : 1);
    const found = this.measurePages(columns, this.pageWidth);
    // Keep the box wide enough for the last column that holds text. Some
    // engines report a width that stops a column short, and that clips a late
    // page to blank cream paper.
    const width = Math.max(
      this.pageWindow,
      flowWidth,
      flowWidthFor(found, this.pageWidth, this.pageGap, this.pageWindow),
    );
    if (width > flowWidth) {
      this.flow.style.width = `${width}px`;
    }
    return found;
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

  private showPage(index: number, save = true, translate = true): void {
    const clamped = Math.max(0, Math.min(index, this.partPages - 1));
    const previous = this.statsPlace;
    if (
      save &&
      previous &&
      (previous.section !== this.sectionIndex || previous.page !== clamped)
    ) {
      this.statsClock.pageTurn();
    }
    this.statsPlace = { section: this.sectionIndex, page: clamped };
    this.page = clamped;
    this.firstPage = spreadOfPage(this.pageStarts, clamped);
    const column = this.pageColumns[this.firstPage] ?? 0;
    const offset = column * (this.pageWidth + this.pageGap);
    this.flow.style.transform = `translateX(${-offset}px)`;
    this.closeEnd();
    this.updateChrome();
    this.paintListenMark();
    if (translate && this.countFinal && this.settings.translate_book === true) {
      this.syncTranslation();
    }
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
    setOdometer(this.pageLabel, label);
    if (this.countFinal) {
      const percent = percentOfPage(bookPage, this.totalPages);
      setOdometer(this.percentLabel, `${Math.round(percent * 100)}%`);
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
    } catch (error) {
      toast(storageErrorMessage(error, "The bookmark could not be saved to your account."), {
        tone: "danger",
      });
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

  private selectTab(tab: "chapters" | "marks" | "highlights"): void {
    const showMarks = tab === "marks";
    const showHighlights = tab === "highlights";
    let active: HTMLButtonElement | null = null;
    for (const button of this.element.querySelectorAll<HTMLButtonElement>(".panel-tab")) {
      const on = button.dataset.tab === tab;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-selected", String(on));
      if (on) active = button;
    }
    this.tabPill?.moveTo(active, true);
    this.chapterList.hidden = showMarks || showHighlights;
    this.markList.hidden = !showMarks;
    this.highlightList.hidden = !showHighlights;
    this.highlightTools.hidden = !showHighlights;
  }

  /// The gentle last page: what the book was, and the way out.
  private openEnd(): void {
    if (!this.book) {
      return;
    }
    this.stopListening();
    if (!this.statsBookFinished) {
      this.statsBookFinished = true;
      this.statsClock.finishBook();
      this.flushStats();
    }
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
    // On a phone the two pieces sit on clean lines of their own, with the
    // short words, so the footer never breaks in the middle of a phrase.
    if (window.matchMedia("(max-width: 760px)").matches) {
      const lines: HTMLElement[] = [];
      if (part) {
        const chapterLine = document.createElement("span");
        chapterLine.className = "time-part";
        chapterLine.textContent = `${shortTimeLeft(part.text)} here`;
        lines.push(chapterLine);
      }
      const bookLine = document.createElement("span");
      bookLine.className = "time-total";
      bookLine.textContent = `${shortTimeLeft(whole.text)} left${
        speed.estimate ? " (estimate)" : ""
      }`;
      lines.push(bookLine);
      this.timeLeft.replaceChildren(...lines);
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

  /// Tag every text block of the chapter with the original text it shows.
  /// The original DOM stays untouched, so highlights, bookmarks and anchors
  /// keep using the original words.
  private paintTranslationSources(chapterEl: HTMLElement, blocks: Block[]): void {
    this.translationSources = new Map();
    const elements = Array.from(chapterEl.children) as HTMLElement[];
    blocks.forEach((block, index) => {
      const el = elements[index];
      if (!el) {
        return;
      }
      switch (block.type) {
        case "paragraph":
        case "heading":
        case "quote":
        case "footnote": {
          const text = block.content.text.trim();
          if (text) {
            this.translationSources.set(el, block.content.text);
          }
          break;
        }
        case "list": {
          const items = Array.from(el.querySelectorAll<HTMLElement>("li"));
          items.forEach((item, itemIndex) => {
            const text = block.items[itemIndex]?.text?.trim() ?? "";
            if (text) {
              this.translationSources.set(item, text);
            }
          });
          break;
        }
        case "table": {
          const cells = Array.from(el.querySelectorAll<HTMLElement>("th, td"));
          const all = [...block.header, ...block.rows.flat()];
          cells.forEach((cell, cellIndex) => {
            const text = all[cellIndex]?.text?.trim() ?? "";
            if (text) {
              this.translationSources.set(cell, text);
            }
          });
          break;
        }
        default:
          break;
      }
    });
  }

  private translationTargetLanguage(): string {
    const selected = (this.settings.translate_target ?? "").trim();
    return selected || currentLanguage();
  }

  /// The language named by the book file, or an empty string when it has none.
  private bookLanguage(): string {
    return languageTag(this.book?.metadata.language ?? "");
  }

  /// Texts of a section whose own language is already the target. This is used
  /// only when the book names no language, so a paragraph that is already in
  /// the target language is left alone.
  private alreadyTargetTexts(target: string): Set<string> {
    const skip = new Set<string>();
    if (this.bookLanguage() !== "") {
      return skip;
    }
    for (const source of this.translationSources.values()) {
      const text = source.trim();
      if (text && sameLanguage(detectTextLanguage(text), target)) {
        skip.add(text);
      }
    }
    return skip;
  }

  private translationKey(target: string, text: string): string {
    return `${target}\u0000${text}`;
  }

  private abortTranslation(): void {
    this.translationAbort?.abort();
    this.translationAbort = null;
    this.translationJobKey = "";
    this.translationJobPromise = null;
  }

  private paintSettingsPanel(): void {
    const body = must<HTMLElement>(this.settingsPanelEl, ".panel-body");
    body.replaceChildren(
      settingsPanel(this.settings, (next) => {
        this.setSettings(next);
        this.handlers.onSettings(next);
        if (!this.translatePanelEl.hidden) {
          this.paintTranslatePanel();
        }
      }),
    );
  }

  /// The Translate panel in the reader header: one clear place for the
  /// translation switch, its target language and the real failure reason.
  private paintTranslatePanel(): void {
    const body = must<HTMLElement>(this.translatePanelEl, ".panel-body");
    const current = this.settings;
    const wrap = document.createElement("div");
    wrap.className = "settings translate-settings";
    const group = document.createElement("section");
    group.className = "type-group";
    const title = document.createElement("h3");
    title.textContent = "Translation";
    const row = (labelText: string, control: HTMLElement): HTMLElement => {
      const line = document.createElement("div");
      line.className = "type-row type-inline-row";
      const label = document.createElement("span");
      label.className = "type-label";
      label.textContent = labelText;
      line.append(label, control);
      return line;
    };
    const translateSwitch = toggle({
      label: "Translate this book",
      checked: current.translate_book === true,
      onChange: (value) => {
        this.updateSettingsFromPanel({
          ...this.settings,
          translate_book: value,
          translate_target: (this.settings.translate_target ?? "").trim(),
          show_original: value ? this.settings.show_original === true : false,
        });
      },
    });
    const targetOptions = [
      {
        value: "",
        label: `App language (${languageInfo(currentLanguage()).name})`,
      },
      ...LANGUAGES.map((item) => ({
        value: item.code,
        label: `${item.name} (${item.code === "zh-Hans" ? "zh-CN" : item.code})`,
      })),
    ];
    const targetSelect = listBox({
      label: "Target language",
      value: current.translate_target ?? "",
      options: targetOptions,
      onChange: (value) => {
        this.updateSettingsFromPanel({
          ...this.settings,
          translate_target: value,
          translate_book: true,
        });
      },
    });
    const originalSwitch = toggle({
      label: "Show original text",
      checked: current.show_original === true,
      onChange: (value) => {
        this.updateSettingsFromPanel({ ...this.settings, show_original: value });
      },
    });
    const note = document.createElement("p");
    note.className = "type-note";
    note.textContent =
      "The translated text keeps the same font and fills the page. Turn on Show original text to read the original.";
    const status = document.createElement("p");
    status.className = "type-note translate-status";
    status.setAttribute("role", "status");
    status.textContent = this.translationFailure;
    status.hidden = !this.translationFailure;
    group.append(title, row("Translate this book", translateSwitch));
    group.append(row("Target language", targetSelect.element));
    const originalRow = row("Show original text", originalSwitch);
    originalRow.hidden = current.translate_book !== true;
    group.append(originalRow, note, status);
    wrap.append(group);
    body.replaceChildren(wrap);
  }

  private updateSettingsFromPanel(next: Settings): void {
    this.setSettings(next);
    this.handlers.onSettings(next);
    this.paintTranslatePanel();
  }

  /// Turn on the reader's translation mode for the chapter in one language.
  private async translateChapter(languageName: string): Promise<string> {
    const code = aiLanguageCode(languageName);
    if (!code) {
      throw new Error("Pick a language first.");
    }
    const next: Settings = {
      ...this.settings,
      translate_book: true,
      translate_target: code,
      show_original: false,
    };
    this.setSettings(next);
    this.handlers.onSettings(next);
    if (!this.translatePanelEl.hidden) {
      this.paintTranslatePanel();
    }
    const outcome = await this.syncTranslation();
    if (!outcome.ok) {
      throw new Error(outcome.error || "The chapter could not be translated.");
    }
    if (outcome.skipped) {
      return `This chapter is already in ${aiLanguageName(code)}.`;
    }
    return `This chapter is shown in ${aiLanguageName(code)}.`;
  }

  private paintTranslateStatus(): void {
    const status = this.translatePanelEl?.querySelector<HTMLElement>(".translate-status");
    if (!status) {
      return;
    }
    status.textContent = this.translationFailure;
    status.hidden = !this.translationFailure;
  }

  private hideTranslationNote(): void {
    this.translationFailure = "";
    this.paintTranslateStatus();
    if (!this.translationNote) {
      return;
    }
    this.translationNote.hidden = true;
    const text = this.translationNote.querySelector<HTMLElement>(".translation-note-text");
    if (text) {
      text.textContent = "";
    }
    const retry = this.translationNote.querySelector<HTMLButtonElement>(".translation-note-retry");
    if (retry) {
      retry.hidden = true;
    }
  }

  private showTranslationNote(reason?: string): void {
    if (!this.translationNote) {
      return;
    }
    const clean = (reason ?? "").trim().replace(/[.!?]+$/, "");
    this.translationFailure = clean
      ? `Translation failed: ${clean}. Showing the original text.`
      : "Translation failed. Showing the original text.";
    const text = this.translationNote.querySelector<HTMLElement>(".translation-note-text");
    if (text) {
      text.textContent = this.translationFailure;
    }
    const retry = this.translationNote.querySelector<HTMLButtonElement>(".translation-note-retry");
    if (retry) {
      retry.hidden = false;
    }
    this.translationNote.hidden = false;
    this.paintTranslateStatus();
  }

  private showTranslatingNote(): void {
    if (!this.translationNote) {
      return;
    }
    this.translationFailure = "";
    this.paintTranslateStatus();
    const text = this.translationNote.querySelector<HTMLElement>(".translation-note-text");
    if (text) {
      text.textContent = "Translating this chapter\u2026";
    }
    const retry = this.translationNote.querySelector<HTMLButtonElement>(".translation-note-retry");
    if (retry) {
      retry.hidden = true;
    }
    this.translationNote.hidden = false;
  }

  private retryTranslation(): void {
    this.abortTranslation();
    this.hideTranslationNote();
    void this.syncTranslation();
  }

  private setTranslating(active: boolean): void {
    this.flow.classList.toggle("is-translating", active);
    if (active) {
      // The words on the page are about to change. Old sentences must not be
      // spoken while the page waits for its translation.
      this.spoken = [];
      this.listenLayer.replaceChildren();
      this.speaker.setSentences([], []);
      this.listenPanelControl.setProgress(0, 0);
    }
  }

  private applyOriginalMode(): boolean {
    const showOriginal =
      this.settings.translate_book === true && this.settings.show_original === true;
    const changed = this.flow.classList.contains("show-original") !== showOriginal;
    this.flow.classList.toggle("show-original", showOriginal);
    return changed;
  }

  /// Put one block back the way the chapter painted it. The wrapper is
  /// unwrapped so the original inline nodes and their classes stay in place.
  private restoreOriginalBlock(el: HTMLElement): boolean {
    const overlay = el.querySelector<HTMLElement>(":scope > .translation-overlay");
    const wrapper = el.querySelector<HTMLElement>(":scope > .translation-original");
    const hadTranslation =
      overlay !== null || wrapper !== null || el.classList.contains("translated-block");
    overlay?.remove();
    if (wrapper) {
      while (wrapper.firstChild) {
        el.insertBefore(wrapper.firstChild, wrapper);
      }
      wrapper.remove();
    }
    el.classList.remove("translated-block", "is-translated");
    return hadTranslation;
  }

  /// Remove every translation node and put the original text back.
  private clearTranslationDom(): boolean {
    let changed = false;
    for (const el of [...this.translationSources.keys()]) {
      if (this.restoreOriginalBlock(el)) {
        changed = true;
      }
    }
    return changed;
  }

  private clearTranslation(): boolean {
    this.translationRun += 1;
    this.abortTranslation();
    const changed = this.clearTranslationDom();
    const modeChanged =
      this.flow.classList.contains("show-original") ||
      this.flow.classList.contains("is-translating");
    this.flow.classList.remove("show-original", "is-translating");
    this.hideTranslationNote();
    if (this.translationSavedLanguage && this.translationSavedLanguage !== undefined) {
      this.translationSavedLanguage = undefined;
      this.rememberBookLanguage(this.book?.metadata.language ?? null);
    }
    this.translationTarget = "";
    return changed || modeChanged;
  }

  private syncTranslation(): Promise<TranslationOutcome> {
    if (!this.book || !this.countFinal) {
      return Promise.resolve({
        ok: false,
        error: "The chapter is still loading. Try again in a moment.",
      });
    }
    if (this.settings.translate_book !== true) {
      const changed = this.clearTranslation();
      if (changed) {
        this.reflowTranslatedSection();
      }
      return Promise.resolve({ ok: true });
    }
    const target = this.translationTargetLanguage();
    const bookLanguage = this.bookLanguage();
    const sources = [...this.translationSources.values()]
      .map((source) => source.trim())
      .filter(Boolean);
    // A known book language is used first. Without one, the text itself is
    // read: text already in the target language needs no translation.
    const detectedSource = bookLanguage || detectTextLanguage(sources.join("\n "));
    const skipTexts = this.alreadyTargetTexts(target);
    const allAlreadyTarget =
      sources.length > 0 && sources.every((text) => skipTexts.has(text));
    if (
      (detectedSource !== "" && sameLanguage(detectedSource, target)) ||
      allAlreadyTarget
    ) {
      const changed = this.clearTranslation();
      if (changed) {
        this.reflowTranslatedSection();
      }
      return Promise.resolve({ ok: true, skipped: true });
    }
    const modeChanged = this.applyOriginalMode();
    let targetChanged = false;
    if (target !== this.translationTarget) {
      targetChanged = this.clearTranslationDom();
      this.translationTarget = target;
      this.translationSavedLanguage = undefined;
    }
    const forceReflow = modeChanged || targetChanged;

    // Translate the whole part before its columns are measured again. A page
    // that translates later would move the column breaks under the reader and
    // repeat or skip lines at a page turn. Answers already kept for this
    // target are used at once, so turning back to a part costs no request.
    const missing = new Set<string>();
    for (const source of this.translationSources.values()) {
      const text = source.trim();
      if (!text || skipTexts.has(text)) {
        continue;
      }
      if (this.translatedTexts.get(this.translationKey(target, text)) === undefined) {
        missing.add(text);
      }
    }
    if (missing.size === 0) {
      this.abortTranslation();
      this.translationRun += 1;
      let decorated = false;
      for (const [el, source] of this.translationSources) {
        if (!el.isConnected) {
          continue;
        }
        const text = source.trim();
        if (!text || skipTexts.has(text)) {
          continue;
        }
        const value = this.translatedTexts.get(this.translationKey(target, text));
        if (value !== undefined && this.decorateTranslatedBlock(el, value)) {
          decorated = true;
        }
      }
      this.setTranslating(false);
      if (decorated || forceReflow) {
        this.reflowTranslatedSection();
      }
      this.hideTranslationNote();
      this.rememberTranslatedLanguage(target);
      return Promise.resolve({ ok: true });
    }

    const jobKey = `${target}\u0000${this.sectionIndex}\u0000${[...missing].join("\u0000")}`;
    if (
      this.translationJobKey === jobKey &&
      this.translationAbort !== null &&
      !this.translationAbort.signal.aborted
    ) {
      // The same part is already on its way. A turn of the page while the
      // loading note is up does not cancel and ask for every paragraph again.
      return this.translationJobPromise ?? Promise.resolve({ ok: true });
    }
    this.abortTranslation();
    const run = ++this.translationRun;
    const controller = new AbortController();
    this.translationAbort = controller;
    this.translationJobKey = jobKey;
    const job = this.translateSection(
      run,
      target,
      [...missing],
      forceReflow,
      controller.signal,
      skipTexts,
    );
    this.translationJobPromise = job;
    return job;
  }

  /// Translate every block of the current part, then measure it once.
  ///
  /// The flow stays hidden behind one loading note until every paragraph has
  /// its answer and the translated part has been measured. A page never shows
  /// original and translated paragraphs side by side, and a page turn never
  /// moves the text that the reader has just seen. On failure the whole part
  /// returns to the original text.
  private async translateSection(
    run: number,
    target: string,
    pending: string[],
    forceReflow: boolean,
    signal: AbortSignal,
    skipTexts: ReadonlySet<string>,
  ): Promise<TranslationOutcome> {
    // The flow stays hidden behind one loading note until every paragraph of
    // the part has its answer and the reflow has settled.
    if (this.settings.show_original !== true) {
      this.setTranslating(true);
      this.showTranslatingNote();
    }
    let deadline = 0;
    // The race makes sure a fetch that never settles cannot keep the loading
    // label on screen. An abort of the last answer is a failure as well.
    const timedOut = new Promise<never>((_, reject) => {
      deadline = window.setTimeout(() => {
        if (run === this.translationRun) {
          this.abortTranslation();
        }
        reject(new Error("Translation timed out."));
      }, TRANSLATION_DEADLINE_MS);
    });
    let answer: Awaited<ReturnType<typeof translateTexts>>;
    // A paid publisher book carries its id so the Worker can refuse the full
    // text before purchase. Other books have no gate on translation.
    const publisherBookId =
      this.bookPath.startsWith("store:pub-")
        ? this.bookPath.slice("store:pub-".length).replace(/\.[^.]+$/, "")
        : undefined;
    try {
      answer = await Promise.race([
        translateTexts(pending, target, "auto", signal, publisherBookId),
        timedOut,
      ]);
    } catch (error) {
      window.clearTimeout(deadline);
      if (run !== this.translationRun) {
        return { ok: false, error: "Translation was cancelled." };
      }
      const reason =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : "The translation service did not answer.";
      this.finishTranslationFailure(forceReflow, reason);
      return { ok: false, error: reason };
    }
    window.clearTimeout(deadline);
    if (run !== this.translationRun) {
      return { ok: false, error: "Translation was cancelled." };
    }
    if (signal.aborted) {
      const reason = "Translation was cancelled.";
      this.finishTranslationFailure(forceReflow, reason);
      return { ok: false, error: reason };
    }
    if (
      this.settings.translate_book !== true ||
      this.translationTarget !== target
    ) {
      this.translationAbort = null;
      this.translationJobKey = "";
      this.translationJobPromise = null;
      this.setTranslating(false);
      this.hideTranslationNote();
      return { ok: false, error: "Translation was cancelled." };
    }
    const complete =
      answer.texts.length === pending.length &&
      answer.texts.every(
        (value) => typeof value === "string" && value.trim().length > 0,
      );
    if (!complete) {
      const reason = "The translation service did not translate every paragraph.";
      this.finishTranslationFailure(forceReflow, reason);
      return { ok: false, error: reason };
    }
    this.translationAbort = null;
    this.translationJobKey = "";
    this.translationJobPromise = null;
    // A book without a named language may still turn out to be in the target
    // language when the service names what it detected. Leave it untouched.
    if (
      this.bookLanguage() === "" &&
      sameLanguage(languageTag(answer.detected), target)
    ) {
      let restored = false;
      for (const el of [...this.translationSources.keys()]) {
        if (this.restoreOriginalBlock(el)) {
          restored = true;
        }
      }
      this.setTranslating(false);
      if (restored || forceReflow) {
        this.reflowTranslatedSection();
      }
      this.hideTranslationNote();
      return { ok: true, skipped: true };
    }
    pending.forEach((text, index) => {
      const value = answer.texts[index];
      if (typeof value === "string" && value.trim()) {
        this.translatedTexts.set(this.translationKey(target, text), value);
      }
    });
    let decorated = false;
    for (const [el, source] of this.translationSources) {
      if (!el.isConnected) {
        continue;
      }
      const text = source.trim();
      if (!text || skipTexts.has(text)) {
        continue;
      }
      const value = this.translatedTexts.get(this.translationKey(target, text));
      if (value !== undefined && this.decorateTranslatedBlock(el, value)) {
        decorated = true;
      }
    }
    this.setTranslating(false);
    if (decorated || forceReflow) {
      this.reflowTranslatedSection();
    }
    this.hideTranslationNote();
    this.rememberTranslatedLanguage(target);
    return { ok: true };
  }

  /// Put the original text back, clear the loading label and offer a retry.
  private finishTranslationFailure(forceReflow: boolean, reason?: string): void {
    this.translationAbort = null;
    this.translationJobKey = "";
    this.translationJobPromise = null;
    let restored = false;
    for (const el of [...this.translationSources.keys()]) {
      if (this.restoreOriginalBlock(el)) {
        restored = true;
      }
    }
    this.setTranslating(false);
    if (restored || forceReflow) {
      this.reflowTranslatedSection();
    }
    this.showTranslationNote(reason);
  }

  /// Measure the current part again after translated text changed its height.
  /// The translation lives in the normal column flow, so the page count, the
  /// column breaks and the page fill are measured with the words on screen.
  private reflowTranslatedSection(): void {
    if (!this.book || !this.countFinal) {
      return;
    }
    const section = this.sectionIndex;
    if (!this.sections[section]) {
      return;
    }
    const pageBefore = this.page;
    const found = this.measureFlow();
    if (found.length === 0) {
      return;
    }
    this.sectionColumns[section] = found;
    this.sectionPages[section] = found.length;
    this.totalPages = pagesInBook(this.sectionPages);
    this.rows = contentsRows(this.book, this.sections, this.sectionPages);
    this.renderChapterList();
    this.renderMarkList();
    this.pageColumns = found;
    const count = found.length;
    const shown = pagesInSpread(count, this.spread);
    this.bookEl.dataset.pages = String(shown);
    this.pageStarts = spreadStarts(count, shown);
    this.showPage(Math.min(Math.max(pageBefore, 0), count - 1), false, false);
    this.collectSentences();
    this.paintListenMark();
  }

  private decorateTranslatedBlock(el: HTMLElement, translated: string): boolean {
    if (!translated.trim()) {
      return false;
    }
    let changed = false;
    let overlay = el.querySelector<HTMLElement>(":scope > .translation-overlay");
    if (!overlay) {
      const wrapper = document.createElement("span");
      wrapper.className = "translation-original";
      while (el.firstChild) {
        wrapper.append(el.firstChild);
      }
      overlay = document.createElement("span");
      overlay.className = "translation-overlay";
      overlay.dir = "auto";
      el.append(wrapper, overlay);
      el.classList.add("translated-block");
      changed = true;
    }
    if (overlay.textContent !== translated) {
      overlay.textContent = translated;
      overlay.style.fontSize = "";
      el.classList.add("is-translated");
      changed = true;
    } else if (!el.classList.contains("is-translated")) {
      el.classList.add("is-translated");
      changed = true;
    }
    if (overlay.style.fontSize) {
      overlay.style.fontSize = "";
      changed = true;
    }
    return changed;
  }

  private rememberTranslatedLanguage(target: string): void {
    // A translation target is a reading choice, not the book's own language.
    // Keep the shelf entry on the book's language; the target lives in the
    // reading settings and follows the app language when it is not explicit.
    this.translationSavedLanguage = target;
  }

  private rememberBookLanguage(language: string | null): void {
    const path = this.bookPath;
    if (!path || !this.entry) {
      return;
    }
    if ((this.entry.language ?? null) === language) {
      return;
    }
    this.entry = { ...this.entry, language };
    void api.setBookLanguage(path, language).catch(() => undefined);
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
    const path = this.bookPath;
    void api.savePosition(path, position).catch((error: unknown) => {
      if (this.positionErrorShown || this.bookPath !== path) {
        return;
      }
      this.positionErrorShown = true;
      toast(storageErrorMessage(error, "Your place could not be saved to your account."), {
        tone: "danger",
      });
    });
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
    this.translatePanelEl.hidden = true;
    this.searchPanelEl.hidden = true;
    this.urlPanel.hidden = true;
    panel.hidden = false;
    const action =
      panel === this.chapterPanel
        ? "contents"
        : panel === this.settingsPanelEl
          ? "settings"
          : panel === this.listenPanelEl
            ? "listen"
            : panel === this.aiPanelEl
              ? "ai"
              : panel === this.translatePanelEl
                ? "translate"
                : panel === this.searchPanelEl
                  ? "search"
                  : "web";
    anchorMotion(panel, this.element.querySelector<HTMLElement>(`[data-action="${action}"]`));
    playMotion(panel, "panel-open");
    if (panel === this.chapterPanel && this.tabPill) {
      const active = this.element.querySelector<HTMLElement>(".panel-tab.is-active");
      window.requestAnimationFrame?.(() => this.tabPill?.moveTo(active, false));
    }
    this.markActiveChapter();
    this.showChrome();
  }

  private closePanels(): void {
    this.chapterPanel.hidden = true;
    this.settingsPanelEl.hidden = true;
    this.listenPanelEl.hidden = true;
    this.aiPanelEl.hidden = true;
    this.translatePanelEl.hidden = true;
    this.searchPanelEl.hidden = true;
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

  /// The words that are selected in the page, or the passage kept by Ask AI.
  private aiSelection(): string {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) {
      const text = selection.toString().trim();
      const node = selection.anchorNode;
      if (text && (!node || this.flow.contains(node))) {
        this.heldSelection = null;
        return text.slice(0, 5_000);
      }
    }
    return (this.heldSelection ?? "").slice(0, 5_000);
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

  /// On a phone the panel is a full screen sheet, so no line of the page or
  /// footer can show through it. On a wide window it stops above the footer.
  private placeListenPanel(): void {
    if (window.innerWidth <= 720) {
      this.listenPanelEl.style.bottom = "0px";
      return;
    }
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
    if (this.flow.classList.contains("is-translating")) {
      this.speaker.setSentences([], []);
      this.listenPanelControl.setProgress(0, 0);
      return;
    }
    const showOriginal = this.flow.classList.contains("show-original");
    const pieces: { node: Text; text: string; start: number; end: number }[] = [];
    const walker = document.createTreeWalker(this.flow, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue ?? "";
      if (!text.trim()) {
        continue;
      }
      if (!spokenTextAllowed((node as Text).parentElement, this.flow, showOriginal)) {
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

  /// True while the reader window is visible and focused.
  private windowFocused(): boolean {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      return false;
    }
    return typeof document.hasFocus === "function" ? document.hasFocus() : true;
  }

  /// Start a fresh reading clock for the book that just opened.
  private startStats(): void {
    if (this.statsTimer !== null) {
      window.clearInterval(this.statsTimer);
    }
    this.statsClock = new ReadingStatsClock();
    this.statsPlace = null;
    this.statsBookFinished = false;
    this.statsClock.setFocused(this.windowFocused(), Date.now());
    this.statsTimer = window.setInterval(() => {
      this.flushStats();
    }, STATS_FLUSH_MS);
  }

  /// Save the whole seconds, pages and finished book since the last flush.
  private flushStats(): void {
    const batch = this.statsClock.take(Date.now());
    if (!batch) {
      return;
    }
    void api
      .saveReadingStats(batch.date, batch.seconds, batch.pages, batch.books_finished)
      .catch(() => undefined);
  }

  /// Stop the clock for this book and save what it counted.
  private stopStats(): void {
    if (this.statsTimer !== null) {
      window.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    this.statsClock.setFocused(false, Date.now());
    this.flushStats();
  }

  private readonly onWindowBlur = (): void => {
    this.statsClock.setFocused(false, Date.now());
    this.flushStats();
  };

  private readonly onWindowFocus = (): void => {
    if (this.book) {
      this.statsClock.setFocused(this.windowFocused(), Date.now());
    }
  };

  private readonly onVisibility = (): void => {
    this.statsClock.setFocused(this.windowFocused(), Date.now());
    if (document.visibilityState === "hidden") {
      this.flushStats();
      return;
    }
    if (this.listenState === "playing") {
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
      !this.searchPanelEl.hidden ||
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
      case "pdf-view":
        if (this.pdfMode) {
          this.leavePdfView();
        } else {
          void this.enterPdfView();
        }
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
      case "translate":
        this.paintTranslatePanel();
        this.openPanel(this.translatePanelEl);
        break;
      case "settings":
        this.paintSettingsPanel();
        this.openPanel(this.settingsPanelEl);
        break;
      case "listen":
        this.openListen();
        break;
      case "search":
        this.openSearch();
        break;
      case "export-highlights":
        void this.exportHighlights();
        break;
      case "ai":
        this.heldSelection = null;
        this.openPanel(this.aiPanelEl);
        this.aiPanelControl.refreshSelection();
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
      case "help":
        this.stopListening();
        this.flushRating();
        this.finishSession();
        this.handlers.onHelp?.();
        break;
      case "again":
        this.stopListening();
        this.goToSection(0, 0);
        break;
    }
  }

  // ----- Original PDF pages -----

  /// True for a PDF, including a scanned PDF with no text layer.
  private isPdfBook(): boolean {
    const clean = (this.bookPath ?? "").toLowerCase().split("?")[0] ?? "";
    return (
      clean.endsWith(".pdf") ||
      this.book?.metadata.pdf_scanned === true ||
      this.book?.metadata.page_count != null
    );
  }

  /// Switch a PDF from reflowed text to the real pages of the file.
  private async enterPdfView(): Promise<void> {
    const path = this.bookPath;
    if (!path || !this.isPdfBook() || this.pdfMode) {
      return;
    }
    this.pdfMode = true;
    this.element.dataset.pdfView = "true";
    this.pdfButton.textContent = "Reflowed text";
    this.pdfButton.setAttribute("aria-label", "Return to the reflowed text");
    this.closePanels();
    this.closeToolPopups();
    this.pdfEndWasOpen = !this.endCard.hidden;
    this.endCard.hidden = true;
    this.bookEl.hidden = true;
    this.bookFooter.hidden = true;
    this.pdfStage.hidden = false;
    try {
      const { PdfPages } = await import("./pdf-pages");
      if (!this.pdfMode || this.bookPath !== path) {
        return;
      }
      if (!this.pdfPages) {
        this.pdfPages = new PdfPages(this.pdfStage);
      }
      this.pdfPages.visible = true;
      await this.pdfPages.open(path, 1);
    } catch {
      if (!this.pdfMode || this.bookPath !== path) {
        return;
      }
      this.pdfPages?.destroy();
      this.pdfPages = null;
      this.pdfStage.replaceChildren();
      const note = document.createElement("p");
      note.className = "pdf-status";
      note.textContent =
        "Cannot show the original pages. The PDF page reader could not be loaded.";
      this.pdfStage.append(note);
    }
  }

  /// Go back to the reflowed text, keeping the page that was open.
  private leavePdfView(remeasure = true): void {
    if (!this.pdfMode) {
      if (this.pdfPages) {
        this.pdfPages.visible = false;
      }
      return;
    }
    this.pdfMode = false;
    this.element.dataset.pdfView = "false";
    this.pdfStage.hidden = true;
    if (this.pdfPages) {
      this.pdfPages.visible = false;
    }
    this.pdfButton.textContent = "Original pages";
    this.pdfButton.setAttribute("aria-label", "Show original PDF pages");
    if (!this.bookPath || !this.book) {
      return;
    }
    this.bookEl.hidden = false;
    this.bookFooter.hidden = false;
    this.endCard.hidden = !this.pdfEndWasOpen;
    if (remeasure) {
      this.flow.style.visibility = "hidden";
      void this.measureBook();
    }
  }

  // ----- Reader tools: highlights, notes, selection menu, search, dictionary -----

  private async loadHighlights(): Promise<void> {
    const path = this.bookPath;
    if (!path) {
      return;
    }
    try {
      const [highlights, notes] = await Promise.all([api.highlights(path), api.notes(path)]);
      if (this.bookPath !== path) {
        return;
      }
      this.highlights = highlights;
      this.notes = notes;
      this.highlightLoadError = "";
    } catch (error) {
      if (this.bookPath !== path) {
        return;
      }
      this.highlights = [];
      this.notes = [];
      this.highlightLoadError = storageErrorMessage(
        error,
        "Highlights could not be loaded from your account.",
      );
      toast(this.highlightLoadError, { tone: "danger" });
    }
    this.renderHighlightList();
    this.repaintHighlights();
  }

  private upsertHighlight(saved: Highlight): void {
    this.highlights = [...this.highlights.filter((item) => item.id !== saved.id), saved];
  }

  private repaintHighlights(): void {
    this.paintHighlightMarks(this.sectionIndex);
  }

  private clearMarkWrappers(selector: string): void {
    const marks = [...this.flow.querySelectorAll<HTMLElement>(selector)];
    if (marks.length === 0) {
      return;
    }
    for (const mark of marks) {
      const parent = mark.parentNode;
      if (!parent) {
        continue;
      }
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark);
      }
      parent.removeChild(mark);
    }
    this.flow.normalize();
  }

  private textPointsIn(
    root: HTMLElement,
    start: number,
    end: number,
  ): { startNode: Text; startOffset: number; endNode: Text; endOffset: number } | null {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let offset = 0;
    let startNode: Text | null = null;
    let startOffset = 0;
    let endNode: Text | null = null;
    let endOffset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text;
      const length = text.data.length;
      if (length === 0) {
        continue;
      }
      const nodeEnd = offset + length;
      if (!startNode && start >= offset && start < nodeEnd) {
        startNode = text;
        startOffset = start - offset;
      }
      if (end > offset && end <= nodeEnd) {
        endNode = text;
        endOffset = end - offset;
      }
      offset = nodeEnd;
    }
    if (!startNode || !endNode) {
      return null;
    }
    return { startNode, startOffset, endNode, endOffset };
  }

  private wrapTextRange(
    root: HTMLElement,
    start: number,
    end: number,
    decorate: (mark: HTMLElement) => void,
  ): void {
    if (end <= start) {
      return;
    }
    const points = this.textPointsIn(root, start, end);
    if (!points) {
      return;
    }
    const range = document.createRange();
    range.setStart(points.startNode, points.startOffset);
    range.setEnd(points.endNode, points.endOffset);
    const mark = document.createElement("span");
    decorate(mark);
    try {
      range.surroundContents(mark);
    } catch {
      const fragment = range.extractContents();
      mark.append(fragment);
      range.insertNode(mark);
    }
  }

  private paintHighlightMarks(sectionIndex: number): void {
    this.clearMarkWrappers(".reader-highlight");
    const book = this.book;
    const section = this.sections[sectionIndex];
    if (!book || !section) {
      return;
    }
    const chapterEl = this.flow.querySelector<HTMLElement>(".chapter");
    if (!chapterEl) {
      return;
    }
    const next = this.sections[sectionIndex + 1];
    const end =
      next && next.chapter === section.chapter
        ? next.start
        : (book.chapters[section.chapter]?.blocks.length ?? 0);
    for (const highlight of this.highlights) {
      if (highlight.chapter !== section.chapter) {
        continue;
      }
      const resolved = resolveHighlight(book, highlight);
      if (!resolved) {
        continue;
      }
      for (const span of resolved.spans) {
        if (span.block < section.start || span.block >= end) {
          continue;
        }
        const block = chapterEl.children[span.block - section.start] as HTMLElement | undefined;
        if (!block) {
          continue;
        }
        this.wrapTextRange(block, span.localStart, span.localEnd, (mark) => {
          mark.className = "reader-highlight";
          mark.dataset.highlightId = highlight.id;
          mark.dataset.colour = highlight.colour;
        });
      }
    }
  }

  private flashResolvedRange(resolved: ResolvedHighlight, className: string): void {
    this.clearMarkWrappers(`.${className}`);
    const section = this.sections[this.sectionIndex];
    const book = this.book;
    if (!section || !book) {
      return;
    }
    const chapterEl = this.flow.querySelector<HTMLElement>(".chapter");
    if (!chapterEl) {
      return;
    }
    const next = this.sections[this.sectionIndex + 1];
    const end =
      next && next.chapter === section.chapter
        ? next.start
        : (book.chapters[section.chapter]?.blocks.length ?? 0);
    for (const span of resolved.spans) {
      if (span.block < section.start || span.block >= end) {
        continue;
      }
      const block = chapterEl.children[span.block - section.start] as HTMLElement | undefined;
      if (!block) {
        continue;
      }
      this.wrapTextRange(block, span.localStart, span.localEnd, (mark) => {
        mark.className = className;
      });
    }
  }

  private selectionPoints(): {
    anchor: { chapter: number; block: number; start: number; end: number; text: string };
    rect: { left: number; top: number; width: number; height: number };
  } | null {
    const book = this.book;
    const section = this.sections[this.sectionIndex];
    if (!book || !section) {
      return null;
    }
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      return null;
    }
    const range = selection.getRangeAt(0);
    if (!this.flow.contains(range.commonAncestorContainer)) {
      return null;
    }
    const chapterEl = this.flow.querySelector<HTMLElement>(".chapter");
    const chapter = book.chapters[section.chapter];
    if (!chapterEl || !chapter) {
      return null;
    }
    const localPoint = (node: Node, offset: number): { block: number; local: number } | null => {
      let element: Element | null =
        node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element);
      while (element && element.parentElement !== chapterEl) {
        element = element.parentElement;
      }
      if (!element) {
        return null;
      }
      const childIndex = Array.from(chapterEl.children).indexOf(element);
      if (childIndex < 0) {
        return null;
      }
      const block = section.start + childIndex;
      const before = document.createRange();
      before.setStart(element, 0);
      try {
        before.setEnd(node, offset);
      } catch {
        return { block, local: 0 };
      }
      return { block, local: before.toString().length };
    };
    const from = localPoint(range.startContainer, range.startOffset);
    const to = localPoint(range.endContainer, range.endOffset);
    if (!from || !to) {
      return null;
    }
    const anchor = anchorFromRange(section.chapter, chapter, from, to);
    if (!anchor) {
      return null;
    }
    const boxes = range.getClientRects();
    let left = Number.POSITIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    for (const box of boxes) {
      if (box.width < 1 && box.height < 1) {
        continue;
      }
      left = Math.min(left, box.left);
      top = Math.min(top, box.top);
      right = Math.max(right, box.right);
      bottom = Math.max(bottom, box.bottom);
    }
    if (!Number.isFinite(left) || !Number.isFinite(top)) {
      const box = range.getBoundingClientRect();
      left = box.left;
      top = box.top;
      right = box.right;
      bottom = box.bottom;
    }
    if (right - left < 1 || bottom - top < 1) {
      return null;
    }
    return {
      anchor,
      rect: { left, top, width: right - left, height: bottom - top },
    };
  }

  private readonly onSelectionChange = (): void => {
    if (!this.aiPanelEl.hidden) {
      this.aiPanelControl.refreshSelection();
    }
    if (Date.now() < this.popupGuardUntil) {
      return;
    }
    if (this.selectionTimer !== null) {
      window.clearTimeout(this.selectionTimer);
      this.selectionTimer = null;
    }
    // Touch selection changes while Safari's handles are still moving. Wait a
    // little longer on a phone so the menu opens after the selection settles,
    // then stays beside it instead of fighting the handles.
    const delay = this.compact ? 320 : 120;
    this.selectionTimer = window.setTimeout(() => {
      this.selectionTimer = null;
      if (Date.now() < this.popupGuardUntil) {
        return;
      }
      const selected = this.selectionPoints();
      if (!selected) {
        this.closeSelectionPopup();
        return;
      }
      this.heldSelection = null;
      this.showSelectionPopup(selected);
    }, delay);
  };

  private popupButton(label: string, className = ""): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `reader-tool-button${className ? ` ${className}` : ""}`;
    button.textContent = label;
    return button;
  }

  private swatchRow(current: string | null, onPick: (colour: string) => void): HTMLElement {
    const row = document.createElement("div");
    row.className = "reader-swatches";
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "Highlight colours");
    for (const colour of HIGHLIGHT_COLOURS) {
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.className = "reader-swatch";
      swatch.style.background = `var(${colourVariable(colour)})`;
      swatch.dataset.colour = colour;
      swatch.setAttribute("aria-label", `Highlight ${colour}`);
      swatch.title = `${colour[0]?.toUpperCase() ?? ""}${colour.slice(1)}`;
      swatch.setAttribute("aria-pressed", String(current === colour));
      swatch.addEventListener("click", () => onPick(colour));
      row.append(swatch);
    }
    return row;
  }

  private registerPopup(popup: HTMLElement): void {
    const abort = new AbortController();
    this.popupAborts.set(popup, abort);
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (popup === this.noteEditor || !popup.isConnected) {
          return;
        }
        if (!popup.contains(event.target as Node)) {
          this.closePopup(popup);
        }
      },
      { capture: true, signal: abort.signal },
    );
    popup.addEventListener(
      "pointerdown",
      () => {
        this.popupGuardUntil = Date.now() + 600;
      },
      { signal: abort.signal },
    );
  }

  private placePopupOnRect(
    popup: HTMLElement,
    rect: { left: number; top: number; width: number; height: number },
  ): void {
    const phone = window.innerWidth <= 720;
    if (!phone) {
      popup.classList.remove("is-sheet");
      popup.style.maxHeight = "";
      popup.style.bottom = "";
      const width = popup.offsetWidth || 320;
      const height = popup.offsetHeight || 120;
      const place = placePopup(rect, { width, height }, {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      popup.style.left = `${place.left}px`;
      popup.style.top = `${place.top}px`;
      popup.dataset.placement = place.placement;
      return;
    }

    const footer = this.bookFooter.getBoundingClientRect();
    const footerTop = footer.height > 0 ? footer.top : window.innerHeight;
    const header = this.element.querySelector<HTMLElement>(".book-header");
    const headerBottom = header ? header.getBoundingClientRect().bottom : 0;
    const topLimit = Math.max(8, headerBottom + 8);
    const bottomLimit = Math.max(topLimit + 120, Math.min(window.innerHeight, footerTop - 6));
    const maxHeight = Math.max(120, Math.floor(bottomLimit - topLimit - 8));

    if (popup.classList.contains("dictionary-popup")) {
      // The dictionary is a sheet on the phone: full width, above the bottom
      // bar and the safe area, scrolling inside when the answer is long.
      popup.classList.add("is-sheet");
      popup.style.maxHeight = `${maxHeight}px`;
      popup.style.left = "8px";
      popup.style.right = "8px";
      popup.style.top = "auto";
      popup.style.bottom = `${Math.max(8, Math.round(window.innerHeight - bottomLimit))}px`;
      popup.style.width = "auto";
      popup.dataset.placement = "sheet";
      return;
    }

    popup.classList.remove("is-sheet");
    popup.style.left = "";
    popup.style.right = "";
    popup.style.bottom = "";
    popup.style.maxHeight = `${maxHeight}px`;
    const width = popup.offsetWidth || 320;
    const height = Math.min(popup.offsetHeight || 120, maxHeight);
    const place = placePopup(rect, { width, height }, {
      width: window.innerWidth,
      height: bottomLimit,
    });
    const top = Math.max(topLimit, Math.min(place.top, bottomLimit - 8 - height));
    popup.style.left = `${place.left}px`;
    popup.style.top = `${top}px`;
    popup.dataset.placement = place.placement;
  }

  private closePopup(popup: HTMLElement | null): void {
    if (!popup) {
      return;
    }
    this.popupAborts.get(popup)?.abort();
    this.popupAborts.delete(popup);
    popup.remove();
    if (popup === this.selectionPopup) {
      this.selectionPopup = null;
    }
    if (popup === this.highlightPopup) {
      this.highlightPopup = null;
    }
    if (popup === this.noteEditor) {
      this.noteEditor = null;
    }
    if (popup === this.dictionaryPopup) {
      this.dictionaryPopup = null;
    }
  }

  private closeSelectionPopup(): void {
    this.closePopup(this.selectionPopup);
  }

  private closeHighlightPopup(): void {
    this.closePopup(this.highlightPopup);
  }

  private closeDictionaryPopup(): void {
    this.closePopup(this.dictionaryPopup);
  }

  private closeToolPopups(): void {
    this.closeSelectionPopup();
    this.closeHighlightPopup();
    this.closePopup(this.dictionaryPopup);
    this.closePopup(this.noteEditor);
  }

  private clearSelection(): void {
    window.getSelection()?.removeAllRanges();
  }

  private showSelectionPopup(selection: {
    anchor: { chapter: number; block: number; start: number; end: number; text: string };
    rect: { left: number; top: number; width: number; height: number };
  }): void {
    this.closeSelectionPopup();
    const popup = document.createElement("div");
    popup.className = "reader-popup selection-popup";
    popup.setAttribute("role", "menu");
    popup.setAttribute("aria-label", "Selection menu");

    // A short, body sized preview: two lines at most, then an ellipsis.
    const preview = document.createElement("p");
    preview.className = "selection-preview";
    preview.textContent = selection.anchor.text.trim();
    popup.append(preview);

    const highlightRow = document.createElement("div");
    highlightRow.className = "selection-highlight";
    highlightRow.hidden = true;
    const label = document.createElement("span");
    label.className = "reader-popup-label";
    label.textContent = "Highlight";
    highlightRow.append(label, this.swatchRow(null, (colour) => void this.highlightSelection(selection, colour)));

    const actions = document.createElement("div");
    actions.className = "selection-actions";
    for (const name of selectionMenuItems()) {
      const button = this.popupButton(name);
      button.setAttribute("role", "menuitem");
      if (name === "Highlight") {
        button.setAttribute("aria-expanded", "false");
        button.addEventListener("click", () => {
          highlightRow.hidden = !highlightRow.hidden;
          button.setAttribute("aria-expanded", String(!highlightRow.hidden));
          this.placePopupOnRect(popup, selection.rect);
        });
      } else if (name === "Dictionary") {
        button.addEventListener("click", () => {
          this.closeSelectionPopup();
          this.lookupSelection(selection);
        });
      } else if (name === "Ask AI") {
        button.addEventListener("click", () => {
          this.heldSelection = selection.anchor.text.trim();
          this.closeSelectionPopup();
          this.clearSelection();
          this.openPanel(this.aiPanelEl);
          this.aiPanelControl.refreshSelection();
        });
      } else if (name === "Copy") {
        button.addEventListener("click", () => {
          this.closeSelectionPopup();
          this.clearSelection();
          void this.copyWithToast(selection.anchor.text, "Copied to the clipboard.");
        });
      } else if (name === "Share") {
        button.addEventListener("click", () => {
          this.closeSelectionPopup();
          this.clearSelection();
          void this.shareText(selection.anchor.text, this.bookTitle.textContent ?? "Pagefold");
        });
      }
      actions.append(button);
    }
    popup.append(highlightRow, actions);

    this.selectionPopup = popup;
    this.element.append(popup);
    this.registerPopup(popup);
    this.placePopupOnRect(popup, selection.rect);
    playMotion(popup, "panel-open");
    anchorMotionRect(popup, selection.rect);
  }

  private async highlightSelection(
    selection: {
      anchor: { chapter: number; block: number; start: number; end: number; text: string };
    },
    colour: string,
  ): Promise<void> {
    this.closeSelectionPopup();
    this.clearSelection();
    const path = this.bookPath;
    if (!path) {
      toast("Open a book first.", { tone: "danger" });
      return;
    }
    try {
      const saved = await api.saveHighlight(path, {
        chapter: selection.anchor.chapter,
        block: selection.anchor.block,
        start: selection.anchor.start,
        end: selection.anchor.end,
        text: selection.anchor.text,
        colour,
      });
      if (this.bookPath !== path) {
        return;
      }
      this.upsertHighlight(saved);
      this.repaintHighlights();
      this.renderHighlightList();
      toast("Highlight saved.");
    } catch (error) {
      toast(
        storageErrorMessage(error, "The highlight could not be saved to your account."),
        { tone: "danger" },
      );
    }
  }

  private openHighlightPopup(
    highlight: Highlight,
    rect: { left: number; top: number; width: number; height: number },
  ): void {
    this.closeSelectionPopup();
    this.closeHighlightPopup();
    this.closeDictionaryPopup();
    const popup = document.createElement("div");
    popup.className = "reader-popup highlight-popup";
    popup.setAttribute("role", "menu");
    popup.setAttribute("aria-label", "Highlight actions");

    const editRow = document.createElement("div");
    editRow.className = "selection-highlight";
    const label = document.createElement("span");
    label.className = "reader-popup-label";
    label.textContent = "Edit colour";
    editRow.append(
      label,
      this.swatchRow(highlight.colour, (colour) => void this.changeHighlightColour(highlight, colour)),
    );
    popup.append(editRow);

    const actions = document.createElement("div");
    actions.className = "selection-actions highlight-actions";
    const addNote = this.popupButton("Add note");
    addNote.addEventListener("click", () => {
      const existing = notesForHighlight(this.notes, highlight.id)[0] ?? null;
      this.closeHighlightPopup();
      this.openNoteEditor(
        {
          chapter: highlight.chapter,
          block: highlight.block,
          start: highlight.start,
          end: highlight.end,
          text: highlight.text,
        },
        highlight,
        existing,
        rect,
      );
    });
    const copy = this.popupButton("Copy");
    copy.addEventListener("click", () => {
      this.closeHighlightPopup();
      void this.copyWithToast(highlight.text, "Copied to the clipboard.");
    });
    const share = this.popupButton("Share");
    share.addEventListener("click", () => {
      this.closeHighlightPopup();
      void this.shareText(highlight.text, this.bookTitle.textContent ?? "Pagefold");
    });
    const remove = this.popupButton("Delete", "is-danger");
    holdToConfirm(remove, { onConfirm: () => void this.deleteHighlight(highlight) });
    actions.append(addNote, copy, share, remove);
    popup.append(actions);

    this.highlightPopup = popup;
    this.element.append(popup);
    this.registerPopup(popup);
    this.placePopupOnRect(popup, rect);
    playMotion(popup, "panel-open");
    anchorMotionRect(popup, rect);
  }

  private async changeHighlightColour(highlight: Highlight, colour: string): Promise<void> {
    this.closeHighlightPopup();
    const path = this.bookPath;
    if (!path) {
      toast("Open a book first.", { tone: "danger" });
      return;
    }
    try {
      const saved = await api.updateHighlight(path, highlight.id, colour);
      if (this.bookPath !== path) {
        return;
      }
      this.upsertHighlight(saved);
      this.repaintHighlights();
      this.renderHighlightList();
      toast("Highlight colour changed.");
    } catch (error) {
      toast(storageErrorMessage(error, "The highlight colour could not be changed."), {
        tone: "danger",
      });
    }
  }

  private async deleteHighlight(highlight: Highlight): Promise<void> {
    this.closeHighlightPopup();
    const path = this.bookPath;
    if (!path) {
      toast("Open a book first.", { tone: "danger" });
      return;
    }
    try {
      await api.removeHighlight(path, highlight.id);
      if (this.bookPath !== path) {
        return;
      }
      this.highlights = this.highlights.filter((item) => item.id !== highlight.id);
      this.notes = this.notes.filter((note) => note.highlight !== highlight.id);
      this.repaintHighlights();
      const row = Array.from(this.highlightList.querySelectorAll<HTMLElement>(".highlight-jump"))
        .find((node) => node.dataset.id === highlight.id)
        ?.closest("li") ?? null;
      toast("Highlight deleted.");
      collapseRow(row, () => this.renderHighlightList());
    } catch (error) {
      toast(storageErrorMessage(error, "The highlight could not be deleted."), {
        tone: "danger",
      });
    }
  }

  private openNoteEditor(
    anchor: { chapter: number; block: number; start: number; end: number; text: string },
    highlight: Highlight | null,
    existing: Note | null,
    rect: { left: number; top: number; width: number; height: number },
  ): void {
    this.closePopup(this.noteEditor);
    const popup = document.createElement("div");
    popup.className = "reader-popup note-popup";
    popup.setAttribute("role", "dialog");
    popup.setAttribute("aria-label", "Note");
    const title = document.createElement("h3");
    title.className = "reader-popup-title";
    title.textContent = existing ? "Edit note" : "Add note";
    const quote = document.createElement("p");
    quote.className = "note-quote";
    quote.textContent = `“${anchor.text}”`;
    const area = document.createElement("textarea");
    area.className = "ctl-input reader-note-input";
    area.rows = 4;
    area.maxLength = 2000;
    area.placeholder = "Write a note";
    area.setAttribute("aria-label", "Your note");
    area.value = existing?.text ?? "";
    const actions = document.createElement("div");
    actions.className = "reader-popup-actions";
    const save = this.popupButton("Save", "is-primary");
    save.addEventListener("click", () => {
      void this.saveNoteFromEditor(anchor, highlight, existing, area.value, popup);
    });
    actions.append(save);
    if (existing) {
      const remove = this.popupButton("Delete note", "is-danger");
      holdToConfirm(remove, { onConfirm: () => void this.deleteNote(existing, popup) });
      actions.append(remove);
    }
    const cancel = this.popupButton("Cancel");
    cancel.addEventListener("click", () => this.closePopup(popup));
    actions.append(cancel);
    popup.append(title, quote, area, actions);
    this.noteEditor = popup;
    this.element.append(popup);
    this.registerPopup(popup);
    this.placePopupOnRect(popup, rect);
    playMotion(popup, "panel-open");
    anchorMotionRect(popup, rect);
    window.setTimeout(() => area.focus(), 0);
  }

  private async saveNoteFromEditor(
    anchor: { chapter: number; block: number; start: number; end: number; text: string },
    highlight: Highlight | null,
    existing: Note | null,
    value: string,
    popup: HTMLElement,
  ): Promise<void> {
    const path = this.bookPath;
    if (!path) {
      toast("Open a book first.", { tone: "danger" });
      return;
    }
    const text = value.trim();
    if (!text) {
      toast("Write a note first.", { tone: "danger" });
      return;
    }
    try {
      let target = highlight;
      if (!target) {
        const saved = await api.saveHighlight(path, {
          chapter: anchor.chapter,
          block: anchor.block,
          start: anchor.start,
          end: anchor.end,
          text: anchor.text,
          colour: "yellow",
        });
        if (this.bookPath !== path) {
          return;
        }
        target = saved;
        this.upsertHighlight(saved);
      }
      const note = await api.saveNote(path, {
        id: existing?.id,
        chapter: anchor.chapter,
        block: anchor.block,
        start: anchor.start,
        end: anchor.end,
        text,
        highlight: target.id,
      });
      if (this.bookPath !== path) {
        return;
      }
      this.notes = [...this.notes.filter((item) => item.id !== note.id), note];
      this.repaintHighlights();
      this.renderHighlightList();
      this.closePopup(popup);
      toast("Note saved.");
    } catch (error) {
      toast(storageErrorMessage(error, "The note could not be saved to your account."), {
        tone: "danger",
      });
    }
  }

  private async deleteNote(note: Note, popup: HTMLElement): Promise<void> {
    const path = this.bookPath;
    if (!path) {
      toast("Open a book first.", { tone: "danger" });
      return;
    }
    try {
      await api.removeNote(path, note.id);
      if (this.bookPath !== path) {
        return;
      }
      this.notes = this.notes.filter((item) => item.id !== note.id);
      const line =
        Array.from(this.highlightList.querySelectorAll<HTMLElement>(".highlight-jump"))
          .find((node) => node.dataset.id === note.highlight)
          ?.querySelector<HTMLElement>(".highlight-note") ?? null;
      this.closePopup(popup);
      toast("Note removed.");
      collapseRow(line, () => this.renderHighlightList());
    } catch (error) {
      toast(storageErrorMessage(error, "The note could not be deleted."), { tone: "danger" });
    }
  }

  private async copyText(text: string): Promise<boolean> {
    try {
      if (typeof api.writeClipboard === "function") {
        const copied = await api.writeClipboard(text);
        if (copied) {
          return true;
        }
      }
    } catch {
      // The browser copy path below is still worth a try.
    }
    return copyToClipboard(text);
  }

  private async copyWithToast(text: string, success: string): Promise<void> {
    const copied = await this.copyText(text);
    if (copied) {
      toast(success);
    } else {
      toast("Could not copy the text. Select it and copy it yourself.", { tone: "danger" });
    }
  }

  private async shareText(text: string, title: string): Promise<void> {
    const nav = navigator as Navigator & {
      share?: (data: { title: string; text: string }) => Promise<void>;
    };
    const share = nav.share
      ? (payload: { title: string; text: string }) => nav.share!(payload)
      : undefined;
    await shareOrCopy(
      { title, text },
      {
        share,
        copy: (value) => this.copyText(value),
        notify: (message) => toast(message),
      },
    );
  }

  private lookupSelection(selection: {
    anchor: { text: string };
    rect: { left: number; top: number; width: number; height: number };
  }): void {
    this.clearSelection();
    this.openDictionaryPopup(selection.rect, selection.anchor.text.trim());
  }

  private openDictionaryPopup(
    rect: { left: number; top: number; width: number; height: number },
    term: string,
  ): void {
    this.closeDictionaryPopup();
    const popup = document.createElement("div");
    popup.className = "reader-popup dictionary-popup";
    popup.setAttribute("role", "dialog");
    popup.setAttribute("aria-label", "Dictionary");
    const head = document.createElement("div");
    head.className = "dictionary-head";
    const word = document.createElement("h3");
    word.className = "dictionary-word";
    word.textContent = term;
    const close = this.popupButton("Close");
    close.addEventListener("click", () => this.closeDictionaryPopup());
    head.append(word, close);
    const body = document.createElement("div");
    body.className = "dictionary-body";
    const loading = document.createElement("p");
    loading.className = "dictionary-message";
    loading.textContent = "Looking up…";
    body.append(loading);
    const foot = document.createElement("div");
    foot.className = "dictionary-actions";
    const short = term.length > 24 ? "word" : `“${term}”`;
    const copy = this.popupButton(`Copy ${short}`);
    copy.addEventListener("click", () => void this.copyWithToast(term, "Copied the word."));
    foot.append(copy);
    popup.append(head, body, foot);
    this.dictionaryPopup = popup;
    this.element.append(popup);
    this.registerPopup(popup);
    this.placePopupOnRect(popup, rect);
    playMotion(popup, "panel-open");
    anchorMotionRect(popup, rect);
    void this.dictionary.lookup(term).then((result) => {
      if (this.dictionaryPopup !== popup) {
        return;
      }
      this.renderDictionaryResult(popup, term, result, rect);
    });
  }

  private renderDictionaryResult(
    popup: HTMLElement,
    term: string,
    result: DictionaryResult,
    rect: { left: number; top: number; width: number; height: number },
  ): void {
    const word = popup.querySelector<HTMLElement>(".dictionary-word");
    const body = popup.querySelector<HTMLElement>(".dictionary-body");
    if (!body) {
      return;
    }
    body.replaceChildren();
    if (!result.ok) {
      const message = document.createElement("p");
      message.className = "dictionary-message";
      message.textContent = result.message;
      body.append(message);
      this.placePopupOnRect(popup, rect);
      return;
    }
    if (word) {
      word.textContent = result.entry.term || term;
    }
    if (result.entry.pronunciation) {
      const pronunciation = document.createElement("p");
      pronunciation.className = "dictionary-pronunciation";
      pronunciation.textContent = result.entry.pronunciation;
      body.append(pronunciation);
    }
    const list = document.createElement("ol");
    list.className = "dictionary-senses";
    for (const sense of result.entry.senses.slice(0, 2)) {
      const item = document.createElement("li");
      if (sense.partOfSpeech) {
        const part = document.createElement("span");
        part.className = "dictionary-part";
        part.textContent = sense.partOfSpeech;
        item.append(part);
      }
      const text = document.createElement("span");
      text.className = "dictionary-definition";
      text.textContent = sense.definition;
      item.append(text);
      list.append(item);
    }
    body.append(list);
    if (result.cached) {
      const kept = document.createElement("p");
      kept.className = "dictionary-kept";
      kept.textContent = "Kept from your last lookup.";
      body.append(kept);
    }
    this.placePopupOnRect(popup, rect);
  }

  private openSearch(): void {
    this.openPanel(this.searchPanelEl);
    this.searchInput.focus();
    this.searchInput.select();
    if (this.searchInput.value.trim() && this.searchHits.length === 0) {
      this.scheduleSearch(this.searchInput.value);
    }
  }

  private resetSearch(): void {
    this.searchToken += 1;
    if (this.searchTimer !== null) {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    if (this.searchFlashTimer !== null) {
      window.clearTimeout(this.searchFlashTimer);
      this.searchFlashTimer = null;
    }
    this.searchHits = [];
    this.searchActive = -1;
    this.searchInput.value = "";
    this.searchStatus.textContent = "";
    this.searchResults.replaceChildren();
    this.clearMarkWrappers(".reader-search-mark");
  }

  private scheduleSearch(value: string): void {
    const query = value.trim();
    this.searchToken += 1;
    const token = this.searchToken;
    if (this.searchTimer !== null) {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    if (!query) {
      this.searchHits = [];
      this.searchActive = -1;
      this.searchStatus.textContent = "";
      this.searchResults.replaceChildren();
      return;
    }
    this.searchStatus.textContent = "Searching…";
    this.searchTimer = window.setTimeout(() => {
      this.searchTimer = null;
      void this.runSearch(query, token);
    }, 120);
  }

  private async runSearch(query: string, token: number): Promise<void> {
    const book = this.book;
    if (!book) {
      return;
    }
    const hits = await searchBookChunked(book, query, {
      cancelled: () => token !== this.searchToken || this.book !== book,
    });
    if (token !== this.searchToken || this.book !== book) {
      return;
    }
    this.searchHits = hits;
    this.searchActive = -1;
    this.searchStatus.textContent =
      hits.length === 0 ? "No matches." : `${hits.length} ${hits.length === 1 ? "hit" : "hits"}`;
    this.renderSearchResults();
  }

  private renderSearchResults(): void {
    this.searchResults.replaceChildren();
    const fragment = document.createDocumentFragment();
    this.searchHits.forEach((hit, index) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "search-hit";
      button.dataset.index = String(index);
      const chapter = document.createElement("span");
      chapter.className = "search-hit-chapter";
      chapter.textContent = hit.chapterTitle;
      const line = document.createElement("span");
      line.className = "search-hit-line";
      const before = document.createElement("span");
      before.textContent = `${hit.before}${hit.before ? " " : ""}`;
      const match = document.createElement("strong");
      match.textContent = hit.match;
      const after = document.createElement("span");
      after.textContent = `${hit.after ? " " : ""}${hit.after}`;
      line.append(before, match, after);
      button.append(chapter, line);
      button.addEventListener("click", () => this.jumpToSearchHit(index));
      item.append(button);
      fragment.append(item);
    });
    this.searchResults.append(fragment);
  }

  private sectionIndexForBlock(chapter: number, block: number): number {
    for (let index = 0; index < this.sections.length; index += 1) {
      const section = this.sections[index];
      if (!section || section.chapter !== chapter) {
        continue;
      }
      const next = this.sections[index + 1];
      const end =
        next && next.chapter === section.chapter ? next.start : Number.POSITIVE_INFINITY;
      if (block >= section.start && block < end) {
        return index;
      }
    }
    return this.sections.findIndex((section) => section.chapter === chapter);
  }

  private pageForRect(rect: DOMRect): number {
    const flowRect = this.flow.getBoundingClientRect();
    const band = this.pageWidth + this.pageGap;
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

  private pageOfResolvedRange(resolved: ResolvedHighlight): number {
    const section = this.sections[this.sectionIndex];
    const chapterEl = this.flow.querySelector<HTMLElement>(".chapter");
    if (!section || !chapterEl) {
      return 0;
    }
    for (const span of resolved.spans) {
      const block = chapterEl.children[span.block - section.start] as HTMLElement | undefined;
      if (!block) {
        continue;
      }
      const points = this.textPointsIn(block, span.localStart, span.localEnd);
      if (!points) {
        continue;
      }
      const range = document.createRange();
      range.setStart(points.startNode, points.startOffset);
      range.setEnd(points.endNode, points.endOffset);
      for (const rect of range.getClientRects()) {
        if (rect.width >= 1) {
          return this.pageForRect(rect);
        }
      }
    }
    return 0;
  }

  private jumpToSearchHit(index: number): void {
    const hit = this.searchHits[index];
    const book = this.book;
    if (!hit || !book) {
      return;
    }
    const chapter = book.chapters[hit.chapter];
    if (!chapter) {
      return;
    }
    const anchor = anchorFromChapterRange(hit.chapter, chapter, hit.start, hit.end);
    if (!anchor) {
      return;
    }
    const section = this.sectionIndexForBlock(hit.chapter, anchor.block);
    if (section < 0) {
      return;
    }
    this.searchActive = index;
    this.searchStatus.textContent = `Hit ${index + 1} of ${this.searchHits.length}`;
    for (const button of this.searchResults.querySelectorAll<HTMLElement>(".search-hit")) {
      const active = Number(button.dataset.index) === index;
      button.classList.toggle("is-active", active);
      if (active) {
        button.scrollIntoView({ block: "nearest" });
      }
    }
    this.showSection(section, 0, false);
    const resolved = resolveHighlight(book, anchor);
    const page = resolved ? this.pageOfResolvedRange(resolved) : 0;
    this.showSection(section, page, true);
    if (resolved) {
      this.flashResolvedRange(resolved, "reader-search-mark");
      if (this.searchFlashTimer !== null) {
        window.clearTimeout(this.searchFlashTimer);
      }
      this.searchFlashTimer = window.setTimeout(() => {
        this.searchFlashTimer = null;
        this.clearMarkWrappers(".reader-search-mark");
      }, 1900);
    }
  }

  private stepSearch(direction: 1 | -1): void {
    if (this.searchHits.length === 0) {
      return;
    }
    const next =
      this.searchActive < 0
        ? direction > 0
          ? 0
          : this.searchHits.length - 1
        : (this.searchActive + direction + this.searchHits.length) % this.searchHits.length;
    this.jumpToSearchHit(next);
  }

  private async jumpToHighlight(highlight: Highlight): Promise<void> {
    const book = this.book;
    if (!book) {
      return;
    }
    const located = locateHighlight(book, this.sections, highlight);
    if (!located) {
      toast("That highlight is not in this book.", { tone: "danger" });
      return;
    }
    this.showSection(located.section, 0, false);
    const page = this.pageOfResolvedRange(located.range);
    this.showSection(located.section, page, true);
    this.flashResolvedRange(located.range, "reader-highlight-flash");
    window.setTimeout(() => this.clearMarkWrappers(".reader-highlight-flash"), 1600);
  }

  private renderHighlightList(): void {
    this.highlightList.replaceChildren();
    const sorted = [...this.highlights].sort(
      (first, second) =>
        first.chapter - second.chapter ||
        first.start - second.start ||
        first.created_at - second.created_at,
    );
    this.highlightCount.textContent = sorted.length > 0 ? String(sorted.length) : "";
    if (this.highlightLoadError) {
      const failed = document.createElement("li");
      failed.className = "highlight-empty";
      failed.textContent = this.highlightLoadError;
      this.highlightList.append(failed);
      return;
    }
    if (sorted.length === 0) {
      const empty = document.createElement("li");
      empty.className = "highlight-empty";
      empty.textContent = "No highlights yet. Select words in the book to keep one.";
      this.highlightList.append(empty);
      return;
    }
    for (const highlight of sorted) {
      const item = document.createElement("li");
      item.className = "highlight-row";
      const jump = document.createElement("button");
      jump.type = "button";
      jump.className = "highlight-jump";
      jump.dataset.id = highlight.id;
      const chapter = document.createElement("span");
      chapter.className = "highlight-chapter";
      const row = this.rows.find((item) => item.chapter === highlight.chapter);
      const title =
        row?.title.trim() ||
        this.book?.chapters[highlight.chapter]?.title?.trim() ||
        `Chapter ${highlight.chapter + 1}`;
      chapter.textContent = title;
      const quote = document.createElement("span");
      quote.className = "highlight-quote";
      quote.textContent = highlight.text;
      jump.append(chapter, quote);
      const note = notesForHighlight(this.notes, highlight.id)[0];
      if (note) {
        const noteLine = document.createElement("span");
        noteLine.className = "highlight-note";
        noteLine.textContent = note.text;
        jump.append(noteLine);
      }
      const date = document.createElement("span");
      date.className = "highlight-date";
      date.textContent = highlightDate(highlight.created_at);
      jump.append(date);
      jump.setAttribute(
        "aria-label",
        `${title}: ${highlight.text}${note ? `, note ${note.text}` : ""}${date.textContent ? `, ${date.textContent}` : ""}`,
      );
      item.append(jump);
      this.highlightList.append(item);
    }
  }

  private async exportHighlights(): Promise<void> {
    if (!this.book) {
      return;
    }
    const chapterTitles = this.book.chapters.map((chapter, index) => {
      const row = this.rows.find((item) => item.chapter === index);
      return row?.title.trim() || chapter.title?.trim() || `Chapter ${index + 1}`;
    });
    const markdown = highlightsMarkdown({
      bookTitle: this.bookTitle.textContent ?? "Highlights",
      book: this.book,
      highlights: this.highlights,
      notes: this.notes,
      chapterTitles,
    });
    await this.copyWithToast(markdown, "Highlights copied as Markdown.");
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
      const target = event.target as HTMLElement;
      const anchor = target.closest<HTMLAnchorElement>("a[href]");
      if (anchor) {
        event.preventDefault();
        const href = anchor.getAttribute("href");
        const safe = href ? safeExternalUrl(href) : null;
        if (safe) {
          void api.openExternal(safe).catch(() => undefined);
        }
        return;
      }
    });

    this.stage.addEventListener("pointerdown", (event) => {
      const target = event.target as HTMLElement;
      const onLink =
        Boolean(target.closest("a[href]")) || Boolean(target.closest(".reader-highlight"));
      this.pointerStart = { x: event.clientX, y: event.clientY, onLink };
      this.dragAxis = "none";
      if (onLink || !this.compact) {
        return;
      }
      // A touch belongs to the browser's text selection: a long press selects
      // the word and Safari's handles drag to extend it. Taking the pointer
      // here would stop that. A later horizontal move still turns the page.
      if (event.pointerType === "touch" || event.pointerType === "pen") {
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
      const activeSelection = window.getSelection();
      if (
        activeSelection &&
        !activeSelection.isCollapsed &&
        activeSelection.anchorNode &&
        this.flow.contains(activeSelection.anchorNode)
      ) {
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
        this.selectTab(
          name === "marks" ? "marks" : name === "highlights" ? "highlights" : "chapters",
        );
      }
    });

    this.highlightList.addEventListener("click", (event) => {
      const jump = (event.target as HTMLElement).closest<HTMLButtonElement>(".highlight-jump");
      if (!jump?.dataset.id) {
        return;
      }
      const highlight = this.highlights.find((item) => item.id === jump.dataset.id);
      if (!highlight) {
        return;
      }
      this.closePanels();
      void this.jumpToHighlight(highlight);
    });

    this.searchInput.addEventListener("input", () => {
      this.scheduleSearch(this.searchInput.value);
    });
    this.searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.stepSearch(event.shiftKey ? -1 : 1);
      }
    });
    this.searchPrev.addEventListener("click", () => this.stepSearch(-1));
    this.searchNext.addEventListener("click", () => this.stepSearch(1));

    this.flow.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      const mark = target?.closest<HTMLElement>(".reader-highlight");
      if (!mark?.dataset.highlightId) {
        return;
      }
      const highlight = this.highlights.find((item) => item.id === mark.dataset.highlightId);
      if (!highlight) {
        return;
      }
      event.stopPropagation();
      const rect = mark.getBoundingClientRect();
      this.openHighlightPopup(highlight, {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      });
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
          .catch((error: unknown) => {
            toast(storageErrorMessage(error, "The bookmark could not be removed."), {
              tone: "danger",
            });
          })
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
    // Escape closes a tool popup first, then the panels, then leaves the book.
    if (event.key === "Escape") {
      event.preventDefault();
      if (
        this.selectionPopup ||
        this.highlightPopup ||
        this.noteEditor ||
        this.dictionaryPopup
      ) {
        this.closeToolPopups();
        return;
      }
      if (!this.listenPanelEl.hidden || !this.searchPanelEl.hidden) {
        this.closePanels();
        return;
      }
      if (this.pdfMode) {
        this.leavePdfView();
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
        target.isContentEditable ||
        Boolean(target.closest?.(".reader-popup")))
    ) {
      return;
    }
    // Shift and the arrow keys belong to the browser, so keyboard selection
    // grows without turning the page. A selection on the page also keeps the
    // arrow keys and the letter shortcuts for itself.
    if (event.shiftKey) {
      return;
    }
    const selected = window.getSelection();
    if (
      selected &&
      !selected.isCollapsed &&
      selected.anchorNode &&
      this.flow.contains(selected.anchorNode)
    ) {
      return;
    }
    if (this.pdfMode) {
      switch (event.key) {
        case "ArrowRight":
        case "PageDown":
        case " ":
          event.preventDefault();
          void this.pdfPages?.step(1);
          return;
        case "ArrowLeft":
        case "PageUp":
          event.preventDefault();
          void this.pdfPages?.step(-1);
          return;
      }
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
      case "[": {
        event.preventDefault();
        const step = previousChapterStep(this.rows, this.sectionIndex);
        if (step?.kind === "section") {
          this.goToSection(step.section, 0);
        }
        break;
      }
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
