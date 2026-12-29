// The Help page of the web build: the frame of the site, and the full manual.
//
// The page has a real address, `/help.html`, so the Help link of the header and
// of the footer lands somewhere without an account. The words come from
// `manual.json`, the same file the Help page of the app reads. The search field
// filters the sections as the visitor types.

import { initLanguage } from "./i18n";
import { MANUAL } from "./manual";
import HELP_EXTRA from "./site/help-extra.json" with { type: "json" };
import { revealPage } from "./page-ready";
import type { ManualTopic } from "./manual";
import { mountFrame, SITE } from "./site/frame";
import { telegramHelpSection } from "./site/telegram";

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

/// Credits and licences for every font, icon and asset Lumcroft ships.
function creditsSection(): HTMLElement {
  const section = el("section", "help-topic");
  section.id = "credits";
  section.dataset.topic = "credits";
  section.append(el("h2", undefined, "Credits and licences"));
  const lines = [
    "Fonts: every face is shipped under the SIL Open Font Licence 1.1 (OFL-1.1), with the full text in public/fonts/OFL-1.1.txt. The faces are Newsreader, Source Serif, EB Garamond, Crimson, Libre Baskerville, Lora, Gentium, Bitter, Inter, IBM Plex Sans, IBM Plex Mono, Public Sans, Work Sans, JetBrains Mono, Atkinson Hyperlegible and OpenDyslexic. Each copyright holder is listed in public/fonts/LICENCES.md.",
    "Icons: the 39 line icons in src/icons.ts were drawn for Lumcroft and are part of the MIT licensed source. No third party icon set is used.",
    "Logo, app icons and social image: the Lumcroft wordmark, logo mark and app icons are original Lumcroft artwork and are part of the MIT licensed repository. No stock images or music are included.",
    "Free book store: the bundled index holds metadata and cover addresses from Standard Ebooks (CC0 1.0), Project Gutenberg (public domain in the United States, under the Project Gutenberg licence and trademark terms), Internet Archive (public domain, as marked on each item) and Ebooks libres et gratuits (public domain in France). Each entry shows its source, licence and licence link in the app. Book files are downloaded from the source, not stored by Lumcroft. Standard Ebooks covers are CC0; other cover rights follow the source item.",
    "Demo books in the app: the sample library uses public domain texts from Project Gutenberg, credited in the demo book details.",
    "Open source software: Lumcroft is MIT licensed. It uses open source packages and crates under their own permissive licences (MIT, Apache-2.0, BSD and ISC), including pdf.js (Apache-2.0), Tauri and its plugins (MIT or Apache-2.0), Vite (MIT), TypeScript (Apache-2.0), Neon serverless driver (Apache-2.0), PGlite (Apache-2.0) and Wrangler (MIT or Apache-2.0). The exact versions and licence files are in package-lock.json, Cargo.lock and node_modules on install.",
  ];
  for (const line of lines) {
    section.append(el("p", undefined, line));
  }
  return section;
}

/// Short notes on the browser search, web page reading and AppImage updates.
function helpExtraSection(): HTMLElement {
  const section = el("section", "help-topic");
  section.id = "browser-and-updates";
  section.dataset.topic = "browser-and-updates";
  section.append(el("h2", undefined, HELP_EXTRA.title));
  const steps = el("ol");
  for (const line of HELP_EXTRA.lines) {
    const item = el("li", undefined, line);
    item.style.overflowWrap = "anywhere";
    steps.append(item);
  }
  section.append(steps);
  return section;
}

/// One topic of the manual: the heading, the why, the numbered steps and its tables.
function topicSection(topic: ManualTopic): HTMLElement {
  const section = el("section", "help-topic");
  section.id = topic.id;
  section.dataset.topic = topic.id;
  section.append(el("h2", undefined, topic.title), el("p", undefined, topic.why));
  const steps = el("ol");
  for (const step of topic.steps) {
    const item = el("li", undefined, step);
    item.style.overflowWrap = "anywhere";
    steps.append(item);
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
  const updatesLink = el("a", undefined, "See what's new in Lumcroft");
  updatesLink.href = SITE.whatsNew;
  updates.append(updatesLink);
  body.append(updates);

  const support = el("p", "page-note");
  const supportLink = el("a", undefined, "Support Lumcroft with a donation");
  supportLink.href = SITE.donate;
  support.append("Lumcroft is a one-person project. ", supportLink, " to help develop the app further.");
  body.append(support);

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
  list.append(telegramHelpSection());
  list.append(helpExtraSection());
  for (const section of sections) {
    list.append(section);
  }
  body.append(list);
  body.append(creditsSection());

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
