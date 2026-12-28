// P4 reading AI with citations.
//
// A reader selects a few passages of the open book and asks one question about
// them. Only those passages and the question leave this Worker, never the
// whole book. The model answers with a short answer and short quotations; the
// server checks every quotation against the sent passage text and its range,
// and drops any that the reader could not find in the book.
//
// If the main provider fails, a second provider is tried. When no provider is
// configured, the answer is an honest 503, not a made-up answer.

import { visitorId } from "./client-ip.ts";
import type { ProxyEnv } from "./client-ip.ts";
import type { Db } from "./db.ts";
import { asDbError } from "./db.ts";
import { readTextCapped } from "./http.ts";
import { allowDaily, allowVisitor } from "./limits.ts";

/// The AI service binding, shared with the rest of the Worker's AI helper.
export interface AiAskBinding {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

/// The values this route reads. The main provider uses the same names as the
/// rest of the AI helper; the fallback has its own address and secret.
export interface AiAskEnv extends ProxyEnv {
  AI_BASE_URL?: string;
  AI_PROXY_SECRET?: string;
  AI_MODEL?: string;
  AI_SERVICE?: AiAskBinding;
  /// The second provider, tried when the first one fails or is unreachable.
  AI_FALLBACK_URL?: string;
  AI_FALLBACK_SECRET?: string;
  AI_FALLBACK_PROXY_SECRET?: string;
  AI_FALLBACK_API_KEY?: string;
  AI_FALLBACK_MODEL?: string;
  /// Most questions one visitor may ask in a minute. Default 40.
  AI_ASK_RATE_PER_MINUTE?: string;
  /// Most questions one visitor may ask in an hour. Default 400.
  AI_ASK_RATE_PER_HOUR?: string;
  /// Most questions every visitor together may ask in a day. Default 1000.
  AI_ASK_DAILY_CAP?: string;
}

/// One selected passage, as the browser sends it.
export interface AskPassage {
  chapter: number;
  block: number;
  start: number;
  end: number;
  text: string;
}

/// One validated citation, with a real place in the sent passage.
export interface AskCitation {
  chapter: number;
  block: number;
  start: number;
  end: number;
  quote: string;
}

interface AskProvider {
  name: "primary" | "fallback";
  url: string;
  secret: string;
  model: string;
}

/// Limits of one ask. A whole book never fits through these.
const MAX_PASSAGES = 8;
const MAX_PASSAGE_CHARS = 2_000;
const MAX_TOTAL_CHARS = 12_000;
const MAX_QUESTION_CHARS = 1_000;
const MAX_BOOK_TITLE_CHARS = 300;
const MAX_QUOTE_CHARS = 300;
const MAX_ANSWER_CHARS = 4_000;
const MAX_BODY_BYTES = 64 * 1024;
const TIMEOUT_MS = 25_000;
const MAX_TOKENS = 520;

const NO_PROVIDER =
  "The AI helper is not set up on this service yet. No AI provider is configured.";
const ALL_FAILED = "The AI helper did not answer. Try again in a moment.";

/// A refused ask with a status and a sentence for the reader.
export class AskRefusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function json(status: number, body: unknown, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function positive(value: string | undefined, fallback: number): number {
  const found = Number((value ?? "").trim());
  return Number.isFinite(found) && found > 0 ? Math.floor(found) : fallback;
}

function whole(value: unknown): number {
  const found = typeof value === "number" ? value : Number(value);
  return Number.isFinite(found) ? Math.trunc(found) : 0;
}

function trimText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function refusalAnswer(error: unknown, cors: Record<string, string>): Response {
  if (error instanceof AskRefusal) {
    return json(error.status, { error: error.message }, cors);
  }
  const failure = asDbError(error);
  if (failure.code === "28000") return json(401, { error: "Sign in first." }, cors);
  console.error("pagefold ai ask:", failure.message);
  return json(502, { error: ALL_FAILED }, cors);
}

// ---------------------------------------------------------------------------
// Request checks
// ---------------------------------------------------------------------------

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const read = await readTextCapped(
    request,
    MAX_BODY_BYTES,
    "That selection is too long for one question. Select fewer passages.",
  );
  if (!read.ok) {
    throw new AskRefusal(413, read.detail);
  }
  const raw = read.text;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new AskRefusal(400, "That question is not valid JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AskRefusal(400, "That question must be a JSON object.");
  }
  return value as Record<string, unknown>;
}

/// Read and check the selected passages. Only these fields are kept: anything
/// else in the request, such as a whole book, is dropped and never forwarded.
export function passagesOf(value: unknown): AskPassage[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new AskRefusal(400, "Select one or more passages first.");
  }
  if (value.length > MAX_PASSAGES) {
    throw new AskRefusal(400, `Select at most ${String(MAX_PASSAGES)} passages.`);
  }
  const passages: AskPassage[] = [];
  let total = 0;
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new AskRefusal(400, "A passage is not in the right shape.");
    }
    const row = entry as Record<string, unknown>;
    const text = typeof row.text === "string" ? row.text : "";
    if (!text.trim()) {
      throw new AskRefusal(400, "A selected passage is empty.");
    }
    if (text.length > MAX_PASSAGE_CHARS) {
      throw new AskRefusal(413, "One selected passage is too long. Select a shorter passage.");
    }
    total += text.length;
    if (total > MAX_TOTAL_CHARS) {
      throw new AskRefusal(413, "That selection is too long for one question. Select fewer passages.");
    }
    const start = Math.max(0, whole(row.start));
    const end = Math.max(start, whole(row.end));
    passages.push({
      chapter: Math.max(0, whole(row.chapter)),
      block: Math.max(0, whole(row.block)),
      start,
      end,
      text,
    });
  }
  return passages;
}

/// The raw publisher book id behind a shelf path, store id or plain id.
export function publisherIdOf(raw: string): string {
  let id = raw.trim();
  if (id.startsWith("store:pub-")) {
    id = id.slice("store:pub-".length);
    id = id.replace(/\.(epub|pdf)$/i, "");
  } else if (id.startsWith("pub-")) {
    id = id.slice(4);
  }
  return id;
}

/// Refuse a locked publisher book. A free approved book, an owner or an admin
/// has `full` access; a paid book without a live right has `preview` or `none`.
async function checkBookAccess(
  rawBookId: string,
  bookId: string,
  db: Db,
  owner: string | null,
  cors: Record<string, string>,
): Promise<Response | null> {
  const raw = rawBookId.trim();
  if (!raw) {
    return null;
  }
  let access = "missing";
  try {
    const rows = await db.run(owner, [
      { text: "select pagefold_publisher_access($1) as access", values: [bookId] },
    ]);
    access = typeof rows[0]?.[0]?.access === "string" ? String(rows[0]?.[0]?.access) : "missing";
  } catch (error) {
    const failure = asDbError(error);
    // A database without the publisher tables cannot hold a locked book.
    if (failure.code === "42P01" || failure.code === "42883") {
      return null;
    }
    throw error;
  }
  if (access === "missing") {
    // Only ids that name a Lumcroft publisher book are refused as unknown.
    // Bundled public-domain ids (Project Gutenberg, the Internet Archive) are
    // free to ask about and do not live in the publisher table.
    if (raw.startsWith("pub-") || raw.startsWith("store:pub-")) {
      return json(404, { error: "There is no such book." }, cors);
    }
    return null;
  }
  if (access === "full") {
    return null;
  }
  return json(
    403,
    { error: "This book is locked. Buy it or read the free sample before asking about the full text." },
    cors,
  );
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

function providersOf(env: AiAskEnv): AskProvider[] {
  const list: AskProvider[] = [];
  const primary = (env.AI_BASE_URL ?? "").trim();
  if (primary) {
    list.push({
      name: "primary",
      url: primary,
      secret: (env.AI_PROXY_SECRET ?? "").trim(),
      model: (env.AI_MODEL ?? "").trim(),
    });
  }
  const fallback = (env.AI_FALLBACK_URL ?? "").trim();
  if (fallback) {
    list.push({
      name: "fallback",
      url: fallback,
      secret:
        (env.AI_FALLBACK_SECRET ?? "").trim() ||
        (env.AI_FALLBACK_PROXY_SECRET ?? "").trim() ||
        (env.AI_FALLBACK_API_KEY ?? "").trim(),
      model: (env.AI_FALLBACK_MODEL ?? "").trim(),
    });
  }
  return list;
}

interface ProviderReply {
  ok: boolean;
  text: string;
  note: string;
}

/// One call to one provider. Any error, empty answer or timeout is a failed
/// try, so the next provider can answer.
async function callProvider(
  provider: AskProvider,
  messages: { role: "system" | "user"; content: string }[],
  request: Request,
  env: AiAskEnv,
): Promise<ProviderReply> {
  const body: Record<string, unknown> = {
    messages,
    temperature: 0.15,
    max_tokens: MAX_TOKENS,
  };
  if (provider.model) {
    body.model = provider.model;
  }
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
  };
  if (provider.secret) {
    headers.authorization = `Bearer ${provider.secret}`;
  }
  const visitor = visitorId(request, env);
  if (visitor) {
    headers["x-pagefold-client-ip"] = visitor;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const init: RequestInit = {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: controller.signal,
  };
  let response: Response | null = null;
  try {
    response = await fetch(provider.url, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      clearTimeout(timer);
      return { ok: false, text: "", note: "timeout" };
    }
    response = null;
  }
  // Inside the account, the service binding can reach a sibling Worker when
  // the public address is refused. A direct provider is called by address only.
  if (env.AI_SERVICE && (!response || !response.ok)) {
    try {
      const bound = await env.AI_SERVICE.fetch(provider.url, init);
      if (bound.ok || !response) {
        response = bound;
      }
    } catch {
      // Keep the first answer when there was one.
    }
  }
  clearTimeout(timer);
  if (!response) {
    return { ok: false, text: "", note: "unreachable" };
  }
  if (!response.ok) {
    const raw = await response.text().catch(() => "");
    return { ok: false, text: "", note: raw.slice(0, 200) || `status ${String(response.status)}` };
  }
  const kind = (response.headers.get("content-type") ?? "").toLowerCase();
  if (kind.includes("application/json")) {
    const data = (await response.json().catch(() => null)) as
      | {
          text?: unknown;
          choices?: { message?: { content?: unknown } }[];
          error?: unknown;
        }
      | null;
    const text = textOf(data);
    if (text) {
      return { ok: true, text, note: "" };
    }
    return { ok: false, text: "", note: errorNote(data?.error) || "empty answer" };
  }
  const raw = (await response.text().catch(() => "")).trim();
  if (raw) {
    return { ok: true, text: raw, note: "" };
  }
  return { ok: false, text: "", note: "empty answer" };
}

function textOf(data: { text?: unknown; choices?: { message?: { content?: unknown } }[] } | null): string {
  if (!data) {
    return "";
  }
  if (typeof data.text === "string") {
    return data.text.trim();
  }
  const first = data.choices?.[0]?.message?.content;
  return typeof first === "string" ? first.trim() : "";
}

function errorNote(error: unknown): string {
  if (!error) {
    return "";
  }
  if (typeof error === "string") {
    return error;
  }
  if (typeof error === "object") {
    const held = error as { message?: unknown; error?: unknown };
    if (typeof held.message === "string") {
      return held.message;
    }
    if (typeof held.error === "string") {
      return held.error;
    }
  }
  return "";
}

// ---------------------------------------------------------------------------
// Answer parsing and citation checks
// ---------------------------------------------------------------------------

interface ParsedAnswer {
  answer: string;
  citations: AskCitation[];
  dropped: number;
}

/// Plain words for comparison: whitespace collapsed and case lowered. This
/// lets a model's line wrap or capital letter pass, but not invented words.
function flatWords(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

function passageFor(
  raw: Record<string, unknown>,
  quote: string,
  passages: AskPassage[],
): AskPassage | null {
  const index = whole(raw.passage);
  if (raw.passage !== undefined && raw.passage !== null) {
    // An explicit passage number that is not one of the sent passages is an
    // invented place: drop it rather than guessing where the quote came from.
    if (!Number.isFinite(Number(raw.passage)) || index < 0 || index >= passages.length) {
      return null;
    }
    const chosen = passages[index]!;
    // When the model also gives a place, it must agree with the passage.
    if (raw.chapter !== undefined && whole(raw.chapter) !== chosen.chapter) {
      return null;
    }
    if (raw.block !== undefined && whole(raw.block) !== chosen.block) {
      return null;
    }
    return chosen;
  }
  // Without a usable index, a chapter and block can still name a sent passage.
  if (raw.chapter !== undefined && raw.block !== undefined) {
    const chapter = whole(raw.chapter);
    const block = whole(raw.block);
    return (
      passages.find(
        (item) =>
          item.chapter === chapter &&
          item.block === block &&
          flatWords(item.text).includes(flatWords(quote)),
      ) ?? null
    );
  }
  // Last, a quote that is unique to one selected passage can be placed there.
  const matches = passages.filter((item) => flatWords(item.text).includes(flatWords(quote)));
  return matches.length === 1 ? matches[0]! : null;
}

/// Check every returned citation against the sent passages. A quote must be
/// real words inside the sent passage text; a citation for another chapter,
/// another range or an invented quotation is dropped.
export function validateCitations(
  rawCitations: unknown,
  passages: AskPassage[],
): { citations: AskCitation[]; dropped: number } {
  if (!Array.isArray(rawCitations)) {
    return { citations: [], dropped: 0 };
  }
  const citations: AskCitation[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const entry of rawCitations.slice(0, 24)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      dropped += 1;
      continue;
    }
    const row = entry as Record<string, unknown>;
    const rawQuote = typeof row.quote === "string" ? row.quote.trim() : "";
    if (!rawQuote) {
      dropped += 1;
      continue;
    }
    const quote = rawQuote.slice(0, MAX_QUOTE_CHARS).trim();
    const passage = passageFor(row, quote, passages);
    if (!passage) {
      dropped += 1;
      continue;
    }
    const haystack = flatWords(passage.text);
    if (!haystack.includes(flatWords(quote))) {
      dropped += 1;
      continue;
    }
    // When the quote appears exactly as written, the citation points at the
    // exact character range inside the passage; otherwise the sent range stands.
    const at = passage.text.indexOf(quote);
    const start = at >= 0 ? passage.start + at : passage.start;
    const end = at >= 0 ? start + quote.length : passage.end;
    const key = `${String(passage.chapter)}:${String(passage.block)}:${String(start)}:${String(end)}:${quote}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    citations.push({
      chapter: passage.chapter,
      block: passage.block,
      start,
      end,
      quote,
    });
  }
  return { citations, dropped };
}

/// Read the model's answer as JSON with an answer and citations. When the
/// model ignores the JSON shape but gives words, those words still answer,
/// with no citations.
export function parseAskAnswer(text: string, passages: AskPassage[]): ParsedAnswer {
  const clean = text.replace(/```(?:json)?/gi, "").trim();
  const start = clean.indexOf("{");
  const end = clean.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(clean.slice(start, end + 1)) as Record<string, unknown>;
      const answer =
        typeof parsed.answer === "string" ? parsed.answer.trim().slice(0, MAX_ANSWER_CHARS) : "";
      if (answer) {
        const checked = validateCitations(parsed.citations, passages);
        return { answer, citations: checked.citations, dropped: checked.dropped };
      }
    } catch {
      // Fall through to the plain words.
    }
  }
  return { answer: clean.slice(0, MAX_ANSWER_CHARS), citations: [], dropped: 0 };
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

/// The cache key: the book or edition, the question, the exact passage texts
/// and ranges, and the model. A change to any of them makes a new key.
export async function askCacheKey(input: {
  bookId?: string | null;
  bookTitle?: string;
  question: string;
  passages: AskPassage[];
  model?: string;
}): Promise<string> {
  const passages = input.passages.map((passage) => [
    passage.chapter,
    passage.block,
    passage.start,
    passage.end,
    passage.text,
  ]);
  const data = new TextEncoder().encode(
    JSON.stringify({
      v: 1,
      edition: input.bookId ?? "",
      title: input.bookTitle ?? "",
      question: input.question,
      passages,
      model: input.model ?? "",
    }),
  );
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

interface CachedAsk {
  answer: string;
  citations: AskCitation[];
}

async function readCache(key: string, db: Db): Promise<CachedAsk | null> {
  try {
    const rows = await db.run(null, [
      { text: "select answer from ai_ask_cache where key = $1", values: [key] },
    ]);
    const held = rows[0]?.[0]?.answer;
    const parsed =
      typeof held === "string" ? (JSON.parse(held) as unknown) : held;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const row = parsed as Record<string, unknown>;
    const answer = typeof row.answer === "string" ? row.answer : "";
    if (!answer.trim()) {
      return null;
    }
    const citations = Array.isArray(row.citations)
      ? (row.citations as AskCitation[]).filter(
          (item) =>
            item &&
            typeof item === "object" &&
            typeof item.quote === "string" &&
            typeof item.chapter === "number" &&
            typeof item.block === "number",
        )
      : [];
    return { answer, citations };
  } catch {
    // A cache that has not run its migration yet is a miss, not a failure.
    return null;
  }
}

async function writeCache(key: string, value: CachedAsk, db: Db): Promise<void> {
  try {
    await db.run(null, [
      {
        text: `insert into ai_ask_cache (key, answer) values ($1, $2::jsonb)
               on conflict (key) do update set answer = excluded.answer, made_at = now()`,
        values: [key, JSON.stringify(value)],
      },
    ]);
  } catch {
    // A cache that cannot be written is not a failed answer.
  }
}

// ---------------------------------------------------------------------------
// The route
// ---------------------------------------------------------------------------

/// Handle POST /v1/ai/ask. Returns null for every other path.
export async function handleAiAsk(
  request: Request,
  path: string,
  env: AiAskEnv,
  db: Db,
  owner: string | null,
  cors: Record<string, string>,
): Promise<Response | null> {
  if (path !== "/v1/ai/ask") {
    return null;
  }
  if (request.method !== "POST") {
    return json(405, { error: "The AI helper answers a POST request only." }, cors);
  }
  try {
    const body = await readBody(request);
    const question = trimText(body.question, MAX_QUESTION_CHARS + 1);
    if (!question) {
      throw new AskRefusal(400, "Ask a question about the selected passages first.");
    }
    if (question.length > MAX_QUESTION_CHARS) {
      throw new AskRefusal(400, "That question is too long. Keep it under 1000 characters.");
    }
    const passages = passagesOf(body.passages);
    const rawBookId = trimText(body.book_id, 200);
    const bookTitle = trimText(body.book_title, MAX_BOOK_TITLE_CHARS);
    const bookId = rawBookId ? publisherIdOf(rawBookId) : "";

    // The provider is checked before any database or provider work, so an
    // unconfigured service answers plainly and spends nothing.
    const providers = providersOf(env);
    if (providers.length === 0) {
      return json(503, { error: NO_PROVIDER, configured: false }, cors);
    }

    if (rawBookId) {
      const refused = await checkBookAccess(rawBookId, bookId, db, owner, cors);
      if (refused) {
        return refused;
      }
    }

    // Counted in Postgres so every isolate and every visitor share one
    // allowance, with a separate daily cap for the service as a whole.
    const open = async () => db;
    const allowed = await allowVisitor(
      request,
      env,
      "ai_ask",
      positive(env.AI_ASK_RATE_PER_MINUTE, 40),
      positive(env.AI_ASK_RATE_PER_HOUR, 400),
      open,
    );
    if (!allowed) {
      return json(
        429,
        { error: "You have asked the AI a lot in a short time. Try again in a minute." },
        cors,
      );
    }
    if (!(await allowDaily("ai_ask", positive(env.AI_ASK_DAILY_CAP, 1000), open))) {
      return json(
        429,
        { error: "The AI helper has reached its limit for today. Try again tomorrow." },
        cors,
      );
    }

    const key = await askCacheKey({
      bookId: bookId || null,
      bookTitle,
      question,
      passages,
      model: providers[0]?.model ?? "",
    });
    const kept = await readCache(key, db);
    if (kept) {
      return json(
        200,
        {
          answer: kept.answer,
          citations: kept.citations,
          book_id: bookId || null,
          cached: true,
          provider: "cache",
        },
        cors,
      );
    }

    const list = passages
      .map(
        (passage, index) =>
          `[${String(index)}] Chapter ${String(passage.chapter)}, block ${String(passage.block)} (chars ${String(passage.start)}-${String(passage.end)}):\n${passage.text}`,
      )
      .join("\n\n");
    const messages: { role: "system" | "user"; content: string }[] = [
      {
        role: "system",
        content:
          "You answer a reader's question about a book using ONLY the numbered passages you are given. Never use outside knowledge and never invent a quotation. Answer in at most 120 words, in the language of the question. Answer with JSON only, in this shape: {\"answer\": \"...\", \"citations\": [{\"passage\": 0, \"quote\": \"six to fifteen words copied exactly from that passage\"}]}. The passage number is the zero-based index of the numbered passage. Each quote must be copied exactly from the passage it names. Give one to three citations. If the passages do not hold the answer, say so plainly and return an empty citations list.",
      },
      {
        role: "user",
        content: `Question: ${question}\nBook: ${bookTitle || "unknown"}\n\nSelected passages:\n${list}`,
      },
    ];

    let parsed: ParsedAnswer | null = null;
    let used: AskProvider | null = null;
    const notes: string[] = [];
    for (const provider of providers) {
      const reply = await callProvider(provider, messages, request, env);
      if (!reply.ok) {
        notes.push(`${provider.name}: ${reply.note}`);
        continue;
      }
      const attempt = parseAskAnswer(reply.text, passages);
      if (!attempt.answer) {
        notes.push(`${provider.name}: no answer`);
        continue;
      }
      parsed = attempt;
      used = provider;
      break;
    }
    if (!parsed || !used) {
      return json(
        502,
        {
          error: ALL_FAILED,
          provider_configured: true,
          tried: providers.map((provider) => provider.name),
        },
        cors,
      );
    }

    const value: CachedAsk = { answer: parsed.answer, citations: parsed.citations };
    await writeCache(key, value, db);
    return json(
      200,
      {
        answer: value.answer,
        citations: value.citations,
        dropped: parsed.dropped,
        book_id: bookId || null,
        cached: false,
        provider: used.name,
      },
      cors,
    );
  } catch (error) {
    return refusalAnswer(error, cors);
  }
}
