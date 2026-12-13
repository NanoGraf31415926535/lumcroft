// Settings: the look, the reading, where it is kept, and what this is.

import { icon, ICON_SIZE } from "../icons";
import type { Settings } from "../types";
import { element } from "./mod";
import type { PageHandlers, PageState } from "./mod";

function slider(
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  format: (value: number) => string,
  change: (value: number) => void,
): HTMLElement {
  const row = element("div", "field-row");
  const name = element("label", undefined, label);
  const input = element("input");
  input.type = "range";
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  const output = element("output", undefined, format(value));
  input.addEventListener("input", () => {
    const next = Number(input.value);
    output.textContent = format(next);
    change(next);
  });
  row.append(name, input, output);
  return row;
}

function toggle(
  label: string,
  value: boolean,
  change: (value: boolean) => void,
): HTMLElement {
  const row = element("div", "field-row");
  const name = element("label", undefined, label);
  const input = element("input");
  input.type = "checkbox";
  input.checked = value;
  input.style.accentColor = "var(--accent)";
  input.style.width = "18px";
  input.style.height = "18px";
  input.addEventListener("change", () => change(input.checked));
  row.append(name, input);
  return row;
}

/** Settings: the look, the reading, where it is kept, and what this is. */
export function settingsPage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page");
  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const title = element("div", "title-row");
  title.append(icon("settings", { size: ICON_SIZE.header, className: "page-icon" }));
  title.append(element("h1", "greeting", "Settings"));
  words.append(
    title,
    element("p", "subtle", "The same shelf the terminal reads."),
  );
  head.append(words);
  page.append(head);

  const grid = element("div", "settings-grid");

  // Appearance.
  const look = element("section", "card-panel");
  look.append(element("h2", undefined, "Appearance"));
  const chips = element("div", "chips");
  for (const [font, label] of [
    ["serif", "Serif"],
    ["sans", "Sans"],
    ["mono", "Mono"],
  ] as [Settings["font_family"], string][]) {
    const chip = element("button", "chip", label);
    chip.type = "button";
    chip.setAttribute("aria-pressed", String(state.settings.font_family === font));
    chip.addEventListener("click", () => {
      handlers.saveSettings({ ...state.settings, font_family: font });
    });
    chips.append(chip);
  }
  look.append(chips);
  look.append(
    slider("Text size", state.settings.font_size, 12, 34, 1, (v) => `${v}`, (v) =>
      handlers.saveSettings({ ...state.settings, font_size: v }),
    ),
    slider("Line height", state.settings.line_height, 1.2, 2.4, 0.1, (v) => v.toFixed(1), (v) =>
      handlers.saveSettings({ ...state.settings, line_height: v }),
    ),
    slider("Page margin", state.settings.page_margin, 8, 160, 4, (v) => `${v}`, (v) =>
      handlers.saveSettings({ ...state.settings, page_margin: v }),
    ),
  );
  const layout = element("div", "chips");
  for (const [value, label] of [
    [false, "Single page"],
    [true, "Two pages"],
  ] as [boolean, string][]) {
    const chip = element("button", "chip", label);
    chip.type = "button";
    chip.setAttribute("aria-pressed", String(state.settings.spread === value));
    chip.addEventListener("click", () => {
      handlers.saveSettings({ ...state.settings, spread: value });
    });
    layout.append(chip);
  }
  look.append(layout);

  // Reading behaviour.
  const reading = element("section", "card-panel");
  reading.append(element("h2", undefined, "Reading"));
  reading.append(
    toggle("Hyphenation", state.settings.hyphenation, (value) =>
      handlers.saveSettings({ ...state.settings, hyphenation: value }),
    ),
    toggle("Indent paragraphs", state.settings.paragraph_indent, (value) =>
      handlers.saveSettings({ ...state.settings, paragraph_indent: value }),
    ),
    toggle("Reduce motion", state.settings.reduced_motion, (value) =>
      handlers.saveSettings({ ...state.settings, reduced_motion: value }),
    ),
    toggle("Page turn sound", state.settings.page_turn_sound, (value) =>
      handlers.saveSettings({ ...state.settings, page_turn_sound: value }),
    ),
  );
  const nameRow = element("div", "field-row");
  nameRow.append(element("label", undefined, "Your name"));
  const nameInput = element("input", "select");
  nameInput.type = "text";
  nameInput.value = state.appearance.name;
  nameInput.placeholder = "Optional";
  nameInput.addEventListener("change", () => handlers.setName(nameInput.value));
  nameRow.append(nameInput);
  reading.append(nameRow);

  // Storage: the place, the way to the database, and the account note.
  const storage = element("section", "card-panel is-wide");
  storage.append(element("h2", undefined, "Storage"));
  const storageCols = element("div", "storage-cols");
  const place = element("div");
  place.append(
    element("p", "storage-sentence", state.appearance.storage_sentence),
    element("p", "mono", state.appearance.storage.place),
  );
  const note = element("div");
  if (state.appearance.storage.reason) {
    note.append(
      element(
        "p",
        "subtle",
        "To copy this shelf into the database once, run pagefold shelf sync --to-database.",
      ),
    );
  } else {
    note.append(
      element(
        "p",
        "subtle",
        "The terminal reads the same shelf. The app keeps no library of its own. Sync between machines is not ready yet.",
      ),
    );
  }
  storageCols.append(place, note);
  storage.append(storageCols);

  const about = element("section", "card-panel is-wide");
  about.append(element("h2", undefined, "About"));
  const aboutLines = element("div", "about-lines");
  aboutLines.append(
    element("p", "about-line", "Pagefold 0.1.0"),
    element("p", "about-line", "Rust core, Tauri 2 window"),
    element("p", "about-line", "Books are not uploaded anywhere"),
  );
  about.append(aboutLines);

  grid.append(look, reading, storage, about);
  page.append(grid);
  return page;
}
