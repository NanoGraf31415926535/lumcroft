// P1 Author Studio routes: overview, pricing, discounts, export, removal,
// series and the public work and series pages.
//
// Every signed in route reads the role and ownership from Postgres. A reader
// gets 403. An author sees only their own books and numbers. Public routes
// return approved listings only and carry the shared visitor limits.

import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";
import { positive } from "./limits.ts";
import {
  LICENCE_TEXT,
  LICENCE_POINTS,
  LICENCE_SENTENCE,
  LICENCE_VERSION,
  BodyError,
  cleanText,
  databaseStatus,
  json,
  parsePrice,
  parseRow,
  parseSample,
  publicLimit,
  readObject,
  samplePreview,
} from "./publisher-core.ts";
import type { PublisherEnv } from "./publisher-core.ts";
import { profileOf } from "./publisher-core.ts";

function decodePart(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function attachmentName(base: string): string {
  const clean = base.replace(/[^A-Za-z0-9._ -]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 80) || "book";
  return `${clean}.json`;
}

function jsonDownload(status: number, body: unknown, filename: string, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

interface PricingView {
  list_price_pence: number;
  sale_price_pence: number | null;
  sale_starts_at: string | null;
  sale_ends_at: string | null;
  current_price_pence: number;
  on_sale: boolean;
  sample_type: string;
  sample_percent: number;
  sample_mode: string;
  sample_chapter: string | null;
  preview: Record<string, unknown> | null;
  history: Record<string, unknown>[];
}

async function studioBookFor(db: Db, owner: string, id: string): Promise<Record<string, unknown> | null> {
  const rows = await db.run(owner, [{ text: "select pagefold_studio_overview() as overview" }]);
  const overview = (parseRow(rows, 0, "overview") as Record<string, unknown> | null) ?? {};
  const books = Array.isArray(overview.books) ? (overview.books as Record<string, unknown>[]) : [];
  return books.find((book) => book.id === id) ?? null;
}

function pricingAnswer(
  book: Record<string, unknown> | null,
  view: PricingView | null,
): Record<string, unknown> {
  if (!view) {
    return { book, pricing: null, history: [] };
  }
  const { history, ...pricing } = view;
  return { book, pricing, history: Array.isArray(history) ? history : [] };
}

/// Fetch the stored book row the caller may edit. Null when not found.
async function ownBook(
  db: Db,
  owner: string,
  id: string,
  admin: boolean,
): Promise<Record<string, unknown> | null> {
  const rows = await db.run(owner, [
    {
      text: `select id, publisher_id, title, author, format, word_count, document_json, preview_json,
                    sample_type, sample_percent, sample_mode, sample_chapter, validation_status
             from pagefold_publisher_books
             where id = $1 and (publisher_id = auth.user_id() or pagefold_is_admin())`,
      values: [id],
    },
  ]);
  const row = rows[0]?.[0] ?? null;
  if (!row) return null;
  if (!admin && String(row.publisher_id) !== owner) return null;
  return row;
}

async function pricingView(db: Db, owner: string, id: string): Promise<PricingView | null> {
  const rows = await db.run(owner, [
    { text: "select pagefold_book_pricing_view($1) as pricing", values: [id] },
  ]);
  return (parseRow(rows, 0, "pricing") as PricingView | null) ?? null;
}

/// Public work page and API. Returns null when no approved listing has this
/// work address, so the caller can try the signed in shelf route next.
export async function handlePublicWork(
  request: Request,
  path: string,
  env: PublisherEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response | null> {
  const match = /^\/v1\/books\/([^/]+)$/.exec(path);
  if (!match || request.method !== "GET") return null;
  const slug = decodePart(match[1] ?? "");
  if (slug === null || !/^[a-z0-9][a-z0-9-]{0,78}[a-z0-9]$/.test(slug)) return null;
  try {
    const db = await open();
    const rows = await db.run(null, [
      { text: "select pagefold_work_public($1) as book", values: [slug] },
    ]);
    const book = parseRow(rows, 0, "book") as Record<string, unknown> | null;
    if (!book) {
      // A work that exists but is not approved has no public page. An unknown
      // address may be a shelf book id, so the shelf route answers it.
      const known = await db.run(null, [
        { text: "select pagefold_work_slug_known($1) as known", values: [slug] },
      ]);
      const exists = (known[0]?.[0] as { known?: boolean } | undefined)?.known === true;
      return exists ? json(404, { error: "This book is not published." }, cors) : null;
    }
    const limited = await publicLimit(
      request,
      env,
      cors,
      open,
      "store",
      positive(env.STORE_RATE_PER_MINUTE, 120),
      positive(env.STORE_RATE_PER_HOUR, 1200),
      positive(env.STORE_DAILY_CAP, 20000),
    );
    if (limited) return limited;
    return json(200, { book }, cors);
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code === "42P01" || failure.code === "42883") return null;
    return databaseStatus(error, cors);
  }
}

/// Public series page. Only approved works of an active series are shown.
export async function handlePublicSeries(
  request: Request,
  path: string,
  env: PublisherEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response | null> {
  const match = /^\/v1\/series\/([^/]+)$/.exec(path);
  if (!match) return null;
  if (request.method !== "GET") {
    return json(405, { error: "A series page is read with GET." }, cors);
  }
  const slug = decodePart(match[1] ?? "");
  if (slug === null) return json(400, { error: "That series address is not valid." }, cors);
  const limited = await publicLimit(
    request,
    env,
    cors,
    open,
    "store",
    positive(env.STORE_RATE_PER_MINUTE, 120),
    positive(env.STORE_RATE_PER_HOUR, 1200),
    positive(env.STORE_DAILY_CAP, 20000),
  );
  if (limited) return limited;
  try {
    const db = await open();
    const rows = await db.run(null, [
      { text: "select pagefold_series_public($1) as series", values: [slug] },
    ]);
    const series = parseRow(rows, 0, "series") as Record<string, unknown> | null;
    if (!series) return json(404, { error: "No such series." }, cors);
    return json(200, { series }, cors);
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code === "42P01" || failure.code === "42883") {
      return json(404, { error: "No such series." }, cors);
    }
    return databaseStatus(error, cors);
  }
}

/// Signed in Studio routes: `/v1/studio/...`, `/v1/me/export`, series
/// management and the pricing, discount, export and removal routes of a book.
export async function handleStudio(
  request: Request,
  path: string,
  env: PublisherEnv,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response | null> {
  const claims =
    path === "/v1/studio/overview" ||
    path === "/v1/me/export" ||
    path.startsWith("/v1/author/series") ||
    /^\/v1\/publisher\/books\/[^/]+\/(pricing|discounts|export|removal)$/.test(path);
  if (!claims) return null;
  try {
    const profile = await profileOf(db, owner);
    const role = String(profile.role ?? "reader");
    const admin = role === "admin" || profile.is_admin === true;
    if (!admin && role !== "publisher") {
      return json(403, { error: "This part of Lumcroft is for publishers only." }, cors);
    }

    if (path === "/v1/studio/overview") {
      if (request.method !== "GET") {
        return json(405, { error: "The Studio overview is read with GET." }, cors);
      }
      const rows = await db.run(owner, [
        { text: "select pagefold_studio_overview() as overview" },
        { text: "select pagefold_publisher_dashboard($1, null) as dashboard", values: [owner] },
      ]);
      const overview = (parseRow(rows, 0, "overview") as Record<string, unknown>) ?? {};
      const dashboard = (parseRow(rows, 1, "dashboard") as Record<string, unknown>) ?? {};
      const statsById = new Map<string, Record<string, unknown>>();
      for (const row of Array.isArray(dashboard.books) ? (dashboard.books as Record<string, unknown>[]) : []) {
        if (row && typeof row.id === "string" && row.stats && typeof row.stats === "object") {
          statsById.set(row.id, row.stats as Record<string, unknown>);
        }
      }
      const emptyStats = {
        shelf_adds: 0,
        copies_bought: 0,
        revenue_pence: 0,
        readers_finished: 0,
        still_reading: 0,
        rating_count: 0,
        average_rating: 0,
        preview_reads: 0,
      };
      const rawBooks = Array.isArray(overview.books) ? (overview.books as Record<string, unknown>[]) : [];
      const books: Record<string, unknown>[] = rawBooks.map((book) => ({
        ...book,
        author: typeof book.pen_name === "string" && book.pen_name ? book.pen_name : book.author,
        is_free: book.is_free === true || Number(book.price_pence) === 0,
        stats: { ...emptyStats, ...(statsById.get(String(book.id)) ?? {}) },
      }));
      const counts = { total: books.length, draft: 0, pending: 0, approved: 0, unpublished: 0, removed: 0, rejected: 0 };
      for (const book of books) {
        const status = String(book.status ?? "");
        if (status === "draft" || status === "pending" || status === "approved" ||
            status === "unpublished" || status === "removed" || status === "rejected") {
          counts[status] += 1;
        }
      }
      const history = Array.isArray(overview.consents) ? (overview.consents as Record<string, unknown>[]) : [];
      const licenceHistory = history;
      const licenceRows = history.filter((entry) => entry.kind === "distribution_licence");
      const latestLicence = licenceRows[0] ?? null;
      const licenceAccepted =
        profile.terms_accepted === true ||
        licenceRows.some((entry) => String(entry.version) === LICENCE_VERSION);
      const licence = {
        version: LICENCE_VERSION,
        sentence: LICENCE_SENTENCE,
        points: LICENCE_POINTS,
        text: LICENCE_TEXT,
        accepted: licenceAccepted,
        accepted_version: latestLicence ? String(latestLicence.version) : (profile.terms_version ?? null),
        accepted_at: latestLicence ? latestLicence.accepted_at ?? null : (profile.terms_accepted_at ?? null),
        current: licenceAccepted,
        history: licenceHistory,
      };
      return json(200, {
        profile: { ...profile, terms_accepted: licenceAccepted },
        author: overview.author ?? null,
        licence,
        counts,
        books,
        removal_requests: Array.isArray(overview.removal_requests) ? overview.removal_requests : [],
        series: Array.isArray(overview.series) ? overview.series : [],
      }, cors);
    }

    if (path === "/v1/me/export") {
      if (request.method !== "GET") {
        return json(405, { error: "Your account export is read with GET." }, cors);
      }
      const rows = await db.run(owner, [{ text: "select pagefold_me_export() as export" }]);
      const exported = parseRow(rows, 0, "export") ?? {};
      return jsonDownload(200, exported, "lumcroft-account-export.json", cors);
    }

    if (path === "/v1/author/series" && request.method === "GET") {
      const rows = await db.run(owner, [{ text: "select pagefold_series_list() as series" }]);
      return json(200, { series: parseRow(rows, 0, "series") ?? [] }, cors);
    }

    if (path === "/v1/author/series" && request.method === "POST") {
      const body = await readObject(request, 64 * 1024);
      const workIds = Array.isArray(body.work_ids)
        ? body.work_ids.filter((value): value is string => typeof value === "string")
        : [];
      const rows = await db.run(owner, [
        {
          text: "select pagefold_series_save(null, $1, $2, $3, array(select jsonb_array_elements_text($4::jsonb))) as series",
          values: [
            cleanText(body.title, 200),
            cleanText(body.slug, 44),
            cleanText(body.description, 2000, true),
            JSON.stringify(workIds.slice(0, 200)),
          ],
        },
      ]);
      return json(201, { series: parseRow(rows, 0, "series") }, cors);
    }

    const seriesMatch = /^\/v1\/author\/series\/([^/]+)$/.exec(path);
    if (seriesMatch) {
      const id = decodePart(seriesMatch[1] ?? "");
      if (id === null) return json(400, { error: "That series id is not valid." }, cors);
      if (request.method === "PUT") {
        const body = await readObject(request, 64 * 1024);
        const workIds = Array.isArray(body.work_ids)
          ? body.work_ids.filter((value): value is string => typeof value === "string")
          : [];
        const rows = await db.run(owner, [
          {
            text: "select pagefold_series_save($1, $2, $3, $4, array(select jsonb_array_elements_text($5::jsonb))) as series",
            values: [
              id,
              cleanText(body.title, 200),
              cleanText(body.slug, 44),
              cleanText(body.description, 2000, true),
              JSON.stringify(workIds.slice(0, 200)),
            ],
          },
        ]);
        return json(200, { series: parseRow(rows, 0, "series") }, cors);
      }
      if (request.method === "DELETE") {
        const rows = await db.run(owner, [
          { text: "select pagefold_series_delete($1) as deleted", values: [id] },
        ]);
        return json(200, parseRow(rows, 0, "deleted") ?? { deleted: true, id }, cors);
      }
      return json(405, { error: "A series is changed with PUT and removed with DELETE." }, cors);
    }

    const bookMatch = /^\/v1\/publisher\/books\/([^/]+)\/(pricing|discounts|export|removal)$/.exec(path);
    if (!bookMatch) return null;
    const id = decodePart(bookMatch[1] ?? "");
    if (id === null) return json(400, { error: "That book id is not valid." }, cors);
    const action = bookMatch[2] ?? "";
    const method = request.method;

    if (action === "export") {
      if (method !== "GET") return json(405, { error: "A book export is read with GET." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_publisher_book_export($1) as export", values: [id] },
      ]);
      const exported = parseRow(rows, 0, "export") as Record<string, unknown> | null;
      if (!exported) return json(404, { error: "That book was not found." }, cors);
      const book = (exported.book ?? {}) as Record<string, unknown>;
      const title = typeof book.title === "string" ? book.title : "book";
      return jsonDownload(200, exported, attachmentName(title), cors);
    }

    const book = await ownBook(db, owner, id, admin);
    if (!book) return json(404, { error: "That book is not yours." }, cors);

    if (action === "removal") {
      if (method !== "POST") return json(405, { error: "Ask for removal with POST." }, cors);
      const body = await readObject(request, 64 * 1024);
      const reason = cleanText(body.reason, 1000);
      const rows = await db.run(owner, [
        {
          text: "select pagefold_publisher_book_removal_request($1, $2) as result",
          values: [id, reason],
        },
      ]);
      return json(200, parseRow(rows, 0, "result") ?? {}, cors);
    }

    if (action === "pricing" && method === "GET") {
      const view = await pricingView(db, owner, id);
      if (!view) return json(404, { error: "That book is not yours." }, cors);
      return json(200, pricingAnswer(await studioBookFor(db, owner, id), view), cors);
    }

    if (action === "pricing" && method === "PUT") {
      const body = await readObject(request, 64 * 1024);
      const price = parsePrice(body);
      if ("error" in price) return json(400, { error: price.error }, cors);
      const sample = parseSample(body);
      if ("error" in sample) return json(400, { error: sample.error }, cors);
      const saleRaw = body.sale_price_pence;
      const salePence = saleRaw === null || saleRaw === undefined || saleRaw === "" ? null : Number(saleRaw);
      if (salePence !== null && (!Number.isInteger(salePence) || salePence <= 0)) {
        return json(400, { error: "Give a sale price in whole pence, or leave it empty." }, cors);
      }
      const startsAt = cleanText(body.sale_starts_at, 40) || null;
      const endsAt = cleanText(body.sale_ends_at, 40) || null;
      const document = (book.document_json && typeof book.document_json === "object"
        ? book.document_json
        : {}) as Record<string, unknown>;
      const built = samplePreview(document, Number(book.word_count ?? 0), sample.sample_type, sample.sample_percent);
      const rows = await db.run(owner, [
        {
          text: `select pagefold_book_pricing_set(
                   $1, $2, $3, $4::timestamptz, $5::timestamptz, $6, $7, $8::jsonb, $9
                 ) as pricing`,
          values: [
            id,
            price.pence,
            salePence,
            startsAt,
            endsAt,
            sample.sample_type,
            sample.sample_percent,
            JSON.stringify(built.preview),
            built.sampleChapter,
          ],
        },
      ]);
      const view = parseRow(rows, 0, "pricing") as PricingView | null;
      return json(200, pricingAnswer(await studioBookFor(db, owner, id), view), cors);
    }

    if (action === "discounts" && method === "POST") {
      const body = await readObject(request, 64 * 1024);
      const sale = Number(body.sale_price_pence);
      if (!Number.isInteger(sale) || sale <= 0) {
        return json(400, { error: "Give a sale price in whole pence." }, cors);
      }
      const current = await pricingView(db, owner, id);
      if (!current) return json(404, { error: "That book is not yours." }, cors);
      const startsAt = cleanText(body.starts_at, 40) || null;
      const endsAt = cleanText(body.ends_at, 40) || null;
      const rows = await db.run(owner, [
        {
          text: `select pagefold_book_pricing_set(
                   $1, $2, $3, $4::timestamptz, $5::timestamptz, $6, $7, null, null
                 ) as pricing`,
          values: [
            id,
            current.list_price_pence,
            sale,
            startsAt,
            endsAt,
            current.sample_type,
            current.sample_percent,
          ],
        },
      ]);
      const view = parseRow(rows, 0, "pricing") as PricingView | null;
      return json(200, pricingAnswer(await studioBookFor(db, owner, id), view), cors);
    }

    if (action === "discounts" && method === "DELETE") {
      const current = await pricingView(db, owner, id);
      if (!current) return json(404, { error: "That book is not yours." }, cors);
      const rows = await db.run(owner, [
        {
          text: `select pagefold_book_pricing_set(
                   $1, $2, null, null, null, $3, $4, null, null
                 ) as pricing`,
          values: [id, current.list_price_pence, current.sample_type, current.sample_percent],
        },
      ]);
      const view = parseRow(rows, 0, "pricing") as PricingView | null;
      return json(200, pricingAnswer(await studioBookFor(db, owner, id), view), cors);
    }

    return json(405, { error: "Use GET, PUT, POST or DELETE for this Studio address." }, cors);
  } catch (error) {
    if (error instanceof BodyError) return json(error.status, { error: error.message }, cors);
    return databaseStatus(error, cors);
  }
}
