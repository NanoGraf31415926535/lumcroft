// The Help page of the web build: the door's frame, and the manual in short.
//
// The page has a real address, `/help.html`, so the Help link of the door and
// the links of its footer land somewhere without an account. The words come
// from `manual.json`, the same file the Help page of the app reads.

import { MANUAL } from "./manual";
import type { ManualTopic } from "./manual";
import { themeVariables } from "./theme";

/// The palette the door wears. Every value comes from `themes.json`.
const DOOR_THEME = "sepia";

function el<K extends keyof HTMLElementTagNameMap>(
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

/// One topic of the manual: the heading, the why and the numbered steps.
function topicSection(topic: ManualTopic): HTMLElement {
  const section = el("section", "help-topic");
  section.id = topic.id;
  section.append(el("h2", undefined, topic.title), el("p", undefined, topic.why));
  const steps = el("ol");
  for (const step of topic.steps) {
    steps.append(el("li", undefined, step));
  }
  section.append(steps);
  return section;
}

/// The keys of the app, from the one shortcut table.
function keysSection(): HTMLElement {
  const section = el("section", "help-topic");
  section.id = "keys";
  section.append(el("h2", undefined, "Keys"));
  const table = el("table", "help-keys");
  const head = el("thead");
  const headRow = el("tr");
  headRow.append(
    el("th", undefined, "Keys"),
    el("th", undefined, "What it does"),
    el("th", undefined, "Where"),
  );
  head.append(headRow);
  const body = el("tbody");
  for (const shortcut of MANUAL.shortcuts) {
    const row = el("tr");
    row.append(
      el("td", undefined, shortcut.keys),
      el("td", undefined, shortcut.action),
      el("td", undefined, shortcut.where),
    );
    body.append(row);
  }
  table.append(head, body);
  section.append(table);
  return section;
}

/// The one topic that belongs to this page: how to get in and out.
function signingInSection(): HTMLElement {
  const section = el("section", "help-topic");
  section.id = "signing-in";
  section.append(el("h2", undefined, "Signing in"));
  section.append(
    el(
      "p",
      undefined,
      "Use your email address and password, or continue with Apple, GitHub or Google. Pagefold keeps your shelf in your account, so the same books open on every device. It keeps no copy on this computer.",
    ),
  );
  const steps = el("ol");
  for (const step of [
    "Choose New here? Create an account to make an account with an email address.",
    "If Clerk sends a code to your email, type it in the Code from the email field.",
    "To leave, open Account and choose Sign out. To erase the shelf, choose Delete account.",
  ]) {
    steps.append(el("li", undefined, step));
  }
  section.append(steps);
  return section;
}

/// The frame of the door: the brand, one quiet link, and the footer.
function frame(quiet: { text: string; href: string }): {
  gate: HTMLElement;
  main: HTMLElement;
} {
  const gate = el("div", "account-gate");
  const top = el("header", "account-top");
  const brand = el("a", "account-brand");
  brand.href = "/";
  const mark = el("img", "account-brand-mark");
  mark.src = "/icons/logo-mark.png";
  mark.alt = "";
  mark.width = 24;
  mark.height = 24;
  brand.append(mark, el("span", "account-brand-name", "Pagefold"));
  const link = el("a", "account-help", quiet.text);
  link.href = quiet.href;
  top.append(brand, link);

  const main = el("main", "account-main");
  const foot = el("footer", "account-foot");
  const row = el("div", "account-foot-row");
  const back = el("a", "account-foot-link", "Open Pagefold");
  back.href = "/";
  row.append(back);
  foot.append(row);
  gate.append(top, main, foot);
  return { gate, main };
}

const root = document.querySelector<HTMLElement>("#help");
if (root) {
  for (const [name, value] of Object.entries(themeVariables(DOOR_THEME))) {
    document.documentElement.style.setProperty(name, value);
  }
  document.body.classList.add("help-doc");

  const { gate, main } = frame({ text: "Sign in", href: "/" });
  const body = el("div", "help-body");
  const intro = el("div", "help-intro");
  intro.append(
    el("h1", "account-title", "Help"),
    el(
      "p",
      "account-line",
      "Pagefold is a calm reader for books and pages. This page answers the first questions.",
    ),
  );
  body.append(intro, signingInSection());
  for (const id of ["getting-started", "reading"]) {
    const topic = MANUAL.topics.find((one) => one.id === id);
    if (topic) {
      body.append(topicSection(topic));
    }
  }
  body.append(keysSection());
  main.append(body);
  root.replaceChildren(gate);
}
