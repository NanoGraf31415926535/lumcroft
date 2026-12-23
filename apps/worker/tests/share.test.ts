// Share codes and share links for published Pagefold books: generation,
// uniqueness, resolution, unpublished behavior and paid gating. The database
// is PGlite with every migration the deployed Worker runs.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { handleApi, type ApiEnv } from "../src/api.ts";
import type { Db, Query } from "../src/db.ts";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "db", "migrations");
const appRole = "pagefold_app";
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
];

const CODE_PATTERN = /^[A-HJ-KM-NP-Z2-9]{6}$/;
const BLOCKED = [
  "FUCK", "SHIT", "CUNT", "DICK", "COCK", "PISS", "SLUT", "WHORE", "RAPE",
  "NAZI", "FAG", "SEX", "ASS", "TIT", "PORN", "KKK", "SPIC", "CHINK", "NIG",
  "JAP", "WOP", "DAGO", "KIKE", "GOOK", "TWAT", "PRICK", "ARSE", "BOOB",
  "TURD", "CRAP", "PENIS", "VAGINA", "RACIST",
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
  } = {},
): Promise<Answer> {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  headers["cf-connecting-ip"] = options.ip ?? nextIp();
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const response = await handleApi(
    new Request(`https://share.test${path}`, {
      method: options.method ?? (options.body !== undefined ? "POST" : "GET"),
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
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
    title: "The Share Book",
    author: "A. Writer",
    description: "A short book for sharing.",
    language: "en",
    categories: ["Fiction"],
    tags: ["share"],
    is_free: false,
    price_pence: 499,
    feedback_consent_reddit: false,
    file_name: "share-book.pdf",
    file_base64: PDF_BASE64,
    document: makeDocument("share"),
    ...overrides,
  };
}

async function acceptTerms(cookie: string): Promise<void> {
  const answer = await call("/v1/publisher/terms", {
    cookie,
    body: { version: "2026-12-16", display_name: "Share Press" },
  });
  assert.equal(answer.status, 200);
}

async function uploadBook(cookie: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const created = await call("/v1/publisher/books", { cookie, body: bookBody(overrides) });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return String((created.body.book as Record<string, unknown>).id);
}

async function approveBook(adminCookie: string, bookId: string): Promise<void> {
  const approved = await call(`/v1/admin/publisher/books/${bookId}/approve`, {
    cookie: adminCookie,
    body: {},
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
}

async function shareCodeOf(bookId: string): Promise<string | null> {
  const rows = await pg.query<{ share_code: string | null }>(
    "select share_code from pagefold_publisher_books where id = $1",
    [bookId],
  );
  return rows.rows[0]?.share_code ?? null;
}

test("share code generator uses the safe alphabet and skips offensive words", async () => {
  const rows = await pg.query<{ code: string }>(
    "select pagefold_generate_share_code() as code from generate_series(1, 300)",
  );
  const codes = rows.rows.map((row) => row.code);
  assert.equal(codes.length, 300);
  for (const code of codes) {
    assert.match(code, CODE_PATTERN, `bad code ${code}`);
    assert.doesNotMatch(code, /[01OIL]/, `look-alike in ${code}`);
    for (const word of BLOCKED) {
      assert.ok(!code.includes(word), `offensive word ${word} in ${code}`);
    }
  }
  assert.equal(new Set(codes).size, codes.length, "300 generated codes should be unique");
});

test("approval makes one code, kept through edits, unpublish and republish", async () => {
  const publisher = await accountFor("share.writer@example.com", "writer long password 42", "publisher");
  const admin = await accountFor("site.admin@example.com", "admin long password 42", "reader", true);
  await acceptTerms(publisher.cookie);
  const bookId = await uploadBook(publisher.cookie);
  assert.equal(await shareCodeOf(bookId), null, "a draft has no share code yet");

  const submitted = await call(`/v1/publisher/books/${bookId}/submit`, {
    cookie: publisher.cookie,
    body: {},
  });
  assert.equal(submitted.status, 200);
  assert.equal(await shareCodeOf(bookId), null, "a pending book has no share code yet");

  await approveBook(admin.cookie, bookId);
  const code = await shareCodeOf(bookId);
  assert.ok(code, "approval makes a share code");
  assert.match(code, CODE_PATTERN);

  // The store list and details carry the code and the clean share link.
  const listed = await call("/v1/store/books");
  const listedBook = (listed.body.books as Record<string, unknown>[]).find((row) => row.id === bookId);
  assert.equal(listedBook?.share_code, code);
  assert.equal(listedBook?.share_url, `/b/${code}`);
  const detail = await call(`/v1/store/books/${bookId}`);
  assert.equal((detail.body.book as Record<string, unknown>).share_code, code);
  assert.equal((detail.body.book as Record<string, unknown>).share_url, `/b/${code}`);

  // The public share endpoint resolves the code signed out, in any case.
  const shared = await call(`/v1/share/${code}`);
  assert.equal(shared.status, 200);
  const sharedBook = shared.body.book as Record<string, unknown>;
  assert.equal(sharedBook.id, bookId);
  assert.equal(sharedBook.share_code, code);
  assert.equal(sharedBook.title, "The Share Book");
  assert.equal(sharedBook.author, "A. Writer");
  assert.equal(sharedBook.description, "A short book for sharing.");
  assert.equal(sharedBook.price_pence, 499);
  assert.equal(sharedBook.is_free, false);
  assert.ok(sharedBook.preview, "the share page has the free preview");
  assert.equal(sharedBook.can_read, false);
  assert.equal(sharedBook.owned, false);
  const lower = await call(`/v1/share/${code.toLowerCase()}`);
  assert.equal(lower.status, 200);
  assert.equal((lower.body.book as Record<string, unknown>).id, bookId);

  // The publisher dashboard shows the same code and link.
  const dashboard = await call("/v1/publisher/dashboard", { cookie: publisher.cookie });
  assert.equal(dashboard.status, 200);
  const dashBook = (dashboard.body.books as Record<string, unknown>[]).find((row) => row.id === bookId);
  assert.equal(dashBook?.share_code, code);
  assert.equal(dashBook?.share_url, `/b/${code}`);

  // A description edit keeps the book approved and keeps the same code.
  const editedDescription = await call(`/v1/publisher/books/${bookId}`, {
    method: "PUT",
    cookie: publisher.cookie,
    body: bookBody({ description: "An edited description." }),
  });
  assert.equal(editedDescription.status, 200);
  assert.equal((editedDescription.body.book as Record<string, unknown>).status, "approved");
  assert.equal(await shareCodeOf(bookId), code);
  const afterDescription = await call(`/v1/share/${code}`);
  assert.equal(afterDescription.status, 200);
  assert.equal((afterDescription.body.book as Record<string, unknown>).description, "An edited description.");

  // A title edit sends the book back to review; the old link is not found
  // until it is approved again, and then the same code works.
  const editedTitle = await call(`/v1/publisher/books/${bookId}`, {
    method: "PUT",
    cookie: publisher.cookie,
    body: bookBody({ title: "The Share Book, Second Edition" }),
  });
  assert.equal(editedTitle.status, 200);
  assert.equal((editedTitle.body.book as Record<string, unknown>).status, "pending");
  assert.equal(await shareCodeOf(bookId), code);
  const whilePending = await call(`/v1/share/${code}`);
  assert.equal(whilePending.status, 404);
  await approveBook(admin.cookie, bookId);
  assert.equal(await shareCodeOf(bookId), code);
  const afterTitle = await call(`/v1/share/${code}`);
  assert.equal(afterTitle.status, 200);
  assert.equal((afterTitle.body.book as Record<string, unknown>).title, "The Share Book, Second Edition");

  // Unpublishing hides the link and the store; republishing brings both back.
  const unpublished = await call(`/v1/publisher/books/${bookId}/unpublish`, {
    cookie: publisher.cookie,
    body: {},
  });
  assert.equal(unpublished.status, 200);
  assert.equal((unpublished.body.book as Record<string, unknown>).status, "unpublished");
  assert.equal(await shareCodeOf(bookId), code);
  const whileUnpublished = await call(`/v1/share/${code}`);
  assert.equal(whileUnpublished.status, 404);
  const storeWhileUnpublished = await call("/v1/store/books");
  assert.equal((storeWhileUnpublished.body.books as unknown[]).length, 0);
  const detailWhileUnpublished = await call(`/v1/store/books/${bookId}`);
  assert.equal(detailWhileUnpublished.status, 404);

  const resubmitted = await call(`/v1/publisher/books/${bookId}/submit`, {
    cookie: publisher.cookie,
    body: {},
  });
  assert.equal(resubmitted.status, 200);
  await approveBook(admin.cookie, bookId);
  assert.equal(await shareCodeOf(bookId), code);
  const afterRepublish = await call(`/v1/share/${code}`);
  assert.equal(afterRepublish.status, 200);
  assert.equal((afterRepublish.body.book as Record<string, unknown>).id, bookId);
});

test("share codes are unique and the database refuses duplicates and look-alikes", async () => {
  const publisher = await accountFor("unique.writer@example.com", "writer long password 42", "publisher");
  const admin = await accountFor("site.admin@example.com", "admin long password 42", "reader", true);
  await acceptTerms(publisher.cookie);
  const firstId = await uploadBook(publisher.cookie, { title: "First Share Book" });
  const secondId = await uploadBook(publisher.cookie, { title: "Second Share Book" });
  for (const id of [firstId, secondId]) {
    const submitted = await call(`/v1/publisher/books/${id}/submit`, { cookie: publisher.cookie, body: {} });
    assert.equal(submitted.status, 200);
    await approveBook(admin.cookie, id);
  }
  const firstCode = await shareCodeOf(firstId);
  const secondCode = await shareCodeOf(secondId);
  assert.ok(firstCode && secondCode);
  assert.notEqual(firstCode, secondCode);

  const firstShare = await call(`/v1/share/${firstCode}`);
  const secondShare = await call(`/v1/share/${secondCode}`);
  assert.equal((firstShare.body.book as Record<string, unknown>).id, firstId);
  assert.equal((secondShare.body.book as Record<string, unknown>).id, secondId);

  await assert.rejects(
    pg.query("update pagefold_publisher_books set share_code = $1 where id = $2", [firstCode, secondId]),
    (error: { code?: string }) => error.code === "23505",
    "the unique index refuses a duplicate code",
  );
  await assert.rejects(
    pg.query("update pagefold_publisher_books set share_code = 'ABC0EF' where id = $1", [firstId]),
    (error: { code?: string }) => error.code === "23514",
    "the check constraint refuses look-alike characters",
  );
});

test("unknown, malformed and unpublished codes answer a friendly 404", async () => {
  const unknown = await call("/v1/share/ZZZZZZ");
  assert.equal(unknown.status, 404);
  assert.match(String(unknown.body.error), /not found/i);
  for (const path of ["/v1/share/ABC0EF", "/v1/share/ABC1EF", "/v1/share/", "/v1/share", "/v1/share/PF7K2M/extra"]) {
    const answer = await call(path);
    assert.equal(answer.status, 404, path);
    assert.match(String(answer.body.error), /not found/i);
  }
  const wrongMethod = await call("/v1/share/PF7K2M", { method: "POST", body: {} });
  assert.equal(wrongMethod.status, 405);
});

test("paid share page shows only the free preview and never the file", async () => {
  const publisher = await accountFor("paid.writer@example.com", "writer long password 42", "publisher");
  const reader = await accountFor("paid.reader@example.com", "reader long password 42", "reader");
  const admin = await accountFor("site.admin@example.com", "admin long password 42", "reader", true);
  await acceptTerms(publisher.cookie);
  const paidId = await uploadBook(publisher.cookie, { title: "Paid Share Book", is_free: false, price_pence: 499 });
  const freeId = await uploadBook(publisher.cookie, { title: "Free Share Book", is_free: true, price_pence: 0 });
  for (const id of [paidId, freeId]) {
    const submitted = await call(`/v1/publisher/books/${id}/submit`, { cookie: publisher.cookie, body: {} });
    assert.equal(submitted.status, 200);
    await approveBook(admin.cookie, id);
  }
  const paidCode = await shareCodeOf(paidId);
  const freeCode = await shareCodeOf(freeId);
  assert.ok(paidCode && freeCode);

  // Signed out and signed in as a reader who has not bought it: preview only.
  for (const cookie of [undefined, reader.cookie]) {
    const shared = await call(`/v1/share/${paidCode}`, { cookie });
    assert.equal(shared.status, 200);
    const book = shared.body.book as Record<string, unknown>;
    assert.equal(book.is_free, false);
    assert.equal(book.can_read, false);
    assert.equal(book.owned, false);
    assert.ok(book.preview, "the preview is present");
    assert.equal(book.document, undefined, "the full document is not in the share answer");
    assert.equal(book.file_data, undefined, "the file is not in the share answer");
    assert.ok(!JSON.stringify(shared.body).includes("file_data"));
    assert.ok(!JSON.stringify(shared.body).includes("document_json"));

    const file = await call(`/v1/store/books/${paidId}/file`, { cookie });
    assert.equal(file.status, 403);
    assert.equal(file.body.locked, true);
    const content = await call(`/v1/store/books/${paidId}/content`, { cookie });
    assert.equal(content.status, 200);
    assert.equal(content.body.full, false);
    assert.equal(content.body.document, undefined);
    assert.ok(content.body.preview);
  }

  // A free book opens in full from its share code, signed out.
  const freeShare = await call(`/v1/share/${freeCode}`);
  assert.equal(freeShare.status, 200);
  const freeBook = freeShare.body.book as Record<string, unknown>;
  assert.equal(freeBook.is_free, true);
  assert.equal(freeBook.price_pence, 0);
  assert.equal(freeBook.can_read, true);
  assert.equal(freeBook.document, undefined, "the share answer still carries metadata and preview only");
  const freeContent = await call(`/v1/store/books/${freeId}/content`);
  assert.equal(freeContent.status, 200);
  assert.equal(freeContent.body.full, true);
  assert.ok(freeContent.body.document);
  const freeFile = await call(`/v1/store/books/${freeId}/file`);
  assert.equal(freeFile.status, 200);
  assert.ok(Number(freeFile.body.bytes) > 0);
});
