// The short animations of the app: a cover that grows from a card, and the
// one switch that turns all of them off.
//
// Every animation here is under 300 ms and changes only what the eye sees. A
// tap is never held back, and a reader who asked for less motion gets none.

import { currentSettings } from "./settings-store";
import type { Settings } from "./types";

/// True when the system or the reader asked for less motion.
export function motionAllowed(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return false;
  }
  return currentSettings()?.reduced_motion !== true;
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
    node.style.transition = "opacity 140ms ease";
    node.style.opacity = "0";
    pending.timer = window.setTimeout(() => {
      if (flight === pending) {
        clearFlight();
      }
    }, 160);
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
        current.node.style.transition = "opacity 140ms ease";
        current.node.style.opacity = "0";
        current.timer = window.setTimeout(finish, 160);
        return;
      }
      const scaleX = to.width / current.from.width;
      const scaleY = to.height / current.from.height;
      const moveX = to.left - current.from.left;
      const moveY = to.top - current.from.top;
      current.node.style.transition =
        "transform 250ms cubic-bezier(0.2, 0.7, 0.2, 1), border-radius 250ms ease";
      current.node.style.transform = `translate(${moveX}px, ${moveY}px) scale(${scaleX}, ${scaleY})`;
      current.node.style.borderRadius = "var(--radius-sm)";
      current.timer = window.setTimeout(finish, 270);
    });
  });
}

/// Let a lifted cover go, when the next screen never came.
export function dropCover(): void {
  clearFlight();
}
