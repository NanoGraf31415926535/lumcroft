import type { ApiKeyRow } from "../account/api-keys";
import type { AppApi } from "../app-api";
import { el, clear } from "../dom";
import type { Shell } from "../shell";
import { toast } from "../components/toast";
import { copyToClipboard } from "../share";
import { keyStatusCode, keyStatusLabel, maskApiKey, maskKeyPrefix } from "../api-key-view";

export const API_SCOPES = [
  { id: "library:read", label: "Read library", desc: "See shelves, books and reading progress." },
  { id: "library:write", label: "Change library", desc: "Add, remove and update shelves and books." },
  { id: "account:read", label: "Read account", desc: "See profile and account settings." },
] as const;

const EXPIRY_OPTIONS = [
  { id: "30d", label: "In 30 days", days: 30 },
  { id: "90d", label: "In 90 days", days: 90 },
  { id: "1y", label: "In 1 year", days: 365 },
  { id: "never", label: "Never expires", days: 0 },
] as const;

let keyStylesRequested = false;

function loadKeyStyles(): void {
  if (keyStylesRequested) return;
  keyStylesRequested = true;
  void import("../api-keys.css").catch(() => {
    keyStylesRequested = false;
  });
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function formatRelative(value: string | null | undefined): string {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Never";
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "Just now";
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return formatDate(value);
}

async function copySecret(value: string): Promise<boolean> {
  const api = (window as unknown as { __lumcroft_api?: AppApi }).__lumcroft_api;
  try {
    if (api?.writeClipboard) {
      const ok = await api.writeClipboard(value);
      if (ok !== false) return true;
    }
  } catch {
    // Fall through to the web clipboard helper.
  }
  try {
    return await copyToClipboard(value);
  } catch {
    return false;
  }
}

export function apiKeysSection(
  shell: Shell,
  opts: {
    listKeys: () => Promise<ApiKeyRow[]>;
    createKey: (body: { name: string; scopes: string[]; expires_at: string | null }) => Promise<{
      key: string;
      record: ApiKeyRow;
    }>;
    revokeKey: (id: string) => Promise<void>;
  },
): HTMLElement {
  loadKeyStyles();

  let rows: ApiKeyRow[] = [];
  let loading = true;
  let loadError = "";
  let creating = false;
  let createError = "";
  let nameValue = "";
  let expiryValue: string = EXPIRY_OPTIONS[1].id;
  let scopesValue: string[] = ["library:read"];
  let reveal: { name: string; key: string; shown: boolean; copyLabel: string; error: string } | null = null;
  let pendingRevoke: ApiKeyRow | null = null;
  let revokingId = "";

  const panel = el("section", "api-keys-panel");

  function scopesLabel(scopes: string[]): string {
    if (!scopes.length) return "No scopes";
    return scopes.join(", ");
  }

  async function refresh(): Promise<void> {
    loading = true;
    loadError = "";
    render();
    try {
      const next = await opts.listKeys();
      rows = next.filter((row) => !row.revoked_at);
    } catch (error) {
      loadError = error instanceof Error ? error.message : "Could not load API keys.";
    } finally {
      loading = false;
      render();
    }
  }

  function openCreate(): void {
    if (creating) return;
    creating = true;
    createError = "";
    nameValue = "";
    expiryValue = EXPIRY_OPTIONS[1].id;
    scopesValue = ["library:read"];
    render();
    const input = panel.querySelector<HTMLInputElement>(".api-key-input");
    input?.focus();
  }

  function closeCreate(): void {
    if (creating) return;
    // no-op: form stays open until created
  }

  async function submitCreate(): Promise<void> {
    if (creating) return;
    const name = nameValue.trim();
    if (!name) {
      createError = "Give the key a name first.";
      render();
      return;
    }
    if (!scopesValue.length) {
      createError = "Pick at least one scope.";
      render();
      return;
    }
    const option = EXPIRY_OPTIONS.find((item) => item.id === expiryValue) ?? EXPIRY_OPTIONS[1];
    const expiresAt = option.days > 0 ? new Date(Date.now() + option.days * 86_400_000).toISOString() : null;
    creating = true;
    createError = "";
    render();
    try {
      const result = await opts.createKey({ name, scopes: scopesValue, expires_at: expiresAt });
      reveal = { name: result.record.name, key: result.key, shown: true, copyLabel: "Copy", error: "" };
      rows = [result.record, ...rows];
      creating = false;
      render();
      toast(shell, "API key created");
    } catch (error) {
      createError = error instanceof Error ? error.message : "Could not create the key.";
      creating = false;
      render();
    }
  }

  async function confirmRevoke(): Promise<void> {
    const row = pendingRevoke;
    if (!row || revokingId) return;
    revokingId = row.id;
    render();
    try {
      await opts.revokeKey(row.id);
      rows = rows.filter((item) => item.id !== row.id);
      if (reveal && reveal.name === row.name) reveal = null;
      pendingRevoke = null;
      toast(shell, "API key revoked");
      try {
        const next = await opts.listKeys();
        rows = next.filter((item) => !item.revoked_at);
      } catch {
        // Keep the optimistic removal when the refresh is unavailable.
      }
    } catch (error) {
      pendingRevoke = null;
      toast(shell, error instanceof Error ? error.message : "Could not revoke the key.");
    } finally {
      revokingId = "";
      render();
    }
  }

  function renderCreateForm(): HTMLElement {
    const form = el("form", "api-key-form");
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void submitCreate();
    });

    const head = el("div", "api-key-form-head");
    head.append(
      el("h4", "api-key-form-title", "Create a key"),
      el("p", "api-key-form-sub", "Pick a name, scope and expiry. The full key is shown once after creation."),
    );

    const nameField = el("div", "api-key-field");
    const nameLabel = el("label", "", "Key name");
    nameLabel.htmlFor = "api-key-name";
    const nameInput = el("input", "api-key-input") as HTMLInputElement;
    nameInput.id = "api-key-name";
    nameInput.type = "text";
    nameInput.autocomplete = "off";
    nameInput.maxLength = 80;
    nameInput.placeholder = "For example: sync script";
    nameInput.value = nameValue;
    nameInput.addEventListener("input", () => {
      nameValue = nameInput.value;
    });
    nameField.append(nameLabel, nameInput);

    const expiryField = el("div", "api-key-field");
    const expiryLabel = el("label", "", "Expires");
    expiryLabel.htmlFor = "api-key-expiry";
    const selectWrap = el("div", "api-key-select-wrap");
    const select = el("select", "api-key-select") as HTMLSelectElement;
    select.id = "api-key-expiry";
    select.value = expiryValue;
    for (const option of EXPIRY_OPTIONS) {
      const opt = document.createElement("option");
      opt.value = option.id;
      opt.textContent = option.label;
      select.append(opt);
    }
    select.addEventListener("change", () => {
      expiryValue = select.value;
    });
    selectWrap.append(select);
    expiryField.append(expiryLabel, selectWrap);

    const scopesField = el("fieldset", "api-key-checks");
    const legend = document.createElement("legend");
    legend.className = "api-key-field-label";
    legend.textContent = "Scopes";
    scopesField.append(legend);
    for (const scope of API_SCOPES) {
      const label = el("label", "api-key-check");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = scope.id;
      box.checked = scopesValue.includes(scope.id);
      box.addEventListener("change", () => {
        if (box.checked) {
          if (!scopesValue.includes(scope.id)) scopesValue = [...scopesValue, scope.id];
        } else {
          scopesValue = scopesValue.filter((item) => item !== scope.id);
        }
      });
      const text = el("span", "api-key-check-text");
      text.append(
        el("span", "api-key-check-label", scope.label),
        el("span", "api-key-check-desc", scope.desc),
      );
      label.append(box, text);
      scopesField.append(label);
    }

    const actions = el("div", "api-key-form-actions");
    const submit = el("button", "api-key-btn api-key-btn-primary", creating ? "Creating..." : "Create key") as HTMLButtonElement;
    submit.type = "submit";
    submit.disabled = creating;
    const cancel = el("button", "api-key-btn", "Cancel") as HTMLButtonElement;
    cancel.type = "button";
    cancel.disabled = creating;
    cancel.addEventListener("click", () => {
      creating = false;
      createError = "";
      render();
    });
    actions.append(submit, cancel);

    form.append(head, nameField, expiryField, scopesField, actions);
    if (createError) {
      const error = el("p", "api-key-form-error", createError);
      error.setAttribute("role", "alert");
      form.append(error);
    }
    return form;
  }

  function renderReveal(): HTMLElement {
    const box = el("div", "api-key-reveal");
    box.setAttribute("role", "status");
    const title = el("p", "api-key-reveal-title", `${reveal?.name ?? "API key"} is ready`);
    const keyLine = el("code", "api-key-reveal-key", reveal ? (reveal.shown ? reveal.key : maskApiKey(reveal.key)) : "");
    keyLine.setAttribute("aria-label", reveal?.shown ? "Full API key" : "Masked API key");
    const note = el("p", "api-key-reveal-note", "Copy it now. This is the only time the full key is shown.");
    const actions = el("div", "api-key-actions");
    const toggle = el("button", "api-key-btn", reveal?.shown ? "Hide" : "Show") as HTMLButtonElement;
    toggle.type = "button";
    toggle.addEventListener("click", () => {
      if (!reveal) return;
      reveal.shown = !reveal.shown;
      render();
    });
    const copy = el("button", "api-key-btn api-key-btn-primary", reveal?.copyLabel ?? "Copy") as HTMLButtonElement;
    copy.type = "button";
    copy.addEventListener("click", async () => {
      if (!reveal) return;
      const ok = await copySecret(reveal.key);
      reveal.copyLabel = ok ? "Copied" : "Copy failed";
      reveal.error = ok ? "" : "Copy failed. Select the key and copy it manually.";
      render();
    });
    actions.append(toggle, copy);
    box.append(title, keyLine, note, actions);
    if (reveal?.error) {
      const error = el("p", "api-key-reveal-error", reveal.error);
      error.setAttribute("role", "alert");
      box.append(error);
    }
    return box;
  }

  function renderRow(row: ApiKeyRow): HTMLElement {
    const status = keyStatusCode(row.expires_at);
    const item = el("article", `api-key-row${status === "expired" ? " is-expired" : ""}`);
    const top = el("div", "api-key-row-top");
    top.append(
      el("span", "api-key-name", row.name || "Unnamed key"),
      el("span", `api-key-status is-${status}`, keyStatusLabel(status)),
    );
    const prefix = el("code", "api-key-prefix", maskKeyPrefix(row.key_prefix));
    const meta = el("dl", "api-key-meta");
    const addMeta = (label: string, value: string) => {
      const item = el("div", "api-key-meta-item");
      item.append(el("dt", "", label), el("dd", "", value));
      meta.append(item);
    };
    addMeta("Scopes", scopesLabel(row.scopes));
    addMeta("Created", formatDate(row.created_at));
    addMeta("Expires", row.expires_at ? formatDate(row.expires_at) : "Never");
    addMeta("Last used", formatRelative(row.last_used_at));
    const actions = el("div", "api-key-actions");
    const revoke = el("button", "api-key-btn api-key-btn-danger", revokingId === row.id ? "Revoking..." : "Revoke") as HTMLButtonElement;
    revoke.type = "button";
    revoke.disabled = Boolean(revokingId);
    revoke.addEventListener("click", () => {
      pendingRevoke = row;
      render();
    });
    actions.append(revoke);
    item.append(top, prefix, meta, actions);
    return item;
  }

  function renderConfirm(): HTMLElement | null {
    if (!pendingRevoke) return null;
    const backdrop = el("div", "api-key-confirm-backdrop");
    const box = el("div", "api-key-confirm");
    box.setAttribute("role", "alertdialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-labelledby", "api-key-confirm-title");
    const title = el("h4", "api-key-confirm-title", "Revoke this API key?");
    title.id = "api-key-confirm-title";
    const text = el(
      "p",
      "api-key-confirm-text",
      `${pendingRevoke.name || "This key"} will stop working immediately. This cannot be undone.`,
    );
    const actions = el("div", "api-key-confirm-actions");
    const cancel = el("button", "api-key-btn", "Cancel") as HTMLButtonElement;
    cancel.type = "button";
    cancel.disabled = Boolean(revokingId);
    cancel.addEventListener("click", () => {
      pendingRevoke = null;
      render();
    });
    const confirm = el(
      "button",
      "api-key-btn api-key-btn-danger",
      revokingId ? "Revoking..." : "Revoke key",
    ) as HTMLButtonElement;
    confirm.type = "button";
    confirm.disabled = Boolean(revokingId);
    confirm.addEventListener("click", () => void confirmRevoke());
    actions.append(cancel, confirm);
    box.append(title, text, actions);
    backdrop.append(box);
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop && !revokingId) {
        pendingRevoke = null;
        render();
      }
    });
    return backdrop;
  }

  function render(): void {
    clear(panel);
    const focused = document.activeElement as HTMLElement | null;
    const focusClass = focused && panel.contains(focused) ? focused.className : "";
    const focusId = focused && panel.contains(focused) ? focused.id : "";

    const head = el("div", "api-keys-head");
    head.append(
      el("h3", "api-keys-title", "API keys"),
      el(
        "p",
        "api-keys-lede",
        "Use API keys to let scripts and apps read your Lumcroft library without sharing your password.",
      ),
    );

    const list = el("div", "api-keys-list");
    if (loading) {
      list.append(el("p", "api-key-empty", "Loading API keys..."));
    } else if (loadError) {
      const error = el("p", "api-key-empty", loadError);
      error.setAttribute("role", "alert");
      list.append(error);
    } else {
      const shown = rows.filter((row) => !row.revoked_at);
      if (!shown.length) {
        list.append(el("p", "api-key-empty", "No API keys yet."));
      } else {
        for (const row of shown) list.append(renderRow(row));
      }
    }

    const createActions = el("div", "api-key-form-actions");
    if (!creating) {
      const create = el("button", "api-key-btn api-key-btn-primary", "Create key") as HTMLButtonElement;
      create.type = "button";
      create.addEventListener("click", openCreate);
      createActions.append(create);
    }

    panel.append(head);
    if (reveal) panel.append(renderReveal());
    panel.append(list);
    if (creating) panel.append(renderCreateForm());
    else panel.append(createActions);

    const confirm = renderConfirm();
    if (confirm) panel.append(confirm);

    if (focusId) {
      panel.querySelector<HTMLElement>(`#${focusId}`)?.focus();
    } else if (focusClass) {
      const target = panel.querySelector<HTMLElement>(`.${focusClass.split(" ")[0]}`);
      target?.focus();
    }
  }

  render();
  void refresh();
  void closeCreate;
  return panel;
}
