// P1 pricing, discounts and server samples: bounds, one active list and sale
// row, the review rule on price change, sale windows, previews built only from
// stored text, and the store showing sale and was price with pen names.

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
let ipCounter = 20;

function nextIp(): string {
  ipCounter += 1;
  return `203.0.113.${String((ipCounter % 200) + 20)}`;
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
    new Request(`https://p1p.test${path}`, {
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

async function acceptLicence(cookie: string, displayName = "Price Press"): Promise<void> {
  const answer = await call("/v1/publisher/terms", {
    cookie,
    body: { version: LICENCE_VERSION, display_name: displayName },
  });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
}

function sampleEpub(): string {
  const chapters = [
    { title: "Chapter One", paragraphs: ["CHAPTER-ONE-SECRET first chapter words for the reader with plenty of plain text to count words in the sample."] },
    { title: "Chapter Two", paragraphs: ["CHAPTER-TWO-SECRET second chapter words for the reader with plenty of plain text to count words here."] },
    { title: "Chapter Three", paragraphs: ["CHAPTER-THREE-SECRET final chapter words for the reader with plenty of plain text at the end."] },
  ];
  return epubBase64(chapters);
}

function bookBody(overrides: Record<string, unknown> = {}) {
  return {
    title: "Price Book",
    author: "A. Writer",
    description: "A book for pricing tests.",
    language: "en",
    categories: ["Fiction"],
    tags: ["tests"],
    price_pence: 499,
    file_name: "book.epub",
    file_base64: sampleEpub(),
    ...overrides,
  };
}

async function upload(cookie: string, overrides: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const made = await call("/v1/publisher/books", { cookie, body: bookBody(overrides) });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return made.body.book as Record<string, unknown>;
}

async function approve(adminCookie: string, bookId: string): Promise<void> {
  const answer = await call(`/v1/admin/publisher/books/${bookId}/approve`, { cookie: adminCookie, body: {} });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
}

async function submitAndApprove(cookie: string, adminCookie: string, bookId: string): Promise<void> {
  const sent = await call(`/v1/publisher/books/${bookId}/submit`, { cookie, body: {} });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  await approve(adminCookie, bookId);
}

test("pricing rules, review on change, sale windows, server samples and discounts", async () => {
  const publisher = await accountFor("p1.price@example.com", "publisher long password 42", "publisher");
  const admin = await accountFor("p1.price.admin@example.com", "admin long password 42", "reader", true);
  await acceptLicence(publisher.cookie, "Price Press");
  const book = await upload(publisher.cookie, { price_pence: 499 });
  const bookId = String(book.id);
  await submitAndApprove(publisher.cookie, admin.cookie, bookId);

  // Default pricing: one active list row and a 10 percent server sample.
  const initial = await call(`/v1/publisher/books/${bookId}/pricing`, { cookie: publisher.cookie });
  assert.equal(initial.status, 200, JSON.stringify(initial.body));
  const initialPricing = initial.body.pricing as Record<string, unknown>;
  assert.equal(initialPricing.list_price_pence, 499);
  assert.equal(initialPricing.current_price_pence, 499);
  assert.equal(initialPricing.on_sale, false);
  assert.equal(initialPricing.sample_type, "percent");
  assert.equal(initialPricing.sample_percent, 10);
  const initialPreview = initialPricing.preview as { chapters: { blocks: { content?: { text?: string } }[] }[] };
  assert.ok(initialPreview.chapters.length >= 1);
  assert.equal(JSON.stringify(initialPricing.preview).includes("CHAPTER-THREE-SECRET"), false);
  const history = initial.body.history as Record<string, unknown>[];
  assert.equal(history.filter((row) => row.kind === "list" && row.active === true).length, 1);

  // Invalid pricing is refused and changes nothing.
  const invalid = [
    { price_pence: 50, sample_type: "percent", sample_percent: 10 },
    { price_pence: 10000, sample_type: "percent", sample_percent: 10 },
    { price_pence: 0, sale_price_pence: 199, sample_type: "percent", sample_percent: 10 },
    { price_pence: 499, sale_price_pence: 499, sample_type: "percent", sample_percent: 10 },
    { price_pence: 499, sale_price_pence: 98, sample_type: "percent", sample_percent: 10 },
    { price_pence: 499, sale_price_pence: 299, sample_type: "percent", sample_percent: 0 },
    { price_pence: 499, sale_price_pence: 299, sample_type: "percent", sample_percent: 51 },
    { price_pence: 499, sale_price_pence: 299, sample_type: "weird", sample_percent: 10 },
    { price_pence: 499, sale_price_pence: 299, sale_starts_at: "2026-12-28T10:00:00Z", sale_ends_at: "2026-12-27T10:00:00Z", sample_type: "percent", sample_percent: 10 },
  ];
  for (const body of invalid) {
    const answer = await call(`/v1/publisher/books/${bookId}/pricing`, {
      method: "PUT",
      cookie: publisher.cookie,
      body,
    });
    assert.equal(answer.status, 400, JSON.stringify(body));
  }
  assert.equal(((await call(`/v1/publisher/books/${bookId}/pricing`, { cookie: publisher.cookie })).body.pricing as Record<string, unknown>).list_price_pence, 499);

  // A price and sample change clears the Stripe price and sends an approved
  // book back to review.
  await pg.query("update pagefold_publisher_books set stripe_product_id = 'prod_p1', stripe_price_id = 'price_p1' where id = $1", [bookId]);
  const startsAt = new Date(Date.now() - 3_600_000).toISOString();
  const endsAt = new Date(Date.now() + 86_400_000).toISOString();
  const changed = await call(`/v1/publisher/books/${bookId}/pricing`, {
    method: "PUT",
    cookie: publisher.cookie,
    body: {
      price_pence: 699,
      sale_price_pence: 499,
      sale_starts_at: startsAt,
      sale_ends_at: endsAt,
      sample_type: "first_chapter",
      sample_percent: 10,
    },
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  const changedPricing = changed.body.pricing as Record<string, unknown>;
  assert.equal(changedPricing.list_price_pence, 699);
  assert.equal(changedPricing.sale_price_pence, 499);
  assert.equal(changedPricing.current_price_pence, 499);
  assert.equal(changedPricing.on_sale, true);
  assert.equal(changedPricing.sample_type, "first_chapter");
  const firstPreview = changedPricing.preview as { chapters: unknown[]; percent: number };
  assert.equal(firstPreview.chapters.length, 1, "first chapter free is one chapter");
  assert.ok(firstPreview.percent > 0 && firstPreview.percent < 100);
  assert.equal((changed.body.book as Record<string, unknown>).status, "pending");
  const row = await pg.query<{ status: string; price_pence: number; stripe_price_id: string | null; stripe_product_id: string | null }>(
    "select status, price_pence, stripe_price_id, stripe_product_id from pagefold_publisher_books where id = $1",
    [bookId],
  );
  assert.equal(row.rows[0]?.status, "pending");
  assert.equal(row.rows[0]?.price_pence, 699);
  assert.equal(row.rows[0]?.stripe_price_id, null, "a changed current price drops the old Stripe price");
  assert.equal(row.rows[0]?.stripe_product_id, "prod_p1");
  // The pending book is not for sale in the store.
  assert.equal(((await call("/v1/store/books")).body.books as unknown[]).length, 0);

  await approve(admin.cookie, bookId);
  const storeList = (await call("/v1/store/books")).body.books as Record<string, unknown>[];
  const listed = storeList.find((entry) => entry.id === bookId)!;
  assert.equal(listed.price_pence, 499);
  assert.equal(listed.list_price_pence, 699);
  assert.equal(listed.sale_price_pence, 499);
  assert.equal(listed.on_sale, true);
  assert.equal(listed.is_free, false);
  const detail = await call(`/v1/store/books/${bookId}`);
  assert.equal(detail.status, 200);
  const detailBook = detail.body.book as Record<string, unknown>;
  assert.equal(detailBook.sample_type, "first_chapter");
  assert.equal(detailBook.sample_chapter, "Chapter One");
  const detailPreview = detailBook.preview as { chapters: { title: string; blocks: { content?: { text?: string } }[] }[] };
  assert.deepEqual(detailPreview.chapters.map((chapter) => chapter.title), ["Chapter One"]);
  assert.equal(JSON.stringify(detailPreview).includes("CHAPTER-TWO-SECRET"), false);
  const previewRoute = await call(`/v1/store/books/${bookId}/preview`);
  assert.equal(previewRoute.status, 200);
  assert.deepEqual(((previewRoute.body.preview as { chapters: { title: string }[] }).chapters).map((chapter) => chapter.title), ["Chapter One"]);

  // No sample is shown when the author chooses none.
  const none = await call(`/v1/publisher/books/${bookId}/pricing`, {
    method: "PUT",
    cookie: publisher.cookie,
    body: {
      price_pence: 699,
      sale_price_pence: 399,
      sale_starts_at: startsAt,
      sale_ends_at: endsAt,
      sample_type: "none",
      sample_percent: 10,
    },
  });
  assert.equal(none.status, 200, JSON.stringify(none.body));
  assert.equal((none.body.pricing as Record<string, unknown>).preview, null);
  await approve(admin.cookie, bookId);
  const noneDetail = await call(`/v1/store/books/${bookId}`);
  assert.equal((noneDetail.body.book as Record<string, unknown>).preview, null);
  assert.equal((noneDetail.body.book as Record<string, unknown>).sample_type, "none");
  const nonePreview = await call(`/v1/store/books/${bookId}/preview`);
  assert.equal(nonePreview.body.preview, null);

  // An expired sale falls back to the list price without another review.
  await pg.query(
    "update pagefold_book_prices set starts_at = now() - interval '3 hours', ends_at = now() - interval '1 hour' where book_id = $1 and kind = 'sale' and active",
    [bookId],
  );
  let current = ((await call("/v1/store/books")).body.books as Record<string, unknown>[]).find((entry) => entry.id === bookId)!;
  assert.equal(current.on_sale, false);
  assert.equal(current.price_pence, 699);
  assert.equal(current.list_price_pence, 699);

  // A future sale waits for its window.
  const future = await call(`/v1/publisher/books/${bookId}/pricing`, {
    method: "PUT",
    cookie: publisher.cookie,
    body: {
      price_pence: 699,
      sale_price_pence: 299,
      sale_starts_at: new Date(Date.now() + 86_400_000).toISOString(),
      sale_ends_at: new Date(Date.now() + 172_800_000).toISOString(),
      sample_type: "none",
      sample_percent: 10,
    },
  });
  assert.equal(future.status, 200, JSON.stringify(future.body));
  assert.equal((future.body.pricing as Record<string, unknown>).on_sale, false);
  assert.equal((future.body.pricing as Record<string, unknown>).current_price_pence, 699);
  await approve(admin.cookie, bookId);
  current = ((await call("/v1/store/books")).body.books as Record<string, unknown>[]).find((entry) => entry.id === bookId)!;
  assert.equal(current.on_sale, false);
  assert.equal(current.price_pence, 699);
  // Opening the window turns the same sale on.
  await pg.query(
    "update pagefold_book_prices set starts_at = now() - interval '1 hour', ends_at = now() + interval '1 day' where book_id = $1 and kind = 'sale' and active",
    [bookId],
  );
  current = ((await call("/v1/store/books")).body.books as Record<string, unknown>[]).find((entry) => entry.id === bookId)!;
  assert.equal(current.on_sale, true);
  assert.equal(current.sale_price_pence, 299);
  assert.equal(current.price_pence, 299);

  // Checkout uses the current sale price, not the list price.
  const checkoutRows = await pg.query<{ price_pence: number; list_price_pence: number; on_sale: boolean }>(
    "select (pagefold_publisher_checkout_book($1) ->> 'price_pence')::int as price_pence, (pagefold_publisher_checkout_book($1) ->> 'list_price_pence')::int as list_price_pence, (pagefold_publisher_checkout_book($1) ->> 'on_sale')::boolean as on_sale",
    [bookId],
  );
  assert.equal(checkoutRows.rows[0]?.price_pence, 299);
  assert.equal(checkoutRows.rows[0]?.list_price_pence, 699);
  assert.equal(checkoutRows.rows[0]?.on_sale, true);

  // Discount routes add and remove the active sale and keep history.
  const discount = await call(`/v1/publisher/books/${bookId}/discounts`, {
    method: "POST",
    cookie: publisher.cookie,
    body: { sale_price_pence: 199, starts_at: null, ends_at: null },
  });
  assert.equal(discount.status, 200, JSON.stringify(discount.body));
  assert.equal((discount.body.pricing as Record<string, unknown>).current_price_pence, 199);
  assert.equal((discount.body.pricing as Record<string, unknown>).on_sale, true);
  assert.equal((discount.body.book as Record<string, unknown>).status, "pending");
  assert.equal(
    (await call(`/v1/publisher/books/${bookId}/discounts`, {
      method: "POST",
      cookie: publisher.cookie,
      body: { sale_price_pence: 50 },
    })).status,
    400,
  );
  await approve(admin.cookie, bookId);
  current = ((await call("/v1/store/books")).body.books as Record<string, unknown>[]).find((entry) => entry.id === bookId)!;
  assert.equal(current.price_pence, 199);
  const removed = await call(`/v1/publisher/books/${bookId}/discounts`, { method: "DELETE", cookie: publisher.cookie });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal((removed.body.pricing as Record<string, unknown>).on_sale, false);
  assert.equal((removed.body.pricing as Record<string, unknown>).current_price_pence, 699);
  const removedAgain = await call(`/v1/publisher/books/${bookId}/discounts`, { method: "DELETE", cookie: publisher.cookie });
  assert.equal(removedAgain.status, 200);
  const priceRows = await pg.query<{ active_list: number; active_sale: number; total: number }>(
    `select
       count(*) filter (where kind = 'list' and active)::int as active_list,
       count(*) filter (where kind = 'sale' and active)::int as active_sale,
       count(*)::int as total
     from pagefold_book_prices where book_id = $1`,
    [bookId],
  );
  assert.equal(priceRows.rows[0]?.active_list, 1);
  assert.equal(priceRows.rows[0]?.active_sale, 0);
  assert.ok((priceRows.rows[0]?.total ?? 0) >= 5, "price history keeps earlier rows");
});

test("an upload can choose a short sample or first chapter, and previews never trust the client", async () => {
  const publisher = await accountFor("p1.sample@example.com", "publisher long password 42", "publisher");
  const admin = await accountFor("p1.sample.admin@example.com", "admin long password 42", "reader", true);
  await acceptLicence(publisher.cookie, "Sample Press");
  const short = await upload(publisher.cookie, {
    title: "Short Sample Book",
    sample_type: "percent",
    sample_percent: 25,
    preview: { chapters: [{ title: "CLIENT-PREVIEW", blocks: [] }], words: 9999 },
  });
  assert.equal(short.sample_type, "percent");
  assert.equal(short.sample_percent, 25);
  const shortPreview = (await pg.query<{ preview_json: { chapters: unknown[]; words: number; total_words: number; percent: number } }>(
    "select preview_json from pagefold_publisher_books where id = $1",
    [String(short.id)],
  )).rows[0]!.preview_json;
  assert.ok(shortPreview.words > 0);
  assert.ok(shortPreview.words < shortPreview.total_words, "the sample is shorter than the book");
  assert.ok(shortPreview.percent <= 50);
  assert.equal(JSON.stringify(shortPreview).includes("CLIENT-PREVIEW"), false);
  assert.equal(JSON.stringify(shortPreview).includes("CHAPTER-THREE-SECRET"), false);

  const first = await upload(publisher.cookie, {
    title: "First Chapter Book",
    sample_type: "first_chapter",
    sample_percent: 10,
    preview_json: { chapters: [{ title: "CLIENT-PREVIEW", blocks: [] }] },
  });
  assert.equal(first.sample_type, "first_chapter");
  const firstPreview = (await pg.query<{ preview_json: { chapters: { title: string }[] } }>(
    "select preview_json from pagefold_publisher_books where id = $1",
    [String(first.id)],
  )).rows[0]!.preview_json;
  assert.deepEqual(firstPreview.chapters.map((chapter) => chapter.title), ["Chapter One"]);
  assert.equal(JSON.stringify(firstPreview).includes("CHAPTER-TWO-SECRET"), false);

  // Invalid sample choices on upload are refused.
  const badSample = await call("/v1/publisher/books", {
    cookie: publisher.cookie,
    body: bookBody({ sample_type: "percent", sample_percent: 80 }),
  });
  assert.equal(badSample.status, 400);

  // On the public page the stored sample comes back, not a client value.
  await submitAndApprove(publisher.cookie, admin.cookie, String(first.id));
  const slugRows = await pg.query<{ slug: string }>(
    "select w.slug from pagefold_works w join pagefold_publisher_books b on b.work_id = w.id where b.id = $1",
    [String(first.id)],
  );
  const work = await call(`/v1/books/${slugRows.rows[0]!.slug}`);
  assert.equal(work.status, 200, JSON.stringify(work.body));
  const publicBook = work.body.book as { preview: { chapters: { title: string }[] }; sample_type: string };
  assert.equal(publicBook.sample_type, "first_chapter");
  assert.deepEqual(publicBook.preview.chapters.map((chapter) => chapter.title), ["Chapter One"]);
});

test("pen names and sale prices appear on public author and work pages", async () => {
  const publisher = await accountFor("p1.pen@example.com", "publisher long password 42", "publisher");
  const admin = await accountFor("p1.pen.admin@example.com", "admin long password 42", "reader", true);
  await acceptLicence(publisher.cookie, "Pen Author");
  const me = await call("/v1/author/me", { cookie: publisher.cookie });
  const author = me.body.author as { profile: { slug: string }; pen_names: { id: string; name: string }[] };
  const created = await call("/v1/author/pen-names", {
    cookie: publisher.cookie,
    body: { name: "Night Quill", slug: "night-quill", bio: "Writes at night.", is_default: false },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const pen = created.body.pen_name as { id: string; name: string };
  assert.equal(pen.name, "Night Quill");
  const book = await upload(publisher.cookie, { pen_name_id: pen.id, price_pence: 599 });
  const bookId = String(book.id);
  assert.equal(book.author, "Night Quill");
  await submitAndApprove(publisher.cookie, admin.cookie, bookId);
  const priced = await call(`/v1/publisher/books/${bookId}/pricing`, {
    method: "PUT",
    cookie: publisher.cookie,
    body: {
      price_pence: 599,
      sale_price_pence: 349,
      sale_starts_at: new Date(Date.now() - 60_000).toISOString(),
      sale_ends_at: new Date(Date.now() + 86_400_000).toISOString(),
      sample_type: "percent",
      sample_percent: 10,
    },
  });
  assert.equal(priced.status, 200, JSON.stringify(priced.body));
  await approve(admin.cookie, bookId);

  const storeBook = ((await call("/v1/store/books")).body.books as Record<string, unknown>[]).find((row) => row.id === bookId)!;
  assert.equal(storeBook.author, "Night Quill");
  assert.equal(storeBook.price_pence, 349);
  assert.equal(storeBook.list_price_pence, 599);
  assert.equal(storeBook.on_sale, true);
  assert.equal(storeBook.author_slug, author.profile.slug);
  assert.ok(String(storeBook.work_slug).length > 0);

  const authorBooks = (await call(`/v1/authors/${author.profile.slug}/books`)).body.books as Record<string, unknown>[];
  const listed = authorBooks.find((row) => row.id === bookId)!;
  assert.equal(listed.author, "Night Quill");
  assert.equal(listed.price_pence, 349);
  assert.equal(listed.list_price_pence, 599);
  assert.equal(listed.on_sale, true);
  assert.equal(listed.work_slug, storeBook.work_slug);
  const work = await call(`/v1/books/${String(storeBook.work_slug)}`);
  assert.equal(work.status, 200);
  const workBook = work.body.book as Record<string, unknown>;
  assert.equal(workBook.author, "Night Quill");
  assert.equal(workBook.author_slug, author.profile.slug);
  assert.equal(workBook.price_pence, 349);
  assert.equal(workBook.list_price_pence, 599);
  assert.equal(workBook.on_sale, true);
  // The public author page lists pen names but no private account fields.
  const publicAuthor = await call(`/v1/authors/${author.profile.slug}`);
  const profile = publicAuthor.body.author as { pen_names: { name: string }[] };
  assert.ok(profile.pen_names.some((entry) => entry.name === "Night Quill"));
  assert.equal(JSON.stringify(publicAuthor.body).includes("p1.pen@example.com"), false);
});
