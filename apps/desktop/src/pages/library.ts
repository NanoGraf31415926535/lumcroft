// The library: search, sort, two views, and one menu on a book.

import { api } from "../api";
import { emptyDrawing } from "../empty-drawing";
import { desktopFolderBooks } from "../platform";
import { icon, ICON_SIZE } from "../icons";
import { liftCover } from "../motion";
import type { LibraryEntry } from "../types";
import { filterBooks } from "../collection-filter";
import { sortBooks } from "../shelf-order";
import { starRow } from "../stars";
import { element, bookButton, coverOf, percentOf, sourceMark, formatOf, displayAuthor } from "./mod";
import type { PageHandlers, PageState } from "./mod";
import type { Sort } from "../shelf-order";
import { listBox, openContextMenu } from "../controls";
import { createTabPill, wireDragLift, wireSwipe } from "../transitions";
import type { MenuItem } from "../controls";
import { bookMenuRows } from "../book-menu";
import type { BookAction } from "../book-menu";
import { LIBRARY_MENU_LABEL, libraryMenuItems } from "../navigation";

/** The one menu that a book opens, from a card or from a row. */
function bookMenu(
  x: number,
  y: number,
  entry: LibraryEntry,
  handlers: PageHandlers,
  anchor: Element | null = null,
): void {
  const actions: Record<BookAction, () => void> = {
    // Open starts at the first page; Read goes back to the saved page.
    open: () => handlers.openEntry(entry, true),
    read: () => handlers.openEntry(entry),
    details: () => handlers.openDetails(entry),
    bookmark: () => undefined,
    rate: () => handlers.openDetails(entry),
    remove: () => handlers.removeBook(entry.path),
  };
  const items: MenuItem[] = bookMenuRows({ bookmark: false }).map((row) => ({
    label: row.label,
    key: row.key,
    disabled: row.disabled,
    danger: row.danger,
    action: actions[row.action],
  }));
  openContextMenu({ x, y, label: "Book actions", items, anchor });
}

/** A long press on a touch screen opens the same menu as a right click. */
function longPress(node: HTMLElement, entry: LibraryEntry, handlers: PageHandlers): void {
  wireDragLift(node);
  let timer = 0;
  let opened = false;
  let fromX = 0;
  let fromY = 0;
  const start = (event: PointerEvent) => {
    if (event.pointerType === "mouse") {
      return;
    }
    window.clearTimeout(timer);
    opened = false;
    fromX = event.clientX;
    fromY = event.clientY;
    timer = window.setTimeout(() => {
      opened = true;
      const rect = node.getBoundingClientRect();
      bookMenu(rect.left + 20, rect.top + 20, entry, handlers, node);
    }, 550);
  };
  const cancel = () => window.clearTimeout(timer);
  const moved = (event: PointerEvent) => {
    if (Math.hypot(event.clientX - fromX, event.clientY - fromY) > 10) {
      cancel();
    }
  };
  node.addEventListener("pointerdown", start);
  node.addEventListener("pointerup", cancel);
  node.addEventListener("pointercancel", cancel);
  node.addEventListener("pointerleave", cancel);
  node.addEventListener("pointermove", moved);
  node.addEventListener(
    "click",
    (event) => {
      if (opened) {
        event.preventDefault();
        event.stopPropagation();
        opened = false;
      }
    },
    true,
  );
}

/** The library: search, sort, two views, and a menu on a book. */
export function libraryPage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page");
  let view: "grid" | "list" = "list";
  let filter: "all" | "reading" | "web" | "comics" = "all";
  let query = "";
  let sort: Sort = "last";
  let collectionId: string | null = null;

  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const title = element("div", "title-row");
  title.append(icon("library", { size: ICON_SIZE.header, className: "page-icon" }));
  title.append(element("h1", "greeting", "Library"));
  words.append(
    title,
    element("p", "subtle", "Every book you have opened or added."),
  );
  const headActions = element("div", "pill-row");
  const foldersButton = element("button", "button");
  foldersButton.type = "button";
  foldersButton.append(icon("library", { size: ICON_SIZE.inline }));
  foldersButton.append(element("span", "button-label", "Folder books"));
  foldersButton.addEventListener("click", handlers.goFolders);
  // Folder books is part of the desktop and Mac app only.
  foldersButton.hidden = !desktopFolderBooks();
  if (foldersButton.hidden) {
    foldersButton.style.display = "none";
  }
  const menuButton = element("button", "button");
  menuButton.type = "button";
  menuButton.textContent = LIBRARY_MENU_LABEL;
  menuButton.addEventListener("click", () => {
    const rect = menuButton.getBoundingClientRect();
    openContextMenu({
      x: rect.left,
      y: rect.bottom + 4,
      label: LIBRARY_MENU_LABEL,
      anchor: menuButton,
      items: libraryMenuItems(state.isAdmin === true).map((item) => ({
        label: item.label,
        action: () => {
          if (item.id === "admin") {
            handlers.goAdmin?.();
          } else if (item.id === "check") {
            handlers.checkForUpdates?.();
          } else {
            handlers.replayGuide();
          }
        },
      })),
    });
  });
  const typeButton = element("button", "button", "Aa");
  typeButton.type = "button";
  typeButton.setAttribute("aria-label", "Type and theme");
  typeButton.addEventListener("click", () => handlers.openReaderPanel("type"));
  headActions.append(typeButton, foldersButton, menuButton);
  head.append(words, headActions);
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

  const sorter = listBox({
    label: "Sort",
    value: sort,
    className: "library-sort",
    options: [
      { value: "last", label: "Last read" },
      { value: "rating", label: "Rating" },
      { value: "added", label: "Recently added" },
      { value: "title", label: "Title" },
      { value: "author", label: "Author" },
    ],
    onChange: (value) => {
      sort = value as Sort;
      paint();
    },
  });

  const segmented = element("div", "segmented");
  const gridButton = element("button", undefined, "Grid");
  gridButton.type = "button";
  const listButton = element("button", undefined, "List");
  listButton.type = "button";
  segmented.append(gridButton, listButton);

  const add = element("button", "button");
  add.type = "button";
  add.setAttribute("aria-label", "Open a file");
  add.dataset.guide = "add";
  add.append(icon("plus", { size: ICON_SIZE.inline }));
  add.append(element("span", "button-label", "Open a file"));
  add.addEventListener("click", handlers.openFile);

  const count = element("p", "toolbar-note");
  toolbar.append(search, sorter.element, segmented, count, add);
  page.append(toolbar);

  const collectionBar = element("div", "chips collection-filter");
  collectionBar.setAttribute("role", "group");
  collectionBar.setAttribute("aria-label", "Filter by collection");
  const filterPill = createTabPill(collectionBar);
  let filterPainted = false;
  page.append(collectionBar);

  const results = element("div", "grid");
  page.append(results);

  const paint = () => {
    gridButton.setAttribute("aria-pressed", String(view === "grid"));
    listButton.setAttribute("aria-pressed", String(view === "list"));
    const needle = query.trim().toLowerCase();
    const collections = [...state.collections].sort(
      (first, second) => first.order - second.order,
    );
    if (collectionId && !collections.some((item) => item.id === collectionId)) {
      collectionId = null;
    }
    collectionBar.hidden = false;
    collectionBar.replaceChildren();
    const filters: Array<[typeof filter, string]> = [
      ["all", "All books"],
      ["reading", "Reading now"],
      ["web", "Saved web pages"],
      ["comics", "Comics"],
    ];
    let activeChip: HTMLButtonElement | null = null;
    for (const [id, label] of filters) {
      const chip = element("button", "chip", label);
      chip.type = "button";
      chip.dataset.filter = id;
      const pressed = filter === id && collectionId === null;
      chip.setAttribute("aria-pressed", String(pressed));
      if (pressed) activeChip = chip;
      chip.addEventListener("click", () => {
        filter = id;
        collectionId = null;
        paint();
      });
      collectionBar.append(chip);
    }
    for (const collection of collections) {
      const chip = element("button", "chip", collection.name);
      chip.type = "button";
      chip.dataset.collectionId = collection.id;
      const pressed = collectionId === collection.id;
      chip.setAttribute("aria-pressed", String(pressed));
      if (pressed) activeChip = chip;
      chip.addEventListener("click", () => {
        collectionId = collection.id;
        paint();
      });
      collectionBar.append(chip);
    }
    filterPill.attach();
    filterPill.moveTo(activeChip, filterPainted);
    filterPainted = true;
    let books = sortBooks(
      filterBooks(state.books, { query, collectionId }),
      sort,
    );
    if (filter === "reading") {
      books = books.filter((entry) => entry.last_opened > 0 && percentOf(entry) < 100);
    } else if (filter === "web") {
      books = books.filter((entry) => entry.path.startsWith("http"));
    } else if (filter === "comics") {
      books = books.filter((entry) => /\.cbz$/i.test(entry.path));
    }
    results.className = view === "grid" ? "grid" : "list";
    results.replaceChildren();
    count.textContent = books.length === 1 ? "One book" : `${books.length} books`;
    if (books.length === 0) {
      const empty = element("div", "empty-state is-inline");
      if (needle) {
        empty.append(emptyDrawing("library"));
        empty.append(
          element("h2", undefined, "No book matches this search"),
          element(
            "p",
            undefined,
            "Try a shorter word, or clear the search to see every book.",
          ),
        );
      } else if (collectionId) {
        empty.append(emptyDrawing("library"));
        empty.append(
          element("h2", undefined, "No books in this collection"),
          element(
            "p",
            undefined,
            "Choose All books to see the whole shelf, or add a book to this collection.",
          ),
        );
      } else if (state.books.length > 0) {
        empty.append(emptyDrawing("library"));
        empty.append(
          element("h2", undefined, "No books in this view"),
          element("p", undefined, "Choose All books to see the whole shelf, or open another book."),
        );
      } else {
        empty.className = "empty-state";
        empty.append(emptyDrawing("library"));
        empty.append(
          element("h2", undefined, "Start reading"),
          element(
            "p",
            undefined,
            "Open a short classic, paste a link, or add a book from this device.",
          ),
        );
        const status = element("p", "toolbar-note");
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");

        const linkForm = element("form", "link-bar");
        const linkInput = element("input", "link-input");
        linkInput.type = "text";
        linkInput.placeholder = "Paste a link or search the web";
        linkInput.setAttribute("aria-label", "Web address on Library");
        linkInput.autocomplete = "off";
        linkInput.spellcheck = false;
        const openLink = element("button", "button", "Open link");
        openLink.type = "submit";
        openLink.prepend(icon("globe", { size: ICON_SIZE.inline }));
        linkForm.append(linkInput, openLink);
        linkForm.addEventListener("submit", (event) => {
          event.preventDefault();
          const url = linkInput.value.trim();
          if (url) {
            linkInput.value = "";
            handlers.openUrl(url);
          } else {
            linkInput.focus();
          }
        });

        const row = element("div", "pill-row");
        const classic = element("button", "button primary", "Read a 5-minute classic");
        classic.type = "button";
        classic.addEventListener("click", () => {
          if (classic.disabled) {
            return;
          }
          classic.disabled = true;
          status.textContent = "Looking for the classic.";
          void (async () => {
            try {
              const catalog = await api.storeSearch("The Time Machine", null);
              const found =
                catalog.books.find((book) => book.id === "gutenberg:35") ??
                catalog.books.find((book) => /time machine/i.test(book.title));
              if (!found) {
                throw new Error("The short classic was not found in the store.");
              }
              const onShelf = state.books.find((entry) =>
                entry.path.startsWith(`store:${found.id}.`),
              );
              if (onShelf) {
                handlers.openEntry(onShelf);
                return;
              }
              status.textContent = "Adding The Time Machine to your shelf.";
              const saved = await api.storeAdd(found);
              handlers.storeAdded(saved);
              handlers.openEntry(saved);
            } catch (failure) {
              status.textContent =
                failure instanceof Error
                  ? failure.message
                  : "The classic could not be opened.";
            } finally {
              classic.disabled = false;
            }
          })();
        });
        const paste = element("button", "button", "Paste a link");
        paste.type = "button";
        paste.addEventListener("click", () => {
          status.textContent = "";
          void api
            .readClipboard()
            .then((text) => {
              const value = text.trim();
              if (value) {
                linkInput.value = value;
                handlers.openUrl(value);
              } else {
                linkInput.focus();
                status.textContent = "Copy a link first, or type it in the box above.";
              }
            })
            .catch(() => {
              linkInput.focus();
            });
        });
        const file = element("button", "button", "Open a file");
        file.type = "button";
        file.prepend(icon("plus", { size: ICON_SIZE.inline }));
        file.addEventListener("click", handlers.openFile);
        const store = element("button", "button", "Browse the store");
        store.type = "button";
        store.prepend(icon("store", { size: ICON_SIZE.inline }));
        store.addEventListener("click", handlers.goStore);
        row.append(classic, paste, file, store);
        empty.append(linkForm, row, status);
      }
      results.append(empty);
      return;
    }
    for (const entry of books) {
      if (view === "grid") {
        const wrapper = element("div");
        wrapper.dataset.path = entry.path;
        wrapper.append(bookButton(entry, handlers));
        wrapper.addEventListener("contextmenu", (event) => {
          event.preventDefault();
          bookMenu(event.clientX, event.clientY, entry, handlers, wrapper);
        });
        longPress(wrapper, entry, handlers);
        results.append(wrapper);
      } else {
        const row = element("button", "list-item");
        row.type = "button";
        row.dataset.path = entry.path;
        row.append(coverOf(entry), element("span", "card-title", entry.title));
        const author = element("span", "card-author", displayAuthor(entry));
        const mark = sourceMark(entry);
        if (mark) {
          author.append(mark);
        }
        row.append(author, element("span", "format-chip", formatOf(entry)));
        const rated = element("span", "list-rating");
        if (entry.rating && entry.rating > 0) {
          rated.append(starRow({ value: entry.rating, size: 12, label: "Your rating" }));
        }
        row.append(rated, element("span", "progress-label", `${percentOf(entry)}%`));
        row.addEventListener("click", () => {
          liftCover(row.querySelector(".cover"), entry.path);
          handlers.openDetails(entry);
        });
        row.addEventListener("contextmenu", (event) => {
          event.preventDefault();
          bookMenu(event.clientX, event.clientY, entry, handlers, row);
        });
        longPress(row, entry, handlers);
        const host = element("div", "swipe-host");
        host.dataset.path = entry.path;
        host.append(row);
        wireSwipe(host, row, [
          { label: "Remove", danger: true, run: () => handlers.removeBook(entry.path) },
        ]);
        results.append(host);
      }
    }
  };

  searchInput.addEventListener("input", () => {
    query = searchInput.value;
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
