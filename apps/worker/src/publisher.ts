// Publisher routes: the storefront, share codes, publisher and admin books.

import { asDbError } from "./db.ts";
import type { Db } from "./db.ts";
import { sessionOwner } from "./auth.ts";
import {
  PAYMENTS_NOT_SET_UP,
  StripeError,
  createCheckoutSession,
  ensureStripeProduct,
  refundStripePayment,
  stripeConfigured,
  stripeWebhookConfigured,
} from "./stripe.ts";
import type { PublisherBookRow } from "./stripe.ts";
import { positive } from "./limits.ts";
import {
  publicLimit,
  TERMS_VERSION,
  TERMS_SENTENCE,
  TERMS_POINTS,
  LICENCE_VERSION,
  LICENCE_SENTENCE,
  LICENCE_POINTS,
  LICENCE_TEXT,
  sha256Text,
  parseSample,
  samplePreview,
  MIN_PRICE_PENCE,
  MAX_PRICE_PENCE,
  MAX_FILE_BYTES,
  MAX_COVER_BYTES,
  MAX_DOCUMENT_BYTES,
  MAX_UPLOADS_PER_HOUR,
  ADMIN_ONLY,
  PUBLISHER_ONLY,
  BOOK_META_COLUMNS,
  json,
  binary,
  bytesOfBase64,
  hexOf,
  sha256HexBytes,
  base64Size,
  cleanText,
  cleanList,
  safeFileName,
  cleanLink,
  cleanStyled,
  cleanBlocks,
  sanitizeDocument,
  plainWords,
  styledWords,
  blockWords,
  countWords,
  truncateStyled,
  buildPreview,
  parsePrice,
  parseFileAndDocument,
  parseCover,
  readObject,
  BodyError,
  countUpload,
  decodePart,
  parseRow,
  cleanMonth,
  cleanDay,
  databaseStatus,
  profileOf,
  withShareCodes,
  isAdmin,
} from "./publisher-core.ts";
import type {
  PublisherEnv,
  FileInput,
  CoverInput,
} from "./publisher-core.ts";
export * from "./publisher-core.ts";
/// Routes that the storefront needs without a sign in: list, details, cover,
/// preview, the gated file and content, preview-read tracking and checkout.
export async function handleStorePublic(
  request: Request,
  path: string,
  env: PublisherEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response | null> {
  if (path === "/v1/store/books") {
    if (request.method !== "GET") {
      return json(405, { error: "The store list is read with GET." }, cors);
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
    try {
      const db = await open();
      const rows = await db.run(null, [{ text: "select pagefold_store_books() as books" }]);
      return json(200, { books: parseRow(rows, 0, "books") ?? [] }, cors);
    } catch (error) {
      const failure = asDbError(error);
      if (failure.code === "42P01" || failure.code === "42883") {
        return json(200, { books: [] }, cors);
      }
      return databaseStatus(error, cors);
    }
  }
  const match = /^\/v1\/store\/books\/([^/]+)(?:\/(cover|file|content|preview|checkout|preview-read))?$/.exec(path);
  if (!match) {
    return path.startsWith("/v1/store/") ? json(404, { error: "There is no such store address." }, cors) : null;
  }
  const id = decodePart(match[1] ?? "");
  if (id === null) {
    return json(400, { error: "That book id is not valid." }, cors);
  }
  const action = match[2] ?? "";
  const method = request.method;
  if (action === "" || action === "preview" || action === "cover") {
    const limited =
      action === "cover"
        ? await publicLimit(
            request,
            env,
            cors,
            open,
            "cover",
            positive(env.COVER_RATE_PER_MINUTE, 120),
            positive(env.COVER_RATE_PER_HOUR, 1200),
            positive(env.COVER_DAILY_CAP, 20000),
          )
        : action === "preview"
          ? await publicLimit(
              request,
              env,
              cors,
              open,
              "preview",
              positive(env.PREVIEW_RATE_PER_MINUTE, 120),
              positive(env.PREVIEW_RATE_PER_HOUR, 1200),
              positive(env.PREVIEW_DAILY_CAP, 20000),
            )
          : await publicLimit(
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
  }
  try {
    const db = await open();
    const owner = await sessionOwner(request, open);

    if (action === "" || action === "preview") {
      if (method !== "GET") return json(405, { error: "A book page is read with GET." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_store_book($1) as book", values: [id] },
      ]);
      const book = parseRow(rows, 0, "book") as Record<string, unknown> | null;
      if (!book) {
        return json(404, { error: "This book is not in the store." }, cors);
      }
      if (action === "preview") {
        return json(200, { book_id: id, preview: book.preview ?? null }, cors);
      }
      return json(200, { book, owned: book.owned === true }, cors);
    }

    if (action === "cover") {
      if (method !== "GET") return json(405, { error: "A cover is read with GET." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_publisher_cover($1) as cover", values: [id] },
      ]);
      const cover = parseRow(rows, 0, "cover") as { cover_type?: string; cover_data?: string } | null;
      if (!cover || typeof cover.cover_data !== "string") {
        return json(404, { error: "This book has no cover image." }, cors);
      }
      const bytes = bytesOfBase64(cover.cover_data);
      return binary(200, bytes, cover.cover_type || "image/jpeg", cors, {
        "cache-control": "public, max-age=300",
      });
    }

    if (action === "file") {
      if (method !== "GET") return json(405, { error: "A book file is read with GET." }, cors);
      const accessRows = await db.run(owner, [
        { text: "select pagefold_publisher_access($1) as access", values: [id] },
      ]);
      const access = String(accessRows[0]?.[0]?.access ?? "missing");
      if (access === "missing" || access === "none") {
        return json(404, { error: "This book is not in the store." }, cors);
      }
      if (access !== "full") {
        return json(403, {
          error: "Buy this book before reading or downloading its file.",
          locked: true,
        }, cors);
      }
      const rows = await db.run(owner, [
        { text: "select pagefold_publisher_file($1) as file", values: [id] },
      ]);
      const file = parseRow(rows, 0, "file") as { format?: string; file_data?: string; file_name?: string } | null;
      if (!file || typeof file.file_data !== "string") {
        return json(403, { error: "This book file is not available.", locked: true }, cors);
      }
      const bytes = bytesOfBase64(file.file_data);
      const type = file.format === "pdf" ? "application/pdf" : "application/epub+zip";
      const name = (file.file_name ?? `book.${file.format ?? "epub"}`).replace(/["\\\r\n]/g, "_");
      return binary(200, bytes, type, cors, {
        "content-disposition": `attachment; filename="${name}"`,
      });
    }

    if (action === "content") {
      if (method !== "GET") return json(405, { error: "Book text is read with GET." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_publisher_content($1) as content", values: [id] },
      ]);
      const content = parseRow(rows, 0, "content") as Record<string, unknown> | null;
      if (!content) {
        const accessRows = await db.run(owner, [
          { text: "select pagefold_publisher_access($1) as access", values: [id] },
        ]);
        const access = String(accessRows[0]?.[0]?.access ?? "missing");
        if (access === "missing" || access === "none") {
          return json(404, { error: "This book is not in the store." }, cors);
        }
        return json(403, { error: "This book is not available.", locked: true }, cors);
      }
      return json(200, content, cors);
    }

    if (action === "preview-read") {
      if (method !== "POST") return json(405, { error: "A preview read is recorded with POST." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_publisher_events_track($1, 'preview') as tracked", values: [id] },
      ]);
      return json(200, parseRow(rows, 0, "tracked") ?? { tracked: false }, cors);
    }

    if (action === "checkout") {
      if (method !== "POST") return json(405, { error: "A checkout is started with POST." }, cors);
      if (!owner) return json(401, { error: "Sign in to buy a book." }, cors);
      const rows = await db.run(owner, [
        { text: "select pagefold_publisher_checkout_book($1) as book", values: [id] },
      ]);
      const book = parseRow(rows, 0, "book") as
        | (PublisherBookRow & { publisher_email?: string })
        | null;
      if (!book) return json(404, { error: "This book is not in the store." }, cors);
      if (book.status !== "approved") {
        return json(409, { error: "This book is not on sale right now." }, cors);
      }
      if (book.price_pence <= 0) {
        return json(400, { error: "This book is free. Add it to your shelf instead." }, cors);
      }
      const ownedRows = await db.run(owner, [
        { text: "select pagefold_purchase_has($1) as owned", values: [id] },
      ]);
      if (ownedRows[0]?.[0]?.owned === true) {
        return json(409, { error: "You already own this book.", already_owned: true }, cors);
      }
      if (!stripeConfigured(env)) {
        return json(503, { error: PAYMENTS_NOT_SET_UP, payments: "unset" }, cors);
      }
      const buyerRows = await db.run(owner, [
        { text: "select email from auth_credentials where user_id = auth.user_id()" },
      ]);
      const buyerEmail = String(buyerRows[0]?.[0]?.email ?? "");
      const purchaseId = `pur_${hexOf(crypto.getRandomValues(new Uint8Array(12)))}`;
      const origin =
        (env.PAGEFOLD_ALLOWED_ORIGIN ?? "").trim() ||
        request.headers.get("origin") ||
        "https://lumcroft.pages.dev";
      let stripe;
      try {
        stripe = await ensureStripeProduct(db, owner, book, env);
        const session = await createCheckoutSession(env, {
          priceId: stripe.price_id,
          bookId: book.id,
          buyerId: owner,
          publisherId: book.publisher_id,
          purchaseId,
          buyerEmail,
          siteOrigin: origin,
        });
        try {
          await db.run(owner, [
            {
              text: "select pagefold_purchase_pending($1, $2, $3, $4, $5, $6, $7) as saved",
              values: [purchaseId, book.id, owner, book.price_pence, "gbp", session.id, stripe.price_id],
            },
          ]);
        } catch (error) {
          console.error("pagefold checkout pending row:", asDbError(error).message);
        }
        return json(200, { url: session.url, id: session.id, purchase_id: purchaseId }, cors);
      } catch (error) {
        if (error instanceof StripeError) {
          return json(error.status, { error: error.message }, cors);
        }
        throw error;
      }
    }
    return json(404, { error: "There is no such store address." }, cors);
  } catch (error) {
    if (error instanceof BodyError) return json(error.status, { error: error.message }, cors);
    return databaseStatus(error, cors);
  }
}

/// Resolve a share code without a sign in. Only approved books are returned;
/// an unknown, pending or unpublished code answers 404.
export async function handleSharePublic(
  request: Request,
  path: string,
  env: PublisherEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response | null> {
  if (path !== "/v1/share" && !path.startsWith("/v1/share/")) {
    return null;
  }
  if (request.method !== "GET") {
    return json(405, { error: "A share code is read with GET." }, cors);
  }
  const limited = await publicLimit(
    request,
    env,
    cors,
    open,
    "share",
    positive(env.SHARE_RATE_PER_MINUTE, 60),
    positive(env.SHARE_RATE_PER_HOUR, 600),
    positive(env.SHARE_DAILY_CAP, 5000),
  );
  if (limited) return limited;
  const raw = path.slice("/v1/share".length).replace(/^\/+/, "");
  let code = "";
  try {
    code = decodeURIComponent(raw).trim().toUpperCase();
  } catch {
    code = "";
  }
  if (!/^[A-HJ-KM-NP-Z2-9]{6}$/.test(code)) {
    return json(404, { error: "That share code was not found." }, cors);
  }
  try {
    const db = await open();
    const owner = await sessionOwner(request, open);
    const rows = await db.run(owner, [
      { text: "select pagefold_store_book_by_code($1) as book", values: [code] },
    ]);
    const book = parseRow(rows, 0, "book") as Record<string, unknown> | null;
    if (!book) {
      return json(404, { error: "That share code was not found." }, cors);
    }
    return json(200, { book }, cors);
  } catch (error) {
    const failure = asDbError(error);
    if (failure.code === "42P01" || failure.code === "42883") {
      return json(404, { error: "That share code was not found." }, cors);
    }
    return databaseStatus(error, cors);
  }
}

/// Signed in publisher and admin routes: `/v1/publisher/...` and the publisher
/// part of `/v1/admin/...`.
export async function handlePublisher(
  request: Request,
  path: string,
  env: PublisherEnv,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response | null> {
  const isPublisherPath = path.startsWith("/v1/publisher/");
  const isAdminPath =
    path.startsWith("/v1/admin/publisher/") ||
    path.startsWith("/v1/admin/purchases/") ||
    path === "/v1/admin/purchases" ||
    path === "/v1/admin/payouts" ||
    path === "/v1/admin/audit";
  if (!isPublisherPath && !isAdminPath) {
    return null;
  }
  try {
    const profile = await profileOf(db, owner);
    const role = String(profile.role ?? "reader");
    const admin = role === "admin" || profile.is_admin === true;
    if (isAdminPath) {
      if (!admin) return json(403, { error: ADMIN_ONLY }, cors);
      return await adminRoutes(request, path, env, db, owner, cors);
    }
    if (!admin && role !== "publisher") {
      return json(403, { error: PUBLISHER_ONLY }, cors);
    }
    return await publisherRoutes(request, path, env, db, owner, cors, profile, admin);
  } catch (error) {
    if (error instanceof BodyError) return json(error.status, { error: error.message }, cors);
    if (error instanceof StripeError) return json(error.status, { error: error.message }, cors);
    return databaseStatus(error, cors);
  }
}

async function publisherRoutes(
  request: Request,
  path: string,
  env: PublisherEnv,
  db: Db,
  owner: string,
  cors: Record<string, string>,
  profile: Record<string, unknown>,
  admin: boolean,
): Promise<Response> {
  if (path === "/v1/publisher/me" && request.method === "GET") {
    const historyRows = await db.run(owner, [
      { text: "select pagefold_consent_history() as history" },
    ]);
    const history = (parseRow(historyRows, 0, "history") as Record<string, unknown>[] | null) ?? [];
    const licenceRows = history.filter((entry) => entry.kind === "distribution_licence");
    const latestLicence = licenceRows[0] ?? null;
    const licenceAccepted =
      profile.terms_accepted === true ||
      licenceRows.some((entry) => String(entry.version) === LICENCE_VERSION);
    const terms = {
      version: LICENCE_VERSION,
      sentence: LICENCE_SENTENCE,
      points: LICENCE_POINTS,
      text: LICENCE_TEXT,
      accepted: licenceAccepted,
      accepted_version: latestLicence ? String(latestLicence.version) : (profile.terms_version ?? null),
      accepted_at: latestLicence ? latestLicence.accepted_at ?? null : (profile.terms_accepted_at ?? null),
      current: licenceAccepted,
      legacy_version: TERMS_VERSION,
    };
    return json(200, {
      profile: { ...profile, terms_accepted: licenceAccepted },
      terms,
      licence: {
        ...terms,
        history: history.filter((entry) =>
          entry.kind === "distribution_licence" || entry.kind === "publisher_terms" || entry.kind === "privacy_notice",
        ),
      },
      admin,
    }, cors);
  }

  if (path === "/v1/publisher/terms" && request.method === "POST") {
    const body = await readObject(request, 64 * 1024);
    const version = cleanText(body.version, 40);
    if (version !== TERMS_VERSION && version !== LICENCE_VERSION) {
      return json(400, { error: "The publisher terms have changed. Reload the page and read them again." }, cors);
    }
    const displayName = cleanText(body.display_name, 80);
    const rows = await db.run(owner, [
      {
        text: "select pagefold_publisher_terms_accept($1, $2) as terms",
        values: [version, displayName],
      },
    ]);
    const accepted = parseRow(rows, 0, "terms") as Record<string, unknown> | null;
    let licence: Record<string, unknown> | null = null;
    if (version === LICENCE_VERSION) {
      const hash = await sha256Text(LICENCE_TEXT);
      const consentRows = await db.run(owner, [
        {
          text: "select pagefold_consent_accept('distribution_licence', $1, $2) as consent",
          values: [LICENCE_VERSION, hash],
        },
        { text: "select pagefold_consent_history() as history" },
      ]);
      const history = (parseRow(consentRows, 1, "history") as Record<string, unknown>[] | null) ?? [];
      licence = {
        version: LICENCE_VERSION,
        sentence: LICENCE_SENTENCE,
        points: LICENCE_POINTS,
        text: LICENCE_TEXT,
        accepted: true,
        accepted_version: LICENCE_VERSION,
        accepted_at: parseRow(consentRows, 0, "consent") &&
          typeof (parseRow(consentRows, 0, "consent") as Record<string, unknown>).accepted_at === "string"
          ? (parseRow(consentRows, 0, "consent") as Record<string, unknown>).accepted_at
          : accepted?.accepted_at ?? null,
        current: true,
        history,
      };
    }
    return json(200, { terms: accepted, ...(licence ? { licence } : {}) }, cors);
  }

  if (path === "/v1/publisher/dashboard" && request.method === "GET") {
    const url = new URL(request.url);
    const month = cleanMonth(url.searchParams.get("month"));
    const publisherId = (url.searchParams.get("publisher_id") ?? "").trim();
    const rows = await db.run(owner, [
      {
        text: "select pagefold_publisher_dashboard($1, $2) as dashboard",
        values: [publisherId || null, month],
      },
    ]);
    const dashboard = (parseRow(rows, 0, "dashboard") as Record<string, unknown>) ?? {};
    return json(200, await withShareCodes(db, owner, dashboard), cors);
  }

  if (path === "/v1/publisher/books" && request.method === "POST") {
    const termsAccepted =
      profile.terms_accepted === true &&
      (String(profile.terms_version ?? "") === TERMS_VERSION ||
        String(profile.terms_version ?? "") === LICENCE_VERSION);
    if (!termsAccepted) {
      return json(403, {
        error: "Accept the publisher terms before the first upload.",
        terms_required: true,
      }, cors);
    }
    if (!(await countUpload(db, owner))) {
      return json(429, { error: "You have uploaded a lot of books in a short time. Try again in an hour." }, cors);
    }
    const body = await readObject(request, 32 * 1024 * 1024);
    let title = cleanText(body.title, 200);
    let author = cleanText(body.author, 200);
    const description = cleanText(body.description, 5000, true);
    let languageRaw = cleanText(body.language, 20).toLowerCase() || "en";
    if (!title) return json(400, { error: "Give the book a title." }, cors);
    if (!author) return json(400, { error: "Give the book an author." }, cors);
    if (!/^[a-z]{2,8}(-[a-z0-9]{2,8}){0,2}$/.test(languageRaw)) {
      return json(400, { error: "Give a language code such as en, fr or de." }, cors);
    }
    const price = parsePrice(body);
    if ("error" in price) return json(400, { error: price.error }, cors);
    const file = await parseFileAndDocument(body, { title, author, language: languageRaw });
    if ("error" in file) return json(400, { error: file.error }, cors);
    // The verified file carries the title and author when it has them.
    title = cleanText(file.title, 200) || title;
    author = cleanText(file.author, 200) || author;
    languageRaw = file.language || languageRaw;
    const cover = parseCover(body, false);
    if (cover && "error" in cover) return json(400, { error: cover.error }, cors);
    const categories = cleanList(body.categories, 8, 40);
    const tags = cleanList(body.tags, 12, 40);
    const consent = body.feedback_consent_reddit === true;
    const id = `pb_${hexOf(crypto.getRandomValues(new Uint8Array(12)))}`;

    const rows = await db.run(owner, [
      {
        text: `insert into pagefold_publisher_books (
                 id, publisher_id, title, author, description, language, categories, tags,
                 cover_type, cover_data, format, file_name, file_size, file_sha256, file_data,
                 document_json, preview_json, word_count, price_pence, feedback_consent_reddit,
                 status, validation_status, validation_note, extracted_at, sample_type, sample_percent, sample_mode, sample_chapter
               ) values (
                 $1, auth.user_id(), $2, $3, $4, $5,
                 array(select jsonb_array_elements_text($6::jsonb)),
                 array(select jsonb_array_elements_text($7::jsonb)),
                 $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16::jsonb, $17, $18, $19, 'draft',
                 $20, $21, $22, $23, $24, $25, $26
               )
               returning ${BOOK_META_COLUMNS}`,
        values: [
          id,
          title,
          author,
          description,
          languageRaw,
          JSON.stringify(categories),
          JSON.stringify(tags),
          cover?.cover_type ?? null,
          cover?.cover_data ?? null,
          file.format,
          file.file_name,
          file.file_size,
          file.file_sha256,
          file.file_data,
          file.document_json,
          file.preview_json,
          file.word_count,
          price.pence,
          consent,
          file.validation_status,
          file.validation_note,
          file.validation_status === "passed" ? new Date().toISOString() : null,
          file.sample_type,
          file.sample_percent,
          file.sample_mode,
          file.sample_chapter,
        ],
      },
      {
        text: `insert into pagefold_book_files (book_id, storage, object_key, bytes, sha256, mime)
               values ($1, 'db_inline', $2, $3, $4, $5)
               on conflict (book_id, object_key) do update set
                 bytes = excluded.bytes, sha256 = excluded.sha256, mime = excluded.mime`,
        values: [
          id,
          `${id}/${file.file_name}`,
          file.file_size,
          file.file_sha256,
          file.format === "epub" ? "application/epub+zip" : "application/pdf",
        ],
      },
      {
        text: "select pagefold_book_work_sync($1) as work",
        values: [id],
      },
    ]);
    let saved = rows[0]?.[0] ?? null;
    if (typeof body.pen_name_id === "string" && body.pen_name_id.trim() !== "") {
      await db.run(owner, [
        { text: "select pagefold_book_pen_set($1, $2) as pen", values: [id, body.pen_name_id.trim()] },
      ]);
      const fresh = await db.run(owner, [
        { text: `select ${BOOK_META_COLUMNS} from pagefold_publisher_books where id = $1`, values: [id] },
      ]);
      saved = fresh[0]?.[0] ?? saved;
    }
    return json(201, { book: saved }, cors);
  }

  const bookMatch = /^\/v1\/publisher\/books\/([^/]+)(?:\/(submit|unpublish))?$/.exec(path);
  if (bookMatch) {
    const id = decodePart(bookMatch[1] ?? "");
    if (id === null) return json(400, { error: "That book id is not valid." }, cors);
    const action = bookMatch[2] ?? "";
    if (action === "submit" && request.method === "POST") {
      const exists = await db.run(owner, [
        {
          text: `select status, validation_status, validation_note
                 from pagefold_publisher_books where id = $1 and publisher_id = auth.user_id()`,
          values: [id],
        },
      ]);
      if (!exists[0]?.[0]) return json(404, { error: "That book is not yours." }, cors);
      const licence = await db.run(owner, [
        { text: "select pagefold_licence_accepted() as accepted" },
      ]);
      if (licence[0]?.[0]?.accepted !== true) {
        return json(403, {
          error: "Accept the distribution terms before you publish a book.",
          terms_required: true,
        }, cors);
      }
      if (String(exists[0][0].validation_status ?? "pending") === "failed") {
        return json(409, {
          error: String(exists[0][0].validation_note ?? "") || "This upload did not pass validation. Upload a new file.",
        }, cors);
      }
      const rows = await db.run(owner, [
        {
          text: `update pagefold_publisher_books
                 set status = 'pending', submitted_at = now(), reject_reason = null, updated_at = now()
                 where id = $1 and publisher_id = auth.user_id()
                   and status in ('draft', 'rejected', 'unpublished')
                 returning ${BOOK_META_COLUMNS}`,
          values: [id],
        },
      ]);
      if (!rows[0]?.[0]) {
        return json(409, { error: "Only a draft, rejected or unpublished book can be sent for review." }, cors);
      }
      return json(200, { book: rows[0][0] }, cors);
    }
    if (action === "unpublish" && request.method === "POST") {
      const exists = await db.run(owner, [
        { text: "select status from pagefold_publisher_books where id = $1 and publisher_id = auth.user_id()", values: [id] },
      ]);
      if (!exists[0]?.[0]) return json(404, { error: "That book is not yours." }, cors);
      const rows = await db.run(owner, [
        {
          text: `update pagefold_publisher_books
                 set status = 'unpublished', unpublished_at = now(), updated_at = now()
                 where id = $1 and publisher_id = auth.user_id()
                   and status in ('approved', 'pending')
                 returning ${BOOK_META_COLUMNS}`,
          values: [id],
        },
      ]);
      if (!rows[0]?.[0]) {
        return json(409, { error: "Only a published or pending book can be unpublished." }, cors);
      }
      return json(200, { book: rows[0][0] }, cors);
    }

    if (request.method === "GET") {
      const rows = await db.run(owner, [
        {
          text: `select ${BOOK_META_COLUMNS} from pagefold_publisher_books
                 where id = $1 and (publisher_id = auth.user_id() or pagefold_is_admin())`,
          values: [id],
        },
      ]);
      if (!rows[0]?.[0]) return json(404, { error: "That book was not found." }, cors);
      return json(200, { book: rows[0][0] }, cors);
    }

    if (request.method === "DELETE") {
      const rows = await db.run(owner, [
        {
          text: `delete from pagefold_publisher_books
                 where id = $1 and publisher_id = auth.user_id()
                   and status in ('draft', 'rejected')
                 returning id`,
          values: [id],
        },
      ]);
      if (!rows[0]?.[0]) {
        return json(409, { error: "Only a draft or rejected book can be deleted." }, cors);
      }
      return json(200, { removed: id }, cors);
    }

    if (request.method === "PUT") {
      const existingRows = await db.run(owner, [
        {
          text: `select id, status, title, author, price_pence, format, file_sha256
                 from pagefold_publisher_books
                 where id = $1 and publisher_id = auth.user_id()`,
          values: [id],
        },
      ]);
      const existing = existingRows[0]?.[0];
      if (!existing) return json(404, { error: "That book is not yours." }, cors);
      const body = await readObject(request, 32 * 1024 * 1024);
      let title = cleanText(body.title, 200);
      let author = cleanText(body.author, 200);
      const description = cleanText(body.description, 5000, true);
      let languageRaw = cleanText(body.language, 20).toLowerCase() || "en";
      if (!title) return json(400, { error: "Give the book a title." }, cors);
      if (!author) return json(400, { error: "Give the book an author." }, cors);
      if (!/^[a-z]{2,8}(-[a-z0-9]{2,8}){0,2}$/.test(languageRaw)) {
        return json(400, { error: "Give a language code such as en, fr or de." }, cors);
      }
      const price = parsePrice(body);
      if ("error" in price) return json(400, { error: price.error }, cors);
      const categories = cleanList(body.categories, 8, 40);
      const tags = cleanList(body.tags, 12, 40);
      const consent = body.feedback_consent_reddit === true;
      const cover = parseCover(body, false);
      if (cover && "error" in cover) return json(400, { error: cover.error }, cors);

      const hasFile = typeof body.file_base64 === "string" && body.file_base64.trim().length > 0;
      let file: FileInput | null = null;
      if (hasFile) {
        const parsed = await parseFileAndDocument(body, { title, author, language: languageRaw });
        if ("error" in parsed) return json(400, { error: parsed.error }, cors);
        file = parsed;
        title = cleanText(file.title, 200) || title;
        author = cleanText(file.author, 200) || author;
        languageRaw = file.language || languageRaw;
      } else if (existing.format !== "epub" && existing.format !== "pdf") {
        return json(400, { error: "Choose an EPUB or PDF file for the book." }, cors);
      }

      const oldStatus = String(existing.status);
      const sensitive =
        title !== String(existing.title) ||
        author !== String(existing.author) ||
        price.pence !== Number(existing.price_pence) ||
        (file !== null && file.file_sha256 !== String(existing.file_sha256));
      let newStatus = oldStatus;
      let newSubmittedAt: string | null = null;
      let clearReason = false;
      if (oldStatus === "approved" && sensitive) {
        newStatus = "pending";
        newSubmittedAt = new Date().toISOString();
      } else if (oldStatus === "rejected") {
        newStatus = "draft";
        clearReason = true;
      }

      const updates: string[] = [
        "title = $2", "author = $3", "description = $4", "language = $5",
        "categories = array(select jsonb_array_elements_text($6::jsonb))",
        "tags = array(select jsonb_array_elements_text($7::jsonb))",
        "price_pence = $8", "feedback_consent_reddit = $9",
      ];
      const values: unknown[] = [
        id, title, author, description, languageRaw,
        JSON.stringify(categories), JSON.stringify(tags), price.pence, consent,
      ];
      let nextParam = 10;
      if (cover !== undefined) {
        updates.push(`cover_type = $${String(nextParam)}`, `cover_data = $${String(nextParam + 1)}`);
        values.push(cover.cover_type, cover.cover_data);
        nextParam += 2;
      }
      if (file) {
        updates.push(
          `format = $${String(nextParam)}`,
          `file_name = $${String(nextParam + 1)}`,
          `file_size = $${String(nextParam + 2)}`,
          `file_sha256 = $${String(nextParam + 3)}`,
          `file_data = $${String(nextParam + 4)}`,
          `document_json = $${String(nextParam + 5)}::jsonb`,
          `preview_json = $${String(nextParam + 6)}::jsonb`,
          `word_count = $${String(nextParam + 7)}`,
          `validation_status = $${String(nextParam + 8)}`,
          `validation_note = $${String(nextParam + 9)}`,
          `extracted_at = $${String(nextParam + 10)}::timestamptz`,
          `sample_type = $${String(nextParam + 11)}`,
          `sample_percent = $${String(nextParam + 12)}`,
          `sample_mode = $${String(nextParam + 13)}`,
          `sample_chapter = $${String(nextParam + 14)}`,
        );
        values.push(
          file.format, file.file_name, file.file_size, file.file_sha256, file.file_data,
          file.document_json, file.preview_json, file.word_count,
          file.validation_status, file.validation_note,
          file.validation_status === "passed" ? new Date().toISOString() : null,
          file.sample_type, file.sample_percent, file.sample_mode, file.sample_chapter,
        );
        nextParam += 15;
        // A new file or price may need a fresh Stripe price on the same product.
        updates.push("stripe_price_id = null");
      }
      updates.push(
        `status = $${String(nextParam)}`,
        `updated_at = now()`,
        `submitted_at = coalesce($${String(nextParam + 1)}::timestamptz, submitted_at)`,
        clearReason ? "reject_reason = null" : "reject_reason = reject_reason",
      );
      values.push(newStatus, newSubmittedAt);

      const rows = await db.run(owner, [
        {
          text: `update pagefold_publisher_books
                 set ${updates.join(", ")}
                 where id = $1 and publisher_id = auth.user_id() and status = $${String(nextParam + 2)}
                 returning ${BOOK_META_COLUMNS}`,
          values: [...values, oldStatus],
        },
      ]);
      if (!rows[0]?.[0]) {
        return json(409, { error: "This book changed while you were editing it. Reload and try again." }, cors);
      }
      if (file) {
        await db.run(owner, [
          {
            text: "delete from pagefold_book_files where book_id = $1 and storage = 'db_inline'",
            values: [id],
          },
          {
            text: `insert into pagefold_book_files (book_id, storage, object_key, bytes, sha256, mime)
                   values ($1, 'db_inline', $2, $3, $4, $5)`,
            values: [
              id,
              `${id}/${file.file_name}`,
              file.file_size,
              file.file_sha256,
              file.format === "epub" ? "application/epub+zip" : "application/pdf",
            ],
          },
        ]);
      }
      const penId = typeof body.pen_name_id === "string" ? body.pen_name_id.trim() : "";
      await db.run(owner, [
        penId
          ? { text: "select pagefold_book_pen_set($1, $2) as pen", values: [id, penId] }
          : { text: "select pagefold_book_work_sync($1) as work", values: [id] },
      ]);
      const savedRows = await db.run(owner, [
        {
          text: `select ${BOOK_META_COLUMNS} from pagefold_publisher_books where id = $1`,
          values: [id],
        },
      ]);
      return json(200, { book: savedRows[0]?.[0] ?? rows[0][0] }, cors);
    }
    return json(405, { error: "Use GET, PUT or DELETE for a publisher book." }, cors);
  }

  return json(404, { error: "There is no such publisher address." }, cors);
}

async function adminRoutes(
  request: Request,
  path: string,
  env: PublisherEnv,
  db: Db,
  owner: string,
  cors: Record<string, string>,
): Promise<Response> {
  if (path === "/v1/admin/publisher/overview" && request.method === "GET") {
    const url = new URL(request.url);
    const month = cleanMonth(url.searchParams.get("month"));
    const publisherId = (url.searchParams.get("publisher_id") ?? "").trim();
    const rows = await db.run(owner, [
      {
        text: "select pagefold_publisher_dashboard($1, $2) as dashboard",
        values: [publisherId || null, month],
      },
    ]);
    const dashboard = (parseRow(rows, 0, "dashboard") as Record<string, unknown>) ?? {};
    return json(200, {
      ...(await withShareCodes(db, owner, dashboard)),
      stripe: {
        secret_key: stripeConfigured(env) ? "set" : "unset",
        webhook_secret: stripeWebhookConfigured(env) ? "set" : "unset",
      },
    }, cors);
  }

  if (path === "/v1/admin/audit" && request.method === "GET") {
    const rows = await db.run(owner, [{ text: "select pagefold_admin_audit_list() as entries" }]);
    return json(200, { entries: parseRow(rows, 0, "entries") ?? [] }, cors);
  }

  if (path === "/v1/admin/purchases" && request.method === "GET") {
    const rows = await db.run(owner, [
      {
        text: `select jsonb_agg(jsonb_build_object(
                 'id', p.id, 'book_id', p.book_id, 'book_title', b.title,
                 'buyer_id', p.buyer_id,
                 'buyer_email', coalesce(nullif(bu.email, ''), bc.email, ''),
                 'publisher_id', p.publisher_id,
                 'amount_pence', p.amount_pence, 'currency', p.currency,
                 'status', p.status, 'stripe_fee_pence', p.stripe_fee_pence,
                 'created_at', p.created_at, 'paid_at', p.paid_at,
                 'refunded_at', p.refunded_at, 'refund_note', p.refund_note
               ) order by p.created_at desc) as purchases
               from (
                 select * from pagefold_purchases order by created_at desc limit 200
               ) p
               join pagefold_publisher_books b on b.id = p.book_id
               join pagefold_users bu on bu.id = p.buyer_id
               left join auth_credentials bc on bc.user_id = bu.id`,
      },
    ]);
    return json(200, { purchases: parseRow(rows, 0, "purchases") ?? [] }, cors);
  }

  if (path === "/v1/admin/payouts" && request.method === "POST") {
    const body = await readObject(request, 64 * 1024);
    const publisherId = cleanText(body.publisher_id, 120);
    const month = cleanMonth(typeof body.month === "string" ? body.month : "") ?? "";
    const reference = cleanText(body.reference, 120);
    const paidOn = cleanDay(typeof body.paid_on === "string" ? body.paid_on : null);
    if (!publisherId) return json(400, { error: "Choose a publisher." }, cors);
    if (!month) return json(400, { error: "Choose the month of the statement." }, cors);
    if (!reference) return json(400, { error: "Give a payment reference." }, cors);
    const rows = await db.run(owner, [
      {
        text: "select pagefold_admin_mark_payout($1, $2, $3, $4::date) as payout",
        values: [publisherId, month, reference, paidOn],
      },
    ]);
    return json(200, { payout: parseRow(rows, 0, "payout") }, cors);
  }

  const purchaseMatch = /^\/v1\/admin\/purchases\/([^/]+)\/refund$/.exec(path);
  if (purchaseMatch && request.method === "POST") {
    const id = decodePart(purchaseMatch[1] ?? "");
    if (id === null) return json(400, { error: "That purchase id is not valid." }, cors);
    const body = await readObject(request, 64 * 1024);
    const note = cleanText(body.note, 500);
    const rows = await db.run(owner, [
      { text: "select pagefold_admin_purchase_get($1) as purchase", values: [id] },
    ]);
    const purchase = parseRow(rows, 0, "purchase") as Record<string, unknown> | null;
    if (!purchase) return json(404, { error: "That purchase was not found." }, cors);
    if (purchase.status !== "paid") {
      return json(409, { error: "Only a paid purchase can be refunded." }, cors);
    }
    let stripeRefundId: string | null = null;
    const paymentIntent = typeof purchase.stripe_payment_intent_id === "string" ? purchase.stripe_payment_intent_id : "";
    if (stripeConfigured(env) && paymentIntent) {
      try {
        stripeRefundId = await refundStripePayment(env, paymentIntent);
      } catch (error) {
        if (error instanceof StripeError) {
          return json(error.status, { error: `Stripe refused the refund: ${error.message}` }, cors);
        }
        throw error;
      }
    }
    const saved = await db.run(owner, [
      {
        text: "select pagefold_admin_refund_purchase($1, $2, $3) as purchase",
        values: [id, note, stripeRefundId],
      },
    ]);
    return json(200, { purchase: parseRow(saved, 0, "purchase"), stripe_refund_id: stripeRefundId }, cors);
  }

  const reviewMatch = /^\/v1\/admin\/publisher\/books\/([^/]+)\/(approve|reject|stripe)$/.exec(path);
  if (reviewMatch && request.method === "POST") {
    const id = decodePart(reviewMatch[1] ?? "");
    if (id === null) return json(400, { error: "That book id is not valid." }, cors);
    const action = reviewMatch[2] ?? "";
    if (action === "approve" || action === "reject") {
      const body = action === "reject" ? await readObject(request, 64 * 1024) : {};
      const reason = cleanText(body.reason, 500);
      if (action === "reject" && !reason) {
        return json(400, { error: "Give the publisher a reason for the rejection." }, cors);
      }
      const rows = await db.run(owner, [
        {
          text: "select pagefold_admin_review_book($1, $2, $3) as book",
          values: [id, action, action === "reject" ? reason : null],
        },
      ]);
      let stripe: Record<string, unknown> = { ok: false, missing: "not needed" };
      if (action === "approve") {
        const bookRows = await db.run(owner, [
          {
            text: `select id, publisher_id, title,
                          coalesce((pagefold_book_price_current(id) ->> 'current_price_pence')::int, price_pence) as price_pence,
                          status, stripe_product_id, stripe_price_id
                   from pagefold_publisher_books where id = $1`,
            values: [id],
          },
        ]);
        const book = bookRows[0]?.[0] as unknown as PublisherBookRow | undefined;
        if (book && book.price_pence > 0) {
          if (!stripeConfigured(env)) {
            stripe = { ok: false, missing: "STRIPE_SECRET_KEY" };
          } else {
            try {
              const made = await ensureStripeProduct(db, owner, book, env);
              stripe = { ok: true, ...made, stripe_product_id: made.product_id, stripe_price_id: made.price_id };
            } catch (error) {
              stripe = {
                ok: false,
                error: error instanceof Error ? error.message : "Stripe did not answer.",
              };
            }
          }
        }
      }
      return json(200, { book: parseRow(rows, 0, "book"), stripe }, cors);
    }
    if (action === "stripe") {
      const bookRows = await db.run(owner, [
        {
          text: `select id, publisher_id, title, price_pence, status, stripe_product_id, stripe_price_id
                 from pagefold_publisher_books where id = $1`,
          values: [id],
        },
      ]);
      const book = bookRows[0]?.[0] as unknown as PublisherBookRow | undefined;
      if (!book) return json(404, { error: "That book was not found." }, cors);
      if (book.price_pence <= 0) {
        return json(400, { error: "A free book needs no Stripe product." }, cors);
      }
      if (!stripeConfigured(env)) {
        return json(503, { error: PAYMENTS_NOT_SET_UP, missing: "STRIPE_SECRET_KEY" }, cors);
      }
      try {
        const made = await ensureStripeProduct(db, owner, book, env);
        return json(200, { stripe: { ok: true, ...made } }, cors);
      } catch (error) {
        if (error instanceof StripeError) {
          return json(error.status, { error: error.message }, cors);
        }
        throw error;
      }
    }
  }

  return json(404, { error: "There is no such admin address." }, cors);
}
