// The failed state of the window when its web view is lost.
//
// macOS can end the web process behind the window. The Rust side catches that
// and opens the app again with `?webview-lost=1` instead of reloading the old
// page silently. This module draws the failed state in the app's own frame and
// language; Try again asks the window for the app once more.

export const WEBVIEW_LOST_PARAM = "webview-lost";

/// True when the window opened this page because its web view was lost.
export function isWebviewLost(search: string): boolean {
  return new URLSearchParams(search).has(WEBVIEW_LOST_PARAM);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text) {
    node.textContent = text;
  }
  return node;
}

function brandMark(): HTMLElement {
  const mark = document.createElement("img");
  mark.className = "account-brand-mark";
  mark.src = "/icons/icon-192.png";
  mark.alt = "";
  mark.width = 24;
  mark.height = 24;
  return mark;
}

/// Draw the failed state in `root`. The optional handler is for tests; the
/// window opens the app again at its own address.
export function showWebviewLost(
  root: HTMLElement,
  options: { onRetry?: () => void } = {},
): void {
  document.body.classList.add("account-open");

  const gate = el("div", "account-gate");
  const top = el("header", "account-top");
  const brand = el("a", "account-brand");
  brand.href = "/";
  brand.append(brandMark(), el("span", "account-brand-name", "Pagefold"));
  const help = el("a", "account-help", "Help");
  help.href = "/help.html";
  top.append(brand, help);

  const main = el("main", "account-main");
  const card = el("section", "account-card");
  card.setAttribute("aria-label", "Pagefold lost the page");
  card.setAttribute("role", "alert");
  const head = el("div", "account-head");
  head.append(el("h1", "account-title", "Pagefold lost the page"));
  card.append(head);
  card.append(
    el(
      "p",
      "account-line",
      "The page inside this window stopped. Your books and shelf are safe. Try again to open Pagefold.",
    ),
  );
  const retry = el("button", "ctl-button account-button", "Try again");
  retry.type = "button";
  retry.dataset.tone = "primary";
  retry.addEventListener("click", () => {
    if (options.onRetry) {
      options.onRetry();
      return;
    }
    window.location.replace(window.location.pathname || "/");
  });
  card.append(retry);
  main.append(card);

  const foot = el("footer", "account-foot");
  const row = el("div", "account-foot-row");
  for (const [label, href] of [
    ["Help", "/help.html"],
    ["Privacy", "/privacy.html"],
    ["Contact", "/contact.html"],
  ] as const) {
    const link = el("a", "account-foot-link", label);
    link.href = href;
    row.append(link);
  }
  foot.append(row);
  gate.append(top, main, foot);
  root.replaceChildren(gate);
}
