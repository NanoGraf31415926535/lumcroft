// P5 community, part 1: reviews and ratings (one review per reader per book,
// text length limits, a live bought mark, one author reply), ratings feeding
// the store and the book page, reports from any reader, and the admin
// moderation queue with hide, restore, remove, a recorded reason and an audit
// row for every action.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";
import { applyMigrations } from "./schema.ts";

const appRole = "lumcroft_app";
let pg: PGlite;
let db: Db;
let ipCounter = 20;

function nextIp(): string {
  ipCounter += 1;
  return `198.51.100.${String(ipCounter % 240 + 1)}`;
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
    `truncate table pagefold_users, ai_use, auth_tries, auth_codes, ai_cache, reader_talk,
       pagefold_admin_audit cascade`,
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
  options: { method?: string; cookie?: string; body?: unknown; ip?: string; env?: ApiEnv } = {},
): Promise<Answer> {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  headers["cf-connecting-ip"] = options.ip ?? nextIp();
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await handleApi(
    new Request(`https://p5.test${path}`, {
      method: options.method ?? (options.body !== undefined ? "POST" : "GET"),
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    options.env ?? {},
    async () => db,
  );
  assert.ok(response, `the service should answer ${path}`);
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    return { status: response.status, body: (await response.json()) as Record<string, unknown>, response };
  }
  return { status: response.status, body: {}, response };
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
      "update pagefold_users set is_admin = true, role = 'admin' where id = (select user_id from auth_credentials where email = $1)",
      [email],
    );
  }
  const signed = await call("/v1/auth/login", { body: { age_13: true, email, password }, ip });
  assert.equal(signed.status, 200, JSON.stringify(signed.body));
  const me = await call("/v1/auth/me", { cookie: cookieOf(signed.response), ip });
  assert.equal(me.status, 200);
  const user = me.body.user as Record<string, unknown>;
  return { cookie: cookieOf(signed.response), userId: String(user.id) };
}

async function acceptRules(cookie: string): Promise<Record<string, unknown>> {
  const state = await call("/v1/community/consent", { cookie });
  assert.equal(state.status, 200);
  const version = String((state.body.consent as Record<string, unknown>).version);
  const accepted = await call("/v1/community/consent", { cookie, body: { version } });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  return accepted.body.consent as Record<string, unknown>;
}

const LONG_DESCRIPTION =
  "A complete description for the community review tests, with enough words to pass the discovery length check and tell readers what the book is about from the stored listing itself.";

async function insertBook(id: string, publisherId: string, status = "approved", title = `Book ${id}`): Promise<void> {
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, description, language, categories, tags,
        cover_type, cover_data, format, file_name, file_size, file_sha256, file_data,
        document_json, preview_json, word_count, price_pence, status, validation_status,
        published_at)
     values ($1, $2, $3, 'Ada Writer', $4, 'en', ARRAY['Fantasy'], ARRAY['reviews'],
             'image/png', 'QUJD', 'epub', 'book.epub', 8, 'hash', 'UEsDBA==',
             '{}'::jsonb, '{}'::jsonb, 20000, 499, $5, 'passed', now())`,
    [id, publisherId, title, LONG_DESCRIPTION, status],
  );
}

async function seedAuthor(): Promise<{ author: { cookie: string; userId: string }; books: string[] }> {
  const author = await accountFor("author@example.com", "Password123!", "publisher");
  await pg.query(
    "insert into pagefold_author_profiles (id, user_id, slug, display_name, status) values ('a1', $1, 'ada-writer', 'Ada Writer', 'active')",
    [author.userId],
  );
  await pg.query(
    "insert into pagefold_works (id, author_id, slug, title) values ('w1', 'a1', 'lantern-book', 'Lantern Book')",
  );
  for (const id of ["b1", "b2", "b3", "b4"]) {
    await insertBook(id, author.userId);
  }
  await pg.query("update pagefold_publisher_books set work_id = 'w1' where id in ('b1', 'b2', 'b3', 'b4')");
  await insertBook("b_draft", author.userId, "draft", "Draft Book");
  return { author, books: ["b1", "b2", "b3", "b4"] };
}

const REVIEW = "This book kept me reading late into the night, with a warm and careful ending.";

test("community rules and consent: posting needs the current rules accepted", async () => {
  const { author } = await seedAuthor();
  const reader = await accountFor("reader@example.com", "Password123!");

  const rules = await call("/v1/community/rules");
  assert.equal(rules.status, 200);
  const held = rules.body.rules as Record<string, unknown>;
  const version = String(held.version);
  assert.ok(version.length > 0);
  assert.ok(Array.isArray(held.rules) && (held.rules as unknown[]).length >= 5);
  assert.match(JSON.stringify(held.rules), /rights@pagefold\.app/);

  const before = await call("/v1/community/consent", { cookie: reader.cookie });
  assert.equal(before.status, 200);
  assert.equal((before.body.consent as Record<string, unknown>).accepted, false);

  // Posting before consent is refused with the rules hint.
  const blocked = await call("/v1/community/reviews", {
    cookie: reader.cookie,
    body: { book_id: "b1", rating: 5, body: REVIEW },
  });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.needs_consent, true);
  assert.equal(blocked.body.rules_url, "/community.html#rules");

  const wrong = await call("/v1/community/consent", { cookie: reader.cookie, body: { version: "old" } });
  assert.equal(wrong.status, 400);

  const accepted = await acceptRules(reader.cookie);
  assert.equal(accepted.accepted, true);
  const after = await call("/v1/community/reviews", {
    cookie: reader.cookie,
    body: { book_id: "b1", rating: 5, body: REVIEW },
  });
  assert.equal(after.status, 200, JSON.stringify(after.body));

  // Unsigned posting is refused with 401.
  const anon = await call("/v1/community/reviews", { body: { book_id: "b1", rating: 5, body: REVIEW } });
  assert.equal(anon.status, 401);

  // The book author is someone else; a draft or missing book cannot be reviewed.
  const draft = await call("/v1/community/reviews", {
    cookie: author.cookie,
    body: { book_id: "b_draft", rating: 5, body: REVIEW },
  });
  assert.equal(draft.status, 403);
});

test("one review per reader per book, with honest length limits and a rating", async () => {
  const { author } = await seedAuthor();
  const reader = await accountFor("reader@example.com", "Password123!");
  const other = await accountFor("other@example.com", "Password123!");
  await acceptRules(reader.cookie);
  await acceptRules(other.cookie);

  const short = await call("/v1/community/reviews", {
    cookie: reader.cookie,
    body: { book_id: "b1", rating: 4, body: "Too short." },
  });
  assert.equal(short.status, 400);

  const tooLong = await call("/v1/community/reviews", {
    cookie: reader.cookie,
    body: { book_id: "b1", rating: 4, body: "x".repeat(2001) },
  });
  assert.equal(tooLong.status, 400);

  for (const rating of [0, 6]) {
    const bad = await call("/v1/community/reviews", {
      cookie: reader.cookie,
      body: { book_id: "b1", rating, body: REVIEW },
    });
    assert.equal(bad.status, 400, `rating ${String(rating)} is refused`);
  }

  const missing = await call("/v1/community/reviews", {
    cookie: reader.cookie,
    body: { book_id: "nope", rating: 4, body: REVIEW },
  });
  assert.equal(missing.status, 404);

  const draft = await call("/v1/community/reviews", {
    cookie: author.cookie,
    body: { book_id: "b_draft", rating: 4, body: REVIEW },
  });
  // The author has not accepted the rules yet, so consent is checked first.
  assert.equal(draft.status, 403);
  await acceptRules(author.cookie);
  const draftAgain = await call("/v1/community/reviews", {
    cookie: author.cookie,
    body: { book_id: "b_draft", rating: 4, body: REVIEW },
  });
  assert.equal(draftAgain.status, 404);

  const first = await call("/v1/community/reviews", {
    cookie: reader.cookie,
    body: { book_id: "b1", rating: 4, body: REVIEW },
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const firstReview = first.body.review as Record<string, unknown>;
  assert.equal(firstReview.rating, 4);
  assert.equal(firstReview.status, "visible");

  // A second save from the same reader replaces the first review.
  const second = await call("/v1/community/reviews", {
    cookie: reader.cookie,
    body: { book_id: "b1", rating: 2, body: `${REVIEW} On a second read I liked it less.` },
  });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  const secondReview = second.body.review as Record<string, unknown>;
  assert.equal(secondReview.id, firstReview.id, "the same review row is updated");
  assert.equal(secondReview.rating, 2);

  const rows = await pg.query(
    "select count(*)::int as n from pagefold_reviews where book_id = 'b1' and reviewer_id = $1",
    [reader.userId],
  );
  assert.equal((rows.rows[0] as { n: number }).n, 1, "one review per reader per book");

  // Another reader may review the same book.
  const otherSave = await call("/v1/community/reviews", {
    cookie: other.cookie,
    body: { book_id: "b1", rating: 5, body: `${REVIEW} A friend recommended it and I agree.` },
  });
  assert.equal(otherSave.status, 200, JSON.stringify(otherSave.body));

  const list = await call("/v1/community/reviews?book=b1");
  assert.equal(list.status, 200);
  assert.equal(list.body.rating_count, 2);
  assert.equal(list.body.average_rating, 3.5);
  const reviews = list.body.reviews as Record<string, unknown>[];
  assert.equal(reviews.length, 2);
  assert.equal(list.body.mine, null);
  assert.equal(reviews[0]?.reviewer_name, "A Lumcroft reader", "a private profile is not named");

  const own = await call("/v1/community/reviews?book=b1", { cookie: reader.cookie });
  assert.equal(own.status, 200);
  const mine = own.body.mine as Record<string, unknown>;
  assert.equal(mine.id, firstReview.id);
  assert.equal(mine.rating, 2);
});

test("the bought mark comes only from a real live, unrevoked entitlement", async () => {
  const { author } = await seedAuthor();
  const buyer = await accountFor("buyer@example.com", "Password123!");
  const simulator = await accountFor("sim@example.com", "Password123!");
  const gifted = await accountFor("gift@example.com", "Password123!");
  await acceptRules(buyer.cookie);
  await acceptRules(simulator.cookie);
  await acceptRules(gifted.cookie);

  const none = await call("/v1/community/reviews", {
    cookie: buyer.cookie,
    body: { book_id: "b1", rating: 4, body: REVIEW },
  });
  assert.equal(none.status, 200);
  assert.equal((none.body.review as Record<string, unknown>).bought_it, false, "no entitlement, no mark");

  // A live purchase entitlement grants the mark.
  await pg.query(
    `insert into pagefold_entitlements (id, user_id, publisher_book_id, source, environment)
     values ('ent_buyer', $1, 'b1', 'purchase', 'live')`,
    [buyer.userId],
  );
  const bought = await call("/v1/community/reviews", {
    cookie: buyer.cookie,
    body: { book_id: "b1", rating: 4, body: REVIEW },
  });
  assert.equal(bought.status, 200);
  assert.equal((bought.body.review as Record<string, unknown>).bought_it, true);

  // A simulated entitlement never gives the mark.
  await pg.query(
    `insert into pagefold_entitlements (id, user_id, publisher_book_id, source, environment)
     values ('ent_sim', $1, 'b1', 'simulated', 'simulated')`,
    [simulator.userId],
  );
  const simulated = await call("/v1/community/reviews", {
    cookie: simulator.cookie,
    body: { book_id: "b1", rating: 5, body: `${REVIEW} A simulated reader.` },
  });
  assert.equal(simulated.status, 200);
  assert.equal((simulated.body.review as Record<string, unknown>).bought_it, false, "simulated is not bought");

  // A live gift entitlement is a real entitlement.
  await pg.query(
    `insert into pagefold_entitlements (id, user_id, publisher_book_id, source, environment)
     values ('ent_gift', $1, 'b1', 'gift', 'live')`,
    [gifted.userId],
  );
  const gift = await call("/v1/community/reviews", {
    cookie: gifted.cookie,
    body: { book_id: "b1", rating: 5, body: `${REVIEW} A gifted reader.` },
  });
  assert.equal(gift.status, 200);
  assert.equal((gift.body.review as Record<string, unknown>).bought_it, true);

  const listed = await call("/v1/community/reviews?book=b1");
  const listedReviews = listed.body.reviews as Record<string, unknown>[];
  const markOf = (needle: string): unknown =>
    listedReviews.find((review) => String(review.body).endsWith(needle))?.bought_it;
  assert.equal(markOf(REVIEW), true, "the live buyer is marked");
  assert.equal(markOf("A simulated reader."), false, "the simulated reader is not marked");
  assert.equal(markOf("A gifted reader."), true, "the gifted reader is marked");

  // A revoked entitlement removes the mark live, without touching the review.
  await pg.query("update pagefold_entitlements set revoked_at = now(), revoked_reason = 'refund' where id = 'ent_buyer'");
  const afterRefund = await call("/v1/community/reviews?book=b1", { cookie: buyer.cookie });
  assert.equal((afterRefund.body.mine as Record<string, unknown>).bought_it, false, "a refund removes the mark");
  const listedAfter = await call("/v1/community/reviews?book=b1");
  const afterReviews = listedAfter.body.reviews as Record<string, unknown>[];
  assert.equal(
    afterReviews.find((review) => review.body === REVIEW)?.bought_it,
    false,
    "the refunded buyer loses the mark in the public list",
  );
  assert.equal(
    afterReviews.find((review) => String(review.body).includes("A gifted reader."))?.bought_it,
    true,
    "another live entitlement keeps its mark",
  );
  void author;
});

test("the author replies once to a review, and only the author can", async () => {
  const { author } = await seedAuthor();
  const reader = await accountFor("reader@example.com", "Password123!");
  const other = await accountFor("other@example.com", "Password123!");
  await acceptRules(reader.cookie);
  await acceptRules(other.cookie);
  await acceptRules(author.cookie);

  const made = await call("/v1/community/reviews", {
    cookie: reader.cookie,
    body: { book_id: "b1", rating: 5, body: REVIEW },
  });
  const reviewId = String((made.body.review as Record<string, unknown>).id);

  const notAuthor = await call(`/v1/community/reviews/${reviewId}/reply`, {
    cookie: other.cookie,
    body: { body: "Thanks for reading!" },
  });
  assert.equal(notAuthor.status, 403);

  const empty = await call(`/v1/community/reviews/${reviewId}/reply`, {
    cookie: author.cookie,
    body: { body: " " },
  });
  assert.equal(empty.status, 400);

  const reply = await call(`/v1/community/reviews/${reviewId}/reply`, {
    cookie: author.cookie,
    body: { body: "Thank you for reading, that ending was my favourite to write." },
  });
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.match(String((reply.body.reply as Record<string, unknown>).author_reply), /Thank you for reading/);

  const twice = await call(`/v1/community/reviews/${reviewId}/reply`, {
    cookie: author.cookie,
    body: { body: "A second reply should not be kept." },
  });
  assert.equal(twice.status, 409);

  const list = await call("/v1/community/reviews?book=b1");
  const held = (list.body.reviews as Record<string, unknown>[])[0];
  assert.match(String(held.author_reply), /Thank you for reading/);
  assert.equal(held.can_reply, false, "no reply form for a review that already has one");

  // The reviewer is told through the notification outbox.
  const notes = await call("/v1/notifications", { cookie: reader.cookie });
  assert.equal(notes.status, 200);
  assert.match(JSON.stringify(notes.body), /The author replied to your review/);

  // The book author sees the reply form flag on a fresh review.
  const second = await call("/v1/community/reviews", {
    cookie: other.cookie,
    body: { book_id: "b1", rating: 4, body: `${REVIEW} Short and honest second opinion.` },
  });
  assert.equal(second.status, 200);
  const withAuthor = await call("/v1/community/reviews?book=b1", { cookie: author.cookie });
  const fresh = (withAuthor.body.reviews as Record<string, unknown>[]).find(
    (review) => review.author_reply === null,
  );
  assert.ok(fresh);
  assert.equal(fresh.can_reply, true);
  const replied = (withAuthor.body.reviews as Record<string, unknown>[]).find(
    (review) => typeof review.author_reply === "string",
  );
  assert.ok(replied);
  assert.equal(replied.can_reply, false, "no reply form for a review that already has one");
});

test("ratings feed the store search, the discovery book and the book page", async () => {
  const { author } = await seedAuthor();
  const r1 = await accountFor("r1@example.com", "Password123!");
  const r2 = await accountFor("r2@example.com", "Password123!");
  await acceptRules(r1.cookie);
  await acceptRules(r2.cookie);

  const before = await call("/v1/discover/books/b1");
  assert.equal(before.status, 200);
  const beforeBook = before.body.book as Record<string, unknown>;
  assert.equal(beforeBook.rating_count, 0);

  await call("/v1/community/reviews", { cookie: r1.cookie, body: { book_id: "b1", rating: 5, body: REVIEW } });
  await call("/v1/community/reviews", {
    cookie: r2.cookie,
    body: { book_id: "b1", rating: 3, body: `${REVIEW} A solid middle book.` },
  });

  const book = await call("/v1/discover/books/b1");
  assert.equal(book.status, 200);
  const discovered = book.body.book as Record<string, unknown>;
  assert.equal(discovered.average_rating, 4);
  assert.equal(discovered.rating_count, 2);

  const search = await call("/v1/discover/search?q=Book%20b1");
  assert.equal(search.status, 200);
  const found = (search.body.books as Record<string, unknown>[]).find((row) => row.id === "b1");
  assert.ok(found, "the book is in the store search");
  assert.equal(found.average_rating, 4);
  assert.equal(found.rating_count, 2);

  // A book with no reviews keeps the older shelf rating numbers (zero here).
  const untouched = await call("/v1/discover/books/b2");
  const plain = untouched.body.book as Record<string, unknown>;
  assert.equal(plain.rating_count, 0);
  assert.equal(plain.average_rating, 0);

  // Hiding a review takes it out of the rating while it is hidden.
  const reviewer = await accountFor("admin@example.com", "Password123!", undefined, true);
  const listed = await call("/v1/community/reviews?book=b1");
  const threeStar = (listed.body.reviews as Record<string, unknown>[]).find((review) => review.rating === 3);
  assert.ok(threeStar, "the three star review is listed");
  const reported = await call("/v1/community/reports", {
    cookie: reviewer.cookie,
    body: { target_type: "review", target_id: threeStar.id, reason: "spam", detail: "test" },
  });
  assert.equal(reported.status, 200);
  const reportId = String((reported.body.report as Record<string, unknown>).id);
  const hidden = await call(`/v1/community/moderation/reports/${reportId}/act`, {
    cookie: reviewer.cookie,
    body: { action: "hide", reason: "Temporarily hidden for a check." },
  });
  assert.equal(hidden.status, 200, JSON.stringify(hidden.body));
  const afterHide = await call("/v1/discover/books/b1");
  const hiddenBook = afterHide.body.book as Record<string, unknown>;
  assert.equal(hiddenBook.rating_count, 1);
  assert.equal(hiddenBook.average_rating, 5, "only the visible five star review counts");
  void author;
});

test("any reader reports a review or comment, and admins hide, restore or remove with a reason and an audit row", async () => {
  const { author } = await seedAuthor();
  const reader = await accountFor("reader@example.com", "Password123!");
  const reporter = await accountFor("reporter@example.com", "Password123!");
  const admin = await accountFor("admin@example.com", "Password123!", undefined, true);
  await acceptRules(reader.cookie);
  await acceptRules(reporter.cookie);
  await acceptRules(admin.cookie);

  const made = await call("/v1/community/reviews", {
    cookie: reader.cookie,
    body: { book_id: "b1", rating: 4, body: REVIEW },
  });
  const reviewId = String((made.body.review as Record<string, unknown>).id);

  const comment = await call(`/v1/community/reviews/${reviewId}/comments`, {
    cookie: reporter.cookie,
    body: { body: "A comment that will be reported by another reader." },
  });
  assert.equal(comment.status, 200, JSON.stringify(comment.body));
  const commentId = String((comment.body.comment as Record<string, unknown>).id);

  // Signed-out readers cannot report a review.
  const anon = await call("/v1/community/reports", {
    body: { target_type: "review", target_id: reviewId, reason: "spam" },
  });
  assert.equal(anon.status, 401);

  const unknown = await call("/v1/community/reports", {
    cookie: reporter.cookie,
    body: { target_type: "review", target_id: "rv_missing", reason: "spam" },
  });
  assert.equal(unknown.status, 404);

  // Report the review and the comment.
  const reportReview = await call("/v1/community/reports", {
    cookie: reporter.cookie,
    body: { target_type: "review", target_id: reviewId, reason: "spam", detail: "Looks like an advert." },
  });
  assert.equal(reportReview.status, 200, JSON.stringify(reportReview.body));
  const reportId = String((reportReview.body.report as Record<string, unknown>).id);
  assert.equal((reportReview.body.report as Record<string, unknown>).status, "open");

  const duplicate = await call("/v1/community/reports", {
    cookie: reporter.cookie,
    body: { target_type: "review", target_id: reviewId, reason: "spam" },
  });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.already_open, true);
  assert.equal((duplicate.body.report as Record<string, unknown>).id, reportId);

  const reportComment = await call("/v1/community/reports", {
    cookie: reader.cookie,
    body: { target_type: "comment", target_id: commentId, reason: "harassment", detail: "It targets a reader." },
  });
  assert.equal(reportComment.status, 200, JSON.stringify(reportComment.body));
  const commentReportId = String((reportComment.body.report as Record<string, unknown>).id);

  // The reporter sees their own reports.
  const mine = await call("/v1/community/reports", { cookie: reporter.cookie });
  assert.equal(mine.status, 200);
  assert.equal((mine.body.reports as unknown[]).length, 1);

  // Non-admins cannot see the queue or act on it.
  const peeking = await call("/v1/community/moderation/queue", { cookie: reporter.cookie });
  assert.equal(peeking.status, 403);
  const acting = await call(`/v1/community/moderation/reports/${reportId}/act`, {
    cookie: reporter.cookie,
    body: { action: "hide", reason: "Not allowed." },
  });
  assert.equal(acting.status, 403);
  const anonQueue = await call("/v1/community/moderation/queue");
  assert.equal(anonQueue.status, 401);

  // The queue shows both open reports with the target text and status.
  const queue = await call("/v1/community/moderation/queue?status=open", { cookie: admin.cookie });
  assert.equal(queue.status, 200);
  const queueBody = queue.body.queue as Record<string, unknown>;
  const reports = queueBody.reports as Record<string, unknown>[];
  assert.equal(reports.length, 2);
  const heldReview = reports.find((row) => row.id === reportId);
  assert.ok(heldReview);
  assert.equal((heldReview.target as Record<string, unknown>).status, "visible");
  assert.match(String((heldReview.target as Record<string, unknown>).body), /kept me reading/);

  // A moderation action needs a reason.
  const noReason = await call(`/v1/community/moderation/reports/${reportId}/act`, {
    cookie: admin.cookie,
    body: { action: "hide", reason: "" },
  });
  assert.equal(noReason.status, 400);
  const badAction = await call(`/v1/community/moderation/reports/${reportId}/act`, {
    cookie: admin.cookie,
    body: { action: "delete", reason: "No such action." },
  });
  assert.equal(badAction.status, 400);

  // Hide with a reason.
  const hide = await call(`/v1/community/moderation/reports/${reportId}/act`, {
    cookie: admin.cookie,
    body: { action: "hide", reason: "Contains an advert for another shop." },
  });
  assert.equal(hide.status, 200, JSON.stringify(hide.body));
  const hidden = hide.body.moderation as Record<string, unknown>;
  assert.equal(hidden.previous_status, "visible");
  assert.equal(hidden.new_status, "hidden");
  assert.ok(hidden.audit_id);

  const afterHide = await call("/v1/community/reviews?book=b1");
  assert.equal(afterHide.body.rating_count, 0, "a hidden review is not public");
  assert.equal((afterHide.body.reviews as unknown[]).length, 0);

  // The review author was told why it was hidden.
  const notice = await call("/v1/notifications", { cookie: reader.cookie });
  assert.equal(notice.status, 200);
  assert.match(JSON.stringify(notice.body), /Your review was hidden/);
  assert.match(JSON.stringify(notice.body), /Contains an advert for another shop/);

  // A handled report cannot be handled twice.
  const again = await call(`/v1/community/moderation/reports/${reportId}/act`, {
    cookie: admin.cookie,
    body: { action: "restore", reason: "Try again." },
  });
  assert.equal(again.status, 409);

  // A fresh report lets the admin restore the review.
  const secondReport = await call("/v1/community/reports", {
    cookie: reporter.cookie,
    body: { target_type: "review", target_id: reviewId, reason: "other", detail: "Please check this again." },
  });
  assert.equal(secondReport.status, 200);
  const secondId = String((secondReport.body.report as Record<string, unknown>).id);
  assert.notEqual(secondId, reportId);
  const restore = await call(`/v1/community/moderation/reports/${secondId}/act`, {
    cookie: admin.cookie,
    body: { action: "restore", reason: "Checked, and it is fine to show." },
  });
  assert.equal(restore.status, 200, JSON.stringify(restore.body));
  assert.equal((restore.body.moderation as Record<string, unknown>).new_status, "visible");

  const afterRestore = await call("/v1/community/reviews?book=b1");
  assert.equal(afterRestore.body.rating_count, 1);

  // Then remove it, with the reason recorded.
  const thirdReport = await call("/v1/community/reports", {
    cookie: reporter.cookie,
    body: { target_type: "review", target_id: reviewId, reason: "spam" },
  });
  const thirdId = String((thirdReport.body.report as Record<string, unknown>).id);
  const remove = await call(`/v1/community/moderation/reports/${thirdId}/act`, {
    cookie: admin.cookie,
    body: { action: "remove", reason: "Repeated spam after a warning." },
  });
  assert.equal(remove.status, 200, JSON.stringify(remove.body));
  assert.equal((remove.body.moderation as Record<string, unknown>).new_status, "removed");

  const afterRemove = await call("/v1/community/reviews?book=b1");
  assert.equal((afterRemove.body.reviews as unknown[]).length, 0);
  // A removed review cannot be edited back into view by its author.
  const edit = await call("/v1/community/reviews", {
    cookie: reader.cookie,
    body: { book_id: "b1", rating: 5, body: `${REVIEW} Trying to bring it back.` },
  });
  assert.equal(edit.status, 409);

  // Moderation on the comment: hide and restore.
  const hideComment = await call(`/v1/community/moderation/reports/${commentReportId}/act`, {
    cookie: admin.cookie,
    body: { action: "hide", reason: "Targets another reader." },
  });
  assert.equal(hideComment.status, 200, JSON.stringify(hideComment.body));
  assert.equal((hideComment.body.moderation as Record<string, unknown>).new_status, "hidden");

  const commentsHidden = await call(`/v1/community/reviews/${reviewId}/comments`);
  assert.equal(commentsHidden.status, 200);
  assert.equal((commentsHidden.body.comments as unknown[]).length, 0);

  const commentAgain = await call("/v1/community/reports", {
    cookie: reader.cookie,
    body: { target_type: "comment", target_id: commentId, reason: "other" },
  });
  assert.equal(commentAgain.status, 200);
  const commentReportTwo = String((commentAgain.body.report as Record<string, unknown>).id);
  const restoreComment = await call(`/v1/community/moderation/reports/${commentReportTwo}/act`, {
    cookie: admin.cookie,
    body: { action: "restore", reason: "Re-read in context, it is fine." },
  });
  assert.equal(restoreComment.status, 200);
  const commentsBack = await call(`/v1/community/reviews/${reviewId}/comments`);
  assert.equal((commentsBack.body.comments as unknown[]).length, 1);

  // Every action wrote an audit row with the reason and the before/after status.
  const audit = await call("/v1/community/moderation/audit", { cookie: admin.cookie });
  assert.equal(audit.status, 200, JSON.stringify(audit.body));
  const entries = audit.body.entries as Record<string, unknown>[];
  const actions = entries.map((entry) => entry.action);
  for (const wanted of ["community_hide", "community_restore", "community_remove"]) {
    assert.ok(actions.includes(wanted), `audit has ${wanted}`);
  }
  const removal = entries.find(
    (entry) => entry.action === "community_remove" && entry.target === reviewId,
  );
  assert.ok(removal);
  const detail = removal.detail as Record<string, unknown>;
  assert.equal(detail.reason, "Repeated spam after a warning.");
  assert.equal(detail.previous_status, "visible");
  assert.equal(detail.new_status, "removed");
  assert.equal(detail.report_id, thirdId);
  assert.equal(removal.actor_id, admin.userId);

  const auditRows = await pg.query(
    "select action, target, detail from pagefold_admin_audit where action like 'community_%' order by id",
  );
  assert.equal(auditRows.rows.length, entries.length);
  assert.ok(auditRows.rows.length >= 4);

  // The audit list is admin only.
  const auditDenied = await call("/v1/community/moderation/audit", { cookie: reporter.cookie });
  assert.equal(auditDenied.status, 403);
  void author;
});

test("copyright and abuse reports work signed out, need a contact, and reach the moderation queue", async () => {
  const admin = await accountFor("admin@example.com", "Password123!", undefined, true);
  const reader = await accountFor("reader@example.com", "Password123!");
  const { author } = await seedAuthor();
  await acceptRules(reader.cookie);

  const noContact = await call("/v1/community/reports", {
    body: { target_type: "copyright", target_id: "b1", detail: "This copies my book chapter word for word." },
  });
  assert.equal(noContact.status, 400);

  const shortDetail = await call("/v1/community/reports", {
    body: { target_type: "abuse", contact: "owner@example.com", detail: "short" },
  });
  assert.equal(shortDetail.status, 400);

  const copyright = await call("/v1/community/reports", {
    body: {
      target_type: "copyright",
      target_id: "b1",
      detail: "Book b1 copies chapter two of my published novel word for word.",
      contact: "rights-owner@example.com",
    },
  });
  assert.equal(copyright.status, 200, JSON.stringify(copyright.body));
  const reportId = String((copyright.body.report as Record<string, unknown>).id);
  assert.equal((copyright.body.report as Record<string, unknown>).status, "open");

  const abuse = await call("/v1/community/reports", {
    cookie: reader.cookie,
    body: {
      target_type: "abuse",
      target_id: "b1",
      detail: "The book description contains a threat against a named person.",
      contact: "reader@example.com",
    },
  });
  assert.equal(abuse.status, 200, JSON.stringify(abuse.body));

  const queue = await call("/v1/community/moderation/queue?status=open", { cookie: admin.cookie });
  assert.equal(queue.status, 200);
  const reports = (queue.body.queue as Record<string, unknown>).reports as Record<string, unknown>[];
  const held = reports.find((row) => row.id === reportId);
  assert.ok(held);
  assert.equal(held.target_type, "copyright");
  assert.equal(held.contact, "rights-owner@example.com");
  assert.match(String(held.detail), /copies chapter two/);
  assert.equal(held.target, null, "a copyright report points at no single post");

  // A copyright report has no post to hide or remove; it can only be dismissed as handled.
  const cannotHide = await call(`/v1/community/moderation/reports/${reportId}/act`, {
    cookie: admin.cookie,
    body: { action: "hide", reason: "No post to hide." },
  });
  assert.equal(cannotHide.status, 400);

  const dismissed = await call(`/v1/community/moderation/reports/${reportId}/act`, {
    cookie: admin.cookie,
    body: { action: "dismiss", reason: "Forwarded to rights@pagefold.app and handled by email." },
  });
  assert.equal(dismissed.status, 200, JSON.stringify(dismissed.body));
  assert.equal((dismissed.body.moderation as Record<string, unknown>).resolution, "dismiss: Forwarded to rights@pagefold.app and handled by email.");

  const closed = await call("/v1/community/moderation/queue?status=actioned", { cookie: admin.cookie });
  assert.equal(closed.status, 200);
  assert.ok((closed.body.queue as Record<string, unknown>).status === "actioned");
  const dismissedQueue = await call("/v1/community/moderation/queue?status=dismissed", { cookie: admin.cookie });
  const dismissedReports = (dismissedQueue.body.queue as Record<string, unknown>).reports as Record<string, unknown>[];
  assert.ok(dismissedReports.some((row) => row.id === reportId && row.status === "dismissed"));

  const audit = await call("/v1/community/moderation/audit", { cookie: admin.cookie });
  const entries = audit.body.entries as Record<string, unknown>[];
  const dismissEntry = entries.find(
    (entry) =>
      entry.action === "community_dismiss" &&
      (entry.detail as Record<string, unknown>).report_id === reportId,
  );
  assert.ok(dismissEntry, "the dismiss is in the moderation audit");
  assert.equal(dismissEntry.target, "b1", "the audit names the reported book");
  assert.equal((dismissEntry.detail as Record<string, unknown>).target_type, "copyright");
  assert.equal((dismissEntry.detail as Record<string, unknown>).reason, "Forwarded to rights@pagefold.app and handled by email.");
  void author;
});
