// The one control kit: every menu, picker, slider, switch, field and sheet.
//
// A control here draws its own face from the theme tokens. No native select,
// range, checkbox or alert is used, so no part of the app borrows the look of
// the computer. Every control is a plain DOM node with a role, a label and a
// keyboard path. The rules that can be tested without a window are exported as
// plain functions.

import { icon, ICON_SIZE } from "./icons";
import { nextEnabled, snapValue, stepValue, valueFromX } from "./control-math";
import { anchorMotion, playMotion } from "./motion";
import { countToastStack, holdToConfirm as holdConfirm, squashToggle, wireToastStack, wireToastTilt } from "./transitions";
export { holdConfirm };

export { nextEnabled, snapValue, stepValue, valueFromX } from "./control-math";

/// The gap between a floating control and the window edge.
const EDGE = 12;

let nextId = 0;
function id(prefix: string): string {
  nextId += 1;
  return `${prefix}-${nextId}`;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/** A button with the app's own face. */
export function button(
  label: string,
  options: {
    tone?: "plain" | "primary" | "quiet" | "danger";
    onClick?: () => void;
    type?: "button" | "submit";
    disabled?: boolean;
    className?: string;
  } = {},
): HTMLButtonElement {
  const control = document.createElement("button");
  control.type = options.type ?? "button";
  control.className = `ctl-button${options.className ? ` ${options.className}` : ""}`;
  control.dataset.tone = options.tone ?? "plain";
  control.textContent = label;
  control.disabled = options.disabled ?? false;
  if (options.onClick) {
    control.addEventListener("click", () => options.onClick?.());
  }
  return control;
}

/** A small choice that is on or off, with its own pressed state. */
export function chip(
  label: string,
  options: { pressed?: boolean; onToggle?: (pressed: boolean) => void; disabled?: boolean } = {},
): HTMLButtonElement {
  const control = document.createElement("button");
  control.type = "button";
  control.className = "ctl-chip";
  control.textContent = label;
  control.setAttribute("aria-pressed", String(options.pressed ?? false));
  control.disabled = options.disabled ?? false;
  control.addEventListener("click", () => {
    const next = control.getAttribute("aria-pressed") !== "true";
    control.setAttribute("aria-pressed", String(next));
    options.onToggle?.(next);
  });
  return control;
}

/** A switch that is on or off. The caller shows the label beside it. */
export function toggle(options: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}): HTMLButtonElement {
  const control = document.createElement("button");
  control.type = "button";
  control.className = "ctl-switch";
  control.setAttribute("role", "switch");
  control.setAttribute("aria-label", options.label);
  control.setAttribute("aria-checked", String(options.checked));
  control.disabled = options.disabled ?? false;
  const track = document.createElement("span");
  track.className = "ctl-switch-track";
  const knob = document.createElement("span");
  knob.className = "ctl-switch-knob";
  const core = document.createElement("span");
  core.className = "ctl-switch-knob-core";
  knob.append(core);
  track.append(knob);
  control.append(track);
  control.addEventListener("click", () => {
    const next = control.getAttribute("aria-checked") !== "true";
    control.setAttribute("aria-checked", String(next));
    squashToggle(control);
    options.onChange(next);
  });
  return control;
}

/** A check mark that is on or off, with a label the caller shows. */
export function checkMark(options: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}): HTMLButtonElement {
  const control = document.createElement("button");
  control.type = "button";
  control.className = "ctl-check";
  control.setAttribute("role", "checkbox");
  control.setAttribute("aria-label", options.label);
  control.setAttribute("aria-checked", String(options.checked));
  control.disabled = options.disabled ?? false;
  const box = document.createElement("span");
  box.className = "ctl-check-box";
  box.append(icon("check", { size: ICON_SIZE.inline }));
  control.append(box);
  control.addEventListener("click", () => {
    const next = control.getAttribute("aria-checked") !== "true";
    control.setAttribute("aria-checked", String(next));
    options.onChange(next);
  });
  return control;
}

export interface SliderControl {
  element: HTMLDivElement;
  set(value: number): void;
  setMax(max: number): void;
  setDisabled(disabled: boolean): void;
  setValueText(text: string): void;
  value(): number;
  percent(): number;
}

/** A line with a thumb. Drag it, click it, or use the arrow keys. */
export function slider(options: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format?: (value: number) => string;
  disabled?: boolean;
  className?: string;
  onInput?: (value: number) => void;
  onCommit?: (value: number, pointer: boolean) => void;
  onBlur?: () => void;
}): SliderControl {
  let min = options.min;
  let max = options.max;
  const step = options.step > 0 ? options.step : 1;
  let current = snapValue(options.value, min, max, step);
  let disabled = options.disabled ?? false;
  let pointer = false;

  const element = document.createElement("div");
  element.className = `ctl-slider${options.className ? ` ${options.className}` : ""}`;
  element.tabIndex = disabled ? -1 : 0;
  element.setAttribute("role", "slider");
  element.setAttribute("aria-label", options.label);
  element.setAttribute("aria-valuemin", String(min));
  element.setAttribute("aria-valuemax", String(max));
  element.setAttribute("aria-valuenow", String(current));
  element.setAttribute("aria-valuetext", options.format ? options.format(current) : String(current));

  const rail = document.createElement("div");
  rail.className = "ctl-slider-rail";
  const fill = document.createElement("div");
  fill.className = "ctl-slider-fill";
  const thumb = document.createElement("div");
  thumb.className = "ctl-slider-thumb";
  rail.append(fill, thumb);
  element.append(rail);

  const paint = () => {
    const share = max > min ? (current - min) / (max - min) : 0;
    const valueText = options.format ? options.format(current) : String(current);
    element.style.setProperty("--fill", `${clamp(share, 0, 1) * 100}%`);
    element.setAttribute("aria-valuenow", String(current));
    element.setAttribute("aria-valuetext", valueText);
    fill.style.width = `${clamp(share, 0, 1) * 100}%`;
    thumb.style.left = `${clamp(share, 0, 1) * 100}%`;
    element.setAttribute("aria-disabled", String(disabled));
    element.tabIndex = disabled ? -1 : 0;
  };

  const set = (next: number, input = true, commit = false) => {
    const value = snapValue(next, min, max, step);
    if (value === current && !commit) {
      return;
    }
    current = value;
    paint();
    if (input) {
      options.onInput?.(current);
    }
    if (commit) {
      options.onCommit?.(current, pointer);
    }
  };

  const fromPointer = (event: PointerEvent) => {
    const rect = rail.getBoundingClientRect();
    return valueFromX(event.clientX, rect.left, rect.width, min, max, step);
  };

  element.addEventListener("pointerdown", (event) => {
    if (disabled) {
      return;
    }
    pointer = true;
    element.focus();
    try {
      element.setPointerCapture(event.pointerId);
    } catch {
      // A window that cannot capture the pointer still gets the first move.
    }
    set(fromPointer(event), true, false);
    event.preventDefault();
  });

  element.addEventListener("pointermove", (event) => {
    if (!pointer || disabled) {
      return;
    }
    set(fromPointer(event), true, false);
  });

  const release = (event: PointerEvent) => {
    if (!pointer) {
      return;
    }
    pointer = false;
    set(fromPointer(event), true, true);
    try {
      element.releasePointerCapture(event.pointerId);
    } catch {
      // It was not captured.
    }
  };
  element.addEventListener("pointerup", release);
  element.addEventListener("pointercancel", () => {
    pointer = false;
    options.onCommit?.(current, false);
  });

  element.addEventListener("keydown", (event) => {
    if (disabled) {
      return;
    }
    const keys: Record<string, 1 | -1 | "home" | "end" | "pageUp" | "pageDown"> = {
      ArrowRight: 1,
      ArrowUp: 1,
      ArrowLeft: -1,
      ArrowDown: -1,
      PageUp: "pageUp",
      PageDown: "pageDown",
      Home: "home",
      End: "end",
    };
    const direction = keys[event.key];
    if (direction === undefined) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    pointer = false;
    set(stepValue(current, min, max, step, direction), true, false);
    options.onCommit?.(current, false);
  });

  element.addEventListener("blur", () => options.onBlur?.());

  paint();
  return {
    element,
    set: (value) => set(value, false, false),
    setMax: (value) => {
      max = Math.max(min, value);
      current = snapValue(current, min, max, step);
      element.setAttribute("aria-valuemax", String(max));
      paint();
    },
    setDisabled: (value) => {
      disabled = value;
      paint();
    },
    setValueText: (text) => element.setAttribute("aria-valuetext", text),
    value: () => current,
    percent: () => (max > min ? (current - min) / (max - min) : 0),
  };
}

export interface ListOption {
  value: string;
  label: string;
}

export interface ListBoxControl {
  element: HTMLElement;
  set(value: string): void;
  setOptions(options: ListOption[]): void;
  setDisabled(disabled: boolean): void;
  options: ListOption[];
}

/** A button with a drop down list. Arrow keys move, Enter picks, Escape closes. */
export function listBox(options: {
  label: string;
  options: ListOption[];
  value: string;
  onChange: (value: string) => void;
  className?: string;
  disabled?: boolean;
}): ListBoxControl {
  const listId = id("ctl-list");
  const wrapper = document.createElement("div");
  wrapper.className = `ctl-listbox${options.className ? ` ${options.className}` : ""}`;
  const control = document.createElement("button");
  control.type = "button";
  control.className = "ctl-listbox-button";
  control.setAttribute("role", "combobox");
  control.setAttribute("aria-haspopup", "listbox");
  control.setAttribute("aria-expanded", "false");
  control.setAttribute("aria-controls", listId);
  control.setAttribute("aria-label", options.label);
  control.disabled = options.disabled ?? false;
  const valueEl = document.createElement("span");
  valueEl.className = "ctl-listbox-value";
  const chevron = document.createElement("span");
  chevron.className = "ctl-listbox-chevron";
  chevron.setAttribute("aria-hidden", "true");
  chevron.append(icon("forward", { size: ICON_SIZE.inline, className: "ctl-chevron-icon" }));
  control.append(valueEl, chevron);
  wrapper.append(control);

  let value = options.value;
  let active = Math.max(
    0,
    options.options.findIndex((option) => option.value === value),
  );
  let popup: HTMLDivElement | null = null;

  const optionEls = new Map<string, HTMLDivElement>();
  const paint = () => {
    const chosen = options.options.find((option) => option.value === value) ?? options.options[0];
    valueEl.textContent = chosen?.label ?? "";
    for (const [key, node] of optionEls) {
      node.setAttribute("aria-selected", String(key === value));
      node.classList.toggle("is-active", key === value);
    }
  };

  const place = () => {
    if (!popup) {
      return;
    }
    const rect = control.getBoundingClientRect();
    const width = Math.max(rect.width, 200);
    popup.style.width = `${width}px`;
    const height = popup.offsetHeight;
    const below = rect.bottom + 6;
    const above = rect.top - height - 6;
    popup.style.left = `${clamp(rect.left, EDGE, window.innerWidth - width - EDGE)}px`;
    popup.style.top = `${below + height <= window.innerHeight - EDGE || above < EDGE ? below : above}px`;
  };

  const close = () => {
    if (!popup) {
      return;
    }
    popup.remove();
    popup = null;
    control.setAttribute("aria-expanded", "false");
    control.removeAttribute("aria-activedescendant");
    document.removeEventListener("pointerdown", outside, true);
    window.removeEventListener("resize", place);
    window.removeEventListener("scroll", onScroll, true);
  };

  const onScroll = (event: Event) => {
    // Scrolling the list itself to show the chosen option must not close it.
    if (popup && event.target instanceof Node && popup.contains(event.target)) {
      return;
    }
    close();
  };

  const outside = (event: Event) => {
    if (popup && !popup.contains(event.target as Node) && !wrapper.contains(event.target as Node)) {
      close();
    }
  };

  const markActive = () => {
    const option = options.options[active];
    if (!option || !popup) {
      return;
    }
    control.setAttribute("aria-activedescendant", `${listId}-${active}`);
    for (const node of popup.querySelectorAll<HTMLElement>(".ctl-option")) {
      node.classList.toggle("is-active", node.dataset.value === option.value);
    }
    popup.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({
      block: "nearest",
    });
  };

  const open = () => {
    if (popup || control.disabled) {
      return;
    }
    popup = document.createElement("div");
    popup.className = "ctl-popup";
    popup.id = listId;
    popup.setAttribute("role", "listbox");
    popup.setAttribute("aria-label", options.label);
    options.options.forEach((option, index) => {
      const node = document.createElement("div");
      node.className = "ctl-option";
      node.id = `${listId}-${index}`;
      node.dataset.index = String(index);
      node.dataset.value = option.value;
      node.setAttribute("role", "option");
      node.setAttribute("aria-selected", String(option.value === value));
      node.tabIndex = -1;
      node.textContent = option.label;
      node.addEventListener("click", () => pick(option.value));
      optionEls.set(option.value, node);
      popup?.append(node);
    });
    document.body.append(popup);
    playMotion(popup, "panel-open");
    control.setAttribute("aria-expanded", "true");
    active = Math.max(
      0,
      options.options.findIndex((option) => option.value === value),
    );
    paint();
    place();
    anchorMotion(popup, control);
    markActive();
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, true);
  };

  const pick = (next: string) => {
    value = next;
    active = Math.max(
      0,
      options.options.findIndex((option) => option.value === next),
    );
    paint();
    close();
    control.focus();
    options.onChange(next);
  };

  control.addEventListener("click", () => {
    if (popup) {
      close();
    } else {
      open();
    }
  });

  control.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (popup) {
        event.preventDefault();
        close();
      }
      return;
    }
    if (event.key === "Tab") {
      close();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!popup) {
        open();
        return;
      }
      active = nextEnabled(
        options.options,
        active,
        event.key === "ArrowDown" ? 1 : -1,
      );
      markActive();
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      if (!popup) {
        return;
      }
      event.preventDefault();
      active = event.key === "Home" ? 0 : options.options.length - 1;
      markActive();
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!popup) {
        open();
        return;
      }
      const option = options.options[active];
      if (option) {
        pick(option.value);
      }
    }
  });

  paint();
  return {
    element: wrapper,
    options: options.options,
    set: (next) => {
      value = next;
      paint();
    },
    setOptions: (next) => {
      // Keep the array that the caller holds, so a later `set` sees the new
      // rows as well.
      options.options.splice(0, options.options.length, ...next);
      if (!next.some((option) => option.value === value)) {
        value = next[0]?.value ?? "";
      }
      active = Math.max(
        0,
        next.findIndex((option) => option.value === value),
      );
      paint();
    },
    setDisabled: (disabled) => {
      control.disabled = disabled;
      wrapper.classList.toggle("is-disabled", disabled);
    },
  };
}

export interface MenuItem {
  label: string;
  key?: string;
  disabled?: boolean;
  danger?: boolean;
  action?: () => void;
}

/** A small list of actions at the pointer. */
export function openContextMenu(options: {
  x: number;
  y: number;
  label: string;
  items: MenuItem[];
  anchor?: Element | null;
  onClose?: () => void;
}): { close: () => void } {
  document.querySelector(".ctl-menu")?.remove();
  const previous = (options.anchor as HTMLElement | null) ?? (document.activeElement as HTMLElement | null);
  const menu = document.createElement("div");
  menu.className = "ctl-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", options.label);
  const rows: HTMLButtonElement[] = [];
  let active = -1;

  const close = (restore = true) => {
    if (!menu.isConnected) {
      return;
    }
    menu.remove();
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", closeMenu);
    window.removeEventListener("scroll", closeMenu, true);
    if (restore && previous?.isConnected) {
      previous.focus();
    }
    options.onClose?.();
  };
  const closeMenu = () => close(false);

  const outside = (event: Event) => {
    if (!menu.contains(event.target as Node)) {
      close(false);
    }
  };

  const focusRow = (index: number) => {
    const enabled = rows.filter((row) => !row.disabled);
    if (enabled.length === 0) {
      return;
    }
    active = Math.max(0, Math.min(index, rows.length - 1));
    if (rows[active]?.disabled) {
      active = nextEnabled(rows, active, 1);
    }
    rows[active]?.focus();
  };

  const run = (row: HTMLButtonElement, index: number) => {
    if (row.disabled) {
      return;
    }
    active = index;
    const item = options.items[index];
    close(false);
    item?.action?.();
  };

  options.items.forEach((item, index) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "ctl-menu-item";
    row.setAttribute("role", "menuitem");
    row.tabIndex = -1;
    row.disabled = item.disabled ?? false;
    if (row.disabled) {
      row.setAttribute("aria-disabled", "true");
    }
    if (item.danger) {
      row.classList.add("is-danger");
    }
    if (item.key) {
      row.setAttribute("aria-keyshortcuts", item.key === "Del" ? "Delete" : item.key);
    }
    const label = document.createElement("span");
    label.className = "ctl-menu-label";
    label.textContent = item.label;
    const key = document.createElement("span");
    key.className = "ctl-menu-key";
    key.textContent = item.key ?? "";
    row.append(label, key);
    if (row.disabled && item.key) {
      row.title = "Open the book first";
    }
    row.addEventListener("click", () => run(row, index));
    rows.push(row);
    menu.append(row);
  });

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "Tab") {
      close();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusRow(nextEnabled(rows, active, event.key === "ArrowDown" ? 1 : -1));
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      focusRow(event.key === "Home" ? 0 : rows.length - 1);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const row = rows[active];
      if (row) {
        run(row, active);
      }
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      const found = options.items.findIndex((item) => !item.disabled && item.key === "Del");
      if (found >= 0) {
        event.preventDefault();
        const row = rows[found];
        if (row) {
          run(row, found);
        }
        return;
      }
    }
    const typed = event.key.toLowerCase();
    const found = options.items.findIndex(
      (item) => !item.disabled && (item.key ?? "").toLowerCase() === typed,
    );
    if (found >= 0) {
      event.preventDefault();
      const row = rows[found];
      if (row) {
        run(row, found);
      }
    }
  };

  document.body.append(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${clamp(options.x, EDGE, window.innerWidth - rect.width - EDGE)}px`;
  menu.style.top = `${clamp(options.y, EDGE, window.innerHeight - rect.height - EDGE)}px`;
  playMotion(menu, "panel-open");
  anchorMotion(menu, previous);
  focusRow(nextEnabled(rows, -1, 1, false));
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", closeMenu);
  window.addEventListener("scroll", closeMenu, true);
  return { close };
}

/** A sheet in the middle of the window, with two buttons. */
function sheet(options: {
  title: string;
  text?: string;
  label?: string;
  value?: string;
  placeholder?: string;
  confirm: string;
  cancel?: string | null;
  danger?: boolean;
}): Promise<{ confirmed: boolean; value: string }> {
  document.querySelector(".ctl-scrim")?.remove();
  const previous = document.activeElement as HTMLElement | null;
  const scrim = document.createElement("div");
  scrim.className = "ctl-scrim";
  const dialog = document.createElement("div");
  dialog.className = "ctl-dialog";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  const titleId = id("ctl-title");
  const textId = id("ctl-text");
  dialog.setAttribute("aria-labelledby", titleId);
  if (options.text) {
    dialog.setAttribute("aria-describedby", textId);
  }
  const title = document.createElement("h2");
  title.className = "ctl-dialog-title";
  title.id = titleId;
  title.textContent = options.title;
  dialog.append(title);
  if (options.text) {
    const text = document.createElement("p");
    text.className = "ctl-dialog-text";
    text.id = textId;
    text.textContent = options.text;
    dialog.append(text);
  }

  const field = options.label ? textField({
    label: options.label,
    value: options.value ?? "",
    placeholder: options.placeholder,
  }) : null;
  if (field) {
    dialog.append(field.element);
  }

  const actions = document.createElement("div");
  actions.className = "ctl-dialog-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "ctl-button";
  cancel.dataset.tone = "quiet";
  cancel.textContent = options.cancel === undefined ? "Cancel" : (options.cancel ?? "");
  const confirm = document.createElement("button");
  confirm.type = "button";
  confirm.className = "ctl-button";
  confirm.dataset.tone = options.danger ? "danger" : "primary";
  confirm.textContent = options.confirm;
  if (options.cancel === null) {
    actions.append(confirm);
  } else {
    actions.append(cancel, confirm);
  }
  dialog.append(actions);
  scrim.append(dialog);
  document.body.append(scrim);
  playMotion(dialog, "panel-open");

  const close = (confirmed: boolean) => {
    scrim.remove();
    document.removeEventListener("keydown", onKey, true);
    if (previous?.isConnected) {
      previous.focus();
    }
    resolve({ confirmed, value: field?.input.value.trim() ?? "" });
  };
  let resolve!: (answer: { confirmed: boolean; value: string }) => void;
  const answer = new Promise<{ confirmed: boolean; value: string }>((done) => {
    resolve = done;
  });

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(false);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === "Tab") {
      const focusable = [...dialog.querySelectorAll<HTMLElement>("button, input")].filter(
        (node) => !node.hidden && !(node as HTMLButtonElement).disabled,
      );
      if (focusable.length === 0) {
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  };

  if (options.cancel !== null) {
    cancel.addEventListener("click", () => close(false));
  }
  confirm.addEventListener("click", () => close(true));
  scrim.addEventListener("pointerdown", (event) => {
    if (event.target === scrim) {
      close(false);
    }
  });
  document.addEventListener("keydown", onKey, true);
  window.setTimeout(() => {
    if (field) {
      field.input.focus();
      field.input.select();
    } else {
      confirm.focus();
    }
  }, 0);
  return answer;
}

/** Ask a yes or no question. Escape and Cancel answer no. */
export async function confirmDialog(options: {
  title: string;
  text?: string;
  confirm: string;
  cancel?: string;
  danger?: boolean;
}): Promise<boolean> {
  const answer = await sheet(options);
  return answer.confirmed;
}

/** Show one line and a Close button. */
export async function messageDialog(title: string, text: string): Promise<void> {
  await sheet({ title, text, confirm: "Close", cancel: null });
}

/** Ask for a line of text, or answer null when the reader cancels. */
export async function askText(options: {
  title: string;
  text?: string;
  label: string;
  value?: string;
  placeholder?: string;
  confirm?: string;
  cancel?: string;
}): Promise<string | null> {
  const answer = await sheet({
    ...options,
    confirm: options.confirm ?? "Open",
    cancel: options.cancel ?? "Cancel",
  });
  return answer.confirmed ? answer.value : null;
}

export interface TextFieldControl {
  element: HTMLElement;
  input: HTMLInputElement;
}

/** A labelled text field with the app's own face. */
export function textField(options: {
  label: string;
  value?: string;
  placeholder?: string;
  type?: "text" | "search" | "url";
  onInput?: (value: string) => void;
  onChange?: (value: string) => void;
}): TextFieldControl {
  const fieldId = id("ctl-field");
  const wrapper = document.createElement("div");
  wrapper.className = "ctl-field";
  const label = document.createElement("label");
  label.className = "ctl-field-label";
  label.htmlFor = fieldId;
  label.textContent = options.label;
  const input = document.createElement("input");
  input.className = "ctl-input";
  input.id = fieldId;
  input.type = options.type ?? "text";
  input.value = options.value ?? "";
  input.placeholder = options.placeholder ?? "";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.addEventListener("input", () => options.onInput?.(input.value));
  input.addEventListener("change", () => options.onChange?.(input.value));
  wrapper.append(label, input);
  return { element: wrapper, input };
}

/** A short message in the corner. It goes away on its own. */
export function toast(text: string, options: { tone?: "info" | "danger"; timeout?: number } = {}): void {
  let stack = document.querySelector<HTMLElement>(".ctl-toast-stack");
  if (!stack) {
    stack = document.createElement("div");
    stack.className = "ctl-toast-stack";
    stack.setAttribute("aria-live", "polite");
    document.body.append(stack);
  }
  wireToastStack(stack);
  const note = document.createElement("p");
  note.className = "ctl-toast";
  note.dataset.tone = options.tone ?? "info";
  note.setAttribute("role", "status");
  note.textContent = text;
  stack.append(note);
  countToastStack(stack);
  let timer = 0;
  let gone = false;
  const leave = () => {
    if (gone) {
      return;
    }
    gone = true;
    window.clearTimeout(timer);
    note.style.transform = `translateX(${note.dataset.thrown === "left" ? -120 : 120}%)`;
    note.classList.add("is-leaving");
    countToastStack(stack);
    window.setTimeout(() => note.remove(), 200);
  };
  const schedule = () => {
    window.clearTimeout(timer);
    if (!gone) {
      timer = window.setTimeout(leave, options.timeout ?? 4500);
    }
  };
  schedule();
  try {
    wireToastTilt(note, {
      onGrab: () => window.clearTimeout(timer),
      onRelease: (dismissed) => {
        if (dismissed) {
          gone = true;
          countToastStack(stack);
          window.setTimeout(() => note.remove(), 220);
        } else {
          schedule();
        }
      },
    });
  } catch {
    // A stand-in element keeps the quiet timer.
  }
}

/** A small note that appears above a control on hover or focus. */
export function tooltip(target: HTMLElement, text: string): () => void {
  const tipId = id("ctl-tip");
  const tip = document.createElement("div");
  tip.className = "ctl-tooltip";
  tip.id = tipId;
  tip.setAttribute("role", "tooltip");
  tip.textContent = text;
  tip.hidden = true;
  document.body.append(tip);
  target.setAttribute("aria-describedby", tipId);
  let timer = 0;

  const show = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      const rect = target.getBoundingClientRect();
      tip.hidden = false;
      tip.style.left = `${clamp(rect.left + rect.width / 2 - tip.offsetWidth / 2, EDGE, window.innerWidth - tip.offsetWidth - EDGE)}px`;
      tip.style.top = `${Math.max(EDGE, rect.top - tip.offsetHeight - 8)}px`;
    }, 260);
  };
  const hide = () => {
    window.clearTimeout(timer);
    tip.hidden = true;
  };
  target.addEventListener("mouseenter", show);
  target.addEventListener("mouseleave", hide);
  target.addEventListener("focus", show);
  target.addEventListener("blur", hide);
  return () => {
    hide();
    tip.remove();
    target.removeEventListener("mouseenter", show);
    target.removeEventListener("mouseleave", hide);
    target.removeEventListener("focus", show);
    target.removeEventListener("blur", hide);
    target.removeAttribute("aria-describedby");
  };
}
