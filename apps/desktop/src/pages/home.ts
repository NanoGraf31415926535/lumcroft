// The first page: the book in hand, what came in lately, and the count.

import { element, greeting, percentOf, coverOf, bookButton } from "./mod";
import type { PageHandlers, PageState } from "./mod";

export function homePage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page");
  const head = element("header", "page-head");
  const words = element("div");
  words.append(
    element("h1", "greeting", greeting(state.appearance.name)),
    element("p", "subtle", "A quiet place for the book you are reading."),
  );
  const actions = element("div", "pill-row");
  const open = element("button", "button primary", "Open a file");
  open.type = "button";
  open.addEventListener("click", handlers.openFile);
  actions.append(open);
  head.append(words, actions);
  page.append(head);

  if (state.notice) {
    page.append(element("p", "page-notice", state.notice));
  }

  if (state.books.length === 0) {
    const empty = element("div", "empty-state");
    empty.append(
      element("h2", undefined, "Your shelf is empty"),
      element(
        "p",
        undefined,
        "Open a book from your Mac, or look through the free books in the store. Everything you add stays on this machine.",
      ),
    );
    const row = element("div", "pill-row");
    row.style.justifyContent = "center";
    const file = element("button", "button primary", "Open a file");
    file.type = "button";
    file.addEventListener("click", handlers.openFile);
    const store = element("button", "button", "Browse the store");
    store.type = "button";
    store.addEventListener("click", handlers.goStore);
    row.append(file, store);
    empty.append(row);
    page.append(empty);
    return page;
  }

  const read = [...state.books]
    .filter((entry) => entry.last_opened > 0)
    .sort((left, right) => right.last_opened - left.last_opened)[0];
  const current = read ?? state.books[0];
  if (current) {
    const card = element("button", "continue-card");
    card.type = "button";
    card.append(coverOf(current, false));
    const body = element("div", "continue-body");
    body.append(
      element("p", "section-title", percentOf(current) > 0 ? "Continue reading" : "Start reading"),
      element("h2", undefined, current.title),
      element("p", "byline", current.author ?? "Unknown author"),
    );
    const progress = element("div", "progress");
    const bar = element("span");
    bar.style.width = `${percentOf(current)}%`;
    progress.append(bar);
    body.append(progress, element("p", "progress-label", `${percentOf(current)}% read`));
    card.append(body);
    card.addEventListener("click", () => handlers.openEntry(current));
    page.append(card);
  }

  const recent = [...state.books]
    .sort((left, right) => right.added_at - left.added_at)
    .slice(0, 8);
  const section = element("section");
  section.append(element("p", "section-title", "Recently added"));
  const row = element("div", "row-of-books");
  for (const entry of recent) {
    row.append(bookButton(entry, handlers));
  }
  section.append(row);
  page.append(section);

  const count = state.books.length;
  page.append(
    element(
      "p",
      "shelf-count",
      count === 1 ? "One book on your shelf" : `${count} books on your shelf`,
    ),
  );
  return page;
}
