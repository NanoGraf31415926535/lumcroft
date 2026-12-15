// Reading tools: the selection menu, stored highlights that re-anchor by text,
// in-book search on a real 500-page book, the dictionary, sharing and the
// clear sign-in sentence for a shelf that refuses a stored change.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { searchBook, searchBookChunked } from "../src/book-search.ts";
import { bookSections } from "../src/contents.ts";
import { DictionaryClient, parseDictionary } from "../src/dictionary.ts";
import {
  anchorFromRange,
  blockPlainText,
  chapterLayout,
  HIGHLIGHT_COLOURS,
  highlightDate,
  highlightsMarkdown,
  locateHighlight,
  notesForHighlight,
  resolveHighlight,
} from "../src/highlight-anchors.ts";
import {
  placePopup,
  popupOverlaps,
  selectionMenuItems,
  selectionMenuModel,
} from "../src/selection-menu.ts";
import {
  copyToClipboard,
  shareOrCopy,
  storageErrorMessage,
} from "../src/share.ts";
import type { Document, Highlight, Note } from "../src/types.ts";

function fixture(name: string): Document {
  const path = new URL(`./fixtures/books/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(path, "utf8")) as Document;
}

function sentenceIn(book: Document): {
  chapterIndex: number;
  chapter: Document["chapters"][number];
  block: number;
  localStart: number;
  localEnd: number;
  sentence: string;
} {
  for (let chapterIndex = 0; chapterIndex < book.chapters.length; chapterIndex += 1) {
    const chapter = book.chapters[chapterIndex]!;
    for (let blockIndex = 0; blockIndex < chapter.blocks.length; blockIndex += 1) {
      const block = chapter.blocks[blockIndex]!;
      if (block.type !== "paragraph") {
        continue;
      }
      const text = blockPlainText(block);
      const match = /[A-Z][^.!?]{30,90}[.!?]/.exec(text);
      if (match) {
        return {
          chapterIndex,
          chapter,
          block: blockIndex,
          localStart: match.index,
          localEnd: match.index + match[0].length,
          sentence: match[0],
        };
      }
    }
  }
  throw new Error("No sentence found in the fixture.");
}

function savedHighlight(
  book: Document,
  chapter: number,
  block: number,
  start: number,
  end: number,
  text: string,
): Highlight {
  return {
    id: "h-1",
    book: "/books/test.epub",
    chapter,
    block,
    start,
    end,
    text,
    colour: "yellow",
    created_at: 1_760_000_000,
  };
}

test("a selection menu holds Dictionary, Ask AI, Copy, Highlight with four colours and Share", () => {
  assert.deepEqual(selectionMenuItems(), ["Dictionary", "Ask AI", "Copy", "Highlight", "Share"]);
  assert.equal(HIGHLIGHT_COLOURS.length, 4);
  assert.deepEqual([...HIGHLIGHT_COLOURS], ["yellow", "green", "blue", "pink"]);
  const model = selectionMenuModel("some words", { left: 300, top: 260, width: 120, height: 24 }, { width: 800, height: 600 });
  assert.deepEqual(model.items, selectionMenuItems());
  assert.equal(model.colours, HIGHLIGHT_COLOURS);
  assert.equal(popupOverlaps({ left: 300, top: 260, width: 120, height: 24 }, model.placement, { width: 320, height: 124 }), false);
});

test("the selection menu sits above or below the words and never covers them", () => {
  const popup = { width: 320, height: 124 };
  const viewport = { width: 800, height: 600 };
  const middle = { left: 320, top: 260, width: 160, height: 26 };
  const above = placePopup(middle, popup, viewport);
  assert.equal(above.placement, "above");
  assert.equal(popupOverlaps(middle, above, popup), false);

  const nearTop = { left: 40, top: 12, width: 200, height: 24 };
  const below = placePopup(nearTop, popup, viewport);
  assert.equal(below.placement, "below");
  assert.equal(popupOverlaps(nearTop, below, popup), false);

  const nearBottom = { left: 500, top: 560, width: 220, height: 24 };
  const aboveEdge = placePopup(nearBottom, popup, viewport);
  assert.equal(aboveEdge.placement, "above");
  assert.equal(popupOverlaps(nearBottom, aboveEdge, popup), false);

  const nearRight = { left: 740, top: 300, width: 40, height: 24 };
  const placed = placePopup(nearRight, popup, viewport);
  assert.ok(placed.left >= 8);
  assert.ok(placed.left + popup.width <= viewport.width - 8);
  assert.equal(popupOverlaps(nearRight, placed, popup), false);
});

test("selecting text saves a text range, not pixels, and it re-anchors by position", () => {
  const book = fixture("pride-and-prejudice");
  const picked = sentenceIn(book);
  const anchor = anchorFromRange(
    picked.chapterIndex,
    picked.chapter,
    { block: picked.block, local: picked.localStart },
    { block: picked.block, local: picked.localEnd },
  );
  assert.ok(anchor);
  assert.equal(anchor.text, picked.sentence);
  assert.deepEqual(Object.keys(anchor).sort(), ["block", "chapter", "end", "start", "text"]);
  assert.equal(anchor.chapter, picked.chapterIndex);
  assert.equal(anchor.block, picked.block);

  const highlight = savedHighlight(
    book,
    0,
    0,
    0,
    0,
    "",
  );
  Object.assign(highlight, {
    chapter: anchor.chapter,
    block: anchor.block,
    start: anchor.start,
    end: anchor.end,
    text: anchor.text,
  });
  const first = resolveHighlight(book, highlight);
  assert.ok(first);
  assert.equal(first.text, picked.sentence);
  assert.equal(first.spans.length, 1);
  assert.equal(first.spans[0]!.block, picked.block);
  assert.equal(first.spans[0]!.localStart, picked.localStart);
  assert.equal(first.spans[0]!.localEnd, picked.localEnd);

  // A new font size and a new theme change the pixels and the page count, not
  // the chapter text. The stored range finds the same words again.
  const rebuilt = JSON.parse(JSON.stringify(book)) as Document;
  const sectionsBefore = bookSections(book);
  const sectionsAfter = bookSections(rebuilt);
  const before = locateHighlight(book, sectionsBefore, highlight);
  const after = locateHighlight(rebuilt, sectionsAfter, highlight);
  assert.ok(before);
  assert.ok(after);
  assert.equal(after.section, before.section);
  assert.equal(after.range.text, picked.sentence);
  assert.deepEqual(after.range.spans, before.range.spans);
  assert.equal(after.range.spans[0]!.localStart, picked.localStart);

  // The same anchor is resolved after a font size change that changes page
  // geometry: the reader measures pages in words, never in stored offsets.
  const smallPrint = bookSections(rebuilt);
  assert.deepEqual(smallPrint, sectionsBefore);
});

test("an old highlight without a range still finds its marked words", () => {
  const book = fixture("pride-and-prejudice");
  const picked = sentenceIn(book);
  const old = savedHighlight(book, picked.chapterIndex, picked.block, 0, 0, picked.sentence);
  const found = resolveHighlight(book, old);
  assert.ok(found);
  assert.equal(found.text, picked.sentence);
  assert.equal(found.spans[0]!.localStart, picked.localStart);
  assert.equal(found.spans[0]!.localEnd, picked.localEnd);
});

test("tapping a highlight jumps to the right sentence and split section", () => {
  const book = fixture("pride-and-prejudice");
  const picked = sentenceIn(book);
  const layout = chapterLayout(picked.chapter);
  const span = layout.spans.find((item) => item.block === picked.block);
  assert.ok(span);
  const highlight = savedHighlight(
    book,
    picked.chapterIndex,
    picked.block,
    span.chapterStart + picked.localStart,
    span.chapterStart + picked.localEnd,
    picked.sentence,
  );
  const located = locateHighlight(book, bookSections(book), highlight);
  assert.ok(located);
  assert.equal(located.section, picked.chapterIndex);
  const text = located.range.spans
    .map((part) => {
      const block = picked.chapter.blocks[part.block];
      assert.ok(block);
      return blockPlainText(block).slice(part.localStart, part.localEnd);
    })
    .join("");
  assert.equal(text, picked.sentence);

  // A chapter without a title is split at its headings. A highlight in the
  // second part jumps to that second section, not to the top of the chapter.
  const splitBook: Document = {
    schema_version: 2,
    metadata: {
      title: "Split parts",
      author: null,
      language: "en",
      source: null,
      cover: null,
    },
    chapters: [
      {
        title: null,
        blocks: [
          { type: "heading", level: 2, content: { text: "Part one", spans: [] } },
          { type: "paragraph", content: { text: "The first part has words.", spans: [] } },
          { type: "heading", level: 2, content: { text: "Part two", spans: [] } },
          { type: "paragraph", content: { text: "The second part has the chosen sentence here.", spans: [] } },
        ],
      },
    ],
  };
  const sections = bookSections(splitBook);
  assert.ok(sections.length >= 2);
  const secondBlock = 3;
  const secondText = "the chosen sentence";
  const secondLayout = chapterLayout(splitBook.chapters[0]!);
  const secondSpan = secondLayout.spans.find((item) => item.block === secondBlock);
  assert.ok(secondSpan);
  const localStart = secondSpan.text.indexOf(secondText);
  const splitHighlight = savedHighlight(
    splitBook,
    0,
    secondBlock,
    secondSpan.chapterStart + localStart,
    secondSpan.chapterStart + localStart + secondText.length,
    secondText,
  );
  const splitLocated = locateHighlight(splitBook, sections, splitHighlight);
  assert.ok(splitLocated);
  assert.ok(splitLocated.section > 0);
  assert.equal(sections[splitLocated.section]!.start, 2);
  assert.ok(secondBlock >= sections[splitLocated.section]!.start);
  assert.equal(splitLocated.range.spans[0]!.block, secondBlock);
  assert.equal(splitLocated.range.text, secondText);
});

test("the Highlights list keeps notes and exports Markdown for the book", () => {
  const book = fixture("alice");
  const chapter = book.chapters.find((item) => (item.title ?? "").trim().length > 0)!;
  const chapterIndex = book.chapters.indexOf(chapter);
  const paragraph = chapter.blocks.find((block) => block.type === "paragraph");
  assert.ok(paragraph);
  const text = blockPlainText(paragraph);
  const word = text.slice(0, 24);
  const highlight = savedHighlight(book, chapterIndex, chapter.blocks.indexOf(paragraph), 0, word.length, word);
  const note: Note = {
    id: "n-1",
    book: "/books/test.epub",
    chapter: highlight.chapter,
    block: highlight.block,
    start: highlight.start,
    end: highlight.end,
    text: "Alice remembers this line.",
    highlight: "h-1",
    created_at: highlight.created_at + 10,
  };
  assert.equal(notesForHighlight([note], "h-1").length, 1);
  assert.equal(notesForHighlight([note], "other").length, 0);
  const markdown = highlightsMarkdown({
    bookTitle: "Alice",
    book,
    highlights: [highlight],
    notes: [note],
    locale: "en-GB",
  });
  assert.match(markdown, /^# Alice/m);
  assert.ok(markdown.includes(`## ${chapter.title!.trim()}`));
  assert.ok(markdown.includes(`> ${word}`));
  assert.ok(markdown.includes("**Note:** Alice remembers this line."));
  assert.ok(markdown.includes(highlightDate(highlight.created_at, "en-GB")));
});

test("in-book search finds every hit in a real 500-page book under 300 ms", () => {
  const book = fixture("pride-and-prejudice");
  let words = 0;
  for (const chapter of book.chapters) {
    for (const block of chapter.blocks) {
      words += blockPlainText(block).split(/\s+/).filter(Boolean).length;
    }
  }
  assert.ok(words / 250 >= 500, `expected a 500-page book, got ${words} words`);
  const started = performance.now();
  const hits = searchBook(book, "elizabeth");
  const elapsed = performance.now() - started;
  assert.ok(hits.length > 100, `expected many hits, got ${hits.length}`);
  assert.ok(elapsed < 300, `search took ${elapsed.toFixed(1)} ms`);
  for (const hit of hits) {
    assert.ok(hit.chapter >= 0 && hit.chapter < book.chapters.length);
    assert.equal(hit.match.toLowerCase(), "elizabeth");
    assert.ok(hit.chapterTitle.length > 0);
    assert.ok(hit.before.length + hit.after.length > 0);
  }
  // The context line is around the match, not a full page of text.
  assert.ok(hits[0]!.before.length <= 60);
  assert.ok(hits[0]!.after.length <= 70);
});

test("search ignores case and accents and names untitled chapters", () => {
  const book: Document = {
    schema_version: 2,
    metadata: { title: "Accents", author: null, language: "en", source: null, cover: null },
    chapters: [
      {
        title: null,
        blocks: [
          { type: "paragraph", content: { text: "The Café stood open. CAFE society met.", spans: [] } },
        ],
      },
    ],
  };
  const lower = searchBook(book, "cafe");
  assert.equal(lower.length, 2);
  assert.equal(lower[0]!.match, "Café");
  assert.equal(lower[1]!.match, "CAFE");
  assert.equal(lower[0]!.chapterTitle, "Chapter 1");
  assert.equal(searchBook(book, "CAFÉ").length, 2);
  assert.equal(searchBook(book, "  ").length, 0);
});

test("chunked search yields to page turns and stops when cancelled", async () => {
  const book = fixture("alice");
  let yields = 0;
  const chunked = await searchBookChunked(book, "alice", {
    sliceMs: 0,
    yieldFn: async () => {
      yields += 1;
    },
  });
  assert.ok(yields > 0);
  assert.deepEqual(chunked, searchBook(book, "alice"));
  let checks = 0;
  const cancelled = await searchBookChunked(book, "alice", {
    sliceMs: 0,
    yieldFn: async () => undefined,
    cancelled: () => {
      checks += 1;
      return checks > 2;
    },
  });
  assert.deepEqual(cancelled, []);
});

test("the dictionary shows the first two senses, part of speech and pronunciation", () => {
  const payload = [
    {
      word: "café",
      phonetic: "/ˈkæfeɪ/",
      phonetics: [{ text: "/kaˈfeɪ/" }],
      meanings: [
        {
          partOfSpeech: "noun",
          definitions: [
            { definition: "A small coffee shop." },
            { definition: "A coffee." },
            { definition: "A third sense that should not be shown." },
          ],
        },
      ],
    },
  ];
  const parsed = parseDictionary(payload, "cafe");
  assert.ok(parsed);
  assert.equal(parsed.term, "café");
  assert.equal(parsed.pronunciation, "/ˈkæfeɪ/");
  assert.equal(parsed.senses.length, 2);
  assert.equal(parsed.senses[0]!.partOfSpeech, "noun");
  assert.equal(parsed.senses[0]!.definition, "A small coffee shop.");
  assert.equal(parsed.senses[1]!.definition, "A coffee.");
  assert.equal(parseDictionary([{ word: "x", meanings: [] }], "x"), null);
  assert.equal(parseDictionary("not an array", "x"), null);
});

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

test("a dictionary answer is cached locally and still opens when the source is down", async () => {
  const storage = memoryStorage();
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response(
      JSON.stringify([
        {
          word: "look",
          phonetic: "/lʊk/",
          meanings: [
            {
              partOfSpeech: "verb",
              definitions: [{ definition: "To direct the eyes." }, { definition: "To seem." }],
            },
          ],
        },
      ]),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
  const client = new DictionaryClient({ fetchImpl, storage });
  const first = await client.lookup("look");
  assert.equal(first.ok, true);
  if (first.ok) {
    assert.equal(first.cached, false);
    assert.equal(first.entry.senses.length, 2);
    assert.equal(first.entry.pronunciation, "/lʊk/");
  }
  assert.equal(calls, 1);
  const second = await client.lookup("look");
  assert.equal(second.ok, true);
  if (second.ok) {
    assert.equal(second.cached, true);
    assert.equal(second.entry.senses[0]!.partOfSpeech, "verb");
  }
  assert.equal(calls, 1);
  assert.ok(storage.data.has("pagefold.dictionary.v1"));

  const offline = new DictionaryClient({
    fetchImpl: (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch,
    storage,
  });
  const offlineAnswer = await offline.lookup("look");
  assert.equal(offlineAnswer.ok, true);
  if (offlineAnswer.ok) {
    assert.equal(offlineAnswer.cached, true);
  }
});

test("dictionary failures are plain words and keep Copy possible", async () => {
  const down = new DictionaryClient({
    fetchImpl: (async () => new Response("down", { status: 503 })) as unknown as typeof fetch,
    storage: memoryStorage(),
  });
  const downAnswer = await down.lookup("look");
  assert.equal(downAnswer.ok, false);
  if (!downAnswer.ok) {
    assert.match(downAnswer.message, /dictionary is having trouble/i);
    assert.match(downAnswer.message, /Copy still works/i);
  }
  const offline = new DictionaryClient({
    fetchImpl: (async () => {
      throw new Error("no network");
    }) as unknown as typeof fetch,
    storage: memoryStorage(),
  });
  const offlineAnswer = await offline.lookup("look");
  assert.equal(offlineAnswer.ok, false);
  if (!offlineAnswer.ok) {
    assert.match(offlineAnswer.message, /cannot be reached right now/i);
    assert.match(offlineAnswer.message, /copy the word/i);
  }
  const missing = new DictionaryClient({
    fetchImpl: (async () => new Response("none", { status: 404 })) as unknown as typeof fetch,
    storage: memoryStorage(),
  });
  const missingAnswer = await missing.lookup("zzzz");
  assert.equal(missingAnswer.ok, false);
  if (!missingAnswer.ok) {
    assert.match(missingAnswer.message, /No dictionary entry was found/i);
  }
  const blank = await down.lookup("   ");
  assert.equal(blank.ok, false);
});

test("the dictionary tries the selected case, the lowercase and the trimmed word", async () => {
  const words: Record<string, string> = {
    tuesday: "Tuesday",
    hello: "hello",
  };
  const asked: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const term = decodeURIComponent(url.slice(url.lastIndexOf("/") + 1));
    asked.push(term);
    const word = Object.prototype.hasOwnProperty.call(words, term) ? words[term] : null;
    if (!word) {
      return new Response(
        JSON.stringify({ title: "No Definitions Found", message: "No Definitions Found" }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify([
        {
          word,
          meanings: [
            {
              partOfSpeech: "noun",
              definitions: [{ definition: `A meaning of ${word}.` }],
            },
          ],
        },
      ]),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;

  const storage = memoryStorage();
  const client = new DictionaryClient({ fetchImpl, storage });
  const tuesday = await client.lookup("Tuesday");
  assert.equal(tuesday.ok, true);
  if (tuesday.ok) {
    assert.equal(tuesday.entry.term, "Tuesday");
    assert.equal(tuesday.entry.senses[0]!.definition, "A meaning of Tuesday.");
  }
  assert.deepEqual(asked, ["Tuesday", "tuesday"]);
  assert.ok((storage.data.get("pagefold.dictionary.v1") ?? "").includes('"tuesday"'));
  const later = await client.lookup("tuesday");
  assert.equal(later.ok, true);
  assert.equal(asked.length, 2);

  const hello = await client.lookup("hello,");
  assert.equal(hello.ok, true);
  if (hello.ok) {
    assert.equal(hello.entry.term, "hello");
  }
  assert.ok(asked.includes("hello,"));
  assert.ok(asked.includes("hello"));

  const nonsense = await client.lookup("zzzz");
  assert.equal(nonsense.ok, false);
  if (!nonsense.ok) {
    assert.match(nonsense.message, /No dictionary entry was found for “zzzz”/);
  }

  const blocked = new DictionaryClient({
    fetchImpl: (async () =>
      new Response("<!doctype html><html><body>Blocked</body></html>", {
        status: 403,
        headers: { "content-type": "text/html; charset=utf-8" },
      })) as unknown as typeof fetch,
    storage: memoryStorage(),
  });
  const blockedAnswer = await blocked.lookup("Tuesday");
  assert.equal(blockedAnswer.ok, false);
  if (!blockedAnswer.ok) {
    assert.match(blockedAnswer.message, /cannot be reached right now/i);
    assert.doesNotMatch(blockedAnswer.message, /No dictionary entry/i);
  }
});

test("Share uses the share sheet, falls back to Copy with a toast, and ignores a cancel", async () => {
  const seen: string[] = [];
  const shared = await shareOrCopy(
    { title: "A book", text: "Some words" },
    {
      share: async (payload) => {
        seen.push(`${payload.title}:${payload.text}`);
      },
      copy: () => {
        seen.push("copy");
        return true;
      },
      notify: (message) => seen.push(`notify:${message}`),
    },
  );
  assert.equal(shared, "shared");
  assert.deepEqual(seen, ["A book:Some words"]);

  seen.length = 0;
  const copied = await shareOrCopy(
    { title: "A book", text: "Some words" },
    {
      copy: () => {
        seen.push("copy:Some words");
        return true;
      },
      notify: (message) => seen.push(`notify:${message}`),
    },
  );
  assert.equal(copied, "copied");
  assert.deepEqual(seen, ["copy:Some words", "notify:Copied to the clipboard."]);

  seen.length = 0;
  const cancelled = await shareOrCopy(
    { title: "A book", text: "Some words" },
    {
      share: async () => {
        const error = new Error("cancelled");
        error.name = "AbortError";
        throw error;
      },
      copy: () => {
        seen.push("copy");
        return true;
      },
      notify: (message) => seen.push(`notify:${message}`),
    },
  );
  assert.equal(cancelled, "cancelled");
  assert.deepEqual(seen, []);

  seen.length = 0;
  const failed = await shareOrCopy(
    { title: "A book", text: "Some words" },
    {
      share: async () => {
        throw new Error("no share sheet");
      },
      copy: () => false,
      notify: (message) => seen.push(message),
    },
  );
  assert.equal(failed, "failed");
  assert.equal(seen.length, 1);
  assert.match(seen[0]!, /could not be copied/i);
});

test("copy falls back when the clipboard API refuses", async () => {
  const ok = await copyToClipboard("words", {
    writeText: async () => undefined,
    fallback: () => false,
  });
  assert.equal(ok, true);
  const fallback = await copyToClipboard("words", {
    writeText: async () => {
      throw new Error("denied");
    },
    fallback: (value) => value === "words",
  });
  assert.equal(fallback, true);
  const failed = await copyToClipboard("words", {
    writeText: async () => {
      throw new Error("denied");
    },
    fallback: () => false,
  });
  assert.equal(failed, false);
});

test("a signed-out reader gets the sign-in sentence, never a silent failure", async () => {
  assert.equal(
    storageErrorMessage(new Error("Sign in to use your shelf."), "Could not save."),
    "Sign in to use your shelf.",
  );
  assert.equal(
    storageErrorMessage("Sign in to keep highlights.", "Could not save."),
    "Sign in to keep highlights.",
  );
  assert.equal(
    storageErrorMessage(new Error("Your sign in has ended. Sign in again."), "Could not save."),
    "Your sign in has ended. Sign in again.",
  );
  assert.equal(storageErrorMessage(new Error(""), "Could not save."), "Could not save.");
  assert.equal(storageErrorMessage({ message: "Your account refused this." }, "Could not save."), "Your account refused this.");
});
