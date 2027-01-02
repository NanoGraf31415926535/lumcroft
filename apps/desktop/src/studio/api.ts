// Browser calls for Author Studio. Every call sends the session cookie. The
// Worker checks the role, ownership, licence and upload state on every call.

import { API_BASE } from "../account/browser";

export class StudioApiError extends Error {
  readonly status: number;
  readonly body: Record<string, unknown>;
  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function request<T = Record<string, unknown>>(path: string, init: RequestInit = {}): Promise<T> {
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
    throw new StudioApiError(0, "Lumcroft cannot be reached. Check your connection and try again.");
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const message =
      typeof body?.error === "string" && body.error.trim()
        ? body.error.trim()
        : response.status === 401
          ? "Sign in to open Author Studio."
          : response.status === 403
            ? "Author Studio is for publisher accounts."
            : `Lumcroft answered ${String(response.status)}. Try again in a moment.`;
    throw new StudioApiError(response.status, message, body ?? {});
  }
  return (body ?? {}) as T;
}

/// Fetch one export as a file and hand it to the browser's download link.
async function downloadJson(path: string, fallbackName: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, { credentials: "include", cache: "no-store" });
  } catch {
    throw new StudioApiError(0, "Lumcroft cannot be reached. Check your connection and try again.");
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    const message = typeof body?.error === "string" ? body.error : "The export could not be made. Try again.";
    throw new StudioApiError(response.status, message, body ?? {});
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const named = /filename="([^"]+)"/.exec(disposition)?.[1];
  const text = await response.text();
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = named ?? fallbackName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface LicenceInfo {
  version: string;
  sentence: string;
  points: string[];
  text: string;
  accepted: boolean;
  accepted_version: string | null;
  accepted_at: string | null;
  current: boolean;
}

export interface ConsentEntry {
  kind: string;
  version: string;
  accepted_at: string;
}

export interface PublisherMe {
  profile: {
    id: string;
    email: string;
    role: string;
    display_name: string;
    terms_accepted: boolean;
    terms_version: string | null;
    terms_accepted_at: string | null;
  };
  terms: LicenceInfo & { version: string; sentence: string; points: string[] };
  licence: LicenceInfo & { history: ConsentEntry[] };
  admin: boolean;
}

export interface AuthorProfile {
  id: string;
  user_id?: string;
  slug: string;
  display_name: string;
  bio: string;
  website_url: string;
  status: string;
}

export interface PenName {
  id: string;
  name: string;
  slug: string;
  bio: string;
  is_default: boolean;
}

export interface AuthorMe {
  profile: AuthorProfile;
  pen_names: PenName[];
}

export interface BookStats {
  shelf_adds: number;
  copies_bought: number;
  revenue_pence: number;
  readers_finished: number;
  still_reading: number;
  rating_count: number;
  average_rating: number;
  preview_reads: number;
}

export interface StudioBook {
  id: string;
  title: string;
  author: string;
  description: string;
  language: string;
  categories: string[];
  tags: string[];
  format: string;
  file_name: string;
  file_size: number;
  word_count: number;
  price_pence: number;
  list_price_pence: number;
  sale_price_pence: number | null;
  sale_starts_at: string | null;
  sale_ends_at: string | null;
  on_sale: boolean;
  is_free: boolean;
  sample_type: string;
  sample_percent: number;
  sample_mode: string;
  sample_chapter: string | null;
  has_cover: boolean;
  cover_url: string | null;
  status: string;
  reject_reason: string | null;
  validation_status: string;
  validation_note: string;
  work_id: string | null;
  work_slug: string | null;
  pen_name_id: string | null;
  pen_name: string | null;
  share_code: string | null;
  share_url: string | null;
  submitted_at: string | null;
  reviewed_at: string | null;
  published_at: string | null;
  unpublished_at: string | null;
  updated_at: string;
  stats: BookStats;
}

export interface PriceRow {
  id: string;
  kind: string;
  price_pence: number;
  starts_at: string | null;
  ends_at: string | null;
  active: boolean;
  created_at: string;
}

export interface PricingAnswer {
  book: StudioBook;
  pricing: {
    list_price_pence: number;
    sale_price_pence: number | null;
    current_price_pence: number;
    on_sale: boolean;
    sale_starts_at: string | null;
    sale_ends_at: string | null;
    sample_type: string;
    sample_percent: number;
    sample_chapter: string | null;
    preview: Record<string, unknown> | null;
  };
  history: PriceRow[];
}

export interface RemovalRequest {
  id: string;
  book_id: string;
  book_title?: string;
  reason: string;
  status: string;
  requested_at: string;
  resolved_at: string | null;
}

export interface SeriesItem {
  work_id: string;
  position: number;
  title: string;
}

export interface Series {
  id: string;
  slug: string;
  title: string;
  description: string;
  items: SeriesItem[];
}

export interface StudioOverview {
  profile: PublisherMe["profile"];
  author: AuthorMe;
  licence: LicenceInfo & { history: ConsentEntry[] };
  counts: {
    total: number;
    draft: number;
    pending: number;
    approved: number;
    unpublished: number;
    removed: number;
    rejected: number;
  };
  books: StudioBook[];
  removal_requests: RemovalRequest[];
  series: Series[];
}

export async function studioMe(): Promise<PublisherMe> {
  return await request<PublisherMe>("/v1/publisher/me");
}

export async function acceptLicence(version: string, displayName: string): Promise<void> {
  await request("/v1/publisher/terms", {
    method: "POST",
    body: JSON.stringify({ version, display_name: displayName }),
  });
}

export async function authorMe(): Promise<AuthorMe> {
  return await request<AuthorMe>("/v1/author/me");
}

export async function studioOverview(): Promise<StudioOverview> {
  return await request<StudioOverview>("/v1/studio/overview");
}

export async function saveAuthorProfile(profile: {
  display_name: string;
  slug: string;
  bio: string;
  website_url: string;
}): Promise<{ author: AuthorMe }> {
  return await request("/v1/author/profile", { method: "PUT", body: JSON.stringify(profile) });
}

export async function addPenName(payload: {
  name: string;
  slug: string;
  bio: string;
  is_default: boolean;
}): Promise<{ pen_name: PenName }> {
  return await request("/v1/author/pen-names", { method: "POST", body: JSON.stringify(payload) });
}

export async function updatePenName(
  id: string,
  payload: { name?: string; slug?: string; bio?: string; is_default?: boolean },
): Promise<{ pen_name: PenName }> {
  return await request(`/v1/author/pen-names/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function deletePenName(id: string): Promise<void> {
  await request(`/v1/author/pen-names/${encodeURIComponent(id)}`, { method: "DELETE" });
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
  pen_name_id?: string;
  work_slug?: string;
  file_name?: string;
  file_base64?: string;
  cover?: { type: string; data_base64: string } | null;
  document?: unknown;
}

export async function saveBook(payload: SaveBookPayload, id?: string): Promise<{ book: StudioBook }> {
  return await request<{ book: StudioBook }>(
    id ? `/v1/publisher/books/${encodeURIComponent(id)}` : "/v1/publisher/books",
    { method: id ? "PUT" : "POST", body: JSON.stringify(payload) },
  );
}

export async function deleteBook(id: string): Promise<void> {
  await request(`/v1/publisher/books/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function submitBook(id: string): Promise<void> {
  await request(`/v1/publisher/books/${encodeURIComponent(id)}/submit`, { method: "POST", body: "{}" });
}

export async function unpublishBook(id: string): Promise<void> {
  await request(`/v1/publisher/books/${encodeURIComponent(id)}/unpublish`, { method: "POST", body: "{}" });
}

export interface PricingPayload {
  price_pence: number;
  sale_price_pence: number | null;
  sale_starts_at: string | null;
  sale_ends_at: string | null;
  sample_type: "none" | "percent" | "first_chapter";
  sample_percent: number;
}

export async function savePricing(id: string, payload: PricingPayload): Promise<PricingAnswer> {
  return await request<PricingAnswer>(`/v1/publisher/books/${encodeURIComponent(id)}/pricing`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function getPricing(id: string): Promise<PricingAnswer> {
  return await request<PricingAnswer>(`/v1/publisher/books/${encodeURIComponent(id)}/pricing`);
}

export async function saveDiscount(
  id: string,
  payload: { sale_price_pence: number; starts_at: string | null; ends_at: string | null },
): Promise<PricingAnswer> {
  return await request<PricingAnswer>(`/v1/publisher/books/${encodeURIComponent(id)}/discounts`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function removeDiscount(id: string): Promise<PricingAnswer> {
  return await request<PricingAnswer>(`/v1/publisher/books/${encodeURIComponent(id)}/discounts`, {
    method: "DELETE",
  });
}

export async function exportBook(id: string, title: string): Promise<void> {
  const safe = title.replace(/[^A-Za-z0-9._ -]+/g, "_").trim().slice(0, 60) || "book";
  await downloadJson(`/v1/publisher/books/${encodeURIComponent(id)}/export`, `${safe}.json`);
}

export async function exportAccount(): Promise<void> {
  await downloadJson("/v1/me/export", "lumcroft-account-export.json");
}

export async function requestRemoval(id: string, reason: string): Promise<void> {
  await request(`/v1/publisher/books/${encodeURIComponent(id)}/removal`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export async function saveSeries(payload: {
  id?: string;
  title: string;
  description: string;
  work_ids: string[];
}): Promise<{ series: Series }> {
  const path = payload.id ? `/v1/author/series/${encodeURIComponent(payload.id)}` : "/v1/author/series";
  return await request<{ series: Series }>(path, {
    method: payload.id ? "PUT" : "POST",
    body: JSON.stringify({ title: payload.title, description: payload.description, work_ids: payload.work_ids }),
  });
}

export async function deleteSeries(id: string): Promise<void> {
  await request(`/v1/author/series/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export interface EarningsTotals {
  sales_count: number;
  gross_pence: number;
  processing_pence: number;
  refunds_pence: number;
  net_pence: number;
  author_share_pence: number;
  platform_share_pence: number;
  paid_pence: number;
  pending_pence: number;
}

export interface BookEarnings {
  book_id: string;
  title: string;
  sales_count: number;
  gross_pence: number;
  processing_pence: number;
  refunds_pence: number;
  net_pence: number;
  author_share_pence: number;
  platform_share_pence: number;
}

export interface MonthEarnings {
  month: string;
  sales_count: number;
  gross_pence: number;
  processing_pence: number;
  refunds_pence: number;
  net_pence: number;
  author_share_pence: number;
  paid_pence: number;
}

export interface EarningsTransaction {
  id: string;
  kind: string;
  status: string;
  environment: string;
  simulated: boolean;
  provider_reference: string | null;
  purchase_id: string | null;
  book_id: string | null;
  book_title: string;
  currency: string;
  gross_pence: number;
  processing_pence: number;
  refund_pence: number;
  net_pence: number;
  author_share_pence: number;
  platform_share_pence: number;
  memo: string;
  created_at: string;
}

export interface Statement {
  id: string;
  publisher_id: string;
  environment: string;
  simulated: boolean;
  month: string;
  currency: string;
  sales_count: number;
  gross_pence: number;
  processing_pence: number;
  refunds_pence: number;
  net_pence: number;
  author_share_pence: number;
  platform_share_pence: number;
  closed_at: string;
  closed_by: string | null;
}

export interface PublisherEarnings {
  environment: "live";
  simulated: false;
  currency: string;
  totals: EarningsTotals;
  books: BookEarnings[];
  months: MonthEarnings[];
  payout_note: string;
  payout_blocker: string;
  simulated_mode: boolean;
  label: string;
}

export interface SimSummary {
  environment: "simulated";
  simulated: true;
  label: string;
  totals: EarningsTotals;
  books: BookEarnings[];
}

export async function getEarnings(): Promise<PublisherEarnings> {
  return await request<PublisherEarnings>("/v1/publisher/earnings");
}

export async function getEarningsTransactions(): Promise<{ environment: string; simulated: boolean; transactions: EarningsTransaction[] }> {
  return await request<{ environment: string; simulated: boolean; transactions: EarningsTransaction[] }>(
    "/v1/publisher/earnings/transactions",
  );
}

export async function getStatements(): Promise<{ statements: Statement[] }> {
  return await request<{ statements: Statement[] }>("/v1/publisher/statements");
}

export async function getSimSummary(): Promise<SimSummary> {
  return await request<SimSummary>("/v1/sim/summary");
}

export interface StudioFanbase {
  id: string;
  slug: string;
  name: string;
  description: string;
  url: string;
  created_at: string;
  updated_at: string;
}

export interface FanbaseMine {
  fanbase: StudioFanbase | null;
  author: { slug: string; display_name: string } | null;
  can_create: boolean;
  is_publisher: boolean;
}

export async function funbaseMine(): Promise<FanbaseMine> {
  return await request<FanbaseMine>("/v1/funbase/mine");
}

export async function saveFanbase(payload: {
  id?: string;
  name: string;
  description: string;
  slug: string;
}): Promise<{ fanbase: StudioFanbase }> {
  return await request("/v1/funbase/save", { method: "POST", body: JSON.stringify(payload) });
}
