// The words of a page, cut into sentences for the voice.
//
// A sentence is a range of the text, so the reader can mark it without
// wrapping the words in new elements. The time of a sentence is an estimate
// from its words, used only to move ten seconds back or forward by whole
// sentences.

export interface Sentence {
  /// Where the sentence starts in the whole text.
  start: number;
  /// Where it ends, with the closing mark.
  end: number;
  text: string;
}

/// Words a minute at normal speed. A calm reading voice is near this pace.
export const WORDS_PER_MINUTE = 180;

/// The shortest and longest speed the reader offers.
export const MIN_RATE = 0.5;
export const MAX_RATE = 3.0;
export const MIN_PITCH = 0.5;
export const MAX_PITCH = 2.0;

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/// Cut text into sentences, with the place of each one in the text.
///
/// The browser segmenter knows about abbreviations and closing quotes. A
/// browser without it uses a simple rule that still keeps every word.
export function splitSentences(text: string): Sentence[] {
  const found: Sentence[] = [];
  const add = (start: number, end: number) => {
    let first = start;
    let last = end;
    while (first < last && /\s/.test(text[first] ?? "")) {
      first += 1;
    }
    while (last > first && /\s/.test(text[last - 1] ?? "")) {
      last -= 1;
    }
    if (last <= first) {
      return;
    }
    const body = text.slice(first, last);
    if (!/[\p{L}\p{N}]/u.test(body)) {
      return;
    }
    found.push({ start: first, end: last, text: body });
  };

  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
    for (const part of segmenter.segment(text)) {
      add(part.index, part.index + part.segment.length);
    }
    return found;
  }

  const pattern = /[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)/g;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    add(start, start + match[0].length);
  }
  return found;
}

/// The words in a sentence. A hyphenated word counts once.
export function wordsIn(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

/// About how long a sentence takes at a speed, in seconds.
export function speechSeconds(text: string, rate: number): number {
  const speed = clamp(rate, MIN_RATE, MAX_RATE);
  return (wordsIn(text) * 60) / (WORDS_PER_MINUTE * speed);
}

/// Move by whole sentences until about this many seconds of speech.
///
/// The move always takes at least one sentence, and it never stops inside a
/// sentence. A move back from the first sentence stays on the first one.
export function stepBySeconds(
  sentences: string[],
  index: number,
  direction: -1 | 1,
  seconds: number,
  rate: number,
): number {
  if (sentences.length === 0) {
    return 0;
  }
  let cursor = clamp(Math.round(index), 0, sentences.length - 1);
  let total = 0;
  if (direction < 0) {
    while (cursor > 0 && total < seconds) {
      cursor -= 1;
      total += speechSeconds(sentences[cursor] ?? "", rate);
    }
    return cursor;
  }
  while (cursor < sentences.length - 1 && total < seconds) {
    total += speechSeconds(sentences[cursor] ?? "", rate);
    cursor += 1;
  }
  return cursor;
}

/// The first sentence that starts on this page or a later one.
export function firstSentenceOnPage(pages: number[], page: number): number {
  if (pages.length === 0) {
    return 0;
  }
  const found = pages.findIndex((value) => value >= page);
  return found >= 0 ? found : pages.length - 1;
}

/// A speed as the panel writes it.
export function formatRate(rate: number): string {
  return `${clamp(rate, MIN_RATE, MAX_RATE).toFixed(1)}x`;
}

/// A pitch as the panel writes it.
export function formatPitch(pitch: number): string {
  return clamp(pitch, MIN_PITCH, MAX_PITCH).toFixed(1);
}

export function clampRate(rate: number): number {
  return Math.round(clamp(rate, MIN_RATE, MAX_RATE) * 10) / 10;
}

export function clampPitch(pitch: number): number {
  return Math.round(clamp(pitch, MIN_PITCH, MAX_PITCH) * 10) / 10;
}

/// The words a minute that the macOS `say` command takes for a speed.
export function sayWordsPerMinute(rate: number): number {
  return Math.round(clamp(WORDS_PER_MINUTE * rate, 80, 500));
}
