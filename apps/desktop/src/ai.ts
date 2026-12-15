// The one door to the AI helper.
//
// The browser holds no key. It asks the Pagefold service, and the service asks
// the AI service, so a reader never sees a key and no account is needed.
// A call that fails answers with one plain sentence, so the reader can show it
// as it is.

/// The service address of this build, or an empty string.
export function aiService(): string {
  const env = (import.meta as { env?: Record<string, string> }).env;
  return (env?.VITE_PAGEFOLD_API_URL ?? "").trim().replace(/\/+$/, "");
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
}

/// One plain sentence for a call that did not finish.
const NOT_REACHED = "The AI helper could not be reached. Try again in a moment.";
const NO_ADDRESS = "The AI helper is not set up on this service yet.";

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
