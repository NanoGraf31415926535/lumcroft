// The library: search, sort, two views, and a menu on a book.

import { icon, ICON_SIZE } from "../icons";
import type { Collection, LibraryEntry } from "../types";
import { sortBooks } from "../shelf-order";
import { starRow } from "../stars";
import { element, bookButton, coverOf, percentOf } from "./mod";
import type { PageHandlers, PageState } from "./mod";
import type { Sort } from "../shelf-order";

/** One menu at the pointer, closed by the next click. */
function openMenu(
  x: number,
  y: number,
  entry: LibraryEntry,
  collections: Collection[],
  handlers: PageHandlers,
  redraw: () => void,
): void {
  document.querySelector(".menu")?.remove();
  const menu = element("div", "menu");
  menu.style.left = `${Math.min(x, Math.max(12, window.innerWidth - 220))}px`;
  menu.style.top = `${Math.min(y, Math.max(12, window.innerHeight - 220))}px`;

  const details = element("button", undefined, "Details");
  details.type = "button";
  details.addEventListener("click", () => {
    menu.remove();
    handlers.openDetails(entry);
  });
  menu.append(details);

  const open = element("button", undefined, "Read");
  open.type = "button";
  open.addEventListener("click", () => {
    menu.remove();
    handlers.openEntry(entry);
  });
  menu.append(open);

  if (collections.length > 0) {
    const title = element("p", "section-title", "Add to collection");
    title.style.padding = "8px 12px 2px";
    menu.append(title);
    for (const collection of collections) {
      const item = element("button", undefined, collection.name);
      item.type = "button";
      item.addEventListener("click", () => {
        menu.remove();
        handlers.addToCollection(entry.path, collection.name);
      });
      menu.append(item);
    }
  }

  menu.append(element("hr"));
  const remove = element("button", undefined, "Remove from shelf");
  remove.type = "button";
  remove.addEventListener("click", () => {
    menu.remove();
    handlers.removeBook(entry.path);
  });
  menu.append(remove);

  document.body.append(menu);
  const close = (event: Event) => {
    if (!menu.contains(event.target as Node)) {
      menu.remove();
      document.removeEventListener("pointerdown", close);
      redraw();
    }
  };
  setTimeout(() => document.addEventListener("pointerdown", close), 0);
}

/** The library: search, sort, two views, and a menu on a book. */
export function libraryPage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page");
  let view: "grid" | "list" = "grid";
  let query = "";
  let sort: Sort = "last";

  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const title = element("div", "title-row");
  title.append(icon("library", { size: ICON_SIZE.header, className: "page-icon" }));
  title.append(element("h1", "greeting", "Library"));
  words.append(
    title,
    element("p", "subtle", "Every book you have opened or added."),
  );
  head.append(words);
  page.append(head);

  if (state.notice) {
    page.append(element("p", "page-notice", state.notice));
  }

  const toolbar = element("div", "toolbar");
  const search = element("div", "search-field");
  const searchInput = element("input");
  searchInput.type = "search";
  searchInput.placeholder = "Search title or author";
  searchInput.setAttribute("aria-label", "Search the library");
  search.append(icon("search", { size: ICON_SIZE.inline }), searchInput);

  const sorter = element("select", "select");
  sorter.setAttribute("aria-label", "Sort");
  for (const [value, label] of [
    ["last", "Last read"],
    ["rating", "Rating"],
    ["added", "Recently added"],
    ["title", "Title"],
    ["author", "Author"],
  ] as [Sort, string][]) {
    const option = element("option", undefined, label);
    option.value = value;
    sorter.append(option);
  }

  const segmented = element("div", "segmented");
  const gridButton = element("button", undefined, "Grid");
  gridButton.type = "button";
  const listButton = element("button", undefined, "List");
  listButton.type = "button";
  segmented.append(gridButton, listButton);

  const add = element("button", "button");
  add.type = "button";
  add.setAttribute("aria-label", "Open a file");
  add.append(icon("plus", { size: ICON_SIZE.inline }));
  add.append(element("span", "button-label", "Open a file"));
  add.addEventListener("click", handlers.openFile);

  const count = element("p", "toolbar-note");
  toolbar.append(search, sorter, segmented, count, add);
  page.append(toolbar);

  const results = element("div", "grid");
  page.append(results);

  const paint = () => {
    gridButton.setAttribute("aria-pressed", String(view === "grid"));
    listButton.setAttribute("aria-pressed", String(view === "list"));
    const needle = query.trim().toLowerCase();
    const books = sortBooks(
      state.books.filter((entry) => {
        const matches =
          !needle ||
          entry.title.toLowerCase().includes(needle) ||
          (entry.author ?? "").toLowerCase().includes(needle);
        return matches;
      }),
      sort,
    );
    results.className = view === "grid" ? "grid" : "list";
    results.replaceChildren();
    count.textContent = books.length === 1 ? "One book" : `${books.length} books`;
    if (books.length === 0) {
      const empty = element("div", "empty-state is-inline");
      const mark = element("div", "empty-icon");
      mark.append(icon("search", { size: ICON_SIZE.feature }));
      empty.append(mark);
      empty.append(
        element("h2", undefined, needle ? "No book matches this search" : "This shelf is empty"),
        element(
          "p",
          undefined,
          needle
            ? "Try a shorter word, or clear the search to see every book."
            : "Open a file, or look through the free books in the store.",
        ),
      );
      results.append(empty);
      return;
    }
    for (const entry of books) {
      if (view === "grid") {
        const wrapper = element("div");
        wrapper.append(bookButton(entry, handlers));
        wrapper.addEventListener("contextmenu", (event) => {
          event.preventDefault();
          openMenu(event.clientX, event.clientY, entry, state.collections, handlers, paint);
        });
        let timer = 0;
        wrapper.addEventListener("pointerdown", () => {
          window.clearTimeout(timer);
          timer = window.setTimeout(() => {
            const rect = wrapper.getBoundingClientRect();
            openMenu(rect.left + 20, rect.top + 20, entry, state.collections, handlers, paint);
          }, 550);
        });
        const cancel = () => window.clearTimeout(timer);
        wrapper.addEventListener("pointerup", cancel);
        wrapper.addEventListener("pointerleave", cancel);
        results.append(wrapper);
      } else {
        const row = element("button", "list-item");
        row.type = "button";
        row.append(coverOf(entry), element("span", "card-title", entry.title));
        row.append(element("span", "card-author", entry.author ?? "Unknown author"));
        const rated = element("span", "list-rating");
        if (entry.rating && entry.rating > 0) {
          rated.append(starRow({ value: entry.rating, size: 12, label: "Your rating" }));
        }
        row.append(rated, element("span", "progress-label", `${percentOf(entry)}%`));
        row.addEventListener("click", () => handlers.openDetails(entry));
        row.addEventListener("contextmenu", (event) => {
          event.preventDefault();
          openMenu(event.clientX, event.clientY, entry, state.collections, handlers, paint);
        });
        results.append(row);
      }
    }
  };

  searchInput.addEventListener("input", () => {
    query = searchInput.value;
    paint();
  });
  sorter.addEventListener("change", () => {
    sort = sorter.value as Sort;
    paint();
  });
  gridButton.addEventListener("click", () => {
    view = "grid";
    paint();
  });
  listButton.addEventListener("click", () => {
    view = "list";
    paint();
  });

  paint();
  return page;
}
