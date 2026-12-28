// P4 discovery: server side search, sorting, fair surfacing for new authors,
// samples on paid books, free books open to signed-out visitors, and rich book
// page data that comes only from stored rows.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import type { Db, Query } from "../src/db.ts";
import { handleDiscover } from "../src/discovery.ts";
import { parseRow } from "../src/publisher-core.ts";
import { applyMigrations } from "./schema.ts";

const appRole = "lumcroft_app";
let pg: PGlite;
let db: Db;

function pgliteDb(database: PGlite): Db {
  return {
    async run(owner, queries: Query[]) {
      await database.exec("begin");
      try {
        if (owner !== null) {
          await database.query("select set_config('request.jwt.claims', $1::text, true)", [
            JSON.stringify({ sub: owner }),
          ]);
        }
        await database.exec(`set local role ${appRole}`);
        const answers: Record<string, unknown>[][] = [];
        for (const query of queries) {
          const answer = await database.query(query.text, (query.values ?? []) as never[]);
          answers.push(answer.rows as Record<string, unknown>[]);
        }
        await database.exec("commit");
        return answers;
      } catch (error) {
        await database.exec("rollback").catch(() => {});
        throw error;
      }
    },
  };
}

before(async () => {
  pg = await PGlite.create();
  await applyMigrations(pg);
  await pg.exec(`
    create role ${appRole} nologin;
    grant usage on schema public to ${appRole};
    grant select, insert, update, delete on all tables in schema public to ${appRole};
  `);
  db = pgliteDb(pg);
});

after(async () => {
  await pg.close();
});

beforeEach(async () => {
  await pg.exec(
    `truncate table pagefold_users, ai_use, auth_tries, auth_codes, ai_cache, reader_talk cascade`,
  );
  await seed();
});

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

async function discover(
  path: string,
  options: { method?: string; cookie?: string } = {},
): Promise<Answer> {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  const response = await handleDiscover(
    new Request(`https://p4.test${path}`, { method: options.method ?? "GET", headers }),
    new URL(`https://p4.test${path}`).pathname,
    {},
    async () => db,
    {},
  );
  assert.ok(response, `discover handles ${path}`);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const LONG_DESCRIPTION =
  "A long and complete description for the discovery tests, with enough words to pass the length check and tell readers what the book is about from the stored listing itself, without any placeholder text.";

function previewJson(label: string): Record<string, unknown> {
  return {
    words: 12,
    total_words: 1200,
    percent: 10,
    chapters: [
      {
        title: "First Chapter",
        blocks: [
          {
            type: "paragraph",
            content: { text: `${label} sample words that come from the stored file.`, spans: [] },
          },
        ],
      },
    ],
  };
}

function documentJson(label: string): Record<string, unknown> {
  return {
    schema_version: 2,
    metadata: { title: label, author: "Ada Writer", language: "en" },
    chapters: [
      {
        title: "First Chapter",
        blocks: [
          {
            type: "paragraph",
            content: { text: `${label} full text from the stored file.`, spans: [] },
          },
        ],
      },
    ],
  };
}

async function insertBook(values: Record<string, unknown>): Promise<void> {
  const row: Record<string, unknown> = {
    id: "",
    publisher_id: "u1",
    title: "Book",
    author: "Ada Writer",
    description: LONG_DESCRIPTION,
    language: "en",
    categories: ["Fantasy"],
    tags: ["dragons"],
    cover_type: "image/png",
    cover_data: "QUJD",
    format: "epub",
    file_name: "book.epub",
    file_size: 8,
    file_sha256: "hash",
    file_data: "UEsDBA==",
    document_json: documentJson("BOOK"),
    preview_json: previewJson("SAMPLE-TEXT"),
    word_count: 20000,
    price_pence: 499,
    status: "approved",
    validation_status: "passed",
    work_id: null,
    pen_name_id: null,
    sample_type: "percent",
    sample_percent: 10,
    sample_mode: "server_extract",
    sample_chapter: null,
    share_code: null,
    published_at: new Date(),
    ...values,
  };
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, description, language, categories, tags,
        cover_type, cover_data, format, file_name, file_size, file_sha256, file_data,
        document_json, preview_json, word_count, price_pence, status, validation_status,
        work_id, pen_name_id, sample_type, sample_percent, sample_mode, sample_chapter,
        share_code, published_at)
     values ($1, $2, $3, $4, $5, $6, $7::text[], $8::text[],
             $9, $10, $11, $12, $13, $14, $15,
             $16::jsonb, $17::jsonb, $18, $19, $20, $21,
             $22, $23, $24, $25, $26, $27,
             $28, $29)`,
    [
      row.id,
      row.publisher_id,
      row.title,
      row.author,
      row.description,
      row.language,
      row.categories,
      row.tags,
      row.cover_type,
      row.cover_data,
      row.format,
      row.file_name,
      row.file_size,
      row.file_sha256,
      row.file_data,
      JSON.stringify(row.document_json),
      JSON.stringify(row.preview_json),
      row.word_count,
      row.price_pence,
      row.status,
      row.validation_status,
      row.work_id,
      row.pen_name_id,
      row.sample_type,
      row.sample_percent,
      row.sample_mode,
      row.sample_chapter,
      row.share_code,
      row.published_at,
    ],
  );
}

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 86_400_000);
}

async function seed(): Promise<void> {
  // Two publishers with author profiles, pen names and works.
  await pg.query(
    `insert into pagefold_users (id, email, role, display_name) values
       ('u1', 'ada@example.com', 'publisher', 'Ada Writer'),
       ('u2', 'new@example.com', 'publisher', 'New Voice'),
       ('r1', 'r1@example.com', 'reader', null),
       ('r2', 'r2@example.com', 'reader', null),
       ('r3', 'r3@example.com', 'reader', null),
       ('r4', 'r4@example.com', 'reader', null),
       ('r5', 'r5@example.com', 'reader', null),
       ('q1', 'q1@example.com', 'reader', null),
       ('q2', 'q2@example.com', 'reader', null),
       ('q3', 'q3@example.com', 'reader', null),
       ('q4', 'q4@example.com', 'reader', null),
       ('q5', 'q5@example.com', 'reader', null)`,
  );
  await pg.query(
    `insert into pagefold_author_profiles (id, user_id, slug, display_name) values
       ('a1', 'u1', 'ada-writer', 'Ada Writer'),
       ('a2', 'u2', 'new-voice', 'New Voice')`,
  );
  await pg.query(
    `insert into pagefold_pen_names (id, author_id, name, slug, is_default) values
       ('pn1', 'a1', 'Quill Ada', 'quill-ada', true),
       ('pn2', 'a2', 'New Pen', 'new-pen', true)`,
  );
  await pg.query(
    `insert into pagefold_works (id, author_id, pen_name_id, slug, title) values
       ('w1', 'a1', 'pn1', 'fresh-lantern', 'Fresh Lantern'),
       ('w2', 'a2', 'pn2', 'dawn-song', 'Dawn Song'),
       ('w3', 'a1', 'pn1', 'old-popular', 'Old Popular'),
       ('w4', 'a1', 'pn1', 'free-field-guide', 'Free Field Guide'),
       ('w5', 'a1', 'pn1', 'hidden-gem', 'Hidden Gem'),
       ('w6', 'a1', 'pn1', 'tag-book', 'Tag Book')`,
  );
  await pg.query(
    `insert into pagefold_series (id, author_id, slug, title, description)
       values ('s1', 'a1', 'lantern-cycle', 'Lantern Cycle', 'A series for the discovery test.')`,
  );
  await pg.query(
    `insert into pagefold_series_items (series_id, work_id, position) values
       ('s1', 'w1', 1), ('s1', 'w6', 2)`,
  );

  // The new complete independent book: fresh, full metadata, in a series,
  // with a stored sample. Published right now.
  await insertBook({
    id: "b_new",
    title: "Fresh Lantern",
    work_id: "w1",
    pen_name_id: "pn1",
    published_at: new Date(),
    share_code: "FRESH2",
    preview_json: previewJson("SAMPLE-TEXT-FIRST"),
    document_json: documentJson("FRESH-LANTERN"),
  });

  // An older, popular book from an established publisher (5 sales, 5 ratings).
  await insertBook({
    id: "b_old",
    title: "Old Popular",
    author: "Ada Writer",
    work_id: "w3",
    pen_name_id: "pn1",
    price_pence: 999,
    published_at: daysAgo(200),
    categories: ["Fantasy"],
    tags: ["classic"],
  });
  for (const index of [1, 2, 3, 4, 5]) {
    await pg.query(
      `insert into pagefold_purchases
         (id, book_id, buyer_id, publisher_id, amount_pence, currency, status, paid_at, environment)
       values ($1, 'b_old', $2, 'u1', 999, 'gbp', 'paid', now(), 'live')`,
      [`pur_old_${String(index)}`, `r${String(index)}`],
    );
    await pg.query(
      `insert into pagefold_books (user_id, id, title, author, format, location)
       values ($1, 'store:pub-b_old.epub', 'Old Popular', 'Ada Writer', 'epub', 'store:pub-b_old.epub')`,
      [`q${String(index)}`],
    );
    await pg.query(
      `insert into pagefold_ratings (user_id, book_id, stars) values ($1, 'store:pub-b_old.epub', 5)`,
      [`q${String(index)}`],
    );
  }

  // A new independent author with one recent complete book and no sales.
  await insertBook({
    id: "b_voice",
    publisher_id: "u2",
    author: "New Voice",
    title: "Dawn Song",
    pen_name: undefined,
    pen_name_id: "pn2",
    work_id: "w2",
    categories: ["Poetry"],
    tags: ["verse"],
    price_pence: 199,
    published_at: daysAgo(20),
    author_slug: undefined,
  });

  // A free book readable without an account. No sample needed.
  await insertBook({
    id: "b_free",
    title: "Free Field Guide",
    work_id: "w4",
    pen_name_id: "pn1",
    price_pence: 0,
    categories: ["Nonfiction"],
    tags: ["guide"],
    sample_type: "none",
    preview_json: {},
    document_json: documentJson("FREE-FIELD-GUIDE"),
    published_at: daysAgo(30),
  });

  // An older complete book with no ratings: a hidden gem candidate.
  await insertBook({
    id: "b_gem",
    title: "Hidden Gem",
    work_id: "w5",
    pen_name_id: "pn1",
    price_pence: 299,
    categories: ["Adventure"],
    tags: ["quest"],
    published_at: daysAgo(40),
  });

  // A book with a dragon tag for tag filters.
  await insertBook({
    id: "b_tag",
    title: "Tag Book",
    work_id: "w6",
    pen_name_id: "pn1",
    price_pence: 299,
    tags: ["dragons", "maps"],
    published_at: daysAgo(25),
  });

  // Five recent paid fillers by the established publisher so the new release
  // spot does not swallow every other section candidate.
  for (let index = 1; index <= 5; index += 1) {
    await insertBook({
      id: `b_fill_${String(index)}`,
      publisher_id: "u1",
      title: `Recent Filler ${String(index)}`,
      author: "Ada Writer",
      pen_name_id: "pn1",
      work_id: null,
      categories: ["Fantasy"],
      tags: [],
      description: "Short filler.",
      cover_data: null,
      preview_json: {},
      sample_type: "none",
      word_count: 500,
      price_pence: 199,
      published_at: daysAgo(index),
    });
  }

  // A sparse but real approved free book: no description, cover, tags,
  // categories, sample, pen name, work or series. Missing fields stay null.
  await insertBook({
    id: "b_sparse",
    title: "Plain Book",
    author: "Plain Author",
    description: "",
    categories: [],
    tags: [],
    cover_data: null,
    sample_type: "none",
    preview_json: {},
    document_json: documentJson("PLAIN-BOOK"),
    price_pence: 0,
    published_at: daysAgo(2),
  });

  // Books that must never appear in public discovery.
  for (const status of ["draft", "pending", "rejected", "unpublished"]) {
    await insertBook({
      id: `b_${status}`,
      title: `Secret ${status} book`,
      author: "Secret Writer",
      categories: ["Fantasy"],
      tags: ["dragons"],
      price_pence: 0,
      status,
      validation_status: status === "pending" ? "pending" : "passed",
      preview_json: previewJson("SECRET"),
    });
  }
}

interface ResultBook {
  id: string;
  title: string;
  author: string;
  pen_name: string | null;
  author_url: string | null;
  work_slug: string | null;
  description: string;
  categories: string[];
  tags: string[];
  price_pence: number;
  list_price_pence: number;
  on_sale: boolean;
  is_free: boolean;
  cover_url: string | null;
  has_sample: boolean;
  sample_title: string | null;
  sample_url: string;
  series: { id: string; title: string; slug: string; position: number } | null;
  average_rating: number;
  rating_count: number;
  match_score: number;
  fair_score: number;
  published_at: string | null;
}

async function search(query: string): Promise<{
  books: ResultBook[];
  total: number;
  sort: string;
  ranking: Record<string, unknown>;
}> {
  const answer = await discover(`/v1/discover/search${query}`);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body as unknown as {
    books: ResultBook[];
    total: number;
    sort: string;
    ranking: Record<string, unknown>;
  };
}

test("P4 search finds by title, author, pen name, tag and category and hides unapproved books", async () => {
  const byTitle = await search("?q=Fresh%20Lantern");
  assert.equal(byTitle.books[0]?.id, "b_new");
  assert.equal(byTitle.books[0]?.title, "Fresh Lantern");

  const byAuthor = await search("?q=Ada%20Writer");
  assert.ok(byAuthor.books.some((book) => book.id === "b_new"));
  assert.ok(byAuthor.books.some((book) => book.id === "b_free"));
  assert.ok(!byAuthor.books.some((book) => book.id === "b_voice"));

  // The pen name is different from the author name, so only a pen-name match
  // finds these books.
  const byPen = await search("?q=Quill%20Ada");
  assert.ok(byPen.books.length > 0);
  assert.ok(byPen.books.some((book) => book.id === "b_new"));
  assert.ok(byPen.books.every((book) => book.pen_name === "Quill Ada"));

  const byTag = await search("?q=dragons");
  assert.deepEqual(byTag.books.map((book) => book.id).sort(), ["b_new", "b_tag"]);

  const byCategory = await search("?q=Fantasy&category=Awesome".replace("Awesome", "Fantasy"));
  assert.ok(byCategory.books.some((book) => book.id === "b_new"));
  assert.ok(byCategory.books.every((book) => book.categories.includes("Fantasy")));

  const filtered = await search("?category=Fantasy&tag=dragons");
  assert.deepEqual(filtered.books.map((book) => book.id).sort(), ["b_new", "b_tag"]);

  // Every search response states the ranking rule: no paid placement.
  assert.equal(byTitle.ranking.no_paid_placement, true);
  assert.match(String(byTitle.ranking.rule), /No paid placement/i);

  // Draft, pending, rejected and unpublished books never appear, even when
  // their exact title or unique tag is typed.
  for (const status of ["draft", "pending", "rejected", "unpublished"]) {
    const hidden = await search(`?q=Secret%20${status}`);
    assert.equal(hidden.total, 0, `${status} book must stay hidden`);
    assert.ok(!hidden.books.some((book) => book.id === `b_${status}`));
  }
  const all = await search("?limit=50");
  for (const status of ["draft", "pending", "rejected", "unpublished"]) {
    assert.ok(!all.books.some((book) => book.id === `b_${status}`));
  }
  assert.equal(all.total, all.books.length);
});

test("P4 free books are findable signed out and pages sort correctly with pagination", async () => {
  // No cookie at all: the search route is public.
  const free = await search("?free=1&limit=50");
  assert.ok(free.books.length >= 2);
  assert.ok(free.books.every((book) => book.is_free === true && book.price_pence === 0));
  assert.ok(free.books.some((book) => book.id === "b_free"));
  assert.ok(free.books.some((book) => book.id === "b_sparse"));
  assert.ok(!free.books.some((book) => book.id === "b_old"));

  const newest = await search("?sort=newest&limit=50");
  assert.equal(newest.books[0]?.id, "b_new");
  assert.equal(newest.sort, "newest");
  const dates = newest.books.map((book) => Date.parse(book.published_at ?? ""));
  for (let index = 1; index < dates.length; index += 1) {
    assert.ok((dates[index - 1] ?? 0) >= (dates[index] ?? 0), "newest sorts by date");
  }

  const expensive = await search("?sort=price_high&limit=50");
  assert.equal(expensive.books[0]?.id, "b_old");
  assert.equal(expensive.books[0]?.price_pence, 999);

  const cheap = await search("?sort=price_low&limit=50");
  assert.equal(cheap.books[0]?.price_pence, 0);

  const byTitle = await search("?sort=title&limit=50");
  const titles = byTitle.books.map((book) => book.title.toLowerCase());
  assert.deepEqual(titles, [...titles].sort());

  // Pagination returns disjoint pages and the same total.
  const first = await search("?sort=title&limit=3&offset=0");
  const second = await search("?sort=title&limit=3&offset=3");
  assert.equal(first.total, 12);
  assert.equal(second.total, 12);
  assert.equal(first.books.length, 3);
  assert.equal(second.books.length, 3);
  const firstIds = new Set(first.books.map((book) => book.id));
  assert.ok(second.books.every((book) => !firstIds.has(book.id)));

  const invalidSort = await search("?sort=paid_boost&limit=50");
  assert.equal(invalidSort.sort, "relevance");
  const badLimit = await discover("/v1/discover/search?limit=500");
  assert.equal(badLimit.status, 400);
});

test("P4 fair surfacing lets a new complete book pass an older popular one, with no repeats in home spots", async () => {
  const fair = await search("?sort=fair&limit=50");
  assert.equal(fair.sort, "fair");
  const order = fair.books.map((book) => book.id);
  const newIndex = order.indexOf("b_new");
  const oldIndex = order.indexOf("b_old");
  assert.ok(newIndex >= 0 && oldIndex >= 0);
  assert.ok(newIndex < oldIndex, "the new complete book outranks the older popular book");
  const voiceIndex = order.indexOf("b_voice");
  assert.ok(voiceIndex >= 0 && voiceIndex < oldIndex, "the new independent author also passes the old popular book");
  const newBook = fair.books[newIndex]!;
  const oldBook = fair.books[oldIndex]!;
  assert.ok(newBook.fair_score > oldBook.fair_score);
  assert.equal(newBook.is_free, false, "money is not what lifts the new book");
  // Popularity is capped to a tiny tiebreak: 5 ratings add only 0.025.
  assert.ok(oldBook.rating_count === 5);
  assert.ok(Math.abs(oldBook.average_rating - 5) < 0.01);

  const home = await discover("/v1/discover/home");
  assert.equal(home.status, 200, JSON.stringify(home.body));
  const sections = home.body.sections as Record<string, ResultBook[]>;
  assert.ok(Array.isArray(sections.new_releases));
  assert.ok(Array.isArray(sections.fresh_voices));
  assert.ok(Array.isArray(sections.hidden_gems));
  assert.ok(sections.new_releases.some((book) => book.id === "b_new"));
  assert.ok(
    sections.fresh_voices.some((book) => book.id === "b_voice"),
    "the new independent author gets a fresh voices spot",
  );
  assert.ok(!sections.fresh_voices.some((book) => book.id === "b_old"));
  assert.ok(!sections.fresh_voices.some((book) => book.id === "b_new"));
  assert.ok(
    sections.hidden_gems.some((book) => book.id === "b_gem"),
    "the older unrated complete book gets a hidden gems spot",
  );

  // Section spots do not repeat the same book across sections.
  const seen = new Set<string>();
  for (const [name, books] of Object.entries(sections)) {
    for (const book of books) {
      assert.ok(!seen.has(book.id), `${book.id} repeats in ${name}`);
      seen.add(book.id);
    }
  }

  // Categories come from the approved books only.
  const categories = home.body.categories as { name: string; count: number }[];
  assert.ok(categories.some((row) => row.name === "Fantasy" && row.count >= 1));
  const ranking = home.body.ranking as Record<string, unknown>;
  assert.equal(ranking.no_paid_placement, true);
  assert.equal(ranking.rotation, "weekly");
  assert.match(String(ranking.rule), /No paid placement/i);
});

test("P4 rich book page data comes from the stored file, with paid samples and free books readable signed out", async () => {
  const paid = await discover("/v1/discover/books/b_new");
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  const book = paid.body.book as Record<string, unknown>;
  assert.equal(book.id, "b_new");
  assert.equal(book.title, "Fresh Lantern");
  assert.equal(book.author, "Ada Writer");
  assert.equal(book.pen_name, "Quill Ada");
  assert.equal(book.author_slug, "ada-writer");
  assert.equal(book.author_url, "/authors/ada-writer");
  assert.equal(book.work_slug, "fresh-lantern");
  assert.equal(book.work_url, "/books/fresh-lantern");
  assert.equal(book.description, LONG_DESCRIPTION);
  assert.deepEqual(book.categories, ["Fantasy"]);
  assert.deepEqual(book.tags, ["dragons"]);
  assert.equal(book.price_pence, 499);
  assert.equal(book.is_free, false);
  assert.equal(book.currency, "gbp");
  assert.equal(book.cover_url, "/api/v1/store/books/b_new/cover");
  assert.equal(book.word_count, 20000);
  assert.equal(book.publisher_name, "Ada Writer");
  assert.equal(book.verified, true);
  assert.equal(book.share_code, "FRESH2");
  assert.equal(book.share_url, "/b/FRESH2");
  const series = book.series as {
    title: string;
    slug: string;
    position: number;
    items: { work_id: string; title: string; position: number; book_id: string | null }[];
  };
  assert.equal(series.title, "Lantern Cycle");
  assert.equal(series.slug, "lantern-cycle");
  assert.equal(series.position, 1);
  assert.deepEqual(series.items.map((item) => item.work_id), ["w1", "w6"]);
  assert.equal(series.items[0]?.book_id, "b_new");

  // Paid and signed out: free sample from the stored file, not the full text.
  assert.equal(book.access, "preview");
  assert.equal(book.can_read, false);
  assert.equal(book.owned, false);
  assert.equal(book.content_url, null);
  assert.equal(book.has_sample, true);
  const preview = book.preview as { chapters: { title: string; blocks: { content: { text: string } }[] }[] };
  assert.equal(preview.chapters[0]?.title, "First Chapter");
  assert.match(preview.chapters[0]?.blocks[0]?.content.text ?? "", /SAMPLE-TEXT-FIRST/);
  assert.deepEqual(book.sample, book.preview);

  // A free approved book is readable with no account at all.
  const free = await discover("/v1/discover/books/b_free");
  assert.equal(free.status, 200, JSON.stringify(free.body));
  const freeBook = free.body.book as Record<string, unknown>;
  assert.equal(freeBook.is_free, true);
  assert.equal(freeBook.access, "full");
  assert.equal(freeBook.can_read, true);
  assert.equal(freeBook.content_url, "/api/v1/store/books/b_free/content");
  assert.equal(freeBook.preview, null);
  assert.equal(freeBook.has_sample, false);
  const content = await db.run(null, [
    { text: "select pagefold_publisher_content('b_free') as content" },
  ]);
  const readable = parseRow(content, 0, "content") as { full: boolean; document: Record<string, unknown> };
  assert.equal(readable.full, true);
  assert.match(JSON.stringify(readable.document), /FREE-FIELD-GUIDE/);

  // Missing metadata stays empty or null, never a placeholder.
  const sparse = await discover("/v1/discover/books/b_sparse");
  assert.equal(sparse.status, 200);
  const plain = sparse.body.book as Record<string, unknown>;
  assert.equal(plain.title, "Plain Book");
  assert.equal(plain.description, "");
  assert.equal(plain.cover_url, null);
  assert.equal(plain.series, null);
  assert.equal(plain.pen_name, null);
  assert.equal(plain.author_slug, null);
  assert.equal(plain.author_url, null);
  assert.equal(plain.work_slug, null);
  assert.equal(plain.preview, null);
  assert.equal(plain.has_sample, false);
  assert.equal(plain.publisher_name, "Ada Writer");

  // An unapproved book and an unknown id are not public.
  for (const id of ["b_pending", "b_draft", "b_rejected", "b_unpublished", "no_such_book"]) {
    const hidden = await discover(`/v1/discover/books/${id}`);
    assert.equal(hidden.status, 404, `${id} is not public`);
  }
  const wrongMethod = await discover("/v1/discover/books/b_new", { method: "POST" });
  assert.equal(wrongMethod.status, 405);
  const unknownPath = await discover("/v1/discover/nope");
  assert.equal(unknownPath.status, 404);
});
