// The one door to the AI helper.
//
// The browser holds no key. It asks the Lumcroft service, and the service asks
// the AI service, so a reader never sees a key and no account is needed.
// A call that fails answers with one plain sentence, so the reader can show it
// as it is.

/// The service address of this build, or an empty string.
export function aiService(): string {
  return "/api";
}

/// One question for the AI helper.
export type AiAsk =
  | { task: "summarise"; book: string; chapterTitle: string; text: string }
  | { task: "explain"; text: string }
  | { task: "translate"; text: string; language: string }
  | { task: "recap"; book: string; chapterTitle: string; text: string }
  | {
      task: "find";
      query: string;
      chapters: { number: number; title: string; excerpt: string }[];
    };

/// One selected passage of the book sent with a question. Only these words
/// leave the browser; a whole book is never sent.
export interface AiAskPassage {
  chapter: number;
  block: number;
  start: number;
  end: number;
  text: string;
}

/// One validated citation: a real place in a sent passage.
export interface AiAskCitation {
  chapter: number;
  block: number;
  start: number;
  end: number;
  quote: string;
}

/// What came back from the helper.
export interface AiAnswer {
  text: string;
  /// True when the service kept this answer from an earlier visit.
  cached?: boolean;
  /// The chapter number of a find.
  chapter?: number;
  /// The words the model says are in that chapter, for the reader to prove.
  quote?: string;
  /// The language of a translation, when the service names it.
  language?: string;
  /// The checked citations of a reading question, with chapter and quote.
  citations?: AiAskCitation[];
}

/// One plain sentence for a call that did not finish.
const NOT_REACHED = "The AI helper could not be reached. Try again in a moment.";
const NO_ADDRESS = "The AI helper is not set up on this service yet.";

/// Ask one question about selected passages of the open book. The Worker
/// checks every returned quotation against the sent passage text and drops
/// invented ones. If no provider is configured it answers an honest 503.
export async function askAiAbout(
  question: string,
  passages: AiAskPassage[],
  book: { id?: string | null; title?: string | null } = {},
  options: { timeoutMs?: number } = {},
): Promise<AiAnswer> {
  const service = aiService();
  if (!service) {
    throw new Error(NO_ADDRESS);
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => {
    controller.abort();
  }, options.timeoutMs ?? 40_000);
  let response: Response;
  try {
    response = await fetch(`${service}/v1/ai/ask`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      credentials: "include",
      body: JSON.stringify({
        question,
        passages,
        ...(book.id ? { book_id: book.id } : {}),
        ...(book.title ? { book_title: book.title } : {}),
      }),
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("The AI helper took too long. Try again in a moment.");
    }
    throw new Error(NOT_REACHED);
  } finally {
    window.clearTimeout(timer);
  }
  const answer = (await response.json().catch(() => null)) as
    | (Partial<AiAnswer> & { answer?: unknown; error?: unknown })
    | null;
  if (!response.ok) {
    throw new Error(
      typeof answer?.error === "string" && answer.error.trim()
        ? answer.error
        : "The AI helper answered with an error. Try again in a moment.",
    );
  }
  const text =
    typeof answer?.answer === "string"
      ? answer.answer
      : typeof answer?.text === "string"
        ? answer.text
        : "";
  if (!text.trim()) {
    throw new Error("The AI helper answered with no words. Try again in a moment.");
  }
  const rawCitations: unknown[] = Array.isArray(answer?.citations)
    ? (answer.citations as unknown[])
    : [];
  const citations: AiAskCitation[] = [];
  for (const entry of rawCitations) {
    if (!entry || typeof entry !== "object") continue;
    const held = entry as Record<string, unknown>;
    const quote = typeof held.quote === "string" ? held.quote.trim() : "";
    if (!quote) continue;
    citations.push({
      chapter: typeof held.chapter === "number" ? held.chapter : 0,
      block: typeof held.block === "number" ? held.block : 0,
      start: typeof held.start === "number" ? held.start : 0,
      end: typeof held.end === "number" ? held.end : 0,
      quote,
    });
  }
  return { text, citations, cached: answer?.cached === true };
}

/// Ask the AI helper one question, and answer what it said.
///
/// A limit, an error or a slow service all come back as a sentence that a
/// reader can understand, never as a thrown shape the caller has to guess.
export async function askAi(question: AiAsk, options: { timeoutMs?: number } = {}): Promise<AiAnswer> {
  const service = aiService();
  if (!service) {
    throw new Error(NO_ADDRESS);
  }
  const controller = new AbortController();
  const limit = options.timeoutMs ?? 35_000;
  const timer = window.setTimeout(() => {
    controller.abort();
  }, limit);
  let response: Response;
  try {
    response = await fetch(`${service}/v1/ai`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(question),
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("The AI helper took too long. Try again in a moment.");
    }
    throw new Error(NOT_REACHED);
  } finally {
    window.clearTimeout(timer);
  }
  const answer = (await response.json().catch(() => null)) as
    | (Partial<AiAnswer> & { error?: unknown })
    | null;
  if (!response.ok) {
    throw new Error(
      typeof answer?.error === "string" && answer.error.trim()
        ? answer.error
        : "The AI helper answered with an error. Try again in a moment.",
    );
  }
  const text = typeof answer?.text === "string" ? answer.text : "";
  if (!text.trim()) {
    throw new Error("The AI helper answered with no words. Try again in a moment.");
  }
  return {
    text,
    cached: answer?.cached === true,
    chapter: typeof answer?.chapter === "number" ? answer.chapter : undefined,
    quote: typeof answer?.quote === "string" ? answer.quote : undefined,
    language: typeof answer?.language === "string" ? answer.language : undefined,
  };
}
