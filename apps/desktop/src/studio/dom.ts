// Small DOM helpers shared by the Author Studio sections. Text always goes
// through textContent, so a title or pen name can never become markup.

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function money(pence: number): string {
  const value = Number.isFinite(pence) ? pence : 0;
  return `£${(value / 100).toFixed(2)}`;
}

export function dateText(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export function dateTimeText(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function statusLabel(status: string): string {
  switch (status) {
    case "draft": return "Draft";
    case "pending": return "In review";
    case "approved": return "Published";
    case "unpublished": return "Unpublished";
    case "removed": return "Removed";
    case "rejected": return "Not approved";
    default: return status;
  }
}

export function validationLabel(status: string): string {
  switch (status) {
    case "passed": return "File checked";
    case "pending": return "File waits for review";
    case "failed": return "File failed checks";
    default: return status;
  }
}

export function statusClass(status: string): string {
  switch (status) {
    case "approved": return "is-good";
    case "pending": return "is-wait";
    case "rejected":
    case "failed":
    case "removed": return "is-bad";
    default: return "is-quiet";
  }
}

export function button(label: string, className = "", onClick?: () => void): HTMLButtonElement {
  const node = el("button", `studio-btn ${className}`.trim(), label);
  node.type = "button";
  if (onClick) node.addEventListener("click", onClick);
  return node;
}

export function link(label: string, href: string, className = ""): HTMLAnchorElement {
  const node = el("a", `studio-btn ${className}`.trim(), label);
  node.href = href;
  return node;
}

export function field(label: string, control: HTMLElement, note = ""): HTMLElement {
  const wrap = el("label", "studio-field");
  wrap.append(el("span", "studio-label", label), control);
  if (note) wrap.append(el("span", "studio-note", note));
  return wrap;
}

export function card(title: string, note = ""): { wrap: HTMLElement; body: HTMLElement } {
  const wrap = el("section", "studio-card");
  const head = el("header", "studio-card-head");
  head.append(el("h2", "studio-card-title", title));
  if (note) head.append(el("p", "studio-card-note", note));
  const body = el("div", "studio-card-body");
  wrap.append(head, body);
  return { wrap, body };
}

export function pill(text: string, className = ""): HTMLElement {
  return el("span", `studio-pill ${className}`.trim(), text);
}

export function emptyState(title: string, line: string, action?: HTMLElement): HTMLElement {
  const wrap = el("div", "studio-empty");
  wrap.append(el("p", "studio-empty-title", title), el("p", "studio-empty-line", line));
  if (action) wrap.append(action);
  return wrap;
}

export function loadingState(what: string): HTMLElement {
  const wrap = el("div", "studio-loading");
  wrap.setAttribute("role", "status");
  wrap.append(
    el("span", "studio-skeleton"),
    el("span", "studio-skeleton is-short"),
    el("p", "", `Loading ${what}…`),
  );
  return wrap;
}

export function errorState(message: string, onRetry: () => void): HTMLElement {
  const wrap = el("div", "studio-error");
  wrap.setAttribute("role", "alert");
  wrap.append(el("p", "studio-error-title", "Something went wrong"), el("p", "", message));
  wrap.append(button("Try again", "is-primary", onRetry));
  return wrap;
}

/// A one-line message under a form or at the top of a section.
export function messageHost(className = "studio-message"): HTMLElement {
  const node = el("p", className);
  node.hidden = true;
  return node;
}

export function say(host: HTMLElement, text: string, isError = false): void {
  host.hidden = !text;
  host.textContent = text;
  host.className = `studio-message${isError ? " is-error" : " is-good"}`;
  host.setAttribute("role", isError ? "alert" : "status");
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode(...bytes.subarray(index, index + step));
  }
  return btoa(binary);
}

export function bytesOfFile(file: File): Promise<Uint8Array> {
  return file.arrayBuffer().then((buffer) => new Uint8Array(buffer));
}

export function splitList(value: string): string[] {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

/// Parse a pounds field into whole pence, or null when it is not a price.
export function penceOfPounds(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const pence = Math.round(Number(text) * 100);
  return Number.isFinite(pence) ? pence : null;
}

export function poundsOfPence(pence: number): string {
  return (pence / 100).toFixed(2);
}
