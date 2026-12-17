// The small "Your first five minutes" card on Home: three things to try after
// signing up, one hint about Aa and Listen, and a dismiss button. It sits in
// the page, never over it, and Help can bring it back.

import "./first-five.css";
import { element } from "./pages/mod";

export const FIRST_FIVE_DISMISSED_KEY = "pagefold.first-five.dismissed.v1";

export interface FirstFiveActions {
  /// Open a short public-domain classic from the store, adding it if needed.
  onClassic: (say: (text: string) => void) => Promise<void>;
  /// Focus the link box on Home.
  onLink: () => void;
  /// Open the file picker.
  onFile: () => void;
}

function storeRead(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function firstFiveDismissed(): boolean {
  try {
    return storeRead()?.getItem(FIRST_FIVE_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function dismissFirstFive(): void {
  try {
    storeRead()?.setItem(FIRST_FIVE_DISMISSED_KEY, "1");
  } catch {
    // A browser that refuses storage still lets the card close for this visit.
  }
}

export function resetFirstFive(): void {
  try {
    storeRead()?.removeItem(FIRST_FIVE_DISMISSED_KEY);
  } catch {
    // Nothing to clear.
  }
}

export function firstFiveCard(actions: FirstFiveActions): HTMLElement {
  const card = element("section", "first-five");
  card.setAttribute("aria-labelledby", "first-five-title");

  const head = element("div", "first-five-head");
  const words = element("div", "first-five-words");
  const title = element("h2", "first-five-title", "Your first five minutes");
  title.id = "first-five-title";
  words.append(
    title,
    element(
      "p",
      "first-five-note",
      "Three small things to try. Each one opens in a moment, and none of them blocks reading.",
    ),
  );
  const dismiss = element("button", "button first-five-dismiss", "Dismiss");
  dismiss.type = "button";
  dismiss.addEventListener("click", () => {
    dismissFirstFive();
    card.remove();
  });
  head.append(words, dismiss);
  card.append(head);

  const row = element("div", "first-five-actions");
  const status = element("p", "first-five-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const classic = element("button", "button primary", "Read a 5-minute classic");
  classic.type = "button";
  classic.addEventListener("click", () => {
    if (classic.disabled) {
      return;
    }
    classic.disabled = true;
    status.textContent = "Looking for the classic.";
    void actions
      .onClassic((text) => {
        status.textContent = text;
      })
      .catch((failure: unknown) => {
        status.textContent = failure instanceof Error ? failure.message : "The classic could not be opened.";
      })
      .finally(() => {
        classic.disabled = false;
      });
  });

  const link = element("button", "button", "Paste a link");
  link.type = "button";
  link.addEventListener("click", () => actions.onLink());

  const file = element("button", "button", "Open my EPUB or PDF");
  file.type = "button";
  file.addEventListener("click", () => actions.onFile());

  row.append(classic, link, file);
  card.append(row, status);
  card.append(
    element(
      "p",
      "first-five-hint",
      "Aa sets the type and the theme. In the reader, Listen reads the page aloud.",
    ),
  );
  return card;
}
