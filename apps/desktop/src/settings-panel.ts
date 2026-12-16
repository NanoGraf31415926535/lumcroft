// The Type panel: the face, the type and the page of a book.
//
// A reading app is a small number of controls that all act at once. The face
// is drawn in its own face, the sample line changes with every control, and the
// value of each row is shown beside it. Reset puts the type back to the reader
// that opens a book for the first time.

import {
  FONTS,
  faceOf,
  fontStack,
  hasWeights,
  weightIn,
  weightStep,
  withFont,
} from "./fonts";
import type { FontFace } from "./fonts";
import { defaultSettings } from "./settings-defaults";
import type { Settings } from "./types";
import { listBox, slider as kitSlider, toggle } from "./controls";
import { LANGUAGES, currentLanguage, languageInfo } from "./i18n";

type Patch = Partial<Settings>;

/// The line in the panel that shows the face at the chosen size and weight.
const SAMPLE = "The wind rose over the quiet water.";

function group(title: string): HTMLElement {
  const section = document.createElement("section");
  section.className = "type-group";
  const heading = document.createElement("h3");
  heading.textContent = title;
  section.append(heading);
  return section;
}

/// One row of the panel: a small label with the value, and the control under
/// them. A narrow panel reads better with the slider on its own line.
function row(label: string, control: HTMLElement, value: string): HTMLElement {
  const line = document.createElement("div");
  line.className = "type-row";
  const head = document.createElement("div");
  head.className = "type-head";
  const name = document.createElement("span");
  name.className = "type-label";
  name.textContent = label;
  const output = document.createElement("span");
  output.className = "type-value";
  output.textContent = value;
  head.append(name, output);
  line.append(head, control);
  return line;
}

/// One setting on one line: the label on the start side and its control on
/// the end side. The translation switches and the language picker use it.
function inlineRow(label: string, control: HTMLElement): HTMLElement {
  const line = document.createElement("div");
  line.className = "type-row type-inline-row";
  const name = document.createElement("span");
  name.className = "type-label";
  name.textContent = label;
  line.append(name, control);
  return line;
}

interface SliderRow {
  element: HTMLElement;
  set: (value: number) => void;
}

function sliderRow(
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  format: (value: number) => string,
  onPick: (value: number) => void,
): SliderRow {
  let output: HTMLElement | null = null;
  const control = kitSlider({
    label,
    value,
    min,
    max,
    step,
    format,
    onInput: (next) => {
      if (output) {
        output.textContent = format(next);
      }
      onPick(next);
    },
  });
  const element = row(label, control.element, format(value));
  output = element.querySelector<HTMLElement>(".type-value");
  const set = (next: number) => {
    control.set(next);
    if (output) {
      output.textContent = format(next);
    }
  };
  return { element, set };
}

interface ToggleRow {
  element: HTMLElement;
  set: (value: boolean) => void;
}

function switchRow(
  label: string,
  value: boolean,
  onPick: (value: boolean) => void,
): ToggleRow {
  let output: HTMLElement | null = null;
  const control = toggle({
    label,
    checked: value,
    onChange: (next) => {
      if (output) {
        output.textContent = next ? "On" : "Off";
      }
      onPick(next);
    },
  });
  const element = row(label, control, value ? "On" : "Off");
  output = element.querySelector<HTMLElement>(".type-value");
  const set = (next: boolean) => {
    control.setAttribute("aria-checked", String(next));
    if (output) {
      output.textContent = next ? "On" : "Off";
    }
  };
  return { element, set };
}

function inlineSwitchRow(
  label: string,
  value: boolean,
  onPick: (value: boolean) => void,
): ToggleRow {
  const control = toggle({
    label,
    checked: value,
    onChange: onPick,
  });
  const element = inlineRow(label, control);
  const set = (next: boolean) => {
    control.setAttribute("aria-checked", String(next));
  };
  return { element, set };
}

interface ChoiceRow {
  element: HTMLElement;
  set: (value: string) => void;
}

/// A row of two or three choices, where the chosen one is filled in.
function choiceRow(
  label: string,
  options: Array<[string, string]>,
  value: string,
  onPick: (value: string) => void,
): ChoiceRow {
  const groupEl = document.createElement("span");
  groupEl.className = "type-align";
  groupEl.dataset.count = String(options.length);
  const buttons: HTMLButtonElement[] = [];
  const set = (next: string) => {
    for (const button of buttons) {
      button.setAttribute("aria-pressed", String(button.dataset.value === next));
    }
  };
  for (const [id, text] of options) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.value = id;
    button.textContent = text;
    button.addEventListener("click", () => {
      set(id);
      onPick(id);
    });
    buttons.push(button);
    groupEl.append(button);
  }
  set(value);
  return { element: row(label, groupEl, ""), set };
}

/// One face in the list, drawn in the face itself.
function fontButton(face: FontFace, chosen: FontFace, pick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "font-option";
  button.dataset.font = face.id;
  const name = document.createElement("span");
  name.className = "font-name";
  name.textContent = face.name;
  name.style.fontFamily = fontStack(face);
  name.style.fontWeight = String(weightIn(face, 400));
  const note = document.createElement("span");
  note.className = "font-note";
  note.textContent = face.note;
  button.append(name, note);
  button.setAttribute("aria-pressed", String(face.id === chosen.id));
  button.setAttribute("aria-label", `${face.name}. ${face.note}`);
  button.addEventListener("click", pick);
  return button;
}

/** Build the Type panel for the given settings. */
export function settingsPanel(
  settings: Settings,
  onChange: (next: Settings) => void,
): HTMLElement {
  let current: Settings = settings;
  const refreshers: Array<() => void> = [];
  let paintWeight = () => {};

  const panel = document.createElement("div");
  panel.className = "settings";

  const chosenFace = (): FontFace => faceOf(current);

  const paintSample = () => {
    const sample = panel.querySelector<HTMLElement>(".type-sample");
    if (!sample) {
      return;
    }
    sample.style.fontFamily = fontStack(chosenFace());
    sample.style.fontSize = `${current.font_size}px`;
    sample.style.fontWeight = String(current.font_weight);
    sample.style.lineHeight = String(current.line_height);
  };

  const update = (patch: Patch) => {
    current = { ...current, ...patch };
    onChange(current);
    paintWeight();
    for (const refresh of refreshers) {
      refresh();
    }
    paintSample();
  };

  // The translation. The target starts as the app language, and the reader
  // keeps the original layout and place while the text changes.
  const translation = group("Translation");
  const targetOptions = [
    {
      value: "",
      label: `App language (${languageInfo(currentLanguage()).name})`,
    },
    ...LANGUAGES.map((item) => ({
      value: item.code,
      label: `${item.name} (${item.code === "zh-Hans" ? "zh-CN" : item.code})`,
    })),
  ];
  const translateSwitch = inlineSwitchRow(
    "Translate this book",
    current.translate_book === true,
    (value) => {
      update({
        translate_book: value,
        // An empty target follows the app language. Turning translation on
        // must not freeze today's app language into the target.
        translate_target: (current.translate_target ?? "").trim(),
        show_original: value ? current.show_original === true : false,
      });
    },
  );
  const targetSelect = listBox({
    label: "Target language",
    value: current.translate_target ?? "",
    options: targetOptions,
    onChange: (value) => update({ translate_target: value }),
  });
  const targetRow = inlineRow("Target language", targetSelect.element);
  targetRow.classList.add("type-translation-target");
  const originalSwitch = inlineSwitchRow(
    "Show original text",
    current.show_original === true,
    (value) => update({ show_original: value }),
  );
  const translateNote = document.createElement("p");
  translateNote.className = "type-note";
  translateNote.textContent =
    "The translated text keeps the same font and fills the page. Turn on Show original text to read the original.";
  refreshers.push(
    () => translateSwitch.set(current.translate_book === true),
    () => targetSelect.set(current.translate_target ?? ""),
    () => originalSwitch.set(current.show_original === true),
    () => {
      const on = current.translate_book === true;
      targetRow.hidden = !on;
      originalSwitch.element.hidden = !on;
      translateNote.hidden = !on;
    },
  );
  translation.append(translateSwitch.element, targetRow, originalSwitch.element, translateNote);
  targetRow.hidden = current.translate_book !== true;
  originalSwitch.element.hidden = current.translate_book !== true;
  translateNote.hidden = current.translate_book !== true;

  // The face.
  const typeface = group("Typeface");
  const list = document.createElement("div");
  list.className = "font-list";
  for (const face of FONTS) {
    const button = fontButton(face, chosenFace(), () => {
      update(withFont(current, face.id));
    });
    list.append(button);
  }
  typeface.append(list);
  const sample = document.createElement("p");
  sample.className = "type-sample";
  sample.textContent = SAMPLE;
  typeface.append(sample);
  refreshers.push(() => {
    const chosen = chosenFace();
    for (const button of list.querySelectorAll<HTMLButtonElement>(".font-option")) {
      button.setAttribute("aria-pressed", String(button.dataset.font === chosen.id));
    }
  });

  // The type.
  const text = group("Text");
  const size = sliderRow(
    "Size",
    current.font_size,
    12,
    34,
    1,
    (value) => `${value} px`,
    (font_size) => update({ font_size }),
  );
  refreshers.push(() => size.set(current.font_size));
  text.append(size.element);

  const weightSlot = document.createElement("div");
  text.append(weightSlot);
  paintWeight = () => {
    weightSlot.replaceChildren();
    const chosen = chosenFace();
    if (!hasWeights(chosen)) {
      const note = document.createElement("p");
      note.className = "type-note";
      note.textContent = `${chosen.name} has one weight.`;
      weightSlot.append(note);
      return;
    }
    const weight = sliderRow(
      "Weight",
      weightIn(chosen, current.font_weight),
      chosen.weight[0],
      chosen.weight[1],
      weightStep(chosen),
      (value) => String(value),
      (value) => update({ font_weight: weightIn(chosenFace(), value) }),
    );
    weightSlot.append(weight.element);
  };

  const line = sliderRow(
    "Line height",
    current.line_height,
    1.2,
    2.4,
    0.05,
    (value) => value.toFixed(2),
    (line_height) => update({ line_height }),
  );
  const spacing = sliderRow(
    "Paragraph space",
    current.paragraph_spacing,
    0,
    1.5,
    0.05,
    (value) => `${value.toFixed(2)} em`,
    (paragraph_spacing) => update({ paragraph_spacing }),
  );
  const indent = sliderRow(
    "First line indent",
    current.indent,
    0,
    2.5,
    0.1,
    (value) => (value === 0 ? "None" : `${value.toFixed(1)} em`),
    (indent) => update({ indent }),
  );
  refreshers.push(
    () => line.set(current.line_height),
    () => spacing.set(current.paragraph_spacing),
    () => indent.set(current.indent),
  );
  text.append(line.element, spacing.element, indent.element);

  // The page.
  const page = group("Page");
  const align = choiceRow(
    "Alignment",
    [
      ["left", "Left"],
      ["justified", "Justified"],
    ],
    current.alignment,
    (alignment) => update({ alignment: alignment === "left" ? "left" : "justified" }),
  );
  const margins = sliderRow(
    "Margins",
    current.page_margin,
    16,
    160,
    4,
    (value) => `${value} px`,
    (page_margin) => update({ page_margin }),
  );
  const width = sliderRow(
    "Text width",
    current.text_width,
    420,
    900,
    10,
    (value) => `${value} px`,
    (text_width) => update({ text_width }),
  );
  const hyphenation = switchRow("Hyphenation", current.hyphenation, (value) =>
    update({ hyphenation: value }),
  );
  refreshers.push(
    () => align.set(current.alignment),

    () => margins.set(current.page_margin),
    () => width.set(current.text_width),
    () => hyphenation.set(current.hyphenation),
  );
  page.append(
    align.element,
    margins.element,
    width.element,
    hyphenation.element,
    (() => {
      const note = document.createElement("p");
      note.className = "type-note";
      note.textContent =
        "Margins are on the left and the right. A justified page is hyphenated when this is on.";
      return note;
    })(),
  );

  // The page turn.
  const turn = group("Page turn");
  const mode = choiceRow(
    "Turn",
    [
      ["slide", "Slide"],
      ["fade", "Fade"],
      ["off", "Off"],
    ],
    current.turn,
    (value) => update({ turn: value === "fade" ? "fade" : value === "off" ? "off" : "slide" }),
  );
  refreshers.push(() => mode.set(current.turn));
  turn.append(mode.element);
  const turnRow = document.createElement("div");
  turnRow.className = "type-row type-speed-row";
  const turnLabel = document.createElement("span");
  turnLabel.className = "type-label";
  turnLabel.textContent = "Speed";
  const turnSelect = listBox({
    label: "Speed",
    value: String(current.animation_ms),
    options: [
      { value: "0", label: "At once" },
      { value: "140", label: "Fast" },
      { value: "200", label: "Normal" },
      { value: "320", label: "Slow" },
    ],
    onChange: (value) => update({ animation_ms: Number(value) }),
  });
  refreshers.push(() => {
    turnSelect.set(String(current.animation_ms));
  });
  turnRow.append(turnLabel, turnSelect.element);
  turn.append(turnRow);

  const motion = switchRow("Reduce motion", current.reduced_motion, (value) =>
    update({ reduced_motion: value }),
  );
  const sound = switchRow("Page turn sound", current.page_turn_sound, (value) =>
    update({ page_turn_sound: value }),
  );
  refreshers.push(
    () => motion.set(current.reduced_motion),
    () => sound.set(current.page_turn_sound),
  );
  turn.append(motion.element, sound.element);

  // Reset the type, and keep the theme and the page turn.
  const reset = document.createElement("button");
  reset.type = "button";
  reset.className = "type-reset ctl-button";
  reset.textContent = "Reset the type";
  reset.addEventListener("click", () => {
    const fresh = defaultSettings();
    current = {
      ...current,
      font: fresh.font,
      font_family: fresh.font_family,
      font_size: fresh.font_size,
      font_weight: fresh.font_weight,
      line_height: fresh.line_height,
      text_width: fresh.text_width,
      page_margin: fresh.page_margin,
      alignment: fresh.alignment,
      hyphenation: fresh.hyphenation,
      indent: fresh.indent,
      paragraph_spacing: fresh.paragraph_spacing,
      paragraph_indent: fresh.paragraph_indent,
    };
    onChange(current);
    paintWeight();
    for (const refresh of refreshers) {
      refresh();
    }
    paintSample();
  });

  panel.append(translation, typeface, text, page, turn, reset);
  paintWeight();
  paintSample();
  return panel;
}
