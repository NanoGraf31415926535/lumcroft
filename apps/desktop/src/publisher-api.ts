// Browser calls for the publisher page, the admin publisher panel and the
// Pagefold publisher store. Every call sends the session cookie. The Worker
// checks the role and ownership on every request; the page never decides who
// may do what.

import { API_BASE, type AccountRole } from "./account/browser";
import type { CatalogBook, Chapter, Document, PublisherBookInfo, ReaderTalk } from "./types";

export class PublisherApiError extends Error {
  readonly status: number;
  readonly body: Record<string, unknown>;
  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function request<T = Record<string, unknown>>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      credentials: "include",
      cache: "no-store",
      ...init,
      headers: {
        accept: "application/json",
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new PublisherApiError(0, "Pagefold cannot be reached. Check your connection and try again.");
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const message =
      typeof body?.error === "string" && body.error.trim()
        ? body.error.trim()
        : response.status === 401
          ? "Sign in to continue."
          : `Pagefold answered ${String(response.status)}. Try again in a moment.`;
    throw new PublisherApiError(response.status, message, body ?? {});
  }
  return (body ?? {}) as T;
}

export interface PublisherProfile {
  id: string;
  email: string;
  role: string;
  is_admin: boolean;
  display_name: string;
  terms_accepted: boolean;
  terms_version: string | null;
  terms_accepted_at: string | null;
}

export interface PublisherTerms {
  version: string;
  sentence: string;
  points: string[];
  accepted: boolean;
  accepted_version: string | null;
  accepted_at: string | null;
  current: boolean;
}

export interface PublisherMe {
  profile: PublisherProfile;
  terms: PublisherTerms;
  admin: boolean;
}

export interface BookStats {
  shelf_adds: number;
  copies_bought: number;
  revenue_pence: number;
  readers_finished: number;
  still_reading: number;
  rating_count: number;
  average_rating: number;
  reader_talk_count: number;
  preview_reads: number;
}

export interface DashboardBook {
  id: string;
  publisher_id: string;
  publisher_name: string;
  publisher_email: string;
  title: string;
  author: string;
  description: string;
  language: string;
  categories: string[];
  tags: string[];
  format: string;
  price_pence: number;
  is_free: boolean;
  feedback_consent_reddit: boolean;
  status: string;
  reject_reason: string | null;
  stripe_product_id: string | null;
  stripe_price_id: string | null;
  file_name: string;
  file_size: number;
  word_count: number;
  has_cover: boolean;
  cover_url: string | null;
  submitted_at: string | null;
  reviewed_at: string | null;
  published_at: string | null;
  unpublished_at: string | null;
  created_at: string;
  updated_at: string;
  stats: BookStats;
}

export interface DashboardTotals {
  books: number;
  published: number;
  pending: number;
  draft: number;
  shelf_adds: number;
  copies_bought: number;
  revenue_pence: number;
  readers_finished: number;
  still_reading: number;
  rating_count: number;
  average_rating: number;
  reader_talk_count: number;
  preview_reads: number;
}

export interface DashboardPublisher {
  id: string;
  display_name: string;
  email: string;
  role: string;
  terms_accepted: boolean;
  book_count: number;
  published_count: number;
  pending_count: number;
}

export interface DashboardStatement {
  publisher_id: string;
  publisher_name: string;
  publisher_email: string;
  month: string;
  sales_count: number;
  gross_pence: number;
  fees_pence: number;
  refunds_pence: number;
  net_pence: number;
  publisher_share_pence: number;
  pagefold_share_pence: number;
  payout_status: string;
  payout_reference: string | null;
  paid_at: string | null;
}

export interface PendingBook {
  id: string;
  title: string;
  author: string;
  publisher_id: string;
  publisher_name: string;
  price_pence: number;
  format: string;
  status: string;
  submitted_at: string | null;
  updated_at: string;
  description: string;
  cover_url: string | null;
}

export interface DashboardPurchase {
  id: string;
  book_id: string;
  book_title: string;
  buyer_id: string;
  buyer_email: string;
  publisher_id: string;
  publisher_name: string;
  amount_pence: number;
  currency: string;
  status: string;
  stripe_fee_pence: number;
  created_at: string;
  paid_at: string | null;
  refunded_at: string | null;
  refund_note: string | null;
}

export interface ChartMonth {
  month: string;
  sales_count: number;
  gross_pence: number;
  publisher_share_pence: number;
}

export interface Dashboard {
  month: string;
  publisher: (PublisherProfile & { terms_accepted_at?: string | null }) | null;
  publishers: DashboardPublisher[];
  books: DashboardBook[];
  totals: DashboardTotals;
  pending_count: number;
  pending_queue: PendingBook[];
  statements: DashboardStatement[];
  purchases: DashboardPurchase[];
  charts: ChartMonth[];
  is_admin: boolean;
  scope: string;
  stripe?: { secret_key: "set" | "unset"; webhook_secret: "set" | "unset" };
}

export interface AuditEntry {
  id: number;
  actor_id: string | null;
  action: string;
  target: string;
  detail: Record<string, unknown>;
  created_at: string;
}

export async function publisherMe(): Promise<PublisherMe> {
  return await request<PublisherMe>("/v1/publisher/me");
}

export async function acceptPublisherTerms(version: string, displayName: string): Promise<void> {
  await request("/v1/publisher/terms", {
    method: "POST",
    body: JSON.stringify({ version, display_name: displayName }),
  });
}

export async function publisherDashboard(options: {
  month?: string;
  publisherId?: string;
  admin?: boolean;
} = {}): Promise<Dashboard> {
  const params = new URLSearchParams();
  if (options.month) params.set("month", options.month);
  if (options.publisherId) params.set("publisher_id", options.publisherId);
  const query = params.toString();
  const base = options.admin ? "/v1/admin/publisher/overview" : "/v1/publisher/dashboard";
  return await request<Dashboard>(`${base}${query ? `?${query}` : ""}`);
}

export interface SaveBookPayload {
  title: string;
  author: string;
  description: string;
  language: string;
  categories: string[];
  tags: string[];
  is_free: boolean;
  price_pence: number;
  feedback_consent_reddit: boolean;
  file_name?: string;
  file_base64?: string;
  document?: Document;
  cover?: { type: string; data_base64: string } | null;
}

export async function savePublisherBook(
  payload: SaveBookPayload,
  id?: string,
): Promise<DashboardBook> {
  const answer = await request<{ book: DashboardBook }>(
    id ? `/v1/publisher/books/${encodeURIComponent(id)}` : "/v1/publisher/books",
    { method: id ? "PUT" : "POST", body: JSON.stringify(payload) },
  );
  return answer.book;
}

export async function fetchPublisherBook(id: string): Promise<DashboardBook> {
  const answer = await request<{ book: DashboardBook }>(`/v1/publisher/books/${encodeURIComponent(id)}`);
  return answer.book;
}

export async function submitPublisherBook(id: string): Promise<DashboardBook> {
  const answer = await request<{ book: DashboardBook }>(
    `/v1/publisher/books/${encodeURIComponent(id)}/submit`,
    { method: "POST", body: "{}" },
  );
  return answer.book;
}

export async function unpublishPublisherBook(id: string): Promise<DashboardBook> {
  const answer = await request<{ book: DashboardBook }>(
    `/v1/publisher/books/${encodeURIComponent(id)}/unpublish`,
    { method: "POST", body: "{}" },
  );
  return answer.book;
}

export async function deletePublisherBook(id: string): Promise<void> {
  await request(`/v1/publisher/books/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function approvePublisherBook(id: string): Promise<{
  book: Record<string, unknown>;
  stripe: Record<string, unknown>;
}> {
  return await request(`/v1/admin/publisher/books/${encodeURIComponent(id)}/approve`, {
    method: "POST",
    body: "{}",
  });
}

export async function rejectPublisherBook(id: string, reason: string): Promise<void> {
  await request(`/v1/admin/publisher/books/${encodeURIComponent(id)}/reject`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export async function ensureStripeProduct(id: string): Promise<Record<string, unknown>> {
  const answer = await request<{ stripe: Record<string, unknown> }>(
    `/v1/admin/publisher/books/${encodeURIComponent(id)}/stripe`,
    { method: "POST", body: "{}" },
  );
  return answer.stripe;
}

export async function refundPurchase(id: string, note: string): Promise<void> {
  await request(`/v1/admin/purchases/${encodeURIComponent(id)}/refund`, {
    method: "POST",
    body: JSON.stringify({ note }),
  });
}

export async function markPayoutPaid(payload: {
  publisher_id: string;
  month: string;
  reference: string;
  paid_on?: string;
}): Promise<void> {
  await request("/v1/admin/payouts", { method: "POST", body: JSON.stringify(payload) });
}

export async function adminAudit(): Promise<AuditEntry[]> {
  const answer = await request<{ entries: AuditEntry[] }>("/v1/admin/audit");
  return Array.isArray(answer.entries) ? answer.entries : [];
}

// ---------------------------------------------------------------------------
// Store calls for publisher books
// ---------------------------------------------------------------------------

export interface ServerStoreBook {
  id: string;
  title: string;
  author: string;
  description: string;
  language: string;
  categories: string[];
  tags: string[];
  format: string;
  price_pence: number;
  is_free: boolean;
  feedback_consent_reddit: boolean;
  publisher_name: string;
  word_count: number;
  cover_url: string | null;
  published_at: string | null;
  average_rating: number;
  rating_count: number;
  publisher_id?: string;
}

export function rawPublisherId(value: string): string {
  return value.startsWith("pub-") ? value.slice(4) : value;
}

export function publisherCatalogBook(server: ServerStoreBook): CatalogBook {
  const rawId = rawPublisherId(server.id);
  return {
    id: `pub-${rawId}`,
    source: "publisher",
    source_id: rawId,
    title: server.title,
    authors: [server.author],
    language: server.language,
    licence: "Published on Pagefold",
    licence_url: "",
    source_url: `/publisher.html`,
    download_url: `${API_BASE}/v1/store/books/${encodeURIComponent(rawId)}/file`,
    cover_url: server.cover_url,
    cover_licence: "",
    subject: server.categories?.[0] ?? null,
    copies: 1,
    languages: 1,
    publisher_book_id: rawId,
    publisher_id: server.publisher_id ?? null,
    publisher_name: server.publisher_name,
    description: server.description,
    price_pence: server.price_pence,
    is_free: server.is_free,
    feedback_consent_reddit: server.feedback_consent_reddit,
    format: server.format,
    word_count: server.word_count,
    categories: server.categories ?? [],
    tags: server.tags ?? [],
    average_rating: server.average_rating,
    rating_count: server.rating_count,
  };
}

export async function serverStoreBooks(): Promise<CatalogBook[]> {
  try {
    const answer = await request<{ books: ServerStoreBook[] }>("/v1/store/books");
    return Array.isArray(answer.books) ? answer.books.map(publisherCatalogBook) : [];
  } catch {
    return [];
  }
}

export async function serverStoreBook(rawId: string): Promise<PublisherBookInfo> {
  const answer = await request<{ book: PublisherBookInfo }>(
    `/v1/store/books/${encodeURIComponent(rawPublisherId(rawId))}`,
  );
  return answer.book;
}

export async function publisherCatalogFromServer(rawId: string): Promise<CatalogBook> {
  const book = await serverStoreBook(rawId);
  return {
    id: `pub-${rawPublisherId(book.id)}`,
    source: "publisher",
    source_id: rawPublisherId(book.id),
    title: book.title,
    authors: [book.author],
    language: book.language,
    licence: "Published on Pagefold",
    licence_url: "",
    source_url: "/publisher.html",
    download_url: `${API_BASE}/v1/store/books/${encodeURIComponent(rawPublisherId(book.id))}/file`,
    cover_url: book.cover_url,
    cover_licence: "",
    subject: book.categories?.[0] ?? null,
    copies: 1,
    languages: 1,
    publisher_book_id: rawPublisherId(book.id),
    publisher_id: book.publisher_id,
    publisher_name: book.publisher_name,
    description: book.description,
    price_pence: book.price_pence,
    is_free: book.is_free,
    feedback_consent_reddit: book.feedback_consent_reddit,
    format: book.format,
    word_count: book.word_count,
    categories: book.categories ?? [],
    tags: book.tags ?? [],
    average_rating: book.average_rating,
    rating_count: book.rating_count,
  };
}

export async function startCheckout(rawId: string): Promise<{ url: string }> {
  checkSameOrigin();
  return await request<{ url: string }>(
    `/v1/store/books/${encodeURIComponent(rawPublisherId(rawId))}/checkout`,
    { method: "POST", body: "{}" },
  );
}

export async function trackPreviewRead(rawId: string): Promise<void> {
  try {
    await request(`/v1/store/books/${encodeURIComponent(rawPublisherId(rawId))}/preview-read`, {
      method: "POST",
      body: "{}",
    });
  } catch {
    // Counting a preview read must never stop the page from showing.
  }
}

export async function storeContent(rawId: string): Promise<{
  book_id: string;
  full: boolean;
  document?: Document;
  preview?: { chapters: Chapter[]; words: number; total_words: number; percent: number } | null;
  error?: string;
}> {
  const response = await fetch(
    `${API_BASE}/v1/store/books/${encodeURIComponent(rawPublisherId(rawId))}/content`,
    { credentials: "include", headers: { accept: "application/json" }, cache: "no-store" },
  );
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new PublisherApiError(
      response.status,
      typeof body.error === "string" ? body.error : `The book answered ${String(response.status)}.`,
      body,
    );
  }
  return body as unknown as Awaited<ReturnType<typeof storeContent>>;
}

export async function storeFileBytes(rawId: string): Promise<Uint8Array> {
  const response = await fetch(
    `${API_BASE}/v1/store/books/${encodeURIComponent(rawPublisherId(rawId))}/file`,
    { credentials: "include", cache: "no-store" },
  );
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: unknown };
    throw new PublisherApiError(
      response.status,
      typeof body.error === "string" ? body.error : "The book file is not available.",
      body as Record<string, unknown>,
    );
  }
  return new Uint8Array(await response.arrayBuffer());
}

export async function talkForPublisherBook(
  rawId: string,
  title: string,
  author: string | null,
  lang: string,
): Promise<ReaderTalk & { allowed?: boolean }> {
  const params = new URLSearchParams();
  params.set("book_id", rawPublisherId(rawId));
  params.set("title", title);
  params.set("author", author ?? "");
  params.set("lang", lang);
  const answer = await request<{
    posts?: unknown;
    source?: unknown;
    translated?: unknown;
    cached?: unknown;
    fetched_at?: unknown;
    allowed?: unknown;
  }>(`/v1/reader-talk?${params.toString()}`);
  const posts = Array.isArray(answer.posts) ? (answer.posts as ReaderTalk["posts"]) : [];
  return {
    posts: posts.filter(
      (post) => post && typeof post.title === "string" && typeof post.url === "string" && typeof post.excerpt === "string",
    ),
    source: answer.source === "reddit" || answer.source === "hacker-news" ? answer.source : "none",
    translated: answer.translated === true,
    cached: answer.cached === true,
    fetched_at: typeof answer.fetched_at === "number" ? answer.fetched_at : 0,
    allowed: answer.allowed === true,
  };
}

function checkSameOrigin(): void {
  // The Worker and the Pages proxy both check the origin; this is a fast guard
  // so a page on another site never starts a checkout here.
  if (typeof location !== "undefined" && !/^https?:$/.test(location.protocol)) {
    throw new PublisherApiError(400, "Checkout is available on the Pagefold website.");
  }
}

export function isPublisherRole(role: AccountRole | string | undefined, isAdmin: boolean): boolean {
  return isAdmin || role === "admin" || role === "publisher";
}
