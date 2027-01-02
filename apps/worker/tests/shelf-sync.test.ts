// The same account shelf on the desktop and in the browser.
//
// The account is made through the auth routes. The desktop signs in, keeps
// its token and replaces its shelf through the shelf route with a Bearer
// header, the way the desktop shelf backend does. The browser then signs in
// with the same email and password and reads the shelf through the web shelf
// code path, where the title, cover, place and last-read position must match.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";
import { entries, shelfOfDocument } from "../../desktop/src/platform/web-shelf.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const env: ApiEnv = {};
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
  for (const name of [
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
    "0020_brand_name.sql",
    "0021_telegram.sql",
    "0022_api_mcp.sql",
    "0023_api_mcp_hardening.sql",
    "0024_schema_migrations.sql",
    "0025_author_identity.sql",
    "0026_works_editions.sql",
    "0027_ledger_foundation.sql",
    "0028_entitlements_foundation.sql",
    "0029_upload_verification.sql",
    "0030_publishing_rights.sql",
    "0031_pricing.sql",
    "0032_series_export_public.sql",
    "0033_publish_review.sql",
    "0034_simulated_payments.sql",
    "0035_statements_payouts.sql",
    "0036_reader_library.sql",
    "0037_discovery.sql",
    "0038_ai_citations.sql",
    "0039_community.sql",
    "0040_comments.sql",
    "0041_author_posts.sql",
    "0042_hardening.sql",
    "0043_donations.sql",
    "0044_funbase.sql",
  ]) {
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

function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

function tokenOf(cookie: string): string {
  const match = /^pagefold_session=(.+)$/.exec(cookie);
  assert.ok(match?.[1], "the sign in set a session cookie");
  return match[1]!;
}

async function call(
  path: string,
  options: {
    method?: string;
    cookie?: string;
    token?: string;
    body?: unknown;
    ip?: string;
  } = {},
): Promise<{ status: number; body: Record<string, unknown>; response: Response }> {
  const headers: Record<string, string> = {};
  if (options.cookie) {
    headers.cookie = options.cookie;
  }
  if (options.token) {
    headers.authorization = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (options.ip) {
    headers["cf-connecting-ip"] = options.ip;
  }
  const response = await handleApi(
    new Request(`https://sync.test${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    env,
    async () => db,
  );
  assert.ok(response, `the service should answer ${path}`);
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    response,
  };
}

test("a book added by the desktop through the shelf route shows in the browser", async () => {
  const email = `sync-${Date.now()}@example.test`;
  const password = "a synced shelf password";
  const made = await call("/v1/auth/register", {
    method: "POST",
    body: { age_13: true, email, password },
    ip: "10.7.0.1",
  });
  assert.equal(made.status, 200);

  // The desktop signs in and keeps the Bearer token.
  const desktopSignIn = await call("/v1/auth/login", {
    method: "POST",
    body: { age_13: true, email, password },
    ip: "10.7.0.2",
  });
  assert.equal(desktopSignIn.status, 200);
  const desktopToken = tokenOf(cookieOf(desktopSignIn.response));
  const desktopShelf = {
    schema_version: 3,
    books: [
      {
        id: "book-mac-1",
        title: "A Book From The Mac",
        author: "Mac Writer",
        format: "epub",
        location: "/Users/reader/Documents/mac.epub",
        source: "local_file",
        added_at: 1700000000,
        last_read: 1700000100,
        cover_path:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=",
        collections: ["c-1"],
        from_store: null,
      },
    ],
    collections: [{ id: "c-1", name: "Evening", order: 0 }],
    positions: [
      {
        book: "book-mac-1",
        chapter: 2,
        block: 7,
        percent: 0.42,
        updated_at: 1700000100,
      },
    ],
    highlights: [],
    notes: [],
    bookmarks: [],
    ratings: [],
    settings: {
      theme: "paper",
      font: "serif",
      size: 18,
      line_height: 1.5,
      margin: 1,
      layout: "single",
      extra: {},
    },
    saved_pages: [],
    sessions: [],
  };
  const added = await call("/v1/shelf", {
    method: "PUT",
    token: desktopToken,
    body: desktopShelf,
  });
  assert.equal(added.status, 200);

  // The browser signs in with the same email and password, then reads the
  // shelf through its own cookie route and its own web shelf mapping.
  const webSignIn = await call("/v1/auth/login", {
    method: "POST",
    body: { age_13: true, email, password },
    ip: "10.7.0.3",
  });
  assert.equal(webSignIn.status, 200);
  const webCookie = cookieOf(webSignIn.response);
  const read = await call("/v1/shelf", { cookie: webCookie });
  assert.equal(read.status, 200);

  const state = shelfOfDocument(read.body as never);
  const list = entries(state);
  assert.equal(list.length, 1);
  const entry = list[0]!;
  assert.equal(entry.title, "A Book From The Mac");
  assert.equal(entry.author, "Mac Writer");
  assert.equal(entry.cover?.media_type, "image/png");
  assert.ok(entry.cover?.data_base64.startsWith("iVBORw0KGgo"), "the real cover came from stored metadata");
  assert.equal(entry.position.chapter, 2);
  assert.equal(entry.position.page, 7);
  assert.equal(entry.position.percent, 0.42);
  assert.equal(entry.last_opened, 1700000100);
  assert.equal(entry.missing, true, "a Mac file that cannot be fetched in the browser is marked missing");
  assert.equal(entry.collections.includes("c-1"), true);

  // Another account never sees this shelf.
  const otherEmail = `sync-other-${Date.now()}@example.test`;
  const other = await call("/v1/auth/register", {
    method: "POST",
    body: { age_13: true, email: otherEmail, password },
    ip: "10.7.1.1",
  });
  assert.equal(other.status, 200);
  const otherSignIn = await call("/v1/auth/login", {
    method: "POST",
    body: { email: otherEmail, password },
    ip: "10.7.1.2",
  });
  const otherRead = await call("/v1/shelf", { cookie: cookieOf(otherSignIn.response) });
  assert.equal(otherRead.status, 200);
  assert.deepEqual(entries(shelfOfDocument(otherRead.body as never)), []);
});

test("web settings, appearance and store text survive the database round trip", async () => {
  const email = `web-settings-${Date.now()}@example.test`;
  const password = "a web settings password";
  const registered = await call("/v1/auth/register", {
    method: "POST",
    body: { age_13: true, email, password },
    ip: "10.8.0.1",
  });
  assert.equal(registered.status, 200);
  const signedIn = await call("/v1/auth/login", {
    method: "POST",
    body: { age_13: true, email, password },
    ip: "10.8.0.2",
  });
  assert.equal(signedIn.status, 200);
  const cookie = cookieOf(signedIn.response);
  const settings = {
    version: 2,
    font_family: "sans",
    font: "sans",
    font_size: 24,
    font_weight: 600,
    line_height: 1.9,
    text_width: 700,
    page_margin: 88,
    alignment: "left",
    hyphenation: false,
    indent: 2,
    paragraph_spacing: 0.5,
    paragraph_indent: false,
    theme: "dark",
    spread: true,
    turn: "fade",
    animation_ms: 320,
    reduced_motion: true,
    page_turn_sound: true,
    reader_service: false,
    voice: "",
    voice_speed: 1.25,
    voice_pitch: 0.9,
  };
  const path = "/store-book/book.epub";
  const shelf = {
    schema_version: 3,
    books: [
      {
        id: path,
        title: "Store Book",
        author: "Store Writer",
        format: "epub",
        location: path,
        source: "local_file",
        added_at: 1700000200,
        last_read: 1700000300,
        cover_path: null,
        collections: [],
        from_store: null,
      },
    ],
    collections: [],
    positions: [],
    highlights: [],
    notes: [],
    bookmarks: [],
    ratings: [],
    settings: {
      theme: "dark",
      font: "sans",
      size: 24,
      line_height: 1.9,
      margin: 1,
      layout: "spread",
      extra: {
        pagefold_web_settings: JSON.stringify(settings),
        pagefold_web_theme: "nord",
        pagefold_web_name: "Artem",
      },
    },
    saved_pages: [
      {
        id: `page-${path}`,
        url: path,
        title: "Store Book",
        blocks: [{ type: "paragraph", content: { text: "Stored words.", spans: [] } }],
        chapters: [
          {
            title: "One",
            blocks: [{ type: "paragraph", content: { text: "Stored words.", spans: [] } }],
          },
        ],
        saved_at: 1700000200,
        next: null,
      },
    ],
    sessions: [],
  };
  const saved = await call("/v1/shelf", { method: "PUT", cookie, body: shelf });
  assert.equal(saved.status, 200);
  const read = await call("/v1/shelf", { cookie });
  assert.equal(read.status, 200);
  const raw = read.body as { settings?: { extra?: Record<string, unknown> } };
  assert.equal(typeof raw.settings?.extra?.pagefold_web_settings, "string");
  const state = shelfOfDocument(read.body as never);
  assert.equal(state.theme, "nord");
  assert.equal(state.name, "Artem");
  assert.equal(state.settings.font_size, 24);
  assert.equal(state.settings.page_margin, 88);
  assert.equal(state.settings.spread, true);
  const entry = entries(state)[0]!;
  assert.equal(entry.title, "Store Book");
  assert.equal(entry.missing, false, "the saved text opens the store book after a reload");
  assert.equal(state.books[path]?.document.chapters[0]?.blocks.length, 1);
});

test("the newest theme wins when an older shelf save arrives later", async () => {
  const email = `theme-${Date.now()}@example.test`;
  const password = "a synced theme password";
  await call("/v1/auth/register", {
    method: "POST",
    body: { age_13: true, email, password },
    ip: "10.9.0.1",
  });
  const signedIn = await call("/v1/auth/login", {
    method: "POST",
    body: { age_13: true, email, password },
    ip: "10.9.0.2",
  });
  const cookie = cookieOf(signedIn.response);
  const shelfWith = (theme: string, stamp: number) => ({
    schema_version: 3,
    books: [],
    collections: [],
    positions: [],
    highlights: [],
    notes: [],
    bookmarks: [],
    ratings: [],
    saved_pages: [],
    sessions: [],
    settings: {
      theme: "dark",
      font: "serif",
      size: 18,
      line_height: 1.5,
      margin: 1,
      layout: "single",
      extra: { pagefold_web_theme: theme, theme_updated_at: stamp },
    },
  });
  const newer = await call("/v1/shelf", {
    method: "PUT",
    cookie,
    body: shelfWith("leather", 2000),
  });
  assert.equal(newer.status, 200);
  const older = await call("/v1/shelf", {
    method: "PUT",
    cookie,
    body: shelfWith("night", 1000),
  });
  assert.equal(older.status, 200);
  const read = await call("/v1/shelf", { cookie });
  const state = shelfOfDocument(read.body as never);
  assert.equal(state.theme, "leather", "the older theme did not overwrite the newer one");
  const newerAgain = await call("/v1/shelf", {
    method: "PUT",
    cookie,
    body: shelfWith("paper", 3000),
  });
  assert.equal(newerAgain.status, 200);
  const after = await call("/v1/shelf", { cookie });
  assert.equal(shelfOfDocument(after.body as never).theme, "paper");
});
