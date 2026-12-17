// Share codes, share links and the in-app share sheet.
//
// A published Pagefold book has one short code. The share link is
// `<origin>/b/<CODE>`; the same link works signed out and on a phone. The
// share sheet stays inside the app: no browser prompt and no native popup.

import { icon, ICON_SIZE } from "./icons";
import { PublisherApiError, publisherCatalogFromCode } from "./publisher-api";
import { copyToClipboard, messageOf } from "./share";
import type { CatalogBook } from "./types";

/// The code alphabet has no 0, O, 1, I or L, so a code is easy to read aloud.
export const SHARE_CODE_PATTERN = /^[A-HJ-KM-NP-Z2-9]{6}$/;

/// Clean what a person typed: lowercase is fine, spaces and hyphens are fine.
export function normalizeShareCode(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "");
}

/// The code in a `/b/<CODE>` path, or null when the path is not a share link.
/// An empty string means `/b/` with no code.
export function shareCodeFromPath(pathname: string): string | null {
  const match = /^\/b(?:\/(.*?))?\/?$/.exec(String(pathname ?? ""));
  if (!match) {
    return null;
  }
  try {
    return normalizeShareCode(decodeURIComponent(match[1] ?? ""));
  } catch {
    return "";
  }
}

export function shareUrlForCode(code: string, origin?: string): string {
  const base =
    origin ??
    (typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "https://pagefold-23p.pages.dev");
  return `${base.replace(/\/+$/, "")}/b/${normalizeShareCode(code)}`;
}

export interface ShareBookInfo {
  title: string;
  author?: string | null;
  code: string;
}

/// One short line ready to paste into a message or an email.
export function sharePasteText(
  book: { title: string; author?: string | null },
  url: string,
): string {
  const title = book.title.trim() || "A book";
  const author = (book.author ?? "").trim();
  return author
    ? `Read "${title}" by ${author} on Pagefold: ${url}`
    : `Read "${title}" on Pagefold: ${url}`;
}

/// Resolve a share code to a published Pagefold book. Unknown and unpublished
/// codes throw PublisherApiError with status 404.
export async function resolveShareCode(code: string): Promise<CatalogBook> {
  const clean = normalizeShareCode(code);
  if (!SHARE_CODE_PATTERN.test(clean)) {
    throw new PublisherApiError(404, "That share code was not found.");
  }
  return await publisherCatalogFromCode(clean);
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${String(idCounter)}`;
}

function buttonLabel(button: HTMLButtonElement, iconName: "copy" | "check", label: string): void {
  button.replaceChildren(icon(iconName, { size: ICON_SIZE.inline }), document.createTextNode(label));
}

/// Open the small in-app share sheet for one published book.
export function openShareSheet(book: ShareBookInfo): void {
  const code = normalizeShareCode(book.code);
  if (!SHARE_CODE_PATTERN.test(code)) {
    return;
  }
  document.querySelector(".share-scrim")?.remove();
  const previous = document.activeElement as HTMLElement | null;
  const url = shareUrlForCode(code);
  const paste = sharePasteText(book, url);

  const scrim = element("div", "ctl-scrim share-scrim");
  const dialog = element("div", "ctl-dialog share-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  const titleId = nextId("share-title");
  dialog.setAttribute("aria-labelledby", titleId);

  const title = element("h2", "ctl-dialog-title", "Share this book");
  title.id = titleId;
  const note = element(
    "p",
    "ctl-dialog-text",
    "Anyone with the link or the code can open this book page. No purchase is needed to share it.",
  );
  dialog.append(title, note);

  const status = element("p", "share-status", "");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const setStatus = (text: string, isProblem = false) => {
    status.textContent = text;
    status.classList.toggle("is-problem", isProblem);
  };

  const makeRow = (
    labelText: string,
    value: string,
    copyLabel: string,
    fieldKind: "input" | "textarea",
  ): { row: HTMLElement; field: HTMLInputElement | HTMLTextAreaElement; button: HTMLButtonElement } => {
    const row = element("div", "share-row");
    const fieldId = nextId("share-field");
    const label = element("label", "share-label", labelText);
    label.htmlFor = fieldId;
    const field =
      fieldKind === "input"
        ? element("input", "share-field")
        : element("textarea", "share-field share-paste");
    field.id = fieldId;
    field.readOnly = true;
    field.value = value;
    if (fieldKind === "input") {
      (field as HTMLInputElement).type = "text";
      (field as HTMLInputElement).spellcheck = false;
    } else {
      (field as HTMLTextAreaElement).rows = 2;
    }
    const button = element("button", "ctl-button share-copy");
    button.type = "button";
    buttonLabel(button, "copy", copyLabel);
    button.addEventListener("click", () => {
      void copyValue(value, field, button, copyLabel, `${labelText} copied.`);
    });
    row.append(label, field, button);
    return { row, field, button };
  };

  const copyValue = async (
    value: string,
    field: HTMLInputElement | HTMLTextAreaElement,
    button: HTMLButtonElement,
    label: string,
    doneText: string,
  ): Promise<void> => {
    const copied = await copyToClipboard(value);
    if (copied) {
      setStatus(doneText);
      buttonLabel(button, "check", "Copied");
      window.setTimeout(() => {
        if (button.isConnected) {
          buttonLabel(button, "copy", label);
        }
      }, 1600);
      return;
    }
    // The clipboard is blocked (some iPhone Safari settings and private
    // windows). Select the text so the person can copy it by hand.
    setStatus(
      "Copying is blocked in this browser. The text is selected: press and hold it, or use the Copy command.",
      true,
    );
    field.focus();
    field.select();
    try {
      field.setSelectionRange(0, field.value.length);
    } catch {
      // Some input types do not support selection; focus is still useful.
    }
  };

  const linkRow = makeRow("Link", url, "Copy link", "input");
  const codeRow = makeRow("Share code", code, "Copy code", "input");
  codeRow.field.classList.add("share-code-value");
  const pasteRow = makeRow("Ready to paste", paste, "Copy text", "textarea");
  dialog.append(linkRow.row, codeRow.row, pasteRow.row, status);

  const actions = element("div", "ctl-dialog-actions");
  const close = element("button", "ctl-button", "Close");
  close.type = "button";
  close.dataset.tone = "primary";
  actions.append(close);
  dialog.append(actions);
  scrim.append(dialog);
  document.body.append(scrim);

  const closeSheet = () => {
    scrim.remove();
    document.removeEventListener("keydown", onKey, true);
    if (previous?.isConnected) {
      previous.focus();
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeSheet();
      return;
    }
    if (event.key === "Tab") {
      const focusable = [...dialog.querySelectorAll<HTMLElement>("button, input, textarea")].filter(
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
  close.addEventListener("click", closeSheet);
  scrim.addEventListener("pointerdown", (event) => {
    if (event.target === scrim) {
      closeSheet();
    }
  });
  document.addEventListener("keydown", onKey, true);
  window.setTimeout(() => {
    linkRow.button.focus();
  }, 0);
}

/// A small "Have a share code?" field. It checks the code and opens the book,
/// or shows a friendly message when the code is wrong or unpublished.
export function shareCodeForm(options: {
  onFound: (book: CatalogBook) => void;
  className?: string;
}): HTMLElement {
  const wrap = element("div", `share-code-form${options.className ? ` ${options.className}` : ""}`);
  const label = element("label", "share-code-label", "Have a share code?");
  const inputId = nextId("share-code");
  label.htmlFor = inputId;
  const row = element("div", "share-code-row");
  const input = element("input", "share-code-input");
  input.id = inputId;
  input.type = "text";
  input.placeholder = "e.g. PF7K2M";
  input.autocomplete = "off";
  input.autocapitalize = "characters";
  input.spellcheck = false;
  input.maxLength = 12;
  input.setAttribute("aria-label", "Share code");
  const open = element("button", "button share-code-open", "Open");
  open.type = "button";
  const status = element("p", "share-code-status", "");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  row.append(input, open);
  wrap.append(label, row, status);

  let busy = false;
  const setStatus = (text: string, isProblem = false) => {
    status.textContent = text;
    status.classList.toggle("is-problem", isProblem);
  };
  const submit = async () => {
    if (busy) {
      return;
    }
    const code = normalizeShareCode(input.value);
    if (!code) {
      setStatus("Type a share code, such as PF7K2M.", true);
      input.focus();
      return;
    }
    if (!SHARE_CODE_PATTERN.test(code)) {
      setStatus("That code was not found. Check the code and try again.", true);
      return;
    }
    busy = true;
    open.disabled = true;
    setStatus("Looking for that book…");
    try {
      const book = await resolveShareCode(code);
      if (!wrap.isConnected) {
        return;
      }
      setStatus("");
      options.onFound(book);
    } catch (error) {
      if (!wrap.isConnected) {
        return;
      }
      if (error instanceof PublisherApiError && error.status === 404) {
        setStatus("No published book has that code. Check the code and try again.", true);
      } else {
        setStatus(messageOf(error, "Pagefold cannot check that code right now."), true);
      }
    } finally {
      busy = false;
      open.disabled = false;
    }
  };
  open.addEventListener("click", () => {
    void submit();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void submit();
    }
  });
  return wrap;
}

/// The friendly panel for a wrong, unpublished or unknown `/b/<CODE>` link.
export function shareNotFoundPanel(options: {
  signedIn?: boolean;
  onFound?: (book: CatalogBook) => void;
  code?: string;
}): HTMLElement {
  const page = element("div", "page share-missing");
  page.dataset.shareMissing = "true";
  const head = element("header", "page-head");
  head.append(element("p", "section-title", "Share link"));
  page.append(head);

  const card = element("section", "share-missing-card");
  card.append(element("h1", "details-title", "Book not found"));
  card.append(
    element(
      "p",
      "share-missing-text",
      "This share link does not point to a published book. It may have been unpublished, or the code may be wrong.",
    ),
  );
  const store = element("a", "button share-store-link", "Go to the store");
  store.href = options.signedIn ? "/?page=store" : "/#store";
  card.append(store);

  const form = shareCodeForm({
    onFound:
      options.onFound ??
      ((book) => {
        const code = book.share_code;
        window.location.assign(code ? `/b/${code}` : "/?page=store");
      }),
  });
  card.append(form);
  page.append(card);
  return page;
}
