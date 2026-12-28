// P5 community, part 2: author updates and the follower feed, reading list
// and book club permissions with private-by-default privacy, consent and spam
// limits, and blocks that hide content for the reader who set them.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";
import { applyMigrations } from "./schema.ts";

const appRole = "lumcroft_app";
let pg: PGlite;
let db: Db;
let ipCounter = 40;

function nextIp(): string {
  ipCounter += 1;
  return `192.0.2.${String(ipCounter % 240 + 1)}`;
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

async function acceptRules(cookie: string): Promise<void> {
  const state = await call("/v1/community/consent", { cookie });
  assert.equal(state.status, 200);
  const version = String((state.body.consent as Record<string, unknown>).version);
  const accepted = await call("/v1/community/consent", { cookie, body: { version } });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
}

const LONG_DESCRIPTION =
  "A complete description for the community tests, with enough words to pass the discovery length check and tell readers what the book is about from the stored listing itself.";

async function insertBook(id: string, publisherId: string, status = "approved", title = `Book ${id}`): Promise<void> {
  await pg.query(
    `insert into pagefold_publisher_books
       (id, publisher_id, title, author, description, language, categories, tags,
        cover_type, cover_data, format, file_name, file_size, file_sha256, file_data,
        document_json, preview_json, word_count, price_pence, status, validation_status,
        published_at)
     values ($1, $2, $3, 'Ada Writer', $4, 'en', ARRAY['Fantasy'], ARRAY['community'],
             'image/png', 'QUJD', 'epub', 'book.epub', 8, 'hash', 'UEsDBA==',
             '{}'::jsonb, '{}'::jsonb, 20000, 499, $5, 'passed', now())`,
    [id, publisherId, title, LONG_DESCRIPTION, status],
  );
}

async function seedAuthors(): Promise<{ author: { cookie: string; userId: string }; unapproved: { cookie: string; userId: string } }> {
  const author = await accountFor("author@example.com", "Password123!", "publisher");
  await pg.query(
    "insert into pagefold_author_profiles (id, user_id, slug, display_name, status) values ('a1', $1, 'ada-writer', 'Ada Writer', 'active')",
    [author.userId],
  );
  await pg.query("insert into pagefold_works (id, author_id, slug, title) values ('w1', 'a1', 'lantern-book', 'Lantern Book')");
  for (const id of ["b1", "b2", "b3", "b4"]) {
    await insertBook(id, author.userId);
  }
  await pg.query("update pagefold_publisher_books set work_id = 'w1' where id in ('b1', 'b2', 'b3', 'b4')");
  await insertBook("b_draft", author.userId, "draft", "Draft Book");

  // An author profile that has no approved book yet is not an approved author.
  const unapproved = await accountFor("newbie@example.com", "Password123!", "publisher");
  await pg.query(
    "insert into pagefold_author_profiles (id, user_id, slug, display_name, status) values ('a2', $1, 'new-voice', 'New Voice', 'active')",
    [unapproved.userId],
  );
  return { author, unapproved };
}

test("author updates: only approved authors, followers see them, hidden updates leave the public page and feed", async () => {
  const { author, unapproved } = await seedAuthors();
  const reader = await accountFor("reader@example.com", "Password123!");
  const other = await accountFor("other@example.com", "Password123!");
  const admin = await accountFor("admin@example.com", "Password123!", undefined, true);
  for (const account of [author, unapproved, reader, other, admin]) {
    await acceptRules(account.cookie);
  }

  const empty = await call("/v1/community/authors/ada-writer/updates");
  assert.equal(empty.status, 200);
  const emptyBody = empty.body.updates as Record<string, unknown>;
  assert.deepEqual(emptyBody.posts, []);
  assert.equal(emptyBody.can_post, false);
  assert.equal(emptyBody.is_owner, false);
  assert.equal(emptyBody.followers, 0);

  // A reader with no author profile cannot post.
  const asReader = await call("/v1/community/authors/updates", {
    cookie: reader.cookie,
    body: { body: "I would like to post an update." },
  });
  assert.equal(asReader.status, 403);
  assert.match(String(asReader.body.error), /Only approved authors/);

  // An active author profile without an approved book cannot post either.
  const asUnapproved = await call("/v1/community/authors/updates", {
    cookie: unapproved.cookie,
    body: { body: "My first book is not approved yet." },
  });
  assert.equal(asUnapproved.status, 403);

  // Consent is checked before posting, even for authors.
  const fresh = await accountFor("fresh@example.com", "Password123!", "publisher");
  await pg.query(
    "insert into pagefold_author_profiles (id, user_id, slug, display_name, status) values ('a3', $1, 'fresh-author', 'Fresh Author', 'active')",
    [fresh.userId],
  );
  await insertBook("b5", fresh.userId);
  const noConsent = await call("/v1/community/authors/updates", {
    cookie: fresh.cookie,
    body: { body: "Posting before reading the rules." },
  });
  assert.equal(noConsent.status, 403);
  assert.equal(noConsent.body.needs_consent, true);

  // Length limits: empty and over 500 are refused, 500 is accepted.
  const blank = await call("/v1/community/authors/updates", { cookie: author.cookie, body: { body: "  " } });
  assert.equal(blank.status, 400);
  const tooLong = await call("/v1/community/authors/updates", {
    cookie: author.cookie,
    body: { body: "x".repeat(501) },
  });
  assert.equal(tooLong.status, 400);

  const first = await call("/v1/community/authors/updates", {
    cookie: author.cookie,
    body: { body: "Chapter twelve is finished. A new Lantern book arrives in spring." },
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const firstPost = first.body.update as Record<string, unknown>;
  assert.equal(firstPost.status, "visible");
  assert.equal(firstPost.author_slug, "ada-writer");

  const publicList = await call("/v1/community/authors/ada-writer/updates");
  assert.equal(publicList.status, 200);
  const publicBody = publicList.body.updates as Record<string, unknown>;
  const posts = publicBody.posts as Record<string, unknown>[];
  assert.equal(posts.length, 1);
  assert.match(String(posts[0]?.body), /Chapter twelve is finished/);

  const asOwner = await call("/v1/community/authors/ada-writer/updates", { cookie: author.cookie });
  assert.equal((asOwner.body.updates as Record<string, unknown>).is_owner, true);
  assert.equal((asOwner.body.updates as Record<string, unknown>).can_post, true);

  const missing = await call("/v1/community/authors/nobody/updates");
  assert.equal(missing.status, 404);

  // Follow and unfollow, with the feed showing followed authors only.
  const follow = await call("/v1/community/follows", {
    cookie: reader.cookie,
    body: { slug: "ada-writer", follow: true },
  });
  assert.equal(follow.status, 200, JSON.stringify(follow.body));
  const followBody = follow.body.follow as Record<string, unknown>;
  assert.equal(followBody.following, true);
  assert.equal(followBody.followers, 1);

  const selfFollow = await call("/v1/community/follows", {
    cookie: author.cookie,
    body: { slug: "ada-writer", follow: true },
  });
  assert.equal(selfFollow.status, 400);

  const followList = await call("/v1/community/follows", { cookie: reader.cookie });
  assert.equal(followList.status, 200);
  assert.equal((followList.body.following as unknown[]).length, 1);

  const state = await call("/v1/community/authors/ada-writer/follow", { cookie: reader.cookie });
  assert.equal(state.status, 200);
  assert.equal((state.body.follow as Record<string, unknown>).following, true);
  assert.equal((state.body.follow as Record<string, unknown>).followers, 1);

  const second = await call("/v1/community/authors/updates", {
    cookie: author.cookie,
    body: { body: "A signed edition is on its way to the shop next month." },
  });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  const secondId = String((second.body.update as Record<string, unknown>).id);

  const feed = await call("/v1/community/feed", { cookie: reader.cookie });
  assert.equal(feed.status, 200);
  const feedBody = feed.body.feed as Record<string, unknown>;
  assert.equal(feedBody.following_count, 1);
  assert.equal((feedBody.posts as unknown[]).length, 2);

  const otherFeed = await call("/v1/community/feed", { cookie: other.cookie });
  assert.equal(otherFeed.status, 200);
  assert.equal(((otherFeed.body.feed as Record<string, unknown>).posts as unknown[]).length, 0);

  const anonFeed = await call("/v1/community/feed");
  assert.equal(anonFeed.status, 401);

  // Followers are told about a new update through the notification outbox;
  // a reader who does not follow the author is not told.
  const told = await call("/v1/notifications", { cookie: reader.cookie });
  assert.equal(told.status, 200);
  assert.match(JSON.stringify(told.body), /Ada Writer posted an update/);
  const notTold = await call("/v1/notifications", { cookie: other.cookie });
  assert.equal(notTold.status, 200);
  assert.doesNotMatch(JSON.stringify(notTold.body), /Ada Writer posted an update/);

  // Unfollowing removes the feed.
  const unfollow = await call("/v1/community/follows", {
    cookie: reader.cookie,
    body: { slug: "ada-writer", follow: false },
  });
  assert.equal(unfollow.status, 200);
  assert.equal((unfollow.body.follow as Record<string, unknown>).following, false);
  const emptyFeed = await call("/v1/community/feed", { cookie: reader.cookie });
  assert.equal(((emptyFeed.body.feed as Record<string, unknown>).posts as unknown[]).length, 0);
  // Follow again for the moderation part below.
  await call("/v1/community/follows", { cookie: reader.cookie, body: { slug: "ada-writer", follow: true } });

  // Report and hide an update: it leaves the public page and the feed, and
  // the author still sees it in their own list.
  const report = await call("/v1/community/reports", {
    cookie: other.cookie,
    body: { target_type: "author_update", target_id: secondId, reason: "spam", detail: "Looks like an advert." },
  });
  assert.equal(report.status, 200, JSON.stringify(report.body));
  const reportId = String((report.body.report as Record<string, unknown>).id);

  const queue = await call("/v1/community/moderation/queue?status=open", { cookie: admin.cookie });
  const held = (queue.body.queue as Record<string, unknown>).reports as Record<string, unknown>[];
  const row = held.find((item) => item.id === reportId);
  assert.ok(row);
  assert.equal((row.target as Record<string, unknown>).status, "visible");

  const hide = await call(`/v1/community/moderation/reports/${reportId}/act`, {
    cookie: admin.cookie,
    body: { action: "hide", reason: "Reads as an advertisement for another shop." },
  });
  assert.equal(hide.status, 200, JSON.stringify(hide.body));
  assert.equal((hide.body.moderation as Record<string, unknown>).new_status, "hidden");

  const publicAfter = await call("/v1/community/authors/ada-writer/updates");
  const publicPosts = (publicAfter.body.updates as Record<string, unknown>).posts as Record<string, unknown>[];
  assert.equal(publicPosts.length, 1, "the hidden update is gone from the public page");
  assert.ok(publicPosts.every((post) => post.id !== secondId));

  const feedAfter = await call("/v1/community/feed", { cookie: reader.cookie });
  const feedPosts = (feedAfter.body.feed as Record<string, unknown>).posts as Record<string, unknown>[];
  assert.ok(feedPosts.every((post) => post.id !== secondId), "the hidden update is gone from the feed");

  const mine = await call("/v1/community/authors/updates", { cookie: author.cookie });
  const minePosts = (mine.body.updates as Record<string, unknown>).posts as Record<string, unknown>[];
  const hiddenOwn = minePosts.find((post) => post.id === secondId);
  assert.equal(hiddenOwn?.status, "hidden", "the author still sees the hidden update with its status");

  const audit = await call("/v1/community/moderation/audit", { cookie: admin.cookie });
  const entries = audit.body.entries as Record<string, unknown>[];
  assert.ok(
    entries.some(
      (entry) =>
        entry.action === "community_hide" &&
        entry.target === secondId &&
        (entry.detail as Record<string, unknown>).target_type === "author_update",
    ),
  );

  // A second report lets the admin restore it.
  const reportAgain = await call("/v1/community/reports", {
    cookie: other.cookie,
    body: { target_type: "author_update", target_id: secondId, reason: "other" },
  });
  const restoreId = String((reportAgain.body.report as Record<string, unknown>).id);
  const restore = await call(`/v1/community/moderation/reports/${restoreId}/act`, {
    cookie: admin.cookie,
    body: { action: "restore", reason: "Read it again, it is a normal update." },
  });
  assert.equal(restore.status, 200);
  const publicBack = await call("/v1/community/authors/ada-writer/updates");
  assert.equal(((publicBack.body.updates as Record<string, unknown>).posts as unknown[]).length, 2);

  // Only the owner deletes their update.
  const notMine = await call(`/v1/community/authors/updates/${secondId}`, {
    method: "DELETE",
    cookie: reader.cookie,
  });
  assert.equal(notMine.status, 404);
  const removed = await call(`/v1/community/authors/updates/${secondId}`, {
    method: "DELETE",
    cookie: author.cookie,
  });
  assert.equal(removed.status, 200);
  assert.equal((removed.body.removed as Record<string, unknown>).removed, true);
  const publicEnd = await call("/v1/community/authors/ada-writer/updates");
  assert.equal(((publicEnd.body.updates as Record<string, unknown>).posts as unknown[]).length, 1);
});

test("reading lists are private by default, public only by the owner's choice, and shared by link", async () => {
  await seedAuthors();
  const owner = await accountFor("owner@example.com", "Password123!");
  const other = await accountFor("other@example.com", "Password123!");

  const created = await call("/v1/community/lists", {
    cookie: owner.cookie,
    body: { title: "Cozy fantasy", description: "Rainy day reads." },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const list = created.body.list as Record<string, unknown>;
  const listId = String(list.id);
  const listSlug = String(list.slug);
  assert.equal(list.is_public, false, "a new list is private by default");
  assert.equal(list.share_url, null, "a private list has no share link");
  assert.equal(listSlug, "cozy-fantasy");
  assert.equal(list.items_count, 0);

  // The privacy default is the table default too.
  const stored = await pg.query("select is_public from pagefold_reading_lists where id = $1", [listId]);
  assert.equal((stored.rows[0] as { is_public: boolean }).is_public, false);

  // Adding books: only the owner, only approved books.
  const added = await call(`/v1/community/lists/${listId}/books`, {
    cookie: owner.cookie,
    body: { book_id: "b1", add: true, note: "Start here." },
  });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.equal((added.body.item as Record<string, unknown>).items_count, 1);
  assert.equal((added.body.item as Record<string, unknown>).added, true);

  const draft = await call(`/v1/community/lists/${listId}/books`, {
    cookie: owner.cookie,
    body: { book_id: "b_draft", add: true },
  });
  assert.equal(draft.status, 404);

  const intrude = await call(`/v1/community/lists/${listId}/books`, {
    cookie: other.cookie,
    body: { book_id: "b2", add: true },
  });
  assert.equal(intrude.status, 404);

  // A private list is not readable by others or by signed-out visitors.
  const anon = await call(`/v1/community/lists/shared/${listSlug}`);
  assert.equal(anon.status, 404);
  const byOther = await call(`/v1/community/lists/shared/${listSlug}`, { cookie: other.cookie });
  assert.equal(byOther.status, 404);
  const byOwner = await call(`/v1/community/lists/shared/${listSlug}`, { cookie: owner.cookie });
  assert.equal(byOwner.status, 200);
  const ownerView = byOwner.body.list as Record<string, unknown>;
  assert.equal(ownerView.is_public, false);
  assert.equal(ownerView.is_owner, true);
  assert.equal((ownerView.items as unknown[]).length, 1);

  // Another reader cannot edit or delete someone else's list.
  const editByOther = await call("/v1/community/lists", {
    cookie: other.cookie,
    body: { id: listId, title: "Hijacked", public: true },
  });
  assert.equal(editByOther.status, 404);
  const deleteByOther = await call(`/v1/community/lists/${listId}`, {
    method: "DELETE",
    cookie: other.cookie,
  });
  assert.equal(deleteByOther.status, 404);
  const otherLists = await call("/v1/community/lists", { cookie: other.cookie });
  assert.deepEqual(otherLists.body.lists, []);

  // A reader profile is private until its owner makes it public.
  const profileBefore = await call("/v1/community/profile", { cookie: owner.cookie });
  assert.equal((profileBefore.body.profile as Record<string, unknown>).is_public, false);
  const saved = await call("/v1/community/profile", {
    cookie: owner.cookie,
    body: { display_name: "Rae Reader", bio: "I read on the train.", slug: "rae", public: false },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((saved.body.profile as Record<string, unknown>).slug, "rae");
  assert.equal((saved.body.profile as Record<string, unknown>).is_public, false);
  const hiddenProfile = await call("/v1/community/profiles/rae");
  assert.equal(hiddenProfile.status, 404);
  const selfProfile = await call("/v1/community/profiles/rae", { cookie: owner.cookie });
  assert.equal(selfProfile.status, 200);

  // The owner makes the list public: now the link works signed out.
  const shared = await call("/v1/community/lists", {
    cookie: owner.cookie,
    body: { id: listId, title: "Cozy fantasy", description: "Rainy day reads.", public: true },
  });
  assert.equal(shared.status, 200, JSON.stringify(shared.body));
  const sharedList = shared.body.list as Record<string, unknown>;
  assert.equal(sharedList.is_public, true);
  assert.equal(sharedList.share_url, `/community.html?list=${listSlug}`);

  const publicView = await call(`/v1/community/lists/shared/${listSlug}`);
  assert.equal(publicView.status, 200, JSON.stringify(publicView.body));
  const held = publicView.body.list as Record<string, unknown>;
  assert.equal(held.is_public, true);
  assert.equal(held.is_owner, false);
  assert.equal(held.owner_name, "A Lumcroft reader", "a private reader profile is not named");
  const items = held.items as Record<string, unknown>[];
  assert.equal(items.length, 1);
  assert.equal(items[0]?.title, "Book b1");
  assert.equal(items[0]?.note, "Start here.");
  assert.equal(items[0]?.id, "b1");
  assert.equal(items[0]?.work_slug, "lantern-book");

  // When the reader makes their profile public, the list shows their name.
  const publicProfile = await call("/v1/community/profile", {
    cookie: owner.cookie,
    body: { display_name: "Rae Reader", bio: "I read on the train.", slug: "rae", public: true },
  });
  assert.equal((publicProfile.body.profile as Record<string, unknown>).is_public, true);
  const shownProfile = await call("/v1/community/profiles/rae");
  assert.equal(shownProfile.status, 200);
  assert.equal((shownProfile.body.profile as Record<string, unknown>).display_name, "Rae Reader");
  const publicAgain = await call(`/v1/community/lists/shared/${listSlug}`);
  assert.equal((publicAgain.body.list as Record<string, unknown>).owner_name, "Rae Reader");

  // A list with the same title gets its own slug and keeps the first link valid.
  const twin = await call("/v1/community/lists", {
    cookie: other.cookie,
    body: { title: "Cozy fantasy" },
  });
  assert.equal(twin.status, 200);
  assert.equal((twin.body.list as Record<string, unknown>).slug, "cozy-fantasy-2");

  // Remove the book, then delete the list.
  const removedItem = await call(`/v1/community/lists/${listId}/books`, {
    cookie: owner.cookie,
    body: { book_id: "b1", add: false },
  });
  assert.equal(removedItem.status, 200);
  assert.equal((removedItem.body.item as Record<string, unknown>).items_count, 0);
  assert.equal((removedItem.body.item as Record<string, unknown>).added, false);

  const deleted = await call(`/v1/community/lists/${listId}`, { method: "DELETE", cookie: owner.cookie });
  assert.equal(deleted.status, 200);
  assert.equal((deleted.body.removed as Record<string, unknown>).removed, true);
  const gone = await call(`/v1/community/lists/shared/${listSlug}`);
  assert.equal(gone.status, 404);
  const ownerLists = await call("/v1/community/lists", { cookie: owner.cookie });
  assert.deepEqual(ownerLists.body.lists, []);

  const noTitle = await call("/v1/community/lists", { cookie: owner.cookie, body: { title: " " } });
  assert.equal(noTitle.status, 400);
});

test("book clubs: private by default with a join code, public by choice, members join and leave", async () => {
  await seedAuthors();
  const owner = await accountFor("owner@example.com", "Password123!");
  const member = await accountFor("member@example.com", "Password123!");
  const guest = await accountFor("guest@example.com", "Password123!");

  const noName = await call("/v1/community/clubs", { cookie: owner.cookie, body: { name: " " } });
  assert.equal(noName.status, 400);
  const draftBook = await call("/v1/community/clubs", {
    cookie: owner.cookie,
    body: { name: "Draft Club", current_book_id: "b_draft" },
  });
  assert.equal(draftBook.status, 404);

  const created = await call("/v1/community/clubs", {
    cookie: owner.cookie,
    body: { name: "Friday Club", description: "One book a month, tea included.", current_book_id: "b1" },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const club = created.body.club as Record<string, unknown>;
  const clubId = String(club.id);
  const clubSlug = String(club.slug);
  const joinCode = String(club.join_code);
  assert.equal(club.is_public, false, "a new club is private by default");
  assert.equal(club.is_owner, true);
  assert.equal(club.is_member, true);
  assert.equal(club.members_count, 1);
  assert.match(joinCode, /^[0-9A-F]{8}$/);
  assert.equal(club.share_url, `/community.html?club=${clubSlug}`);
  assert.equal((club.current_book as Record<string, unknown>).id, "b1");

  const stored = await pg.query("select is_public from pagefold_book_clubs where id = $1", [clubId]);
  assert.equal((stored.rows[0] as { is_public: boolean }).is_public, false);

  // A private club is invisible to signed-out visitors and non-members.
  assert.equal((await call(`/v1/community/clubs/shared/${clubSlug}`)).status, 404);
  assert.equal((await call(`/v1/community/clubs/shared/${clubSlug}`, { cookie: member.cookie })).status, 404);
  assert.equal((await call(`/v1/community/clubs/shared/${clubSlug}`, { cookie: guest.cookie })).status, 404);

  // Joining a private club needs the join code.
  const noCode = await call(`/v1/community/clubs/shared/${clubSlug}/join`, {
    cookie: member.cookie,
    body: { code: "" },
  });
  assert.equal(noCode.status, 403);
  const wrongCode = await call(`/v1/community/clubs/shared/${clubSlug}/join`, {
    cookie: member.cookie,
    body: { code: "WRONG123" },
  });
  assert.equal(wrongCode.status, 403);
  const anonJoin = await call(`/v1/community/clubs/shared/${clubSlug}/join`, { body: { code: joinCode } });
  assert.equal(anonJoin.status, 401);

  const joined = await call(`/v1/community/clubs/shared/${clubSlug}/join`, {
    cookie: member.cookie,
    body: { code: joinCode.toLowerCase() },
  });
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  const joinedClub = joined.body.club as Record<string, unknown>;
  assert.equal(joinedClub.is_member, true);
  assert.equal(joinedClub.members_count, 2);
  assert.equal(joinedClub.join_code, joinCode, "a member sees the join code to invite others");

  const joinedAgain = await call(`/v1/community/clubs/shared/${clubSlug}/join`, {
    cookie: member.cookie,
    body: { code: "anything" },
  });
  assert.equal(joinedAgain.status, 200);
  assert.equal((joinedAgain.body.club as Record<string, unknown>).members_count, 2, "joining twice is harmless");

  const memberView = await call(`/v1/community/clubs/shared/${clubSlug}`, { cookie: member.cookie });
  assert.equal(memberView.status, 200);
  const memberClub = memberView.body.club as Record<string, unknown>;
  const members = memberClub.members as Record<string, unknown>[];
  assert.equal(members.length, 2);
  assert.equal(members[0]?.role, "owner");
  assert.equal(members[0]?.user_id, owner.userId);
  assert.equal(members[1]?.user_id, member.userId);

  // A non-member still cannot see the club, and cannot edit it.
  assert.equal((await call(`/v1/community/clubs/shared/${clubSlug}`, { cookie: guest.cookie })).status, 404);
  const hijack = await call("/v1/community/clubs", {
    cookie: member.cookie,
    body: { id: clubId, name: "Hijacked", public: true },
  });
  assert.equal(hijack.status, 404);

  // The owner makes the club public and sets a new current book.
  const madePublic = await call("/v1/community/clubs", {
    cookie: owner.cookie,
    body: { id: clubId, name: "Friday Club", description: "Open to every reader now.", public: true, current_book_id: "b2" },
  });
  assert.equal(madePublic.status, 200, JSON.stringify(madePublic.body));
  const publicClub = madePublic.body.club as Record<string, unknown>;
  assert.equal(publicClub.is_public, true);
  assert.equal((publicClub.current_book as Record<string, unknown>).id, "b2");

  const anonView = await call(`/v1/community/clubs/shared/${clubSlug}`);
  assert.equal(anonView.status, 200, JSON.stringify(anonView.body));
  const seen = anonView.body.club as Record<string, unknown>;
  assert.equal(seen.is_public, true);
  assert.equal(seen.is_member, false);
  assert.equal(seen.join_code, null, "a signed-out visitor never sees the join code");
  assert.equal((seen.members as Record<string, unknown>[]).length, 2);
  assert.equal((seen.members as Record<string, unknown>[])[0]?.display_name, "A Lumcroft reader");

  // Anyone signed in can join a public club without a code.
  const guestJoin = await call(`/v1/community/clubs/shared/${clubSlug}/join`, {
    cookie: guest.cookie,
    body: {},
  });
  assert.equal(guestJoin.status, 200, JSON.stringify(guestJoin.body));
  assert.equal((guestJoin.body.club as Record<string, unknown>).members_count, 3);

  // Public clubs list and personal club list.
  const overviewAnon = await call("/v1/community/clubs");
  assert.equal(overviewAnon.status, 200);
  const publicList = overviewAnon.body.clubs as Record<string, unknown>[];
  assert.equal(publicList.length, 1);
  assert.equal(publicList[0]?.slug, clubSlug);
  assert.equal(publicList[0]?.join_code, null);
  assert.deepEqual(overviewAnon.body.mine, []);

  const overviewGuest = await call("/v1/community/clubs", { cookie: guest.cookie });
  assert.equal((overviewGuest.body.mine as unknown[]).length, 1);
  const overviewOwner = await call("/v1/community/clubs", { cookie: owner.cookie });
  assert.equal((overviewOwner.body.mine as unknown[]).length, 1);

  // Members can leave; the owner cannot leave their own club.
  const leave = await call(`/v1/community/clubs/shared/${clubSlug}/leave`, { cookie: member.cookie, body: {} });
  assert.equal(leave.status, 200, JSON.stringify(leave.body));
  assert.equal((leave.body.left as Record<string, unknown>).left, true);
  const ownerLeave = await call(`/v1/community/clubs/shared/${clubSlug}/leave`, { cookie: owner.cookie, body: {} });
  assert.equal(ownerLeave.status, 400);
  const afterLeave = await call(`/v1/community/clubs/shared/${clubSlug}`, { cookie: member.cookie });
  assert.equal((afterLeave.body.club as Record<string, unknown>).members_count, 2);
  assert.equal((afterLeave.body.club as Record<string, unknown>).is_member, false);
});

test("spam limits: one account cannot flood reviews, comments or author updates", async () => {
  const { author } = await seedAuthors();
  const reader = await accountFor("reader@example.com", "Password123!");
  const other = await accountFor("other@example.com", "Password123!");
  for (const account of [author, reader, other]) {
    await acceptRules(account.cookie);
  }
  const review = "A real review with enough words to pass the twenty character limit.";

  // Reviews: three new reviews per ten minutes; editing an earlier review is
  // still allowed, and another account is not blocked.
  for (const book of ["b1", "b2", "b3"]) {
    const made = await call("/v1/community/reviews", {
      cookie: reader.cookie,
      body: { book_id: book, rating: 4, body: review },
    });
    assert.equal(made.status, 200, `review on ${book}`);
  }
  const fourth = await call("/v1/community/reviews", {
    cookie: reader.cookie,
    body: { book_id: "b4", rating: 4, body: review },
  });
  assert.equal(fourth.status, 429, JSON.stringify(fourth.body));
  assert.match(String(fourth.body.error), /too fast/i);

  const edit = await call("/v1/community/reviews", {
    cookie: reader.cookie,
    body: { book_id: "b1", rating: 5, body: `${review} Edited after a second read.` },
  });
  assert.equal(edit.status, 200, "editing your own review is not a new review");

  const otherReview = await call("/v1/community/reviews", {
    cookie: other.cookie,
    body: { book_id: "b4", rating: 5, body: review },
  });
  assert.equal(otherReview.status, 200, "the limit is per account, not global");
  const otherReviewId = String((otherReview.body.review as Record<string, unknown>).id);

  // Comments: ten per ten minutes.
  for (let index = 1; index <= 10; index += 1) {
    const comment = await call(`/v1/community/reviews/${otherReviewId}/comments`, {
      cookie: reader.cookie,
      body: { body: `Comment number ${String(index)} on this review.` },
    });
    assert.equal(comment.status, 200, `comment ${String(index)}`);
  }
  const eleventh = await call(`/v1/community/reviews/${otherReviewId}/comments`, {
    cookie: reader.cookie,
    body: { body: "Comment number eleven should be refused." },
  });
  assert.equal(eleventh.status, 429, JSON.stringify(eleventh.body));

  const firstFromOther = await call(`/v1/community/reviews/${otherReviewId}/comments`, {
    cookie: other.cookie,
    body: { body: "The other account can still comment." },
  });
  assert.equal(firstFromOther.status, 200, "another account has its own comment limit");

  // Author updates: five per hour.
  for (let index = 1; index <= 5; index += 1) {
    const post = await call("/v1/community/authors/updates", {
      cookie: author.cookie,
      body: { body: `Author update number ${String(index)} from the desk.` },
    });
    assert.equal(post.status, 200, `update ${String(index)}`);
  }
  const sixth = await call("/v1/community/authors/updates", {
    cookie: author.cookie,
    body: { body: "Author update number six should be refused." },
  });
  assert.equal(sixth.status, 429, JSON.stringify(sixth.body));
  assert.match(String(sixth.body.error), /too fast/i);

  // The proof lives in the rate limit table, per account and action.
  const tries = await pg.query("select bucket, used from auth_tries order by bucket");
  const buckets = new Map(
    (tries.rows as { bucket: string; used: number }[]).map((row) => [row.bucket, row.used]),
  );
  // A refused request rolls back its own counter hit, so the bucket holds the
  // number of allowed posts: the next try still meets the same limit.
  assert.equal(buckets.get(`review:${reader.userId}`), 3, "three reviews allowed in the window");
  assert.equal(buckets.get(`comment:${reader.userId}`), 10);
  assert.equal(buckets.get(`author_post:${author.userId}`), 5);
});

test("blocks hide a blocked reader's reviews and comments from the reader who blocked them", async () => {
  await seedAuthors();
  const reviewer = await accountFor("reviewer@example.com", "Password123!");
  const commenter = await accountFor("commenter@example.com", "Password123!");
  const blocker = await accountFor("blocker@example.com", "Password123!");
  for (const account of [reviewer, commenter, blocker]) {
    await acceptRules(account.cookie);
  }

  const made = await call("/v1/community/reviews", {
    cookie: reviewer.cookie,
    body: { book_id: "b1", rating: 4, body: "A thoughtful review by a reader who will be blocked." },
  });
  assert.equal(made.status, 200);
  const reviewId = String((made.body.review as Record<string, unknown>).id);

  for (const [cookie, text] of [
    [commenter.cookie, "A comment from the commenter."],
    [blocker.cookie, "A comment from the blocker."],
  ] as const) {
    const comment = await call(`/v1/community/reviews/${reviewId}/comments`, {
      cookie,
      body: { body: text },
    });
    assert.equal(comment.status, 200);
  }

  const before = await call(`/v1/community/reviews/${reviewId}/comments`, { cookie: blocker.cookie });
  assert.equal((before.body.comments as unknown[]).length, 2);

  const self = await call("/v1/community/blocks", {
    cookie: blocker.cookie,
    body: { user_id: blocker.userId, blocked: true },
  });
  assert.equal(self.status, 400);
  const missing = await call("/v1/community/blocks", {
    cookie: blocker.cookie,
    body: { user_id: "no_such_user", blocked: true },
  });
  assert.equal(missing.status, 404);

  const blockReviewer = await call("/v1/community/blocks", {
    cookie: blocker.cookie,
    body: { user_id: reviewer.userId, blocked: true },
  });
  assert.equal(blockReviewer.status, 200, JSON.stringify(blockReviewer.body));
  assert.equal((blockReviewer.body.block as Record<string, unknown>).blocked, true);

  // The review disappears for the blocker, but stays public for everyone else.
  const listBlocked = await call("/v1/community/reviews?book=b1", { cookie: blocker.cookie });
  assert.equal(listBlocked.status, 200);
  assert.equal((listBlocked.body.reviews as unknown[]).length, 0);
  assert.equal(listBlocked.body.rating_count, 0);
  const listAnon = await call("/v1/community/reviews?book=b1");
  assert.equal((listAnon.body.reviews as unknown[]).length, 1);
  const listReviewer = await call("/v1/community/reviews?book=b1", { cookie: reviewer.cookie });
  assert.equal((listReviewer.body.reviews as unknown[]).length, 1);

  // Blocking the commenter hides their comment for the blocker too.
  const blockCommenter = await call("/v1/community/blocks", {
    cookie: blocker.cookie,
    body: { user_id: commenter.userId, blocked: true },
  });
  assert.equal(blockCommenter.status, 200);
  const blockedComments = await call(`/v1/community/reviews/${reviewId}/comments`, { cookie: blocker.cookie });
  const left = blockedComments.body.comments as Record<string, unknown>[];
  assert.equal(left.length, 1);
  assert.equal(left[0]?.commenter_is_me, true);
  const anonComments = await call(`/v1/community/reviews/${reviewId}/comments`);
  assert.equal((anonComments.body.comments as unknown[]).length, 2, "blocks are personal, not global");

  const blockList = await call("/v1/community/blocks", { cookie: blocker.cookie });
  assert.equal(blockList.status, 200);
  assert.equal((blockList.body.blocks as unknown[]).length, 2);
  const blockAnon = await call("/v1/community/blocks");
  assert.equal(blockAnon.status, 401);

  // Unblocking restores the content for that reader.
  const unblock = await call("/v1/community/blocks", {
    cookie: blocker.cookie,
    body: { user_id: reviewer.userId, blocked: false },
  });
  assert.equal(unblock.status, 200);
  assert.equal((unblock.body.block as Record<string, unknown>).blocked, false);
  const listBack = await call("/v1/community/reviews?book=b1", { cookie: blocker.cookie });
  assert.equal((listBack.body.reviews as unknown[]).length, 1);
});

test("comments need consent and a visible review, and the review author is notified", async () => {
  await seedAuthors();
  const writer = await accountFor("writer@example.com", "Password123!");
  const reader = await accountFor("reader@example.com", "Password123!");
  const admin = await accountFor("admin@example.com", "Password123!", undefined, true);
  await acceptRules(writer.cookie);
  await acceptRules(reader.cookie);
  await acceptRules(admin.cookie);

  const review = await call("/v1/community/reviews", {
    cookie: writer.cookie,
    body: { book_id: "b1", rating: 5, body: "A lovely review that a reader will comment on below." },
  });
  const reviewId = String((review.body.review as Record<string, unknown>).id);

  const fresh = await accountFor("fresh@example.com", "Password123!");
  const noConsent = await call(`/v1/community/reviews/${reviewId}/comments`, {
    cookie: fresh.cookie,
    body: { body: "Commenting before accepting the rules." },
  });
  assert.equal(noConsent.status, 403);
  assert.equal(noConsent.body.needs_consent, true);

  const anon = await call(`/v1/community/reviews/${reviewId}/comments`, { body: { body: "No account." } });
  assert.equal(anon.status, 401);

  const empty = await call(`/v1/community/reviews/${reviewId}/comments`, {
    cookie: reader.cookie,
    body: { body: "  " },
  });
  assert.equal(empty.status, 400);
  const tooLong = await call(`/v1/community/reviews/${reviewId}/comments`, {
    cookie: reader.cookie,
    body: { body: "x".repeat(1001) },
  });
  assert.equal(tooLong.status, 400);

  const comment = await call(`/v1/community/reviews/${reviewId}/comments`, {
    cookie: reader.cookie,
    body: { body: "I felt the same about the ending." },
  });
  assert.equal(comment.status, 200, JSON.stringify(comment.body));
  const held = comment.body.comment as Record<string, unknown>;
  assert.equal(held.review_id, reviewId);
  assert.equal(held.commenter_is_me, true);

  const notes = await call("/v1/notifications", { cookie: writer.cookie });
  assert.equal(notes.status, 200);
  assert.match(JSON.stringify(notes.body), /New comment on your review/);

  // A hidden review takes no new comments.
  const report = await call("/v1/community/reports", {
    cookie: admin.cookie,
    body: { target_type: "review", target_id: reviewId, reason: "other", detail: "Check this review." },
  });
  const reportId = String((report.body.report as Record<string, unknown>).id);
  const hide = await call(`/v1/community/moderation/reports/${reportId}/act`, {
    cookie: admin.cookie,
    body: { action: "hide", reason: "Hidden while it is checked." },
  });
  assert.equal(hide.status, 200);
  const onHidden = await call(`/v1/community/reviews/${reviewId}/comments`, {
    cookie: reader.cookie,
    body: { body: "Comment on a hidden review." },
  });
  assert.equal(onHidden.status, 404);
});
