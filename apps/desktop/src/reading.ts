// The reading record: sessions added up, the pace of a reader, and the time
// left in a book. Every rule is a plain function, so a test can check it
// without a window.
//
// A session is kept in seconds since the Unix epoch. A day is a local day, so
// the bars follow the clock on the wall and not UTC.

import type { Block, Document, ReadingSession } from "./types";

/// One bar of the 14 day chart.
export interface ReadingDay {
  /// Stable local date, such as 2026-12-14.
  key: string;
  /// Midnight of the day, for a label.
  date: Date;
  seconds: number;
  pages: number;
  today: boolean;
}

/// A reading pace, from one session or from many.
export interface ReadingSpeed {
  pagesPerMinute: number;
  wordsPerMinute: number;
  seconds: number;
  pages: number;
  words: number;
  /// True while the record is too small to call a settled pace.
  estimate: boolean;
}

export interface ReadingSummary {
  todaySeconds: number;
  todayPages: number;
  weekSeconds: number;
  weekPages: number;
  totalSeconds: number;
  totalPages: number;
  totalWords: number;
  totalSessions: number;
  finishedBooks: number;
  /// Days in a row with reading, up to today or yesterday.
  streak: number;
  days: ReadingDay[];
  speed: ReadingSpeed | null;
}

/// How long a session lasted, never below zero.
export function sessionSeconds(session: Pick<ReadingSession, "start" | "end">): number {
  return Math.max(0, Math.floor(session.end) - Math.floor(session.start));
}

/// The local date of a moment, as a key that sorts by day.
export function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/// Midnight at the start of the local day that holds `date`.
export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/// The pace of reading, from the sessions that have both time and pages.
///
/// A session shorter than five seconds says little about a pace, so it is left
/// out. The answer is `null` when no session has enough for even a first
/// estimate.
export function speedOf(sessions: ReadingSession[]): ReadingSpeed | null {
  const useful = sessions.filter(
    (session) => sessionSeconds(session) >= 5 && session.pages > 0,
  );
  if (useful.length === 0) {
    return null;
  }
  const seconds = useful.reduce((total, session) => total + sessionSeconds(session), 0);
  const pages = useful.reduce((total, session) => total + session.pages, 0);
  const words = useful.reduce((total, session) => total + session.words, 0);
  const minutes = seconds / 60;
  return {
    pagesPerMinute: pages / minutes,
    wordsPerMinute: words > 0 ? words / minutes : 0,
    seconds,
    pages,
    words,
    // Two sessions of a few minutes make a pace. One short stretch is a guess.
    estimate: useful.length < 2 || seconds < 120 || pages < 3,
  };
}

/// Add up the sessions for the Reading page.
export function summarize(
  sessions: ReadingSession[],
  finishedBooks: number,
  now: number = Date.now(),
): ReadingSummary {
  const today = startOfDay(new Date(now));
  const days: ReadingDay[] = [];
  const byKey = new Map<string, ReadingDay>();
  for (let back = 13; back >= 0; back -= 1) {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back);
    const day: ReadingDay = {
      key: dayKey(date),
      date,
      seconds: 0,
      pages: 0,
      today: back === 0,
    };
    days.push(day);
    byKey.set(day.key, day);
  }

  let totalSeconds = 0;
  let totalPages = 0;
  let totalWords = 0;
  let totalSessions = 0;
  const daySet = new Set<string>();
  for (const session of sessions) {
    const seconds = sessionSeconds(session);
    if (seconds <= 0) {
      continue;
    }
    totalSessions += 1;
    totalSeconds += seconds;
    totalPages += Math.max(0, session.pages);
    totalWords += Math.max(0, session.words);
    const day = byKey.get(dayKey(new Date(session.start * 1000)));
    if (day) {
      day.seconds += seconds;
      day.pages += Math.max(0, session.pages);
    }
    daySet.add(dayKey(new Date(session.start * 1000)));
  }

  const week = days.slice(-7);
  // A streak may start yesterday when today has no reading yet, so a reader
  // does not lose it at midnight.
  let cursor = new Date(today);
  if (!byKey.get(dayKey(cursor)) || !daySet.has(dayKey(cursor))) {
    cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  }
  let streak = 0;
  while (daySet.has(dayKey(cursor))) {
    streak += 1;
    cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() - 1);
  }

  return {
    todaySeconds: byKey.get(dayKey(today))?.seconds ?? 0,
    todayPages: byKey.get(dayKey(today))?.pages ?? 0,
    weekSeconds: week.reduce((total, day) => total + day.seconds, 0),
    weekPages: week.reduce((total, day) => total + day.pages, 0),
    totalSeconds,
    totalPages,
    totalWords,
    totalSessions,
    finishedBooks,
    streak,
    days,
    speed: speedOf(sessions),
  };
}

/// Time in words. A short stretch shows seconds; a minute or more shows
/// minutes and then hours.
export function formatDuration(seconds: number, options: { short?: boolean } = {}): string {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) {
    if (options.short) {
      return `${whole} sec`;
    }
    return whole === 1 ? "1 second" : `${whole} seconds`;
  }
  if (whole < 3600) {
    const minutes = Math.max(1, Math.round(whole / 60));
    return `${minutes} min`;
  }
  const hours = Math.floor(whole / 3600);
  const minutes = Math.round((whole % 3600) / 60);
  if (minutes === 0) {
    return hours === 1 ? "1 h" : `${hours} h`;
  }
  return `${hours} h ${minutes} min`;
}

/// The minutes left in a book at this pace, from the pages left.
export function leftMinutes(pagesLeft: number, speed: ReadingSpeed | null): number | null {
  if (!speed || speed.pagesPerMinute <= 0 || pagesLeft <= 0) {
    return 0;
  }
  return pagesLeft / speed.pagesPerMinute;
}

/// The time left in words. A first session says "About", because it is an
/// estimate, and every estimate says so.
export function timeLeftText(
  pagesLeft: number,
  speed: ReadingSpeed | null,
): { text: string; estimate: boolean } | null {
  const minutes = leftMinutes(pagesLeft, speed);
  if (minutes === null || !speed) {
    return null;
  }
  if (minutes < 1) {
    return { text: "Less than a minute left", estimate: speed.estimate };
  }
  const core = formatDuration(minutes * 60);
  return {
    text: speed.estimate ? `About ${core} left` : `${core} left`,
    estimate: speed.estimate,
  };
}

function wordsIn(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function blockWords(block: Block): number {
  switch (block.type) {
    case "heading":
    case "paragraph":
    case "quote":
      return wordsIn(block.content.text);
    case "list":
      return block.items.reduce((total, item) => total + wordsIn(item.text), 0);
    case "code":
      return wordsIn(block.text);
    case "footnote":
      return wordsIn(block.content.text);
    case "table":
      return [...block.header, ...block.rows.flat()].reduce(
        (total, cell) => total + wordsIn(cell.text),
        0,
      );
    case "image":
    case "divider":
      return 0;
  }
}

/// Pages left in a book, from the share that is read.
export function pagesLeft(total: number, percent: number): number {
  const read = Math.min(1, Math.max(0, percent));
  return Math.max(0, total * (1 - read));
}

/// How many pages a chapter holds, from its share of the words.
export function chapterPages(totalPages: number, chapterWords: number, bookWords: number): number {
  if (totalPages <= 0 || chapterWords <= 0 || bookWords <= 0) {
    return 0;
  }
  return (totalPages * chapterWords) / bookWords;
}

/// Pages left in a chapter, from the page inside it that is open.
export function chapterPagesLeft(chapterPages: number, page: number): number {
  if (chapterPages <= 0) {
    return 0;
  }
  return Math.max(0, chapterPages - Math.max(0, page) - 1);
}

/// Words in a document, by the same rule the Rust side uses.
export function wordsInDocument(book: Document): number {
  return book.chapters.reduce(
    (total, chapter) =>
      total + chapter.blocks.reduce((count, block) => count + blockWords(block), 0),
    0,
  );
}

/// Words per page of a book, for the words in a session.
export function wordsPerPage(words: number, pages: number): number {
  if (words <= 0 || pages <= 0) {
    return 0;
  }
  return words / pages;
}
