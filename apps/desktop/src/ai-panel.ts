// The AI panel: five things a reader can ask about the book that is open.
//
// There is no chat box. Each feature is one button, and the answer appears
// under the buttons with a label that says the AI wrote it. Every call goes to
// the Lumcroft service, so no key is in this file or in the browser.
//
// The panel only asks. The reader gives it the words, the place and the way to
// turn to a found page, so the same panel works in the desktop window and on
// the web.

import "./ai-panel.css";
import { askAi, askAiAbout } from "./ai";
import type { AiAnswer, AiAskCitation, AiAskPassage } from "./ai";
import { button, listBox, textField } from "./controls";
import { AI_LANGUAGES, aiLanguageName } from "./i18n";
import { playMotion } from "./motion";

/// What the reader tells the panel, and what the panel asks it to do.
export interface AiPanelOptions {
  /// The book, the chapter and the words of the chapter on the screen.
  context: () => { book: string; chapter: number; chapterTitle: string; text: string } | null;
  /// The words read so far, in reading order, for a recap.
  readSoFar: () => string;
  /// The chapters of the book with a short excerpt each, for a find.
  chapters: () => { number: number; title: string; excerpt: string }[];
  /// The words selected on the page now, or an empty string.
  selection: () => string;
  /// Turn to the page that holds the words, and say where they are.
  goTo: (
    chapter: number,
    quote: string,
    query: string,
  ) => { chapter: number; page: number; pages: number } | null;
  /// Turn on the reader's translation mode for this chapter in one language.
  translateChapter: (language: string) => Promise<string>;
}

/// The panel, and the one thing the reader tells it when the selection moves.
export interface AiPanelControl {
  element: HTMLElement;
  refreshSelection(): void;
}

function group(title: string): HTMLElement {
  const section = document.createElement("section");
  section.className = "ai-group";
  const heading = document.createElement("h3");
  heading.textContent = title;
  section.append(heading);
  return section;
}

/// Build the AI panel for one open book.
export function aiPanel(options: AiPanelOptions): AiPanelControl {
  const panel = document.createElement("div");
  panel.className = "ai";

  const intro = document.createElement("p");
  intro.className = "ai-intro";
  intro.textContent =
    "Ask about the book that is open. The answers are written by an AI, and each one says so.";
  panel.append(intro);

  // The actions of the panel, so they can all be still while one runs.
  const actions: HTMLButtonElement[] = [];
  let busy = false;

  const wait = document.createElement("p");
  wait.className = "ai-wait";
  wait.hidden = true;
  // Three dots while it thinks, then the answer fades in. Never a blank box.
  for (let dot = 0; dot < 3; dot += 1) {
    const dotNode = document.createElement("span");
    dotNode.className = "motion-dot";
    dotNode.setAttribute("aria-hidden", "true");
    wait.append(dotNode);
  }
  wait.append(document.createTextNode(" The AI is writing…"));

  const answerBox = document.createElement("div");
  answerBox.className = "ai-answer";
  answerBox.hidden = true;
  const label = document.createElement("p");
  label.className = "ai-label";
  label.textContent = "The AI wrote this";
  const answerText = document.createElement("div");
  answerText.className = "ai-text";
  answerBox.append(label, answerText);

  const note = document.createElement("p");
  note.className = "ai-note";
  note.hidden = true;

  // A failed answer offers one button that runs the same question again.
  let lastWork: { action: HTMLButtonElement; work: () => Promise<void> } | null = null;
  let askedQuestion = "";
  const retry = button("Try again", { tone: "plain" });
  retry.hidden = true;
  retry.addEventListener("click", () => {
    if (lastWork) {
      run(lastWork.action, lastWork.work);
    }
  });

  const say = (text: string | null) => {
    note.textContent = text ?? "";
    note.hidden = !text;
    retry.hidden = !text;
    for (const action of actions) {
      action.disabled = busy;
    }
  };

  const setBusy = (on: boolean, action?: HTMLButtonElement) => {
    busy = on;
    wait.hidden = !on;
    if (on) {
      playMotion(wait, "ai-think");
    }
    retry.disabled = on;
    for (const control of actions) {
      control.disabled = on;
    }
    if (action) {
      action.disabled = on;
    }
  };

  /// The checked passages an answer came from. Each one jumps to its place.
  const citationsOf = (citations: AiAskCitation[]): HTMLElement => {
    const list = document.createElement("ol");
    list.className = "ai-citations";
    const heading = document.createElement("p");
    heading.className = "ai-citations-title";
    heading.textContent = "Passages this answer came from";
    list.append(heading);
    for (const citation of citations) {
      const item = document.createElement("li");
      const jump = document.createElement("button");
      jump.type = "button";
      jump.className = "ai-citation";
      jump.textContent = `Chapter ${String(citation.chapter + 1)}: “${citation.quote}”`;
      jump.addEventListener("click", () => {
        options.goTo(citation.chapter, citation.quote, askedQuestion);
      });
      item.append(jump);
      list.append(item);
    }
    return list;
  };

  /// Show one answer, with the line that says who wrote it.
  const show = (answer: AiAnswer, before?: string, labelText = "The AI wrote this") => {
    label.textContent = labelText;
    answerText.replaceChildren();
    if (before) {
      const lead = document.createElement("p");
      lead.className = "ai-lead";
      lead.textContent = before;
      answerText.append(lead);
    }
    if (answer.text.includes("\n- ")) {
      const list = document.createElement("ul");
      for (const line of answer.text.split("\n")) {
        const point = line.replace(/^[-•]\s*/, "").trim();
        if (!point) {
          continue;
        }
        const item = document.createElement("li");
        item.textContent = point;
        list.append(item);
      }
      answerText.append(list);
    } else {
      const words = document.createElement("p");
      words.textContent = answer.text;
      answerText.append(words);
    }
    if (answer.cached) {
      const kept = document.createElement("p");
      kept.className = "ai-kept";
      kept.textContent = "This answer was made earlier for this chapter.";
      answerText.append(kept);
    }
    const citations = answer.citations ?? [];
    if (citations.length > 0) {
      answerText.append(citationsOf(citations));
    }
    answerBox.hidden = false;
    playMotion(answerBox, "ai-answer");
    answerBox.scrollIntoView({ block: "nearest" });
  };

  /// Run one question, and keep the panel honest about it.
  const run = (action: HTMLButtonElement, work: () => Promise<void>) => {
    if (busy) {
      return;
    }
    lastWork = { action, work };
    say(null);
    answerBox.hidden = true;
    setBusy(true, action);
    void work()
      .catch((error: unknown) => {
        const text =
          error instanceof Error && error.message
            ? error.message
            : "The AI helper answered with an error. Try again in a moment.";
        say(text);
      })
      .finally(() => {
        setBusy(false);
      });
  };

  // 1. The chapter.
  const chapterGroup = group("This chapter");
  const summarise = button("Summarise this chapter", { tone: "plain" });
  summarise.addEventListener("click", () => {
    const here = options.context();
    if (!here) {
      say("Open a chapter first.");
      return;
    }
    run(summarise, async () => {
      const answer = await askAi({
        task: "summarise",
        book: here.book,
        chapterTitle: here.chapterTitle,
        text: here.text,
      });
      show(answer, `Three short bullets about “${here.chapterTitle}”.`);
    });
  });
  const recap = button("Recap where I stopped", { tone: "plain" });
  recap.addEventListener("click", () => {
    const here = options.context();
    if (!here) {
      say("Open a chapter first.");
      return;
    }
    run(recap, async () => {
      const answer = await askAi({
        task: "recap",
        book: here.book,
        chapterTitle: here.chapterTitle,
        text: options.readSoFar(),
      });
      show(answer, "What happened so far.");
    });
  });
  actions.push(summarise, recap);
  chapterGroup.append(summarise, recap);

  // 2. The selected words.
  const selectionGroup = group("Selected words");
  const selected = document.createElement("p");
  selected.className = "ai-selection";
  selected.dataset.empty = "true";
  selected.textContent = "Select words on the page to explain them.";
  const explain = button("Explain the selection", { tone: "plain" });
  explain.addEventListener("click", () => {
    const text = options.selection();
    if (!text.trim()) {
      say("Select words on the page first.");
      return;
    }
    run(explain, async () => {
      const answer = await askAi({ task: "explain", text });
      show(answer, "The selection, in plainer words.");
    });
  });
  let selectionLanguage = aiLanguageName();
  const look = listBox({
    label: "Language",
    value: selectionLanguage,
    options: AI_LANGUAGES,
    onChange: (value) => {
      selectionLanguage = value;
    },
  });
  const translate = button("Translate the selection", { tone: "plain" });
  translate.addEventListener("click", () => {
    const text = options.selection();
    if (!text.trim()) {
      say("Select words on the page first.");
      return;
    }
    run(translate, async () => {
      const answer = await askAi({
        task: "translate",
        text,
        language: selectionLanguage,
      });
      show(answer, `The selection in ${answer.language ?? "another language"}.`);
    });
  });
  const selectionRow = document.createElement("div");
  selectionRow.className = "ai-row";
  selectionRow.append(look.element, translate);
  actions.push(explain, translate);
  selectionGroup.append(selected, explain, selectionRow);

  // 3. The whole chapter, in another language.
  const chapterLanguage = group("This chapter in another language");
  let chapterLanguageValue = aiLanguageName();
  const chapterLook = listBox({
    label: "Language",
    value: chapterLanguageValue,
    options: AI_LANGUAGES,
    onChange: (value) => {
      chapterLanguageValue = value;
    },
  });
  const translateChapter = button("Translate this chapter", { tone: "plain" });
  translateChapter.addEventListener("click", () => {
    const here = options.context();
    if (!here) {
      say("Open a chapter first.");
      return;
    }
    run(translateChapter, async () => {
      const message = await options.translateChapter(chapterLanguageValue);
      show(
        { text: message },
        `“${here.chapterTitle}” in ${chapterLanguageValue}.`,
        "Translation",
      );
    });
  });
  const chapterRow = document.createElement("div");
  chapterRow.className = "ai-row";
  chapterRow.append(chapterLook.element, translateChapter);
  actions.push(translateChapter);
  chapterLanguage.append(chapterRow);

  // 4. A passage, from the reader's own words.
  const findGroup = group("Find a passage");
  const describe = textField({
    label: "What the passage is about",
    placeholder: "the cat that disappears and leaves its grin",
  });
  const find = button("Find the passage", { tone: "plain" });
  find.addEventListener("click", () => {
    const query = describe.input.value.trim();
    if (!query) {
      say("Say a few words about the passage you are looking for.");
      return;
    }
    run(find, async () => {
      const chapters = options.chapters();
      if (chapters.length === 0) {
        say("This book has no chapters to look through.");
        return;
      }
      const answer = await askAi({ task: "find", query, chapters });
      const place = options.goTo(answer.chapter ?? 0, answer.quote ?? "", query);
      if (!place) {
        say("The AI named a chapter, but those words are not in it. Try other words.");
        return;
      }
      const words = answer.quote ? ` The words are: “${answer.quote}”.` : "";
      show(
        {
          text: `It is in chapter ${String(place.chapter)}, on page ${String(place.page)} of ${String(place.pages)}.${words}`,
        },
        "The passage you looked for.",
      );
    });
  });
  actions.push(find);
  findGroup.append(describe.element, find);

  // 5. A question about the open book. Only a few selected passages and the
  // question are sent, and each answer names the chapter and words it used.
  const askGroup = group("Ask about this book");
  const askField = textField({
    label: "Your question",
    placeholder: "Why does the letter change the family's plans?",
  });
  const ask = button("Ask about the passages", { tone: "plain" });
  ask.addEventListener("click", () => {
    const here = options.context();
    if (!here) {
      say("Open a chapter first.");
      return;
    }
    const question = askField.input.value.trim();
    if (!question) {
      say("Write a question about this book first.");
      return;
    }
    const passages: AiAskPassage[] = [];
    const text = here.text;
    for (let start = 0; start < text.length && passages.length < 4; start += 1800) {
      const end = Math.min(text.length, start + 1800);
      const slice = text.slice(start, end);
      if (slice.trim()) {
        passages.push({
          chapter: here.chapter,
          block: 0,
          start,
          end,
          text: slice,
        });
      }
    }
    if (passages.length === 0) {
      say("This chapter has no words to ask about.");
      return;
    }
    askedQuestion = question;
    run(ask, async () => {
      const answer = await askAiAbout(question, passages, { id: here.book, title: here.book });
      show(
        answer,
        answer.citations && answer.citations.length > 0
          ? "Answer from the passages below."
          : "Answer from this book. No checked citation was found.",
      );
    });
  });
  actions.push(ask);
  askGroup.append(askField.element, ask);

  panel.append(chapterGroup, selectionGroup, chapterLanguage, findGroup, askGroup, wait, answerBox, note, retry);

  return {
    element: panel,
    refreshSelection() {
      const text = options.selection().trim();
      if (!text) {
        selected.textContent = "Select words on the page to explain them.";
        selected.dataset.empty = "true";
        return;
      }
      const short = text.length > 160 ? `${text.slice(0, 157)}…` : text;
      selected.textContent = `“${short}”`;
      delete selected.dataset.empty;
    },
  };
}
