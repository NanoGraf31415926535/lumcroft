// One book in the store, before it is added: what it is, what readers say,
// and the two ways forward. The page paints from the store card at once, then
// asks for the description and reader talk after the first paint.

import { api, errorMessage } from "../api";
import { countsText } from "../counts";
import { currentLanguage, languageInfo, validLanguage } from "../i18n";
import { icon, ICON_SIZE } from "../icons";
import type { CatalogBook, LibraryEntry, ReaderTalk, ReaderTalkPost, StoreBookDetails } from "../types";
import { element } from "./mod";
import type { PageHandlers } from "./mod";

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
  body.append(element("h1", "details-title", book.title));
  if (author) {
    body.append(element("p", "details-author", author));
  }

  const actions = element("div", "details-actions");
  const read = element("button", "primary-button store-book-read", "Read");
  read.type = "button";
  const add = element("button", "button store-book-add", "Add to library");
  add.type = "button";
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

  const talk = element("section", "reader-talk");
  talk.append(element("h2", "section-title", "What readers say"));
  const talkNote = element("p", "reader-talk-note", "Looking for what readers say.");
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
    add.textContent = inLibrary ? "In your library" : busy ? "Adding" : "Add to library";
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
      status.textContent = "Added to your library.";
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
            talkNote.textContent = "No posts were found for this book.";
            return;
          }
          talkNote.textContent =
            answer.source === "hacker-news"
              ? "From Hacker News. Reddit did not answer."
              : "From Reddit.";
          if (answer.translated) {
            talkNote.textContent += " Some posts are translated.";
          }
          for (const post of answer.posts) {
            talkList.append(postOf(post));
          }
        })
        .catch(() => {
          if (!page.isConnected) {
            return;
          }
          talkNote.textContent = "Reader talk is not available right now.";
        });
    }, 0);
  });

  return page;
}
