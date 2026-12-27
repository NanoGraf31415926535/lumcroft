// Settings: the API keys card.
//
// Every key belongs to the signed in account. The full key is shown once, in
// the answer to create or rotate, and never in the list. All controls are the
// app's own buttons, fields and marks, so no native checkbox or picker shows.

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
import { element } from "./mod";

const EXPIRY_DAYS = [1, 7, 30, 90, 365];
const SCOPES = [
  { id: "shelf:read", label: "shelf:read", note: "Read your shelf and its books." },
  { id: "shelf:write", label: "shelf:write", note: "Add books to your shelf and remove them." },
  { id: "books:publish", label: "books:publish", note: "Publish and unpublish your own books." },
];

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

function statusLabel(key: ApiKeyRow): string {
  if (key.status === "revoked") {
    return key.revoked_reason === "exposed" ? "Revoked · exposed" : "Revoked";
  }
  return key.status === "expired" ? "Expired" : "Active";
}

/// The API keys card for the Settings page.
export function apiKeysSection(): HTMLElement {
  const panel = element("section", "card-panel is-wide api-keys-panel");
  panel.append(element("h2", undefined, "API keys"));
  panel.append(
    element(
      "p",
      "subtle api-keys-intro",
      "API keys let other tools read your shelf, change it, or publish your books. A key starts with lum_live_ and is shown once. Lumcroft keeps only a hash, so copy it when it is made. Keep keys out of public code and never put one in a shared repository.",
    ),
  );

  const message = element("p", "account-error api-keys-message");
  message.setAttribute("role", "status");
  message.hidden = true;
  const say = (text: string, tone: "ok" | "error" = "error") => {
    message.textContent = text;
    message.dataset.tone = tone;
    message.setAttribute("role", tone === "error" ? "alert" : "status");
    message.hidden = !text;
  };

  // The full key, shown once after a create or a rotate.
  const reveal = element("div", "api-key-reveal");
  reveal.hidden = true;
  const revealTitle = element("p", "api-key-reveal-title", "Your new API key");
  const revealNote = element("p", "api-key-reveal-note");
  const revealCode = element("code", "api-key-reveal-value");
  const revealRow = element("div", "api-key-reveal-row");
  const copyButton = button("Copy key", { tone: "primary" });
  const dismissButton = button("I have copied it", { tone: "quiet" });
  revealRow.append(copyButton, dismissButton);
  reveal.append(revealTitle, revealNote, revealCode, revealRow);

  const showReveal = (key: string, warning: string) => {
    revealCode.textContent = key;
    revealNote.textContent =
      warning || "Copy this key now. It is shown once and cannot be shown again.";
    reveal.hidden = false;
    copyButton.textContent = "Copy key";
    reveal.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  copyButton.addEventListener("click", () => {
    const key = revealCode.textContent ?? "";
    if (!key) {
      return;
    }
    const done = () => {
      copyButton.textContent = "Copied";
      window.setTimeout(() => {
        copyButton.textContent = "Copy key";
      }, 1600);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(key).then(done, () => {
        revealCode.focus();
      });
    } else {
      revealCode.focus();
    }
  });
  dismissButton.addEventListener("click", () => {
    revealCode.textContent = "";
    reveal.hidden = true;
  });
  if (!revealCode.hasAttribute("tabindex")) {
    revealCode.tabIndex = 0;
  }

  // Create form.
  const form = element("div", "api-key-form");
  form.append(element("h3", "api-key-form-title", "Create a key"));
  const nameField = textField({
    label: "Key name",
    placeholder: "For example: Claude Desktop",
  });
  form.append(nameField.element);

  const scopesRow = element("div", "api-key-field");
  scopesRow.append(element("p", "api-key-field-label", "Scopes"));
  const scopeChecks = new Map<string, HTMLButtonElement>();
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
    scopesRow.append(row);
  }
  form.append(scopesRow);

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

  const expiryRow = element("div", "api-key-field");
  expiryRow.append(element("p", "api-key-field-label", "Expiry (required)"));
  const chipsHost = element("div", "api-key-expiry-chips");
  const customDate = textField({
    label: "Custom end date (YYYY-MM-DD)",
    placeholder: "2030-12-31",
  });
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
  form.append(expiryRow);
  paintExpiry();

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

  const createButton = button("Create key", { tone: "primary" });
  createButton.disabled = true;
  form.append(createButton);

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
  const listHead = element("div", "api-key-list-head");
  listHead.append(element("h3", "api-key-form-title", "Your keys"));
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
        say(count === 0 ? "There were no active keys to revoke." : `Revoked ${String(count)} ${count === 1 ? "key" : "keys"}.`, "ok");
        await refresh();
      } catch (error) {
        revokeAllButton.disabled = false;
        say(sentenceOf(error), "error");
      }
    })();
  });
  listHead.append(revokeAllButton);
  const listHost = element("div", "api-key-list");
  panel.append(listHead, listHost);

  const rowFor = (key: ApiKeyRow): HTMLElement => {
    const row = element("article", "api-key-row");
    const top = element("div", "api-key-row-top");
    const title = element("div", "api-key-row-title");
    title.append(element("span", "api-key-name", key.name || "Unnamed key"));
    const pill = element("span", "api-key-status", statusLabel(key));
    pill.dataset.status = key.status;
    if (key.revoked_reason === "exposed") {
      pill.dataset.status = "exposed";
    }
    title.append(pill);
    top.append(title);

    const prefix = element("p", "mono api-key-prefix", key.key_prefix);
    const meta = element("div", "api-key-meta");
    meta.append(
      element("span", "api-key-meta-item", `Scopes: ${key.scopes.join(", ") || "none"}`),
      element("span", "api-key-meta-item", `Expires: ${when(key.expires_at)}`),
      element("span", "api-key-meta-item", `Last used: ${when(key.last_used_at)}`),
    );
    if (key.status === "revoked") {
      meta.append(
        element(
          "span",
          "api-key-meta-item",
          `Revoked: ${when(key.revoked_at)}${key.revoked_reason ? ` (${key.revoked_reason})` : ""}`,
        ),
      );
    } else if (key.rotated_at) {
      meta.append(
        element(
          "span",
          "api-key-meta-item",
          `Rotated: ${when(key.rotated_at)}. This old key ends no later than 24 hours after rotation.`,
        ),
      );
    }
    row.append(top, prefix, meta);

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

      const revoke = button("Revoke", { tone: "plain" });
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
      if (key.status === "active") {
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
    if (keys.length === 0) {
      listHost.replaceChildren(
        element("p", "api-key-empty", "No API keys yet. Create one above when a tool needs access to your shelf."),
      );
      revokeAllButton.disabled = true;
      return;
    }
    listHost.replaceChildren(...keys.map(rowFor));
    revokeAllButton.disabled = !keys.some((key) => key.status !== "revoked");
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
