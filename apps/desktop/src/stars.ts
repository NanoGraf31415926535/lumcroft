// Five stars, half a star at a time. The same control sits on the details
// screen, in the reader and on a library card, so a rating reads the same in
// every place. The rules are plain functions, so a test can check them.

import { icon } from "./icons";
import { motionAllowed, playMotion } from "./motion";
import { clampStars, fillOf, MAX_STARS, starsForTap, starsText } from "./star-rules";
export { clampStars, fillOf, MAX_STARS, starsForTap, starsText } from "./star-rules";

export interface StarOptions {
  value: number;
  /// Size of one star in pixels.
  size?: number;
  /// A control the reader can change, or a mark on a card or in the header.
  onChange?: (value: number) => void;
  /// Spoken name, such as "Your rating".
  label?: string;
  /// Fill the stars one after another, after a tap.
  animate?: boolean;
}

/// Five stars: a filled part, an empty outline, and a hand when it can change.
export function starRow(options: StarOptions): HTMLElement {
  const value = clampStars(options.value);
  const size = options.size ?? 22;
  const change = options.onChange;
  const row = document.createElement("div");
  row.className = change ? "stars is-editable" : "stars";
  row.setAttribute("role", change ? "group" : "img");
  if (!change) {
    row.setAttribute("aria-label", `${options.label ?? "Rating"}: ${starsText(value)} of 5`);
  }
  row.style.setProperty("--star-size", `${size}px`);
  const fills: { element: HTMLElement; width: number; index: number }[] = [];

  for (let index = 0; index < MAX_STARS; index += 1) {
    const star = document.createElement(change ? "button" : "span");
    star.className = "star";
    if (change) {
      const button = star as HTMLButtonElement;
      button.type = "button";
      button.setAttribute("aria-label", `${index + 1} star${index === 0 ? "" : "s"}`);
      button.addEventListener("click", (event) => {
        const box = button.getBoundingClientRect();
        const next = starsForTap(index, event.clientX - box.left, box.width);
        change(next);
        playMotion(row, "save-star");
      });
    }
    star.append(icon("star", { size, className: "star-empty" }));
    const fill = document.createElement("span");
    fill.className = "star-fill";
    const width = fillOf(value, index);
    fill.style.width = `${width}%`;
    const liquid = document.createElement("span");
    liquid.className = "star-liquid";
    liquid.append(icon("star", { size, className: "star-on" }));
    fill.append(liquid);
    star.append(fill);
    if (width > 0) {
      star.classList.add("is-on");
      fills.push({ element: fill, width, index });
    }
    row.append(star);
  }

  // After a tap the filled stars rise like liquid in a glass: the new fill
  // sloshes once and settles. The label and the value change at once; the
  // drawing is the only thing that moves, and only for 500 ms.
  if (options.animate && change && fills.length > 0 && motionAllowed()) {
    row.classList.add("is-filling");
    for (const fill of fills) {
      fill.element.style.setProperty("--fill-index", String(fill.index));
      fill.element.classList.add("is-liquid");
    }
    window.setTimeout(() => {
      for (const fill of fills) {
        fill.element.classList.remove("is-liquid");
      }
      row.classList.remove("is-filling");
    }, 520);
  }

  if (change) {
    row.tabIndex = 0;
    row.setAttribute("aria-label", `${options.label ?? "Rating"}: ${starsText(value)} of 5. Use the arrow keys to change it.`);
    row.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight" || event.key === "ArrowUp") {
        event.preventDefault();
        change(clampStars(value + 0.5));
      } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
        event.preventDefault();
        change(clampStars(value - 0.5));
      } else if (event.key === "Home") {
        event.preventDefault();
        change(0);
      } else if (event.key === "End") {
        event.preventDefault();
        change(MAX_STARS);
      }
    });
  }
  return row;
}
