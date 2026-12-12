// The store, before the catalogue is in this build.

import { element } from "./mod";
import type { PageHandlers, PageState } from "./mod";

export function storePage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page");
  const head = element("header", "page-head");
  const words = element("div");
  words.append(
    element("h1", "greeting", "Store"),
    element("p", "subtle", "Free books from Standard Ebooks and Project Gutenberg."),
  );
  head.append(words);
  page.append(head);

  const note = element("div", "store-note");
  note.append(
    element("h2", undefined, "The catalogue is not in this build"),
    element(
      "p",
      "subtle",
      "The plan is a searchable list with a subject row, a cover for every book, its language and licence, and one Add button that puts the book on your shelf. The books come from Standard Ebooks and Project Gutenberg, with a link to the page of each book.",
    ),
    element(
      "p",
      "subtle",
      `For now, add a book from a file. Your shelf holds ${state.books.length} ${
        state.books.length === 1 ? "book" : "books"
      }.`,
    ),
  );
  const open = element("button", "button primary", "Open a file");
  open.type = "button";
  open.addEventListener("click", handlers.openFile);
  note.append(open);
  page.append(note);
  return page;
}
