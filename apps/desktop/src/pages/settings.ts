// Settings: the look, the reading, where it is kept, and what this is.

import { FONTS, faceOf, hasWeights, weightIn, weightStep, withFont } from "../fonts";
import { icon, ICON_SIZE } from "../icons";
import type { Alignment } from "../types";
import { languagePicker } from "../language-picker";
import { live } from "../platform";
import { element, THEMES } from "./mod";
import type { PageHandlers, PageState } from "./mod";
import { listBox, slider as kitSlider, textField, toggle } from "../controls";

let fieldNumber = 0;

function slider(
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  format: (value: number) => string,
  change: (value: number) => void,
): HTMLElement {
  const row = element("div", "field-row is-slider");
  const name = element("label", undefined, label);
  const output = element("output", undefined, format(value));
  const control = kitSlider({
    label,
    value,
    min,
    max,
    step,
    format,
    onInput: (next) => {
      output.textContent = format(next);
    },
    // The page is drawn again after a save, so a slider saves when the hand
    // lets go and its drag is never cut short.
    onCommit: (next) => change(next),
  });
  fieldNumber += 1;
  control.element.id = `setting-slider-${fieldNumber}`;
  name.htmlFor = control.element.id;
  row.append(name, control.element, output);
  return row;
}

function toggleRow(
  label: string,
  value: boolean,
  change: (value: boolean) => void,
): HTMLElement {
  const row = element("div", "field-row");
  const name = element("label", undefined, label);
  const control = toggle({ label, checked: value, onChange: change });
  fieldNumber += 1;
  control.id = `setting-switch-${fieldNumber}`;
  name.htmlFor = control.id;
  row.append(name, control);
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
    element(
      "p",
      "subtle",
      live ? "The same shelf the terminal reads." : "Your reading, type and account.",
    ),
  );
  head.append(words);
  page.append(head);

  const grid = element("div", "settings-grid");

  // Appearance: the face, the type and the page. The reader and its Type panel
  // read and write the same settings, through the one settings store.
  const look = element("section", "card-panel");
  look.append(element("h2", undefined, "Appearance"));
  const languageRow = element("div", "field-row");
  languageRow.append(element("label", undefined, "Language"));
  languageRow.append(
    languagePicker({
      onChange: (code) => handlers.setLanguage?.(code),
    }),
  );
  look.append(languageRow);
  const face = faceOf(state.settings);
  const fontRow = element("div", "field-row");
  fontRow.append(element("label", undefined, "Font"));
  const fontSelect = listBox({
    label: "Font",
    value: face.id,
    options: FONTS.map((option) => ({ value: option.id, label: option.name })),
    onChange: (value) => handlers.saveSettings(withFont(state.settings, value)),
  });
  fontRow.append(fontSelect.element);
  look.append(fontRow);
  const themeRow = element("div", "field-row");
  themeRow.append(element("label", undefined, "Theme"));
  const themeButton = element(
    "button",
    "button",
    THEMES.find((theme) => theme.name === state.appearance.theme)?.label ??
      state.appearance.theme,
  );
  themeButton.type = "button";
  themeButton.addEventListener("click", () => handlers.goPage("themes"));
  themeRow.append(themeButton);
  look.append(themeRow);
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
  const alignSelect = listBox({
    label: "Alignment",
    value: state.settings.alignment,
    options: [
      { value: "justified", label: "Justified" },
      { value: "left", label: "Left" },
    ],
    onChange: (value) =>
      handlers.saveSettings({ ...state.settings, alignment: value as Alignment }),
  });
  alignRow.append(alignSelect.element);
  look.append(alignRow);
  const turnRow = element("div", "field-row");
  turnRow.append(element("label", undefined, "Page turn"));
  const turnSelect = listBox({
    label: "Page turn",
    value: state.settings.turn,
    options: [
      { value: "slide", label: "Slide" },
      { value: "fade", label: "Fade" },
      { value: "off", label: "Off" },
    ],
    onChange: (value) =>
      handlers.saveSettings({
        ...state.settings,
        turn: value === "fade" ? "fade" : value === "off" ? "off" : "slide",
      }),
  });
  turnRow.append(turnSelect.element);
  look.append(turnRow);
  const layout = element("p", "subtle");
  layout.textContent =
    "Margins are on the left and the right. Two pages appear when the window fits two columns of a comfortable width.";
  look.append(layout);

  // Reading behaviour.
  const reading = element("section", "card-panel");
  reading.append(element("h2", undefined, "Reading"));
  reading.append(
    toggleRow("Two-page spread", state.settings.spread, (value) =>
      handlers.saveSettings({ ...state.settings, spread: value }),
    ),
    toggleRow("Hyphenation", state.settings.hyphenation, (value) =>
      handlers.saveSettings({ ...state.settings, hyphenation: value }),
    ),
    toggleRow("Reduce motion", state.settings.reduced_motion, (value) =>
      handlers.saveSettings({ ...state.settings, reduced_motion: value }),
    ),
    toggleRow("Page turn sound", state.settings.page_turn_sound, (value) =>
      handlers.saveSettings({ ...state.settings, page_turn_sound: value }),
    ),
  );
  const nameField = textField({
    label: "Your name",
    value: state.appearance.name,
    placeholder: "Optional",
    onChange: (value) => handlers.setName(value),
  });
  reading.append(nameField.element);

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
        live
          ? "The terminal reads the same shelf. The app keeps no library of its own. Sync between machines is not ready yet."
          : "Your account keeps your shelf and your reading, and syncs them between your devices. Pagefold runs in your browser.",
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
    element(
      "p",
      "about-line",
      live ? "Rust core, Tauri 2 window" : "Runs in your browser",
    ),
    element(
      "p",
      "about-line",
      live
        ? "Books are not uploaded anywhere"
        : "Your shelf and reading stay in your account and sync between your devices",
    ),
  );
  about.append(aboutLines);

  grid.append(look, reading, storage, about);
  page.append(grid);
  return page;
}
