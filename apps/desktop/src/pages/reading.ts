// The Reading page: today, this week, this month, all time, books, pages,
// the streak, the 30-day chart and a pace from the reader's own sessions.
// It is the one reading record in the rail; the old Stats page is merged here.

import { currentLanguage } from "../i18n";
import { api, errorMessage } from "../api";
import { emptyDrawing } from "../empty-drawing";
import { icon, ICON_SIZE } from "../icons";
import { formatDuration, summarize } from "../reading";
import { summarizeStats } from "../stats";
import type { ReadingSession, ReadingStatsDay } from "../types";
import { element } from "./mod";
import type { PageHandlers, PageState } from "./mod";
import { live } from "../platform";
import { setOdometer } from "../transitions";

const COUNTS_NOTE =
  "Time counts only while the reader is open and the window is focused, in whole seconds. It is saved every 30 seconds and when the reader closes. Each page turn counts as one page. A book counts as finished when you reach its end card. This week starts on Monday; this month starts on the first.";

const STORAGE_NOTE = "Reading stats are kept with your shelf in your account.";

function stat(label: string, value: string, note: string): HTMLElement {
  const card = element("div", "reading-stat");
  const valueEl = element("p", "reading-stat-value");
  card.append(
    element("p", "reading-stat-label", label),
    valueEl,
    element("p", "reading-stat-note", note),
  );
  setOdometer(valueEl, value, true);
  return card;
}

function chart(summary: ReturnType<typeof summarizeStats>): HTMLElement {
  const section = element("section", "reading-section");
  const head = element("div", "section-head");
  head.append(
    element("h2", "section-title", "Last 30 days"),
    element(
      "p",
      "toolbar-note",
      summary.totalSeconds > 0
        ? "Bar height is the minutes read on each day."
        : "No reading in the last 30 days yet.",
    ),
  );
  section.append(head);

  const max = Math.max(...summary.days.map((day) => day.seconds), 1);
  const bars = element("div", "reading-chart");
  bars.setAttribute("role", "img");
  bars.setAttribute(
    "aria-label",
    summary.days
      .map((day) => {
        const label = day.date.toLocaleDateString(currentLanguage(), {
          day: "numeric",
          month: "short",
        });
        return day.seconds > 0
          ? `${label}: ${formatDuration(day.seconds)}, ${day.pages} ${day.pages === 1 ? "page" : "pages"}`
          : `${label}: no reading`;
      })
      .join(". "),
  );
  for (const day of summary.days) {
    const slot = element("div", "reading-day");
    slot.classList.toggle("is-today", day.today);
    slot.classList.toggle("is-empty", day.seconds <= 0);
    const bar = element("span", "reading-bar");
    bar.style.height = `${day.seconds > 0 ? Math.max(6, (day.seconds / max) * 100) : 2}%`;
    const label = day.date.toLocaleDateString(currentLanguage(), {
      day: "numeric",
      month: "short",
    });
    bar.title =
      day.seconds > 0
        ? `${label}: ${formatDuration(day.seconds)}, ${day.pages} ${day.pages === 1 ? "page" : "pages"}`
        : `${label}: no reading`;
    slot.append(bar);
    bars.append(slot);
  }
  section.append(bars);

  const axis = element("div", "reading-axis");
  const first = summary.days[0];
  axis.append(
    element(
      "span",
      undefined,
      first
        ? first.date.toLocaleDateString(currentLanguage(), { day: "numeric", month: "short" })
        : "",
    ),
    element("span", undefined, "Today"),
  );
  section.append(axis);
  return section;
}

function totals(summary: ReturnType<typeof summarizeStats>, sessions: ReadingSession[]): HTMLElement {
  const section = element("section", "reading-section reading-totals");
  section.append(element("h2", "section-title", "Totals"));
  const list = element("dl", "reading-facts");
  const fact = (name: string, value: string) => {
    const wrap = element("div", "reading-fact");
    wrap.append(element("dt", undefined, name), element("dd", undefined, value));
    list.append(wrap);
  };
  const pace = summarize(sessions, summary.booksFinished);
  fact("Time", formatDuration(summary.totalSeconds));
  fact("Pages", `${summary.totalPages} ${summary.totalPages === 1 ? "page" : "pages"}`);
  fact(
    "Sessions",
    `${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}`,
  );
  if (pace.speed) {
    fact("Pace", `${pace.speed.pagesPerMinute.toFixed(1)} pages a minute`);
    if (pace.speed.wordsPerMinute > 0) {
      fact("Words a minute", String(Math.round(pace.speed.wordsPerMinute)));
    }
  } else {
    fact("Pace", "Not enough reading yet");
  }
  section.append(list);
  return section;
}

function emptyReading(handlers: PageHandlers): HTMLElement {
  const empty = element("div", "empty-state reading-empty");
  empty.append(emptyDrawing("reading"));
  empty.append(
    element("h2", undefined, "No reading yet"),
    element(
      "p",
      undefined,
      live
        ? "Open a book and turn a page. Your sessions appear here with your shelf."
        : "Open a book and turn a page. Your sessions appear here, kept in your account.",
    ),
  );
  const row = element("div", "pill-row");
  const read = element("button", "button primary", "Read a book");
  read.type = "button";
  read.prepend(icon("read", { size: ICON_SIZE.inline }));
  read.addEventListener("click", handlers.goLibrary);
  const file = element("button", "button", "Open a file");
  file.type = "button";
  file.prepend(icon("plus", { size: ICON_SIZE.inline }));
  file.addEventListener("click", handlers.openFile);
  row.append(read, file);
  empty.append(row);
  return empty;
}

export function readingPage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page reading-page");

  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const title = element("div", "title-row");
  title.append(icon("chart", { size: ICON_SIZE.header, className: "page-icon" }));
  title.append(element("h1", "greeting", "Reading"));
  words.append(
    title,
    element("p", "subtle", "The time you spent in books, the books you finished, and the pace you read at."),
  );
  head.append(words);
  page.append(head);

  const body = element("div", "reading-body");
  const loading = element("div", "reading-loading reading-skeleton");
  loading.setAttribute("role", "status");
  loading.setAttribute("aria-label", "Gathering your reading.");
  for (let line = 0; line < 4; line += 1) {
    loading.append(element("span", "skeleton-line"));
  }
  body.append(loading);
  page.append(body);

  const note = element("p", "reading-privacy");
  note.append(icon("check", { size: ICON_SIZE.inline }), document.createTextNode(COUNTS_NOTE));
  page.append(note);

  void Promise.all([api.readingStats(), api.readingSessions()])
    .then(([rows, sessions]: [ReadingStatsDay[], ReadingSession[]]) => {
      if (!page.isConnected) {
        return;
      }
      body.replaceChildren();
      const summary = summarizeStats(rows, state.books);
      if (rows.length === 0 && sessions.length === 0) {
        body.append(emptyReading(handlers));
        body.append(element("p", "reading-storage-note", STORAGE_NOTE));
      }
      const timeGrid = element("div", "reading-stats");
      timeGrid.append(
        stat("Today", formatDuration(summary.todaySeconds), "Minutes read today"),
        stat("This week", formatDuration(summary.weekSeconds), "Since Monday"),
        stat("This month", formatDuration(summary.monthSeconds), "Since the first"),
        stat("Total", formatDuration(summary.totalSeconds), "All time in your account"),
      );
      const bookGrid = element("div", "reading-stats reading-stats-books");
      bookGrid.append(
        stat(
          "Books finished",
          String(summary.booksFinished),
          summary.booksFinished === 1 ? "book" : "books",
        ),
        stat(
          "In progress",
          String(summary.booksInProgress),
          summary.booksInProgress === 1 ? "book started" : "books started",
        ),
        stat("Pages turned", String(summary.totalPages), `${summary.pagesToday} today`),
        stat(
          "Current streak",
          `${summary.streak}`,
          summary.streak === 1 ? "day in a row" : "days in a row",
        ),
      );
      body.append(timeGrid, bookGrid, chart(summary), totals(summary, sessions));
    })
    .catch((error) => {
      if (!page.isConnected) {
        return;
      }
      const failed = element("div", "empty-state is-inline reading-failed");
      failed.append(emptyDrawing("library"));
      failed.append(
        element("h2", undefined, "Your reading could not be loaded"),
        element("p", undefined, errorMessage(error)),
      );
      body.replaceChildren(failed);
    });

  return page;
}
