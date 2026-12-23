// The first page: the book in hand, what came in lately, and the count.

import { api } from "../api";
import { emptyDrawing } from "../empty-drawing";
import { firstFiveCard, firstFiveDismissed } from "../first-five";
import { icon, ICON_SIZE } from "../icons";
import { liftCover } from "../motion";
import { wireCarouselDepth } from "../transitions";
import { SYNC_SENTENCE } from "../sync-copy";
import { element, greeting, percentOf, coverOf, bookButton, displayAuthor } from "./mod";
import type { PageHandlers, PageState } from "./mod";

export function homePage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page page-home");
  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const title = element("div", "title-row");
  title.append(icon("home", { size: ICON_SIZE.header, className: "page-icon" }));
  title.append(element("h1", "greeting", greeting(state.appearance.name)));
  words.append(title, element("p", "subtle", "A quiet place for the book you are reading."));
  const actions = element("div", "pill-row");
  const open = element("button", "button primary home-open-action", "Open a file");
  open.type = "button";
  open.dataset.guide = "add";
  open.prepend(icon("plus", { size: ICON_SIZE.inline }));
  open.addEventListener("click", handlers.openFile);
  actions.append(open);
  head.append(words, actions);
  page.append(head);

  // Paste a link and read the page as a book, chapter after chapter.
  const link = element("form", "link-bar");
  const field = element("input", "link-input");
  field.type = "text";
  field.placeholder = "Search the web or enter an address";
  field.setAttribute("aria-label", "Web address");
  field.autocomplete = "off";
  field.spellcheck = false;
  const readLink = element("button", "button", "Open link");
  readLink.type = "submit";
  readLink.prepend(icon("globe", { size: ICON_SIZE.inline }));
  link.append(field, readLink);
  link.addEventListener("submit", (event) => {
    event.preventDefault();
    const url = field.value.trim();
    if (url) {
      field.value = "";
      handlers.openUrl(url);
    } else {
      field.focus();
    }
  });
  page.append(link);

  if (!firstFiveDismissed()) {
    page.append(
      firstFiveCard({
        onLink: () => field.focus(),
        onFile: () => handlers.openFile(),
        onClassic: async (say) => {
          say("Looking for the classic.");
          const catalog = await api.storeSearch("The Time Machine", null);
          const classic =
            catalog.books.find((book) => book.id === "gutenberg:35") ??
            catalog.books.find((book) => /time machine/i.test(book.title));
          if (!classic) {
            throw new Error("The short classic was not found in the store.");
          }
          const onShelf = state.books.find(
            (entry) => entry.path.startsWith(`store:${classic.id}.`),
          );
          if (onShelf) {
            handlers.openEntry(onShelf);
            return;
          }
          say("Adding The Time Machine to your shelf.");
          const saved = await api.storeAdd(classic);
          handlers.storeAdded(saved);
          handlers.openEntry(saved);
        },
      }),
    );
  }

  if (state.notice) {
    page.append(element("p", "page-notice", state.notice));
  }

  if (state.books.length === 0) {
    const empty = element("div", "empty-state");
    empty.append(emptyDrawing("library"));
    empty.append(
      element("h2", undefined, "Your shelf is empty"),
      element("p", undefined, SYNC_SENTENCE),
    );
    const row = element("div", "pill-row");
    row.style.justifyContent = "center";
    const store = element("button", "button", "Browse the store");
    store.type = "button";
    store.prepend(icon("store", { size: ICON_SIZE.inline }));
    store.addEventListener("click", handlers.goStore);
    row.append(store);
    empty.append(row);
    page.append(empty);
    return page;
  }

  const read = [...state.books]
    .filter((entry) => entry.last_opened > 0)
    .sort((left, right) => right.last_opened - left.last_opened)[0];
  const current = read ?? state.books[0];
  if (current) {
    const percent = percentOf(current);
    const card = element("button", "continue-card");
    card.type = "button";
    card.append(coverOf(current, false));
    const body = element("div", "continue-body");
    body.append(
      element("p", "section-title", percent > 0 ? "Continue reading" : "Start reading"),
      element("h2", undefined, current.title),
      element("p", "byline", displayAuthor(current)),
    );
    const side = element("div", "continue-side");
    const go = element("span", "button primary continue-go");
    go.append(icon("read", { size: ICON_SIZE.inline }), document.createTextNode("Continue"));
    side.append(element("p", "progress-label", `${percent}% read`), go);
    const progress = element("div", "progress");
    const bar = element("span");
    bar.style.width = `${percent}%`;
    progress.append(bar);
    card.append(body, side, progress);
    card.addEventListener("click", () => {
      liftCover(card.querySelector(".cover"), current.path);
      handlers.openEntry(current);
    });
    page.append(card);
  }

  const recent = [...state.books]
    .sort((left, right) => right.added_at - left.added_at)
    .slice(0, 6);
  const section = element("section", "page-section");
  const sectionHead = element("div", "section-head");
  sectionHead.append(element("p", "section-title", "Recently added"));
  const viewAll = element("button", "text-link");
  viewAll.type = "button";
  viewAll.append(document.createTextNode("View all"));
  viewAll.append(icon("forward", { size: ICON_SIZE.inline }));
  viewAll.addEventListener("click", handlers.goLibrary);
  sectionHead.append(viewAll);
  section.append(sectionHead);
  const row = element("div", "row-of-books");
  for (const entry of recent) {
    row.append(bookButton(entry, handlers));
  }
  section.append(row);
  // The depth starts from the first cover at rest, so wire it after the row is
  // filled. The row keeps a trailing gap so the last cover can take focus too.
  wireCarouselDepth(row);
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
