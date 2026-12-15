// The reading stats rules: the focused clock of the reader, the daily rows
// from the account, and the 30 day chart.
//
// Time counts only while the reader is open and the window is focused, in
// whole seconds. A page turn counts as one page, and a book counts as finished
// when the reader reaches its end card. Everything is a plain function or a
// small clock, so a test can check every rule without a window.

import { dayKey } from "./reading";
import type { LibraryEntry, ReadingStatsDay } from "./types";

/// One day of the 30 day bar chart.
export interface StatsDay {
  key: string;
  date: Date;
  seconds: number;
  pages: number;
  books_finished: number;
  today: boolean;
}

/// Everything the Stats screen shows.
export interface StatsSummary {
  todaySeconds: number;
  weekSeconds: number;
  monthSeconds: number;
  totalSeconds: number;
  pagesToday: number;
  totalPages: number;
  booksFinished: number;
  booksInProgress: number;
  /// Consecutive days with reading, up to today or yesterday.
  streak: number;
  days: StatsDay[];
}

/// One batch of reading to add to a daily row.
export interface StatsBatch {
  date: string;
  seconds: number;
  pages: number;
  books_finished: number;
}

/// The reader's stats clock. Focus starts it, focus loss stops it, and `take`
/// returns only the whole seconds read since the last take.
export class ReadingStatsClock {
  private activeSince: number | null = null;
  private carryMs = 0;
  private seconds = 0;
  private pages = 0;
  private booksFinished = 0;

  /// The window gained or lost focus. Time is kept in whole seconds.
  setFocused(focused: boolean, at: number): void {
    if (focused) {
      if (this.activeSince === null) {
        this.activeSince = at;
      }
      return;
    }
    if (this.activeSince !== null) {
      this.addElapsed(at);
      this.activeSince = null;
    }
  }

  get isRunning(): boolean {
    return this.activeSince !== null;
  }

  /// One page turned by the reader.
  pageTurn(count = 1): void {
    const whole = Math.max(0, Math.trunc(count));
    this.pages += whole;
  }

  /// The reader reached the end card of the book.
  finishBook(): void {
    this.booksFinished += 1;
  }

  /// The whole seconds read and pages turned since the last take. The clock
  /// keeps running when it was running, so a 30 second flush never stops it.
  take(at: number): StatsBatch | null {
    if (this.activeSince !== null) {
      this.addElapsed(at);
    }
    if (this.seconds === 0 && this.pages === 0 && this.booksFinished === 0) {
      return null;
    }
    const batch: StatsBatch = {
      date: dayKey(new Date(at)),
      seconds: this.seconds,
      pages: this.pages,
      books_finished: this.booksFinished,
    };
    this.seconds = 0;
    this.pages = 0;
    this.booksFinished = 0;
    return batch;
  }

  private addElapsed(at: number): void {
    if (this.activeSince === null) {
      return;
    }
    const total = this.carryMs + Math.max(0, at - this.activeSince);
    const whole = Math.floor(total / 1000);
    this.seconds += whole;
    this.carryMs = total - whole * 1000;
    this.activeSince = at;
  }
}

function parseDay(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) {
    return null;
  }
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

/// Add up the daily rows and the shelf into the Stats screen summary.
///
/// `week` starts on Monday and `month` on the first of the local month. The
/// chart always holds the 30 local days ending today, with zero bars for the
/// days that have no row.
export function summarizeStats(
  rows: ReadingStatsDay[],
  entries: LibraryEntry[],
  now: number = Date.now(),
): StatsSummary {
  const byKey = new Map<string, { seconds: number; pages: number; books: number }>();
  for (const row of rows) {
    if (!parseDay(row.date)) {
      continue;
    }
    const held = byKey.get(row.date) ?? { seconds: 0, pages: 0, books: 0 };
    held.seconds += Math.max(0, Math.floor(row.seconds) || 0);
    held.pages += Math.max(0, Math.floor(row.pages) || 0);
    held.books += Math.max(0, Math.floor(row.books_finished) || 0);
    byKey.set(row.date, held);
  }

  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const todayKey = dayKey(today);
  const weekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const mondayOffset = (weekStart.getDay() + 6) % 7;
  weekStart.setDate(weekStart.getDate() - mondayOffset);
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);

  const days: StatsDay[] = [];
  for (let back = 29; back >= 0; back -= 1) {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back);
    const key = dayKey(date);
    const held = byKey.get(key);
    days.push({
      key,
      date,
      seconds: held?.seconds ?? 0,
      pages: held?.pages ?? 0,
      books_finished: held?.books ?? 0,
      today: back === 0,
    });
  }

  let totalSeconds = 0;
  let totalPages = 0;
  let booksFinished = 0;
  let weekSeconds = 0;
  let monthSeconds = 0;
  for (const [key, held] of byKey) {
    const date = parseDay(key);
    if (!date) {
      continue;
    }
    totalSeconds += held.seconds;
    totalPages += held.pages;
    booksFinished += held.books;
    if (date >= weekStart && date <= today) {
      weekSeconds += held.seconds;
    }
    if (date >= monthStart && date <= today) {
      monthSeconds += held.seconds;
    }
  }

  const daySet = new Set<string>();
  for (const [key, held] of byKey) {
    if (held.seconds > 0 || held.pages > 0 || held.books > 0) {
      daySet.add(key);
    }
  }
  const cursor = new Date(today);
  if (!daySet.has(todayKey)) {
    cursor.setDate(cursor.getDate() - 1);
  }
  let streak = 0;
  while (daySet.has(dayKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  const booksInProgress = entries.filter(
    (entry) => entry.last_opened > 0 && entry.position.percent < 0.995,
  ).length;

  return {
    todaySeconds: byKey.get(todayKey)?.seconds ?? 0,
    weekSeconds,
    monthSeconds,
    totalSeconds,
    pagesToday: byKey.get(todayKey)?.pages ?? 0,
    totalPages,
    booksFinished,
    booksInProgress,
    streak,
    days,
  };
}
