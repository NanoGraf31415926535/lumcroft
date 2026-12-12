// The Store page: free books from Standard Ebooks and Project Gutenberg.

import { api, errorMessage } from "./api";
import { icon } from "./icons";
import type { PageHandlers, PageState } from "./pages/mod";
import type { Catalog, CatalogBook } from "./types";

const SUBJECTS = ["Fiction", "Poetry", "History", "Philosophy", "Travel", "Science"];

const RIGHTS_CONTACT = "rights@pagefold.app";

function element<K extends keyof HTMLElementTagNameMap>(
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

function initials(title: string): string {
  return title
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");
}

function coverOf(book: CatalogBook): HTMLElement {
  const cover = element("div", "store-cover");
  if (book.cover_url) {
    const image = element("img");
    image.src = book.cover_url;
    image.alt = "";
    image.loading = "lazy";
    image.addEventListener("error", () => {
      image.remove();
      cover.textContent = initials(book.title);
    });
    cover.append(image);
  } else {
    cover.textContent = initials(book.title);
  }
  return cover;
}

/** One card: cover, title, author, language, licence, source, rights, Add. */
function cardOf(
  book: CatalogBook,
  added: Set<string>,
  adding: Set<string>,
  paint: () => void,
  notice: (text: string) => void,
): HTMLElement {
  const card = element("article", "store-card");
  card.append(coverOf(book));
  const body = element("div", "store-body");
  body.append(element("h3", undefined, book.title));
  body.append(
    element("p", "store-author", book.authors.length > 0 ? book.authors.join(", ") : "Unknown author"),
    element("p", "store-meta", `${book.language.toUpperCase()} · ${book.licence}`),
  );

  const source = element("p", "store-source");
  const link = element("a", undefined, book.source === "standard" ? "Standard Ebooks" : "Project Gutenberg");
  link.href = book.source_url;
  link.addEventListener("click", (event) => {
    event.preventDefault();
    void api.openExternal(book.source_url).catch(() => undefined);
  });
  source.append(link);
  body.append(source);
  body.append(
    element(
      "p",
      "store-rights",
      book.source === "standard"
        ? "Public domain (CC0 1.0). May still be in copyright outside the United States."
        : "Public domain in the United States. Check the law of your own country.",
    ),
  );

  const add = element("button", "button store-add");
  add.type = "button";
  const inLibrary = added.has(book.id);
  add.replaceChildren(
    icon(inLibrary ? "check" : adding.has(book.id) ? "refresh" : "plus", { size: 14 }),
    document.createTextNode(
      inLibrary ? "In your library" : adding.has(book.id) ? "Adding" : "Add",
    ),
  );
  add.disabled = inLibrary || adding.has(book.id);
  add.addEventListener("click", () => {
    adding.add(book.id);
    paint();
    void api
      .storeAdd(book)
      .then(() => {
        adding.delete(book.id);
        added.add(book.id);
        notice("");
        paint();
      })
      .catch((error) => {
        adding.delete(book.id);
        notice(errorMessage(error));
        paint();
      });
  });
  body.append(add);
  card.append(body);
  return card;
}

/** The store page. It keeps its own word, subject and added books. */
export function storePage(state: PageState, handlers: PageHandlers): HTMLElement {
  void state;
  void handlers;
  const page = element("div", "page");
  let query = "";
  let catalog: Catalog | null = null;
  let loading = false;
  let line = "";
  const added = new Set<string>();
  const adding = new Set<string>();

  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const title = element("div", "title-row");
  title.append(icon("store", { size: 22, className: "page-icon" }));
  title.append(element("h1", "greeting", "Store"));
  words.append(
    title,
    element("p", "subtle", "Free books from Standard Ebooks and Project Gutenberg."),
  );
  head.append(words);
  page.append(head);

  const toolbar = element("div", "toolbar");
  const search = element("div", "search-field");
  const input = element("input");
  input.type = "search";
  input.placeholder = "Search the free books";
  input.setAttribute("aria-label", "Search the store");
  search.append(icon("search", { size: 16 }), input);
  toolbar.append(search);
  page.append(toolbar);

  const subjects = element("div", "subject-row");
  const chips: HTMLButtonElement[] = [];
  for (const subject of SUBJECTS) {
    const chip = element("button", "chip", subject);
    chip.type = "button";
    chip.addEventListener("click", () => {
      query = subject;
      input.value = subject;
      void load();
    });
    chips.push(chip);
    subjects.append(chip);
  }
  page.append(subjects);

  const status = element("p", "store-status");
  const grid = element("div", "store-grid");
  page.append(status, grid);

  const foot = element("p", "store-rights-note");
  const mail = element("a", undefined, RIGHTS_CONTACT);
  mail.href = `mailto:${RIGHTS_CONTACT}`;
  foot.append(document.createTextNode("Found a rights problem? Write to "), mail);
  foot.append(document.createTextNode(" and the book is removed the same day."));
  page.append(foot);

  const paint = () => {
    for (let index = 0; index < chips.length; index += 1) {
      const subject = SUBJECTS[index];
      chips[index]?.setAttribute("aria-pressed", String(subject?.toLowerCase() === query.trim().toLowerCase()));
    }
    if (loading) {
      status.textContent = "Looking in the two sources.";
    } else if (line) {
      status.textContent = line;
    } else if (catalog && catalog.offline) {
      status.textContent = catalog.notice ?? "No network. The kept list is shown.";
    } else if (catalog && catalog.cached) {
      status.textContent = `From the kept list, gathered ${new Date(catalog.fetched_at * 1000).toLocaleDateString()}.`;
    } else {
      status.textContent = catalog && catalog.books.length > 0 ? `${catalog.books.length} books` : "";
    }
    grid.replaceChildren();
    if (!catalog) {
      return;
    }
    if (catalog.books.length === 0 && !loading) {
      grid.append(
        element(
          "p",
          "subtle",
          "No book for this word. Try an author name, or one of the subjects above.",
        ),
      );
      return;
    }
    for (const book of catalog.books) {
      grid.append(cardOf(book, added, adding, paint, (text) => {
        line = text;
      }));
    }
  };

  const load = async () => {
    loading = true;
    line = "";
    paint();
    try {
      catalog = await api.storeSearch(query);
    } catch (error) {
      line = errorMessage(error);
    } finally {
      loading = false;
      paint();
    }
  };

  let timer = 0;
  input.addEventListener("input", () => {
    query = input.value;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      void load();
    }, 400);
  });

  void load();
  return page;
}
