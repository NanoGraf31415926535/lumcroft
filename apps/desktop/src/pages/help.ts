// Help: the manual, in the app's own look.
//
// The text lives in `manual.json`, so the Help page and `pagefold help` cannot
// drift. Search reads the heading, the why, the steps and the shortcut table.

import { button, textField } from "../controls";
import { icon, ICON_SIZE } from "../icons";
import { MANUAL } from "../manual";
import type { ManualTopic } from "../manual";
import { element } from "./mod";
import type { PageHandlers, PageState } from "./mod";

function searchText(topic: ManualTopic): string {
  const parts = [topic.title, topic.why, ...topic.steps];
  for (const limit of topic.limits ?? []) {
    parts.push(limit.label, limit.value);
  }
  if (topic.id === "keyboard") {
    for (const shortcut of MANUAL.shortcuts) {
      parts.push(shortcut.keys, shortcut.action, shortcut.where);
    }
  }
  return parts.join(" ").toLowerCase();
}

function limitsTable(topic: ManualTopic): HTMLElement | null {
  if (!topic.limits || topic.limits.length === 0) {
    return null;
  }
  const wrap = element("section", "help-section");
  wrap.append(element("h3", undefined, "Limits"));
  const table = element("table", "help-table");
  const head = element("thead");
  const headRow = element("tr");
  headRow.append(element("th", undefined, "What"), element("th", undefined, "Limit"));
  head.append(headRow);
  const body = element("tbody");
  for (const limit of topic.limits) {
    const row = element("tr");
    row.append(element("td", undefined, limit.label), element("td", undefined, limit.value));
    body.append(row);
  }
  table.append(head, body);
  wrap.append(table);
  return wrap;
}

function shortcutsTable(): HTMLElement {
  const wrap = element("section", "help-section");
  wrap.append(element("h3", undefined, "Keys"));
  const table = element("table", "help-table help-shortcuts");
  const head = element("thead");
  const headRow = element("tr");
  headRow.append(
    element("th", undefined, "Keys"),
    element("th", undefined, "What it does"),
    element("th", undefined, "Where"),
  );
  head.append(headRow);
  const body = element("tbody");
  for (const shortcut of MANUAL.shortcuts) {
    const row = element("tr");
    row.append(
      element("td", "help-key", shortcut.keys),
      element("td", undefined, shortcut.action),
      element("td", undefined, shortcut.where),
    );
    body.append(row);
  }
  table.append(head, body);
  wrap.append(table);
  return wrap;
}

/** The Help page: a topic list, a search field, and one topic at a time. */
export function helpPage(state: PageState, handlers: PageHandlers): HTMLElement {
  void state;
  const page = element("div", "page help-page");

  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const title = element("div", "title-row");
  title.append(icon("help", { size: ICON_SIZE.header, className: "page-icon" }));
  title.append(element("h1", "greeting", "Help"));
  words.append(
    title,
    element("p", "subtle", "A short manual for Pagefold. Read a topic, then try it."),
  );
  head.append(words);
  page.append(head);

  const searchRow = element("div", "help-search");
  const search = textField({
    label: "Search help",
    type: "search",
    placeholder: "Search topics",
    onInput: (value) => {
      query = value;
      paint();
    },
  });
  const clear = button("Clear", {
    tone: "quiet",
    className: "help-clear",
    onClick: () => {
      query = "";
      search.input.value = "";
      paint();
      search.input.focus();
    },
  });
  searchRow.append(search.element, clear);
  page.append(searchRow);

  const layout = element("div", "help-layout");
  const nav = element("nav", "help-topics");
  nav.setAttribute("aria-label", "Help topics");
  nav.append(element("p", "help-topics-title", "Topics"));
  const list = element("div", "help-topic-list");
  nav.append(list);
  const article = element("article", "help-article");
  layout.append(nav, article);
  page.append(layout);

  let query = "";
  let selected = MANUAL.topics[0]?.id ?? "";

  const matches = (topic: ManualTopic): boolean => {
    const needle = query.trim().toLowerCase();
    return needle.length === 0 || searchText(topic).includes(needle);
  };

  const renderTopic = (topic: ManualTopic) => {
    const topicHead = element("header", "help-topic-head");
    topicHead.append(element("h2", undefined, topic.title));
    topicHead.append(
      button(topic.go.label, {
        tone: "primary",
        className: "help-go",
        onClick: () => {
          if (topic.go.page === "reader") {
            handlers.openReaderPanel(topic.go.panel);
          } else {
            handlers.goPage(topic.go.page);
          }
        },
      }),
    );
    const steps = element("ol", "help-steps");
    for (const step of topic.steps) {
      steps.append(element("li", undefined, step));
    }
    const parts: HTMLElement[] = [
      topicHead,
      element("p", "help-why", topic.why),
      steps,
    ];
    const limits = limitsTable(topic);
    if (limits) {
      parts.push(limits);
    }
    if (topic.id === "keyboard") {
      parts.push(shortcutsTable());
    }
    article.replaceChildren(...parts);
  };

  const paint = () => {
    const shown = MANUAL.topics.filter(matches);
    clear.hidden = query.trim().length === 0;
    list.replaceChildren();
    if (shown.length === 0) {
      list.append(element("p", "help-empty", "Nothing matches"));
      article.replaceChildren(element("p", "help-empty", "Nothing matches"));
      return;
    }
    if (!shown.some((topic) => topic.id === selected)) {
      selected = shown[0]!.id;
    }
    for (const topic of shown) {
      const item = button(topic.title, {
        tone: "quiet",
        className: "help-topic-button",
        onClick: () => {
          selected = topic.id;
          paint();
        },
      });
      item.dataset.topic = topic.id;
      item.setAttribute("aria-current", String(topic.id === selected));
      list.append(item);
    }
    const current = shown.find((topic) => topic.id === selected) ?? shown[0]!;
    renderTopic(current);
  };

  paint();
  return page;
}
