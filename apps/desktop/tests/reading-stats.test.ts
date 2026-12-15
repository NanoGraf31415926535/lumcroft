// The reading stats rules: time adds up across two sessions, focus loss stops
// the clock, a 30 second flush does not stop it, streaks break at a missed day
// and the chart holds the right 30 local days.

import assert from "node:assert/strict";
import test from "node:test";

import { dayKey } from "../src/reading.ts";
import { ReadingStatsClock, summarizeStats } from "../src/stats.ts";
import type { LibraryEntry, ReadingStatsDay } from "../src/types.ts";

function at(year: number, month: number, day: number, hour = 12, minute = 0, second = 0): number {
  return new Date(year, month - 1, day, hour, minute, second).getTime();
}

function entry(overrides: Partial<LibraryEntry>): LibraryEntry {
  return {
    id: "book",
    path: "/books/book.epub",
    title: "A Book",
    author: null,
    cover: null,
    position: { chapter: 0, page: 0, percent: 0 },
    added_at: 1,
    last_opened: 0,
    rating: null,
    collections: [],
    from_folder: false,
    missing: false,
    ...overrides,
  };
}

test("time adds up across two sessions on the same day", () => {
  const start = at(2026, 12, 15, 10);
  const first = new ReadingStatsClock();
  first.setFocused(true, start);
  const one = first.take(start + 65_400);
  assert.equal(one?.seconds, 65);
  assert.equal(one?.date, "2026-12-15");
  first.setFocused(false, start + 65_400);

  const second = new ReadingStatsClock();
  second.setFocused(true, start + 3_600_000);
  const two = second.take(start + 3_600_000 + 30_000);
  assert.equal(two?.seconds, 30);
  assert.equal(two?.date, "2026-12-15");

  const summary = summarizeStats([one!, two!], [], start + 4_000_000);
  assert.equal(summary.todaySeconds, 95);
  assert.equal(summary.totalSeconds, 95);
  assert.equal(summary.totalPages, 0);
});

test("focus loss stops the clock and focus starts it again", () => {
  const start = at(2026, 12, 15, 9);
  const clock = new ReadingStatsClock();
  clock.setFocused(true, start);
  assert.equal(clock.isRunning, true);
  // Ten and a bit seconds pass, then the window loses focus.
  clock.setFocused(false, start + 10_700);
  assert.equal(clock.isRunning, false);
  const paused = clock.take(start + 100_000);
  assert.equal(paused?.seconds, 10, "time after focus loss is not counted");
  // A long unfocused stretch adds nothing.
  assert.equal(clock.take(start + 200_000), null);
  // Focus returns: the next half second joins the carried fraction to make 40.
  clock.setFocused(true, start + 200_000);
  const after = clock.take(start + 230_000);
  assert.equal(after?.seconds, 30);
  assert.equal((paused?.seconds ?? 0) + (after?.seconds ?? 0), 40);
});

test("a 30 second flush saves the seconds without stopping the clock", () => {
  const start = at(2026, 12, 15, 8);
  const clock = new ReadingStatsClock();
  clock.setFocused(true, start);
  const first = clock.take(start + 30_000);
  assert.equal(first?.seconds, 30);
  assert.equal(clock.isRunning, true);
  const second = clock.take(start + 60_000);
  assert.equal(second?.seconds, 30);
  const third = clock.take(start + 60_500);
  assert.equal(third, null, "no whole second passed yet");
  assert.equal(clock.isRunning, true);
});

test("a page turn counts as one page and a finished book as one book", () => {
  const start = at(2026, 12, 15, 8);
  const clock = new ReadingStatsClock();
  clock.setFocused(true, start);
  clock.pageTurn();
  clock.pageTurn();
  clock.finishBook();
  const batch = clock.take(start + 12_000);
  assert.deepEqual(batch, {
    date: "2026-12-15",
    seconds: 12,
    pages: 2,
    books_finished: 1,
  });
});

test("today, this week, this month and total use the local calendar", () => {
  const now = at(2026, 12, 15, 12); // Tuesday, December 15, 2026
  const rows: ReadingStatsDay[] = [
    { date: "2026-12-15", seconds: 60, pages: 2, books_finished: 1 },
    { date: "2026-12-14", seconds: 120, pages: 4, books_finished: 0 }, // Monday
    { date: "2026-12-13", seconds: 300, pages: 6, books_finished: 0 }, // Sunday, last week
    { date: "2026-11-30", seconds: 600, pages: 8, books_finished: 0 }, // last month
  ];
  const summary = summarizeStats(rows, [], now);
  assert.equal(summary.todaySeconds, 60);
  assert.equal(summary.weekSeconds, 180);
  assert.equal(summary.monthSeconds, 480);
  assert.equal(summary.totalSeconds, 1080);
  assert.equal(summary.totalPages, 20);
  assert.equal(summary.booksFinished, 1);
});

test("a streak breaks at a missed day", () => {
  const now = at(2026, 12, 15, 12);
  const rows: ReadingStatsDay[] = [
    { date: "2026-12-15", seconds: 60, pages: 1, books_finished: 0 },
    { date: "2026-12-14", seconds: 60, pages: 1, books_finished: 0 },
    // December 13 is missed.
    { date: "2026-12-12", seconds: 60, pages: 1, books_finished: 0 },
    { date: "2026-12-11", seconds: 60, pages: 1, books_finished: 0 },
    { date: "2026-12-10", seconds: 60, pages: 1, books_finished: 0 },
  ];
  assert.equal(summarizeStats(rows, [], now).streak, 2);

  const noToday = rows.filter((row) => row.date !== "2026-12-15");
  assert.equal(summarizeStats(noToday, [], now).streak, 1, "yesterday still counts until today ends");

  const missedYesterday = noToday.filter((row) => row.date !== "2026-12-14");
  assert.equal(summarizeStats(missedYesterday, [], now).streak, 0);

  assert.equal(summarizeStats([], [], now).streak, 0);
});

test("the chart shows the right 30 days ending today", () => {
  const now = at(2026, 12, 15, 12);
  const rows: ReadingStatsDay[] = [
    { date: "2026-12-15", seconds: 600, pages: 12, books_finished: 1 },
    { date: "2026-12-01", seconds: 120, pages: 3, books_finished: 0 },
    { date: "2026-11-15", seconds: 60, pages: 1, books_finished: 0 },
  ];
  const summary = summarizeStats(rows, [], now);
  assert.equal(summary.days.length, 30);
  assert.equal(summary.days[0]?.key, "2026-11-16");
  assert.equal(summary.days[29]?.key, "2026-12-15");
  assert.equal(dayKey(new Date(2026, 10, 16)), summary.days[0]?.key);
  assert.equal(summary.days[0]?.seconds, 0, "November 15 is outside the 30 days");
  assert.equal(summary.days[15]?.key, "2026-12-01");
  assert.equal(summary.days[15]?.seconds, 120);
  assert.equal(summary.days[15]?.pages, 3);
  assert.equal(summary.days[29]?.today, true);
  assert.equal(summary.days[29]?.seconds, 600);
  assert.equal(summary.days[29]?.books_finished, 1);
  assert.equal(summary.days.filter((day) => day.today).length, 1);
});

test("books finished come from daily rows and in progress from the shelf", () => {
  const rows: ReadingStatsDay[] = [
    { date: "2026-12-15", seconds: 60, pages: 1, books_finished: 2 },
    { date: "2026-12-14", seconds: 60, pages: 1, books_finished: 1 },
  ];
  const books = [
    entry({ path: "started", last_opened: 10, position: { chapter: 1, page: 2, percent: 0.3 } }),
    entry({ path: "finished", last_opened: 10, position: { chapter: 9, page: 0, percent: 1 } }),
    entry({ path: "never", last_opened: 0, position: { chapter: 0, page: 0, percent: 0 } }),
  ];
  const summary = summarizeStats(rows, books, at(2026, 12, 15));
  assert.equal(summary.booksFinished, 3);
  assert.equal(summary.booksInProgress, 1);
});
