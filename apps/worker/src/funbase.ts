// Funbase routes: one fanbase per author, author posts, reader comments with
// one level of replies and like/love reactions, reports, bans, the review
// queue, the account comment lock and the admin moderation tools.
//
// Public reads run signed out. Writes use the session owner from the cookie
// and never take a user id from the body. Postgres enforces ownership, the
// verified email, the rate limits, bans and the admin flag; this file maps the
// answer to JSON and HTTP. The comment word filter, the link limit and the IP
// rate limits are applied here before the add function runs.

import { clientAddress } from "./client-ip.ts";
import type { ProxyEnv } from "./client-ip.ts";
import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";
import { commentFilter, countLinks, MAX_COMMENT_LINKS } from "./funbase-filter.ts";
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

export interface FunbaseEnv extends ProxyEnv {}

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
  if (failure.code === "28000") return json(401, { error: failure.message || "Sign in first." }, cors);
  if (failure.code === "42501") return json(403, { error: failure.message || "You cannot do that." }, cors);
  if (failure.code === "P0002") {
    return json(404, { error: failure.message || "That record was not found." }, cors);
  }
  if (failure.code === "PT429") {
    return json(
      429,
      { error: failure.message || "You are posting too fast. Wait a minute and try again." },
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

async function one(
  db: Db,
  owner: string | null,
  text: string,
  field: string,
  values: unknown[] = [],
): Promise<unknown> {
  const rows = await db.run(owner, [{ text, values }]);
  return parseRow(rows, 0, field);
}

/// Handle every `/v1/funbase/*` route. Returns null when the path is not one.
export async function handleFunbase(
  request: Request,
  path: string,
  db: Db,
  owner: string | null,
  cors: Record<string, string>,
  env: FunbaseEnv = {},
): Promise<Response | null> {
  if (path !== "/v1/funbase" && !path.startsWith("/v1/funbase/")) {
    return null;
  }
  const method = request.method;
  try {
    // -----------------------------------------------------------------------
    // Public reads
    // -----------------------------------------------------------------------

    if (path === "/v1/funbase/list") {
      if (method !== "GET") return json(405, { error: "The fanbase list is read with GET." }, cors);
      const url = new URL(request.url);
      const query = cleanText(url.searchParams.get("q") ?? "", 100);
      const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
      const offsetRaw = Number.parseInt(url.searchParams.get("offset") ?? "", 10);
      const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 50) : 24;
      const offset = Number.isFinite(offsetRaw) ? Math.max(offsetRaw, 0) : 0;
      const data = await one(
        db,
        owner,
        "select pagefold_funbase_list($1, $2, $3) as list",
        "list",
        [query, limit, offset],
      );
      return json(200, data as Record<string, unknown>, cors);
    }

    const publicMatch = /^\/v1\/funbase\/public\/([^/]+)$/.exec(path);
    if (publicMatch) {
      if (method !== "GET") return json(405, { error: "A fanbase is read with GET." }, cors);
      const slug = decodePart(publicMatch[1] ?? "");
      if (slug === null || !slug.trim()) return json(404, { error: "No such fanbase." }, cors);
      const data = await one(db, owner, "select pagefold_funbase_public($1) as fanbase", "fanbase", [slug]);
      if (!data) return json(404, { error: "No such fanbase." }, cors);
      return json(200, data as Record<string, unknown>, cors);
    }

    const authorMatch = /^\/v1\/funbase\/author\/([^/]+)$/.exec(path);
    if (authorMatch) {
      if (method !== "GET") return json(405, { error: "A fanbase summary is read with GET." }, cors);
      const slug = decodePart(authorMatch[1] ?? "");
      if (slug === null || !slug.trim()) return json(404, { error: "No such author." }, cors);
      const data = await one(db, owner, "select pagefold_funbase_for_author($1) as fanbase", "fanbase", [slug]);
      if (!data) return json(404, { error: "This author has no fanbase yet." }, cors);
      return json(200, data as Record<string, unknown>, cors);
    }

    const commentsMatch = /^\/v1\/funbase\/posts\/([^/]+)\/comments$/.exec(path);
    if (commentsMatch) {
      const postId = decodePart(commentsMatch[1] ?? "");
      if (postId === null || !postId.trim()) return json(404, { error: "No such post." }, cors);
      if (method === "GET") {
        const data = await one(
          db,
          owner,
          "select pagefold_funbase_post_comments($1) as comments",
          "comments",
          [postId],
        );
        if (!data) return json(404, { error: "No such post." }, cors);
        return json(200, data as Record<string, unknown>, cors);
      }
      if (method === "POST") {
        const caller = requireOwner(owner);
        const body = await readObject(request, MAX_SMALL_BODY);
        const text = cleanText(body.body, 1000, true);
        const parent = cleanText(body.parent_id, 120);
        if (!text) return json(400, { error: "Write a comment first." }, cors);
        if (text.length > 1000) {
          return json(400, { error: "A comment can be at most 1000 characters." }, cors);
        }
        const result = commentFilter.check(text);
        if (!result.ok) {
          return json(422, { error: result.reason || "This comment was not posted.", blocked: true }, cors);
        }
        const links = countLinks(text);
        if (links > MAX_COMMENT_LINKS) {
          return json(
            422,
            { error: `A comment can hold at most ${String(MAX_COMMENT_LINKS)} links.`, blocked: true },
            cors,
          );
        }
        const ip = clientAddress(request, env);
        const comment = await one(
          db,
          caller,
          "select pagefold_funbase_comment_add($1, $2, $3, $4, $5, $6) as comment",
          "comment",
          [postId, parent, text, ip, links > 0 || result.flagged === true, links],
        );
        return json(201, { comment: comment ?? {} }, cors);
      }
      return json(405, { error: "Comments are read with GET and posted with POST." }, cors);
    }

    // -----------------------------------------------------------------------
    // Signed in author routes
    // -----------------------------------------------------------------------

    if (path === "/v1/funbase/mine") {
      if (method !== "GET") return json(405, { error: "Your fanbase is read with GET." }, cors);
      const data = await one(db, requireOwner(owner), "select pagefold_funbase_mine() as fanbase", "fanbase");
      return json(200, data ?? {}, cors);
    }

    if (path === "/v1/funbase/save") {
      if (method !== "POST" && method !== "PUT") {
        return json(405, { error: "A fanbase is saved with POST." }, cors);
      }
      const body = await readObject(request, MAX_SMALL_BODY);
      const id = cleanText(body.id, 80);
      const name = cleanText(body.name, 160);
      const description = cleanText(body.description, 1000);
      const slug = cleanText(body.slug, 80);
      const saved = await one(
        db,
        requireOwner(owner),
        "select pagefold_funbase_save($1, $2, $3, $4) as fanbase",
        "fanbase",
        [id, name, description, slug],
      );
      return json(200, { fanbase: saved ?? {} }, cors);
    }

    if (path === "/v1/funbase/posts") {
      if (method !== "POST") return json(405, { error: "A post is saved with POST." }, cors);
      const body = await readObject(request, MAX_SMALL_BODY);
      const id = cleanText(body.id, 80);
      const title = cleanText(body.title, 240);
      const text = cleanText(body.body, 8000, true);
      const saved = await one(
        db,
        requireOwner(owner),
        "select pagefold_funbase_post_save($1, $2, $3) as post",
        "post",
        [id, title, text],
      );
      return json(200, { post: saved ?? {} }, cors);
    }

    const pinMatch = /^\/v1\/funbase\/posts\/([^/]+)\/pin$/.exec(path);
    if (pinMatch) {
      if (method !== "POST") return json(405, { error: "A post is pinned with POST." }, cors);
      const id = decodePart(pinMatch[1] ?? "");
      if (id === null) return json(400, { error: "That post id is not valid." }, cors);
      const body = await readObject(request, MAX_SMALL_BODY);
      const pinned = flag(body.pinned, true);
      const saved = await one(
        db,
        requireOwner(owner),
        "select pagefold_funbase_post_pin($1, $2) as post",
        "post",
        [id, pinned],
      );
      return json(200, { post: saved ?? {} }, cors);
    }

    const postMatch = /^\/v1\/funbase\/posts\/([^/]+)$/.exec(path);
    if (postMatch) {
      if (method !== "DELETE") return json(405, { error: "A post is deleted with DELETE." }, cors);
      const id = decodePart(postMatch[1] ?? "");
      if (id === null) return json(400, { error: "That post id is not valid." }, cors);
      const removed = await one(
        db,
        requireOwner(owner),
        "select pagefold_funbase_post_delete($1) as removed",
        "removed",
        [id],
      );
      return json(200, { removed: removed ?? {} }, cors);
    }

    if (path === "/v1/funbase/join") {
      if (method !== "POST") return json(405, { error: "Membership is changed with POST." }, cors);
      const body = await readObject(request, MAX_SMALL_BODY);
      const slug = cleanText(body.slug, 80);
      if (!slug) return json(400, { error: "Give the fanbase address." }, cors);
      const join = flag(body.join, true);
      const saved = await one(
        db,
        requireOwner(owner),
        "select pagefold_funbase_join($1, $2) as join",
        "join",
        [slug, join],
      );
      return json(200, { join: saved ?? {} }, cors);
    }

    const reactMatch = /^\/v1\/funbase\/comments\/([^/]+)\/react$/.exec(path);
    if (reactMatch) {
      if (method !== "POST") return json(405, { error: "A reaction is changed with POST." }, cors);
      const id = decodePart(reactMatch[1] ?? "");
      if (id === null) return json(400, { error: "That comment id is not valid." }, cors);
      const body = await readObject(request, MAX_SMALL_BODY);
      const kind = cleanText(body.kind, 20);
      const saved = await one(
        db,
        requireOwner(owner),
        "select pagefold_funbase_react($1, $2) as reaction",
        "reaction",
        [id, kind],
      );
      return json(200, { reaction: saved ?? {} }, cors);
    }

    const moderateMatch = /^\/v1\/funbase\/comments\/([^/]+)\/moderate$/.exec(path);
    if (moderateMatch) {
      if (method !== "POST") return json(405, { error: "Moderation is saved with POST." }, cors);
      const id = decodePart(moderateMatch[1] ?? "");
      if (id === null) return json(400, { error: "That comment id is not valid." }, cors);
      const body = await readObject(request, MAX_SMALL_BODY);
      const action = cleanText(body.action, 20);
      const reason = cleanText(body.reason, 300);
      const saved = await one(
        db,
        requireOwner(owner),
        "select pagefold_funbase_comment_moderate($1, $2, $3) as moderation",
        "moderation",
        [id, action, reason],
      );
      return json(200, { moderation: saved ?? {} }, cors);
    }

    const reportMatch = /^\/v1\/funbase\/comments\/([^/]+)\/report$/.exec(path);
    if (reportMatch) {
      if (method !== "POST") return json(405, { error: "A report is sent with POST." }, cors);
      const id = decodePart(reportMatch[1] ?? "");
      if (id === null) return json(400, { error: "That comment id is not valid." }, cors);
      const body = await readObject(request, MAX_SMALL_BODY);
      const reason = cleanText(body.reason, 20);
      const detail = cleanText(body.detail, 1000);
      const saved = await one(
        db,
        requireOwner(owner),
        "select pagefold_funbase_report_add($1, $2, $3) as report",
        "report",
        [id, reason, detail],
      );
      const held = (saved as Record<string, unknown> | null) ?? {};
      return json(
        200,
        { report: (held.report as Record<string, unknown> | undefined) ?? {}, already_open: held.already_open === true },
        cors,
      );
    }

    const commentMatch = /^\/v1\/funbase\/comments\/([^/]+)$/.exec(path);
    if (commentMatch) {
      if (method !== "DELETE") return json(405, { error: "A comment is deleted with DELETE." }, cors);
      const id = decodePart(commentMatch[1] ?? "");
      if (id === null) return json(400, { error: "That comment id is not valid." }, cors);
      const removed = await one(
        db,
        requireOwner(owner),
        "select pagefold_funbase_comment_delete($1) as removed",
        "removed",
        [id],
      );
      return json(200, { removed: removed ?? {} }, cors);
    }

    if (path === "/v1/funbase/ban") {
      if (method !== "POST") return json(405, { error: "A ban is saved with POST." }, cors);
      const body = await readObject(request, MAX_SMALL_BODY);
      const userId = cleanText(body.user_id, 120);
      const reason = cleanText(body.reason, 300);
      const saved = await one(
        db,
        requireOwner(owner),
        "select pagefold_funbase_ban($1, $2) as ban",
        "ban",
        [userId, reason],
      );
      return json(200, { ban: saved ?? {} }, cors);
    }

    if (path === "/v1/funbase/queue") {
      if (method !== "GET") return json(405, { error: "The review queue is read with GET." }, cors);
      const url = new URL(request.url);
      const slug = cleanText(url.searchParams.get("slug") ?? "", 80);
      const data = await one(
        db,
        requireOwner(owner),
        "select pagefold_funbase_queue($1) as queue",
        "queue",
        [slug],
      );
      return json(200, { queue: data ?? {} }, cors);
    }

    const adminActMatch = /^\/v1\/funbase\/admin\/reports\/([^/]+)\/act$/.exec(path);
    if (adminActMatch) {
      if (method !== "POST") return json(405, { error: "A moderation action is saved with POST." }, cors);
      const id = decodePart(adminActMatch[1] ?? "");
      if (id === null) return json(400, { error: "That report id is not valid." }, cors);
      const body = await readObject(request, MAX_SMALL_BODY);
      const action = cleanText(body.action, 20);
      const reason = cleanText(body.reason, 300);
      const saved = await one(
        db,
        requireOwner(owner),
        "select pagefold_funbase_admin_act($1, $2, $3) as moderation",
        "moderation",
        [id, action, reason],
      );
      return json(200, { moderation: saved ?? {} }, cors);
    }

    if (path === "/v1/funbase/admin/lock") {
      if (method !== "POST") return json(405, { error: "An account lock is saved with POST." }, cors);
      const body = await readObject(request, MAX_SMALL_BODY);
      const userId = cleanText(body.user_id, 120);
      const locked = flag(body.locked, true);
      const reason = cleanText(body.reason, 300);
      const saved = await one(
        db,
        requireOwner(owner),
        "select pagefold_funbase_account_lock($1, $2, $3) as lock",
        "lock",
        [userId, locked, reason],
      );
      return json(200, { lock: saved ?? {} }, cors);
    }

    return json(404, { error: "There is no such funbase address." }, cors);
  } catch (error) {
    return failureAnswer(error, cors);
  }
}
