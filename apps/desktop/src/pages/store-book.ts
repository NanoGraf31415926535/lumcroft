// One book in the store, before it is added: what it is, what readers say,
// and the two ways forward. The page paints from the store card at once, then
// asks for the description and reader talk after the first paint.

import { api, errorMessage } from "../api";
import { countsText } from "../counts";
import { currentLanguage, languageInfo, validLanguage } from "../i18n";
import { icon, ICON_SIZE } from "../icons";
import { decodeText, magnetize, markSaved, setButtonProgress } from "../transitions";
import { openShareSheet } from "../share-book";
import type { Block, CatalogBook, Chapter, LibraryEntry, ReaderTalk, ReaderTalkPost, StoreBookDetails } from "../types";
import type { DiscoverBook } from "../types";
import { element } from "./mod";
import type { PageHandlers } from "./mod";
import {
  PublisherApiError,
  startCheckout,
  talkForPublisherBook,
  trackPreviewRead,
  rawPublisherId,
} from "../publisher-api";

/// Set a label that may sit inside the magnetic label span.
function setLabel(button: HTMLElement, text: string): void {
  const label = button.querySelector(".magnetic-label");
  if (label) {
    label.textContent = text;
  } else {
    button.textContent = text;
  }
}

function languageName(code: string | null): string | null {
  if (!code) {
    return null;
  }
  const known = validLanguage(code);
  return known ? `${languageInfo(known).name} (${known})` : code;
}

function sourceName(id: string): string {
  if (id === "gutenberg") {
    return "Project Gutenberg";
  }
  if (id === "archive") {
    return "Internet Archive";
  }
  if (id === "standardebooks") {
    return "Standard Ebooks";
  }
  return id;
}

function initials(title: string): string {
  return title
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? "")
    .filter(Boolean)
    .join("");
}

function coverOf(book: CatalogBook): HTMLElement {
  const cover = element("div", "cover");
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

function fact(name: string, value: HTMLElement | string | null): HTMLElement[] {
  if (!value) {
    return [];
  }
  const term = element("dt", undefined, name);
  const detail = element("dd");
  if (typeof value === "string") {
    detail.textContent = value;
  } else {
    detail.append(value);
  }
  return [term, detail];
}

function linkOf(text: string, url: string | null): HTMLElement {
  if (!url) {
    return element("span", undefined, text);
  }
  const link = element("a", undefined, text);
  link.href = url;
  link.addEventListener("click", (event) => {
    event.preventDefault();
    void api.openExternal(url).catch(() => undefined);
  });
  return link;
}

/// The real title and first author the card carries, trimmed for the Worker.
function bookQuery(book: CatalogBook): { title: string; author: string | null } {
  const title = (typeof book.title === "string" ? book.title : "").replace(/\s+/g, " ").trim();
  const author = Array.isArray(book.authors)
    ? book.authors
        .map((name) => (typeof name === "string" ? name.replace(/\s+/g, " ").trim() : ""))
        .find((name) => name.length > 0) ?? null
    : null;
  return { title, author };
}

function dateText(value: string): string | null {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toLocaleDateString(currentLanguage(), {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function postOf(post: ReaderTalkPost): HTMLElement {
  const item = element("article", "reader-talk-item");
  const title = element("h3", "reader-talk-title");
  const link = element("a", undefined, post.title);
  link.href = post.url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.addEventListener("click", (event) => {
    event.preventDefault();
    void api.openExternal(post.url).catch(() => undefined);
  });
  title.append(link);
  item.append(title);

  const meta = element("p", "reader-talk-meta");
  const place = post.source === "reddit" ? `r/${post.subreddit}` : post.subreddit;
  const score = post.score === 1 ? "1 point" : `${post.score} points`;
  const date = dateText(post.date);
  meta.append(element("span", "reader-talk-place", place));
  meta.append(document.createTextNode(" · "), element("span", "reader-talk-score", score));
  if (date) {
    meta.append(document.createTextNode(" · "), element("span", "reader-talk-date", date));
  }
  if (post.translated) {
    meta.append(document.createTextNode(" · "), element("span", "reader-talk-translated", "Translated"));
  }
  item.append(meta);

  if (post.excerpt) {
    item.append(element("p", "reader-talk-excerpt", post.excerpt));
  }
  return item;
}

/// The store book page. `book` comes from the card, so the cover and title are
/// on screen before any network call.
export function storeBookPage(book: CatalogBook, handlers: PageHandlers): HTMLElement {
  if (book.source === "publisher" || book.publisher_book_id) {
    return publisherStoreBookPage(book, handlers);
  }
  const page = element("div", "page details-page store-book-page");
  const head = element("header", "page-head");
  const back = element("button", "back-link");
  back.type = "button";
  back.append(icon("back", { size: ICON_SIZE.inline }), document.createTextNode("Store"));
  back.addEventListener("click", handlers.goStore);
  head.append(back, element("p", "section-title", "Book"));
  page.append(head);

  const layout = element("div", "details");
  const coverSide = element("div", "details-cover");
  coverSide.append(coverOf(book));
  layout.append(coverSide);

  const body = element("div", "details-body");
  const query = bookQuery(book);
  const author = Array.isArray(book.authors) && book.authors.length > 0 ? book.authors.join(", ") : null;
  const format = /\.pdf(?:\?|$)/i.test(book.download_url) ? "PDF" : "EPUB";
  const kicker = [format, languageName(book.language)].filter(Boolean).join(" · ");
  body.append(element("p", "details-kicker", kicker));
  const titleEl = element("h1", "details-title", book.title);
  body.append(titleEl);
  decodeText(titleEl, book.title);
  if (author) {
    body.append(element("p", "details-author", author));
  }

  const actions = element("div", "details-actions");
  const read = element("button", "primary-button store-book-read", "Read");
  read.type = "button";
  const add = element("button", "button store-book-add", "Add to library");
  add.type = "button";
  magnetize(read, 5);
  magnetize(add, 4);
  actions.append(read, add);
  body.append(actions);

  const status = element("p", "store-book-status", "Checking your shelf.");
  status.setAttribute("role", "status");
  body.append(status);

  const facts = element("dl", "details-facts");
  facts.append(...fact("Language", languageName(book.language)));
  const countsValue = element(
    "span",
    "details-counts",
    countsText(book.copies ?? 1, book.languages ?? 1),
  );
  facts.append(...fact("Copies and languages", countsValue));
  const chosenValue = element("span", "details-chosen-copy");
  const chosenFacts = fact("Chosen copy", chosenValue);
  facts.append(...chosenFacts);
  facts.append(...fact("Source", linkOf(sourceName(book.source), book.source_url)));
  facts.append(...fact("Licence", book.licence ? linkOf(book.licence, book.licence_url) : null));
  body.append(facts);

  const about = element("section", "details-about store-book-about");
  about.append(element("h2", "section-title", "About this book"));
  const description = element("p", "details-description store-book-description", "Loading the description.");
  about.append(description);
  body.append(about);

  // Lumcroft ratings are separate from the external Reddit comments below.
  const ratings = element("section", "pagefold-ratings");
  const pagefoldCount = book.rating_count ?? 0;
  const pagefoldRating =
    pagefoldCount > 0
      ? `${String(pagefoldCount)} Lumcroft ${pagefoldCount === 1 ? "rating" : "ratings"} · average ★ ${(book.average_rating ?? 0).toFixed(1)}`
      : "No Lumcroft ratings yet";
  ratings.append(
    element("h2", "section-title", "Lumcroft ratings"),
    element("p", "pagefold-ratings-note", pagefoldRating),
  );
  body.append(ratings);

  const talk = element("section", "reader-talk");
  talk.append(element("h2", "section-title", "From Reddit (external)"));
  talk.append(element("p", "reader-talk-disclaimer", "Comments from Reddit, not Lumcroft reviews."));
  const talkNote = element("p", "reader-talk-note", "Looking for Reddit comments.");
  const talkList = element("div", "reader-talk-list");
  talk.append(talkNote, talkList);
  body.append(talk);

  layout.append(body);
  page.append(layout);

  let details: StoreBookDetails | null = null;
  let entry: LibraryEntry | null = null;
  let inLibrary = false;
  let busy = false;
  let ready = false;

  const paintActions = () => {
    read.disabled = !ready || busy;
    add.disabled = !ready || busy || inLibrary;
    setLabel(add, inLibrary ? "In your library" : busy ? "Adding" : "Add to library");
    setButtonProgress(add, busy ? "sweep" : null);
    setButtonProgress(read, busy ? "sweep" : null);
  };

  const showChosen = () => {
    const chosen = details?.chosen_copy;
    if (chosen) {
      chosenValue.textContent = [
        chosen.title,
        languageName(chosen.language),
      ]
        .filter(Boolean)
        .join(" · ");
      if (!chosenFacts[0]?.isConnected) {
        facts.append(...chosenFacts);
      }
    } else {
      chosenValue.textContent = "";
      chosenFacts[0]?.remove();
      chosenFacts[1]?.remove();
    }
  };

  const addBook = async (openAfter: boolean): Promise<void> => {
    if (busy) {
      return;
    }
    busy = true;
    status.textContent = "Adding this book.";
    paintActions();
    try {
      const saved = await api.storeAdd(book);
      entry = saved;
      inLibrary = true;
      handlers.storeAdded(saved);
      markSaved(status, "Added to your library.");
      paintActions();
      if (openAfter) {
        handlers.openEntry(saved);
      }
    } catch (error) {
      status.textContent = errorMessage(error);
    } finally {
      busy = false;
      paintActions();
    }
  };

  read.addEventListener("click", () => {
    if (!ready) {
      return;
    }
    if (entry) {
      handlers.openEntry(entry);
      return;
    }
    void addBook(true);
  });
  add.addEventListener("click", () => {
    if (!ready || inLibrary) {
      return;
    }
    void addBook(false);
  });
  paintActions();

  // The shelf and the counts come after the first paint. The card already
  // gives a title, a cover and a first count, so the page is never blank.
  window.requestAnimationFrame(() => {
    window.setTimeout(() => {
      if (!page.isConnected) {
        return;
      }
      void api
        .storeBook(book)
        .then((answer) => {
          if (!page.isConnected) {
            return;
          }
          details = answer;
          entry = answer.entry;
          inLibrary = answer.in_library;
          countsValue.textContent = countsText(answer.copies, answer.languages);
          showChosen();
          status.textContent = inLibrary
            ? "This work is on your shelf."
            : "This book is not on your shelf yet.";
          ready = true;
          paintActions();
        })
        .catch((error) => {
          if (!page.isConnected) {
            return;
          }
          ready = true;
          status.textContent = errorMessage(error);
          paintActions();
        });
    }, 0);
  });

  // The description is fetched once by the Worker and kept in Postgres.
  window.requestAnimationFrame(() => {
    window.setTimeout(() => {
      if (!page.isConnected) {
        return;
      }
      void api
        .bookAbout(query.title, query.author)
        .then((answer) => {
          if (!page.isConnected) {
            return;
          }
          const text = answer.description?.trim();
          if (text) {
            description.setAttribute("data-i18n-skip", "");
            description.textContent = text;
          } else {
            description.removeAttribute("data-i18n-skip");
            description.textContent = "No description is available for this book.";
          }
        })
        .catch(() => {
          if (!page.isConnected) {
            return;
          }
          description.removeAttribute("data-i18n-skip");
          description.textContent = "The description is not available right now.";
        });
    }, 0);
  });

  // Reader talk is the last call, after the page has painted.
  window.requestAnimationFrame(() => {
    window.setTimeout(() => {
      if (!page.isConnected) {
        return;
      }
      void api
        .readerTalk(query.title, query.author, currentLanguage())
        .then((answer: ReaderTalk) => {
          if (!page.isConnected) {
            return;
          }
          talkList.replaceChildren();
          if (answer.posts.length === 0) {
            talkNote.textContent = "No Reddit comments were found for this book.";
            return;
          }
          talkNote.textContent =
            answer.source === "hacker-news"
              ? "From Hacker News. Reddit did not answer."
              : "From Reddit.";
          if (answer.translated) {
            talkNote.textContent += " Some comments are translated.";
          }
          for (const post of answer.posts) {
            talkList.append(postOf(post));
          }
        })
        .catch(() => {
          if (!page.isConnected) {
            return;
          }
          talkNote.textContent = "Reddit comments are not available right now.";
        });
    }, 0);
  });

  return page;
}

// ---------------------------------------------------------------------------
// Publisher books in the store: price, free preview, consent and Checkout
// ---------------------------------------------------------------------------

function pounds(pence: number): string {
  return `£${(Math.max(0, pence) / 100).toFixed(2)}`;
}

function renderBlock(block: Block): HTMLElement | null {
  switch (block.type) {
    case "heading":
      return element("h4", "publisher-preview-heading", block.content.text);
    case "paragraph":
      return element("p", "publisher-preview-paragraph", block.content.text);
    case "quote":
      return element("blockquote", "publisher-preview-quote", block.content.text);
    case "code": {
      const pre = element("pre", "publisher-preview-code");
      pre.textContent = block.text;
      return pre;
    }
    case "list": {
      const list = element(block.ordered ? "ol" : "ul", "publisher-preview-list");
      for (const item of block.items) {
        list.append(element("li", undefined, item.text));
      }
      return list;
    }
    case "table": {
      const table = element("table", "publisher-preview-table");
      if (block.header.length > 0) {
        const head = element("thead");
        const row = element("tr");
        for (const cell of block.header) row.append(element("th", undefined, cell.text));
        head.append(row);
        table.append(head);
      }
      const body = element("tbody");
      for (const cells of block.rows) {
        const row = element("tr");
        for (const cell of cells) row.append(element("td", undefined, cell.text));
        body.append(row);
      }
      table.append(body);
      return table;
    }
    case "footnote":
      return element("p", "publisher-preview-footnote", block.content.text);
    case "divider":
      return element("hr", "publisher-preview-divider");
    default:
      return null;
  }
}

function renderPreviewChapters(chapters: Chapter[]): HTMLElement {
  const host = element("div", "publisher-preview-chapters");
  for (const chapter of chapters) {
    const section = element("section", "publisher-preview-chapter");
    if (chapter.title) section.append(element("h3", "publisher-preview-chapter-title", chapter.title));
    for (const block of chapter.blocks) {
      const node = renderBlock(block);
      if (node) section.append(node);
    }
    if (section.childElementCount > 0) host.append(section);
  }
  return host;
}

function publisherStoreBookPage(book: CatalogBook, handlers: PageHandlers): HTMLElement {
  const rawId = rawPublisherId(book.publisher_book_id ?? book.id);
  const page = element("div", "page details-page store-book-page publisher-book-page");
  const head = element("header", "page-head");
  const back = element("button", "back-link");
  back.type = "button";
  back.append(icon("back", { size: ICON_SIZE.inline }), document.createTextNode("Store"));
  back.addEventListener("click", handlers.goStore);
  head.append(back, element("p", "section-title", "Book"));
  page.append(head);

  const layout = element("div", "details");
  const coverSide = element("div", "details-cover");
  coverSide.append(coverOf(book));
  layout.append(coverSide);
  const body = element("div", "details-body");

  const kicker = [
    (book.format ?? "epub").toUpperCase(),
    languageName(book.language),
    book.is_free === false ? pounds(book.price_pence ?? 0) : "Free",
  ]
    .filter(Boolean)
    .join(" · ");
  body.append(element("p", "details-kicker", kicker));
  const pubTitleEl = element("h1", "details-title", book.title);
  body.append(pubTitleEl);
  decodeText(pubTitleEl, book.title);
  const author = (book.authors ?? []).join(", ");
  const authorLine = element("p", "details-author");
  if (author) {
    authorLine.textContent = author;
    body.append(authorLine);
  }
  const publisherLine = element(
    "p",
    "publisher-book-byline",
    `Published by ${book.publisher_name ?? "a Lumcroft publisher"}`,
  );
  body.append(publisherLine);

  const priceRow = element("div", "publisher-book-price-row");
  const priceTag = element(
    "span",
    `publisher-book-price${book.is_free === false ? " is-paid" : " is-free"}`,
    book.is_free === false ? pounds(book.price_pence ?? 0) : "Free",
  );
  priceRow.append(priceTag);
  body.append(priceRow);

  const actions = element("div", "details-actions publisher-book-actions");
  const read = element("button", "primary-button store-book-read", "Read");
  read.type = "button";
  const add = element("button", "button store-book-add", "Add to library");
  add.type = "button";
  const buy = element("button", "primary-button store-book-buy", "Buy");
  buy.type = "button";
  magnetize(read, 5);
  magnetize(add, 4);
  magnetize(buy, 5);
  const share = element("button", "button store-book-share");
  share.type = "button";
  share.append(icon("share", { size: ICON_SIZE.inline }), document.createTextNode("Share"));
  share.hidden = true;
  actions.append(read, add, buy, share);
  body.append(actions);

  const status = element("p", "store-book-status", "Checking this book in the store.");
  status.setAttribute("role", "status");
  body.append(status);

  const facts = element("dl", "details-facts");
  facts.append(...fact("Language", languageName(book.language)));
  facts.append(...fact("Publisher", book.publisher_name ?? "Lumcroft publisher"));
  facts.append(...fact("Format", (book.format ?? "epub").toUpperCase()));
  if ((book.word_count ?? 0) > 0) {
    facts.append(...fact("Length", `${Number(book.word_count).toLocaleString("en-US")} words`));
  }
  if ((book.categories ?? []).length > 0) {
    facts.append(...fact("Categories", (book.categories ?? []).join(", ")));
  }
  if ((book.tags ?? []).length > 0) {
    facts.append(...fact("Tags", (book.tags ?? []).join(", ")));
  }
  // Rich book page data comes from the stored book and its metadata.
  const seriesValue = element("span", "discover-series");
  const seriesFacts = fact("Series", seriesValue);
  const authorPageValue = element("span", "discover-author-page");
  const authorPageFacts = fact("Author page", authorPageValue);
  const verifiedValue = element("span", "discover-verified");
  const verifiedFacts = fact("Verified", verifiedValue);
  facts.append(...seriesFacts, ...authorPageFacts, ...verifiedFacts);
  body.append(facts);

  const paintRich = (info: DiscoverBook | null) => {
    if (!info) return;
    if (info.series?.title) {
      const label = info.series.position
        ? `${info.series.title} · book ${String(info.series.position)}`
        : info.series.title;
      seriesValue.append(linkOf(label, info.series.url));
    } else {
      seriesFacts[0]?.remove();
      seriesFacts[1]?.remove();
    }
    if (info.author_url) {
      const link = element("a", "discover-author-link", info.pen_name || info.author || author);
      link.href = info.author_url;
      link.addEventListener("click", (event) => {
        event.preventDefault();
        handlers.openUrl(info.author_url ?? "");
      });
      authorPageValue.append(link);
      if (info.pen_name || info.author) {
        authorLine.replaceChildren(link);
      }
    } else {
      authorPageFacts[0]?.remove();
      authorPageFacts[1]?.remove();
    }
    verifiedValue.textContent = info.verified
      ? "Title and author checked against the stored file"
      : "Not yet verified";
    // P5 community reviews feed the store book page rating when a book has
    // at least one visible reader review.
    if (typeof info.rating_count === "number" && info.rating_count > 0) {
      ratingText.textContent = `${String(info.rating_count)} Lumcroft ${info.rating_count === 1 ? "rating" : "ratings"} · average ★ ${(info.average_rating ?? 0).toFixed(1)}`;
    }
  };

  const about = element("section", "details-about store-book-about");
  about.append(element("h2", "section-title", "About this book"));
  const description = element(
    "p",
    "details-description store-book-description",
    book.description?.trim() || "The publisher did not add a description.",
  );
  description.setAttribute("data-i18n-skip", "");
  about.append(description);
  body.append(about);

  const ratings = element("section", "pagefold-ratings");
  const ratingText = element("p", "pagefold-ratings-note", "No Lumcroft ratings yet");
  ratings.append(element("h2", "section-title", "Lumcroft ratings"), ratingText);
  body.append(ratings);

  const previewSection = element("section", "publisher-preview");
  previewSection.hidden = true;
  body.append(previewSection);

  const talk = element("section", "reader-talk publisher-talk");
  talk.append(element("h2", "section-title", "From Reddit (external)"));
  talk.append(element("p", "reader-talk-disclaimer", "Comments from Reddit, not Lumcroft reviews."));
  const talkConsent = element("p", "publisher-talk-consent", "");
  const talkNote = element("p", "reader-talk-note", "");
  const talkList = element("div", "reader-talk-list");
  talk.append(talkConsent, talkNote, talkList);
  body.append(talk);

  layout.append(body);
  page.append(layout);

  let details: StoreBookDetails | null = null;
  let entry: LibraryEntry | null = null;
  let inLibrary = false;
  let canRead = book.is_free !== false;
  let owned = false;
  let busy = false;
  let ready = false;
  let previewTracked = false;

  const priceOf = () => pounds(details?.publisher?.price_pence ?? book.price_pence ?? 0);
  const isFree = () => (details?.publisher?.is_free ?? book.is_free) !== false;
  const shareCodeOf = () => details?.publisher?.share_code ?? book.share_code ?? null;
  const canShare = () => {
    const status = details?.publisher?.status ?? "approved";
    return status === "approved" && Boolean(shareCodeOf());
  };

  const setStatus = (text: string, link?: { label: string; href: string }) => {
    if (!link && /^Added to your library/.test(text)) {
      markSaved(status, text);
      return;
    }
    status.replaceChildren(document.createTextNode(text));
    if (link) {
      status.append(document.createTextNode(" "));
      const anchor = element("a", "store-status-link", link.label);
      anchor.href = link.href;
      status.append(anchor);
    }
  };

  const paintActions = () => {
    const paid = !isFree();
    const unlocked = inLibrary || canRead || (paid && owned);
    read.hidden = paid && !unlocked;
    add.hidden = paid && !unlocked;
    buy.hidden = !paid || unlocked;
    read.disabled = !ready || busy || !unlocked;
    add.disabled = !ready || busy || inLibrary || !unlocked;
    buy.disabled = !ready || busy;
    setLabel(read, "Read");
    setLabel(add, inLibrary ? "In your library" : busy ? "Adding" : "Add to library");
    setLabel(buy, busy ? "Starting checkout…" : `Buy for ${priceOf()}`);
    setButtonProgress(add, busy ? "sweep" : null);
    setButtonProgress(read, busy ? "sweep" : null);
    setButtonProgress(buy, busy ? "sweep" : null);
    share.hidden = !canShare();
    share.disabled = busy;
  };

  const trackPreview = (chapters: Chapter[], percent: number) => {
    if (previewTracked || !chapters.length) return;
    previewTracked = true;
    previewSection.hidden = false;
    previewSection.replaceChildren();
    previewSection.append(element("h2", "section-title", "Free preview"));
    previewSection.append(
      element(
        "p",
        "publisher-preview-note",
        `A small look inside: about ${String(Math.max(1, percent))}% of the book. Buy the book to read all of it.`,
      ),
    );
    previewSection.append(renderPreviewChapters(chapters));
    void trackPreviewRead(rawId);
  };

  const addBook = async (openAfter: boolean): Promise<void> => {
    if (busy) return;
    busy = true;
    setStatus("Adding this book to your shelf.");
    paintActions();
    try {
      const saved = await api.storeAdd(book);
      entry = saved;
      inLibrary = true;
      handlers.storeAdded(saved);
      setStatus("Added to your library.");
      paintActions();
      if (openAfter) handlers.openEntry(saved);
    } catch (error) {
      const message = errorMessage(error);
      if (/sign[\s-]?in/i.test(message)) {
        setStatus("Sign in to add this book to your shelf.", { label: "Sign in", href: "/signin.html" });
      } else {
        setStatus(message);
      }
    } finally {
      busy = false;
      paintActions();
    }
  };

  const refreshDetails = async (quiet = false): Promise<StoreBookDetails | null> => {
    try {
      if (typeof api.discoverBook === "function") {
        void api
          .discoverBook(rawId)
          .then((info: DiscoverBook | null) => {
            if (page.isConnected) paintRich(info);
          })
          .catch(() => undefined);
      }
      const answer = await api.storeBook(book);
      details = answer;
      entry = answer.entry;
      inLibrary = answer.in_library;
      const info = answer.publisher;
      if (info) {
        if (info.share_code) {
          book.share_code = info.share_code;
        }
        owned = info.owned === true;
        canRead = info.can_read === true;
        priceTag.textContent = info.is_free ? "Free" : pounds(info.price_pence);
        priceTag.className = `publisher-book-price${info.is_free ? " is-free" : " is-paid"}`;
        ratingText.textContent =
          info.rating_count > 0
            ? `${String(info.rating_count)} Lumcroft ${info.rating_count === 1 ? "rating" : "ratings"} · average ★ ${info.average_rating.toFixed(1)}`
            : "No Lumcroft ratings yet";
        description.textContent = info.description?.trim() || "The publisher did not add a description.";
        if (!info.is_free && !info.owned && !inLibrary && info.preview) {
          trackPreview(info.preview.chapters ?? [], info.preview.percent ?? 10);
        } else {
          previewSection.hidden = true;
        }
        talkConsent.textContent = info.feedback_consent_reddit
          ? "Reddit feedback: allowed. The publisher lets Lumcroft pull public reader feedback about this book from Reddit."
          : "Reddit feedback: not allowed. The publisher did not allow Lumcroft to pull public feedback about this book from Reddit, so no Reddit lookup is made.";
        talkConsent.classList.toggle("is-off", !info.feedback_consent_reddit);
        if (info.feedback_consent_reddit) {
          topicTalk(info);
        } else {
          talkNote.textContent = "Reddit comments are off for this book.";
          talkList.replaceChildren();
        }
      }
      ready = true;
      paintActions();
      return answer;
    } catch (error) {
      ready = true;
      if (!quiet) setStatus(errorMessage(error));
      paintActions();
      return null;
    }
  };

  const topicTalk = (info: NonNullable<StoreBookDetails["publisher"]>) => {
    talkNote.textContent = "Looking for Reddit comments.";
    void talkForPublisherBook(rawId, info.title, info.author, currentLanguage())
      .then((answer) => {
        if (!page.isConnected) return;
        talkList.replaceChildren();
        if (answer.allowed === false) {
          talkNote.textContent = "Reddit comments are off for this book.";
          return;
        }
        if (answer.posts.length === 0) {
          talkNote.textContent = "No Reddit comments were found for this book.";
          return;
        }
        talkNote.textContent =
          answer.source === "hacker-news" ? "From Hacker News. Reddit did not answer." : "From Reddit.";
        if (answer.translated) talkNote.textContent += " Some comments are translated.";
        for (const post of answer.posts) talkList.append(postOf(post));
      })
      .catch(() => {
        if (!page.isConnected) return;
        talkNote.textContent = "Reddit comments are not available right now.";
      });
  };

  const startBuy = async (): Promise<void> => {
    if (busy || !ready) return;
    busy = true;
    setStatus("Opening secure Stripe checkout in GBP…");
    paintActions();
    try {
      const answer = await startCheckout(rawId);
      setStatus("Taking you to Stripe Checkout…");
      window.location.assign(answer.url);
    } catch (error) {
      busy = false;
      if (error instanceof PublisherApiError) {
        if (error.status === 401) {
          setStatus("Sign in to buy this book.", { label: "Sign in", href: "/signin.html" });
        } else if (error.status === 409 && error.body.already_owned === true) {
          await refreshDetails(true);
          setStatus("You already own this book.");
        } else {
          setStatus(error.message);
        }
      } else {
        setStatus(errorMessage(error));
      }
      paintActions();
    }
  };

  read.addEventListener("click", () => {
    if (!ready || busy) return;
    if (entry) handlers.openEntry(entry);
    else void addBook(true);
  });
  add.addEventListener("click", () => {
    if (!ready || busy || inLibrary) return;
    void addBook(false);
  });
  buy.addEventListener("click", () => {
    void startBuy();
  });
  share.addEventListener("click", () => {
    const code = shareCodeOf();
    if (!code) return;
    openShareSheet({
      title: details?.publisher?.title ?? book.title,
      author: details?.publisher?.author ?? book.authors[0] ?? "",
      code,
    });
  });

  // A return from Stripe Checkout: confirm the purchase from the server. A
  // payment is only real once the signed webhook has recorded it; this poll
  // never marks the book bought on its own.
  const params = new URLSearchParams(window.location.search);
  const purchase = params.get("purchase");
  if (purchase === "cancelled") {
    setStatus("Payment was cancelled. Nothing was charged.");
  } else if (purchase === "success") {
    setStatus("Payment received. Confirming your purchase with Stripe…");
  }

  paintActions();
  window.requestAnimationFrame(() => {
    window.setTimeout(() => {
      if (!page.isConnected) return;
      void refreshDetails().then(async (answer) => {
        if (!page.isConnected || !answer) return;
        if (purchase === "success") {
          let confirmed = answer.publisher?.owned === true || answer.publisher?.can_read === true || answer.in_library;
          for (let attempt = 0; !confirmed && attempt < 6; attempt += 1) {
            await new Promise((resolve) => window.setTimeout(resolve, 1500));
            if (!page.isConnected) return;
            const next = await refreshDetails(true);
            confirmed = next?.publisher?.owned === true || next?.publisher?.can_read === true || next?.in_library === true;
          }
          if (confirmed) {
            if (!inLibrary) {
              try {
                const saved = await api.storeAdd(book);
                entry = saved;
                inLibrary = true;
                handlers.storeAdded(saved);
              } catch (error) {
                setStatus(errorMessage(error));
                return;
              }
            }
            setStatus("Payment confirmed. This book is in your library.");
            paintActions();
          } else {
            setStatus("Your payment is still being confirmed by Stripe. Refresh this page in a moment.");
          }
        } else if (purchase === "cancelled") {
          setStatus("Payment was cancelled. Nothing was charged.");
        } else if (inLibrary) {
          setStatus("This book is in your library.");
        } else if (owned || canRead) {
          setStatus("You can read this book.");
        } else {
          setStatus("A free preview is below. Buy the book to read all of it.");
        }
      });
    }, 0);
  });

  return page;
}
