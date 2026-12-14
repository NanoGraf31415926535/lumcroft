// Two friendly drawings for the empty states. They are large icons from the
// one set, so they share its line, its grid and the colour of the page.

import { icon, ICON_SIZE } from "./icons";

export type EmptyDrawing = "library" | "reading";

/// A drawn shelf of books, or an open book with a small rise of reading.
export function emptyDrawing(kind: EmptyDrawing): HTMLElement {
  const box = document.createElement("div");
  box.className = "empty-drawing";
  box.setAttribute("aria-hidden", "true");
  box.append(
    icon(kind === "library" ? "emptyBooks" : "emptyReading", {
      size: ICON_SIZE.feature,
      className: "empty-drawing-icon",
    }),
  );
  return box;
}
