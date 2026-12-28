// The AI helper of Lumcroft.
//
// The browser asks this Worker, and this Worker asks the AI service that the
// account already has. No key ever reaches a browser: the key lives on the AI
// service, and this Worker only knows its address.
//
// The address and the model name come from the environment, so the proxy can
// be replaced by a direct call to a model provider without a change in code.
//
// Every answer is text that a reader can read. A long chapter is cut into
// parts and each part is summed up, so an answer is never cut off, and the
// tokens stay small.

import { visitorId } from "./client-ip.ts";
import type { ProxyEnv } from "./client-ip.ts";
import type { Db } from "./db.ts";
import type { Query } from "./db.ts";
import { readTextCapped } from "./http.ts";

/// The AI service, reached as a service binding when the account runs it.
export interface AiBinding {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

/// The values this service reads for the AI helper.
export interface AiEnv extends ProxyEnv {
  /// The base address of the AI service, such as https://ai.example.workers.dev/.
  AI_BASE_URL?: string;
  /// The shared secret between this Worker and the AI proxy. A Worker secret.
  AI_PROXY_SECRET?: string;
  /// The model name, when the service takes one. Empty for the proxy.
  AI_MODEL?: string;
  /// The binding to the AI service, when this account runs it as a Worker.
  AI_SERVICE?: AiBinding;
  /// Most questions one visitor may ask in an hour. Default 40.
  AI_RATE_PER_HOUR?: string;
  /// Most questions one visitor may ask in a minute. Default 6.
  AI_RATE_PER_MINUTE?: string;
  /// Most questions every visitor together may ask in a day (UTC). Default 300.
  AI_DAILY_CAP?: string;
}

/// What a caller may ask for.
type Task = "summarise" | "explain" | "translate" | "find" | "recap";

/// The tokens spent by one request, added up across its model calls.
interface AiUsage {
  tokens: number;
  /// The visitor key sent to the AI proxy for its per-IP limit.
  clientIp?: string;
}

/// The longest text that one request may carry, in characters.
const MAX_TEXT = 400_000;
/// The size of one part of a long text, in characters.
const CHUNK = 3_000;
/// The most parts that are read in one pass. A longer text is summed up part
/// by part first, so the whole chapter is still read.
const MAX_PARTS = 14;
/// The longest selection that is explained or translated in one answer.
const MAX_SELECTION = 6_000;
/// One answer may take this long before the reader is told it failed.
const TIMEOUT_MS = 25_000;

/// A refusal with a status and a sentence that a reader can understand.
export class AiRefusal extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/// One question may fail once on the free model tier (an empty answer or a
/// rate error) and the same question is asked once more after a short wait.
const RETRY_WAIT_MS = 700;
const DAY_MS = 86_400_000;

/// The counters of one visitor, kept in memory when there is no database.
const memoryUse = new Map<
  string,
  { minute: number; minuteStart: number; hour: number; hourStart: number }
>();
/// The daily counter of every visitor together, kept in memory without a database.
let memoryDay = { day: 0, dayStart: 0 };

/// The answers of one process, so a second question about the same chapter does
/// not pay for the first one again. The database keeps them for longer.
const memoryCache = new Map<string, string>();
const MEMORY_CACHE_SIZE = 60;

/// Handle one AI request, or answer null when the address is another part of
/// the Worker.
export async function handleAi(
  request: Request,
  env: AiEnv,
  cors: Record<string, string>,
  open: () => Promise<Db>,
): Promise<Response> {
  if (request.method !== "POST") {
    return json(405, { error: "The AI helper answers a POST request only." }, cors);
  }
  let body: unknown;
  try {
    body = await readBody(request);
  } catch (error) {
    return refusal(error, cors);
  }
  const asked = body as { task?: unknown };
  const task = typeof asked?.task === "string" ? (asked.task as Task) : null;
  if (!task || !["summarise", "explain", "translate", "find", "recap"].includes(task)) {
    return json(
      400,
      { error: "Ask the AI helper for one of: summarise, explain, translate, find, recap." },
      cors,
    );
  }

  const base = (env.AI_BASE_URL ?? "").trim();
  if (!base) {
    return json(
      503,
      { error: "The AI helper is not set up on this service yet. Set AI_BASE_URL on the Worker." },
      cors,
    );
  }

  try {
    // Check the task payload before counting. A request that the model would
    // never see must not spend the visitor's or the shared daily quota.
    validateTask(task, body as Record<string, unknown>);
    const verdict = await withinLimit(request, env, open);
    if (!verdict.ok) {
      return json(
        429,
        {
          error: verdict.day
            ? "The AI helper has reached its limit for today. Try again tomorrow."
            : "You have asked the AI a lot in a short time. Try again in a few minutes.",
        },
        cors,
      );
    }
    const usage: AiUsage = { tokens: 0, clientIp: visitorId(request, env) };
    const answer = await answerFor(task, body as Record<string, unknown>, env, base, open, usage);
    await recordUse(task, usage.tokens, open);
    return json(200, answer, cors);
  } catch (error) {
    return refusal(error, cors);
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

function refusal(error: unknown, cors: Record<string, string>): Response {
  if (error instanceof AiRefusal) {
    return json(error.status, { error: error.message }, cors);
  }
  console.error("pagefold ai:", error instanceof Error ? error.message : String(error));
  return json(502, { error: "The AI helper did not answer. Try again in a moment." }, cors);
}

/// Check the fields that the task needs, using the same rules as the answer.
/// This runs before any quota is counted and before any model is called.
function validateTask(task: Task, body: Record<string, unknown>): void {
  if (task === "explain") {
    selectionOf(body.text);
    return;
  }
  if (task === "translate") {
    selectionOf(body.text);
    languageOf(body.language);
    return;
  }
  if (task === "summarise" || task === "recap") {
    chapterOf(body.text);
    return;
  }
  if (!nameOf(body.query, "")) {
    throw new AiRefusal(400, "Say a few words about the passage you are looking for.");
  }
  if (chaptersOf(body.chapters).length === 0) {
    throw new AiRefusal(400, "This book has no chapters to look through.");
  }
}

/// Read the JSON body of one request, with a size cap.
async function readBody(request: Request): Promise<unknown> {
  const read = await readTextCapped(
    request,
    2 * 1024 * 1024,
    "That text is too long for the AI helper.",
  );
  if (!read.ok) {
    throw new AiRefusal(413, read.detail);
  }
  const raw = read.text;
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new AiRefusal(400, "That request to the AI helper is not one it knows.");
    }
    return value;
  } catch (error) {
    if (error instanceof AiRefusal) {
      throw error;
    }
    throw new AiRefusal(400, "That request to the AI helper is not one it knows.");
  }
}

// The rate limit. One visitor is one address, so a person with no account is
// still counted, and one account on many devices is not punished twice.

async function withinLimit(
  request: Request,
  env: AiEnv,
  open: () => Promise<Db>,
): Promise<{ ok: boolean; day: boolean }> {
  const perHour = positive(env.AI_RATE_PER_HOUR, 40);
  const perMinute = positive(env.AI_RATE_PER_MINUTE, 6);
  const dailyCap = positive(env.AI_DAILY_CAP, 300);
  const bucket = visitorId(request, env);
  const now = Date.now();
  const hourStart = Math.floor(now / 3_600_000) * 3_600_000;
  const minuteStart = Math.floor(now / 60_000) * 60_000;
  const dayStart = Math.floor(now / DAY_MS) * DAY_MS;

  const counted = await countUse(bucket, hourStart, minuteStart, dayStart, open);
  if (counted) {
    if (counted.day > dailyCap) {
      return { ok: false, day: true };
    }
    return { ok: counted.hour <= perHour && counted.minute <= perMinute, day: false };
  }
  // No database: the count is kept for the life of this Worker process. It is
  // a smaller promise, and it is never a crash. Every window counts, so the
  // minute limit holds even before the tables are made.
  const held = memoryUse.get(bucket);
  const hour = held && held.hourStart === hourStart ? held.hour + 1 : 1;
  const minute = held && held.minuteStart === minuteStart ? held.minute + 1 : 1;
  memoryUse.set(bucket, { hour, hourStart, minute, minuteStart });
  memoryDay = {
    day: memoryDay.dayStart === dayStart ? memoryDay.day + 1 : 1,
    dayStart,
  };
  if (memoryDay.day > dailyCap) {
    return { ok: false, day: true };
  }
  return { ok: hour <= perHour && minute <= perMinute, day: false };
}

/// Add one question to the two counters of a visitor, and read them back.
async function countUse(
  bucket: string,
  hourStart: number,
  minuteStart: number,
  dayStart: number,
  open: () => Promise<Db>,
): Promise<{ hour: number; minute: number; day: number } | null> {
  try {
    const db = await open();
    const rows = await db.run(null, [
      {
        text: `insert into ai_use (bucket, window_start, used) values ($1, $2, 1)
               on conflict (bucket, window_start) do update set used = ai_use.used + 1
               returning used`,
        values: [bucket, hourStart],
      },
      {
        text: `insert into ai_use (bucket, window_start, used) values ($1, $2, 1)
               on conflict (bucket, window_start) do update set used = ai_use.used + 1
               returning used`,
        values: [bucket, minuteStart],
      },
      {
        text: `insert into ai_use (bucket, window_start, used) values ('day', $1, 1)
               on conflict (bucket, window_start) do update set used = ai_use.used + 1
               returning used`,
        values: [dayStart],
      },
      {
        text: "delete from ai_use where window_start < $1 and bucket <> 'day' and bucket not like 'task:%' and bucket not like '%:day'",
        values: [hourStart - 2 * 3_600_000],
      },
    ]);
    return {
      hour: numberIn(rows[0]?.[0]?.used),
      minute: numberIn(rows[1]?.[0]?.used),
      day: numberIn(rows[2]?.[0]?.used),
    };
  } catch {
    return null;
  }
}

/// Add one answered request to the daily use row of its task, in Postgres.
/// The row holds the calls in `used` and the tokens in `tokens`.
async function recordUse(task: Task, tokens: number, open: () => Promise<Db>): Promise<void> {
  try {
    const db = await open();
    const dayStart = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    await db.run(null, [
      {
        text: `insert into ai_use (bucket, window_start, used, task, tokens)
               values ($1, $2, 1, $3, $4)
               on conflict (bucket, window_start) do update set
                 used = ai_use.used + 1,
                 tokens = ai_use.tokens + excluded.tokens,
                 task = excluded.task`,
        values: [`task:${task}`, dayStart, task, Math.max(0, Math.round(tokens))],
      },
    ]);
  } catch {
    // The usage row waits for the migration; the answer still stands.
  }
}

function positive(value: string | undefined, fallback: number): number {
  const found = Number((value ?? "").trim());
  return Number.isFinite(found) && found > 0 ? Math.floor(found) : fallback;
}

function numberIn(value: unknown): number {
  const found = typeof value === "number" ? value : Number(value);
  return Number.isFinite(found) ? found : 0;
}

// The five features.

async function answerFor(
  task: Task,
  body: Record<string, unknown>,
  env: AiEnv,
  base: string,
  open: () => Promise<Db>,
  usage: AiUsage,
): Promise<Record<string, unknown>> {
  if (task === "explain") {
    const text = selectionOf(body.text);
    const answer = await chat(env, base, [
      {
        role: "system",
        content:
          "You explain a passage from a book to a reader. Answer in plain words, in one short answer of at most 60 words, in the language of the passage. Do not greet, do not repeat the passage, and do not add a heading.",
      },
      { role: "user", content: `Explain this passage:\n\n${text}` },
    ], { temperature: 0.3, maxTokens: 220 }, usage);
    return { text: answer.trim() };
  }

  if (task === "translate") {
    const text = selectionOf(body.text);
    const language = languageOf(body.language);
    const answer = await translate(env, base, text, language, usage);
    return { text: answer, language };
  }

  if (task === "summarise") {
    const text = chapterOf(body.text);
    const book = nameOf(body.book, "this book");
    const chapter = nameOf(body.chapterTitle, "this chapter");
    const key = await cacheKey("summarise", env, `${book}|${chapter}|${text}`);
    const kept = await cached(key, open);
    if (kept) {
      return { text: kept, cached: true };
    }
    const parts = splitParts(text);
    const answer =
      parts.length === 1
        ? await chat(env, base, [
            {
              role: "system",
              content:
                "You sum up one chapter of a book for a reader in three short bullets. Each bullet is one sentence of at most 18 words. Answer with the three bullets only, each on its own line, and start each line with a dash.",
            },
            { role: "user", content: `Chapter: ${chapter}\nBook: ${book}\n\n${parts[0] ?? ""}` },
          ], { temperature: 0.2, maxTokens: 320 }, usage)
        : await summariseInParts(env, base, text, book, chapter, usage);
    const clean = bullets(answer);
    await keep(key, clean, open);
    return { text: clean, cached: false };
  }

  if (task === "recap") {
    const text = chapterOf(body.text);
    const book = nameOf(body.book, "this book");
    const chapter = nameOf(body.chapterTitle, "here");
    const notes = await mapParts(env, base, text, "recap", usage);
    const answer = await chat(env, base, [
      {
        role: "system",
        content:
          "You tell a reader what has happened so far in a work of fiction, up to the point they stopped at. Write one short paragraph of at most 80 words, in the past tense, in the language of the notes. Do not spoil what comes after the stopping point, and do not add a heading.",
      },
      {
        role: "user",
        content: `Book: ${book}\nThe reader stopped at: ${chapter}\n\nNotes about the pages read so far:\n${notes.join("\n")}`,
      },
        ], { temperature: 0.3, maxTokens: 300 }, usage);

    return { text: answer.trim() };
  }

  // find: the model names the chapter and the words to look for, and the
  // reader proves both in the book it holds.
  const query = nameOf(body.query, "");
  if (!query) {
    throw new AiRefusal(400, "Say a few words about the passage you are looking for.");
  }
  const chapters = chaptersOf(body.chapters);
  if (chapters.length === 0) {
    throw new AiRefusal(400, "This book has no chapters to look through.");
  }
  const list = chapters
    .map((chapter) => `${chapter.number}. ${chapter.title}: ${chapter.excerpt}`)
    .join("\n");
  const answer = await chat(env, base, [
    {
      role: "system",
      content:
        "You find where a described passage sits in a book. You are given numbered chapters with a short excerpt of each. Answer with JSON only, in this shape: {\"chapter\": 3, \"quote\": \"six to twelve words copied exactly from the chapter\"}. The number must be one of the chapters given. The quote must be words that are in that chapter, so a reader can find it.",
    },
    { role: "user", content: `The reader looks for: ${query}\n\nChapters:\n${list}` },
  ], { temperature: 0.1, maxTokens: 200 }, usage);
  const found = foundPassage(answer, chapters);
  return found;
}

/// The chapter of one request, checked and cut to a size the service accepts.
function chapterOf(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) {
    throw new AiRefusal(400, "There is no text to send to the AI helper.");
  }
  if (text.length > MAX_TEXT) {
    throw new AiRefusal(413, "That chapter is too long for the AI helper.");
  }
  return text;
}

/// The selection of one request.
function selectionOf(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) {
    throw new AiRefusal(400, "Select some words first.");
  }
  if (text.length > MAX_SELECTION) {
    throw new AiRefusal(413, "That selection is longer than one answer can hold. Select less.");
  }
  return text;
}

function nameOf(value: unknown, fallback: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  return (text || fallback).slice(0, 300);
}

function languageOf(value: unknown): string {
  const text = nameOf(value, "");
  if (!text) {
    throw new AiRefusal(400, "Pick a language first.");
  }
  return text.slice(0, 40);
}

interface ChapterHint {
  number: number;
  title: string;
  excerpt: string;
}

function chaptersOf(value: unknown): ChapterHint[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const found: ChapterHint[] = [];
  for (const entry of value.slice(0, 400)) {
    const row = entry as { number?: unknown; title?: unknown; excerpt?: unknown };
    const number = numberIn(row?.number);
    if (number <= 0) {
      continue;
    }
    found.push({
      number,
      title: nameOf(row.title, `Chapter ${String(number)}`).slice(0, 160),
      excerpt: nameOf(row.excerpt, "").slice(0, 220),
    });
  }
  return found;
}

/// Read the answer of the model as JSON, with the chapter and the quote.
function foundPassage(
  answer: string,
  chapters: ChapterHint[],
): { chapter: number; quote: string; text: string } {
  const body = answer.replace(/```(?:json)?/gi, "").trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new AiRefusal(502, "The AI helper did not name a chapter. Try again.");
  }
  let parsed: { chapter?: unknown; quote?: unknown } = {};
  try {
    parsed = JSON.parse(body.slice(start, end + 1)) as { chapter?: unknown; quote?: unknown };
  } catch {
    throw new AiRefusal(502, "The AI helper did not name a chapter. Try again.");
  }
  const chapter = numberIn(parsed.chapter);
  const quote = typeof parsed.quote === "string" ? parsed.quote.trim() : "";
  const known = chapters.some((row) => row.number === chapter);
  if (!known) {
    throw new AiRefusal(502, "The AI helper named a chapter that is not in this book. Try again.");
  }
  return { chapter, quote, text: `Chapter ${String(chapter)}` };
}

// The calls to the model.

interface CallOptions {
  temperature: number;
  maxTokens: number;
}

/// One answer of the model, with the proxy and a direct provider both accepted.
async function chat(
  env: AiEnv,
  base: string,
  messages: { role: "system" | "user"; content: string }[],
  options: CallOptions,
  usage?: AiUsage,
): Promise<string> {
  let last: { text: string; retry: boolean; refusal: AiRefusal | null } = {
    text: "",
    retry: false,
    refusal: null,
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt === 1) {
      await sleep(RETRY_WAIT_MS);
    }
    last = await askModel(env, base, messages, options, usage);
    if (last.text) {
      return last.text;
    }
    if (!last.retry) {
      throw last.refusal ?? new AiRefusal(502, NO_WORDS);
    }
  }
  // The second try failed too. The sentence is the same plain one.
  throw last.refusal ?? new AiRefusal(502, NO_WORDS);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

const NO_WORDS = "The AI helper answered with no words. Try again in a moment.";

/// One call to the model, by address and through the binding when needed. A
/// rate answer or an empty answer says that one more try is worth it.
async function askModel(
  env: AiEnv,
  base: string,
  messages: { role: "system" | "user"; content: string }[],
  options: CallOptions,
  usage?: AiUsage,
): Promise<{ text: string; retry: boolean; refusal: AiRefusal | null }> {
  const model = (env.AI_MODEL ?? "").trim();
  const body: Record<string, unknown> = {
    messages,
    temperature: options.temperature,
    max_tokens: options.maxTokens,
  };
  if (model) {
    body.model = model;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, TIMEOUT_MS);
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
  };
  const proxySecret = (env.AI_PROXY_SECRET ?? "").trim();
  if (proxySecret) {
    headers.authorization = `Bearer ${proxySecret}`;
  }
  if (usage?.clientIp) {
    headers["x-pagefold-client-ip"] = usage.clientIp;
  }
  const ask: RequestInit = {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: controller.signal,
  };
  let response: Response | null = null;
  try {
    response = await fetch(base, ask);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      clearTimeout(timer);
      return {
        text: "",
        retry: true,
        refusal: new AiRefusal(504, "The AI helper took too long. Try again in a moment."),
      };
    }
    response = null;
  }
  // The edge can refuse one Worker of an account when it fetches another by its
  // public address. The binding takes the same address inside the account, so
  // the answer still comes. A direct provider is called by address only.
  if (env.AI_SERVICE && (!response || !response.ok || (response.status === 429))) {
    try {
      const bound = await env.AI_SERVICE.fetch(base, ask);
      if (bound.ok || !response) {
        response = bound;
      }
    } catch {
      // The answer of the first call stands, when there was one.
    }
  }
  clearTimeout(timer);
  if (!response) {
    return {
      text: "",
      retry: true,
      refusal: new AiRefusal(502, "The AI helper could not be reached. Try again in a moment."),
    };
  }
  if (!response.ok) {
    return {
      text: "",
      retry: response.status === 429 || response.status === 503 || response.status === 500,
      refusal: new AiRefusal(502, "The AI helper answered with an error. Try again in a moment."),
    };
  }
  const kind = (response.headers.get("content-type") ?? "").toLowerCase();
  if (kind.includes("application/json")) {
    const data = (await response.json().catch(() => null)) as
      | {
          text?: unknown;
          choices?: { message?: { content?: unknown } }[];
          usage?: {
            total_tokens?: unknown;
            prompt_tokens?: unknown;
            completion_tokens?: unknown;
          };
          total_tokens?: unknown;
          tokens?: unknown;
          error?: unknown;
        }
      | null;
    const text = textOf(data);
    if (text) {
      if (usage) {
        usage.tokens += tokensOf(data, messages, text);
      }
      return { text, retry: false, refusal: null };
    }
    // The free model tier sometimes answers "Empty response from model", or a
    // rate note, with an error field and no words. One more try fixes it.
    const note = errorNote(data?.error);
    return {
      text: "",
      retry: true,
      refusal: new AiRefusal(
        502,
        /rate|429/i.test(note) ? "The AI helper is busy. Try again in a moment." : NO_WORDS,
      ),
    };
  }
  const raw = await response.text();
  if (raw.trim()) {
    if (usage) {
      usage.tokens += estimatedTokens(messages, raw.trim());
    }
    return { text: raw.trim(), retry: false, refusal: null };
  }
  return { text: "", retry: true, refusal: new AiRefusal(502, NO_WORDS) };
}

/// The words of an error field, as the proxy or a provider shapes it.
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

/// The tokens of one answer: the service's own usage when it gives one, and
/// four characters to one token when the proxy returns words only.
function tokensOf(
  data: {
    usage?: {
      total_tokens?: unknown;
      prompt_tokens?: unknown;
      completion_tokens?: unknown;
    };
    total_tokens?: unknown;
    tokens?: unknown;
  } | null,
  messages: { content: string }[],
  answer: string,
): number {
  const usage = data?.usage;
  if (usage && typeof usage === "object") {
    const total = numberIn(usage.total_tokens);
    if (total > 0) {
      return Math.round(total);
    }
    const split = numberIn(usage.prompt_tokens) + numberIn(usage.completion_tokens);
    if (split > 0) {
      return Math.round(split);
    }
  }
  const direct = numberIn(data?.total_tokens ?? data?.tokens);
  if (direct > 0) {
    return Math.round(direct);
  }
  return estimatedTokens(messages, answer);
}

function estimatedTokens(messages: { content: string }[], answer: string): number {
  const asked = messages.reduce((total, message) => total + message.content.length, 0);
  return Math.max(1, Math.ceil((asked + answer.length) / 4));
}

/// The words of an answer, from the proxy shape or from a chat completion.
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

/// Cut a text into parts at a paragraph, then at a sentence, so no part starts
/// or ends in the middle of a word.
export function splitParts(text: string, size = CHUNK): string[] {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (clean.length <= size) {
    return clean ? [clean] : [];
  }
  const parts: string[] = [];
  let rest = clean;
  while (rest.length > 0) {
    if (rest.length <= size) {
      parts.push(rest);
      break;
    }
    let cut = rest.lastIndexOf("\n\n", size);
    if (cut < size * 0.4) {
      cut = rest.lastIndexOf(". ", size);
      if (cut >= 0) {
        cut += 1;
      }
    }
    if (cut < size * 0.4) {
      cut = rest.lastIndexOf(" ", size);
    }
    if (cut <= 0) {
      cut = size;
    }
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return parts.filter((part) => part.length > 0);
}

/// The three bullets of a chapter that is longer than one part.
async function summariseInParts(
  env: AiEnv,
  base: string,
  text: string,
  book: string,
  chapter: string,
  usage: AiUsage,
): Promise<string> {
  const notes = await mapParts(env, base, text, "summarise", usage);
  return chat(env, base, [
    {
      role: "system",
      content:
        "You turn notes about one chapter of a book into three short bullets. Each bullet is one sentence of at most 18 words. Answer with the three bullets only, each on its own line, and start each line with a dash.",
    },
    {
      role: "user",
      content: `Chapter: ${chapter}\nBook: ${book}\n\nNotes about the chapter:\n${notes.join("\n")}`,
    },
  ], { temperature: 0.2, maxTokens: 320 }, usage);
}

/// Sum up each part of a long text, in as few calls as the budget allows.
async function mapParts(
  env: AiEnv,
  base: string,
  text: string,
  task: "summarise" | "recap",
  usage: AiUsage,
): Promise<string[]> {
  let parts = splitParts(text);
  const asked = task === "recap" ? "what happens, in order" : "what this part of the chapter says";
  const notes: string[] = [];
  // A text longer than the parts allowed is folded first, so every word is
  // read and the cost stays near the same for a chapter of any length.
  while (parts.length > MAX_PARTS) {
    const folded: string[] = [];
    for (let index = 0; index < parts.length; index += 2) {
      const pair = parts.slice(index, index + 2).join("\n\n");
      const note = await oneNote(env, base, pair, asked, usage);
      folded.push(note);
    }
    parts = folded;
  }
  for (const part of parts) {
    notes.push(await oneNote(env, base, part, asked, usage));
  }
  return notes.filter((note) => note.length > 0);
}

async function oneNote(
  env: AiEnv,
  base: string,
  part: string,
  what: string,
  usage: AiUsage,
): Promise<string> {
  const answer = await chat(env, base, [
    {
      role: "system",
      content:
        "You read one part of a book and write a short note about it. Keep names, places and what changes. One or two sentences of at most 45 words. Do not greet, do not add a heading, and do not comment on the writing.",
    },
    { role: "user", content: `Write a note about ${what} in this part:\n\n${part}` },
  ], { temperature: 0.2, maxTokens: 200 }, usage);
  return answer.trim();
}

/// Translate a text, part by part, so a whole chapter is not cut off.
async function translate(
  env: AiEnv,
  base: string,
  text: string,
  language: string,
  usage: AiUsage,
): Promise<string> {
  const parts = splitParts(text, CHUNK);
  const out: string[] = [];
  for (const part of parts.slice(0, MAX_PARTS)) {
    const answer = await chat(env, base, [
      {
        role: "system",
        content: `You translate a passage of a book into ${language}. Keep the paragraphs and the punctuation, translate every word, and add nothing of your own. Answer with the translation only.`,
      },
      { role: "user", content: part },
    ], { temperature: 0.2, maxTokens: 1_200 }, usage);
    out.push(answer.trim());
  }
  return out.join("\n\n");
}

/// Three bullets, from any answer shape the model gives.
export function bullets(answer: string): string {
  const lines = answer
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^```/.test(line));
  const points = lines
    .map((line) => line.replace(/^[-*•]\s*/, "").replace(/^\d+[.)]\s*/, "").trim())
    .filter((line) => line.length > 0);
  const three = points.slice(0, 3);
  if (three.length === 0) {
    throw new AiRefusal(502, "The AI helper answered with no words. Try again in a moment.");
  }
  return three.map((point) => `- ${point}`).join("\n");
}

// The cache. One answer for one chapter of one book, kept in the database so a
// second visit to the chapter costs nothing.

async function cacheKey(task: string, env: AiEnv, text: string): Promise<string> {
  const model = (env.AI_MODEL ?? "proxy").trim() || "proxy";
  const data = new TextEncoder().encode(`${task}|${model}|${text}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function cached(key: string, open: () => Promise<Db>): Promise<string | null> {
  const held = memoryCache.get(key);
  if (held) {
    return held;
  }
  try {
    const db = await open();
    const rows = await db.run(null, [
      { text: "select answer from ai_cache where key = $1", values: [key] },
    ]);
    const answer = rows[0]?.[0]?.answer;
    return typeof answer === "string" && answer.trim() ? answer : null;
  } catch {
    return null;
  }
}

async function keep(key: string, answer: string, open: () => Promise<Db>): Promise<void> {
  if (memoryCache.size >= MEMORY_CACHE_SIZE) {
    const oldest = memoryCache.keys().next().value;
    if (typeof oldest === "string") {
      memoryCache.delete(oldest);
    }
  }
  memoryCache.set(key, answer);
  try {
    const db = await open();
    const query: Query = {
      text: `insert into ai_cache (key, answer) values ($1, $2)
             on conflict (key) do update set answer = excluded.answer, made_at = now()`,
      values: [key, answer],
    };
    await db.run(null, [query]);
  } catch {
    // A cache that cannot be written is not a failed answer.
  }
}
