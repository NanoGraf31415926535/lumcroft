// The book details screen. A reader opens it from a library card or from the
// reader, checks what the book is, rates it, and starts or continues reading.
//
// Every line comes from the book file or the shelf. A field that the file does
// not give is a quiet row or is left out, never a made up word.

import { api, errorMessage } from "../api";
import { icon, ICON_SIZE } from "../icons";
import { currentLanguage } from "../i18n";
import {
  chapterPages,
  chapterPagesLeft,
  pagesLeft,
  speedOf,
  timeLeftText,
} from "../reading";
import { starRow, starsText } from "../stars";
import type { BookDetails, BookRating, ReadingSession } from "../types";
import { countsText } from "../counts";
import { SYNC_SENTENCE } from "../sync-copy";
import { decodeText, holdToConfirm, markSaved, setOdometer } from "../transitions";
import type { HoldHandle } from "../transitions";
import { coverSource, element, paintPageCover, siteLabelOf, isAddress } from "./mod";

export interface DetailsHooks {
  /// Back to the place the reader came from.
  onBack: () => void;
  /// The word for the way back. The library is the usual place.
  backLabel?: string;
  /// Start the book at the saved place.
  onOpen: (path: string) => void;
  /// Take the book off the shelf.
  onRemove: (path: string) => void;
  /// Tell the shelf and the library that the stars or the note changed.
  onRating: (path: string, rating: BookRating | null) => void;
  /// The pages of the whole book, from the last measure, or `null`.
  pages: number | null;
  /// The reading record, for the reader's own pace.
  sessions: ReadingSession[];
  /// Ask for the page count. The screen fills the row when the answer comes.
  onPages: (path: string, fill: (pages: number | null) => void) => void;
}

/// The name of a language code the books use, with the code beside it.
function languageName(code: string): string {
  const names: Record<string, string> = {
    en: "English",
    fr: "French",
    de: "German",
    ar: "Arabic",
    es: "Spanish",
    it: "Italian",
    pt: "Portuguese",
    nl: "Dutch",
    ru: "Russian",
    ja: "Japanese",
    zh: "Chinese",
  };
  const name = names[code.toLowerCase()];
  return name ? `${name} (${code})` : code;
}

function dateText(seconds: number | null): string | null {
  if (!seconds) {
    return null;
  }
  return new Date(seconds * 1000).toLocaleDateString(currentLanguage(), {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function coverOf(details: BookDetails): HTMLElement {
  const cover = element("div", "cover");
  const source = coverSource(details.cover);
  const pageUrl = details.source_url ?? (/^https?:\/\//i.test(details.path) ? details.path : null);
  if (source) {
    const picture = element("img");
    picture.src = source;
    picture.alt = "";
    cover.append(picture);
  } else if (pageUrl) {
    paintPageCover(cover, details.title, siteLabelOf(pageUrl));
  } else {
    cover.classList.add("is-letters");
    cover.textContent = details.title
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word.charAt(0).toUpperCase())
      .join("");
  }
  return cover;
}

/// One row of the facts list. A missing value gives no row at all.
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

/** The details screen for one book. */
export function bookDetailsPage(details: BookDetails, hooks: DetailsHooks): HTMLElement {
  const page = element("div", "page details-page");

  const head = element("header", "page-head");
  const back = element("button", "back-link");
  back.type = "button";
  back.append(
    icon("back", { size: ICON_SIZE.inline }),
    document.createTextNode(hooks.backLabel ?? "Library"),
  );
  back.addEventListener("click", hooks.onBack);
  head.append(back, element("p", "section-title", "Book details"));
  page.append(head);

  const layout = element("div", "details");

  // The cover, and the name of the book.
  const coverSide = element("div", "details-cover");
  coverSide.append(coverOf(details));
  layout.append(coverSide);

  const body = element("div", "details-body");
  const kicker = [details.format.toUpperCase(), details.language ? languageName(details.language) : null]
    .filter(Boolean)
    .join(" · ");
  body.append(element("p", "details-kicker", kicker));
  const titleEl = element("h1", "details-title", details.title);
  body.append(titleEl);
  decodeText(titleEl, details.title);
  const author = details.author && !isAddress(details.author) ? details.author : null;
  if (author) {
    body.append(element("p", "details-author", author));
  }

  // The stars and the private note.
  const rating = element("div", "details-rating");
  const starsBox = element("div", "details-stars");
  const ratingText = element("p", "details-rating-text");
  let stars = details.stars;
  let note = details.note;
  // One save runs at a time. A change that comes while it runs waits for the
  // next one, so a fast pair of star taps both reach the shelf.
  let saving = false;
  let pending = false;

  const redrawStars = (animate = false) => {
    starsBox.replaceChildren(
      starRow({
        value: stars,
        size: 24,
        label: "Your rating",
        animate,
        onChange: (value) => {
          stars = value;
          redrawStars(true);
          ratingText.textContent =
            value > 0 ? `Your rating: ${starsText(value)} of 5` : "Tap a star to rate";
          void save();
        },
      }),
    );
    ratingText.textContent =
      stars > 0 ? `Your rating: ${starsText(stars)} of 5` : "Tap a star to rate";
  };
  const saved = element("p", "details-saved");
  rating.append(starsBox, ratingText, saved);
  body.append(rating);

  const save = async (): Promise<void> => {
    if (saving) {
      pending = true;
      return;
    }
    saving = true;
    try {
      const answer = await api.setBookRating(details.path, stars, note);
      const savedStars = answer?.stars ?? 0;
      // The stars on the screen are already the ones that were tapped. Only a
      // shelf that changed the value redraws them, so the fill animation is
      // not cut short by the answer.
      if (savedStars !== stars) {
        stars = savedStars;
        redrawStars();
      }
      note = answer?.note ?? "";
      hooks.onRating(details.path, answer);
      if (answer) {
        markSaved(saved, "Saved");
      } else {
        saved.textContent = "Rating cleared";
      }
      window.setTimeout(() => {
        if (saved.textContent === "Saved" || saved.textContent === "Rating cleared") {
          saved.textContent = "";
        }
      }, 1800);
    } catch (error) {
      saved.textContent = errorMessage(error);
    } finally {
      saving = false;
      if (pending) {
        pending = false;
        void save();
      }
    }
  };
  redrawStars();

  // What the reader does next.
  const actions = element("div", "details-actions");
  const percent = Math.min(1, Math.max(0, details.position.percent));
  const started = details.last_read !== null && details.last_read > 0;
  const finished = started && percent >= 0.995;
  const primary = element(
    "button",
    "primary-button details-open",
    finished ? "Read again" : percent > 0 && started ? "Continue" : "Read",
  );
  primary.type = "button";
  primary.addEventListener("click", () => hooks.onOpen(details.path));

  const remove = element("button", "button details-remove", "Remove");
  remove.type = "button";
  let removing = false;
  let hold: HoldHandle | null = null;
  const keep = element("button", "button details-keep", "Keep");
  keep.type = "button";
  keep.hidden = true;
  keep.addEventListener("click", () => {
    removing = false;
    hold?.disarm();
    hold = null;
    remove.classList.remove("is-holding", "is-draining");
    remove.textContent = "Remove";
    keep.hidden = true;
  });
  remove.addEventListener("click", () => {
    if (removing) {
      return;
    }
    removing = true;
    remove.textContent = "Remove this book";
    keep.hidden = false;
    // Hold to confirm: fills while pressed, drains when let go early.
    hold = holdToConfirm(remove, { onConfirm: () => hooks.onRemove(details.path) });
  });
  actions.append(primary, remove, keep);
  body.append(actions);

  // The facts of the book, each one from its file or its shelf record.
  const facts = element("dl", "details-facts");
  facts.append(...fact("Language", details.language ? languageName(details.language) : null));

  const storeBook = details.path.startsWith("store:") || details.source_name === "The store";
  const copiesCount = details.copies && details.copies > 0 ? details.copies : 1;
  if (storeBook) {
    const countsValue = element(
      "span",
      "details-counts",
      countsText(copiesCount, details.languages ?? 1),
    );
    facts.append(...fact("Copies and languages", countsValue));
    void api
      .editionsCount(details.title, details.author ?? null)
      .then((answer) => {
        countsValue.textContent = countsText(copiesCount, answer.languages);
      })
      .catch(() => undefined);
  }

  const pagesValue = element("span", "details-pages", "Counting pages");
  facts.append(...fact("Pages", pagesValue));

  const timeValue = element("span", "details-time", "Counting");
  facts.append(...fact("Time left", timeValue));

  const chapterTimeValue = element("span", "details-chapter-time", "Counting");
  facts.append(...fact("This chapter", chapterTimeValue));

  // A saved web page shows its real saved address, never a link found in
  // author metadata. The reader header uses the same saved address.
  const savedAddress =
    details.source_url ?? (/^https?:\/\//i.test(details.path) ? details.path : null);
  facts.append(...fact("Address", savedAddress ? linkOf(savedAddress, savedAddress) : null));
  facts.append(...fact("Source", details.source_name ? linkOf(details.source_name, savedAddress) : null));
  facts.append(...fact("Licence", details.licence ? linkOf(details.licence, details.licence_url) : null));

  const added = dateText(details.added_at);
  facts.append(...fact("Added", added));
  const lastRead = dateText(details.last_read);
  facts.append(...fact("Last read", lastRead ?? (started ? null : "Not read yet")));
  body.append(facts);

  // Copies of the same work on the shelf: a store edition, an uploaded file
  // or a translated view. One chosen copy wins on every open.
  const copies = details.copies_list ?? [];
  if (copies.length > 0) {
    let chosenPath = details.chosen_copy ?? copies.find((copy) => copy.chosen)?.path ?? null;
    const copiesBlock = element("section", "details-copies");
    copiesBlock.append(element("h2", "section-title", "Copies on your shelf"));
    const list = element("div", "details-copy-list");
    const paintCopies = () => {
      list.replaceChildren();
      for (const copy of copies) {
        const chosen = copy.path === chosenPath;
        const row = element("button", `details-copy${chosen ? " is-chosen" : ""}`);
        row.type = "button";
        row.setAttribute("aria-pressed", String(chosen));
        row.dataset.path = copy.path;
        const name = element("span", "details-copy-title", copy.title);
        const meta = element(
          "span",
          "details-copy-meta",
          [copy.format.toUpperCase(), copy.language ? languageName(copy.language) : null, chosen ? "Chosen copy" : "Use this copy"]
            .filter(Boolean)
            .join(" · "),
        );
        row.append(name, meta);
        row.addEventListener("click", () => {
          if (chosenPath === copy.path) {
            return;
          }
          const previous = chosenPath;
          chosenPath = copy.path;
          paintCopies();
          void api.chooseCopy(copy.path).catch(() => {
            chosenPath = previous;
            paintCopies();
          });
        });
        list.append(row);
      }
    };
    paintCopies();
    copiesBlock.append(list);
    body.append(copiesBlock);
  }

  body.append(element("p", "details-sync-note", SYNC_SENTENCE));

  // The place in the book, with the name of the chapter.
  const progress = element("div", "details-progress");
  const progressHead = element("div", "details-progress-head");
  const chapter = details.chapter;
  const percentText = finished
    ? "Finished"
    : percent > 0
      ? `${Math.round(percent * 100)}% read`
      : "Not started";
  progressHead.append(element("p", "details-progress-text", percentText));
  if (chapter) {
    progressHead.append(element("p", "details-progress-chapter", chapter));
  }
  const bar = element("div", "progress");
  const fill = element("span");
  fill.style.width = `${Math.round(percent * 100)}%`;
  bar.append(fill);
  progress.append(progressHead, bar);
  body.append(progress);

  // The pace comes from this reader's sessions, never from a standard pace.
  const speed = speedOf(hooks.sessions);
  const updateTime = () => {
    const count = pagesShown;
    if (!count || count <= 0) {
      timeValue.textContent = counted ? "Unknown" : "Counting";
      chapterTimeValue.textContent = counted ? "Unknown" : "Counting";
      return;
    }
    if (finished) {
      timeValue.textContent = "Finished";
      chapterTimeValue.textContent = "Finished";
      return;
    }
    if (!speed) {
      timeValue.textContent = "After your first session";
      chapterTimeValue.textContent = "After your first session";
      return;
    }
    const whole = timeLeftText(pagesLeft(count, percent), speed);
    setOdometer(timeValue, whole ? `${whole.text}${whole.estimate ? " (estimate)" : ""}` : "Unknown");

    const chapterIndex = Math.min(
      Math.max(0, details.position.chapter),
      Math.max(0, details.chapter_words.length - 1),
    );
    const chapterWords = details.chapter_words[chapterIndex] ?? 0;
    const chapterCount = chapterPages(count, chapterWords, details.words);
    if (chapterCount <= 0) {
      chapterTimeValue.textContent = "Unknown";
      return;
    }
    const part = timeLeftText(
      chapterPagesLeft(chapterCount, details.position.page),
      speed,
    );
    setOdometer(chapterTimeValue, part ? `${part.text}${part.estimate ? " (estimate)" : ""}` : "Unknown");
  };
  let pagesShown = hooks.pages;
  let counted = hooks.pages !== null;
  const showPages = (pages: number | null) => {
    counted = true;
    pagesShown = pages;
    setOdometer(
      pagesValue,
      pages && pages > 0 ? (pages === 1 ? "1 page" : `${pages} pages`) : "Unknown",
    );
    updateTime();
  };
  showPages(hooks.pages);
  counted = hooks.pages !== null;
  if (hooks.pages === null) {
    pagesValue.textContent = "Counting pages";
  }
  updateTime();
  hooks.onPages(details.path, showPages);

  // The description in the book file, when it has one.
  if (details.description) {
    const about = element("section", "details-about");
    about.append(element("h2", "section-title", "About this book"));
    about.append(element("p", "details-description", details.description));
    body.append(about);
  }

  // The note is private: it stays on this shelf.
  const noteBlock = element("section", "details-note");
  noteBlock.append(element("h2", "section-title", "Your note"));
  const noteField = element("textarea", "note-field");
  noteField.value = note;
  noteField.maxLength = 500;
  noteField.rows = 3;
  noteField.placeholder = "A note for yourself";
  noteField.setAttribute("aria-label", "Your note about this book");
  let noteTimer = 0;
  const saveNote = () => {
    window.clearTimeout(noteTimer);
    void save();
  };
  noteField.addEventListener("input", () => {
    note = noteField.value;
    window.clearTimeout(noteTimer);
    noteTimer = window.setTimeout(saveNote, 700);
  });
  noteField.addEventListener("blur", saveNote);
  noteBlock.append(noteField, element("p", "subtle", "Only you can see this note."));
  body.append(noteBlock);

  layout.append(body);
  page.append(layout);

  // The chapters, in reading order, with the place the reader stopped marked.
  if (details.chapters.length > 0) {
    const section = element("section", "details-chapters");
    const heading = element("div", "section-head");
    heading.append(
      element("h2", "section-title", "Chapters"),
      element(
        "p",
        "toolbar-note",
        details.chapters.length === 1 ? "One chapter" : `${details.chapters.length} chapters`,
      ),
    );
    section.append(heading);
    const scroller = element("div", "details-chapter-scroll");
    const list = element("ol", "details-chapter-list");
    details.chapters.forEach((name, index) => {
      const item = element("li", "details-chapter");
      if (index === details.position.chapter && started) {
        item.classList.add("is-current");
      }
      item.append(
        element("span", "details-chapter-number", String(index + 1)),
        element("span", "details-chapter-name", name),
      );
      list.append(item);
    });
    scroller.append(list);
    // The list has a short window, so the edges fade and a hint names the
    // scroll until the last chapter is on the screen.
    const hint = element("p", "details-chapter-scroll-hint");
    hint.hidden = true;
    hint.append(
      element("span", "details-chapter-scroll-hint-text", "Scroll for more chapters"),
      icon("forward", { size: ICON_SIZE.inline }),
    );
    const syncScroll = () => {
      const overflow = list.scrollHeight - list.clientHeight;
      const scrollable = overflow > 1;
      const canUp = scrollable && list.scrollTop > 1;
      const canDown = scrollable && list.scrollTop < overflow - 1;
      scroller.classList.toggle("can-scroll-up", canUp);
      scroller.classList.toggle("can-scroll-down", canDown);
      hint.hidden = !scrollable;
      hint.classList.toggle("is-at-end", scrollable && !canDown);
    };
    list.addEventListener("scroll", syncScroll, { passive: true });
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(syncScroll).observe(list);
    }
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(syncScroll);
    }
    section.append(scroller, hint);
    page.append(section);
  }

  return page;
}
