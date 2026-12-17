// The account shelf in the browser: the same books after a round trip, and no
// book of another account.

import assert from "node:assert/strict";
import test from "node:test";

import {
  chooseCopy,
  chosenCopyFor,
  copiesOf,
  entries,
  fileName,
  forgetShelf,
  languageOfDocument,
  packShelfDocument,
  putBook,
  setBookLanguage,
  setPosition,
  shelfDocumentOf,
  shelfOfDocument,
  unpackShelfDocument,
  workIdOf,
} from "../src/platform/web-shelf.ts";
import type { Document } from "../src/types.ts";

function documentOf(title: string): Document {
  return {
    schema_version: 2,
    metadata: {
      title,
      author: "A writer",
      language: "en",
      source: { kind: "path", path: `/books/${title}.epub` },
      cover: null,
    },
    chapters: [
      {
        title: "One",
        blocks: [{ type: "paragraph", content: { text: "Words.", spans: [] } }],
      },
    ],
  } as Document;
}

test("a shelf goes to the account document and comes back", () => {
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    ratings: {},
    sessions: [],
    settings: {},
    theme: "paper",
    name: "",
    collections: [{ id: "c-1", name: "Evening", order: 0 }],
    members: { "c-1": ["/books/First.epub"] },
  };
  putBook(state, "/books/First.epub", documentOf("First"), { open: true });
  putBook(state, "/books/Second.epub", documentOf("Second"));
  setPosition(state, "/books/First.epub", { chapter: 0, page: 3, percent: 42 });
  state.marks["/books/First.epub"] = [
    { id: "m-1", section: 0, page: 2, label: "A place" },
  ];
  const second = state.books["/books/Second.epub"];
  assert.ok(second);
  second.entry.rating = 4;
  state.ratings["/books/Second.epub"] = { stars: 4, note: "Good" };
  state.sessions.push({
    id: "s-1",
    path: "/books/First.epub",
    title: "First",
    start: 10,
    end: 70,
    pages: 12,
    words: 900,
  });

  const document = shelfDocumentOf(state);
  assert.equal(document.books.length, 2);
  assert.equal(document.positions.length, 2);
  assert.equal(document.bookmarks.length, 1);
  assert.equal(document.ratings.length, 1);
  assert.equal(document.sessions.length, 1);

  const back = shelfOfDocument(document);
  assert.deepEqual(
    entries(back).map((entry) => entry.path).sort(),
    ["/books/First.epub", "/books/Second.epub"],
  );
  assert.equal(back.books["/books/First.epub"]?.entry.position.page, 3);
  assert.equal(back.books["/books/First.epub"]?.entry.position.percent, 42);
  assert.equal(back.books["/books/Second.epub"]?.entry.rating, 4);
  assert.equal(back.marks["/books/First.epub"]?.[0]?.label, "A place");
  assert.equal(back.sessions[0]?.pages, 12);
  assert.deepEqual(back.members["c-1"], ["/books/First.epub"]);
  assert.equal(back.books["/books/First.epub"]?.entry.collections.includes("c-1"), true);
  assert.equal(document.books.find((book) => book.id === "/books/First.epub")?.collections[0], "c-1");
});

test("an account with no rows has no books", () => {
  const empty = shelfOfDocument({
    schema_version: 3,
    books: [],
    collections: [],
    positions: [],
    highlights: [],
    notes: [],
    bookmarks: [],
    ratings: [],
    settings: {},
    saved_pages: [],
    sessions: [],
  });
  assert.deepEqual(entries(empty), []);
});

test("a saved web page comes back as a readable book", () => {
  const document = documentOf("An article");
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    ratings: {},
    sessions: [],
    settings: {},
    theme: "paper",
    name: "",
    collections: [],
    members: {},
  };
  putBook(state, "https://example.com/story", document);
  const kept = shelfDocumentOf(state);
  assert.equal(kept.saved_pages.length, 1);
  const back = shelfOfDocument(kept);
  assert.equal(back.books["https://example.com/story"]?.document.chapters.length, 1);
});

test("saved book text travels to the Worker gzipped and comes back whole", async () => {
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    ratings: {},
    sessions: [],
    settings: {},
    theme: "paper",
    name: "",
    collections: [],
    members: {},
  };
  const document = documentOf("Long Book");
  const longParagraph = "The rain touched the windows and the quiet room stayed warm. ".repeat(20000);
  document.chapters = [
    {
      title: "One",
      blocks: [
        { type: "paragraph", content: { text: longParagraph, spans: [] } },
        {
          type: "image",
          src: "../images/cover.png",
          alt: "Cover",
          media_type: "image/png",
          data_base64: "A".repeat(400000),
        },
      ],
    },
  ];
  putBook(state, "/store-book/long.epub", document);
  const raw = shelfDocumentOf(state);
  const rawBlock = raw.saved_pages[0]?.chapters[0]?.blocks[1];
  assert.equal(rawBlock?.type, "image");
  if (rawBlock?.type === "image") {
    assert.equal(rawBlock.data_base64, undefined);
    assert.equal(rawBlock.alt, "Cover");
  }
  const packed = await packShelfDocument(raw);
  assert.ok(JSON.stringify(packed).length < JSON.stringify(raw).length / 4);
  assert.equal(Array.isArray(packed.saved_pages[0]?.chapters), false);
  const back = shelfOfDocument(await unpackShelfDocument(packed));
  assert.equal(back.books["/store-book/long.epub"]?.document.chapters[0]?.blocks.length, 2);
  assert.equal(
    (back.books["/store-book/long.epub"]?.document.chapters[0]?.blocks[0] as { content: { text: string } })
      .content.text.length,
    longParagraph.length,
  );
  assert.equal(back.books["/store-book/long.epub"]?.entry.missing, false);
  // A shelf written by an older build keeps its plain chapter array.
  const plain = await unpackShelfDocument(raw);
  assert.equal(plain.saved_pages[0]?.chapters.length, 1);
});

test("an Arabic title has its own work id and a chosen copy wins after a reload", () => {
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    ratings: {},
    sessions: [],
    settings: {},
    theme: "paper",
    name: "",
    collections: [],
    members: {},
  };
  const arabic = documentOf("نحن");
  arabic.metadata.author = "يفغيني زامياتين";
  putBook(state, "/books/arabic-one.epub", arabic);
  putBook(state, "/books/arabic-two.epub", arabic);
  assert.notEqual(workIdOf("نحن", "يفغيني زامياتين"), "|");
  assert.equal(copiesOf(state, "/books/arabic-one.epub").length, 2);
  chooseCopy(state, "/books/arabic-two.epub");
  assert.equal(chosenCopyFor(state, "/books/arabic-one.epub"), "/books/arabic-two.epub");
  const back = shelfOfDocument(shelfDocumentOf(state));
  assert.equal(chosenCopyFor(back, "/books/arabic-one.epub"), "/books/arabic-two.epub");
});

test("a translated shelf entry keeps the book's own language after a reload", () => {
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    ratings: {},
    sessions: [],
    settings: {},
    theme: "paper",
    name: "",
    collections: [],
    members: {},
  };
  const path = "/store-book/we.epub";
  const book = documentOf("We");
  book.metadata.language = null;
  book.chapters = [
    {
      title: "I",
      blocks: [
        {
          type: "paragraph",
          content: {
            text: "I was born in Detroit, Michigan, on February 4, 1902. My father was practicing law in Little Falls, Minnesota, at the time. When I was less than two months old my parents took me to their farm in Little Falls, and I stayed there with my grandmother while my mother and father went to Detroit.",
            spans: [],
          },
        },
      ],
    },
  ];
  putBook(state, path, book);
  setBookLanguage(state, path, "fr");
  const kept = shelfDocumentOf(state);
  forgetShelf();
  const back = shelfOfDocument(kept);
  assert.equal(back.books[path]?.entry.language, "fr");
  assert.equal(back.books[path]?.document.metadata.language, "en");
  assert.equal(languageOfDocument(back.books[path]?.document), "en");
});

test("a file name is the last part of a path", () => {
  assert.equal(fileName("/books/First.epub"), "First.epub");
  assert.equal(fileName("C:\\books\\First.epub"), "First.epub");
});

test("reading settings, theme name and appearance survive an account reload", () => {
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    ratings: {},
    sessions: [],
    settings: {
      version: 2 as const,
      font_family: "sans" as const,
      font: "sans" as const,
      font_size: 24,
      font_weight: 600,
      line_height: 1.9,
      text_width: 700,
      page_margin: 72,
      alignment: "left" as const,
      hyphenation: false,
      indent: 2,
      paragraph_spacing: 0.5,
      paragraph_indent: false,
      theme: "dark" as const,
      spread: true,
      turn: "fade" as const,
      animation_ms: 320,
      reduced_motion: true,
      page_turn_sound: true,
      reader_service: false,
      voice: "voice",
      voice_speed: 1.25,
      voice_pitch: 0.9,
    },
    theme: "nord",
    name: "Artem",
    collections: [],
    members: {},
  };
  const document = shelfDocumentOf(state);
  assert.equal(typeof document.settings?.extra, "object");
  const extra = document.settings?.extra as Record<string, unknown>;
  assert.equal(extra.pagefold_web_theme, "nord");
  assert.equal(extra.pagefold_web_name, "Artem");
  assert.equal(typeof extra.pagefold_web_settings, "string");
  const back = shelfOfDocument(document);
  assert.equal(back.theme, "nord");
  assert.equal(back.name, "Artem");
  assert.equal(back.settings.font_family, "sans");
  assert.equal(back.settings.font_size, 24);
  assert.equal(back.settings.page_margin, 72);
  assert.equal(back.settings.spread, true);
  assert.equal(back.settings.line_height, 1.9);
  assert.equal(back.settings.turn, "fade");
  assert.equal(back.settings.reduced_motion, true);
  assert.equal(back.settings.theme, "dark");
  // A shelf written without the new keys still recovers its look from the base theme.
  const old = shelfDocumentOf({ ...state, theme: "paper" });
  old.settings = { theme: "dark", font: "serif", size: 18, line_height: 1.5, margin: 1, layout: "single", extra: {} };
  const oldBack = shelfOfDocument(old);
  assert.equal(oldBack.theme, "ink");
  // The old one-page default becomes two pages once; a new choice of one page
  // is kept.
  assert.equal(oldBack.settings.version, 3);
  assert.equal(oldBack.settings.spread, true);
  const chosen = shelfDocumentOf(state);
  const chosenExtra = chosen.settings?.extra as Record<string, unknown>;
  chosenExtra.pagefold_web_settings = JSON.stringify({
    ...state.settings,
    version: 3,
    spread: false,
  });
  assert.equal(shelfOfDocument(chosen).settings.spread, false);
});

test("a book kept from the store keeps its text and reopens after a reload", () => {
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    ratings: {},
    sessions: [],
    settings: {},
    theme: "paper",
    name: "",
    collections: [],
    members: {},
  };
  const path = "/store-book/book.epub";
  putBook(state, path, documentOf("Store Book"), { open: true });
  const document = shelfDocumentOf(state);
  assert.equal(document.saved_pages.length, 1);
  assert.equal(document.saved_pages[0]?.url, path);
  assert.ok((document.saved_pages[0]?.chapters.length ?? 0) > 0);
  const back = shelfOfDocument(document);
  const entry = entries(back).find((item) => item.path === path);
  assert.ok(entry);
  assert.equal(entry.missing, false);
  assert.equal(back.books[path]?.document.metadata.title, "Store Book");
  assert.equal(back.books[path]?.document.chapters[0]?.blocks.length, 1);
  assert.equal(back.books[path]?.document.metadata.source.kind, "path");
});

test("a saved web page keeps its picture address and falls back to a designed cover", async () => {
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    ratings: {},
    sessions: [],
    settings: {},
    theme: "paper",
    name: "",
    collections: [],
    members: {},
  };
  const document = documentOf("BBC story");
  const url = "https://www.bbc.co.uk/news/articles/test";
  document.metadata.source = { kind: "url", url };
  document.metadata.site = "bbc.co.uk";
  document.metadata.cover = {
    src: "https://ichef.bbci.co.uk/news/picture.jpg",
    alt: "Picture",
    media_type: "image/jpeg",
  } as never;
  putBook(state, url, document);
  const kept = shelfDocumentOf(state);
  assert.equal(
    kept.books[0]?.cover_path,
    "https://ichef.bbci.co.uk/news/picture.jpg",
  );
  const back = shelfOfDocument(kept);
  const entry = entries(back)[0]!;
  assert.equal(entry.cover?.url, "https://ichef.bbci.co.uk/news/picture.jpg");
  assert.equal(back.books[url]?.document.metadata.source.kind, "url");

  const { installFakeDom } = await import("./fake-dom.ts");
  installFakeDom();
  const { coverOf } = await import("../src/pages/mod.ts");
  const designed = coverOf(
    {
      ...entry,
      path: "https://www.bbc.co.uk/news/articles/plain",
      title: "A page without a picture",
      cover: null,
    } as never,
  );
  assert.match(designed.className, /\bis-page\b/);
  assert.ok(designed.textContent.includes("bbc.co.uk"));
  assert.ok(designed.textContent.includes("A page without a picture"));
  assert.equal(designed.tags("IMG").length, 0);
});

test("highlight ranges and notes survive the account document", () => {
  const state = {
    version: 1 as const,
    books: {},
    marks: {},
    highlights: [],
    notes: [],
    ratings: {},
    sessions: [],
    settings: {},
    theme: "paper",
    name: "",
    collections: [],
    members: {},
  };
  putBook(state, "/books/First.epub", documentOf("First"));
  state.highlights.push({
    id: "h-1",
    book: "/books/First.epub",
    chapter: 0,
    block: 0,
    start: 2,
    end: 7,
    text: "Words",
    colour: "green",
    created_at: 20,
  });
  state.notes.push({
    id: "n-1",
    book: "/books/First.epub",
    chapter: 0,
    block: 0,
    start: 2,
    end: 7,
    text: "A thought",
    highlight: "h-1",
    created_at: 21,
  });
  const document = shelfDocumentOf(state);
  assert.equal(document.highlights.length, 1);
  assert.equal(document.highlights[0]?.start, 2);
  assert.equal(document.highlights[0]?.end, 7);
  assert.equal(document.highlights[0]?.colour, "green");
  assert.equal(document.notes[0]?.highlight, "h-1");
  assert.equal(document.notes[0]?.start, 2);
  const back = shelfOfDocument(document);
  assert.equal(back.highlights[0]?.start, 2);
  assert.equal(back.highlights[0]?.end, 7);
  assert.equal(back.notes[0]?.text, "A thought");
});
