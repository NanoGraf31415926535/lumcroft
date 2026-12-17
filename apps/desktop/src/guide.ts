// The first-run guide: four short steps that point at the first controls a
// reader needs. It shows once, can be skipped, and Help can open it again.
//
// The layer uses the same motion table as the rest of the app: enter 180 ms,
// exit 120 ms, and a plain fade when the system asks for less motion.

import "./guide.css";
import { MOTION, motionState } from "./motion";

export const GUIDE_SEEN_KEY = "pagefold.guide.seen.v1";

export interface GuideStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface GuideStep {
  id: "library" | "add" | "reader" | "help";
  title: string;
  text: string;
  target: string;
}

/// The four stops of the walk. Each target is a real control of the shell.
export const GUIDE_STEPS: GuideStep[] = [
  {
    id: "library",
    title: "Your library",
    text: "Library holds every book on your shelf. Open it from here at any time.",
    target: '[data-guide="library"]',
  },
  {
    id: "add",
    title: "Add a book",
    text: "Choose Open a file to add a book from this device. Store and Browser add books too. Folder books is desktop-only.",
    target: '[data-guide="add"]',
  },
  {
    id: "reader",
    title: "Open the reader",
    text: "Read opens the book you read last, at the page where you stopped.",
    target: '[data-guide="reader"]',
  },
  {
    id: "help",
    title: "Help when you need it",
    text: "Help in the footer holds the full manual. The Library menu has See the guide again to replay this walk.",
    target: '[data-guide="help"]',
  },
];

/// The fixed words of the guide buttons.
export const GUIDE_WORDS = {
  skip: "Skip",
  back: "Back",
  next: "Next",
  finish: "Finish",
};

let memorySeen = false;

function storageOrDefault(storage?: GuideStorage | null): GuideStorage | null {
  if (storage !== undefined) {
    return storage;
  }
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/// True when the guide was shown on this device before.
export function guideSeen(storage?: GuideStorage | null): boolean {
  const kept = storageOrDefault(storage);
  if (kept) {
    try {
      if (kept.getItem(GUIDE_SEEN_KEY) === "1") {
        return true;
      }
      return false;
    } catch {
      // Storage can be shut off by the window. Fall back to this run.
    }
  }
  return memorySeen;
}

/// Remember that the guide was shown, before the first step paints.
export function markGuideSeen(storage?: GuideStorage | null): void {
  memorySeen = true;
  const kept = storageOrDefault(storage);
  if (!kept) {
    return;
  }
  try {
    kept.setItem(GUIDE_SEEN_KEY, "1");
  } catch {
    // The memory mark above still keeps it from showing twice in this run.
  }
}

export interface GuideOptions {
  storage?: GuideStorage | null;
  /// True marks the guide as seen at once. The first run uses this.
  markSeen?: boolean;
  /// Called when the layer is gone, after the exit motion.
  onClose?: () => void;
}

export interface GuideHandle {
  element: HTMLElement;
  step: number;
  next(): void;
  back(): void;
  skip(): void;
  destroy(): void;
}

function px(value: number): string {
  return `${Math.round(value)}px`;
}

/// Show the guided walk. The caller decides when; the first run asks
/// `startFirstRunGuide` so it never shows twice by itself.
export function showGuide(options: GuideOptions = {}): GuideHandle {
  const doc = document;
  const state = motionState();
  const variant = state === "off" ? "off" : state;
  if (options.markSeen !== false) {
    markGuideSeen(options.storage);
  }

  let current = 0;
  let closing = false;
  let closed = false;
  let timer = 0;

  const layer = doc.createElement("div");
  layer.className = "first-run-guide";
  layer.setAttribute("role", "dialog");
  layer.setAttribute("aria-modal", "true");
  layer.setAttribute("aria-label", "First-run guide");
  layer.dataset.motionState = "enter";
  layer.dataset.motionVariant = variant;

  const spotlight = doc.createElement("div");
  spotlight.className = "guide-spotlight";
  spotlight.setAttribute("aria-hidden", "true");

  const card = doc.createElement("section");
  card.className = "guide-card";

  const count = doc.createElement("p");
  count.className = "guide-count";
  const title = doc.createElement("h2");
  title.className = "guide-title";
  const words = doc.createElement("p");
  words.className = "guide-text";

  const actions = doc.createElement("div");
  actions.className = "guide-actions";
  const skip = doc.createElement("button");
  skip.type = "button";
  skip.className = "button quiet guide-skip";
  skip.textContent = GUIDE_WORDS.skip;
  const back = doc.createElement("button");
  back.type = "button";
  back.className = "button guide-back";
  back.textContent = GUIDE_WORDS.back;
  const next = doc.createElement("button");
  next.type = "button";
  next.className = "button primary guide-next";

  actions.append(skip, back, next);
  card.append(count, title, words, actions);
  layer.append(spotlight, card);
  doc.body.append(layer);

  const place = () => {
    const target = doc.querySelector<HTMLElement>(GUIDE_STEPS[current]!.target);
    if (!target) {
      spotlight.hidden = true;
      return;
    }
    const box = target.getBoundingClientRect();
    if (box.width < 2 && box.height < 2) {
      spotlight.hidden = true;
      return;
    }
    spotlight.hidden = false;
    const pad = 6;
    spotlight.style.left = px(box.left - pad);
    spotlight.style.top = px(box.top - pad);
    spotlight.style.width = px(box.width + pad * 2);
    spotlight.style.height = px(box.height + pad * 2);
  };

  const paint = () => {
    const step = GUIDE_STEPS[current]!;
    count.textContent = `Step ${String(current + 1)} of ${String(GUIDE_STEPS.length)}`;
    title.textContent = step.title;
    words.textContent = step.text;
    back.hidden = current === 0;
    next.textContent = current === GUIDE_STEPS.length - 1 ? GUIDE_WORDS.finish : GUIDE_WORDS.next;
    place();
  };

  const remove = () => {
    if (closed) {
      return;
    }
    closed = true;
    doc.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", place);
    layer.remove();
    options.onClose?.();
  };

  const close = () => {
    if (closing) {
      return;
    }
    closing = true;
    layer.dataset.motionState = "exit";
    if (variant === "off") {
      remove();
      return;
    }
    timer = window.setTimeout(remove, MOTION.exit.duration);
  };

  const stepTo = (index: number) => {
    if (closing) {
      return;
    }
    current = Math.max(0, Math.min(GUIDE_STEPS.length - 1, index));
    paint();
  };

  const onKey = (event: KeyboardEvent) => {
    if (closing) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      if (current === GUIDE_STEPS.length - 1) {
        close();
      } else {
        stepTo(current + 1);
      }
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      stepTo(current - 1);
    }
  };

  skip.addEventListener("click", close);
  back.addEventListener("click", () => stepTo(current - 1));
  next.addEventListener("click", () => {
    if (current === GUIDE_STEPS.length - 1) {
      close();
    } else {
      stepTo(current + 1);
    }
  });
  doc.addEventListener("keydown", onKey);
  window.addEventListener("resize", place);

  paint();
  try {
    next.focus();
  } catch {
    // A stand-in element has no focus method.
  }

  return {
    element: layer,
    get step() {
      return current;
    },
    next: () => {
      if (current === GUIDE_STEPS.length - 1) {
        close();
      } else {
        stepTo(current + 1);
      }
    },
    back: () => stepTo(current - 1),
    skip: close,
    destroy: () => {
      if (timer) {
        window.clearTimeout(timer);
      }
      remove();
    },
  };
}

/// Show the guide on the first start only. Returns null when it was seen.
export function startFirstRunGuide(options: GuideOptions = {}): GuideHandle | null {
  if (guideSeen(options.storage)) {
    return null;
  }
  return showGuide({ ...options, markSeen: true });
}
