// Settings: the look, the reading, where it is kept, and what this is.

import { FONTS, faceOf, hasWeights, weightIn, weightStep, withFont } from "../fonts";
import { icon, ICON_SIZE } from "../icons";
import type { Alignment } from "../types";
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

  // Appearance: the face, the type and the page. The reader and its Type panel
  // read and write the same settings, through the one settings store.
  const look = element("section", "card-panel");
  look.append(element("h2", undefined, "Appearance"));
  const face = faceOf(state.settings);
  const fontRow = element("div", "field-row");
  fontRow.append(element("label", undefined, "Font"));
  const fontSelect = element("select", "select");
  for (const option of FONTS) {
    const item = element("option", undefined, option.name);
    item.value = option.id;
    fontSelect.append(item);
  }
  fontSelect.value = face.id;
  fontSelect.setAttribute("aria-label", "Font");
  fontSelect.addEventListener("change", () =>
    handlers.saveSettings(withFont(state.settings, fontSelect.value)),
  );
  fontRow.append(fontSelect);
  look.append(fontRow);
  if (hasWeights(face)) {
    look.append(
      slider(
        "Weight",
        weightIn(face, state.settings.font_weight),
        face.weight[0],
        face.weight[1],
        weightStep(face),
        (v) => `${v}`,
        (v) => handlers.saveSettings({ ...state.settings, font_weight: v }),
      ),
    );
  }
  look.append(
    slider("Text size", state.settings.font_size, 12, 34, 1, (v) => `${v} px`, (v) =>
      handlers.saveSettings({ ...state.settings, font_size: v }),
    ),
    slider("Line height", state.settings.line_height, 1.2, 2.4, 0.05, (v) => v.toFixed(2), (v) =>
      handlers.saveSettings({ ...state.settings, line_height: v }),
    ),
    slider(
      "Paragraph space",
      state.settings.paragraph_spacing,
      0,
      1.5,
      0.05,
      (v) => `${v.toFixed(2)} em`,
      (v) => handlers.saveSettings({ ...state.settings, paragraph_spacing: v }),
    ),
    slider("First line indent", state.settings.indent, 0, 2.5, 0.1, (v) =>
      v === 0 ? "None" : `${v.toFixed(1)} em`, (v) =>
      handlers.saveSettings({ ...state.settings, indent: v }),
    ),
    slider("Margins", state.settings.page_margin, 16, 160, 4, (v) => `${v} px`, (v) =>
      handlers.saveSettings({ ...state.settings, page_margin: v }),
    ),
    slider("Text width", state.settings.text_width, 420, 900, 10, (v) => `${v} px`, (v) =>
      handlers.saveSettings({ ...state.settings, text_width: v }),
    ),
  );
  const alignRow = element("div", "field-row");
  alignRow.append(element("label", undefined, "Alignment"));
  const alignSelect = element("select", "select");
  for (const [name, label] of [
    ["justified", "Justified"],
    ["left", "Left"],
  ] as [Alignment, string][]) {
    const item = element("option", undefined, label);
    item.value = name;
    alignSelect.append(item);
  }
  alignSelect.value = state.settings.alignment;
  alignSelect.setAttribute("aria-label", "Alignment");
  alignSelect.addEventListener("change", () =>
    handlers.saveSettings({
      ...state.settings,
      alignment: alignSelect.value as Alignment,
    }),
  );
  alignRow.append(alignSelect);
  look.append(alignRow);
  const turnRow = element("div", "field-row");
  turnRow.append(element("label", undefined, "Page turn"));
  const turnSelect = element("select", "select");
  for (const [name, label] of [
    ["slide", "Slide"],
    ["fade", "Fade"],
    ["off", "Off"],
  ]) {
    const item = element("option", undefined, label);
    item.value = name;
    turnSelect.append(item);
  }
  turnSelect.value = state.settings.turn;
  turnSelect.setAttribute("aria-label", "Page turn");
  turnSelect.addEventListener("change", () =>
    handlers.saveSettings({
      ...state.settings,
      turn: turnSelect.value === "fade" ? "fade" : turnSelect.value === "off" ? "off" : "slide",
    }),
  );
  turnRow.append(turnSelect);
  look.append(turnRow);
  const layout = element("p", "subtle");
  layout.textContent =
    "Margins are on the left and the right. Two pages appear when the window fits two columns of a comfortable width.";
  look.append(layout);

  // Reading behaviour.
  const reading = element("section", "card-panel");
  reading.append(element("h2", undefined, "Reading"));
  reading.append(
    toggle("Hyphenation", state.settings.hyphenation, (value) =>
      handlers.saveSettings({ ...state.settings, hyphenation: value }),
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
