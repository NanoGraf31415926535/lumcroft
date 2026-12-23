// The themes, each one a live page of text and a set of colours.
//
// The list comes from `theme.ts`, which reads `themes.json`. A new theme is one
// entry in that file, and it appears here with no other change.

import { icon, ICON_SIZE } from "../icons";
import { element, THEMES } from "./mod";
import type { PageHandlers, PageState } from "./mod";

const SAMPLE =
  "The rain had stopped by the time the train pulled out, and the platform smelled of wet stone.";

export function themesPage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page");
  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const title = element("div", "title-row");
  title.append(icon("themes", { size: ICON_SIZE.header, className: "page-icon" }));
  title.append(element("h1", "greeting", "Themes"));
  words.append(
    title,
    element(
      "p",
      "subtle",
      "Pick a theme once. It paints the shelf, the reader paper, the store and every panel.",
    ),
  );
  head.append(words);
  page.append(head);

  const grid = element("div", "themes");
  for (const theme of THEMES) {
    const card = element("button", "theme-card");
    card.type = "button";
    const active = state.appearance.theme === theme.name;
    card.setAttribute("aria-pressed", String(active));
    if (active) {
      card.classList.add("is-active");
    }

    // The preview is the theme's own paper, with its own words and marks.
    const preview = element("div", "theme-preview");
    preview.style.background = theme.colors.readerPaper;
    preview.style.color = theme.colors.readerText;
    preview.style.borderColor = theme.colors.border;
    preview.append(element("strong", undefined, "The Quiet Hours"));
    preview.append(element("span", undefined, SAMPLE));

    const accent = element("span", "theme-accent");
    accent.style.background = theme.colors.accent;
    preview.append(accent);

    const dots = element("span", "theme-dots");
    for (const colour of theme.highlights.slice(0, 4)) {
      const dot = element("i", "theme-dot");
      dot.style.background = colour;
      dots.append(dot);
    }
    preview.append(dots);

    card.append(preview, element("p", "theme-name", theme.label));
    card.append(element("p", "theme-note", theme.note));
    // The theme changes at once and the ink wipe spreads from this card.
    card.addEventListener("click", () => handlers.setTheme(theme.name, card));
    grid.append(card);
  }
  page.append(grid);
  return page;
}
