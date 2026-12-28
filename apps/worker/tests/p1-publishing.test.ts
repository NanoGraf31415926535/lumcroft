// P1 publishing and Author Studio: licence consent, platform metadata from the
// verified file, public pages, review before release for free and paid books,
// unpublish, export, removal keeping buyer access, series and author isolation.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";
import { epubBase64 } from "./epub.ts";
import { applyMigrations } from "./schema.ts";

const appRole = "lumcroft_app";
const LICENCE_VERSION = "2026-12-28";
let pg: PGlite;
let db: Db;
let ipCounter = 10;

function nextIp(): string {
  ipCounter += 1;
  return `203.0.113.${String(ipCounter % 250)}`;
}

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
  await pg.exec(`create role ${appRole} nologin; grant usage on schema public to ${appRole}; grant select, insert, update, delete on all tables in schema public to ${appRole};`);
  db = pgliteDb(pg);
});

after(async () => {
  await pg.close();
});

beforeEach(async () => {
  await pg.exec("truncate table pagefold_users, ai_use, auth_tries, auth_codes, ai_cache, reader_talk cascade");
});

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
  response: Response;
}

async function call(
  path: string,
  options: { method?: string; cookie?: string; body?: unknown; ip?: string; env?: ApiEnv } = {},
): Promise<Answer> {
  const headers: Record<string, string> = { "cf-connecting-ip": options.ip ?? nextIp() };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await handleApi(
    new Request(`https://p1.test${path}`, {
      method: options.method ?? (options.body !== undefined ? "POST" : "GET"),
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    options.env ?? {},
    async () => db,
  );
  assert.ok(response, `the service should answer ${path}`);
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: response.status, body, response };
}

async function accountFor(
  email: string,
  password: string,
  role?: "reader" | "publisher",
  admin = false,
): Promise<{ cookie: string; userId: string }> {
  const ip = nextIp();
  const made = await call("/v1/auth/register", {
    body: { age_13: true, email, password, ...(role ? { role } : {}) },
    ip,
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  if (admin) {
    await pg.query(
      "update pagefold_users set is_admin = true where id = (select user_id from auth_credentials where email = $1)",
      [email],
    );
  }
  const signed = await call("/v1/auth/login", { body: { email, password }, ip });
  assert.equal(signed.status, 200, JSON.stringify(signed.body));
  const me = await call("/v1/auth/me", { cookie: cookieOf(signed.response), ip });
  assert.equal(me.status, 200);
  return { cookie: cookieOf(signed.response), userId: String((me.body.user as { id: string }).id) };
}

async function acceptLicence(cookie: string, displayName = "Studio Press"): Promise<Answer> {
  return await call("/v1/publisher/terms", {
    cookie,
    body: { version: LICENCE_VERSION, display_name: displayName },
  });
}

function bookPayload(overrides: Record<string, unknown> = {}) {
  const base64 = epubBase64(
    [
      { title: "Chapter One", paragraphs: ["First chapter words for the reader with plenty of plain text."] },
      { title: "Chapter Two", paragraphs: ["Second chapter words for the reader with plenty of plain text."] },
    ],
    { title: "File Title", author: "File Author", language: "fr" },
  );
  return {
    title: "Client Title",
    author: "Client Author",
    description: "A book for P1 tests.",
    language: "en",
    categories: ["Fiction"],
    tags: ["tests"],
    price_pence: 499,
    file_name: "book.epub",
    file_base64: base64,
    ...overrides,
  };
}

async function upload(cookie: string, overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const made = await call("/v1/publisher/books", { cookie, body: bookPayload(overrides) });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return made.body.book as Record<string, unknown>;
}

async function approve(adminCookie: string, bookId: string): Promise<void> {
  const answer = await call(`/v1/admin/publisher/books/${bookId}/approve`, {
    cookie: adminCookie,
    body: {},
  });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
}

async function submitBook(cookie: string, bookId: string): Promise<Answer> {
  return await call(`/v1/publisher/books/${bookId}/submit`, { cookie, body: {} });
}

test("Studio tools stay hidden from readers and drafts never reach public pages", async () => {
  const reader = await accountFor("p1.reader@example.com", "reader long password 42", "reader");
  const publisher = await accountFor("p1.hidden@example.com", "publisher long password 42", "publisher");
  const admin = await accountFor("p1.admin@example.com", "admin long password 42", "reader", true);
  assert.equal((await acceptLicence(publisher.cookie, "Hidden Author")).status, 200);

  // A reader cannot open Studio, pricing, removal or series routes.
  for (const [method, path] of [
    ["GET", "/v1/studio/overview"],
    ["PUT", "/v1/publisher/books/pb_x/pricing"],
    ["POST", "/v1/publisher/books/pb_x/removal"],
    ["GET", "/v1/author/series"],
    ["POST", "/v1/author/series"],
    ["GET", "/v1/publisher/books/pb_x/export"],
  ] as const) {
    const answer = await call(path, { method, cookie: reader.cookie, body: method === "GET" ? undefined : {} });
    assert.equal(answer.status, 403, `${method} ${path} is refused for readers`);
  }
  assert.equal((await call("/v1/studio/overview", { cookie: publisher.cookie })).status, 200);
  assert.equal((await call("/v1/studio/overview")).status, 401);

  const me = await call("/v1/author/me", { cookie: publisher.cookie });
  const author = me.body.author as { profile: { slug: string }; pen_names: { id: string; name: string }[] };
  const penId = author.pen_names[0]!.id;

  const draft = await upload(publisher.cookie, { title: "Draft Work", pen_name_id: penId });
  const bookId = String(draft.id);
  // The work has a public address, but a draft does not answer on it.
  const workSlugRows = await pg.query<{ slug: string }>(
    "select w.slug from pagefold_works w join pagefold_publisher_books b on b.work_id = w.id where b.id = $1",
    [bookId],
  );
  const workSlug = workSlugRows.rows[0]?.slug ?? "";
  assert.ok(workSlug);
  assert.equal((await call(`/v1/books/${workSlug}`)).status, 404);
  const publicBooks = await call(`/v1/authors/${author.profile.slug}/books`);
  assert.equal(publicBooks.status, 200);
  assert.deepEqual(publicBooks.body.books, []);
  assert.equal(JSON.stringify(publicBooks.body).includes("Draft Work"), false);

  // A submitted book is still private. A reader sees only the public profile.
  assert.equal((await submitBook(publisher.cookie, bookId)).status, 200);
  assert.equal((await call(`/v1/books/${workSlug}`)).status, 404);
  assert.equal((await call("/v1/store/books")).body.books instanceof Array, true);
  assert.deepEqual((await call("/v1/store/books")).body.books, []);
  const publicAuthor = await call(`/v1/authors/${author.profile.slug}`);
  assert.equal(publicAuthor.status, 200);
  const profile = publicAuthor.body.author as Record<string, unknown>;
  assert.equal(profile.slug, author.profile.slug);
  assert.equal(JSON.stringify(publicAuthor.body).includes("revenue_pence"), false);
  assert.equal(JSON.stringify(publicAuthor.body).includes("draft"), false);

  await approve(admin.cookie, bookId);
  const listed = await call(`/v1/authors/${author.profile.slug}/books`);
  assert.equal((listed.body.books as unknown[]).length, 1);
  const work = await call(`/v1/books/${workSlug}`);
  assert.equal(work.status, 200, JSON.stringify(work.body));
  const workBook = work.body.book as Record<string, unknown>;
  assert.equal(workBook.id, bookId);
  assert.equal(workBook.author, "Hidden Author");
  assert.equal(JSON.stringify(work.body).includes("revenue_pence"), false);
  assert.equal(JSON.stringify(work.body).includes("stats"), false);
});

test("licence v2 is shown, accepted and recorded, and is needed before publish", async () => {
  const publisher = await accountFor("p1.licence@example.com", "publisher long password 42", "publisher");
  const admin = await accountFor("p1.licence.admin@example.com", "admin long password 42", "reader", true);
  const me = await call("/v1/publisher/me", { cookie: publisher.cookie });
  assert.equal(me.status, 200);
  const terms = me.body.terms as Record<string, unknown>;
  assert.equal(terms.version, LICENCE_VERSION);
  assert.equal(terms.accepted, false);
  const text = String(terms.text);
  assert.match(text, /copyright/i);
  assert.match(text, /non-exclusive/i);
  assert.match(text, /elsewhere/i);
  assert.match(text, /Basic publishing is free/i);
  assert.match(text, /not legal advice/i);
  assert.doesNotMatch(text, /legally compliant|complies with|guarantee/i);
  const points = terms.points as string[];
  assert.ok(points.some((point) => /copyright/i.test(point)));
  assert.ok(points.some((point) => /non-exclusive/i.test(point)));
  assert.ok(points.some((point) => /free/i.test(point)));

  // A book already in the table cannot be submitted before any terms exist.
  const userId = publisher.userId;
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, format, file_name, file_data, price_pence, status, validation_status)
     values ('pb_licence_gate', $1, 'No Licence', 'A. Writer', 'epub', 'book.epub', 'UEsDBA==', 0, 'draft', 'passed')`,
    [userId],
  );
  const blocked = await submitBook(publisher.cookie, "pb_licence_gate");
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.terms_required, true);

  // Accepting the wrong version is refused.
  const old = await call("/v1/publisher/terms", {
    cookie: publisher.cookie,
    body: { version: "1999-01-01", display_name: "Nope" },
  });
  assert.equal(old.status, 400);

  const accepted = await acceptLicence(publisher.cookie, "Licence Author");
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  const rows = await pg.query<{ kind: string; version: string; text_hash: string }>(
    "select kind, version, text_hash from pagefold_consent_records where user_id = $1 order by kind",
    [userId],
  );
  const licenceRow = rows.rows.find((row) => row.kind === "distribution_licence");
  assert.ok(licenceRow, "the acceptance is recorded");
  assert.equal(licenceRow?.version, LICENCE_VERSION);
  assert.match(String(licenceRow?.text_hash), /^[0-9a-f]{64}$/);
  assert.ok(rows.rows.some((row) => row.kind === "publisher_terms"));
  const history = await call("/v1/publisher/me", { cookie: publisher.cookie });
  const licence = history.body.licence as Record<string, unknown>;
  assert.equal(licence.accepted, true);
  assert.ok((licence.history as unknown[]).length >= 1);

  // The acceptance record cannot be changed or removed.
  await assert.rejects(
    pg.query("update pagefold_consent_records set version = 'tampered' where user_id = $1", [userId]),
    /append-only/,
  );
  await assert.rejects(
    pg.query("delete from pagefold_consent_records where user_id = $1", [userId]),
    /append-only/,
  );

  // Accepting the licence also restores the publisher terms for uploads.
  const made = await upload(publisher.cookie, { title: "After Licence" });
  assert.equal((await submitBook(publisher.cookie, String(made.id))).status, 200);
  await approve(admin.cookie, String(made.id));
});

test("the verified file supplies title, author and language when it carries them", async () => {
  const publisher = await accountFor("p1.filemeta@example.com", "publisher long password 42", "publisher");
  await acceptLicence(publisher.cookie, "Meta Author");
  const book = await upload(publisher.cookie, {
    title: "Typed Title",
    author: "Typed Author",
    language: "en",
  });
  assert.equal(book.title, "File Title");
  assert.equal(book.author, "File Author");
  assert.equal(book.language, "fr");
  assert.equal(book.validation_status, "passed");
  assert.equal(book.format, "epub");
  const stored = await pg.query<{ document_json: { metadata: { title: string; author: string; language: string }; chapters: unknown[] } }>(
    "select document_json from pagefold_publisher_books where id = $1",
    [String(book.id)],
  );
  const doc = stored.rows[0]!.document_json;
  assert.equal(doc.metadata.title, "File Title");
  assert.equal(doc.metadata.author, "File Author");
  assert.equal(doc.metadata.language, "fr");
  assert.equal(doc.chapters.length, 2);
  // Client supplied text is ignored in favour of the file.
  const clientDoc = await upload(publisher.cookie, {
    title: "Plain",
    document: { schema_version: 2, metadata: {}, chapters: [{ title: "Fake", blocks: [{ type: "paragraph", content: { text: "CLIENT-ONLY-SECRET", spans: [] } }] }] },
  });
  assert.equal(String(clientDoc.title), "File Title");
  const fake = await pg.query<{ document_json: string }>(
    "select document_json::text as document_json from pagefold_publisher_books where id = $1",
    [String(clientDoc.id)],
  );
  assert.equal(fake.rows[0]?.document_json.includes("CLIENT-ONLY-SECRET"), false);
});

test("free and paid books both wait for review before the store or public page", async () => {
  const publisher = await accountFor("p1.review@example.com", "publisher long password 42", "publisher");
  const admin = await accountFor("p1.review.admin@example.com", "admin long password 42", "reader", true);
  await acceptLicence(publisher.cookie, "Review Press");
  const free = await upload(publisher.cookie, { title: "Free Review Book", price_pence: 0, is_free: true });
  const paid = await upload(publisher.cookie, { title: "Paid Review Book", price_pence: 499 });
  for (const book of [free, paid]) {
    const sent = await submitBook(publisher.cookie, String(book.id));
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal((sent.body.book as Record<string, unknown>).status, "pending");
  }
  let listed = (await call("/v1/store/books")).body.books as Record<string, unknown>[];
  assert.equal(listed.some((book) => book.id === free.id || book.id === paid.id), false);
  const slugs = await pg.query<{ book_id: string; slug: string }>(
    `select b.id as book_id, w.slug from pagefold_publisher_books b join pagefold_works w on w.id = b.work_id
     where b.id = any($1::text[])`,
    [[String(free.id), String(paid.id)]],
  );
  for (const row of slugs.rows) {
    assert.equal((await call(`/v1/books/${row.slug}`)).status, 404, "a pending book has no public page");
  }

  // Rejection keeps the book out of the store and records the reason.
  const rejected = await call(`/v1/admin/publisher/books/${String(paid.id)}/reject`, {
    cookie: admin.cookie,
    body: { reason: "Please check the cover." },
  });
  assert.equal(rejected.status, 200);
  assert.equal((await call("/v1/store/books")).body.books instanceof Array, true);
  listed = (await call("/v1/store/books")).body.books as Record<string, unknown>[];
  assert.equal(listed.some((book) => book.id === paid.id), false);

  await approve(admin.cookie, String(free.id));
  listed = (await call("/v1/store/books")).body.books as Record<string, unknown>[];
  const freeListed = listed.find((book) => book.id === free.id);
  assert.ok(freeListed, "an approved free book is in the store");
  assert.equal(freeListed?.is_free, true);
  assert.equal(freeListed?.price_pence, 0);
  const freeSlug = slugs.rows.find((row) => row.book_id === free.id)!.slug;
  const freePage = await call(`/v1/books/${freeSlug}`);
  assert.equal(freePage.status, 200);
  assert.equal((freePage.body.book as Record<string, unknown>).is_free, true);

  // A rejected book can be edited and sent again; it still waits for review.
  const edited = await call(`/v1/publisher/books/${String(paid.id)}`, {
    method: "PUT",
    cookie: publisher.cookie,
    body: { ...bookPayload({ title: "Paid Review Book", price_pence: 499 }), description: "Cover note fixed." },
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal((edited.body.book as Record<string, unknown>).status, "draft");
  assert.equal((await submitBook(publisher.cookie, String(paid.id))).status, 200);
  assert.equal((await call("/v1/store/books")).body.books instanceof Array, true);
  listed = (await call("/v1/store/books")).body.books as Record<string, unknown>[];
  assert.equal(listed.some((book) => book.id === paid.id), false);
  await approve(admin.cookie, String(paid.id));
  listed = (await call("/v1/store/books")).body.books as Record<string, unknown>[];
  assert.equal(listed.some((book) => book.id === paid.id), true);
});

test("unpublish, own export, removal hides the book and keeps a buyer's access", async () => {
  const owner = await accountFor("p1.export@example.com", "publisher long password 42", "publisher");
  const other = await accountFor("p1.export.other@example.com", "publisher long password 43", "publisher");
  const reader = await accountFor("p1.export.reader@example.com", "reader long password 42", "reader");
  const admin = await accountFor("p1.export.admin@example.com", "admin long password 42", "reader", true);
  await acceptLicence(owner.cookie, "Export Press");
  await acceptLicence(other.cookie, "Other Press");
  const book = await upload(owner.cookie, { title: "Export Book", price_pence: 499 });
  const bookId = String(book.id);
  assert.equal((await submitBook(owner.cookie, bookId)).status, 200);
  await approve(admin.cookie, bookId);
  const slugRow = await pg.query<{ slug: string }>(
    "select w.slug from pagefold_works w join pagefold_publisher_books b on b.work_id = w.id where b.id = $1",
    [bookId],
  );
  const slug = slugRow.rows[0]!.slug;
  const authorRow = await pg.query<{ slug: string }>("select slug from pagefold_author_profiles where user_id = $1", [owner.userId]);
  const authorSlug = authorRow.rows[0]!.slug;

  // Own export carries the book, cover, file, text and work.
  const exported = await call(`/v1/publisher/books/${bookId}/export`, { cookie: owner.cookie });
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  assert.match(exported.response.headers.get("content-disposition") ?? "", /attachment/);
  const payload = exported.body as { book: Record<string, unknown>; work: Record<string, unknown>; prices: unknown[] };
  assert.equal(payload.book.id, bookId);
  // The uploaded file carries its own title, so that title is kept.
  assert.equal(payload.book.title, "File Title");
  assert.equal((payload.book.file as Record<string, unknown>).format, "epub");
  assert.ok(String((payload.book.file as Record<string, unknown>).data_base64).length > 100);
  assert.equal((payload.book.document as { chapters: unknown[] }).chapters.length, 2);
  assert.equal(payload.work.slug, slug);
  assert.ok(Array.isArray(payload.prices) && payload.prices.length >= 1);

  // Another publisher can neither export nor edit the book, and its own
  // account export does not include this book.
  assert.equal((await call(`/v1/publisher/books/${bookId}/export`, { cookie: other.cookie })).status, 404);
  assert.equal(
    (await call(`/v1/publisher/books/${bookId}`, {
      method: "PUT",
      cookie: other.cookie,
      body: bookPayload({ title: "Stolen" }),
    })).status,
    404,
  );
  assert.equal((await call(`/v1/publisher/books/${bookId}/removal`, {
    method: "POST",
    cookie: other.cookie,
    body: { reason: "not mine" },
  })).status, 404);
  const otherExport = await call("/v1/me/export", { cookie: other.cookie });
  assert.equal(otherExport.status, 200);
  assert.equal(JSON.stringify(otherExport.body).includes("Export Book"), false);
  assert.equal(JSON.stringify(otherExport.body).includes(bookId), false);
  const ownerAccount = await call("/v1/me/export", { cookie: owner.cookie });
  assert.equal(ownerAccount.status, 200);
  const account = ownerAccount.body as {
    account: { email: string };
    publisher_books: { id: string }[];
    consents: { kind: string }[];
  };
  assert.equal(account.account.email, "p1.export@example.com");
  assert.ok(account.publisher_books.some((row) => row.id === bookId));
  assert.ok(account.consents.some((row) => row.kind === "distribution_licence"));

  // Unpublish hides the book and the public page, and the author can publish again.
  const unpublished = await call(`/v1/publisher/books/${bookId}/unpublish`, { cookie: owner.cookie, body: {} });
  assert.equal(unpublished.status, 200);
  assert.equal((await call(`/v1/books/${slug}`)).status, 404);
  assert.deepEqual((await call(`/v1/authors/${authorSlug}/books`)).body.books, []);
  assert.equal((await submitBook(owner.cookie, bookId)).status, 200);
  await approve(admin.cookie, bookId);
  assert.equal((await call(`/v1/books/${slug}`)).status, 200);

  // A paid buyer gets a live entitlement. Removal keeps that access.
  const paid = await call("/v1/store/books/" + bookId + "/checkout", {
    method: "POST",
    cookie: reader.cookie,
    body: {},
  });
  // Stripe is not set, so the checkout route reports the payment setup gap.
  assert.equal(paid.status, 503);
  await pg.query(
    `insert into pagefold_purchases (id, book_id, buyer_id, publisher_id, amount_pence, currency, status, paid_at)
     values ('pur_p1_removal', $1, $2, $3, 499, 'gbp', 'paid', now())`,
    [bookId, reader.userId, owner.userId],
  );
  await pg.query("select pagefold_entitlement_grant($1, $2, 'purchase', 'pur_p1_removal', 'live')", [reader.userId, bookId]);
  assert.equal((await call(`/v1/store/books/${bookId}/file`, { cookie: reader.cookie })).status, 200);

  const removal = await call(`/v1/publisher/books/${bookId}/removal`, {
    method: "POST",
    cookie: owner.cookie,
    body: { reason: "I want to take this book down." },
  });
  assert.equal(removal.status, 200, JSON.stringify(removal.body));
  const request = removal.body.request as Record<string, unknown>;
  assert.equal(request.status, "pending");
  assert.equal((removal.body.book as Record<string, unknown>).status, "removed");
  assert.equal((await call(`/v1/books/${slug}`)).status, 404);
  assert.deepEqual((await call(`/v1/authors/${authorSlug}/books`)).body.books, []);
  const listed = (await call("/v1/store/books")).body.books as Record<string, unknown>[];
  assert.equal(listed.some((row) => row.id === bookId), false);
  assert.equal(
    (await call(`/v1/store/books/${bookId}/checkout`, { method: "POST", cookie: reader.cookie, body: {} })).status,
    409,
  );
  // The buyer keeps the right to read and download what they paid for.
  assert.equal((await call(`/v1/store/books/${bookId}/file`, { cookie: reader.cookie })).status, 200);
  const content = await call(`/v1/store/books/${bookId}/content`, { cookie: reader.cookie });
  assert.equal(content.status, 200);
  assert.equal(content.body.full, true);
  // The Studio overview lists the request only for its author.
  const overview = await call("/v1/studio/overview", { cookie: owner.cookie });
  assert.equal(overview.status, 200);
  assert.equal((overview.body.removal_requests as unknown[]).length, 1);
  const otherOverview = await call("/v1/studio/overview", { cookie: other.cookie });
  assert.equal((otherOverview.body.removal_requests as unknown[]).length, 0);
  // A second removal request is refused.
  assert.equal(
    (await call(`/v1/publisher/books/${bookId}/removal`, { method: "POST", cookie: owner.cookie, body: { reason: "again" } })).status,
    409,
  );
});

test("series keep their order, belong to one author and list approved works only", async () => {
  const author = await accountFor("p1.series@example.com", "publisher long password 42", "publisher");
  const other = await accountFor("p1.series.other@example.com", "publisher long password 43", "publisher");
  const admin = await accountFor("p1.series.admin@example.com", "admin long password 42", "reader", true);
  await acceptLicence(author.cookie, "Series Author");
  await acceptLicence(other.cookie, "Other Series Author");
  const plain = (words: string) =>
    epubBase64([{ title: "Chapter One", paragraphs: [words] }]);
  const first = await upload(author.cookie, { title: "Series One", file_base64: plain("First series book text for the reader.") });
  const second = await upload(author.cookie, { title: "Series Two", file_base64: plain("Second series book text for the reader.") });
  const mine = await call("/v1/author/me", { cookie: author.cookie });
  const myProfile = (mine.body.author as { profile: { id: string } }).profile;
  const otherMe = await call("/v1/author/me", { cookie: other.cookie });
  const otherProfile = (otherMe.body.author as { profile: { id: string } }).profile;
  const workRows = await pg.query<{ book_id: string; work_id: string }>(
    "select id as book_id, work_id from pagefold_publisher_books where id = any($1::text[])",
    [[String(first.id), String(second.id)]],
  );
  const workOf = (bookId: unknown) => workRows.rows.find((row) => row.book_id === bookId)!.work_id;
  const otherWorkId = "wk_other_author_series";
  await pg.query(
    "insert into pagefold_works (id, author_id, slug, title) values ($1, $2, 'other-series-work', 'Other Work')",
    [otherWorkId, otherProfile.id],
  );

  const created = await call("/v1/author/series", {
    cookie: author.cookie,
    body: { title: "Ordered Series", description: "Read in order.", work_ids: [workOf(second.id), workOf(first.id)] },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const series = created.body.series as { id: string; slug: string; items: { work_id: string; position: number }[] };
  assert.equal(series.items.length, 2);
  assert.equal(series.items[0]?.work_id, workOf(second.id));
  assert.equal(series.items[0]?.position, 1);
  assert.equal(series.items[1]?.work_id, workOf(first.id));
  assert.equal(series.items[1]?.position, 2);

  // Before approval the public series is empty.
  const before = await call(`/v1/series/${series.slug}`);
  assert.equal(before.status, 200);
  assert.deepEqual((before.body.series as { items: unknown[] }).items, []);

  // Only the owner sees or edits the series.
  assert.equal((await call(`/v1/author/series/${series.id}`, {
    method: "PUT",
    cookie: other.cookie,
    body: { title: "Hijack", description: "", work_ids: [] },
  })).status, 404);
  assert.equal((await call(`/v1/author/series/${series.id}`, { method: "DELETE", cookie: other.cookie })).status, 404);
  assert.equal((await call("/v1/author/series", { cookie: other.cookie })).body.series instanceof Array, true);
  assert.deepEqual((await call("/v1/author/series", { cookie: other.cookie })).body.series, []);
  // Another author's work cannot join the series.
  const bad = await call(`/v1/author/series/${series.id}`, {
    method: "PUT",
    cookie: author.cookie,
    body: { title: "Ordered Series", description: "", work_ids: [otherWorkId] },
  });
  assert.equal(bad.status, 400);

  // Approve the first work only: the series lists one work, not the other.
  await submitBook(author.cookie, String(first.id));
  await approve(admin.cookie, String(first.id));
  await submitBook(author.cookie, String(second.id));
  let listed = await call(`/v1/series/${series.slug}`);
  let items = (listed.body.series as { items: { work_id: string; title: string; position: number }[] }).items;
  assert.equal(items.length, 1);
  assert.equal(items[0]?.title, "Series One");
  assert.equal(items[0]?.work_id, workOf(first.id));

  await approve(admin.cookie, String(second.id));
  listed = await call(`/v1/series/${series.slug}`);
  items = (listed.body.series as { items: { work_id: string; title: string; position: number }[] }).items;
  assert.deepEqual(items.map((item) => item.title), ["Series Two", "Series One"]);

  // Reordering keeps the new order.
  const reordered = await call(`/v1/author/series/${series.id}`, {
    method: "PUT",
    cookie: author.cookie,
    body: { title: "Ordered Series", description: "", work_ids: [workOf(first.id), workOf(second.id)] },
  });
  assert.equal(reordered.status, 200, JSON.stringify(reordered.body));
  listed = await call(`/v1/series/${series.slug}`);
  items = (listed.body.series as { items: { title: string }[] }).items;
  assert.deepEqual(items.map((item) => item.title), ["Series One", "Series Two"]);

  // A work page names its series too.
  const workPage = await call(`/v1/books/${await pg.query<{ slug: string }>(
    "select slug from pagefold_works where id = $1",
    [workOf(first.id)],
  ).then((answer) => answer.rows[0]!.slug)}`);
  assert.equal(workPage.status, 200);
  const workSeries = (workPage.body.book as { series: { slug: string }[] }).series;
  assert.equal(workSeries[0]?.slug, series.slug);

  // Delete removes it from the public page and the author's list.
  assert.equal((await call(`/v1/author/series/${series.id}`, { method: "DELETE", cookie: author.cookie })).status, 200);
  assert.equal((await call(`/v1/series/${series.slug}`)).status, 404);
  assert.equal((await call("/v1/author/series", { cookie: author.cookie })).body.series instanceof Array, true);
  assert.deepEqual((await call("/v1/author/series", { cookie: author.cookie })).body.series, []);
  assert.equal(myProfile.id.length > 0, true);
});
