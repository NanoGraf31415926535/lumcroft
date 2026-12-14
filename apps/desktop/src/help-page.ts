// The Help page of the web build: the frame of the site, and the manual in
// short.
//
// The page has a real address, `/help.html`, so the Help link of the header and
// of the footer lands somewhere without an account. The words come from
// `manual.json`, the same file the Help page of the app reads.

import { MANUAL } from "./manual";
import type { ManualTopic } from "./manual";
import { mountFrame } from "./site/frame";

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

const root = document.querySelector<HTMLElement>("#help");
if (root) {
  document.body.classList.add("help-doc");
  mountFrame({ active: "help" });

  const main = el("main", "site-main help-main");
  main.id = "main";
  const body = el("div", "help-body");
  const intro = el("div", "help-intro");
  intro.append(
    el("h1", "page-title", "Help"),
    el(
      "p",
      "page-lead",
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
  root.append(main);
}
