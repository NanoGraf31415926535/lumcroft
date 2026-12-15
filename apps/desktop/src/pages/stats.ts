// The Stats screen: minutes read, books, pages, the current streak and a
// small bar chart of the last 30 days. It is loaded only when it opens.

import { currentLanguage } from "../i18n";
import "../stats.css";
import { api, errorMessage } from "../api";
import { emptyDrawing } from "../empty-drawing";
import { icon, ICON_SIZE } from "../icons";
import { formatDuration } from "../reading";
import { summarizeStats } from "../stats";
import type { ReadingStatsDay } from "../types";
import { element } from "./mod";
import type { PageHandlers, PageState } from "./mod";

const COUNTS_NOTE =
  "Time counts only while the reader is open and the window is focused, in whole seconds. It is saved every 30 seconds and when the reader closes. Each page turn counts as one page. A book counts as finished when you reach its end card. This week starts on Monday; this month starts on the first.";

function statCard(label: string, value: string, note: string): HTMLElement {
  const card = element("div", "stats-card");
  card.append(
    element("p", "stats-card-label", label),
    element("p", "stats-card-value", value),
    element("p", "stats-card-note", note),
  );
  return card;
}

function chart(summary: ReturnType<typeof summarizeStats>): HTMLElement {
  const section = element("section", "stats-section");
  const head = element("div", "stats-section-head");
  head.append(
    element("h2", "section-title", "Last 30 days"),
    element(
      "p",
      "stats-section-note",
      summary.totalSeconds > 0
        ? "Bar height is the minutes read on each day."
        : "No reading in the last 30 days yet.",
    ),
  );
  section.append(head);

  const max = Math.max(...summary.days.map((day) => day.seconds), 1);
  const bars = element("div", "stats-chart");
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
    const slot = element("div", "stats-day");
    slot.classList.toggle("is-today", day.today);
    slot.classList.toggle("is-empty", day.seconds <= 0);
    const bar = element("span", "stats-bar");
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

  const axis = element("div", "stats-axis");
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

function dashboard(rows: ReadingStatsDay[], state: PageState, body: HTMLElement): void {
  const summary = summarizeStats(rows, state.books);

  const timeGrid = element("div", "stats-grid");
  timeGrid.append(
    statCard("Today", formatDuration(summary.todaySeconds), "Minutes read today"),
    statCard("This week", formatDuration(summary.weekSeconds), "Since Monday"),
    statCard("This month", formatDuration(summary.monthSeconds), "Since the first"),
    statCard("Total", formatDuration(summary.totalSeconds), "All time in your account"),
  );
  body.append(timeGrid);

  const bookGrid = element("div", "stats-grid stats-grid-books");
  bookGrid.append(
    statCard(
      "Books finished",
      String(summary.booksFinished),
      summary.booksFinished === 1 ? "book" : "books",
    ),
    statCard(
      "In progress",
      String(summary.booksInProgress),
      summary.booksInProgress === 1 ? "book started" : "books started",
    ),
    statCard(
      "Pages turned",
      String(summary.totalPages),
      `${summary.pagesToday} today`,
    ),
    statCard(
      "Current streak",
      `${summary.streak}`,
      summary.streak === 1 ? "day in a row" : "days in a row",
    ),
  );
  body.append(bookGrid);

  body.append(chart(summary));

  const note = element("p", "stats-note");
  note.append(icon("check", { size: ICON_SIZE.inline }), document.createTextNode(COUNTS_NOTE));
  body.append(note);
}

export function statsPage(state: PageState, handlers: PageHandlers): HTMLElement {
  void handlers;
  const page = element("div", "page stats-page");

  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const title = element("div", "title-row");
  title.append(icon("chart", { size: ICON_SIZE.header, className: "page-icon" }));
  title.append(element("h1", "greeting", "Stats"));
  words.append(
    title,
    element("p", "subtle", "The time, pages and books kept in your account."),
  );
  head.append(words);
  page.append(head);

  const body = element("div", "stats-body");
  const loading = element("div", "stats-loading stats-skeleton");
  loading.setAttribute("role", "status");
  loading.setAttribute("aria-label", "Gathering your reading stats.");
  for (let line = 0; line < 4; line += 1) {
    loading.append(element("span", "skeleton-line"));
  }
  body.append(loading);
  page.append(body);

  void api
    .readingStats()
    .then((rows) => {
      if (!page.isConnected) {
        return;
      }
      body.replaceChildren();
      dashboard(rows, state, body);
    })
    .catch((error) => {
      if (!page.isConnected) {
        return;
      }
      const failed = element("div", "empty-state is-inline stats-failed");
      failed.append(emptyDrawing("library"));
      failed.append(
        element("h2", undefined, "Your stats could not be loaded"),
        element("p", undefined, errorMessage(error)),
      );
      body.replaceChildren(failed);
    });

  return page;
}
