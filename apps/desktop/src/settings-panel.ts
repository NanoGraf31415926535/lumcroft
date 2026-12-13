// The typography panel. Every control changes the settings at once.

import type { Alignment, FontFamily, Settings, Theme } from "./types";

type Patch = Partial<Settings>;

function field(label: string, control: HTMLElement): HTMLElement {
  const row = document.createElement("label");
  row.className = "field";
  const text = document.createElement("span");
  text.className = "field-label";
  text.textContent = label;
  row.append(text, control);
  return row;
}

function heading(text: string): HTMLElement {
  const element = document.createElement("h3");
  element.textContent = text;
  return element;
}

function select<T extends string>(
  value: T,
  options: Array<[T, string]>,
  onPick: (value: T) => void,
): HTMLSelectElement {
  const element = document.createElement("select");
  for (const [optionValue, label] of options) {
    const option = document.createElement("option");
    option.value = optionValue;
    option.textContent = label;
    element.append(option);
  }
  element.value = value;
  element.addEventListener("change", () => onPick(element.value as T));
  return element;
}

function range(
  value: number,
  min: number,
  max: number,
  step: number,
  onPick: (value: number) => void,
): HTMLElement {
  const wrapper = document.createElement("span");
  wrapper.className = "range";
  const input = document.createElement("input");
  input.type = "range";
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  const output = document.createElement("output");
  output.textContent = String(value);
  input.addEventListener("input", () => {
    output.textContent = input.value;
    onPick(Number(input.value));
  });
  wrapper.append(input, output);
  return wrapper;
}

function note(text: string): HTMLElement {
  const element = document.createElement("p");
  element.className = "field-note";
  element.textContent = text;
  return element;
}

function toggle(value: boolean, onPick: (value: boolean) => void): HTMLElement {
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = value;
  input.addEventListener("change", () => onPick(input.checked));
  return input;
}

/** Build the type panel for the given settings. */
export function settingsPanel(
  settings: Settings,
  onChange: (next: Settings) => void,
): HTMLElement {
  let current: Settings = settings;
  const update = (patch: Patch) => {
    current = { ...current, ...patch };
    onChange(current);
  };

  const panel = document.createElement("div");
  panel.className = "settings";

  panel.append(heading("Text"));
  panel.append(
    field(
      "Font",
      select<FontFamily>(
        current.font_family,
        [
          ["serif", "Serif"],
          ["sans", "Sans"],
          ["mono", "Mono"],
        ],
        (font_family) => update({ font_family }),
      ),
    ),
    field(
      "Size",
      range(current.font_size, 14, 28, 1, (font_size) => update({ font_size })),
    ),
    field(
      "Line height",
      range(current.line_height, 1.3, 2.2, 0.05, (line_height) => update({ line_height })),
    ),
    field("Width", range(current.text_width, 420, 900, 10, (text_width) => update({ text_width }))),
    field(
      "Margins",
      range(current.page_margin, 24, 120, 4, (page_margin) => update({ page_margin })),
    ),
    field(
      "Alignment",
      select<Alignment>(
        current.alignment,
        [
          ["justified", "Justified"],
          ["left", "Left"],
        ],
        (alignment) => update({ alignment }),
      ),
    ),
    field(
      "Paragraph indent",
      toggle(current.paragraph_indent, (paragraph_indent) => update({ paragraph_indent })),
    ),
    field("Hyphenation", toggle(current.hyphenation, (hyphenation) => update({ hyphenation }))),
  );

  panel.append(heading("Web pages"));
  panel.append(
    field(
      "Reader service (for pages built by JavaScript)",
      toggle(current.reader_service, (reader_service) => update({ reader_service })),
    ),
  );

  panel.append(heading("Page"));
  panel.append(
    field(
      "Theme",
      select<Theme>(
        current.theme,
        [
          ["light", "Light"],
          ["sepia", "Sepia"],
          ["dark", "Dark"],
          ["black", "Black"],
        ],
        (theme) => update({ theme }),
      ),
    ),
    // The window decides between one page and two. A switch would let the
    // reader ask for a spread that does not fit, so the panel says the rule
    // instead of offering a control that can be wrong.
    note("Two pages appear when the window fits two columns of a comfortable width."),
    field(
      "Page turn",
      select(
        String(current.animation_ms),
        [
          ["0", "No animation"],
          ["200", "Fast"],
          ["320", "Normal"],
          ["550", "Slow"],
        ] as Array<[string, string]>,
        (value) => update({ animation_ms: Number(value) }),
      ),
    ),
    field("Reduce motion", toggle(current.reduced_motion, (reduced_motion) => update({ reduced_motion }))),
    field("Page turn sound", toggle(current.page_turn_sound, (page_turn_sound) => update({ page_turn_sound }))),
  );

  return panel;
}
