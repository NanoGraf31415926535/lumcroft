// The small rules of the reading feel: where a tap lands, when a swipe turns a
// page, how long a turn lasts and where the scrubber goes.
//
// The rules are here, away from the page, so a test can check them without a
// window. The reader asks these functions and does what they say.

import type { Settings } from "./types";

/// The three parts of the page: back, middle, forward.
export type Zone = "back" | "middle" | "forward";

/// The part of the page that a tap landed in. The left and right thirds turn a
/// page; the middle third shows or hides the header and footer.
export function tapZone(x: number, left: number, width: number): Zone {
  const relative = (x - left) / Math.max(width, 1);
  if (relative < 1 / 3) {
    return "back";
  }
  if (relative > 2 / 3) {
    return "forward";
  }
  return "middle";
}

/// The smallest swipe that turns a page, in pixels.
export const SWIPE = 56;

/// A swipe that turns a page, or nothing when the hand only tapped or moved
/// up and down. A swipe left goes forward, the way the text runs.
export function swipeTurn(dx: number, dy: number): "forward" | "backward" | null {
  if (Math.abs(dx) < SWIPE || Math.abs(dx) < Math.abs(dy) * 1.2) {
    return null;
  }
  return dx < 0 ? "forward" : "backward";
}

/// A tap is a touch that did not move.
export function isTap(dx: number, dy: number): boolean {
  return Math.abs(dx) < 8 && Math.abs(dy) < 8;
}

/// The longest page turn the reader allows. A longer one feels like a wait.
export const LONGEST_TURN = 400;

/// The length of one page turn, in milliseconds. Zero changes the page at once.
export function turnDuration(
  settings: Pick<Settings, "turn" | "animation_ms" | "reduced_motion">,
  systemReduced: boolean,
): number {
  if (settings.turn === "off" || settings.reduced_motion || systemReduced) {
    return 0;
  }
  return Math.max(0, Math.min(settings.animation_ms, LONGEST_TURN));
}

/// How one page turn should look and how long it should take. A zero duration
/// means the page changes at once. The turn style is kept for a real turn.
export function turnPlan(
  settings: Pick<Settings, "turn" | "animation_ms" | "reduced_motion">,
  systemReduced: boolean,
): { duration: number; style: "off" | "fade" | "slide" } {
  const duration = turnDuration(settings, systemReduced);
  if (duration === 0) {
    return { duration: 0, style: "off" };
  }
  return { duration, style: settings.turn === "fade" ? "fade" : "slide" };
}

/// The page of the whole book that the reader lands on when it lets go of the
/// scrubber. A page past the end gives the last page.
export function pageAt(
  rows: Array<{ firstPage: number; pages: number }>,
  bookPage: number,
): { section: number; page: number } | null {
  if (rows.length === 0) {
    return null;
  }
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row || row.pages < 1) {
      continue;
    }
    if (bookPage >= row.firstPage && bookPage < row.firstPage + row.pages) {
      return { section: index, page: bookPage - row.firstPage };
    }
  }
  const last = rows.length - 1;
  const row = rows[last];
  return row ? { section: last, page: Math.max(0, row.pages - 1) } : null;
}
