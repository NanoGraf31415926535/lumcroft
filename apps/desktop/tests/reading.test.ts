// Tests for the reading record: a 14 day chart, a streak, a pace and the time
// left. The dates are local, so the test asks the same clock as the page.

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  chapterPages,
  chapterPagesLeft,
  dayKey,
  formatDuration,
  leftMinutes,
  pagesLeft,
  sessionSeconds,
  speedOf,
  summarize,
  timeLeftText,
  wordsInDocument,
  wordsPerPage,
} from "../src/reading.ts";
import type { ReadingSession } from "../src/types.ts";

function session(
  start: Date,
  minutes: number,
  pages: number,
  words: number,
  index = 0,
): ReadingSession {
  const from = Math.floor(start.getTime() / 1000);
  return {
    id: `s-${index}`,
    path: "/books/alice.epub",
    title: "Alice",
    start: from,
    end: from + minutes * 60,
    pages,
    words,
  };
}

test("the last fourteen days hold today and the day thirteen days back", () => {
  const now = new Date(2026, 11, 14, 18, 0);
  const sessions = [
    session(new Date(2026, 11, 14, 9, 0), 20, 8, 2_400),
    session(new Date(2026, 11, 13, 9, 0), 10, 4, 1_200, 1),
    session(new Date(2026, 11, 12, 9, 0), 5, 2, 600, 2),
    session(new Date(2026, 11, 1, 9, 0), 30, 12, 3_600, 3),
    session(new Date(2026, 10, 30, 9, 0), 30, 12, 3_600, 4),
  ];
  const found = summarize(sessions, 2, now.getTime());
  assert.equal(found.days.length, 14);
  assert.equal(found.days[13]?.key, "2026-12-14");
  assert.equal(found.days[0]?.key, "2026-12-01");
  assert.equal(found.todaySeconds, 1_200);
  assert.equal(found.todayPages, 8);
  assert.equal(found.weekSeconds, 2_100);
  assert.equal(found.weekPages, 14);
  assert.equal(found.totalSeconds, 5_700);
  assert.equal(found.totalSessions, 5);
  assert.equal(found.finishedBooks, 2);
  assert.equal(found.streak, 3);
  // The first day of December is in the window; the last day of November is not.
  assert.equal(found.days[0]?.seconds, 1_800);
  assert.equal(
    found.days.reduce((total, day) => total + day.seconds, 0),
    3_900,
  );
});

test("a streak keeps its count when today has no reading yet", () => {
  const now = new Date(2026, 11, 14, 8, 0);
  const found = summarize(
    [
      session(new Date(2026, 11, 13, 9, 0), 10, 4, 1_200),
      session(new Date(2026, 11, 12, 9, 0), 10, 4, 1_200, 1),
    ],
    0,
    now.getTime(),
  );
  assert.equal(found.streak, 2);
  assert.equal(found.todaySeconds, 0);
});

test("pace comes from pages and seconds, not from a standard word a minute", () => {
  const now = new Date(2026, 11, 14, 18, 0);
  const first = session(new Date(2026, 11, 14, 9, 0), 3, 6, 1_500);
  const second = session(new Date(2026, 11, 13, 9, 0), 2, 4, 1_000, 1);
  const speed = speedOf([first, second]);
  assert.ok(speed);
  assert.equal(speed.seconds, 300);
  assert.equal(speed.pages, 10);
  assert.ok(Math.abs(speed.pagesPerMinute - 2) < 0.0001);
  assert.ok(Math.abs(speed.wordsPerMinute - 500) < 0.0001);
  assert.equal(speed.estimate, false);

  const left = timeLeftText(20, speed);
  assert.deepEqual(left, { text: "10 min left", estimate: false });
  assert.equal(leftMinutes(20, speed), 10);
});

test("a first session gives an estimate and says so", () => {
  const speed = speedOf([session(new Date(2026, 11, 14, 9, 0), 2, 3, 800)]);
  assert.ok(speed);
  assert.equal(speed.estimate, true);
  assert.equal(timeLeftText(6, speed)?.text, "About 4 min left");
  assert.equal(timeLeftText(0, speed)?.text, "Less than a minute left");
  assert.equal(timeLeftText(6, null), null);
});

test("the pages left follow the share of the book that is read", () => {
  assert.equal(pagesLeft(200, 0), 200);
  assert.equal(pagesLeft(200, 0.25), 150);
  assert.equal(pagesLeft(200, 1), 0);
  assert.equal(pagesLeft(200, 2), 0);
  assert.equal(chapterPages(200, 2_000, 20_000), 20);
  assert.equal(chapterPages(200, 0, 20_000), 0);
  assert.equal(chapterPagesLeft(20, 0), 19);
  assert.equal(chapterPagesLeft(20, 19), 0);
  assert.equal(chapterPagesLeft(0, 5), 0);
});

test("a session never has a negative length", () => {
  assert.equal(sessionSeconds({ start: 100, end: 40 }), 0);
  assert.equal(sessionSeconds({ start: 100, end: 160 }), 60);
  assert.equal(formatDuration(60), "1 min");
  assert.equal(formatDuration(3_600), "1 h");
  assert.equal(formatDuration(3_900), "1 h 5 min");
});

test("a local day key has the year, the month and the day", () => {
  assert.equal(dayKey(new Date(2026, 0, 2, 23, 0)), "2026-01-02");
  assert.equal(dayKey(new Date(2026, 11, 14, 0, 1)), "2026-12-14");
});

test("words come from every block that holds them, and not from a picture", () => {
  const book = JSON.parse(
    fs.readFileSync(new URL("./fixtures/books/alice.json", import.meta.url), "utf8"),
  );
  const words = wordsInDocument(book);
  assert.ok(words > 20_000);
  assert.equal(wordsPerPage(1_000, 10), 100);
  assert.equal(wordsPerPage(1_000, 0), 0);
  assert.equal(
    wordsInDocument({
      schema_version: 2,
      metadata: {
        title: "Short",
        author: null,
        language: null,
        source: null,
        cover: null,
      },
      chapters: [
        {
          title: null,
          blocks: [
            { type: "paragraph", content: { text: "one two three", spans: [] } },
            { type: "image", src: "a.png", alt: null, media_type: null },
            {
              type: "list",
              ordered: false,
              items: [
                { text: "four five", spans: [] },
                { text: "six", spans: [] },
              ],
            },
          ],
        },
      ],
    }),
    6,
  );
});
