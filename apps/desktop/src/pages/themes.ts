// The themes, each one a live page of text.

import { icon } from "../icons";
import { element, THEMES, THEME_PREVIEW } from "./mod";
import type { PageHandlers, PageState } from "./mod";

export function themesPage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page");
  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const title = element("div", "title-row");
  title.append(icon("themes", { size: 22, className: "page-icon" }));
  title.append(element("h1", "greeting", "Themes"));
  words.append(
    title,
    element("p", "subtle", "Pick a paper. It is saved to the shelf."),
  );
  head.append(words);
  page.append(head);

  const grid = element("div", "themes");
  for (const theme of THEMES) {
    const card = element("button", "theme-card");
    card.type = "button";
    card.setAttribute("aria-pressed", String(state.appearance.theme === theme.name));
    const preview = element("div", "theme-preview");
    const colours = THEME_PREVIEW[theme.name] ?? THEME_PREVIEW.paper;
    if (colours) {
      preview.style.background = colours.bg;
      preview.style.color = colours.ink;
      preview.style.borderColor = colours.soft;
    }
    const title = element("strong", undefined, "The Quiet Hours");
    preview.append(title);
    preview.append(
      element(
        "span",
        undefined,
        "The rain had stopped by the time the train pulled out, and the platform smelled of wet stone.",
      ),
    );
    card.append(preview, element("p", "theme-name", theme.label));
    card.addEventListener("click", () => handlers.setTheme(theme.name));
    grid.append(card);
  }
  page.append(grid);
  return page;
}
