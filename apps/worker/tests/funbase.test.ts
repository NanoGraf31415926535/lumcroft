// Funbase: one fanbase per author, author posts, reader joins, comments with
// one level of replies and like/love reactions, strict moderation (verified
// email, word filter, link limit, rate limits per account and per IP, tighter
// limits for new accounts, review queue, reports, author bans, repeated ban
// lock, admin moderation) and in-app notifications.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
  return `198.51.100.${String((ipCounter % 200) + 1)}`;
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
    new Request(`https://funbase.test${path}`, {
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
  options: { role?: "reader" | "publisher"; admin?: boolean; verified?: boolean; old?: boolean } = {},
): Promise<{ cookie: string; userId: string }> {
  const ip = nextIp();
  const made = await call("/v1/auth/register", {
    body: { age_13: true, email, password: "Password123!", ...(options.role ? { role: options.role } : {}) },
    ip,
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  if (options.admin) {
    await pg.query(
      "update pagefold_users set is_admin = true, role = 'admin' where id = (select user_id from auth_credentials where email = $1)",
      [email],
    );
  }
  const signed = await call("/v1/auth/login", { body: { age_13: true, email, password: "Password123!" }, ip });
  assert.equal(signed.status, 200, JSON.stringify(signed.body));
  const me = await call("/v1/auth/me", { cookie: cookieOf(signed.response), ip });
  assert.equal(me.status, 200);
  const user = me.body.user as Record<string, unknown>;
  const userId = String(user.id);
  if (options.verified !== false) {
    await pg.query("update pagefold_users set email_verified_at = now() where id = $1", [userId]);
  }
  if (options.old !== false) {
    await pg.query("update pagefold_users set created_at = now() - interval '3 days' where id = $1", [userId]);
  }
  return { cookie: cookieOf(signed.response), userId };
}

async function authorFor(email: string, slug: string, name: string): Promise<{ cookie: string; userId: string }> {
  const author = await accountFor(email, { role: "publisher" });
  await pg.query(
    "insert into pagefold_author_profiles (id, user_id, slug, display_name, status) values ($1, $2, $3, $4, 'active')",
    [`au_${slug}`, author.userId, slug, name],
  );
  return author;
}

async function createFanbase(cookie: string, name: string, slug: string, description = ""): Promise<Record<string, unknown>> {
  const saved = await call("/v1/funbase/save", {
    cookie,
    body: { name, description, slug },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  return saved.body.fanbase as Record<string, unknown>;
}

async function createPost(cookie: string, title: string, body: string): Promise<Record<string, unknown>> {
  const saved = await call("/v1/funbase/posts", { cookie, body: { title, body } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  return saved.body.post as Record<string, unknown>;
}

async function comment(cookie: string, postId: string, body: string, extra: Record<string, unknown> = {}, ip?: string): Promise<Answer> {
  return await call(`/v1/funbase/posts/${postId}/comments`, { cookie, body: { body, ...extra }, ip });
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

// ---------------------------------------------------------------------------
// Slice 1: foundation
// ---------------------------------------------------------------------------

test("foundation: an author creates one fanbase, edits it, and the public page reads it", async () => {
  const author = await authorFor("ada@example.com", "ada-writer", "Ada Writer");
  const reader = await accountFor("reader@example.com");

  const before = await call("/v1/funbase/mine", { cookie: author.cookie });
  assert.equal(before.status, 200);
  assert.equal(before.body.can_create, true);
  assert.equal(before.body.fanbase, null);

  // Signed out and non-author accounts cannot create a fanbase.
  const anon = await call("/v1/funbase/save", { body: { name: "Ada", slug: "ada" } });
  assert.equal(anon.status, 401);
  const refused = await call("/v1/funbase/save", { cookie: reader.cookie, body: { name: "Reader", slug: "reader" } });
  assert.equal(refused.status, 403);

  const created = await createFanbase(author.cookie, "Ada's Corner", "ada-corner", "Notes from the desk.");
  assert.equal(created.slug, "ada-corner");
  assert.equal(created.name, "Ada's Corner");
  assert.equal(created.url, "/f/ada-corner");
  const id = String(created.id);

  // One fanbase per author is enforced.
  const second = await call("/v1/funbase/save", { cookie: author.cookie, body: { name: "Second", slug: "second" } });
  assert.equal(second.status, 409);

  // Edit name, description and slug.
  const edited = await call("/v1/funbase/save", {
    cookie: author.cookie,
    body: { id, name: "Ada's Reading Room", description: "New words.", slug: "ada-room" },
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal((edited.body.fanbase as Record<string, unknown>).slug, "ada-room");
  assert.equal((edited.body.fanbase as Record<string, unknown>).name, "Ada's Reading Room");

  // Another author cannot edit it.
  const other = await authorFor("bob@example.com", "bob-writer", "Bob Writer");
  const stolen = await call("/v1/funbase/save", { cookie: other.cookie, body: { id, name: "Taken", slug: "taken" } });
  assert.equal(stolen.status, 404);

  // A taken slug is refused on edit.
  await createFanbase(other.cookie, "Bob's Corner", "bob-corner");
  const clash = await call("/v1/funbase/save", {
    cookie: author.cookie,
    body: { id, name: "Ada's Room", description: "", slug: "bob-corner" },
  });
  assert.equal(clash.status, 409);

  // Public page reads signed out and shows the author and no posts yet.
  const page = await call("/v1/funbase/public/ada-room");
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const fanbase = page.body.fanbase as Record<string, unknown>;
  assert.equal(fanbase.name, "Ada's Reading Room");
  assert.equal((page.body.author as Record<string, unknown>).slug, "ada-writer");
  assert.deepEqual(page.body.posts, []);
  assert.equal(page.body.is_owner, false);
  const signedPage = await call("/v1/funbase/public/ada-room", { cookie: author.cookie });
  assert.equal(signedPage.body.is_owner, true);

  const missing = await call("/v1/funbase/public/nobody-here");
  assert.equal(missing.status, 404);

  // The author summary for the author page and book page links.
  const summary = await call("/v1/funbase/author/ada-writer");
  assert.equal(summary.status, 200);
  assert.equal((summary.body.fanbase as Record<string, unknown>).slug, "ada-room");
  const noFanbase = await call("/v1/funbase/author/no-such-author");
  assert.equal(noFanbase.status, 404);
});

test("foundation: slug rules, validation and reserved names", async () => {
  const author = await authorFor("slug@example.com", "slug-writer", "Slug Writer");
  const short = await call("/v1/funbase/save", { cookie: author.cookie, body: { name: "x", slug: "x" } });
  assert.equal(short.status, 400);
  const reserved = await call("/v1/funbase/save", { cookie: author.cookie, body: { name: "Admin", slug: "admin" } });
  assert.equal(reserved.status, 200);
  assert.notEqual((reserved.body.fanbase as Record<string, unknown>).slug, "admin");
});

// ---------------------------------------------------------------------------
// Slice 2: posts, joins, comments, replies and reactions
// ---------------------------------------------------------------------------

test("posts: only the fanbase author can create, edit, pin and delete posts", async () => {
  const author = await authorFor("posts@example.com", "posts-writer", "Posts Writer");
  const reader = await accountFor("reader-posts@example.com");
  await createFanbase(author.cookie, "Posts Corner", "posts-corner");

  const refused = await call("/v1/funbase/posts", { cookie: reader.cookie, body: { title: "Hi", body: "Hello" } });
  assert.equal(refused.status, 403);

  const first = await createPost(author.cookie, "Welcome", "First post in the fanbase.");
  const second = await createPost(author.cookie, "Second", "Another update.");
  assert.equal(first.title, "Welcome");
  assert.equal(second.pinned, false);

  // Edit a post.
  const edited = await call("/v1/funbase/posts", {
    cookie: author.cookie,
    body: { id: first.id, title: "Welcome back", body: "Edited words." },
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal((edited.body.post as Record<string, unknown>).title, "Welcome back");

  // Pin the second post, so it comes first on the public page.
  const pinned = await call(`/v1/funbase/posts/${String(second.id)}/pin`, { cookie: author.cookie, body: { pinned: true } });
  assert.equal(pinned.status, 200);
  assert.equal((pinned.body.post as Record<string, unknown>).pinned, true);

  const page = await call("/v1/funbase/public/posts-corner");
  const posts = page.body.posts as Record<string, unknown>[];
  assert.equal(posts.length, 2);
  assert.equal(posts[0].id, second.id);
  assert.equal(posts[0].author_name, "Posts Writer");
  assert.equal(posts[1].title, "Welcome back");

  // Reader cannot pin, edit or delete.
  const readerPin = await call(`/v1/funbase/posts/${String(first.id)}/pin`, { cookie: reader.cookie, body: { pinned: true } });
  assert.equal(readerPin.status, 403);
  const readerDelete = await call(`/v1/funbase/posts/${String(first.id)}`, { cookie: reader.cookie, method: "DELETE" });
  assert.equal(readerDelete.status, 403);

  const removed = await call(`/v1/funbase/posts/${String(first.id)}`, { cookie: author.cookie, method: "DELETE" });
  assert.equal(removed.status, 200);
  const after = await call("/v1/funbase/public/posts-corner");
  assert.equal((after.body.posts as unknown[]).length, 1);
});

test("join and leave a fanbase, and comments appear with name and time", async () => {
  const author = await authorFor("join@example.com", "join-writer", "Join Writer");
  const reader = await accountFor("reader-join@example.com");
  await createFanbase(author.cookie, "Join Corner", "join-corner");
  const post = await createPost(author.cookie, "Hello readers", "Tell me what you think.");

  const joined = await call("/v1/funbase/join", { cookie: reader.cookie, body: { slug: "join-corner", join: true } });
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  assert.equal((joined.body.join as Record<string, unknown>).joined, true);
  assert.equal((joined.body.join as Record<string, unknown>).members, 1);
  let page = await call("/v1/funbase/public/join-corner", { cookie: reader.cookie });
  assert.equal(page.body.joined, true);
  assert.equal(page.body.members, 1);

  const left = await call("/v1/funbase/join", { cookie: reader.cookie, body: { slug: "join-corner", join: false } });
  assert.equal((left.body.join as Record<string, unknown>).joined, false);
  page = await call("/v1/funbase/public/join-corner", { cookie: reader.cookie });
  assert.equal(page.body.joined, false);

  // An older, verified account comments straight to visible.
  const made = await comment(reader.cookie, String(post.id), "Lovely first post.");
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const held = made.body.comment as Record<string, unknown>;
  assert.equal(held.status, "visible");

  const list = await call(`/v1/funbase/posts/${String(post.id)}/comments`, { cookie: reader.cookie });
  assert.equal(list.status, 200);
  const comments = list.body.comments as Record<string, unknown>[];
  assert.equal(comments.length, 1);
  assert.equal(comments[0].body, "Lovely first post.");
  assert.equal(comments[0].commenter_name, "A Lumcroft reader");
  assert.equal(comments[0].is_me, true);
  assert.ok(typeof comments[0].created_at === "string" && comments[0].created_at.length > 0);

  // The author comments on their own post: marked as the author.
  const own = await comment(author.cookie, String(post.id), "Thank you!");
  assert.equal(own.status, 201, JSON.stringify(own.body));
  const list2 = await call(`/v1/funbase/posts/${String(post.id)}/comments`);
  const items = list2.body.comments as Record<string, unknown>[];
  const authorComment = items.find((item) => item.body === "Thank you!");
  assert.equal(authorComment?.is_author, true);
  // A signed out reader does not see private commenter ids.
  assert.equal(authorComment?.commenter_id, null);

  // Signed out cannot comment or join.
  const anon = await comment("", String(post.id), "Hello");
  assert.equal(anon.status, 401);
  const anonJoin = await call("/v1/funbase/join", { body: { slug: "join-corner", join: true } });
  assert.equal(anonJoin.status, 401);
});

test("comments: one level of replies, reactions like and love, and deleting", async () => {
  const author = await authorFor("reply@example.com", "reply-writer", "Reply Writer");
  const reader = await accountFor("reader-reply@example.com");
  const other = await accountFor("reader-other@example.com");
  await createFanbase(author.cookie, "Reply Corner", "reply-corner");
  const post = await createPost(author.cookie, "Discuss", "Say hello.");

  const top = (await comment(reader.cookie, String(post.id), "Top level comment.")).body.comment as Record<string, unknown>;
  const reply = await comment(other.cookie, String(post.id), "A reply.", { parent_id: top.id });
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  const replyComment = reply.body.comment as Record<string, unknown>;
  assert.equal(replyComment.parent_id, top.id);

  // Replies go one level deep only.
  const deep = await comment(reader.cookie, String(post.id), "Too deep.", { parent_id: replyComment.id });
  assert.equal(deep.status, 400);

  // A reply cannot point at a comment on another post.
  const otherPost = await createPost(author.cookie, "Other", "Another post.");
  const cross = await comment(other.cookie, String(otherPost.id), "Cross post.", { parent_id: top.id });
  assert.equal(cross.status, 404);

  // Reactions: like, change to love, toggle off.
  const like = await call(`/v1/funbase/comments/${String(top.id)}/react`, { cookie: other.cookie, body: { kind: "like" } });
  assert.equal(like.status, 200, JSON.stringify(like.body));
  assert.equal((like.body.reaction as Record<string, unknown>).my_reaction, "like");
  assert.deepEqual((like.body.reaction as Record<string, unknown>).reactions, { like: 1, love: 0 });

  const love = await call(`/v1/funbase/comments/${String(top.id)}/react`, { cookie: other.cookie, body: { kind: "love" } });
  assert.deepEqual((love.body.reaction as Record<string, unknown>).reactions, { like: 0, love: 1 });
  const off = await call(`/v1/funbase/comments/${String(top.id)}/react`, { cookie: other.cookie, body: { kind: "love" } });
  assert.equal((off.body.reaction as Record<string, unknown>).my_reaction, null);

  const anonReact = await call(`/v1/funbase/comments/${String(top.id)}/react`, { body: { kind: "like" } });
  assert.equal(anonReact.status, 401);
  const badKind = await call(`/v1/funbase/comments/${String(top.id)}/react`, { cookie: other.cookie, body: { kind: "hate" } });
  assert.equal(badKind.status, 400);

  // A reader cannot delete another reader's comment; the author can.
  const readerDelete = await call(`/v1/funbase/comments/${String(top.id)}`, { cookie: other.cookie, method: "DELETE" });
  assert.equal(readerDelete.status, 403);
  const ownDelete = await call(`/v1/funbase/comments/${String(replyComment.id)}`, { cookie: other.cookie, method: "DELETE" });
  assert.equal(ownDelete.status, 200);
  const authorDelete = await call(`/v1/funbase/comments/${String(top.id)}`, { cookie: author.cookie, method: "DELETE" });
  assert.equal(authorDelete.status, 200);
});

// ---------------------------------------------------------------------------
// Slice 3: safety
// ---------------------------------------------------------------------------

test("safety: unverified email blocks commenting; email verification works", async () => {
  const author = await authorFor("verify@example.com", "verify-writer", "Verify Writer");
  const fresh = await accountFor("unverified@example.com", { verified: false, old: false });
  await createFanbase(author.cookie, "Verify Corner", "verify-corner");
  const post = await createPost(author.cookie, "Post", "Body");

  const me = await call("/v1/auth/me", { cookie: fresh.cookie });
  assert.equal((me.body.user as Record<string, unknown>).email_verified, false);
  const blocked = await comment(fresh.cookie, String(post.id), "Hello there.");
  assert.equal(blocked.status, 403);
  assert.match(String(blocked.body.error), /Verify your email/i);

  const confirmBad = await call("/v1/auth/email/verify/confirm", { cookie: fresh.cookie, body: { code: "abc" } });
  assert.equal(confirmBad.status, 400);

  // Put a real code row in auth_codes the way the request route does.
  const code = "123456";
  await pg.query(
    "insert into auth_codes (email, code_hash, expires_at) values ($1, $2, now() + interval '10 minutes')",
    ["unverified@example.com", sha256(`unverified@example.com:${code}`)],
  );
  const confirmed = await call("/v1/auth/email/verify/confirm", { cookie: fresh.cookie, body: { code } });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.verified, true);
  const me2 = await call("/v1/auth/me", { cookie: fresh.cookie });
  assert.equal((me2.body.user as Record<string, unknown>).email_verified, true);

  // A new account still goes to the review queue, not straight to visible.
  const after = await comment(fresh.cookie, String(post.id), "Hello there.");
  assert.equal(after.status, 201, JSON.stringify(after.body));
  assert.equal((after.body.comment as Record<string, unknown>).status, "pending");

  // The request route needs a signed in account and mail setup.
  const anonRequest = await call("/v1/auth/email/verify/request", { body: {} });
  assert.equal(anonRequest.status, 401);
  const noMail = await call("/v1/auth/email/verify/request", { cookie: fresh.cookie, body: {} });
  assert.equal(noMail.status, 503);
});

test("safety: word filter blocks spam, slurs and nudity before posting; links are limited and flagged", async () => {
  const author = await authorFor("filter@example.com", "filter-writer", "Filter Writer");
  const reader = await accountFor("reader-filter@example.com");
  await createFanbase(author.cookie, "Filter Corner", "filter-corner");
  const post = await createPost(author.cookie, "Post", "Body");

  const spam = await comment(reader.cookie, String(post.id), "Buy now, free money for everyone!");
  assert.equal(spam.status, 422, JSON.stringify(spam.body));
  assert.match(String(spam.body.error), /spam/i);

  const slur = await comment(reader.cookie, String(post.id), "You are a faggot.");
  assert.equal(slur.status, 422);
  assert.match(String(slur.body.error), /not allowed/i);

  const nudity = await comment(reader.cookie, String(post.id), "Check out these nude pics!");
  assert.equal(nudity.status, 422);
  assert.match(String(nudity.body.error), /nudity/i);

  // Spam with leet letters is still caught.
  const leet = await comment(reader.cookie, String(post.id), "v1agra cheap today");
  assert.equal(leet.status, 422);

  const manyLinks = await comment(reader.cookie, String(post.id), "See https://a.com https://b.com https://c.com");
  assert.equal(manyLinks.status, 422);
  assert.match(String(manyLinks.body.error), /at most 2 links/i);

  // A blocked comment is not stored.
  const list = await call(`/v1/funbase/posts/${String(post.id)}/comments`);
  assert.equal((list.body.comments as unknown[]).length, 0);

  // One link is allowed but goes to the review queue.
  const linked = await comment(reader.cookie, String(post.id), "Source: https://example.com/article");
  assert.equal(linked.status, 201, JSON.stringify(linked.body));
  const held = linked.body.comment as Record<string, unknown>;
  assert.equal(held.status, "pending");
  assert.equal(held.review, true);
});

test("safety: review queue for new accounts, approve, hide and delete by the author", async () => {
  const author = await authorFor("queue@example.com", "queue-writer", "Queue Writer");
  const young = await accountFor("young@example.com", { old: false });
  const old = await accountFor("old@example.com");
  await createFanbase(author.cookie, "Queue Corner", "queue-corner");
  const post = await createPost(author.cookie, "Post", "Body");

  const pending = await comment(young.cookie, String(post.id), "Hello from a new account.");
  assert.equal(pending.status, 201, JSON.stringify(pending.body));
  const pendingComment = pending.body.comment as Record<string, unknown>;
  assert.equal(pendingComment.status, "pending");

  // It is not public yet.
  const publicList = await call(`/v1/funbase/posts/${String(post.id)}/comments`, { cookie: old.cookie });
  assert.equal((publicList.body.comments as unknown[]).length, 0);
  // The commenter sees their own pending comment.
  const ownList = await call(`/v1/funbase/posts/${String(post.id)}/comments`, { cookie: young.cookie });
  assert.equal((ownList.body.comments as unknown[]).length, 1);
  assert.equal(((ownList.body.comments as Record<string, unknown>[])[0] ?? {}).status, "pending");

  // The author sees it in the review queue; a reader does not.
  const readerQueue = await call("/v1/funbase/queue?slug=queue-corner", { cookie: old.cookie });
  assert.equal(readerQueue.status, 403);
  const queue = await call("/v1/funbase/queue?slug=queue-corner", { cookie: author.cookie });
  assert.equal(queue.status, 200);
  assert.equal((queue.body.queue as Record<string, unknown>).pending instanceof Array, true);
  assert.equal(((queue.body.queue as Record<string, unknown>).pending as unknown[]).length, 1);

  // Approve it: it becomes public and the commenter is notified.
  const approved = await call(`/v1/funbase/comments/${String(pendingComment.id)}/moderate`, {
    cookie: author.cookie,
    body: { action: "approve", reason: "Looks fine" },
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const publicAfter = await call(`/v1/funbase/posts/${String(post.id)}/comments`, { cookie: old.cookie });
  assert.equal((publicAfter.body.comments as unknown[]).length, 1);

  // Author hides a visible comment with a reason; it leaves the public list and
  // the commenter gets a notification.
  const visible = await comment(old.cookie, String(post.id), "A normal comment.");
  const visibleId = String((visible.body.comment as Record<string, unknown>).id);
  const hidden = await call(`/v1/funbase/comments/${visibleId}/moderate`, {
    cookie: author.cookie,
    body: { action: "hide", reason: "Off topic" },
  });
  assert.equal(hidden.status, 200, JSON.stringify(hidden.body));
  const afterHide = await call(`/v1/funbase/posts/${String(post.id)}/comments`, { cookie: young.cookie });
  assert.equal((afterHide.body.comments as unknown[]).length, 1);

  // The author deletes a comment outright.
  const removed = await call(`/v1/funbase/comments/${String(pendingComment.id)}/moderate`, {
    cookie: author.cookie,
    body: { action: "delete", reason: "Not needed" },
  });
  assert.equal(removed.status, 200);

  const notes = await call("/v1/notifications", { cookie: old.cookie });
  assert.equal(notes.status, 200);
  assert.match(JSON.stringify(notes.body), /hidden/i);
});

test("safety: rate limits per account (minute) and per IP, with tighter limits for new accounts", async () => {
  const author = await authorFor("rate@example.com", "rate-writer", "Rate Writer");
  const old = await accountFor("rate-old@example.com");
  const young = await accountFor("rate-young@example.com", { old: false });
  await createFanbase(author.cookie, "Rate Corner", "rate-corner");
  const post = await createPost(author.cookie, "Post", "Body");

  // A new account gets 3 comments a minute: three pass, the fourth is 429.
  for (let i = 0; i < 3; i += 1) {
    const made = await comment(young.cookie, String(post.id), `Young comment ${String(i)}.`);
    assert.equal(made.status, 201, JSON.stringify(made.body));
  }
  const fourth = await comment(young.cookie, String(post.id), "Young comment four.");
  assert.equal(fourth.status, 429, JSON.stringify(fourth.body));
  assert.match(String(fourth.body.error), /too fast|wait/i);

  // An older account has its own bucket. Fill the account minute bucket and
  // check the next comment is refused without storing a comment.
  const minute = Math.floor(Date.now() / 60_000) * 60;
  await pg.query(
    "insert into auth_tries (bucket, window_start, used) values ($1, $2, 10) on conflict (bucket, window_start) do update set used = 10",
    [`funbase:c:${old.userId}:m`, minute],
  );
  const limited = await comment(old.cookie, String(post.id), "One too many.");
  assert.equal(limited.status, 429, JSON.stringify(limited.body));

  // Per IP limit: fill the IP bucket for one address and check another
  // account from that same address is refused by the IP limit.
  const author2 = await authorFor("rate2@example.com", "rate2-writer", "Rate Two");
  const other = await accountFor("rate-other@example.com");
  await createFanbase(author2.cookie, "Rate Two Corner", "rate-two");
  const post2 = await createPost(author2.cookie, "Post two", "Body two");
  const sharedIp = "203.0.113.9";
  await pg.query(
    "insert into auth_tries (bucket, window_start, used) values ($1, $2, 25) on conflict (bucket, window_start) do update set used = 25",
    [`funbase:ip:${sharedIp}:m`, minute],
  );
  const ipLimited = await comment(other.cookie, String(post2.id), "From the busy address.", {}, sharedIp);
  assert.equal(ipLimited.status, 429, JSON.stringify(ipLimited.body));
  assert.match(String(ipLimited.body.error), /connection/i);
});

test("safety: reports go to the author and admin; flagged accounts return to the queue", async () => {
  const author = await authorFor("report@example.com", "report-writer", "Report Writer");
  const admin = await accountFor("admin@example.com", { admin: true });
  const reader = await accountFor("reader-report@example.com");
  const reporter = await accountFor("reporter@example.com");
  await createFanbase(author.cookie, "Report Corner", "report-corner");
  const post = await createPost(author.cookie, "Post", "Body");

  const made = await comment(reader.cookie, String(post.id), "A comment that will be reported.");
  const commentId = String((made.body.comment as Record<string, unknown>).id);

  // Reasons are limited to the four allowed values; own comments cannot be reported.
  const badReason = await call(`/v1/funbase/comments/${commentId}/report`, {
    cookie: reporter.cookie,
    body: { reason: "bad vibes" },
  });
  assert.equal(badReason.status, 400);
  const own = await call(`/v1/funbase/comments/${commentId}/report`, {
    cookie: reader.cookie,
    body: { reason: "spam" },
  });
  assert.equal(own.status, 400);

  const reported = await call(`/v1/funbase/comments/${commentId}/report`, {
    cookie: reporter.cookie,
    body: { reason: "abuse", detail: "Rude words." },
  });
  assert.equal(reported.status, 200, JSON.stringify(reported.body));
  const reportId = String(((reported.body.report as Record<string, unknown>) ?? {}).id);
  const again = await call(`/v1/funbase/comments/${commentId}/report`, {
    cookie: reporter.cookie,
    body: { reason: "abuse" },
  });
  assert.equal(again.body.already_open, true);

  // Reports notify the author and admin, and appear in both queues.
  const authorNotes = await call("/v1/notifications", { cookie: author.cookie });
  assert.match(JSON.stringify(authorNotes.body), /report/i);
  const adminNotes = await call("/v1/notifications", { cookie: admin.cookie });
  assert.match(JSON.stringify(adminNotes.body), /fanbase report/i);

  const authorQueue = await call("/v1/funbase/queue?slug=report-corner", { cookie: author.cookie });
  const authorReports = (authorQueue.body.queue as Record<string, unknown>).reports as Record<string, unknown>[];
  assert.equal(authorReports.length, 1);
  assert.equal(authorReports[0].reason, "abuse");

  const adminQueue = await call("/v1/funbase/queue", { cookie: admin.cookie });
  assert.equal(adminQueue.status, 200);
  const adminReports = (adminQueue.body.queue as Record<string, unknown>).reports as Record<string, unknown>[];
  assert.equal(adminReports.length, 1);
  assert.equal(((adminReports[0].comment as Record<string, unknown>) ?? {}).body, "A comment that will be reported.");
  const readerQueue = await call("/v1/funbase/queue", { cookie: reader.cookie });
  assert.equal(readerQueue.status, 403);

  // A flagged account (open report on its comment) goes to the review queue.
  const flagged = await comment(reader.cookie, String(post.id), "Another comment from a reported account.");
  assert.equal(flagged.status, 201, JSON.stringify(flagged.body));
  assert.equal((flagged.body.comment as Record<string, unknown>).status, "pending");

  // Admin hides the reported comment with a reason; audit row and notice follow.
  const act = await call(`/v1/funbase/admin/reports/${reportId}/act`, {
    cookie: admin.cookie,
    body: { action: "hide", reason: "Abusive words" },
  });
  assert.equal(act.status, 200, JSON.stringify(act.body));
  assert.equal((act.body.moderation as Record<string, unknown>).status, "hidden");
  const audit = await pg.query("select action from pagefold_admin_audit where action = 'funbase_hide'");
  assert.equal(audit.rows.length, 1);

  const publicList = await call(`/v1/funbase/posts/${String(post.id)}/comments`, { cookie: reporter.cookie });
  const visibleIds = (publicList.body.comments as Record<string, unknown>[]).map((item) => item.id);
  assert.equal(visibleIds.includes(commentId), false);

  // A normal reader cannot use the admin actions.
  const denied = await call(`/v1/funbase/admin/reports/${reportId}/act`, {
    cookie: reader.cookie,
    body: { action: "hide", reason: "No right" },
  });
  assert.equal(denied.status, 403);
});

test("safety: author bans an account, repeated bans lock commenting, admin can lock and unlock", async () => {
  const owners = [];
  for (let i = 0; i < 4; i += 1) {
    owners.push(await authorFor(`ban${String(i)}@example.com`, `ban-writer-${String(i)}`, `Ban Writer ${String(i)}`));
    await createFanbase(owners[i]!.cookie, `Ban Corner ${String(i)}`, `ban-corner-${String(i)}`);
  }
  const reader = await accountFor("banned@example.com");
  const admin = await accountFor("admin-ban@example.com", { admin: true });
  const posts = [];
  for (let i = 0; i < 4; i += 1) {
    posts.push(await createPost(owners[i]!.cookie, `Post ${String(i)}`, "Body"));
  }

  // First ban: the reader cannot comment or join that fanbase.
  const first = await call("/v1/funbase/ban", {
    cookie: owners[0]!.cookie,
    body: { user_id: reader.userId, reason: "Spam" },
  });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const bannedComment = await comment(reader.cookie, String(posts[0]!.id), "Let me in.");
  assert.equal(bannedComment.status, 403);
  assert.match(String(bannedComment.body.error), /banned/i);
  const bannedJoin = await call("/v1/funbase/join", { cookie: reader.cookie, body: { slug: "ban-corner-0", join: true } });
  assert.equal(bannedJoin.status, 403);

  // A reader cannot ban anyone.
  const readerBan = await call("/v1/funbase/ban", { cookie: reader.cookie, body: { user_id: admin.userId } });
  assert.equal(readerBan.status, 403);

  // Bans two and three: the account comment lock starts after three bans.
  await call("/v1/funbase/ban", { cookie: owners[1]!.cookie, body: { user_id: reader.userId, reason: "Spam" } });
  const third = await call("/v1/funbase/ban", {
    cookie: owners[2]!.cookie,
    body: { user_id: reader.userId, reason: "Spam again" },
  });
  assert.equal(third.status, 200);
  assert.equal((third.body.ban as Record<string, unknown>).locked, true);

  // In a fourth fanbase the reader is not banned, but the account is locked.
  const locked = await comment(reader.cookie, String(posts[3]!.id), "Still here.");
  assert.equal(locked.status, 403);
  assert.match(String(locked.body.error), /locked/i);

  // Admin locks another account and unlocks it again.
  const other = await accountFor("locked-by-admin@example.com");
  const lock = await call("/v1/funbase/admin/lock", {
    cookie: admin.cookie,
    body: { user_id: other.userId, locked: true, reason: "Repeated abuse" },
  });
  assert.equal(lock.status, 200, JSON.stringify(lock.body));
  assert.equal((lock.body.lock as Record<string, unknown>).locked, true);
  const denied = await comment(other.cookie, String(posts[3]!.id), "Hello?");
  assert.equal(denied.status, 403);
  assert.match(String(denied.body.error), /locked/i);
  const unlock = await call("/v1/funbase/admin/lock", {
    cookie: admin.cookie,
    body: { user_id: other.userId, locked: false },
  });
  assert.equal(unlock.status, 200);
  const allowed = await comment(other.cookie, String(posts[3]!.id), "Hello again.");
  assert.equal(allowed.status, 201, JSON.stringify(allowed.body));

  // A normal account cannot lock anyone.
  const noRight = await call("/v1/funbase/admin/lock", {
    cookie: other.cookie,
    body: { user_id: reader.userId, locked: false },
  });
  assert.equal(noRight.status, 403);
});

// ---------------------------------------------------------------------------
// Slice 4: notifications for comment activity
// ---------------------------------------------------------------------------

test("connections: comment activity creates in-app notifications for the author and the parent commenter", async () => {
  const author = await authorFor("notes@example.com", "notes-writer", "Notes Writer");
  const reader = await accountFor("reader-notes@example.com");
  const second = await accountFor("second-notes@example.com");
  await createFanbase(author.cookie, "Notes Corner", "notes-corner");
  const post = await createPost(author.cookie, "New chapter", "Chapter one is up.");

  const top = (await comment(reader.cookie, String(post.id), "Great chapter.")).body.comment as Record<string, unknown>;
  const authorNotes = await call("/v1/notifications", { cookie: author.cookie });
  assert.equal(authorNotes.status, 200);
  const list = authorNotes.body.notifications as Record<string, unknown>[];
  const found = list.find((item) => item.kind === "funbase_comment");
  assert.ok(found, "the author gets a comment notification");
  assert.equal(found.link, "/f/notes-corner");

  // A reply notifies the parent commenter, and not twice the author.
  await comment(second.cookie, String(post.id), "I agree.", { parent_id: top.id });
  const readerNotes = await call("/v1/notifications", { cookie: reader.cookie });
  assert.match(JSON.stringify(readerNotes.body), /funbase_reply/);
  const authorAgain = await call("/v1/notifications", { cookie: author.cookie });
  const comments = (authorAgain.body.notifications as Record<string, unknown>[]).filter(
    (item) => item.kind === "funbase_comment",
  );
  assert.equal(comments.length, 2);
});

// ---------------------------------------------------------------------------
// Slice 5: public Funbase directory
// ---------------------------------------------------------------------------

test("directory: public list shows every fanbase with counts, search, sort and paging", async () => {
  const empty = await call("/v1/funbase/list");
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.deepEqual(empty.body.fanbases, []);
  assert.equal(empty.body.total, 0);
  assert.equal(empty.body.limit, 24);
  assert.equal(empty.body.offset, 0);

  const ada = await authorFor("ada-dir@example.com", "ada-dir", "Ada Writer");
  const bob = await authorFor("bob-dir@example.com", "bob-dir", "Bob Writer");
  const carol = await authorFor("carol-dir@example.com", "carol-dir", "Carol Writer");
  const reader = await accountFor("reader-dir@example.com");

  await createFanbase(ada.cookie, "Ada's Corner", "ada-corner", "Notes from the desk.");
  await createFanbase(bob.cookie, "Bob's Books", "bobs-books", "Reading lists and more.");
  await createFanbase(carol.cookie, "Aardvark Room", "aardvark-room", "Quiet pages.");

  const joined = await call("/v1/funbase/join", { cookie: reader.cookie, body: { slug: "ada-corner", join: true } });
  assert.equal(joined.status, 200);

  const adaFirst = await createPost(ada.cookie, "Welcome", "First post.");
  const adaSecond = await createPost(ada.cookie, "Second", "Second post.");
  const bobPost = await createPost(bob.cookie, "Hello", "Bob's first post.");
  const carolPost = await createPost(carol.cookie, "Morning", "Carol's first post.");
  await pg.query("update pagefold_fanbase_posts set created_at = $1 where id = $2", ["2027-01-01T10:00:00Z", adaFirst.id]);
  await pg.query("update pagefold_fanbase_posts set created_at = $1 where id = $2", ["2027-01-02T10:00:00Z", adaSecond.id]);
  await pg.query("update pagefold_fanbase_posts set created_at = $1 where id = $2", ["2027-01-01T12:00:00Z", bobPost.id]);
  await pg.query("update pagefold_fanbase_posts set created_at = $1 where id = $2", ["2027-01-01T12:00:00Z", carolPost.id]);

  // Public read, signed out: every fanbase with its author, counts and time.
  const listed = await call("/v1/funbase/list");
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  assert.equal(listed.body.total, 3);
  const items = listed.body.fanbases as Record<string, unknown>[];
  assert.deepEqual(
    items.map((item) => item.slug),
    ["ada-corner", "aardvark-room", "bobs-books"],
    "latest activity first, then name",
  );
  const first = items[0]!;
  assert.equal(first.name, "Ada's Corner");
  assert.equal(first.description, "Notes from the desk.");
  assert.equal(first.author_name, "Ada Writer");
  assert.equal(first.author_slug, "ada-dir");
  assert.equal(first.members, 1);
  assert.equal(first.posts_count, 2);
  assert.equal(first.url, "/f/ada-corner");
  assert.ok(String(first.latest_post_at).startsWith("2027-01-02"), String(first.latest_post_at));
  assert.equal(items[1]!.members, 0);
  assert.equal(items[1]!.posts_count, 1);
  assert.equal(items[2]!.author_name, "Bob Writer");
  assert.ok(String(items[2]!.latest_post_at).startsWith("2027-01-01"));
  // No private fields leave the list.
  assert.equal("owner_user_id" in first, false);
  assert.equal("email" in first, false);
  assert.doesNotMatch(JSON.stringify(listed.body), /@example\.com|password/i);

  // Search by fanbase name, author name and description, and an empty result.
  const byName = await call("/v1/funbase/list?q=ADA");
  assert.equal(byName.status, 200);
  assert.deepEqual((byName.body.fanbases as Record<string, unknown>[]).map((item) => item.slug), ["ada-corner"]);
  assert.equal(byName.body.total, 1);
  const byAuthor = await call("/v1/funbase/list?q=Carol");
  assert.deepEqual((byAuthor.body.fanbases as Record<string, unknown>[]).map((item) => item.slug), ["aardvark-room"]);
  const byDesc = await call("/v1/funbase/list?q=reading");
  assert.deepEqual((byDesc.body.fanbases as Record<string, unknown>[]).map((item) => item.slug), ["bobs-books"]);
  const none = await call("/v1/funbase/list?q=not-a-fanbase-here");
  assert.equal(none.status, 200);
  assert.deepEqual(none.body.fanbases, []);
  assert.equal(none.body.total, 0);
  // Search text with LIKE wildcards matches literally.
  const wildcard = await call("/v1/funbase/list?q=%25");
  assert.deepEqual(wildcard.body.fanbases, []);

  // Pagination with limit and offset, and clamped limit.
  const pageOne = await call("/v1/funbase/list?limit=1&offset=0");
  assert.equal(pageOne.body.total, 3);
  assert.equal(pageOne.body.limit, 1);
  assert.deepEqual((pageOne.body.fanbases as Record<string, unknown>[]).map((item) => item.slug), ["ada-corner"]);
  const pageTwo = await call("/v1/funbase/list?limit=1&offset=1");
  assert.deepEqual((pageTwo.body.fanbases as Record<string, unknown>[]).map((item) => item.slug), ["aardvark-room"]);
  const rest = await call("/v1/funbase/list?limit=2&offset=1");
  assert.deepEqual((rest.body.fanbases as Record<string, unknown>[]).map((item) => item.slug), ["aardvark-room", "bobs-books"]);
  const big = await call("/v1/funbase/list?limit=500&offset=-3");
  assert.equal(big.body.limit, 50);
  assert.equal(big.body.offset, 0);
  assert.equal((big.body.fanbases as unknown[]).length, 3);

  // The list is a read only route.
  const refused = await call("/v1/funbase/list", { method: "POST", body: {} });
  assert.equal(refused.status, 405);
});
