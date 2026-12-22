// The short animations of the app: a cover that grows from a card, and the
// one switch that turns all of them off.
//
// Every animation here is under 300 ms and changes only what the eye sees. A
// tap is never held back, and a reader who asked for less motion gets none.

import { currentSettings } from "./settings-store";
import type { Settings } from "./types";

/// The one motion table: every length and curve the app uses.
export const MOTION = {
  enter: { duration: 180, easing: "cubic-bezier(0.2,0,0,1)" },
  exit: { duration: 120, easing: "cubic-bezier(0.4,0,1,1)" },
  move: { duration: 240, easing: "cubic-bezier(0.2,0,0,1)" },
  pageTurn: { duration: 320, easing: "cubic-bezier(0.22,1,0.36,1)" },
  panel: { duration: 260, easing: "cubic-bezier(0.2,0,0,1)" },
  toastIn: { duration: 200, easing: "cubic-bezier(0.2,0,0,1)" },
  toastOut: { duration: 160, easing: "cubic-bezier(0.4,0,1,1)" },
  hover: { duration: 90, easing: "cubic-bezier(0.2,0,0,1)" },
  press: { duration: 120, easing: "cubic-bezier(0.2,0,0,1)" },
  stagger: 24,
  staggerRows: 8,
} as const;

/// The eight named animations, each with its one purpose.
export const MOTION_NAMES = [
  "page-turn",
  "chapter-jump",
  "panel-open",
  "shelf-row",
  "book-added",
  "ai-answer",
  "signin-fail",
  "save-star",
] as const;
export type MotionName = (typeof MOTION_NAMES)[number];

/// The smaller cues that belong to the eight named animations: the dots of an
/// answer, the count tick of a new book and the code highlight of sign in.
export type MotionCue = "ai-think" | "book-count-tick" | "code-arrived";
export type MotionMark = MotionName | MotionCue;

/// The length of each named animation, in milliseconds.
export const MOTION_LENGTHS: Record<MotionMark, number> = {
  "page-turn": MOTION.pageTurn.duration,
  "chapter-jump": MOTION.enter.duration,
  "panel-open": MOTION.panel.duration,
  "shelf-row": MOTION.enter.duration,
  "book-added": MOTION.move.duration,
  "ai-answer": MOTION.enter.duration,
  "signin-fail": MOTION.enter.duration,
  "save-star": MOTION.press.duration,
  "ai-think": MOTION.move.duration,
  "book-count-tick": MOTION.hover.duration,
  "code-arrived": MOTION.move.duration,
};

/// How motion is shown now: "full" when allowed, "fade" when the system asks
/// for less motion, "off" when the reader turned motion off in Settings.
export function motionState(): "full" | "fade" | "off" {
  if (typeof window === "undefined") {
    return "off";
  }
  if (currentSettings()?.reduced_motion === true) {
    return "off";
  }
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return "fade";
  }
  return "full";
}

/// True when a movement animation may run.
export function motionAllowed(): boolean {
  return motionState() === "full";
}

const motionTimers = new WeakMap<Element, number>();
const motionCounts = new Map<MotionMark, number>();

/// How many times one named animation has been played (for tests and checks).
export function motionPlayCount(name: MotionMark): number {
  return motionCounts.get(name) ?? 0;
}

/// Set the transform origin of an opening panel to the control that opened it.
export function anchorMotion(element: HTMLElement, control: Element | null): void {
  if (!control) {
    return;
  }
  try {
    const box = control.getBoundingClientRect();
    const own = element.getBoundingClientRect();
    const x = Math.round(box.left + box.width / 2 - own.left);
    const y = Math.round(box.top + box.height / 2 - own.top);
    element.style.setProperty("--motion-origin", `${x}px ${y}px`);
  } catch {
    // A stand-in element has no box; the panel opens from its top left.
  }
}

/// Set the transform origin of a popup to a box on the screen, such as the
/// selection it belongs to.
export function anchorMotionRect(
  element: HTMLElement,
  box: { left: number; top: number; width: number; height: number },
): void {
  try {
    const own = element.getBoundingClientRect();
    const x = Math.round(box.left + box.width / 2 - own.left);
    const y = Math.round(box.top + box.height / 2 - own.top);
    element.style.setProperty("--motion-origin", `${x}px ${y}px`);
  } catch {
    // A stand-in element has no box; the popup opens from its top left.
  }
}

/// Play one named animation on an element. The element carries
/// `data-motion` while it runs, so CSS does the work and a second call simply
/// restarts it. With motion off nothing moves; with reduced motion the same
/// marker asks CSS for a plain fade, and the layout still settles.
export function playMotion(element: Element | null, name: MotionMark, index = 0): "full" | "fade" | "off" {
  motionCounts.set(name, (motionCounts.get(name) ?? 0) + 1);
  const state = motionState();
  if (!element) {
    return state;
  }
  const held = motionTimers.get(element);
  if (held !== undefined) {
    window.clearTimeout(held);
  }
  const capped = Math.min(Math.max(Math.trunc(index), 0), MOTION.staggerRows - 1);
  element.setAttribute("data-motion", name);
  element.setAttribute("data-motion-variant", state);
  element.setAttribute("data-motion-state", "running");
  if (name === "shelf-row") {
    (element as HTMLElement).style?.setProperty("--stagger", String(capped));
  }
  if (state === "off") {
    // No animation: the element changes state at once with no movement.
    element.setAttribute("data-motion-state", "off");
    element.removeAttribute("data-motion");
    motionTimers.delete(element);
    return state;
  }
  const length = MOTION_LENGTHS[name] + (name === "shelf-row" ? capped * MOTION.stagger : 0);
  const timer = window.setTimeout(() => {
    if (element.getAttribute("data-motion") === name) {
      element.removeAttribute("data-motion");
      element.setAttribute("data-motion-state", "done");
    }
    motionTimers.delete(element);
  }, length + 30);
  motionTimers.set(element, timer);
  return state;
}

/// The CSS progress rail slide of a chapter jump, on the rail itself.
export function playChapterJump(text: Element | null, rail: Element | null): void {
  playMotion(text, "chapter-jump");
  if (rail) {
    playMotion(rail, "chapter-jump");
  }
}

/// Put the reader's choice on the page, so CSS can follow it too.
export function applyMotionSetting(settings: Settings): void {
  document.documentElement.dataset.reduceMotion = settings.reduced_motion ? "true" : "false";
}

interface CoverFlight {
  path: string;
  node: HTMLElement;
  from: DOMRect;
  timer: number;
}

let flight: CoverFlight | null = null;

function clearFlight(): void {
  if (!flight) {
    return;
  }
  window.clearTimeout(flight.timer);
  flight.node.remove();
  flight = null;
}

/// Lift a copy of a cover above the page, so it can grow into the next screen.
///
/// Call `settleCover` after the next screen is in the page. Without a target,
/// the copy leaves quietly.
export function liftCover(cover: Element | null, path: string): void {
  clearFlight();
  if (!motionAllowed() || !cover) {
    return;
  }
  const rect = cover.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) {
    return;
  }
  const node = cover.cloneNode(true) as HTMLElement;
  node.classList.add("cover-flight");
  node.setAttribute("aria-hidden", "true");
  node.style.position = "fixed";
  node.style.left = `${rect.left}px`;
  node.style.top = `${rect.top}px`;
  node.style.width = `${rect.width}px`;
  node.style.height = `${rect.height}px`;
  node.style.margin = "0";
  node.style.zIndex = "200";
  node.style.pointerEvents = "none";
  node.style.transformOrigin = "top left";
  node.style.borderRadius = "var(--radius-sm)";
  node.style.overflow = "hidden";
  node.style.boxShadow = "var(--shadow-2)";
  document.body.append(node);
  const pending: CoverFlight = { path, node, from: rect, timer: 0 };
  // A book that takes long to open must not leave a cover in the air. The
  // copy leaves quietly if the next screen has not asked for it in 900 ms.
  pending.timer = window.setTimeout(() => {
    if (flight !== pending) {
      return;
    }
    node.style.transition = `opacity ${MOTION.exit.duration}ms ${MOTION.exit.easing}`;
    node.style.opacity = "0";
    pending.timer = window.setTimeout(() => {
      if (flight === pending) {
        clearFlight();
      }
    }, MOTION.toastOut.duration);
  }, 900);
  flight = pending;
}

/// Grow the lifted cover into its place on the new screen.
///
/// A target that is hidden, missing or just as small as the copy ends the
/// flight at once. Nothing waits for it.
export function settleCover(path: string, target: Element | null): void {
  const current = flight;
  if (!current || current.path !== path) {
    return;
  }
  const finish = () => {
    if (flight === current) {
      clearFlight();
    }
  };
  window.clearTimeout(current.timer);
  if (!motionAllowed()) {
    finish();
    return;
  }
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      if (flight !== current) {
        return;
      }
      const to = target?.getBoundingClientRect();
      if (!to || to.width < 2 || to.height < 2) {
        current.node.style.transition = `opacity ${MOTION.exit.duration}ms ${MOTION.exit.easing}`;
        current.node.style.opacity = "0";
        current.timer = window.setTimeout(finish, 160);
        return;
      }
      const scaleX = to.width / current.from.width;
      const scaleY = to.height / current.from.height;
      const moveX = to.left - current.from.left;
      const moveY = to.top - current.from.top;
      current.node.style.transition = `transform ${MOTION.move.duration}ms ${MOTION.move.easing}`;
      current.node.style.transform = `translate(${moveX}px, ${moveY}px) scale(${scaleX}, ${scaleY})`;
      current.node.style.borderRadius = "var(--radius-sm)";
      current.timer = window.setTimeout(finish, MOTION.move.duration + 20);
    });
  });
}

/// Let a lifted cover go, when the next screen never came.
export function dropCover(): void {
  clearFlight();
}
