// The language picker: the app's own popup, never a native select.
//
// The Settings page uses the full row; the landing footer uses the small one.
// The names in the list are always in their own language, so a reader can find
// their language even when the interface is in another one.

import {
  LANGUAGES,
  currentLanguage,
  languageInfo,
  onLanguageChange,
  setLanguage,
  type LanguageCode,
} from "./i18n";
import "./language-picker.css";

export interface LanguagePickerOptions {
  compact?: boolean;
  onChange?: (code: LanguageCode) => void;
}

let nextId = 0;

export function languagePicker(options: LanguagePickerOptions = {}): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = `lang-picker${options.compact ? " is-compact" : ""}`;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "lang-button";
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-label", "Language");

  const name = document.createElement("span");
  name.className = "lang-name";
  name.dataset.i18nSkip = "true";
  name.textContent = languageInfo(currentLanguage()).name;
  const chevron = document.createElement("span");
  chevron.className = "lang-chevron";
  chevron.setAttribute("aria-hidden", "true");
  button.append(name, chevron);

  const menu = document.createElement("div");
  menu.className = "lang-menu";
  menu.id = `lang-menu-${(nextId += 1)}`;
  menu.hidden = true;
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", "Language");
  button.setAttribute("aria-controls", menu.id);

  const rows = new Map<LanguageCode, HTMLButtonElement>();
  for (const item of LANGUAGES) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "lang-option";
    row.dataset.value = item.code;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(item.code === currentLanguage()));
    const label = document.createElement("span");
    label.dataset.i18nSkip = "true";
    label.textContent = item.name;
    row.append(label);
    row.addEventListener("click", () => {
      void choose(item.code);
    });
    rows.set(item.code, row);
    menu.append(row);
  }

  let open = false;
  const place = () => {
    wrap.classList.remove("is-up");
    menu.hidden = false;
    const rect = menu.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    if (rect.bottom > window.innerHeight - 8 && buttonRect.top > rect.height + 12) {
      wrap.classList.add("is-up");
    }
    try {
      const x = Math.round(buttonRect.left + buttonRect.width / 2 - rect.left);
      const y = Math.round(buttonRect.top + buttonRect.height / 2 - rect.top);
      menu.style.setProperty("--motion-origin", `${x}px ${y}px`);
      menu.dataset.motion = "panel-open";
    } catch {
      // A stand-in element has no box; the menu opens from its top left.
    }
  };
  const close = (focusButton = false) => {
    if (!open) {
      return;
    }
    open = false;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    wrap.classList.remove("is-open", "is-up");
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", closeMenu);
    if (focusButton) {
      button.focus();
    }
  };
  const closeMenu = () => close(false);
  const outside = (event: PointerEvent) => {
    if (!wrap.contains(event.target as Node)) {
      close(false);
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const list = [...rows.values()];
      const at = list.findIndex((row) => row.dataset.value === currentLanguage());
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = list[(Math.max(0, at) + step + list.length) % list.length];
      next?.focus();
    }
  };

  const paint = () => {
    const code = currentLanguage();
    name.textContent = languageInfo(code).name;
    for (const [item, row] of rows) {
      row.setAttribute("aria-selected", String(item === code));
    }
  };

  const toggle = () => {
    if (open) {
      close(true);
      return;
    }
    open = true;
    wrap.classList.add("is-open");
    button.setAttribute("aria-expanded", "true");
    place();
    // The button has an aria-label; the menu is the one thing that must show.
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", closeMenu);
    const selected = rows.get(currentLanguage());
    selected?.focus({ preventScroll: true });
  };

  const choose = async (code: LanguageCode) => {
    const ok = await setLanguage(code);
    if (!ok) {
      close(true);
      return;
    }
    paint();
    close(true);
    options.onChange?.(code);
  };

  button.addEventListener("click", toggle);
  wrap.addEventListener("keydown", (event) => {
    if (!open && (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ")) {
      if (event.key !== "Enter" && event.key !== " ") {
        event.preventDefault();
        toggle();
      }
    }
  });
  wrap.append(button, menu);

  const stop = onLanguageChange(paint);
  wrap.addEventListener("DOMNodeRemovedFromDocument", () => {
    stop();
    close(false);
  });

  return wrap;
}
