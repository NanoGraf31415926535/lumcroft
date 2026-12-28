// The web reader saves one row at a time through `/v1/reader/*`, not by
// sending the whole shelf again. The place a reader stops comes back after a
// sign out, on another device, and after another sign in.

import assert from "node:assert/strict";
import test from "node:test";

const BOOK = "store:pub-p3_book.epub";

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}

type ShelfDoc = Record<string, unknown> & {
  books: { id: string; last_read: number | null; collections: string[] }[];
  positions: { book: string; chapter: number; block: number; percent: number; updated_at: number }[];
  highlights: { id: string; book: string; chapter: number; block: number; start: number; end: number; text: string; colour: string; created_at: number }[];
  notes: { id: string; book: string; chapter: number; block: number; start: number; end: number; text: string; highlight: string | null; created_at: number }[];
  collections: { id: string; name: string; order: number }[];
};

function seedDocument(): ShelfDoc {
  return {
    schema_version: 3,
    books: [
      {
        id: BOOK,
        title: "Owned Book",
        author: "A Writer",
        format: "epub",
        location: BOOK,
        source: "local_file",
        added_at: 1700000000,
        last_read: 1700000000,
        cover_path: null,
        collections: [],
        from_store: null,
        language: "en",
        work_id: "owned book|a writer",
      },
    ],
    collections: [{ id: "c-evening", name: "Evening", order: 0 }],
    positions: [{ book: BOOK, chapter: 0, block: 0, percent: 0, updated_at: 1700000000 }],
    highlights: [],
    notes: [],
    bookmarks: [],
    ratings: [],
    settings: {},
    saved_pages: [
      {
        id: `page-${BOOK}`,
        url: BOOK,
        title: "Owned Book",
        blocks: [{ type: "paragraph", content: { text: "Once upon a time.", spans: [] } }],
        chapters: [
          {
            title: "One",
            blocks: [
              { type: "paragraph", content: { text: "Once upon a time.", spans: [] } },
            ],
          },
        ],
        saved_at: 1700000000,
        next: null,
      },
    ],
    sessions: [],
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("the web reader writes single rows and the position returns on another device and sign-in", async () => {
  let server = seedDocument();
  const calls: Call[] = [];
  let activeCookie = "";
  let sessions = 0;
  let highlightCount = 0;
  let noteCount = 0;
  let clock = 1800000000;
  let valid = false;

  function signedIn(): boolean {
    return activeCookie !== "" && valid;
  }

  function parseBody(init?: RequestInit): Record<string, unknown> | null {
    if (typeof init?.body !== "string") {
      return null;
    }
    try {
      return JSON.parse(init.body) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const path = url.replace(/^https?:\/\/[^/]+/, "").replace(/^\/api/, "");
    const body = parseBody(init);
    calls.push({ method, path, body });

    if (path === "/v1/auth/login") {
      sessions += 1;
      valid = true;
      activeCookie = `sid=session-${String(sessions)}`;
      return json(200, { signed_in: true });
    }
    if (path === "/v1/auth/me") {
      if (!signedIn()) {
        return json(401, { signed_in: false });
      }
      return json(200, {
        signed_in: true,
        user: { id: "u1", email: "reader@example.com", is_admin: false, role: "reader" },
      });
    }
    if (path === "/v1/auth/logout") {
      activeCookie = "";
      valid = false;
      return json(200, { signed_in: false });
    }
    if (path.startsWith("/v1/") && !signedIn()) {
      return json(401, { error: "Sign in to use your shelf." });
    }

    if (path === "/v1/shelf" && method === "GET") {
      return json(200, server);
    }
    if (path === "/v1/shelf" && method === "PUT") {
      server = (body ?? {}) as ShelfDoc;
      return json(200, { saved: true });
    }
    if (path === "/v1/reader/position" && method === "POST") {
      const book = String(body?.book ?? "");
      const entry = server.books.find((row) => row.id === book);
      if (!entry) {
        return json(404, { error: "that book is not on your shelf" });
      }
      clock += 5;
      const chapter = Math.max(0, Math.trunc(Number(body?.chapter ?? 0)));
      const block = Math.max(0, Math.trunc(Number(body?.block ?? 0)));
      const percent = Math.min(1, Math.max(0, Number(body?.percent ?? 0)));
      const existing = server.positions.find((row) => row.book === book);
      if (existing) {
        existing.chapter = chapter;
        existing.block = block;
        existing.percent = percent;
        existing.updated_at = clock;
      } else {
        server.positions.push({ book, chapter, block, percent, updated_at: clock });
      }
      entry.last_read = clock;
      return json(200, { position: { book, chapter, block, percent, updated_at: clock } });
    }
    if (path === "/v1/reader/highlights" && method === "POST") {
      const book = String(body?.book ?? "");
      const id = typeof body?.id === "string" && body.id ? body.id : `h${String(++highlightCount)}`;
      const known = server.highlights.find((row) => row.id === id && row.book === book);
      const saved = {
        id,
        book,
        chapter: Math.trunc(Number(body?.chapter ?? 0)),
        block: Math.trunc(Number(body?.block ?? 0)),
        start: Math.trunc(Number(body?.start ?? 0)),
        end: Math.trunc(Number(body?.end ?? 0)),
        text: String(body?.text ?? "").trim(),
        colour: String(body?.colour ?? "yellow") || "yellow",
        created_at: known ? known.created_at : ++clock,
      };
      server.highlights = server.highlights.filter((row) => !(row.id === id && row.book === book));
      server.highlights.push(saved);
      return json(200, { highlight: saved });
    }
    const highlightDel = /^\/v1\/reader\/highlights\/([^/]+)$/.exec(path);
    if (highlightDel && method === "DELETE") {
      const id = decodeURIComponent(highlightDel[1] ?? "");
      const before = server.highlights.length;
      server.highlights = server.highlights.filter((row) => row.id !== id);
      for (const note of server.notes) {
        if (note.highlight === id) {
          note.highlight = null;
        }
      }
      return json(200, { result: { id, removed: server.highlights.length !== before } });
    }
    if (path === "/v1/reader/notes" && method === "POST") {
      const book = String(body?.book ?? "");
      const id = typeof body?.id === "string" && body.id ? body.id : `n${String(++noteCount)}`;
      const known = server.notes.find((row) => row.id === id && row.book === book);
      const saved = {
        id,
        book,
        chapter: Math.trunc(Number(body?.chapter ?? 0)),
        block: Math.trunc(Number(body?.block ?? 0)),
        start: Math.trunc(Number(body?.start ?? 0)),
        end: Math.trunc(Number(body?.end ?? 0)),
        text: String(body?.text ?? "").trim(),
        highlight: typeof body?.highlight === "string" && body.highlight ? body.highlight : null,
        created_at: known ? known.created_at : ++clock,
      };
      server.notes = server.notes.filter((row) => !(row.id === id && row.book === book));
      server.notes.push(saved);
      return json(200, { note: saved });
    }
    const noteDel = /^\/v1\/reader\/notes\/([^/]+)$/.exec(path);
    if (noteDel && method === "DELETE") {
      const id = decodeURIComponent(noteDel[1] ?? "");
      const before = server.notes.length;
      server.notes = server.notes.filter((row) => row.id !== id);
      return json(200, { result: { id, removed: server.notes.length !== before } });
    }
    const member = /^\/v1\/reader\/collections\/([^/]+)\/books$/.exec(path);
    if (member && method === "POST") {
      const id = decodeURIComponent(member[1] ?? "");
      const book = server.books.find((row) => row.id === String(body?.book ?? ""));
      if (!book) {
        return json(404, { error: "that book is not on your shelf" });
      }
      const join = body?.member !== false;
      book.collections = join
        ? Array.from(new Set([...book.collections, id]))
        : book.collections.filter((item) => item !== id);
      return json(200, {
        membership: {
          book: book.id,
          collection: id,
          member: join,
          collections: book.collections,
        },
      });
    }
    return json(404, { error: `no fake route for ${method} ${path}` });
  }) as typeof fetch;

  const { webApi } = await import("../src/platform/web-api.ts");
  const { forgetShelf } = await import("../src/platform/web-shelf.ts");

  forgetShelf();
  await webApi.accountSignIn("reader@example.com", "reader long password 42");

  // Device A already has the book on its shelf and opens it.
  const opened = await webApi.openBook(BOOK);
  assert.equal(opened.position.chapter, 0);
  const putsAfterOpen = calls.filter((call) => call.method === "PUT" && call.path === "/v1/shelf").length;

  // Save the exact place. Only the single-row route is called.
  const entriesAfter = await webApi.savePosition(BOOK, { chapter: 2, page: 7, percent: 0.42 });
  assert.equal(entriesAfter[0]?.position.chapter, 2);
  assert.equal(entriesAfter[0]?.position.page, 7);
  assert.equal(entriesAfter[0]?.position.percent, 0.42);
  const positionCall = calls.find((call) => call.path === "/v1/reader/position");
  assert.ok(positionCall, "the position route is called");
  assert.equal(positionCall?.method, "POST");
  assert.deepEqual(positionCall?.body, { book: BOOK, chapter: 2, block: 7, percent: 0.42 });
  const putsAfterPosition = calls.filter((call) => call.method === "PUT" && call.path === "/v1/shelf").length;
  assert.equal(putsAfterPosition, putsAfterOpen, "saving a position does not rewrite the whole shelf");

  // A highlight, a note and a collection membership each use a single row too.
  const highlight = await webApi.saveHighlight(BOOK, {
    chapter: 2,
    block: 7,
    start: 10,
    end: 24,
    text: "A marked passage",
    colour: "green",
  });
  assert.equal(highlight.text, "A marked passage");
  assert.equal(highlight.colour, "green");
  assert.ok(calls.some((call) => call.path === "/v1/reader/highlights" && call.method === "POST"));
  const recoloured = await webApi.updateHighlight(BOOK, highlight.id, "blue");
  assert.equal(recoloured.colour, "blue");
  assert.equal(recoloured.id, highlight.id);
  const note = await webApi.saveNote(BOOK, {
    chapter: 2,
    block: 7,
    start: 10,
    end: 24,
    text: "My private thought",
    highlight: highlight.id,
  });
  assert.equal(note.text, "My private thought");
  assert.equal(note.highlight, highlight.id);
  assert.ok(calls.some((call) => call.path === "/v1/reader/notes" && call.method === "POST"));
  await webApi.addToCollection(BOOK, "Evening");
  assert.ok(
    calls.some(
      (call) => call.path === "/v1/reader/collections/c-evening/books" && call.method === "POST",
    ),
  );
  const putsAfterRows = calls.filter((call) => call.method === "PUT" && call.path === "/v1/shelf").length;
  assert.equal(putsAfterRows, putsAfterOpen, "marks and collections do not rewrite the whole shelf");

  // Device A closes and signs out. Device B signs in with a new session.
  const cookieBefore = activeCookie;
  await webApi.accountSignOut();
  await webApi.accountSignIn("reader@example.com", "reader long password 42");
  assert.notEqual(activeCookie, cookieBefore, "the second sign in has a new session cookie");
  const deviceB = await webApi.openBook(BOOK);
  assert.equal(deviceB.position.chapter, 2);
  assert.equal(deviceB.position.page, 7);
  assert.equal(deviceB.position.percent, 0.42);
  const shelfB = await webApi.recentBooks();
  assert.equal(shelfB[0]?.position.chapter, 2);
  assert.equal(shelfB[0]?.position.page, 7);
  assert.equal(shelfB[0]?.position.percent, 0.42);
  const marksB = await webApi.highlights(BOOK);
  assert.equal(marksB.length, 1);
  assert.equal(marksB[0]?.colour, "blue");
  const notesB = await webApi.notes(BOOK);
  assert.equal(notesB.length, 1);
  assert.equal(notesB[0]?.text, "My private thought");

  // Another sign in, on a third session, brings the same place back again.
  await webApi.accountSignOut();
  await webApi.accountSignIn("reader@example.com", "reader long password 42");
  const deviceC = await webApi.recentBooks();
  assert.equal(deviceC[0]?.position.chapter, 2);
  assert.equal(deviceC[0]?.position.page, 7);
  assert.equal(deviceC[0]?.position.percent, 0.42);
  const putsAtEnd = calls.filter((call) => call.method === "PUT" && call.path === "/v1/shelf").length;
  assert.equal(putsAtEnd, putsAfterOpen + 1, "only the opens rewrote the shelf");

  // Removing a mark and a note uses the delete routes.
  const removedHighlight = await webApi.removeHighlight(BOOK, highlight.id);
  assert.equal(removedHighlight, true);
  assert.ok(calls.some((call) => call.path.startsWith("/v1/reader/highlights/") && call.method === "DELETE"));
  const removedNote = await webApi.removeNote(BOOK, note.id);
  assert.equal(removedNote, true);
  assert.ok(calls.some((call) => call.path.startsWith("/v1/reader/notes/") && call.method === "DELETE"));
  forgetShelf();
});
