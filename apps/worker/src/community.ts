// P5 community routes: rules and consent, reviews and ratings, replies and
// comments, reports, blocks, reader profiles, reading lists, book clubs,
// follows, author updates, the follower feed and the admin moderation queue.
//
// Public reads run signed out. Writes use the session owner from the cookie
// and never take a user id from the body. Postgres enforces ownership, the
// rules consent, the rate limits and the admin check; this file only maps the
// answer to JSON and HTTP.

import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";
import {
  BodyError,
  cleanText,
  databaseStatus,
  decodePart,
  json,
  parseRow,
  readObject,
} from "./publisher-core.ts";

const MAX_SMALL_BODY = 16 * 1024;

function wholeNumber(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : 0;
}

function queryNumber(value: string | null, fallback: number): number {
  if (value === null || value.trim() === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : Number.NaN;
}

function flag(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const clean = value.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(clean)) return true;
    if (["0", "false", "no", "off"].includes(clean)) return false;
  }
  return fallback;
}

function failureAnswer(error: unknown, cors: Record<string, string>): Response {
  if (error instanceof BodyError) return json(error.status, { error: error.message }, cors);
  const failure = asDbError(error);
  if (failure.code === "28000") return json(401, { error: "Sign in first." }, cors);
  if (failure.code === "42501") return json(403, { error: failure.message || "Admin only." }, cors);
  if (failure.code === "P0002") {
    return json(404, { error: failure.message || "That record was not found." }, cors);
  }
  if (failure.code === "P0004") {
    return json(
      403,
      {
        error: failure.message || "Accept the community rules before posting.",
        needs_consent: true,
        rules_url: "/community.html#rules",
      },
      cors,
    );
  }
  if (failure.code === "PT429") {
    return json(
      429,
      { error: failure.message || "You are posting too fast. Wait a few minutes and try again." },
      cors,
    );
  }
  if (failure.code === "P0001" || failure.code === "23505") {
    return json(409, { error: failure.message || "That action conflicts with the current state." }, cors);
  }
  if (failure.code === "22023" || failure.code === "22007") {
    return json(400, { error: failure.message || "That value cannot be saved." }, cors);
  }
  return databaseStatus(error, cors);
}

function requireOwner(owner: string | null): string {
  if (!owner) throw new BodyError(401, "Sign in first.");
  return owner;
}

async function one(db: Db, owner: string | null, text: string, field: string, values: unknown[] = []): Promise<unknown> {
  const rows = await db.run(owner, [{ text, values }]);
  return parseRow(rows, 0, field);
}

/// Handle every `/v1/community/*` route. Returns null when the path is not one.
export async function handleCommunity(
  request: Request,
  path: string,
  db: Db,
  owner: string | null,
  cors: Record<string, string>,
): Promise<Response | null> {
  if (path !== "/v1/community" && !path.startsWith("/v1/community/")) {
    return null;
  }
  const method = request.method;
  try {
    // Public rules text. The consent state and the accept call need a session.
    if (path === "/v1/community/rules") {
      if (method !== "GET") return json(405, { error: "The community rules are read with GET." }, cors);
      const rules = await one(db, null, "select pagefold_community_rules() as rules", "rules");
      return json(200, { rules: rules ?? {} }, cors);
    }

    if (path === "/v1/community/consent") {
      if (method === "GET") {
        const state = await one(db, requireOwner(owner), "select pagefold_community_consent_state() as consent", "consent");
        return json(200, { consent: state ?? {} }, cors);
      }
      if (method === "POST") {
        const body = await readObject(request, MAX_SMALL_BODY);
        const version = cleanText(body.version, 40);
        const state = await one(
          db,
          requireOwner(owner),
          "select pagefold_community_consent_accept($1) as consent",
          "consent",
          [version],
        );
        return json(200, { consent: state ?? {} }, cors);
      }
      return json(405, { error: "Consent is read with GET and accepted with POST." }, cors);
    }

    // -----------------------------------------------------------------------
    // Reviews
    // -----------------------------------------------------------------------

    if (path === "/v1/community/reviews") {
      if (method === "GET") {
        const url = new URL(request.url);
        const book = cleanText(url.searchParams.get("book") ?? "", 120);
        const limit = queryNumber(url.searchParams.get("limit"), 20);
        const offset = queryNumber(url.searchParams.get("offset"), 0);
        if (!book) return json(400, { error: "Give the book id." }, cors);
        if (!Number.isFinite(limit) || limit < 1 || limit > 50) {
          return json(400, { error: "Give a limit between 1 and 50." }, cors);
        }
        if (!Number.isFinite(offset) || offset < 0) {
          return json(400, { error: "Give an offset of zero or more." }, cors);
        }
        const result = await one(
          db,
          owner,
          "select pagefold_review_list($1, $2, $3) as reviews",
          "reviews",
          [book, limit, offset],
        );
        if (!result) return json(404, { error: "That book is not in the store." }, cors);
        return json(200, result as Record<string, unknown>, cors);
      }
      if (method === "POST") {
        const body = await readObject(request, MAX_SMALL_BODY);
        const book = cleanText(body.book_id, 120);
        const rating = wholeNumber(body.rating);
        const text = cleanText(body.body, 4000, true);
        if (!book) return json(400, { error: "Give the book id." }, cors);
        const review = await one(
          db,
          requireOwner(owner),
          "select pagefold_review_save($1, $2, $3) as review",
          "review",
          [book, rating, text],
        );
        return json(200, { review: review ?? {} }, cors);
      }
      return json(405, { error: "Reviews are read with GET and saved with POST." }, cors);
    }

    const replyMatch = /^\/v1\/community\/reviews\/([^/]+)\/reply$/.exec(path);
    if (replyMatch) {
      if (method !== "POST") return json(405, { error: "A reply is saved with POST." }, cors);
      const id = decodePart(replyMatch[1] ?? "");
      if (id === null) return json(400, { error: "That review id is not valid." }, cors);
      const body = await readObject(request, MAX_SMALL_BODY);
      const text = cleanText(body.body, 4000, true);
      const reply = await one(
        db,
        requireOwner(owner),
        "select pagefold_review_reply($1, $2) as reply",
        "reply",
        [id, text],
      );
      return json(200, { reply: reply ?? {} }, cors);
    }

    const commentsMatch = /^\/v1\/community\/reviews\/([^/]+)\/comments$/.exec(path);
    if (commentsMatch) {
      const id = decodePart(commentsMatch[1] ?? "");
      if (id === null) return json(400, { error: "That review id is not valid." }, cors);
      if (method === "GET") {
        const comments = await one(
          db,
          owner,
          "select pagefold_comment_list($1) as comments",
          "comments",
          [id],
        );
        return json(200, { review_id: id, comments: comments ?? [] }, cors);
      }
      if (method === "POST") {
        const body = await readObject(request, MAX_SMALL_BODY);
        const text = cleanText(body.body, 4000, true);
        const comment = await one(
          db,
          requireOwner(owner),
          "select pagefold_comment_add($1, $2) as comment",
          "comment",
          [id, text],
        );
        return json(200, { comment: comment ?? {} }, cors);
      }
      return json(405, { error: "Comments are read with GET and saved with POST." }, cors);
    }

    // -----------------------------------------------------------------------
    // Reports and blocks
    // -----------------------------------------------------------------------

    if (path === "/v1/community/reports") {
      if (method === "GET") {
        const reports = await one(db, requireOwner(owner), "select pagefold_report_mine() as reports", "reports");
        return json(200, { reports: reports ?? [] }, cors);
      }
      if (method === "POST") {
        const body = await readObject(request, MAX_SMALL_BODY);
        const targetType = cleanText(body.target_type, 30);
        const targetId = cleanText(body.target_id, 200);
        const reason = cleanText(body.reason, 80);
        const detail = cleanText(body.detail, 2000, true);
        const contact = cleanText(body.contact, 254);
        const result = await one(
          db,
          owner,
          "select pagefold_report_add($1, $2, $3, $4, $5) as report",
          "report",
          [targetType, targetId, reason, detail, contact],
        );
        const held = (result as Record<string, unknown> | null) ?? {};
        // The page needs the report id, not the private contact fields.
        const report = (held.report as Record<string, unknown> | undefined) ?? {};
        return json(200, { report, already_open: held.already_open === true }, cors);
      }
      return json(405, { error: "Reports are read with GET and sent with POST." }, cors);
    }

    if (path === "/v1/community/blocks") {
      if (method === "GET") {
        const blocks = await one(db, requireOwner(owner), "select pagefold_block_list() as blocks", "blocks");
        return json(200, { blocks: blocks ?? [] }, cors);
      }
      if (method === "POST") {
        const body = await readObject(request, MAX_SMALL_BODY);
        const userId = cleanText(body.user_id, 120);
        const blocked = flag(body.blocked, true);
        const result = await one(
          db,
          requireOwner(owner),
          "select pagefold_block_set($1, $2) as block",
          "block",
          [userId, blocked],
        );
        return json(200, { block: result ?? {} }, cors);
      }
      return json(405, { error: "Blocks are read with GET and changed with POST." }, cors);
    }

    // -----------------------------------------------------------------------
    // Reader profiles
    // -----------------------------------------------------------------------

    if (path === "/v1/community/profile") {
      if (method === "GET") {
        const profile = await one(db, requireOwner(owner), "select pagefold_reader_profile_mine() as profile", "profile");
        return json(200, { profile: profile ?? {} }, cors);
      }
      if (method === "POST" || method === "PUT") {
        const body = await readObject(request, MAX_SMALL_BODY);
        const displayName = cleanText(body.display_name, 160);
        const bio = cleanText(body.bio, 1000, true);
        const slug = cleanText(body.slug, 80);
        const isPublic = flag(body.public, false);
        const profile = await one(
          db,
          requireOwner(owner),
          "select pagefold_reader_profile_save($1, $2, $3, $4) as profile",
          "profile",
          [displayName, bio, slug, isPublic],
        );
        return json(200, { profile: profile ?? {} }, cors);
      }
      return json(405, { error: "A profile is read with GET and saved with POST." }, cors);
    }

    const profileMatch = /^\/v1\/community\/profiles\/([^/]+)$/.exec(path);
    if (profileMatch) {
      if (method !== "GET") return json(405, { error: "A public reader profile is read with GET." }, cors);
      const handle = decodePart(profileMatch[1] ?? "");
      if (handle === null || !handle.trim()) return json(404, { error: "No such reader." }, cors);
      const profile = await one(
        db,
        owner,
        "select pagefold_reader_profile_public($1) as profile",
        "profile",
        [handle],
      );
      if (!profile) return json(404, { error: "No such reader." }, cors);
      return json(200, { profile }, cors);
    }

    // -----------------------------------------------------------------------
    // Reading lists
    // -----------------------------------------------------------------------

    if (path === "/v1/community/lists") {
      if (method === "GET") {
        const lists = await one(db, requireOwner(owner), "select pagefold_reading_lists_mine() as lists", "lists");
        return json(200, { lists: lists ?? [] }, cors);
      }
      if (method === "POST") {
        const body = await readObject(request, MAX_SMALL_BODY);
        const id = cleanText(body.id, 80);
        const title = cleanText(body.title, 240);
        const description = cleanText(body.description, 1000, true);
        const isPublic = flag(body.public, false);
        const list = await one(
          db,
          requireOwner(owner),
          "select pagefold_reading_list_save($1, $2, $3, $4) as list",
          "list",
          [id, title, description, isPublic],
        );
        return json(200, { list: list ?? {} }, cors);
      }
      return json(405, { error: "Reading lists are read with GET and saved with POST." }, cors);
    }

    const sharedListMatch = /^\/v1\/community\/lists\/shared\/([^/]+)$/.exec(path);
    if (sharedListMatch) {
      if (method !== "GET") return json(405, { error: "A shared reading list is read with GET." }, cors);
      const handle = decodePart(sharedListMatch[1] ?? "");
      if (handle === null || !handle.trim()) return json(404, { error: "No such reading list." }, cors);
      const list = await one(
        db,
        owner,
        "select pagefold_reading_list_shared($1) as list",
        "list",
        [handle],
      );
      if (!list) return json(404, { error: "No such reading list." }, cors);
      return json(200, { list }, cors);
    }

    const listItemsMatch = /^\/v1\/community\/lists\/([^/]+)\/books$/.exec(path);
    if (listItemsMatch) {
      if (method !== "POST") return json(405, { error: "A list is changed with POST." }, cors);
      const id = decodePart(listItemsMatch[1] ?? "");
      if (id === null) return json(400, { error: "That list id is not valid." }, cors);
      const body = await readObject(request, MAX_SMALL_BODY);
      const book = cleanText(body.book_id, 120);
      const add = flag(body.add, true);
      const note = cleanText(body.note, 300);
      const item = await one(
        db,
        requireOwner(owner),
        "select pagefold_reading_list_item($1, $2, $3, $4) as item",
        "item",
        [id, book, add, note],
      );
      return json(200, { item: item ?? {} }, cors);
    }

    const listMatch = /^\/v1\/community\/lists\/([^/]+)$/.exec(path);
    if (listMatch) {
      if (method !== "DELETE") return json(405, { error: "A reading list is deleted with DELETE." }, cors);
      const id = decodePart(listMatch[1] ?? "");
      if (id === null) return json(400, { error: "That list id is not valid." }, cors);
      const removed = await one(
        db,
        requireOwner(owner),
        "select pagefold_reading_list_delete($1) as removed",
        "removed",
        [id],
      );
      return json(200, { removed: removed ?? {} }, cors);
    }

    // -----------------------------------------------------------------------
    // Book clubs
    // -----------------------------------------------------------------------

    if (path === "/v1/community/clubs") {
      if (method === "GET") {
        const publicClubs = await one(db, owner, "select pagefold_book_clubs_public(50) as clubs", "clubs");
        let mine: unknown = [];
        if (owner) {
          mine = await one(db, owner, "select pagefold_book_clubs_mine() as clubs", "clubs");
        }
        return json(200, { clubs: publicClubs ?? [], mine: mine ?? [] }, cors);
      }
      if (method === "POST") {
        const body = await readObject(request, MAX_SMALL_BODY);
        const id = cleanText(body.id, 80);
        const name = cleanText(body.name, 240);
        const description = cleanText(body.description, 2000, true);
        const isPublic = flag(body.public, false);
        const currentBook = cleanText(body.current_book_id, 120);
        const club = await one(
          db,
          requireOwner(owner),
          "select pagefold_book_club_save($1, $2, $3, $4, $5) as club",
          "club",
          [id, name, description, isPublic, currentBook],
        );
        return json(200, { club: club ?? {} }, cors);
      }
      return json(405, { error: "Book clubs are read with GET and saved with POST." }, cors);
    }

    const clubJoinMatch = /^\/v1\/community\/clubs\/shared\/([^/]+)\/(join|leave)$/.exec(path);
    if (clubJoinMatch) {
      if (method !== "POST") return json(405, { error: "Club membership is changed with POST." }, cors);
      const handle = decodePart(clubJoinMatch[1] ?? "");
      if (handle === null || !handle.trim()) return json(404, { error: "No such book club." }, cors);
      if (clubJoinMatch[2] === "join") {
        const body = await readObject(request, MAX_SMALL_BODY);
        const code = cleanText(body.code, 40);
        const club = await one(
          db,
          requireOwner(owner),
          "select pagefold_book_club_join($1, $2) as club",
          "club",
          [handle, code],
        );
        return json(200, { club: club ?? {} }, cors);
      }
      const left = await one(
        db,
        requireOwner(owner),
        "select pagefold_book_club_leave($1) as left",
        "left",
        [handle],
      );
      return json(200, { left: left ?? {} }, cors);
    }

    const clubMatch = /^\/v1\/community\/clubs\/shared\/([^/]+)$/.exec(path);
    if (clubMatch) {
      if (method !== "GET") return json(405, { error: "A book club is read with GET." }, cors);
      const handle = decodePart(clubMatch[1] ?? "");
      if (handle === null || !handle.trim()) return json(404, { error: "No such book club." }, cors);
      const club = await one(db, owner, "select pagefold_book_club_get($1) as club", "club", [handle]);
      if (!club) return json(404, { error: "No such book club." }, cors);
      return json(200, { club }, cors);
    }

    // -----------------------------------------------------------------------
    // Follows, author updates and the feed
    // -----------------------------------------------------------------------

    if (path === "/v1/community/follows") {
      if (method === "GET") {
        const following = await one(db, requireOwner(owner), "select pagefold_follow_list() as following", "following");
        return json(200, { following: following ?? [] }, cors);
      }
      if (method === "POST") {
        const body = await readObject(request, MAX_SMALL_BODY);
        const slug = cleanText(body.slug, 120);
        const follow = flag(body.follow, true);
        if (!slug) return json(400, { error: "Give the author address." }, cors);
        const state = await one(
          db,
          requireOwner(owner),
          "select pagefold_follow_set($1, $2) as follow",
          "follow",
          [slug, follow],
        );
        return json(200, { follow: state ?? {} }, cors);
      }
      return json(405, { error: "Follows are read with GET and changed with POST." }, cors);
    }

    if (path === "/v1/community/authors/updates") {
      if (method === "GET") {
        const mine = await one(db, requireOwner(owner), "select pagefold_author_posts_mine() as updates", "updates");
        return json(200, { updates: mine ?? {} }, cors);
      }
      if (method === "POST") {
        const body = await readObject(request, MAX_SMALL_BODY);
        const text = cleanText(body.body, 4000, true);
        const post = await one(
          db,
          requireOwner(owner),
          "select pagefold_author_post_add($1) as update",
          "update",
          [text],
        );
        return json(200, { update: post ?? {} }, cors);
      }
      return json(405, { error: "Author updates are read with GET and posted with POST." }, cors);
    }

    const updateDeleteMatch = /^\/v1\/community\/authors\/updates\/([^/]+)$/.exec(path);
    if (updateDeleteMatch) {
      if (method !== "DELETE") return json(405, { error: "An author update is removed with DELETE." }, cors);
      const id = decodePart(updateDeleteMatch[1] ?? "");
      if (id === null) return json(400, { error: "That update id is not valid." }, cors);
      const removed = await one(
        db,
        requireOwner(owner),
        "select pagefold_author_post_delete($1) as removed",
        "removed",
        [id],
      );
      return json(200, { removed: removed ?? {} }, cors);
    }

    const authorUpdatesMatch = /^\/v1\/community\/authors\/([^/]+)\/updates$/.exec(path);
    if (authorUpdatesMatch) {
      if (method !== "GET") return json(405, { error: "Author updates are read with GET." }, cors);
      const handle = decodePart(authorUpdatesMatch[1] ?? "");
      if (handle === null || !handle.trim()) return json(404, { error: "No such author." }, cors);
      const url = new URL(request.url);
      const limit = queryNumber(url.searchParams.get("limit"), 20);
      if (!Number.isFinite(limit) || limit < 1 || limit > 50) {
        return json(400, { error: "Give a limit between 1 and 50." }, cors);
      }
      const updates = await one(
        db,
        owner,
        "select pagefold_author_posts_public($1, $2) as updates",
        "updates",
        [handle, limit],
      );
      if (!updates) return json(404, { error: "No such author." }, cors);
      return json(200, { updates }, cors);
    }

    const followStateMatch = /^\/v1\/community\/authors\/([^/]+)\/follow$/.exec(path);
    if (followStateMatch) {
      if (method !== "GET") return json(405, { error: "Follow state is read with GET." }, cors);
      const handle = decodePart(followStateMatch[1] ?? "");
      if (handle === null || !handle.trim()) return json(404, { error: "No such author." }, cors);
      const state = await one(db, owner, "select pagefold_follow_state($1) as follow", "follow", [handle]);
      return json(200, { follow: state ?? {} }, cors);
    }

    if (path === "/v1/community/feed") {
      if (method !== "GET") return json(405, { error: "The follower feed is read with GET." }, cors);
      const url = new URL(request.url);
      const limit = queryNumber(url.searchParams.get("limit"), 30);
      const offset = queryNumber(url.searchParams.get("offset"), 0);
      if (!Number.isFinite(limit) || limit < 1 || limit > 50) {
        return json(400, { error: "Give a limit between 1 and 50." }, cors);
      }
      if (!Number.isFinite(offset) || offset < 0) {
        return json(400, { error: "Give an offset of zero or more." }, cors);
      }
      const feed = await one(
        db,
        requireOwner(owner),
        "select pagefold_author_feed($1, $2) as feed",
        "feed",
        [limit, offset],
      );
      return json(200, { feed: feed ?? {} }, cors);
    }

    // -----------------------------------------------------------------------
    // Admin moderation (the SQL functions check the admin flag too)
    // -----------------------------------------------------------------------

    if (path === "/v1/community/moderation/queue") {
      if (method !== "GET") return json(405, { error: "The moderation queue is read with GET." }, cors);
      const url = new URL(request.url);
      const status = cleanText(url.searchParams.get("status") ?? "open", 20) || "open";
      const queue = await one(
        db,
        requireOwner(owner),
        "select pagefold_moderation_queue($1) as queue",
        "queue",
        [status],
      );
      return json(200, { queue: queue ?? {} }, cors);
    }

    const moderationActMatch = /^\/v1\/community\/moderation\/reports\/([^/]+)\/act$/.exec(path);
    if (moderationActMatch) {
      if (method !== "POST") return json(405, { error: "A moderation action is saved with POST." }, cors);
      const id = decodePart(moderationActMatch[1] ?? "");
      if (id === null) return json(400, { error: "That report id is not valid." }, cors);
      const body = await readObject(request, MAX_SMALL_BODY);
      const action = cleanText(body.action, 20);
      const reason = cleanText(body.reason, 1000, true);
      const result = await one(
        db,
        requireOwner(owner),
        "select pagefold_moderation_act($1, $2, $3) as moderation",
        "moderation",
        [id, action, reason],
      );
      return json(200, { moderation: result ?? {} }, cors);
    }

    if (path === "/v1/community/moderation/audit") {
      if (method !== "GET") return json(405, { error: "The moderation audit is read with GET." }, cors);
      const url = new URL(request.url);
      const limit = queryNumber(url.searchParams.get("limit"), 100);
      if (!Number.isFinite(limit) || limit < 1 || limit > 200) {
        return json(400, { error: "Give a limit between 1 and 200." }, cors);
      }
      const entries = await one(
        db,
        requireOwner(owner),
        "select pagefold_moderation_audit($1) as entries",
        "entries",
        [limit],
      );
      return json(200, { entries: entries ?? [] }, cors);
    }

    return json(404, { error: "There is no such community address." }, cors);
  } catch (error) {
    return failureAnswer(error, cors);
  }
}
