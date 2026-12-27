// Publisher roles, uploads, moderation, the store, paid gating, Stripe webhooks,
// refunds, the monthly 50/50 split and publisher statistics. The database is
// PGlite with every migration the deployed Worker runs.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const appRole = "lumcroft_app";
const migrations = [
  "0001_schema.sql",
  "0002_rls.sql",
  "0003_shelf.sql",
  "0004_ai.sql",
  "0005_auth.sql",
  "0006_highlight_ranges.sql",
  "0007_reading_stats.sql",
  "0008_admin.sql",
  "0009_translate.sql",
  "0010_chosen_copy.sql",
  "0011_book_page.sql",
  "0012_clear_empty_reader_talk.sql",
  "0013_publisher.sql",
  "0014_share_codes.sql",
  "0015_notifications.sql",
  "0016_accounting.sql",
  "0017_mail.sql",
  "0018_security_hardening.sql",
    "0019_account_erasure_and_cleanup.sql",
  "0022_api_mcp.sql",
  "0023_api_mcp_hardening.sql",
];

let pg: PGlite;
let db: Db;
let ipCounter = 10;

function nextIp(): string {
  ipCounter += 1;
  return `198.51.100.${String(ipCounter)}`;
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
  for (const name of migrations) {
    await pg.exec(await readFile(join(folder, name), "utf8"));
  }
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
    "truncate table pagefold_users, ai_use, auth_tries, auth_codes, ai_cache, reader_talk cascade",
  );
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
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    ip?: string;
    env?: ApiEnv;
    headers?: Record<string, string>;
    text?: string;
  } = {},
): Promise<Answer> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.cookie) headers.cookie = options.cookie;
  headers["cf-connecting-ip"] = options.ip ?? nextIp();
  if (options.body !== undefined || options.text !== undefined) {
    headers["content-type"] = "application/json";
  }
  const response = await handleApi(
    new Request(`https://publisher.test${path}`, {
      method: options.method ?? (options.body !== undefined || options.text !== undefined ? "POST" : "GET"),
      headers,
      body:
        options.text !== undefined
          ? options.text
          : options.body === undefined
            ? undefined
            : JSON.stringify(options.body),
    }),
    options.env ?? {},
    async () => db,
  );
  assert.ok(response, `the service should answer ${path}`);
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return { status: response.status, body: (await response.json()) as Record<string, unknown>, response };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    body: { bytes: String(bytes.byteLength), first: Array.from(bytes.slice(0, 5)).join(",") },
    response,
  };
}

async function accountFor(
  email: string,
  password: string,
  role?: "reader" | "publisher",
  admin = false,
): Promise<{ cookie: string; userId: string; user: Record<string, unknown> }> {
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
  const signed = await call("/v1/auth/login", { body: { age_13: true, email, password }, ip });
  assert.equal(signed.status, 200);
  const me = await call("/v1/auth/me", { cookie: cookieOf(signed.response), ip });
  assert.equal(me.status, 200);
  const user = me.body.user as Record<string, unknown>;
  return { cookie: cookieOf(signed.response), userId: String(user.id), user };
}

const PDF_BASE64 = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n").toString("base64");
const EPUB_BASE64 = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8]).toString("base64");

function makeDocument(prefix: string) {
  const sentence = (n: number) => `${prefix} chapter sample sentence number ${String(n)} with plain words for the reader.`;
  return {
    schema_version: 2,
    metadata: { title: prefix, author: "Test Author", language: "en" },
    chapters: [1, 2, 3].map((chapter) => ({
      title: `Chapter ${String(chapter)}`,
      blocks: [
        { type: "heading", level: 2, content: { text: `Chapter ${String(chapter)}`, spans: [] } },
        {
          type: "paragraph",
          content: {
            text: Array.from({ length: 10 }, (_, index) => sentence(chapter * 100 + index)).join(" "),
            spans: [],
          },
        },
      ],
    })),
  };
}

function bookBody(overrides: Record<string, unknown> = {}) {
  return {
    title: "The Test Book",
    author: "A. Writer",
    description: "A short book for testing.",
    language: "en",
    categories: ["Fiction", "Testing"],
    tags: ["tests", "sample"],
    is_free: false,
    price_pence: 499,
    feedback_consent_reddit: false,
    file_name: "test-book.pdf",
    file_base64: PDF_BASE64,
    document: makeDocument("test"),
    ...overrides,
  };
}

function signWebhook(payload: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): string {
  const signature = createHmac("sha256", secret).update(`${String(timestamp)}.${payload}`).digest("hex");
  return `t=${String(timestamp)},v1=${signature}`;
}

async function sendWebhook(event: Record<string, unknown>, env: ApiEnv): Promise<Answer> {
  const payload = JSON.stringify(event);
  const secret = "webhook-test-secret-for-pglite";
  return await call("/v1/stripe/webhook", {
    text: payload,
    env,
    headers: { "stripe-signature": signWebhook(payload, secret) },
  });
}

test("L5: a malformed store book id answers 400, not 500", async () => {
  const answer = await call("/v1/store/books/%E0%A4%A");
  assert.equal(answer.status, 400);
  assert.match(String(answer.body.error), /not valid/);
});

test("M3: account erasure keeps purchase and payout records and blocks paid publisher erasure", async () => {
  const publisher = await accountFor("keep.sales@example.com", "publisher long password 42", "publisher");
  const buyer = await accountFor("keep.buyer@example.com", "buyer long password 42", "reader");
  await pg.query("update pagefold_users set display_name = $1 where id = $2", [
    "Keep Press",
    publisher.userId,
  ]);
  const bookId = "pb_keep_sales_test";
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, format, file_name, file_data, price_pence, status)
     values ($1, $2, $3, $4, 'epub', 'book.epub', 'UEsDBA==', 499, 'approved')`,
    [bookId, publisher.userId, "Paid Book", "A Writer"],
  );
  const purchaseId = "pur_keep_sales_test";
  await pg.query(
    `insert into pagefold_purchases
       (id, book_id, buyer_id, publisher_id, amount_pence, currency, status, paid_at)
     values ($1, $2, $3, $4, 499, 'gbp', 'paid', now())`,
    [purchaseId, bookId, buyer.userId, publisher.userId],
  );
  const snapshot = await pg.query<{ book_title: string; publisher_name: string }>(
    "select book_title, publisher_name from pagefold_purchases where id = $1",
    [purchaseId],
  );
  assert.equal(snapshot.rows[0]?.book_title, "Paid Book");
  assert.equal(snapshot.rows[0]?.publisher_name, "Keep Press");
  await pg.query(
    `insert into pagefold_publisher_payouts (publisher_id, month, status, reference, paid_at)
     values ($1, '2026-11', 'paid', 'REF-1', now())`,
    [publisher.userId],
  );

  // A buyer erasing their account keeps the accounting record and anonymises the row.
  const buyerErased = await call("/v1/me", { method: "DELETE", cookie: buyer.cookie });
  assert.equal(buyerErased.status, 200);
  const kept = await pg.query<{ buyer_id: string; amount_pence: number; status: string }>(
    "select buyer_id, amount_pence, status from pagefold_purchases where id = $1",
    [purchaseId],
  );
  assert.equal(kept.rows.length, 1);
  assert.equal(kept.rows[0]?.buyer_id, buyer.userId);
  assert.equal(Number(kept.rows[0]?.amount_pence), 499);
  const buyerRow = await pg.query<{ email: string | null; role: string; is_admin: boolean }>(
    "select email, role, is_admin from pagefold_users where id = $1",
    [buyer.userId],
  );
  assert.equal(buyerRow.rows[0]?.email, null);
  assert.equal(buyerRow.rows[0]?.role, "reader");
  assert.equal(buyerRow.rows[0]?.is_admin, false);
  const buyerCred = await pg.query("select 1 from auth_credentials where user_id = $1", [buyer.userId]);
  assert.equal(buyerCred.rows.length, 0);

  // A publisher cannot erase while paid sales exist.
  const blocked = await call("/v1/me", { method: "DELETE", cookie: publisher.cookie });
  assert.equal(blocked.status, 409);
  assert.match(String(blocked.body.error), /paid sales|accounting/i);

  // After a refund the publisher can erase; the book stays unpublished and records stay.
  await pg.query("update pagefold_purchases set status = 'refunded', refunded_at = now() where id = $1", [
    purchaseId,
  ]);
  const publisherErased = await call("/v1/me", { method: "DELETE", cookie: publisher.cookie });
  assert.equal(publisherErased.status, 200);
  const bookRow = await pg.query<{ status: string }>(
    "select status from pagefold_publisher_books where id = $1",
    [bookId],
  );
  assert.equal(bookRow.rows.length, 1);
  assert.equal(bookRow.rows[0]?.status, "unpublished");
  const purchaseRow = await pg.query<{ book_id: string; publisher_id: string; status: string }>(
    "select book_id, publisher_id, status from pagefold_purchases where id = $1",
    [purchaseId],
  );
  assert.equal(purchaseRow.rows.length, 1);
  assert.equal(purchaseRow.rows[0]?.book_id, bookId);
  assert.equal(purchaseRow.rows[0]?.publisher_id, publisher.userId);
  const payoutRow = await pg.query<{ count: number }>(
    "select count(*)::int as count from pagefold_publisher_payouts where publisher_id = $1",
    [publisher.userId],
  );
  assert.equal(Number(payoutRow.rows[0]?.count), 1);
});

test("sign up asks reader or publisher, and a client can never make itself admin", async () => {
  const defaultRole = await accountFor("default.reader@example.com", "reader long password 42");
  assert.equal(defaultRole.user.role, "reader");
  const reader = await accountFor("reader@example.com", "reader long password 42", "reader");
  assert.equal(reader.user.role, "reader");
  const publisher = await accountFor("publisher@example.com", "publisher long password 42", "publisher");
  assert.equal(publisher.user.role, "publisher");
  const admin = await accountFor("site.admin@example.com", "admin long password 42", "reader", true);
  assert.equal(admin.user.role, "admin");
  assert.equal(admin.user.is_admin, true);

  const askedAdmin = await call("/v1/auth/register", {
    body: { age_13: true, email: "sneaky@example.com", password: "sneaky long password 42", role: "admin" },
  });
  assert.equal(askedAdmin.status, 400);
  assert.match(String(askedAdmin.body.error), /reader or publisher/i);

  // Old accounts without a role row default to reader.
  const columns = await pg.query<{ role: string }>(
    "select role from pagefold_users where id = $1",
    [defaultRole.userId],
  );
  assert.equal(columns.rows[0]?.role, "reader");
});

test("publisher upload, moderation, store, paid gating, refund, split and stats", async () => {
  const publisherUser = await accountFor("writer@example.com", "writer long password 42", "publisher");
  const otherPublisher = await accountFor("other.writer@example.com", "writer long password 43", "publisher");
  const readerOne = await accountFor("reader.one@example.com", "reader long password 42", "reader");
  const readerTwo = await accountFor("reader.two@example.com", "reader long password 43", "reader");
  const admin = await accountFor("site.admin@example.com", "admin long password 42", "reader", true);

  // Reader is refused on every publisher route; publisher is refused on admin routes.
  const readerMe = await call("/v1/publisher/me", { cookie: readerOne.cookie });
  assert.equal(readerMe.status, 403);
  const readerDashboard = await call("/v1/publisher/dashboard", { cookie: readerOne.cookie });
  assert.equal(readerDashboard.status, 403);
  const readerAdmin = await call("/v1/admin/publisher/overview", { cookie: readerOne.cookie });
  assert.equal(readerAdmin.status, 403);
  const publisherAdmin = await call("/v1/admin/publisher/overview", { cookie: publisherUser.cookie });
  assert.equal(publisherAdmin.status, 403);
  const signedOut = await call("/v1/publisher/me");
  assert.equal(signedOut.status, 401);
  const adminMe = await call("/v1/publisher/me", { cookie: admin.cookie });
  assert.equal(adminMe.status, 200);
  assert.equal(adminMe.body.admin, true);

  // Terms are needed before the first upload; acceptance time and version are saved.
  const beforeTerms = await call("/v1/publisher/books", {
    cookie: publisherUser.cookie,
    body: bookBody(),
  });
  assert.equal(beforeTerms.status, 403);
  assert.equal(beforeTerms.body.terms_required, true);
  const wrongTerms = await call("/v1/publisher/terms", {
    cookie: publisherUser.cookie,
    body: { version: "old-version", display_name: "Writer Name" },
  });
  assert.equal(wrongTerms.status, 400);
  const terms = await call("/v1/publisher/terms", {
    cookie: publisherUser.cookie,
    body: { version: "2026-12-16", display_name: "Inkwell Press" },
  });
  assert.equal(terms.status, 200);
  const termsRow = await pg.query<{ version: string; accepted_at: string; display_name: string }>(
    `select t.version, t.accepted_at, u.display_name
     from pagefold_publisher_terms t join pagefold_users u on u.id = t.user_id
     where t.user_id = $1`,
    [publisherUser.userId],
  );
  assert.equal(termsRow.rows[0]?.version, "2026-12-16");
  assert.ok(termsRow.rows[0]?.accepted_at);
  assert.equal(termsRow.rows[0]?.display_name, "Inkwell Press");

  // Upload validation: file type, price range, dangerous text is stored as text.
  const wrongType = await call("/v1/publisher/books", {
    cookie: publisherUser.cookie,
    body: bookBody({ file_name: "bad.pdf", file_base64: Buffer.from("not a pdf").toString("base64") }),
  });
  assert.equal(wrongType.status, 400);
  const badPrice = await call("/v1/publisher/books", {
    cookie: publisherUser.cookie,
    body: bookBody({ price_pence: 50 }),
  });
  assert.equal(badPrice.status, 400);
  const xssDoc = makeDocument("test");
  xssDoc.chapters[0]!.blocks[1]!.content.text = `<script>alert("xss")</script> safe words here`;
  const created = await call("/v1/publisher/books", {
    cookie: publisherUser.cookie,
    body: bookBody({
      title: "<b>The Test Book</b>",
      file_name: "../../evil path;drop.pdf",
      document: xssDoc,
    }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const book = created.body.book as Record<string, unknown>;
  const bookId = String(book.id);
  assert.equal(book.status, "draft");
  assert.equal(book.file_name, "evil path_drop.pdf");
  const storedFile = await pg.query<{ document_json: { chapters: { blocks: { content?: { text: string } }[] }[] }; file_data: string; preview_json: { words: number; total_words: number } }>(
    "select document_json, file_data, preview_json from pagefold_publisher_books where id = $1",
    [bookId],
  );
  assert.ok(storedFile.rows[0]?.document_json.chapters[0]?.blocks[1]?.content?.text.includes("<script>"));
  assert.equal(storedFile.rows[0]?.file_data, PDF_BASE64);
  assert.ok(storedFile.rows[0]!.preview_json.words < storedFile.rows[0]!.preview_json.total_words);

  // Drafts are hidden from the store and from readers.
  const draftList = await call("/v1/store/books");
  assert.equal((draftList.body.books as unknown[]).length, 0);
  const draftDetail = await call(`/v1/store/books/${bookId}`);
  assert.equal(draftDetail.status, 404);
  const submit = await call(`/v1/publisher/books/${bookId}/submit`, { cookie: publisherUser.cookie, body: {} });
  assert.equal(submit.status, 200);
  assert.equal((submit.body.book as Record<string, unknown>).status, "pending");

  // Publisher cannot see or edit another publisher's book; admin can read it.
  const otherGet = await call(`/v1/publisher/books/${bookId}`, { cookie: otherPublisher.cookie });
  assert.equal(otherGet.status, 404);
  const otherEdit = await call(`/v1/publisher/books/${bookId}`, {
    method: "PUT",
    cookie: otherPublisher.cookie,
    body: bookBody(),
  });
  assert.equal(otherEdit.status, 404);
  const adminGet = await call(`/v1/publisher/books/${bookId}`, { cookie: admin.cookie });
  assert.equal(adminGet.status, 200);
  const otherDashboard = await call(`/v1/publisher/dashboard?publisher_id=${publisherUser.userId}`, {
    cookie: otherPublisher.cookie,
  });
  assert.equal(otherDashboard.status, 403);

  // Reject with a reason, show it to the publisher, edit and resubmit.
  const rejectNoReason = await call(`/v1/admin/publisher/books/${bookId}/reject`, {
    cookie: admin.cookie,
    body: { reason: "  " },
  });
  assert.equal(rejectNoReason.status, 400);
  const rejected = await call(`/v1/admin/publisher/books/${bookId}/reject`, {
    cookie: admin.cookie,
    body: { reason: "Fix the cover before sale." },
  });
  assert.equal(rejected.status, 200);
  const afterReject = await call(`/v1/publisher/books/${bookId}`, { cookie: publisherUser.cookie });
  assert.equal((afterReject.body.book as Record<string, unknown>).status, "rejected");
  assert.equal((afterReject.body.book as Record<string, unknown>).reject_reason, "Fix the cover before sale.");
  const queueBefore = await call("/v1/admin/publisher/overview", { cookie: admin.cookie });
  const rejectedRow = (queueBefore.body.books as Record<string, unknown>[]).find((row) => row.id === bookId);
  assert.equal(rejectedRow?.reject_reason, "Fix the cover before sale.");
  const edited = await call(`/v1/publisher/books/${bookId}`, {
    method: "PUT",
    cookie: publisherUser.cookie,
    body: bookBody({ title: "The Test Book" }),
  });
  assert.equal(edited.status, 200);
  assert.equal((edited.body.book as Record<string, unknown>).status, "draft");
  const resubmitted = await call(`/v1/publisher/books/${bookId}/submit`, {
    cookie: publisherUser.cookie,
    body: {},
  });
  assert.equal(resubmitted.status, 200);

  // Approve without a Stripe key: approved, with the missing secret named.
  const approved = await call(`/v1/admin/publisher/books/${bookId}/approve`, {
    cookie: admin.cookie,
    body: {},
  });
  assert.equal(approved.status, 200);
  assert.equal((approved.body.book as Record<string, unknown>).status, "approved");
  assert.equal((approved.body.stripe as Record<string, unknown>).ok, false);
  assert.equal((approved.body.stripe as Record<string, unknown>).missing, "STRIPE_SECRET_KEY");
  // A second approve of the same book is a safe conflict, not a second state change.
  const secondApprove = await call(`/v1/admin/publisher/books/${bookId}/approve`, {
    cookie: admin.cookie,
    body: {},
  });
  assert.equal(secondApprove.status, 409);

  // Store lists the paid book with price and publisher name.
  const listed = await call("/v1/store/books");
  const listedBooks = listed.body.books as Record<string, unknown>[];
  assert.equal(listedBooks.length, 1);
  assert.equal(listedBooks[0]?.id, bookId);
  assert.equal(listedBooks[0]?.price_pence, 499);
  assert.equal(listedBooks[0]?.is_free, false);
  assert.equal(listedBooks[0]?.publisher_name, "Inkwell Press");
  const detail = await call(`/v1/store/books/${bookId}`, { cookie: readerOne.cookie });
  assert.equal(detail.status, 200);
  assert.equal((detail.body.book as Record<string, unknown>).can_read, false);
  assert.equal((detail.body.book as Record<string, unknown>).owned, false);
  assert.ok((detail.body.book as Record<string, unknown>).preview);

  // A reader who has not bought the book gets no file, preview-only content,
  // and no translation of the paid text.
  const lockedFile = await call(`/v1/store/books/${bookId}/file`, { cookie: readerOne.cookie });
  assert.equal(lockedFile.status, 403);
  assert.equal(lockedFile.body.locked, true);
  const lockedContent = await call(`/v1/store/books/${bookId}/content`, { cookie: readerOne.cookie });
  assert.equal(lockedContent.status, 200);
  assert.equal(lockedContent.body.full, false);
  assert.equal(lockedContent.body.document, undefined);
  assert.ok(lockedContent.body.preview);
  const lockedTranslate = await call("/v1/translate", {
    cookie: readerOne.cookie,
    body: { texts: ["Hello world"], source: "en", target: "fr", book_id: bookId },
  });
  assert.equal(lockedTranslate.status, 403);
  assert.equal(lockedTranslate.body.locked, true);

  // Reddit consent is off: the reader-talk route skips every upstream lookup.
  const originalFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async () => {
    fetched += 1;
    throw new Error("no network expected");
  }) as typeof fetch;
  try {
    const talk = await call(`/v1/reader-talk?book_id=${bookId}&title=The+Test+Book&author=A.+Writer&lang=en`);
    assert.equal(talk.status, 200);
    assert.equal(talk.body.allowed, false);
    assert.deepEqual(talk.body.posts, []);
    assert.equal(fetched, 0, "consent off must not call Reddit or any upstream");
  } finally {
    globalThis.fetch = originalFetch;
  }

  // No Stripe key: checkout refuses in one sentence and nothing is marked paid.
  const noKeyCheckout = await call(`/v1/store/books/${bookId}/checkout`, {
    cookie: readerOne.cookie,
    body: {},
  });
  assert.equal(noKeyCheckout.status, 503);
  assert.match(String(noKeyCheckout.body.error), /Stripe secret key/i);
  const stillLocked = await call(`/v1/store/books/${bookId}/file`, { cookie: readerOne.cookie });
  assert.equal(stillLocked.status, 403);

  // Real webhook signature check and paid purchase for reader one.
  const hookEnv: ApiEnv = { STRIPE_WEBHOOK_SECRET: "webhook-test-secret-for-pglite" };
  const badHook = await call("/v1/stripe/webhook", {
    text: JSON.stringify({ type: "checkout.session.completed" }),
    env: hookEnv,
    headers: { "stripe-signature": "t=1,v1=deadbeef" },
  });
  assert.equal(badHook.status, 400);
  const purchaseOneId = "pur_test_one";
  const checkoutEvent = {
    id: "evt_checkout_one",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test_one",
        payment_status: "paid",
        currency: "gbp",
        amount_total: 499,
        payment_intent: "pi_test_one",
        metadata: {
          bookId,
          buyerId: readerOne.userId,
          publisherId: publisherUser.userId,
          purchaseId: purchaseOneId,
        },
      },
    },
  };
  const paidHook = await sendWebhook(checkoutEvent, hookEnv);
  assert.equal(paidHook.status, 200);
  const duplicateHook = await sendWebhook(checkoutEvent, hookEnv);
  assert.equal(duplicateHook.status, 200);
  const purchaseRows = await pg.query<{ count: string }>(
    "select count(*)::text as count from pagefold_purchases where book_id = $1 and buyer_id = $2 and status = 'paid'",
    [bookId, readerOne.userId],
  );
  assert.equal(purchaseRows.rows[0]?.count, "1", "a repeated webhook never makes a second sale");

  // After payment the buyer can read the file and the full text; reader two cannot.
  const boughtFile = await call(`/v1/store/books/${bookId}/file`, { cookie: readerOne.cookie });
  assert.equal(boughtFile.status, 200);
  assert.equal(boughtFile.response.headers.get("content-type"), "application/pdf");
  assert.equal(boughtFile.body.first, "37,80,68,70,45");
  const boughtContent = await call(`/v1/store/books/${bookId}/content`, { cookie: readerOne.cookie });
  assert.equal(boughtContent.status, 200);
  assert.equal(boughtContent.body.full, true);
  assert.ok(boughtContent.body.document);
  const otherLocked = await call(`/v1/store/books/${bookId}/file`, { cookie: readerTwo.cookie });
  assert.equal(otherLocked.status, 403);
  const ownerDetail = await call(`/v1/store/books/${bookId}`, { cookie: readerOne.cookie });
  assert.equal((ownerDetail.body.book as Record<string, unknown>).owned, true);
  assert.equal((ownerDetail.body.book as Record<string, unknown>).can_read, true);

  // Tracking preview reads for the stats.
  const previewRead = await call(`/v1/store/books/${bookId}/preview-read`, { body: {} });
  assert.equal(previewRead.status, 200);
  assert.equal(previewRead.body.tracked, true);

  // A free book with Reddit consent on: add directly, readable by any reader.
  const freeBookRes = await call("/v1/publisher/books", {
    cookie: publisherUser.cookie,
    body: bookBody({
      title: "Free Sample Book",
      is_free: true,
      price_pence: 0,
      feedback_consent_reddit: true,
      file_name: "free.epub",
      file_base64: EPUB_BASE64,
      document: makeDocument("free"),
    }),
  });
  assert.equal(freeBookRes.status, 201, JSON.stringify(freeBookRes.body));
  const freeId = String((freeBookRes.body.book as Record<string, unknown>).id);
  await call(`/v1/publisher/books/${freeId}/submit`, { cookie: publisherUser.cookie, body: {} });
  const freeApproved = await call(`/v1/admin/publisher/books/${freeId}/approve`, {
    cookie: admin.cookie,
    body: {},
  });
  assert.equal(freeApproved.status, 200);
  assert.equal((freeApproved.body.stripe as Record<string, unknown>).ok, false);
  assert.equal((freeApproved.body.stripe as Record<string, unknown>).missing, "not needed");
  const freeDetail = await call(`/v1/store/books/${freeId}`, { cookie: readerTwo.cookie });
  assert.equal(freeDetail.status, 200);
  assert.equal((freeDetail.body.book as Record<string, unknown>).is_free, true);
  assert.equal((freeDetail.body.book as Record<string, unknown>).can_read, true);
  const freeFile = await call(`/v1/store/books/${freeId}/file`, { cookie: readerTwo.cookie });
  assert.equal(freeFile.status, 200);
  assert.equal(freeFile.response.headers.get("content-type"), "application/epub+zip");
  const freeContent = await call(`/v1/store/books/${freeId}/content`, { cookie: readerTwo.cookie });
  assert.equal(freeContent.body.full, true);
  const freeCheckout = await call(`/v1/store/books/${freeId}/checkout`, {
    cookie: readerTwo.cookie,
    body: {},
  });
  assert.equal(freeCheckout.status, 400);

  // Second paid book (higher price, with a Stripe fee) for split and refund tests.
  const secondBookRes = await call("/v1/publisher/books", {
    cookie: publisherUser.cookie,
    body: bookBody({
      title: "Second Paid Book",
      price_pence: 999,
      feedback_consent_reddit: false,
    }),
  });
  const secondId = String((secondBookRes.body.book as Record<string, unknown>).id);
  await call(`/v1/publisher/books/${secondId}/submit`, { cookie: publisherUser.cookie, body: {} });
  await call(`/v1/admin/publisher/books/${secondId}/approve`, { cookie: admin.cookie, body: {} });
  const purchaseTwoId = "pur_test_two";
  await sendWebhook(
    {
      id: "evt_checkout_two",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_two",
          payment_status: "paid",
          currency: "gbp",
          amount_total: 999,
          payment_intent: "pi_test_two",
          metadata: {
            bookId: secondId,
            buyerId: readerTwo.userId,
            publisherId: publisherUser.userId,
            purchaseId: purchaseTwoId,
          },
        },
      },
    },
    hookEnv,
  );
  await pg.query("update pagefold_purchases set stripe_fee_pence = 30 where id = $1", [purchaseTwoId]);

  // Real progress, shelf and rating data for the stats.
  for (const [reader, id, title] of [
    [readerOne, bookId, "The Test Book"],
    [readerTwo, bookId, "The Test Book"],
    [readerTwo, freeId, "Free Sample Book"],
    [readerOne, freeId, "Free Sample Book"],
  ] as const) {
    const shelf = await call(`/v1/books/${encodeURIComponent(`store:pub-${id}.${id === freeId ? "epub" : "pdf"}`)}`, {
      method: "PUT",
      cookie: reader.cookie,
      body: {
        title,
        author: "A. Writer",
        format: id === freeId ? "epub" : "pdf",
        location: `store:pub-${id}.${id === freeId ? "epub" : "pdf"}`,
        source: "store",
      },
    });
    assert.equal(shelf.status, 200, JSON.stringify(shelf.body));
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  await pg.query(
    `insert into pagefold_positions (user_id, book_id, chapter, block, percent, updated_at) values
       ($1, $2, 2, 0, 1.0, $3),
       ($4, $2, 0, 1, 0.4, $3),
       ($1, $5, 0, 1, 0.2, $6)`,
    [readerOne.userId, `store:pub-${bookId}.pdf`, nowSeconds, readerTwo.userId, `store:pub-${freeId}.epub`, nowSeconds - 40 * 86_400],
  );
  await pg.query(
    `insert into pagefold_ratings (user_id, book_id, stars, note, updated_at) values
       ($1, $2, 5, 'Great', $3),
       ($4, $2, 4, 'Good', $3)`,
    [readerOne.userId, `store:pub-${bookId}.pdf`, nowSeconds, readerTwo.userId],
  );

  // Publisher dashboard shows only own real numbers.
  const dash = await call("/v1/publisher/dashboard", { cookie: publisherUser.cookie });
  assert.equal(dash.status, 200, JSON.stringify(dash.body));
  const dashBooks = dash.body.books as Record<string, unknown>[];
  assert.equal(dashBooks.length, 3);
  const paidStats = (dashBooks.find((row) => row.id === bookId)?.stats ?? {}) as Record<string, number>;
  assert.equal(paidStats.shelf_adds, 2);
  assert.equal(paidStats.copies_bought, 1);
  assert.equal(paidStats.revenue_pence, 499);
  assert.equal(paidStats.readers_finished, 1);
  assert.equal(paidStats.still_reading, 1);
  assert.equal(paidStats.rating_count, 2);
  assert.equal(paidStats.average_rating, 4.5);
  assert.equal(paidStats.preview_reads, 1);
  const freeStats = (dashBooks.find((row) => row.id === freeId)?.stats ?? {}) as Record<string, number>;
  assert.equal(freeStats.shelf_adds, 2);
  assert.equal(freeStats.readers_finished, 0);
  assert.equal(freeStats.still_reading, 0, "reading older than 30 days is not still reading");
  const dashTotals = dash.body.totals as Record<string, number>;
  assert.equal(dashTotals.books, 3);
  assert.equal(dashTotals.published, 3);
  assert.equal(dashTotals.revenue_pence, 1498);
  assert.equal(dashTotals.copies_bought, 2);
  assert.deepEqual(dash.body.publishers, []);

  // Admin overview sees every publisher, every book and the pending queue.
  const adminOverview = await call("/v1/admin/publisher/overview", { cookie: admin.cookie });
  assert.equal(adminOverview.status, 200);
  assert.equal((adminOverview.body.books as unknown[]).length, 3);
  assert.ok((adminOverview.body.publishers as Record<string, unknown>[]).some((row) => row.id === publisherUser.userId));
  assert.deepEqual(adminOverview.body.stripe, { secret_key: "unset", webhook_secret: "unset" });
  const scoped = await call(`/v1/admin/publisher/overview?publisher_id=${otherPublisher.userId}`, { cookie: admin.cookie });
  assert.equal(scoped.status, 200);
  assert.equal((scoped.body.books as unknown[]).length, 0);

  // Admin marks the second purchase refunded (Stripe key absent), buyer loses access.
  const refund = await call(`/v1/admin/purchases/${purchaseTwoId}/refund`, {
    cookie: admin.cookie,
    body: { note: "Buyer asked for a refund." },
  });
  assert.equal(refund.status, 200, JSON.stringify(refund.body));
  assert.equal((refund.body.purchase as Record<string, unknown>).status, "refunded");
  const refundedFile = await call(`/v1/store/books/${secondId}/file`, { cookie: readerTwo.cookie });
  assert.equal(refundedFile.status, 403);
  const publisherRefund = await call(`/v1/admin/purchases/${purchaseTwoId}/refund`, {
    cookie: publisherUser.cookie,
    body: {},
  });
  assert.equal(publisherRefund.status, 403);

  // Monthly statement: gross 1498, fees 30, refunds 999, net 469, split 235 / 234.
  const month = new Date().toISOString().slice(0, 7);
  const statement = await call(`/v1/publisher/dashboard?month=${month}`, { cookie: publisherUser.cookie });
  const statements = statement.body.statements as Record<string, unknown>[];
  assert.equal(statements.length, 1);
  assert.equal(statements[0]?.sales_count, 2);
  assert.equal(statements[0]?.gross_pence, 1498);
  assert.equal(statements[0]?.fees_pence, 30);
  assert.equal(statements[0]?.refunds_pence, 999);
  assert.equal(statements[0]?.net_pence, 469);
  assert.equal(statements[0]?.publisher_share_pence, 235);
  assert.equal(statements[0]?.pagefold_share_pence, 234);
  assert.equal(statements[0]?.payout_status, "pending");
  const readOnlyPayout = await call("/v1/admin/payouts", {
    cookie: publisherUser.cookie,
    body: { publisher_id: publisherUser.userId, month, reference: "NOPE" },
  });
  assert.equal(readOnlyPayout.status, 403);
  const payout = await call("/v1/admin/payouts", {
    cookie: admin.cookie,
    body: { publisher_id: publisherUser.userId, month, reference: "BANK-REF-123", paid_on: "2026-12-16" },
  });
  assert.equal(payout.status, 200, JSON.stringify(payout.body));
  assert.equal((payout.body.payout as Record<string, unknown>).status, "paid");
  const afterPayout = await call(`/v1/publisher/dashboard?month=${month}`, { cookie: publisherUser.cookie });
  const paidStatement = (afterPayout.body.statements as Record<string, unknown>[])[0];
  assert.equal(paidStatement?.payout_status, "paid");
  assert.equal(paidStatement?.payout_reference, "BANK-REF-123");
  assert.equal((afterPayout.body.charts as unknown[]).length, 6);

  // Audit trail has the real admin actions.
  const audit = await call("/v1/admin/audit", { cookie: admin.cookie });
  assert.equal(audit.status, 200);
  const actions = (audit.body.entries as { action: string }[]).map((entry) => entry.action);
  for (const action of ["approve_book", "reject_book", "refund_purchase", "mark_payout_paid"]) {
    assert.ok(actions.includes(action), `audit should include ${action}`);
  }
  const publisherAudit = await call("/v1/admin/audit", { cookie: publisherUser.cookie });
  assert.equal(publisherAudit.status, 403);

  // Unpublishing hides the book from the store while the buyer keeps access.
  const unpublish = await call(`/v1/publisher/books/${bookId}/unpublish`, {
    cookie: publisherUser.cookie,
    body: {},
  });
  assert.equal(unpublish.status, 200);
  assert.equal((unpublish.body.book as Record<string, unknown>).status, "unpublished");
  const afterUnpublishList = await call("/v1/store/books");
  assert.ok(!(afterUnpublishList.body.books as { id: string }[]).some((row) => row.id === bookId));
  const buyerStillReads = await call(`/v1/store/books/${bookId}/file`, { cookie: readerOne.cookie });
  assert.equal(buyerStillReads.status, 200);
  const strangerCannot = await call(`/v1/store/books/${bookId}/file`, { cookie: readerTwo.cookie });
  assert.equal(strangerCannot.status, 404);

  // An edit to a published book's price sends it to pending review again.
  const resubmit = await call(`/v1/publisher/books/${bookId}/submit`, {
    cookie: publisherUser.cookie,
    body: {},
  });
  assert.equal(resubmit.status, 200);
  await call(`/v1/admin/publisher/books/${bookId}/approve`, { cookie: admin.cookie, body: {} });
  const repriced = await call(`/v1/publisher/books/${bookId}`, {
    method: "PUT",
    cookie: publisherUser.cookie,
    body: bookBody({ title: "The Test Book", price_pence: 599 }),
  });
  assert.equal(repriced.status, 200, JSON.stringify(repriced.body));
  assert.equal((repriced.body.book as Record<string, unknown>).status, "pending");
  const pendingList = await call("/v1/store/books");
  assert.ok(!(pendingList.body.books as { id: string }[]).some((row) => row.id === bookId));
  // The buyer still has the bought copy while the edit waits for review.
  const buyerDuringReview = await call(`/v1/store/books/${bookId}/file`, { cookie: readerOne.cookie });
  assert.equal(buyerDuringReview.status, 200);
});

test("Stripe product and price are created once, reused, and Checkout uses them", async () => {
  const publisherUser = await accountFor("stripe.writer@example.com", "writer long password 42", "publisher");
  const reader = await accountFor("stripe.reader@example.com", "reader long password 42", "reader");
  const admin = await accountFor("site.admin@example.com", "admin long password 42", "reader", true);
  await call("/v1/publisher/terms", {
    cookie: publisherUser.cookie,
    body: { version: "2026-12-16", display_name: "Stripe Press" },
  });
  const made = await call("/v1/publisher/books", {
    cookie: publisherUser.cookie,
    body: bookBody({ title: "Stripe Book" }),
  });
  const bookId = String((made.body.book as Record<string, unknown>).id);
  await call(`/v1/publisher/books/${bookId}/submit`, { cookie: publisherUser.cookie, body: {} });

  const env: ApiEnv = {
    STRIPE_SECRET_KEY: "test-dummy-stripe-secret-not-a-real-key",
    STRIPE_WEBHOOK_SECRET: "webhook-test-secret-for-pglite",
    PAGEFOLD_ALLOWED_ORIGIN: "https://lumcroft.pages.dev",
  };
  const calls: { method: string; path: string; body: string }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : "";
    if (url.hostname !== "api.stripe.com") {
      throw new Error(`unexpected fetch to ${url.hostname}`);
    }
    const stripeCall = { method, path: url.pathname, body };
    calls.push(stripeCall);
    const answer = (status: number, payload: unknown) =>
      new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
    if (method === "GET" && url.pathname === "/v1/products/search") {
      return answer(200, { data: [] });
    }
    if (method === "POST" && url.pathname === "/v1/products") {
      return answer(200, { id: "prod_pagefold_test" });
    }
    if (method === "POST" && url.pathname === "/v1/prices") {
      return answer(200, { id: "price_pagefold_test" });
    }
    if (method === "GET" && url.pathname === "/v1/prices/price_pagefold_test") {
      return answer(200, {
        id: "price_pagefold_test",
        unit_amount: 499,
        currency: "gbp",
        active: true,
        product: "prod_pagefold_test",
      });
    }
    if (method === "POST" && url.pathname === "/v1/products/prod_pagefold_test") {
      return answer(200, { id: "prod_pagefold_test", default_price: "price_pagefold_test" });
    }
    if (method === "POST" && url.pathname === "/v1/checkout/sessions") {
      return answer(200, { id: "cs_live_test", url: "https://checkout.stripe.com/c/pay/cs_live_test" });
    }
    return answer(404, { error: { message: `unexpected Stripe call ${method} ${url.pathname}` } });
  }) as typeof fetch;

  try {
    // Approval creates one product and one price and saves their ids.
    const approved = await call(`/v1/admin/publisher/books/${bookId}/approve`, {
      cookie: admin.cookie,
      body: {},
      env,
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const stripe = approved.body.stripe as Record<string, unknown>;
    assert.equal(stripe.ok, true);
    assert.equal(stripe.product_id, "prod_pagefold_test");
    assert.equal(stripe.price_id, "price_pagefold_test");
    assert.equal(stripe.created_product, true);
    assert.equal(stripe.created_price, true);
    const productCreates = calls.filter((item) => item.method === "POST" && item.path === "/v1/products");
    assert.equal(productCreates.length, 1);
    assert.match(productCreates[0]!.body, /name=Lumcroft%3A\+Stripe\+Book|name=Lumcroft%3A%20Stripe%20Book/);
    assert.match(productCreates[0]!.body, /metadata%5BbookId%5D=pb_/);
    assert.match(productCreates[0]!.body, /metadata%5BpublisherId%5D=/);
    const priceCreates = calls.filter((item) => item.method === "POST" && item.path === "/v1/prices");
    assert.equal(priceCreates.length, 1);
    assert.match(priceCreates[0]!.body, /currency=gbp/);
    assert.match(priceCreates[0]!.body, /unit_amount=499/);
    const savedIds = await pg.query<{ stripe_product_id: string; stripe_price_id: string }>(
      "select stripe_product_id, stripe_price_id from pagefold_publisher_books where id = $1",
      [bookId],
    );
    assert.equal(savedIds.rows[0]?.stripe_product_id, "prod_pagefold_test");
    assert.equal(savedIds.rows[0]?.stripe_price_id, "price_pagefold_test");

    // Admin retry reuses the saved product and price: no duplicates.
    const retried = await call(`/v1/admin/publisher/books/${bookId}/stripe`, {
      cookie: admin.cookie,
      body: {},
      env,
    });
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    assert.equal((retried.body.stripe as Record<string, unknown>).created_product, false);
    assert.equal((retried.body.stripe as Record<string, unknown>).created_price, false);
    assert.equal(calls.filter((item) => item.method === "POST" && item.path === "/v1/products").length, 1);
    assert.equal(calls.filter((item) => item.method === "POST" && item.path === "/v1/prices").length, 1);

    // Checkout creates a pending purchase and a GBP Checkout Session, not a paid sale.
    const checkout = await call(`/v1/store/books/${bookId}/checkout`, {
      cookie: reader.cookie,
      body: {},
      env,
    });
    assert.equal(checkout.status, 200, JSON.stringify(checkout.body));
    assert.equal(checkout.body.url, "https://checkout.stripe.com/c/pay/cs_live_test");
    const sessionCalls = calls.filter((item) => item.method === "POST" && item.path === "/v1/checkout/sessions");
    assert.equal(sessionCalls.length, 1);
    assert.match(sessionCalls[0]!.body, /mode=payment/);
    assert.match(sessionCalls[0]!.body, /line_items%5B0%5D%5Bprice%5D=price_pagefold_test/);
    assert.match(sessionCalls[0]!.body, /success_url=https%3A%2F%2Flumcroft\.pages\.dev%2F%3Fpage%3Dstore%26book%3Dpub-/);
    const pending = await pg.query<{ status: string; amount_pence: number }>(
      "select status, amount_pence from pagefold_purchases where stripe_checkout_session_id = 'cs_live_test'",
    );
    assert.equal(pending.rows[0]?.status, "pending");
    assert.equal(pending.rows[0]?.amount_pence, 499);
    const locked = await call(`/v1/store/books/${bookId}/file`, { cookie: reader.cookie, env });
    assert.equal(locked.status, 403, "a started Checkout Session is not a paid purchase");
    const again = await call(`/v1/store/books/${bookId}/checkout`, {
      cookie: reader.cookie,
      body: {},
      env,
    });
    assert.equal(again.status, 200, "a pending checkout does not block a retry");
    const noKey = await call(`/v1/store/books/${bookId}/checkout`, {
      cookie: reader.cookie,
      body: {},
    });
    assert.equal(noKey.status, 503);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("reader talk never calls upstream or returns metadata for a draft book", async () => {
  const publisher = await accountFor("draft.talk@example.com", "writer long password 42", "publisher");
  const terms = await call("/v1/publisher/terms", {
    cookie: publisher.cookie,
    body: { version: "2026-12-16", display_name: "Draft Talk Press" },
  });
  assert.equal(terms.status, 200);
  const created = await call("/v1/publisher/books", {
    cookie: publisher.cookie,
    body: bookBody({
      title: "Draft Talk Book",
      author: "Draft Author",
      feedback_consent_reddit: true,
      is_free: true,
      price_pence: 0,
    }),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const bookId = String((created.body.book as Record<string, unknown>).id);
  assert.equal((created.body.book as Record<string, unknown>).status, "draft");

  const originalFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async () => {
    fetched += 1;
    throw new Error("no network expected for a draft");
  }) as typeof fetch;
  try {
    const talk = await call(
      `/v1/reader-talk?book_id=${bookId}&title=Draft+Talk+Book&author=Draft+Author&lang=en`,
    );
    assert.equal(talk.status, 200);
    assert.equal(talk.body.allowed, false);
    assert.deepEqual(talk.body.posts, []);
    assert.equal(talk.body.book_id, undefined);
    assert.equal(talk.body.title, undefined);
    assert.equal(talk.body.author, undefined);
    assert.equal(fetched, 0, "a draft must not call Reddit or any upstream");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
