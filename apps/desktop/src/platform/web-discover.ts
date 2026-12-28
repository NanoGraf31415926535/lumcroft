// P4 discovery in the browser: server search, fair home section spots and the
// rich public book page. All calls are public; no sign in is needed for a free
// book or a paid book's sample.

import type {
  CatalogBook,
  DiscoverBook,
  DiscoverHome,
  DiscoverSearchResult,
} from "../types";

function stringIn(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function numberIn(value: unknown, fallback = 0): number {
  const found = typeof value === "number" ? value : Number(value);
  return Number.isFinite(found) ? found : fallback;
}

function stringsIn(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function bookOf(value: unknown): DiscoverBook | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const held = value as Record<string, unknown>;
  const id = stringIn(held.id);
  const title = stringIn(held.title);
  if (!id || !title) {
    return null;
  }
  const series = held.series && typeof held.series === "object" && !Array.isArray(held.series)
    ? (held.series as Record<string, unknown>)
    : null;
  const preview = held.preview && typeof held.preview === "object" ? (held.preview as DiscoverBook["preview"]) : null;
  return {
    id,
    title,
    author: stringIn(held.author),
    pen_name: typeof held.pen_name === "string" ? held.pen_name : null,
    author_slug: typeof held.author_slug === "string" ? held.author_slug : null,
    author_url: typeof held.author_url === "string" ? held.author_url : null,
    work_id: typeof held.work_id === "string" ? held.work_id : null,
    work_slug: typeof held.work_slug === "string" ? held.work_slug : null,
    work_url: typeof held.work_url === "string" ? held.work_url : null,
    description: typeof held.description === "string" ? held.description : null,
    language: typeof held.language === "string" ? held.language : null,
    categories: stringsIn(held.categories),
    tags: stringsIn(held.tags),
    format: stringIn(held.format, "epub"),
    price_pence: numberIn(held.price_pence),
    list_price_pence: numberIn(held.list_price_pence),
    sale_price_pence: typeof held.sale_price_pence === "number" ? held.sale_price_pence : null,
    on_sale: held.on_sale === true,
    is_free: held.is_free === true || numberIn(held.price_pence) === 0,
    cover_url: typeof held.cover_url === "string" ? held.cover_url : null,
    published_at: typeof held.published_at === "string" ? held.published_at : null,
    word_count: numberIn(held.word_count),
    average_rating: numberIn(held.average_rating),
    rating_count: numberIn(held.rating_count),
    series: series
      ? {
          id: stringIn(series.id),
          title: stringIn(series.title),
          slug: typeof series.slug === "string" ? series.slug : null,
          position: typeof series.position === "number" ? series.position : null,
          url: typeof series.url === "string" ? series.url : null,
        }
      : null,
    sample_type: typeof held.sample_type === "string" ? held.sample_type : null,
    sample_percent: typeof held.sample_percent === "number" ? held.sample_percent : null,
    has_sample: held.has_sample === true,
    sample_title: typeof held.sample_title === "string" ? held.sample_title : null,
    sample_url: typeof held.sample_url === "string" ? held.sample_url : null,
    publisher_name: typeof held.publisher_name === "string" ? held.publisher_name : null,
    share_code: typeof held.share_code === "string" ? held.share_code : null,
    share_url: typeof held.share_url === "string" ? held.share_url : null,
    match_score: typeof held.match_score === "number" ? held.match_score : 0,
    fair_score: typeof held.fair_score === "number" ? held.fair_score : 0,
    verified: held.verified === true,
    preview,
    sample: held.sample && typeof held.sample === "object" ? (held.sample as DiscoverBook["sample"]) : preview,
    owned: held.owned === true,
    can_read: held.can_read === true,
    access: typeof held.access === "string" ? held.access : undefined,
  };
}

async function discoverRequest(path: string): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      credentials: "include",
      headers: { accept: "application/json" },
    });
  } catch {
    throw new Error("Discovery cannot be reached. Check your connection and try again.");
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new Error(
      typeof body.error === "string" ? body.error : `Discovery answered ${response.status}.`,
    );
  }
  return body;
}

/// Turn one discovery row into the store card shape the pages already use.
export function catalogOfDiscover(book: DiscoverBook): CatalogBook {
  const ending = book.format === "pdf" ? "pdf" : "epub";
  return {
    id: `pub-${book.id}`,
    source: "publisher",
    source_id: book.id,
    title: book.title,
    authors: [book.author],
    language: book.language ?? "en",
    licence: "",
    licence_url: "",
    source_url: "",
    download_url: "",
    cover_url: book.cover_url,
    cover_licence: "",
    subject: null,
    publisher_book_id: book.id,
    publisher_id: null,
    publisher_name: book.publisher_name ?? null,
    description: book.description,
    price_pence: book.price_pence,
    is_free: book.is_free,
    format: book.format ?? ending,
    word_count: book.word_count,
    categories: book.categories,
    tags: book.tags,
    average_rating: book.average_rating,
    rating_count: book.rating_count,
    share_code: book.share_code ?? null,
    pen_name: book.pen_name,
    series_title: book.series?.title ?? null,
    series_url: book.series?.url ?? null,
    author_url: book.author_url,
  };
}

export async function discoverSearch(params: {
  q?: string;
  sort?: string;
  category?: string | null;
  tag?: string | null;
  free?: boolean;
  limit?: number;
  offset?: number;
} = {}): Promise<DiscoverSearchResult> {
  const query = new URLSearchParams();
  if (params.q) query.set("q", params.q);
  if (params.sort) query.set("sort", params.sort);
  if (params.category) query.set("category", params.category);
  if (params.tag) query.set("tag", params.tag);
  if (params.free) query.set("free", "1");
  if (params.limit !== undefined) query.set("limit", String(params.limit));
  if (params.offset !== undefined) query.set("offset", String(params.offset));
  const body = await discoverRequest(`/v1/discover/search?${query.toString()}`);
  const rows = Array.isArray(body.books) ? body.books : [];
  return {
    books: rows.map(bookOf).filter((book): book is DiscoverBook => book !== null),
    total: numberIn(body.total),
    limit: numberIn(body.limit, 20),
    offset: numberIn(body.offset),
    sort: stringIn(body.sort, "relevance"),
    query: stringIn(body.query),
    category: typeof body.category === "string" ? body.category : null,
    tag: typeof body.tag === "string" ? body.tag : null,
    free_only: body.free_only === true,
    ranking: (body.ranking && typeof body.ranking === "object" ? body.ranking : {}) as Record<string, unknown>,
  };
}

export async function discoverHome(): Promise<DiscoverHome> {
  const body = await discoverRequest("/v1/discover/home");
  const listOf = (value: unknown): DiscoverBook[] =>
    (Array.isArray(value) ? value : []).map(bookOf).filter((book): book is DiscoverBook => book !== null);
  const categories = Array.isArray(body.categories)
    ? body.categories
        .map((row) => row as Record<string, unknown>)
        .filter((row) => typeof row.category === "string")
        .map((row) => ({ category: String(row.category), books: numberIn(row.books) }))
    : [];
  return {
    new_releases: listOf(body.new_releases),
    fresh_voices: listOf(body.fresh_voices),
    hidden_gems: listOf(body.hidden_gems),
    categories,
    ranking: (body.ranking && typeof body.ranking === "object" ? body.ranking : {}) as Record<string, unknown>,
  };
}

export async function discoverBook(id: string): Promise<DiscoverBook | null> {
  try {
    const body = await discoverRequest(`/v1/discover/books/${encodeURIComponent(id)}`);
    return bookOf(body.book);
  } catch {
    return null;
  }
}

/// Publisher books for the store search. New authors get fair surfacing and
/// free books come back to a signed-out visitor too.
export async function discoverStoreBooks(
  query: string,
  category: string | null,
  sort = "relevance",
  tag: string | null = null,
): Promise<CatalogBook[]> {
  const answer = await discoverSearch({
    q: query,
    sort,
    category,
    tag,
    limit: 50,
  });
  return answer.books.map(catalogOfDiscover);
}
