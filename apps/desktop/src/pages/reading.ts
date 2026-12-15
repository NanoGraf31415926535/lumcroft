// The Reading page: today, this week, the last 14 days, and a pace from the
// reader's own sessions. Every number comes from the shelf on this machine.

import { currentLanguage } from "../i18n";
import { api, errorMessage } from "../api";
import { emptyDrawing } from "../empty-drawing";
import { icon, ICON_SIZE } from "../icons";
import { formatDuration, summarize } from "../reading";
import type { ReadingSummary } from "../reading";
import type { ReadingSession } from "../types";
import { element } from "./mod";
import type { PageHandlers, PageState } from "./mod";

import { live } from "../platform";

const PRIVACY = live
  ? "Reading stats stay on this machine in the shelf file. Nothing leaves it."
  : "Reading stats are kept in your account and sync between your devices.";

function finishedBooks(state: PageState): number {
  return state.books.filter(
    (entry) => entry.last_opened > 0 && entry.position.percent >= 0.995,
  ).length;
}

function stat(label: string, value: string, note: string): HTMLElement {
  const card = element("div", "reading-stat");
  card.append(
    element("p", "reading-stat-label", label),
    element("p", "reading-stat-value", value),
    element("p", "reading-stat-note", note),
  );
  return card;
}

function chart(summary: ReadingSummary): HTMLElement {
  const section = element("section", "reading-section");
  const head = element("div", "section-head");
  head.append(
    element("h2", "section-title", "Last 14 days"),
    element(
      "p",
      "toolbar-note",
      summary.days.reduce((total, day) => total + day.seconds, 0) > 0
        ? "Each bar is one day."
        : "No reading in the last two weeks.",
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
          ? `${label}: ${formatDuration(day.seconds)}`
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
    bar.title =
      day.seconds > 0
        ? `${day.date.toLocaleDateString(currentLanguage(), {
            day: "numeric",
            month: "short",
          })}: ${formatDuration(day.seconds)}`
        : `${day.date.toLocaleDateString(currentLanguage(), {
            day: "numeric",
            month: "short",
          })}: no reading`;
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

function totals(summary: ReadingSummary): HTMLElement {
  const section = element("section", "reading-section reading-totals");
  section.append(element("h2", "section-title", "All time"));
  const list = element("dl", "reading-facts");
  const fact = (name: string, value: string) => {
    const wrap = element("div", "reading-fact");
    wrap.append(element("dt", undefined, name), element("dd", undefined, value));
    list.append(wrap);
  };
  fact("Time", formatDuration(summary.totalSeconds));
  fact(
    "Pages",
    `${summary.totalPages} ${summary.totalPages === 1 ? "page" : "pages"}`,
  );
  fact(
    "Sessions",
    `${summary.totalSessions} ${summary.totalSessions === 1 ? "session" : "sessions"}`,
  );
  if (summary.speed) {
    fact("Pages a minute", summary.speed.pagesPerMinute.toFixed(1));
    if (summary.speed.wordsPerMinute > 0) {
      fact("Words a minute", String(Math.round(summary.speed.wordsPerMinute)));
    }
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
        ? "Open a book and turn a page. Your sessions appear here, and they stay on this machine."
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
    element("p", "subtle", "The time you spent in books, and the pace you read at."),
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

  const privacy = element("p", "reading-privacy");
  privacy.append(icon("check", { size: ICON_SIZE.inline }), document.createTextNode(PRIVACY));
  page.append(privacy);

  void api
    .readingSessions()
    .then((sessions: ReadingSession[]) => {
      if (!page.isConnected) {
        return;
      }
      body.replaceChildren();
      if (sessions.length === 0) {
        body.append(emptyReading(handlers));
        return;
      }
      const summary = summarize(sessions, finishedBooks(state));
      const stats = element("div", "reading-stats");
      stats.append(
        stat("Today", formatDuration(summary.todaySeconds), `${summary.todayPages} pages`),
        stat("This week", formatDuration(summary.weekSeconds), `${summary.weekPages} pages`),
        stat(
          "Books finished",
          String(summary.finishedBooks),
          summary.finishedBooks === 1 ? "book" : "books",
        ),
        stat(
          "Streak",
          `${summary.streak}`,
          summary.streak === 1 ? "day in a row" : "days in a row",
        ),
      );
      body.append(stats, chart(summary), totals(summary));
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
