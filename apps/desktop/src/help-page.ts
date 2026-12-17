// The Help page of the web build: the frame of the site, and the full manual.
//
// The page has a real address, `/help.html`, so the Help link of the header and
// of the footer lands somewhere without an account. The words come from
// `manual.json`, the same file the Help page of the app reads. The search field
// filters the sections as the visitor types.

import { initLanguage } from "./i18n";
import { MANUAL } from "./manual";
import { revealPage } from "./page-ready";
import type { ManualTopic } from "./manual";
import { mountFrame, SITE } from "./site/frame";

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

function textOfTopic(topic: ManualTopic): string {
  const parts = [topic.title, topic.why, ...topic.steps];
  for (const limit of topic.limits ?? []) {
    parts.push(limit.label, limit.value);
  }
  if (topic.id === "when-something-fails") {
    for (const row of MANUAL.failures) {
      parts.push(row.state, row.fix);
    }
  }
  if (topic.id === "keyboard") {
    for (const shortcut of MANUAL.shortcuts) {
      parts.push(shortcut.keys, shortcut.action, shortcut.where);
    }
  }
  return parts.join(" ").toLowerCase();
}

/// One topic of the manual: the heading, the why, the numbered steps and its tables.
function topicSection(topic: ManualTopic): HTMLElement {
  const section = el("section", "help-topic");
  section.id = topic.id;
  section.dataset.topic = topic.id;
  section.append(el("h2", undefined, topic.title), el("p", undefined, topic.why));
  const steps = el("ol");
  for (const step of topic.steps) {
    steps.append(el("li", undefined, step));
  }
  section.append(steps);
  if (topic.limits && topic.limits.length > 0) {
    const table = el("table", "help-keys");
    const head = el("thead");
    const headRow = el("tr");
    headRow.append(el("th", undefined, "What"), el("th", undefined, "Limit"));
    head.append(headRow);
    const body = el("tbody");
    for (const limit of topic.limits) {
      const row = el("tr");
      row.append(el("td", undefined, limit.label), el("td", undefined, limit.value));
      body.append(row);
    }
    table.append(head, body);
    section.append(table);
  }
  if (topic.id === "when-something-fails") {
    const table = el("table", "help-keys");
    const head = el("thead");
    const headRow = el("tr");
    headRow.append(el("th", undefined, "What you see"), el("th", undefined, "The one fix"));
    head.append(headRow);
    const body = el("tbody");
    for (const row of MANUAL.failures) {
      const line = el("tr");
      line.append(el("td", undefined, row.state), el("td", undefined, row.fix));
      body.append(line);
    }
    table.append(head, body);
    section.append(table);
  }
  if (topic.id === "keyboard") {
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
  }
  return section;
}

await initLanguage();

const root = document.querySelector<HTMLElement>("#help");
if (root) {
  document.body.classList.add("help-doc");
  mountFrame({ active: "help" });

  const main = el("main", "site-main help-main");
  main.id = "main";
  const body = el("div", "help-body");
  const intro = el("div", "help-intro");
  intro.append(el("h1", "page-title", "Help"), el("p", "page-lead", MANUAL.intro));
  body.append(intro);

  const updates = el("p", "page-note");
  const updatesLink = el("a", undefined, "See what's new in Pagefold");
  updatesLink.href = SITE.whatsNew;
  updates.append(updatesLink);
  body.append(updates);

  const searchWrap = el("div", "help-web-search");
  const label = el("label", "help-web-search-label", "Search help");
  label.htmlFor = "help-web-search-input";
  const input = el("input");
  input.id = "help-web-search-input";
  input.type = "search";
  input.placeholder = "Search topics";
  input.autocomplete = "off";
  searchWrap.append(label, input);
  body.append(searchWrap);

  const count = el("p", "help-web-count");
  count.setAttribute("role", "status");
  count.setAttribute("aria-live", "polite");
  body.append(count);

  const sections = MANUAL.topics.map((topic) => topicSection(topic));
  const list = el("div", "help-topics-list");
  for (const section of sections) {
    list.append(section);
  }
  body.append(list);

  const paint = () => {
    const needle = input.value.trim().toLowerCase();
    let shown = 0;
    sections.forEach((section, index) => {
      const topic = MANUAL.topics[index]!;
      const match = needle.length === 0 || textOfTopic(topic).includes(needle);
      section.hidden = !match;
      if (match) {
        shown += 1;
      }
    });
    count.textContent =
      shown === sections.length
        ? `${sections.length} topics`
        : `${shown} of ${sections.length} topics`;
  };
  input.addEventListener("input", paint);
  paint();

  main.append(body);
  root.append(main);
  revealPage();
}
