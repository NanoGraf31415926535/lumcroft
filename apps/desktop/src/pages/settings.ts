// Settings: the look, the reading, where it is kept, and what this is.

import { FONTS, faceOf, hasWeights, weightIn, weightStep, withFont } from "../fonts";
import { icon, ICON_SIZE } from "../icons";
import type { Alignment } from "../types";
import { languagePicker } from "../language-picker";
import { live } from "../platform";
import { element, THEMES } from "./mod";
import type { PageHandlers, PageState } from "./mod";
import { listBox, slider as kitSlider, textField, toggle } from "../controls";
import { telegramLinkCode, telegramLinkStatus, telegramUnlink } from "../account/browser";
import { apiKeysSection } from "./api-keys";
import { versionLine } from "../version";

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
        "To copy this shelf into the database once, run lumcroft shelf sync --to-database.",
      ),
    );
  } else {
    note.append(
      element(
        "p",
        "subtle",
        live
          ? "The terminal reads the same shelf. The app keeps no library of its own. Sync between machines is not ready yet."
          : "Your account keeps your shelf and your reading, and syncs them between your devices. Lumcroft runs in your browser.",
      ),
    );
  }
  storageCols.append(place, note);
  storage.append(storageCols);

  // Telegram: the mini app link, and on the website the one-time code that
  // links this account to the Telegram account. The link card keeps the
  // status, the actions and the code in one place, in the desk theme.
  const telegram = element("section", "card-panel is-wide telegram-panel");
  telegram.append(element("h2", undefined, "Telegram"));
  telegram.append(
    element(
      "p",
      "subtle telegram-intro",
      "Open your shelf inside Telegram with the Lumcroft bot. Picking a book opens it in the reader, and paid books keep the same lock as here.",
    ),
  );
  const telegramRow = element("div", "field-row telegram-miniapp");
  telegramRow.append(element("label", undefined, "Mini app"));
  const botLink = element("a", "ctl-button telegram-miniapp-link", "Read in Telegram");
  botLink.href = "https://t.me/lumcroft_shelf_bot";
  botLink.target = "_blank";
  botLink.rel = "noopener noreferrer";
  botLink.dataset.tone = "quiet";
  botLink.append(icon("forward", { size: ICON_SIZE.inline }));
  telegramRow.append(botLink);
  if (!live) {
    const linkPanel = element("div", "telegram-link");

    const statusRow = element("div", "telegram-status-row");
    statusRow.dataset.state = "checking";
    const statusDot = element("span", "telegram-status-dot");
    const telegramStatus = element("p", "telegram-status", "Checking your Telegram link…");
    telegramStatus.setAttribute("role", "status");
    statusRow.append(statusDot, telegramStatus);

    const telegramSaid = element("p", "account-error");
    telegramSaid.setAttribute("role", "alert");

    const telegramActions = element("div", "telegram-actions");
    const getCode = element("button", "ctl-button telegram-primary", "Get link code");
    getCode.type = "button";
    getCode.dataset.tone = "primary";
    const unlink = element("button", "ctl-button telegram-unlink", "Unlink Telegram");
    unlink.type = "button";
    unlink.dataset.tone = "quiet";
    unlink.hidden = true;
    telegramActions.append(getCode, unlink);

    const codeBox = element("div", "telegram-code");
    codeBox.hidden = true;
    const codeField = element("div", "telegram-code-field");
    const codeValue = element("input", "telegram-code-value");
    codeValue.type = "password";
    codeValue.readOnly = true;
    codeValue.autocomplete = "off";
    codeValue.spellcheck = false;
    codeValue.setAttribute("aria-label", "One-time link code");
    const codeTools = element("div", "telegram-code-tools");
    const codeReveal = element("button", "telegram-code-tool telegram-code-reveal", "Show");
    codeReveal.type = "button";
    codeReveal.setAttribute("aria-pressed", "false");
    const copyLabel = element("span", "telegram-code-tool-label", "Copy");
    const codeCopy = element("button", "telegram-code-tool telegram-code-copy");
    codeCopy.type = "button";
    codeCopy.append(icon("copy", { size: ICON_SIZE.inline }), copyLabel);
    codeTools.append(codeReveal, codeCopy);
    codeField.append(codeValue, codeTools);
    const codeLines = element("div", "telegram-code-lines");
    codeLines.append(
      element("p", "telegram-code-line", "Open the bot and tap its menu button to open the mini app."),
      element("p", "telegram-code-line", "Type the code there. The bot link below carries the code too."),
      element("p", "telegram-code-line", "The code works once and lasts 10 minutes."),
    );
    const startLink = element("a", "ctl-button telegram-code-open", "Open the bot with this code");
    startLink.target = "_blank";
    startLink.rel = "noopener noreferrer";
    startLink.append(icon("forward", { size: ICON_SIZE.inline }));
    codeBox.append(
      element("span", "telegram-code-kicker", "One-time code"),
      codeField,
      codeLines,
      startLink,
    );
    linkPanel.append(
      element("h3", "telegram-link-title", "Telegram link"),
      statusRow,
      telegramSaid,
      telegramActions,
      codeBox,
    );
    telegram.append(linkPanel, telegramRow);

    let copiedTimer = 0;
    const setReveal = (hidden: boolean) => {
      codeValue.type = hidden ? "password" : "text";
      codeReveal.setAttribute("aria-pressed", String(!hidden));
      codeReveal.textContent = hidden ? "Show" : "Hide";
    };
    const setCopy = (copied: boolean) => {
      copyLabel.textContent = copied ? "Copied" : "Copy";
      codeCopy.replaceChildren(icon(copied ? "check" : "copy", { size: ICON_SIZE.inline }), copyLabel);
    };
    setReveal(true);
    setCopy(false);
    codeReveal.addEventListener("click", () => {
      const hidden = codeValue.type !== "password";
      setReveal(hidden);
      if (!hidden) {
        codeValue.focus();
      }
    });
    codeCopy.addEventListener("click", () => {
      const code = codeValue.value;
      if (!code) {
        return;
      }
      const done = () => {
        setCopy(true);
        window.clearTimeout(copiedTimer);
        copiedTimer = window.setTimeout(() => {
          setCopy(false);
        }, 1600);
      };
      const selectAndCopy = () => {
        codeValue.focus();
        codeValue.select();
        try {
          if (document.execCommand("copy")) {
            done();
          }
        } catch {
          // The code stays selected, so the reader can copy it by hand.
        }
      };
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(code).then(done, selectAndCopy);
      } else {
        selectAndCopy();
      }
    });

    const showStatus = async () => {
      try {
        const info = await telegramLinkStatus();
        unlink.hidden = !info.linked;
        getCode.textContent = info.linked ? "Get a new link code" : "Get link code";
        if (info.linked) {
          statusRow.dataset.state = "linked";
          const who = info.username ? ` as @${info.username}` : info.name ? ` as ${info.name}` : "";
          telegramStatus.textContent = `Linked to Telegram${who}.`;
        } else {
          statusRow.dataset.state = "idle";
          telegramStatus.textContent = "No Telegram account is linked yet.";
        }
      } catch (failure) {
        statusRow.dataset.state = "idle";
        telegramStatus.textContent =
          failure instanceof Error && failure.message
            ? failure.message
            : "The Telegram link could not be checked. Try again.";
      }
    };
    getCode.addEventListener("click", () => {
      telegramSaid.textContent = "";
      getCode.disabled = true;
      void telegramLinkCode()
        .then((made) => {
          window.clearTimeout(copiedTimer);
          setCopy(false);
          codeValue.value = made.code;
          setReveal(true);
          startLink.href = made.start_url || "https://t.me/lumcroft_shelf_bot";
          codeBox.hidden = false;
        })
        .catch((failure: unknown) => {
          telegramSaid.textContent =
            failure instanceof Error && failure.message
              ? failure.message
              : "The link code could not be made. Try again.";
        })
        .finally(() => {
          getCode.disabled = false;
        });
    });
    unlink.addEventListener("click", () => {
      telegramSaid.textContent = "";
      unlink.disabled = true;
      void telegramUnlink()
        .then(async () => {
          codeBox.hidden = true;
          codeValue.value = "";
          setReveal(true);
          setCopy(false);
          await showStatus();
        })
        .catch((failure: unknown) => {
          telegramSaid.textContent =
            failure instanceof Error && failure.message
              ? failure.message
              : "The Telegram link could not be removed. Try again.";
        })
        .finally(() => {
          unlink.disabled = false;
        });
    });
    void showStatus();
  } else {
    telegram.append(telegramRow);
    telegram.append(
      element(
        "p",
        "subtle",
        "Link your Telegram account on the Lumcroft website, in the browser where you signed in.",
      ),
    );
  }

  const about = element("section", "card-panel is-wide");
  about.append(element("h2", undefined, "About"));
  const aboutLines = element("div", "about-lines");
  aboutLines.append(
    element("p", "about-line", versionLine()),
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

  grid.append(look, reading, storage, telegram, apiKeysSection(), about);
  page.append(grid);
  return page;
}
