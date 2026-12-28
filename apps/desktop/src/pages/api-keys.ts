// Settings: the API keys card.
//
// Every key belongs to the signed in account. The full key is shown once, in
// the answer to create or rotate, and never in the list. The new key starts
// masked as a short prefix and its last four characters. Show and Hide reveal
// it, and Copy puts the full key on the clipboard through the app path. All
// controls are the app's own buttons, fields and marks, so no native select,
// check box or system dialog shows.

import { currentLanguage } from "../i18n";
import { authMe } from "../account/browser";
import {
  createApiKey,
  exposeApiKey,
  listApiKeys,
  revokeAllApiKeys,
  revokeApiKey,
  rotateApiKey,
} from "../account/api-keys";
import type { ApiKeyRow } from "../account/api-keys";
import { button, checkMark, confirmDialog, askText, textField } from "../controls";
import { icon, ICON_SIZE } from "../icons";
import { api } from "../api";
import { copyToClipboard } from "../share";
import { element } from "./mod";
import { keyStatusCode, keyStatusLabel, maskApiKey, maskKeyPrefix } from "../api-key-view";

export { keyStatusLabel, maskApiKey, maskKeyPrefix } from "../api-key-view";

let keyStylesRequested = false;

/// The card styles load when Settings opens, not on the first screen.
function loadKeyStyles(): void {
  if (keyStylesRequested) {
    return;
  }
  keyStylesRequested = true;
  void import("../api-keys.css").catch(() => undefined);
}

const EXPIRY_DAYS = [1, 7, 30, 90, 365];
const SCOPES = [
  { id: "shelf:read", label: "shelf:read", note: "Read your shelf and its books." },
  { id: "shelf:write", label: "shelf:write", note: "Add books to your shelf and remove them." },
  { id: "books:publish", label: "books:publish", note: "Publish and unpublish your own books." },
];

export interface KeyCopyDeps {
  appWrite?: (text: string) => Promise<boolean> | boolean;
  fallback?: (text: string) => Promise<boolean>;
}

/// Put a key on the clipboard. The app's own clipboard command is tried first
/// on the desktop window, then the share helper with its old-browser fallback.
/// A failure answers false, so the card can tell the reader to copy by hand.
export async function copyKeyText(text: string, deps: KeyCopyDeps = {}): Promise<boolean> {
  if (!text) {
    return false;
  }
  const appWrite =
    deps.appWrite ??
    (typeof api.writeClipboard === "function"
      ? (value: string) => api.writeClipboard(value)
      : undefined);
  if (appWrite) {
    try {
      if (await appWrite(text)) {
        return true;
      }
    } catch {
      // The fallback below is still worth a try.
    }
  }
  const fallback = deps.fallback ?? copyToClipboard;
  try {
    return await fallback(text);
  } catch {
    return false;
  }
}

function when(value: unknown): string {
  if (typeof value !== "string" || !value) {
    return "Never";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString(currentLanguage(), {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function choiceChip(label: string, onPick: () => void): HTMLButtonElement {
  const node = element("button", "ctl-chip", label);
  node.type = "button";
  node.setAttribute("aria-pressed", "false");
  node.addEventListener("click", () => {
    node.setAttribute("aria-pressed", "true");
    onPick();
  });
  return node;
}

function sentenceOf(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "Something went wrong. Try again.";
}

/// The API keys card for the Settings page.
export function apiKeysSection(): HTMLElement {
  loadKeyStyles();
  const panel = element("section", "card-panel is-wide api-keys-panel");
  const head = element("header", "api-keys-head");
  head.append(
    element("h2", undefined, "API keys"),
    element(
      "p",
      "subtle api-keys-intro",
      "API keys let other tools read your shelf, change it, or publish your books. Treat a key like a password: keep it out of public code, shared repositories and messages. Lumcroft keeps only a hash, so copy a key when it is made.",
    ),
  );
  panel.append(head);

  const message = element("p", "account-error api-key-message");
  message.setAttribute("role", "status");
  message.hidden = true;
  const say = (text: string, tone: "ok" | "error" = "error") => {
    message.textContent = text;
    message.dataset.tone = tone;
    message.setAttribute("role", tone === "error" ? "alert" : "status");
    message.hidden = !text;
  };

  // The full key, shown once after a create or a rotate. It starts masked.
  const reveal = element("section", "api-key-reveal");
  reveal.hidden = true;
  const revealKicker = element("span", "api-key-reveal-kicker", "Shown only once");
  const revealTitle = element("h3", "api-key-reveal-title", "Your new API key");
  const revealNote = element("p", "api-key-reveal-note");
  const revealBox = element("div", "api-key-reveal-box");
  const revealCode = element("code", "api-key-reveal-value");
  revealCode.tabIndex = 0;
  revealCode.setAttribute("aria-label", "New API key");
  const revealTools = element("div", "api-key-reveal-tools");
  const revealToggle = button("Show", { tone: "plain", className: "api-key-reveal-toggle" });
  revealToggle.setAttribute("aria-pressed", "false");
  const copyButton = button("", { tone: "primary", className: "api-key-reveal-copy" });
  const copyLabel = element("span", undefined, "Copy");
  copyButton.append(icon("copy", { size: ICON_SIZE.inline }), copyLabel);
  revealTools.append(revealToggle, copyButton);
  revealBox.append(revealCode, revealTools);
  const revealActions = element("div", "api-key-reveal-actions");
  const dismissButton = button("I have copied it", { tone: "quiet" });
  revealActions.append(dismissButton);
  reveal.append(revealKicker, revealTitle, revealNote, revealBox, revealActions);

  let secret = "";
  let shown = false;
  let copiedTimer = 0;
  const paintReveal = () => {
    revealCode.textContent = shown ? secret : maskApiKey(secret);
    revealToggle.textContent = shown ? "Hide" : "Show";
    revealToggle.setAttribute("aria-pressed", String(shown));
  };
  const paintCopy = (copied: boolean) => {
    copyLabel.textContent = copied ? "Copied" : "Copy";
    copyButton.replaceChildren(icon(copied ? "check" : "copy", { size: ICON_SIZE.inline }), copyLabel);
  };
  const showReveal = (key: string, warning: string) => {
    secret = key;
    shown = false;
    const line = warning.trim();
    revealNote.textContent = line
      ? /shown (?:only )?once/i.test(line)
        ? line
        : `${line} It is shown only once and cannot be shown again.`
      : "Copy this key now. It is shown only once and cannot be shown again.";
    reveal.hidden = false;
    paintReveal();
    paintCopy(false);
    reveal.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const hideReveal = () => {
    secret = "";
    shown = false;
    revealCode.textContent = "";
    reveal.hidden = true;
  };
  revealToggle.addEventListener("click", () => {
    shown = !shown;
    paintReveal();
    if (shown) {
      revealCode.focus();
    }
  });
  copyButton.addEventListener("click", () => {
    void copyKeyText(secret).then((copied) => {
      if (!copied) {
        say("The key could not be copied. Select it and copy it yourself.", "error");
        revealCode.focus();
        return;
      }
      paintCopy(true);
      window.clearTimeout(copiedTimer);
      copiedTimer = window.setTimeout(() => {
        paintCopy(false);
      }, 1600);
    });
  });
  dismissButton.addEventListener("click", () => {
    window.clearTimeout(copiedTimer);
    hideReveal();
  });

  // Create form: one grouped card with the name, the scopes, the expiry and the
  // private-key promise together.
  const form = element("section", "api-key-create api-key-form");
  const formHead = element("header", "api-key-form-head");
  formHead.append(
    element("h3", "api-key-section-title api-key-form-title", "Create a key"),
    element(
      "p",
      "api-key-form-note",
      "Give the key a name, pick only the scopes the tool needs, and choose when it ends.",
    ),
  );
  form.append(formHead);

  const formGrid = element("div", "api-key-form-grid");
  const nameField = textField({
    label: "Key name",
    placeholder: "For example: Claude Desktop",
  });
  nameField.element.classList.add("api-key-field", "api-key-field-name");
  formGrid.append(nameField.element);

  const scopesRow = element("div", "api-key-field api-key-field-scopes");
  scopesRow.append(element("p", "api-key-field-label", "Scopes"));
  const scopeChecks = new Map<string, HTMLButtonElement>();
  const scopeList = element("div", "api-key-scopes");
  for (const scope of SCOPES) {
    const check = checkMark({
      label: `${scope.label}: ${scope.note}`,
      checked: scope.id === "shelf:read",
      onChange: () => undefined,
    });
    scopeChecks.set(scope.id, check);
    const row = element("div", "api-key-scope");
    const words = element("span", "api-key-scope-words");
    words.append(
      element("span", "api-key-scope-name", scope.label),
      element("span", "api-key-scope-note", scope.note),
    );
    row.append(check, words);
    scopeList.append(row);
  }
  scopesRow.append(scopeList);
  formGrid.append(scopesRow);

  // A reader account cannot hold books:publish, so that mark is off and
  // disabled. The Worker checks the same rule on the server.
  void authMe()
    .then((me) => {
      if (me.signed_in && me.role === "reader") {
        const publish = scopeChecks.get("books:publish");
        if (publish) {
          publish.disabled = true;
          publish.setAttribute("aria-disabled", "true");
          publish.title = "Only a publisher or admin account can publish books.";
        }
      }
    })
    .catch(() => undefined);

  const expiryRow = element("div", "api-key-field api-key-field-expiry");
  expiryRow.append(element("p", "api-key-field-label", "Expiry (required)"));
  const chipsHost = element("div", "api-key-expiry-chips");
  const customDate = textField({
    label: "Custom end date (YYYY-MM-DD)",
    placeholder: "2030-12-31",
  });
  customDate.element.classList.add("api-key-custom-date");
  customDate.element.hidden = true;
  let chosenDays: number | null = 7;
  let customChosen = false;
  const presetChips: { days: number | null; chip: HTMLButtonElement }[] = [];
  const paintExpiry = () => {
    for (const item of presetChips) {
      const pressed = item.days === null ? customChosen : !customChosen && item.days === chosenDays;
      item.chip.setAttribute("aria-pressed", String(pressed));
    }
    customDate.element.hidden = !customChosen;
  };
  for (const days of EXPIRY_DAYS) {
    const chip = choiceChip(days === 1 ? "1 day" : `${days} days`, () => {
      customChosen = false;
      chosenDays = days;
      paintExpiry();
    });
    presetChips.push({ days, chip });
    chipsHost.append(chip);
  }
  const customChip = choiceChip("Custom date", () => {
    customChosen = true;
    chosenDays = null;
    paintExpiry();
    customDate.input.focus();
  });
  presetChips.push({ days: null, chip: customChip });
  chipsHost.append(customChip);
  expiryRow.append(chipsHost, customDate.element);
  formGrid.append(expiryRow);
  paintExpiry();
  form.append(formGrid);

  const confirmRow = element("div", "api-key-confirm");
  let confirmed = false;
  const confirm = checkMark({
    label: "I understand the full key is shown once and cannot be recovered",
    checked: false,
    onChange: (value) => {
      confirmed = value;
      createButton.disabled = !confirmed;
    },
  });
  confirmRow.append(
    confirm,
    element(
      "span",
      "api-key-confirm-text",
      "I understand this key is shown once. I will keep it private and out of public code.",
    ),
  );
  form.append(confirmRow);

  const formActions = element("div", "api-key-form-actions");
  const createButton = button("Create key", { tone: "primary" });
  createButton.disabled = true;
  formActions.append(createButton);
  form.append(formActions);

  createButton.addEventListener("click", () => {
    const name = nameField.input.value.trim();
    if (!name) {
      say("Give the key a name.", "error");
      nameField.input.focus();
      return;
    }
    const scopes: string[] = [];
    for (const [id, check] of scopeChecks) {
      if (check.getAttribute("aria-checked") === "true" && !check.disabled) {
        scopes.push(id);
      }
    }
    if (scopes.length === 0) {
      say("Choose at least one scope.", "error");
      return;
    }
    if (!confirmed) {
      say("Confirm that you will keep the key private.", "error");
      return;
    }
    let expiry: { expiry_days?: number; expires_at?: string };
    if (customChosen) {
      const date = customDate.input.value.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
        say("Enter the custom end date as YYYY-MM-DD.", "error");
        customDate.input.focus();
        return;
      }
      expiry = { expires_at: date };
    } else {
      expiry = { expiry_days: chosenDays ?? 7 };
    }
    say("");
    createButton.disabled = true;
    void createApiKey({ name, confirmed: true, scopes, ...expiry })
      .then(async (made) => {
        nameField.input.value = "";
        confirm.setAttribute("aria-checked", "false");
        confirmed = false;
        createButton.disabled = true;
        customDate.input.value = "";
        showReveal(made.api_key, made.warning);
        say("API key created. Copy it now.", "ok");
        await refresh();
      })
      .catch((error: unknown) => {
        createButton.disabled = !confirmed;
        say(sentenceOf(error), "error");
      });
  });

  panel.append(form, reveal, message);

  // The list of keys and its actions.
  const listSection = element("section", "api-key-list-section");
  const listHead = element("div", "api-key-list-head");
  listHead.append(element("h3", "api-key-section-title api-key-form-title", "Your keys"));
  const revokeAllButton = button("Revoke all keys", { tone: "danger" });
  revokeAllButton.disabled = true;
  revokeAllButton.addEventListener("click", () => {
    void (async () => {
      const yes = await confirmDialog({
        title: "Revoke all API keys?",
        text: "Every active key of this account stops working on its next request. This cannot be undone.",
        confirm: "Revoke all",
        danger: true,
      });
      if (!yes) {
        return;
      }
      revokeAllButton.disabled = true;
      try {
        const count = await revokeAllApiKeys();
        say(
          count === 0
            ? "There were no active keys to revoke."
            : `Revoked ${String(count)} ${count === 1 ? "key" : "keys"}.`,
          "ok",
        );
        await refresh();
      } catch (error) {
        revokeAllButton.disabled = false;
        say(sentenceOf(error), "error");
      }
    })();
  });
  listHead.append(revokeAllButton);
  const listHost = element("div", "api-key-list");
  listSection.append(listHead, listHost);
  panel.append(listSection);

  const rowFor = (key: ApiKeyRow): HTMLElement => {
    const row = element("article", "api-key-row");
    const top = element("div", "api-key-row-top");
    const title = element("div", "api-key-row-title");
    title.append(element("span", "api-key-name", key.name || "Unnamed key"));
    const status = keyStatusCode(key);
    const pill = element("span", "api-key-status", keyStatusLabel(key));
    pill.dataset.status = status;
    title.append(pill);
    top.append(title);

    const prefix = element("code", "api-key-prefix", maskKeyPrefix(key.key_prefix));
    prefix.setAttribute("aria-label", `Key prefix ${maskKeyPrefix(key.key_prefix)}`);
    top.append(prefix);

    const scopes = element("div", "api-key-scope-tags");
    if (key.scopes.length === 0) {
      scopes.append(element("span", "api-key-scope-tag", "No scopes"));
    } else {
      for (const scope of key.scopes) {
        scopes.append(element("span", "api-key-scope-tag", scope));
      }
    }

    const facts = element("dl", "api-key-facts");
    const fact = (label: string, value: string) => {
      const wrap = element("div", "api-key-fact");
      wrap.append(element("dt", undefined, label), element("dd", undefined, value));
      facts.append(wrap);
    };
    fact("Created", when(key.created_at));
    fact("Expires", when(key.expires_at));
    fact("Last used", when(key.last_used_at));

    row.append(top, scopes, facts);
    if (key.status === "revoked") {
      row.append(
        element(
          "p",
          "api-key-note",
          `Revoked: ${when(key.revoked_at)}${key.revoked_reason ? ` (${key.revoked_reason})` : ""}`,
        ),
      );
    } else if (key.rotated_at) {
      row.append(
        element(
          "p",
          "api-key-note",
          `Rotated: ${when(key.rotated_at)}. This old key ends no later than 24 hours after rotation.`,
        ),
      );
    }

    if (key.status !== "revoked") {
      const actions = element("div", "api-key-actions");
      const rotate = button("Rotate", { tone: "plain" });
      rotate.addEventListener("click", () => {
        void (async () => {
          const answer = await askText({
            title: "Rotate API key",
            text: "Lumcroft makes a new key now. The old key keeps working for up to 24 hours, then stops. Choose the expiry of the new key in days: 1, 7, 30, 90 or 365.",
            label: "Expiry days",
            value: "30",
            confirm: "Rotate key",
          });
          if (answer === null) {
            return;
          }
          const days = Number(answer.trim());
          if (!EXPIRY_DAYS.includes(days)) {
            say("Choose 1, 7, 30, 90 or 365 days for the new key.", "error");
            return;
          }
          rotate.disabled = true;
          try {
            const made = await rotateApiKey(key.id, { expiry_days: days });
            showReveal(made.api_key, made.warning);
            say("Key rotated. Copy the new key now.", "ok");
            await refresh();
          } catch (error) {
            rotate.disabled = false;
            say(sentenceOf(error), "error");
          }
        })();
      });

      const revoke = button("Revoke", { tone: "danger" });
      revoke.addEventListener("click", () => {
        void (async () => {
          const yes = await confirmDialog({
            title: "Revoke this API key?",
            text: `"${key.name || "Unnamed key"}" stops working on its next request. This cannot be undone.`,
            confirm: "Revoke key",
            danger: true,
          });
          if (!yes) {
            return;
          }
          revoke.disabled = true;
          try {
            await revokeApiKey(key.id);
            say("API key revoked.", "ok");
            await refresh();
          } catch (error) {
            revoke.disabled = false;
            say(sentenceOf(error), "error");
          }
        })();
      });

      actions.append(rotate, revoke);
      if (status === "active") {
        const exposed = button("This key is exposed", { tone: "danger" });
        exposed.addEventListener("click", () => {
          void (async () => {
            const yes = await confirmDialog({
              title: "This key is exposed?",
              text: "If the key was posted, shared or committed by mistake, revoke it now. It stops working on the next request. Make a new key for the tool that needs one.",
              confirm: "Revoke exposed key",
              danger: true,
            });
            if (!yes) {
              return;
            }
            exposed.disabled = true;
            try {
              await exposeApiKey(key.id);
              say("The exposed key is revoked. Make a new key for the tool that needs one.", "ok");
              await refresh();
            } catch (error) {
              exposed.disabled = false;
              say(sentenceOf(error), "error");
            }
          })();
        });
        actions.append(exposed);
      }
      row.append(actions);
    }
    return row;
  };

  const render = (keys: ApiKeyRow[]) => {
    const shown = keys.filter((key) => key.status !== "revoked");
    if (shown.length === 0) {
      listHost.replaceChildren(
        element("p", "api-key-empty", "No API keys yet. Create one above when a tool needs access to your shelf."),
      );
      revokeAllButton.disabled = true;
      return;
    }
    listHost.replaceChildren(...shown.map(rowFor));
    revokeAllButton.disabled = !shown.some((key) => keyStatusCode(key) === "active");
  };

  let refreshTicket = 0;
  async function refresh(): Promise<void> {
    refreshTicket += 1;
    const ticket = refreshTicket;
    try {
      const keys = await listApiKeys();
      if (ticket === refreshTicket) {
        render(keys);
      }
    } catch (error) {
      if (ticket === refreshTicket) {
        say(sentenceOf(error), "error");
      }
    }
  }

  listHost.append(element("p", "api-key-empty", "Loading your API keys…"));
  void refresh();

  return panel;
}
