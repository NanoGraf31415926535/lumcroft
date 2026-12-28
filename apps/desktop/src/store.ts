// The Store page: free public domain books from three sources and books from writers.
//
// The list comes from the bundled index, so search and the subject filter work
// with no network. A word also asks the live sources. Add downloads the book
// once, shows how far it has come, and offers a clear retry when a source is
// down.

import { api, errorMessage } from "./api";
import { playMotion } from "./motion";
import { createTabPill, overlaySkeleton, setButtonProgress, wireSearchExpand } from "./transitions";
import { icon, ICON_SIZE } from "./icons";
import { currentLanguage } from "./i18n";
import { countsText } from "./counts";
import { shareCodeForm } from "./share-book";
import { SITE } from "./site-info";
import type { PageHandlers, PageState } from "./pages/mod";
import type { Catalog, CatalogBook, DiscoverHome, LibraryEntry } from "./types";
import { catalogOfDiscover } from "./platform/web-discover";

const SUBJECTS = ["Fiction", "Poetry", "History", "Philosophy", "Travel", "Science", "Drama"];

/// How many cards one page of the store shows.
const PAGE = 60;

const RIGHTS_CONTACT = "rights@pagefold.app";

/// The name and the rights note of each source, as `lumcroft-catalog` has them.
const SOURCES: Record<string, { name: string; rights: string }> = {
  standard: {
    name: "Standard Ebooks",
    rights: "Public domain (CC0 1.0). May still be in copyright outside the United States.",
  },
  gutenberg: {
    name: "Project Gutenberg",
    rights: "Public domain in the United States. Check the law of your own country.",
  },
  archive: {
    name: "Internet Archive",
    rights: "The uploader marked this item public domain. Check the law of your own country.",
  },
};

/// Books added in this visit. It lives outside the page, so "In your library"
/// is still there when the reader looks at another page and comes back.
const added = new Set<string>();

/// One plain sentence about a book that did not come in.
function plain(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return "the book was not added";
  }
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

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
    .map((word) => word.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? "")
    .filter(Boolean)
    .slice(0, 2)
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

function sourceOf(book: CatalogBook): { name: string; rights: string } {
  return (
    SOURCES[book.source] ?? {
      name: "Public domain books",
      rights: "Public domain or freely licensed. Check the law of your own country.",
    }
  );
}

/** One card: cover, title, author, subject, licence, source, rights, Add. */
function cardOf(
  book: CatalogBook,
  adding: Set<string>,
  failed: Map<string, string>,
  progress: Map<string, { received: number; total: number | null }>,
  paint: () => void,
  retry: (book: CatalogBook) => void,
  saved: (entry: LibraryEntry) => void,
  knownLanguages: Map<string, number>,
  openBook: (book: CatalogBook) => void,
): HTMLElement {
  const card = element("article", "store-card");
  card.tabIndex = 0;
  card.setAttribute("role", "link");
  card.setAttribute(
    "aria-label",
    [book.title, book.authors.join(", ")].filter(Boolean).join(", "),
  );
  const open = () => openBook(book);
  card.addEventListener("click", (event) => {
    if ((event.target as HTMLElement).closest("button, a")) {
      return;
    }
    open();
  });
  card.addEventListener("keydown", (event) => {
    if ((event.target as HTMLElement).closest("button, a")) {
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  });
  card.append(coverOf(book));
  const body = element("div", "store-body");
  body.append(element("h3", undefined, book.title));
  body.append(
    element(
      "p",
      "store-author",
      book.authors.length > 0 ? book.authors.join(", ") : "Unknown author",
    ),
  );
  const isPublisher = book.source === "publisher";
  const isFree = book.is_free !== false;
  const priceLabel = isFree ? "Free" : `£${((book.price_pence ?? 0) / 100).toFixed(2)}`;
  const meta = [
    isPublisher ? priceLabel : null,
    isPublisher ? (book.format ?? "epub").toUpperCase() : book.subject,
    book.language.toUpperCase(),
    isPublisher ? null : book.licence,
  ]
    .filter(Boolean)
    .join(" · ");
  body.append(element("p", "store-meta", meta));

  if (isPublisher) {
    const rating =
      (book.rating_count ?? 0) > 0
        ? `★ ${(book.average_rating ?? 0).toFixed(1)} (${String(book.rating_count)} ${book.rating_count === 1 ? "rating" : "ratings"})`
        : "No Lumcroft ratings yet";
    const counts = element(
      "p",
      "store-counts",
      `${book.publisher_name ?? "Lumcroft publisher"} · ${rating}`,
    );
    counts.dataset.book = book.id;
    body.append(counts);
    const source = element("p", "store-source");
    source.append(element("span", "store-publisher-tag", "Published on Lumcroft"));
    body.append(source);
    body.append(
      element(
        "p",
        "store-rights",
        isFree
          ? "Free from the publisher. Add it straight to your shelf."
          : "One-time card payment in GBP. Lumcroft and the publisher split net revenue 50/50.",
      ),
    );
  } else {
    const counts = element(
      "p",
      "store-counts",
      countsText(book.copies ?? 1, knownLanguages.get(book.id) ?? 1),
    );
    counts.dataset.book = book.id;
    body.append(counts);

    const source = element("p", "store-source");
    const link = element("a", undefined, sourceOf(book).name);
    link.href = book.source_url;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      void api.openExternal(book.source_url).catch(() => undefined);
    });
    source.append(link);
    body.append(source);
    body.append(element("p", "store-rights", sourceOf(book).rights));
  }

  const inLibrary = added.has(book.id);
  const isAdding = adding.has(book.id);
  const problem = failed.get(book.id);
  const step = progress.get(book.id);
  const percent =
    step && step.total ? Math.min(100, Math.round((step.received / step.total) * 100)) : null;

  if (isAdding) {
    const bar = element("div", "store-progress");
    const track = element("div", "progress");
    const fill = element("span");
    fill.style.width = `${percent ?? 8}%`;
    track.append(fill);
    bar.append(track, element("p", "progress-label", percent === null ? "Starting" : `${percent}%`));
    body.append(bar);
  }

  const add = element("button", "button store-add");
  add.type = "button";
  const buyInDetail = isPublisher && !isFree;
  const label = inLibrary
    ? "In your library"
    : buyInDetail
      ? "View & buy"
      : isAdding
        ? "Adding"
        : problem
          ? "Retry"
          : "Add";
  add.replaceChildren(
    icon(
      inLibrary ? "check" : isAdding || problem ? "refresh" : buyInDetail ? "store" : "plus",
      { size: ICON_SIZE.inline },
    ),
    document.createTextNode(label),
  );
  add.disabled = inLibrary || (!buyInDetail && isAdding);
  if (isAdding) {
    setButtonProgress(add, percent === null ? "sweep" : "percent", percent);
  }
  add.addEventListener("click", () => {
    if (buyInDetail) {
      openBook(book);
      return;
    }
    if (problem) {
      retry(book);
    } else {
      adding.add(book.id);
      failed.delete(book.id);
      progress.delete(book.id);
      paint();
      void api
        .storeAdd(book)
        .then((entry) => {
          adding.delete(book.id);
          progress.delete(book.id);
          added.add(book.id);
          saved(entry);
          paint();
          const card = add.closest(".book-card") ?? add;
          playMotion(card, "book-added");
        })
        .catch((error) => {
          adding.delete(book.id);
          progress.delete(book.id);
          failed.set(book.id, errorMessage(error));
          paint();
        });
    }
  });
  body.append(add);

  if (problem) {
    body.append(element("p", "store-failed", `Could not add this book: ${plain(problem)}`));
  }

  card.append(body);
  return card;
}

/** The store page. It keeps its own word, subject and added books. */
export function storePage(state: PageState, handlers: PageHandlers): HTMLElement {
  const page = element("div", "page");
  let query = "";
  let subject: string | null = null;
  let sort = "relevance";
  let tag = "";
  let catalog: Catalog | null = null;
  let loading = false;
  let line = "";
  let shown = PAGE;
  let showingSkeleton = false;
  const adding = new Set<string>();
  const failed = new Map<string, string>();
  const progress = new Map<string, { received: number; total: number | null }>();
  const languages = new Map<string, number>();
  const pendingLanguages = new Set<string>();

  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const title = element("div", "title-row");
  title.append(icon("store", { size: ICON_SIZE.header, className: "page-icon" }));
  title.append(element("h1", "greeting", "Store"));
  words.append(
    title,
    element(
      "p",
      "subtle",
      "Free public-domain classics from Standard Ebooks, Project Gutenberg and Internet Archive, and books from writers. Some are free and some have a price set by the writer.",
    ),
  );
  const publishNote = element("p", "store-publish");
  const publishLink = element("a", undefined, "Publish on Lumcroft");
  publishLink.href = SITE.publisher;
  publishNote.append(document.createTextNode("Are you a writer? "), publishLink, document.createTextNode("."));
  words.append(publishNote);
  head.append(words);
  page.append(head);

  const toolbar = element("div", "toolbar");
  const search = element("div", "search-field search-expand");
  const searchButton = element("button", "search-expand-button");
  searchButton.type = "button";
  searchButton.setAttribute("aria-label", "Search the store");
  searchButton.setAttribute("aria-expanded", "false");
  searchButton.append(icon("search", { size: ICON_SIZE.inline }));
  const input = element("input");
  input.type = "search";
  input.placeholder = "Search a title or an author";
  input.setAttribute("aria-label", "Search the store");
  search.append(searchButton, input);
  wireSearchExpand(search, input);
  const status = element("p", "toolbar-note");
  const filters = element("div", "store-filters");
  const sortLabel = element("label", "store-filter");
  sortLabel.append(document.createTextNode("Sort"));
  const sortSelect = element("select", "store-sort");
  sortSelect.setAttribute("aria-label", "Sort the store");
  for (const [value, label] of [
    ["relevance", "Best match"],
    ["fair", "Fair to new writers"],
    ["newest", "Newest"],
    ["price_low", "Price: low to high"],
    ["price_high", "Price: high to low"],
    ["title", "Title A to Z"],
  ] as const) {
    const option = element("option", undefined, label);
    option.value = value;
    sortSelect.append(option);
  }
  sortSelect.addEventListener("change", () => {
    sort = sortSelect.value;
    void load();
  });
  sortLabel.append(sortSelect);
  const tagInput = element("input", "store-tag");
  tagInput.type = "search";
  tagInput.placeholder = "Filter by tag";
  tagInput.setAttribute("aria-label", "Filter by tag");
  let tagTimer = 0;
  tagInput.addEventListener("input", () => {
    tag = tagInput.value.trim();
    window.clearTimeout(tagTimer);
    tagTimer = window.setTimeout(() => {
      void load();
    }, 400);
  });
  filters.append(sortLabel, tagInput);
  toolbar.append(search, filters, status);
  page.append(toolbar);
  page.append(shareCodeForm({ onFound: handlers.openStoreBook, className: "store-share-code" }));

  // Discovery spots: new releases, fresh independent voices and hidden gems.
  // Each book sits in one spot only, and no writer can pay for a place.
  const discover = element("section", "store-discover");
  discover.hidden = true;
  page.append(discover);
  const paintDiscover = (home: DiscoverHome) => {
    const spots: [string, string, CatalogBook[]][] = [
      ["New releases", "Newly published books, with complete pages first.", home.new_releases.map(catalogOfDiscover)],
      ["Fresh voices", "New independent writers, rotated each week.", home.fresh_voices.map(catalogOfDiscover)],
      ["Hidden gems", "Complete books that few readers have found yet.", home.hidden_gems.map(catalogOfDiscover)],
    ];
    discover.replaceChildren();
    for (const [name, note, books] of spots) {
      if (books.length === 0) continue;
      const section = element("section", "store-spot");
      const head = element("div", "section-head");
      head.append(element("h2", "section-title", name), element("p", "toolbar-note", note));
      const row = element("div", "store-grid store-spot-grid");
      for (const book of books) {
        row.append(
          cardOf(book, adding, failed, progress, paint, retry, (entry) => {
            handlers.storeAdded(entry);
          }, languages, handlers.openStoreBook),
        );
      }
      section.append(head, row);
      discover.append(section);
    }
    discover.hidden = discover.childElementCount === 0;
  };
  if (typeof api.discoverHome === "function") {
    void api
      .discoverHome()
      .then((home) => {
        if (page.isConnected) paintDiscover(home);
      })
      .catch(() => undefined);
  }

  const subjects = element("div", "subject-row");
  const subjectPill = createTabPill(subjects);
  const chips: HTMLButtonElement[] = [];
  const all = element("button", "chip", "All");
  all.type = "button";
  all.addEventListener("click", () => {
    subject = null;
    subjectPill.moveTo(all, true);
    void load();
  });
  chips.push(all);
  subjects.append(all);
  for (const name of SUBJECTS) {
    const chip = element("button", "chip", name);
    chip.type = "button";
    chip.addEventListener("click", () => {
      subject = subject === name ? null : name;
      subjectPill.moveTo(subject === name ? chip : all, true);
      void load();
    });
    chips.push(chip);
    subjects.append(chip);
  }
  subjectPill.moveTo(all, false);
  window.requestAnimationFrame?.(() => {
    if (page.isConnected) {
      const current = chips.find((chip) => chip.getAttribute("aria-pressed") === "true") ?? all;
      subjectPill.moveTo(current, false);
    }
  });
  page.append(subjects);

  // Approved books from writers get a small shelf of their own at the top of
  // the unfiltered store. A search or subject chip folds them into the grid.
  const writers = element("section", "store-writers");
  writers.hidden = true;
  const writersHead = element("div", "section-head");
  writersHead.append(
    element("h2", "section-title", "New from writers"),
    element("p", "toolbar-note", "Approved books from writers on Lumcroft, free and priced."),
  );
  const writersGrid = element("div", "store-grid");
  writers.append(writersHead, writersGrid);
  page.append(writers);

  const grid = element("div", "store-grid");
  page.append(grid);

  const more = element("div", "store-more");
  page.append(more);

  const foot = element("p", "store-rights-note");
  const mail = element("a", undefined, RIGHTS_CONTACT);
  mail.href = `mailto:${RIGHTS_CONTACT}`;
  foot.append(document.createTextNode("Found a rights problem? Write to "), mail);
  foot.append(document.createTextNode(" and the book is removed the same day."));
  page.append(foot);

  const paintCounts = (book: CatalogBook) => {
    const value = countsText(book.copies ?? 1, languages.get(book.id) ?? 1);
    for (const node of grid.querySelectorAll<HTMLElement>(".store-counts")) {
      if (node.dataset.book === book.id) {
        node.textContent = value;
      }
    }
  };

  const loadLanguages = (books: CatalogBook[]) => {
    for (const book of books) {
      if (book.source === "publisher") {
        continue;
      }
      if (languages.has(book.id) || pendingLanguages.has(book.id)) {
        continue;
      }
      pendingLanguages.add(book.id);
      void api
        .editionsCount(book.title, book.authors[0] ?? null)
        .then((answer) => {
          languages.set(book.id, answer.languages);
          paintCounts(book);
        })
        .catch(() => {
          languages.set(book.id, 1);
          paintCounts(book);
        })
        .finally(() => {
          pendingLanguages.delete(book.id);
        });
    }
  };

  const paint = () => {
    for (const chip of chips) {
      const name = chip.textContent ?? "";
      const pressed = name === "All" ? subject === null : subject === name;
      chip.setAttribute("aria-pressed", String(pressed));
    }
    const total = catalog?.books.length ?? 0;
    if (loading) {
      status.textContent = "Looking for books.";
    } else if (line) {
      status.textContent = line;
    } else if (catalog && catalog.offline) {
      status.textContent = catalog.notice ?? "No network. The bundled list is shown.";
    } else if (catalog && catalog.cached) {
      status.textContent = `From the kept list, gathered ${new Date(catalog.fetched_at * 1000).toLocaleDateString(currentLanguage())}.`;
    } else if (total > shown) {
      status.textContent = `${shown} of ${total} books`;
    } else {
      status.textContent = total === 1 ? "One book" : `${total} books`;
    }
    const previousSkeleton = showingSkeleton && grid.childNodes ? Array.from(grid.childNodes) : [];
    showingSkeleton = false;
    grid.replaceChildren();
    more.replaceChildren();
    writers.hidden = true;
    writersGrid.replaceChildren();
    if (!catalog) {
      if (loading) {
        showingSkeleton = true;
        for (let index = 0; index < 6; index += 1) {
          const card = element("article", "store-card store-skeleton-card");
          card.setAttribute("aria-hidden", "true");
          const cover = element("span", "skeleton-line store-skel-cover");
          const body = element("div", "store-body");
          body.append(
            element("span", "skeleton-line"),
            element("span", "skeleton-line store-skel-line"),
            element("span", "skeleton-line store-skel-meta"),
          );
          card.append(cover, body);
          grid.append(card);
        }
      }
      return;
    }
    if (total === 0 && !loading) {
      const empty = element("div", "empty-state is-inline");
      const mark = element("div", "empty-icon");
      mark.append(icon("store", { size: ICON_SIZE.feature }));
      empty.append(mark);
      empty.append(
        element("h2", undefined, subject ? `No book for ${subject}` : "No book for this word"),
        element(
          "p",
          undefined,
          subject
            ? "Pick another subject, or search a title or an author."
            : "Try an author name, or one of the subjects above.",
        ),
      );
      grid.append(empty);
      return;
    }
    const writerBooks = catalog.books.filter((book) => book.source === "publisher");
    const showWriters = !query.trim() && subject === null && writerBooks.length > 0;
    if (showWriters) {
      writers.hidden = false;
      for (const book of writerBooks) {
        writersGrid.append(
          cardOf(book, adding, failed, progress, paint, retry, (entry) => {
            handlers.storeAdded(entry);
          }, languages, handlers.openStoreBook),
        );
      }
      loadLanguages(writerBooks);
    }
    const shelfBooks = showWriters
      ? catalog.books.filter((book) => book.source !== "publisher")
      : catalog.books;
    for (const book of shelfBooks.slice(0, shown)) {
      grid.append(
        cardOf(book, adding, failed, progress, paint, retry, (entry) => {
          handlers.storeAdded(entry);
        }, languages, handlers.openStoreBook),
      );
    }
    loadLanguages(shelfBooks.slice(0, shown));
    if (previousSkeleton.length > 0) {
      overlaySkeleton(grid, previousSkeleton);
    }
    if (shelfBooks.length > shown) {
      const button = element("button", "button", `Show ${Math.min(PAGE, shelfBooks.length - shown)} more`);
      button.type = "button";
      button.addEventListener("click", () => {
        shown += PAGE;
        paint();
      });
      more.append(button);
    }
  };

  /// Ask again for a book that failed. The card says what went wrong.
  function retry(book: CatalogBook): void {
    failed.delete(book.id);
    progress.delete(book.id);
    paint();
    adding.add(book.id);
    paint();
    void api
      .storeAdd(book)
      .then((entry) => {
        adding.delete(book.id);
        progress.delete(book.id);
        added.add(book.id);
        handlers.storeAdded(entry);
        paint();
      })
      .catch((error) => {
        adding.delete(book.id);
        progress.delete(book.id);
        failed.set(book.id, errorMessage(error));
        paint();
      });
  }

  const load = async () => {
    loading = true;
    line = "";
    shown = PAGE;
    paint();
    try {
      catalog = await api.storeSearch(query, subject, sort, tag || null);
      const shelfPaths = new Set(state.books.map((entry) => entry.path));
      for (const book of catalog.books) {
        const ending =
          book.source === "publisher" && (book.format === "pdf" || book.format === "epub")
            ? book.format
            : /\.pdf(?:\?|$)/i.test(book.download_url)
              ? "pdf"
              : "epub";
        if (shelfPaths.has(`store:${book.id}.${ending}`)) {
          added.add(book.id);
        }
      }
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

  // The window says how far a download has come. A browser has no download.
  let stop: (() => void) | null = null;
  void api
    .onStoreProgress((id, received, total) => {
      if (!page.isConnected) {
        stop?.();
        return;
      }
      if (!adding.has(id)) {
        return;
      }
      progress.set(id, { received, total });
      paint();
    })
    .then((off) => {
      stop = off;
    });

  void load();
  return page;
}
