// The rules of a star rating: five stars, half a star at a time.
//
// These are plain functions, away from the page, so a test can check them
// without a window. The control in `stars.ts` draws what they say.

/// The most stars a book can have.
export const MAX_STARS = 5;

/// A rating in steps of half a star, between zero and five.
export function clampStars(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(MAX_STARS, Math.max(0, Math.round(value * 2) / 2));
}

/// The stars that a tap on one star gives. A tap on the left half gives half a
/// star, a tap on the right half gives the whole star.
export function starsForTap(index: number, x: number, width: number): number {
  const half = width > 0 && x < width / 2;
  return clampStars(index + (half ? 0.5 : 1));
}

/// The width in percent that is filled on one star at `value`.
export function fillOf(value: number, index: number): number {
  const filled = value - index;
  if (filled >= 1) {
    return 100;
  }
  if (filled >= 0.5) {
    return 50;
  }
  return 0;
}

/// A number a reader can say out loud: `4`, `4.5`.
export function starsText(value: number): string {
  const stars = clampStars(value);
  return Number.isInteger(stars) ? `${stars}` : stars.toFixed(1);
}
