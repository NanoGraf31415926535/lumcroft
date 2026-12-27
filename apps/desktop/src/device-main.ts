// The page that approves a Lumcroft terminal sign in.
//
// The terminal prints a short code and a link to this page. A signed in
// reader approves the code here. The terminal then collects its own session
// token; this page never sees that token.

import { authMe } from "./account/browser";
import { initLanguage } from "./i18n";
import { signInHref } from "./post-signin";
import { applyTheme, storedTheme } from "./theme";
import { revealPage } from "./page-ready";

await initLanguage();
applyTheme(storedTheme());

const root = document.querySelector<HTMLElement>("#app");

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

function frame(): { gate: HTMLElement; card: HTMLElement; main: HTMLElement } {
  const gate = el("div", "account-gate");
  const top = el("header", "account-top");
  const brand = el("a", "account-brand");
  brand.href = "/";
  const mark = el("img", "account-brand-mark");
  mark.src = "/icons/favicon-48.png";
  mark.alt = "";
  brand.append(mark, el("span", "account-brand-name", "Lumcroft"));
  top.append(brand);
  const main = el("main", "account-main");
  const card = el("section", "account-card");
  main.append(card);
  gate.append(top, main);
  return { gate, card, main };
}

function normalCode(value: string): string {
  const clean = value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

function mount(): void {
  if (!root) {
    return;
  }
  const params = new URLSearchParams(window.location.search);
  const initial = normalCode(params.get("code") ?? "");
  const { gate, card } = frame();
  root.replaceChildren(gate);
  const title = el("h1", "account-title", "Approve terminal sign in");
  const line = el("p", "account-line", "Checking your sign in…");
  card.append(title, line);
  revealPage();

  void authMe()
    .then((me) => {
      if (!me.signed_in) {
        line.textContent = "Sign in to Lumcroft, then approve the code from your terminal.";
        const link = el("a", "ctl-button account-button", "Sign in to approve");
        link.href = signInHref({ next: `${window.location.pathname}${window.location.search}` });
        link.dataset.tone = "primary";
        const row = el("div", "account-form");
        row.append(link);
        card.append(row);
        return;
      }
      const who = me.email ? `Signed in as ${me.email}.` : "You are signed in.";
      line.textContent = `${who} Enter the code shown in your terminal.`;
      const form = el("form", "account-form");
      const field = el("label", "account-field");
      field.append(el("span", undefined, "Terminal code"));
      const input = el("input", "account-input");
      input.name = "code";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = "ABCD-EFGH";
      input.maxLength = 9;
      input.value = initial;
      field.append(input);
      const button = el("button", "ctl-button account-button", "Approve terminal");
      button.type = "submit";
      button.dataset.tone = "primary";
      const status = el("p", "account-line");
      status.setAttribute("role", "status");
      form.append(field, button, status);
      input.addEventListener("input", () => {
        const clean = normalCode(input.value);
        if (clean !== input.value) {
          input.value = clean;
        }
      });
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const code = normalCode(input.value);
        if (code.replace("-", "").length !== 8) {
          status.textContent = "Enter the eight character code shown by the terminal.";
          return;
        }
        button.disabled = true;
        status.textContent = "Approving…";
        fetch("/api/v1/auth/device/approve", {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ user_code: code }),
        })
          .then(async (response) => {
            const body = (await response.json().catch(() => ({}))) as {
              error?: string;
              message?: string;
            };
            if (!response.ok) {
              throw new Error(body.error ?? `The sign in answered ${response.status}.`);
            }
            return body.message ?? "Terminal approved. You can go back to your terminal.";
          })
          .then((message) => {
            form.remove();
            line.textContent = message;
          })
          .catch((failure: unknown) => {
            button.disabled = false;
            status.textContent =
              failure instanceof Error && failure.message
                ? failure.message
                : "That code is wrong or has expired. Ask the terminal for a new one.";
          });
      });
      card.append(form);
      input.focus();
    })
    .catch(() => {
      line.textContent = "The sign in could not be checked. Check your connection and try again.";
    });
}

mount();
