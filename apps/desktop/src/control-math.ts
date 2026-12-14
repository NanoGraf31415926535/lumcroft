// The arithmetic and the list order behind the control kit.
//
// These functions have no window and no DOM, so the Node tests can call them
// and every control keeps one answer for a step, a drag and a key.

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/** The nearest value on the step grid, kept inside the range. */
export function snapValue(raw: number, min: number, max: number, step: number): number {
  const size = step > 0 ? step : 1;
  const snapped = min + Math.round((raw - min) / size) * size;
  const fixed = Number(snapped.toFixed(6));
  return clamp(fixed, min, max);
}

/** The value of a slider under a pointer at `x`, on a rail of `width`. */
export function valueFromX(
  x: number,
  left: number,
  width: number,
  min: number,
  max: number,
  step: number,
): number {
  const share = clamp((x - left) / Math.max(1, width), 0, 1);
  return snapValue(min + share * (max - min), min, max, step);
}

/** The next value of a slider after a key press, or the same value. */
export function stepValue(
  value: number,
  min: number,
  max: number,
  step: number,
  direction: 1 | -1 | "home" | "end" | "pageUp" | "pageDown",
): number {
  if (direction === "home") {
    return snapValue(min, min, max, step);
  }
  if (direction === "end") {
    return snapValue(max, min, max, step);
  }
  const size = direction === "pageUp" || direction === "pageDown" ? step * 10 : step;
  const sign = direction === -1 || direction === "pageDown" ? -1 : 1;
  return snapValue(value + sign * size, min, max, step);
}

function disabledAt(item: unknown): boolean {
  return Boolean((item as { disabled?: boolean } | null | undefined)?.disabled);
}

/** The next item in a list that can be chosen, from the one that has focus. */
export function nextEnabled(
  items: readonly unknown[],
  current: number,
  direction: 1 | -1,
  wrap = true,
): number {
  if (items.length === 0) {
    return -1;
  }
  const step = direction === 1 ? 1 : -1;
  const start = current < 0 || current >= items.length ? (direction === 1 ? -1 : 0) : current;
  for (let count = 1; count <= items.length; count += 1) {
    let at = start + step * count;
    if (at < 0 || at >= items.length) {
      if (!wrap) {
        return current;
      }
      at = (at + items.length) % items.length;
    }
    if (!disabledAt(items[at])) {
      return at;
    }
  }
  return current;
}
